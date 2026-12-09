import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';
import { PreviewManager } from '../src/previews.js';
import { signPayload } from '../src/webhook.js';
import { silentLog } from '../src/log.js';
import { FakeGitHub, FakeKube, testConfig, prPayload } from './fakes.js';

async function withServer(fn, appOpts = {}) {
  const gh = new FakeGitHub();
  const manager = new PreviewManager({ config: testConfig(), github: gh, kube: new FakeKube(), log: silentLog });
  const server = createApp({ manager, webhookSecret: 'topsecret', log: silentLog, ...appOpts });
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn({ base, gh, manager });
  } finally {
    server.close();
  }
}

const post = (base, body, { secret = 'topsecret', event = 'pull_request' } = {}) => {
  const raw = JSON.stringify(body);
  return fetch(`${base}/webhooks/github`, {
    method: 'POST',
    headers: { 'x-github-event': event, 'x-github-delivery': 'd-1', 'x-hub-signature-256': signPayload(secret, raw), 'content-type': 'application/json' },
    body: raw,
  });
};

test('rejects unsigned and wrongly signed webhooks', async () => {
  await withServer(async ({ base, gh }) => {
    assert.equal((await post(base, prPayload('opened'), { secret: 'nope' })).status, 401);
    const unsigned = await fetch(`${base}/webhooks/github`, { method: 'POST', headers: { 'x-github-event': 'pull_request' }, body: '{}' });
    assert.equal(unsigned.status, 401);
    assert.equal(gh.comments.size, 0);
  });
});

test('accepts a signed pull_request webhook and serves the cost report', async () => {
  await withServer(async ({ base, gh }) => {
    const res = await post(base, prPayload('opened'));
    assert.equal(res.status, 202);
    await new Promise((r) => setTimeout(r, 20)); // handled asynchronously
    assert.equal(gh.comments.size, 1);

    assert.equal((await post(base, { zen: 'hi' }, { event: 'ping' })).status, 200);
    assert.equal((await post(base, {}, { event: 'issues' })).status, 202);

    const json = await (await fetch(`${base}/api/costs`)).json();
    assert.equal(json.summary.previews, 1);
    assert.equal(json.previews[0].status, 'provisioning');

    const html = await (await fetch(`${base}/costs`)).text();
    assert.match(html, /acme\/Demo_App#7/);
    const csv = await (await fetch(`${base}/api/costs.csv`)).text();
    assert.match(csv, /^repo,pr,author/);
    assert.equal((await fetch(`${base}/healthz`)).status, 200);
    assert.equal((await fetch(`${base}/nope`)).status, 404);
  });
});

test('forwards verified pull_request deliveries to ArgoCD unchanged', async () => {
  const forwarded = [];
  const fetchImpl = async (url, init) => { forwarded.push({ url, init }); return { ok: true, status: 200 }; };
  await withServer(async ({ base }) => {
    await post(base, prPayload('opened'));
    await post(base, prPayload('opened'), { secret: 'bad' });
    await post(base, {}, { event: 'issues' });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(forwarded.length, 1, 'only verified pull_request events are relayed');
    assert.equal(forwarded[0].url, 'http://argocd-applicationset-controller.argocd:7000/api/webhook');
    assert.equal(forwarded[0].init.headers['x-hub-signature-256'], signPayload('topsecret', forwarded[0].init.body));
  }, { argocdWebhookUrl: 'http://argocd-applicationset-controller.argocd:7000/api/webhook', fetchImpl });
});

test('rejects signed but malformed pull_request payloads with 400', async () => {
  await withServer(async ({ base, gh }) => {
    const raw = '{not json';
    const bad = await fetch(`${base}/webhooks/github`, {
      method: 'POST',
      headers: { 'x-github-event': 'pull_request', 'x-hub-signature-256': signPayload('topsecret', raw) },
      body: raw,
    });
    assert.equal(bad.status, 400);
    assert.equal((await post(base, { action: 'opened' })).status, 400);
    assert.equal(gh.comments.size, 0);
  });
});
