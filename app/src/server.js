import { createServer } from 'node:http';
import { verifySignature } from './webhook.js';
import { costRows, costSummary, renderCostReportHtml, costCsv } from './report.js';

const MAX_BODY = 25 * 1024 * 1024; // GitHub caps webhook payloads at 25 MB

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(Object.assign(new Error('payload too large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const send = (res, status, body, type = 'application/json') => {
  res.writeHead(status, { 'content-type': type });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};

/** Relay the original, still-signed delivery so ArgoCD can verify it with the same secret. */
async function forward(url, req, raw, fetchImpl, log) {
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': req.headers['x-github-event'],
        'x-github-delivery': req.headers['x-github-delivery'],
        'x-hub-signature-256': req.headers['x-hub-signature-256'],
      },
      body: raw,
    });
    if (!res.ok) log.warn('ArgoCD webhook forward rejected', { status: res.status });
  } catch (err) {
    log.warn('ArgoCD webhook forward failed (ApplicationSet will catch up on its next poll)', { err: err.message });
  }
}

export function createApp({ manager, webhookSecret, log, argocdWebhookUrl = null, fetchImpl = fetch }) {
  return createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    try {
      if (req.method === 'GET' && pathname === '/healthz') return send(res, 200, { ok: true });

      if (req.method === 'POST' && pathname === '/webhooks/github') {
        const raw = await readBody(req);
        if (!verifySignature(webhookSecret, raw, req.headers['x-hub-signature-256'])) {
          log.warn('rejected webhook with bad signature', { delivery: req.headers['x-github-delivery'] });
          return send(res, 401, { error: 'invalid signature' });
        }
        const event = req.headers['x-github-event'];
        const delivery = req.headers['x-github-delivery'];
        if (event === 'ping') return send(res, 200, { ok: true });
        if (event !== 'pull_request') return send(res, 202, { ignored: event });

        let payload;
        try {
          payload = JSON.parse(raw.toString('utf8'));
        } catch {
          return send(res, 400, { error: 'invalid JSON payload' });
        }
        if (!payload?.pull_request || !payload.repository) return send(res, 400, { error: 'not a pull_request payload' });
        if (argocdWebhookUrl) forward(argocdWebhookUrl, req, raw, fetchImpl, log);

        // GitHub expects an answer within 10s; GitHub API calls happen in the background.
        send(res, 202, { accepted: delivery });
        manager.handlePullRequest(payload).catch((err) =>
          log.error('webhook handling failed', { delivery, action: payload.action, err: err.message }));
        return;
      }

      if (req.method === 'GET' && (pathname === '/' || pathname === '/costs')) {
        const rows = costRows(manager);
        return send(res, 200, renderCostReportHtml(rows, costSummary(rows), manager.cfg.cost.currency), 'text/html; charset=utf-8');
      }
      if (req.method === 'GET' && pathname === '/api/costs') {
        const rows = costRows(manager);
        return send(res, 200, { currency: manager.cfg.cost.currency, summary: costSummary(rows), previews: rows });
      }
      if (req.method === 'GET' && pathname === '/api/costs.csv') {
        return send(res, 200, costCsv(costRows(manager)), 'text/csv; charset=utf-8');
      }
      return send(res, 404, { error: 'not found' });
    } catch (err) {
      log.error('request failed', { path: pathname, err: err.message });
      if (!res.headersSent) send(res, err.status ?? 500, { error: err.status ? err.message : 'internal error' });
    }
  });
}
