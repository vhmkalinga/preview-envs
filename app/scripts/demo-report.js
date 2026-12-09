// Simulate a week of pull requests against fake GitHub/Kubernetes and render the
// cost report, to see the output without a cluster:
//   node scripts/demo-report.js > /tmp/report.html
import { PreviewManager } from '../src/previews.js';
import { silentLog } from '../src/log.js';
import { costRows, costSummary, renderCostReportHtml } from '../src/report.js';
import { FakeGitHub, FakeKube, testConfig } from '../test/fakes.js';

const HOUR = 3_600_000;
let clock = Date.parse('2026-11-30T09:00:00Z');
const kube = new FakeKube();
const m = new PreviewManager({ config: testConfig({ preview: { scheme: 'https' } }), github: new FakeGitHub(), kube, log: silentLog, now: () => clock });

const prs = [
  // repo, number, title, author, open at (h), close at (h, null = still open), pushes, extra web replicas
  ['acme/storefront', 118, 'Checkout: support saved cards', 'maria', 0, 52, 4, 1],
  ['acme/storefront', 121, 'Fix currency rounding on invoices', 'dev-kim', 6, 9, 1, 0],
  ['acme/storefront', 124, 'New product search', 'sam-o', 20, null, 6, 2],
  ['acme/admin', 37, 'Bulk refund tool', 'priya', 3, 70, 3, 0],
  ['acme/admin', 39, 'Bump Postgres client', 'renovate[bot]', 30, 31, 1, 0],
  ['acme/storefront', 126, 'Holiday banner', 'maria', 120, 126, 2, 0],
  ['acme/admin', 41, 'Audit log export', 'dev-kim', 140, null, 2, 0],
];
const payload = (repo, n, title, author, action, sha) => ({
  action, installation: { id: 1 }, repository: { full_name: repo },
  pull_request: { number: n, state: action === 'closed' ? 'closed' : 'open', title, user: { login: author }, head: { sha, ref: 'b' }, labels: [] },
});

for (let h = 0; h <= 168; h++) {
  for (const [repo, n, title, author, open, close, pushes, extra] of prs) {
    const ns = m.namespaceFor(repo, n);
    if (h === open) {
      await m.handlePullRequest(payload(repo, n, title, author, 'opened', `${n}`.padEnd(40, 'a')));
      kube.provision(ns, `${n}`.padEnd(40, 'a'));
      for (let i = 0; i < extra; i++) kube.namespaces.get(ns).pods.push(structuredClone(kube.namespaces.get(ns).pods[0]));
    }
    const span = (close ?? 168) - open;
    for (let k = 1; k < pushes; k++) {
      if (h === open + Math.floor((span * k) / pushes)) {
        const sha = `${n}${k}`.padEnd(40, 'b');
        await m.handlePullRequest(payload(repo, n, title, author, 'synchronize', sha));
        kube.rollout(ns, sha, true);
      }
    }
    if (h === close) {
      await m.handlePullRequest(payload(repo, n, title, author, 'closed', 'x'));
      kube.namespaces.delete(ns);
    }
  }
  await m.reconcileAll();
  clock += HOUR;
}
await m.reconcileAll();
const rows = costRows(m);
process.stdout.write(renderCostReportHtml(rows, costSummary(rows), 'USD'));
