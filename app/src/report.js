import { money, duration, round } from './format.js';
import { hourlyRate } from './cost.js';

/** Flatten previews into report rows (shared by the JSON API and the HTML page). */
export function costRows(manager) {
  const now = manager.now();
  return manager.store.all()
    .map((p) => {
      const c = manager.costOf(p);
      return {
        repo: p.repo,
        number: p.number,
        title: p.title,
        author: p.author,
        status: p.status,
        namespace: p.namespace,
        url: p.status === 'deleted' ? null : p.url,
        createdAt: new Date(p.createdAt).toISOString(),
        deletedAt: p.deletedAt ? new Date(p.deletedAt).toISOString() : null,
        lifetimeSeconds: Math.round(((p.deletedAt ?? now) - p.createdAt) / 1000),
        deploys: p.deploys ?? 1,
        hourlyRate: round(hourlyRate(p.lastRates, manager.cfg.cost), 5),
        cost: { cpu: round(c.cpu, 5), memory: round(c.memory, 5), storage: round(c.storage, 5), total: round(c.total, 5), source: c.source },
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function costSummary(rows) {
  const byRepo = {};
  for (const r of rows) {
    const s = (byRepo[r.repo] ??= { repo: r.repo, previews: 0, total: 0 });
    s.previews += 1;
    s.total += r.cost.total;
  }
  const total = rows.reduce((a, r) => a + r.cost.total, 0);
  const finished = rows.filter((r) => r.status === 'deleted');
  return {
    previews: rows.length,
    active: rows.length - finished.length,
    total: round(total, 4),
    averagePerPreview: rows.length ? round(total / rows.length, 4) : 0,
    currentHourlyRate: round(rows.reduce((a, r) => a + r.hourlyRate, 0), 4),
    byRepo: Object.values(byRepo).map((s) => ({ ...s, total: round(s.total, 4) })).sort((a, b) => b.total - a.total),
  };
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function renderCostReportHtml(rows, summary, currency) {
  const m = (n) => esc(money(n, currency));
  const statusClass = { ready: 'ok', provisioning: 'pend', failed: 'bad', tearing_down: 'pend', deleted: 'muted' };
  const body = rows.map((r) => `
    <tr>
      <td><a href="https://github.com/${esc(r.repo)}/pull/${r.number}">${esc(r.repo)}#${r.number}</a><div class="sub">${esc(r.title)}</div></td>
      <td>${esc(r.author)}</td>
      <td><span class="pill ${statusClass[r.status] ?? ''}">${esc(r.status.replace('_', ' '))}</span>${r.url ? `<div class="sub"><a href="${esc(r.url)}">open</a></div>` : ''}</td>
      <td class="num">${esc(duration(r.lifetimeSeconds * 1000))}</td>
      <td class="num">${r.deploys}</td>
      <td class="num">${r.status === 'deleted' ? '—' : m(r.hourlyRate) + '/h'}</td>
      <td class="num">${m(r.cost.cpu)}</td>
      <td class="num">${m(r.cost.memory)}</td>
      <td class="num">${m(r.cost.storage)}</td>
      <td class="num strong">${m(r.cost.total)}<div class="sub">${r.cost.source}</div></td>
    </tr>`).join('');
  const repos = summary.byRepo.map((s) => `<tr><td>${esc(s.repo)}</td><td class="num">${s.previews}</td><td class="num strong">${m(s.total)}</td></tr>`).join('');

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Preview environment costs</title>
<style>
  :root { color-scheme: light dark; --fg:#1b1f24; --muted:#636c76; --line:#d1d9e0; --bg:#fff; --card:#f6f8fa; }
  @media (prefers-color-scheme: dark) { :root { --fg:#e6edf3; --muted:#9198a1; --line:#30363d; --bg:#0d1117; --card:#151b23; } }
  body { font: 14px/1.5 system-ui, sans-serif; color: var(--fg); background: var(--bg); margin: 0; padding: 32px; }
  h1 { font-size: 20px; margin: 0 0 4px; } h2 { font-size: 15px; margin: 32px 0 8px; }
  .lede { color: var(--muted); margin: 0 0 24px; }
  .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; }
  .tile { background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 12px 16px; }
  .tile .v { font-size: 22px; font-weight: 600; font-variant-numeric: tabular-nums; } .tile .k { color: var(--muted); font-size: 12px; }
  table { width: 100%; border-collapse: collapse; } th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--line); vertical-align: top; }
  th { color: var(--muted); font-weight: 500; font-size: 12px; } .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .strong { font-weight: 600; } .sub { color: var(--muted); font-size: 12px; font-weight: 400; } a { color: inherit; }
  .pill { font-size: 12px; padding: 1px 8px; border-radius: 99px; border: 1px solid var(--line); }
  .ok { color: #1a7f37; } .bad { color: #cf222e; } .pend { color: #9a6700; } .muted { color: var(--muted); }
  .wrap { overflow-x: auto; }
</style></head>
<body>
  <h1>Preview environment costs</h1>
  <p class="lede">Every pull request gets its own namespace and database. This is what each one cost.</p>
  <div class="tiles">
    <div class="tile"><div class="k">Total spend</div><div class="v">${m(summary.total)}</div></div>
    <div class="tile"><div class="k">Previews</div><div class="v">${summary.previews}</div></div>
    <div class="tile"><div class="k">Running now</div><div class="v">${summary.active}</div></div>
    <div class="tile"><div class="k">Average per preview</div><div class="v">${m(summary.averagePerPreview)}</div></div>
    <div class="tile"><div class="k">Current burn rate</div><div class="v">${m(summary.currentHourlyRate * 24)}/day</div></div>
  </div>
  <h2>By repository</h2>
  <div class="wrap"><table><thead><tr><th>Repository</th><th class="num">Previews</th><th class="num">Total</th></tr></thead><tbody>${repos || '<tr><td colspan="3" class="sub">No previews yet.</td></tr>'}</tbody></table></div>
  <h2>By pull request</h2>
  <div class="wrap"><table>
    <thead><tr><th>Pull request</th><th>Author</th><th>Status</th><th class="num">Lifetime</th><th class="num">Deploys</th><th class="num">Run rate</th><th class="num">CPU</th><th class="num">Memory</th><th class="num">Storage</th><th class="num">Total</th></tr></thead>
    <tbody>${body || '<tr><td colspan="10" class="sub">No previews yet.</td></tr>'}</tbody>
  </table></div>
  <p class="sub">JSON: <a href="/api/costs">/api/costs</a> · CSV: <a href="/api/costs.csv">/api/costs.csv</a></p>
</body></html>`;
}

export function costCsv(rows) {
  const header = ['repo', 'pr', 'author', 'status', 'created_at', 'deleted_at', 'lifetime_seconds', 'deploys', 'cpu_cost', 'memory_cost', 'storage_cost', 'total_cost', 'source'];
  const q = (v) => (/[",\n]/.test(String(v ?? '')) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? ''));
  return [header.join(','), ...rows.map((r) => [
    r.repo, r.number, r.author, r.status, r.createdAt, r.deletedAt, r.lifetimeSeconds, r.deploys,
    r.cost.cpu, r.cost.memory, r.cost.storage, r.cost.total, r.cost.source,
  ].map(q).join(','))].join('\n') + '\n';
}
