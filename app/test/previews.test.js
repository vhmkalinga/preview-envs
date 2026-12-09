import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PreviewManager } from '../src/previews.js';
import { silentLog } from '../src/log.js';
import { FakeGitHub, FakeKube, testConfig, prPayload } from './fakes.js';

const HOUR = 3_600_000;
const NS = 'preview-demo_app-pr-7'.replace('_', '-'); // slug() turns "_" into "-"
const SHA1 = 'a'.repeat(40);
const SHA2 = 'b'.repeat(40);

function setup(overrides) {
  let clock = Date.parse('2026-12-01T09:00:00Z');
  const gh = new FakeGitHub();
  const kube = new FakeKube();
  const m = new PreviewManager({ config: testConfig(overrides), github: gh, kube, log: silentLog, now: () => clock });
  return { m, gh, kube, advance: (ms) => { clock += ms; } };
}

test('full lifecycle: open → ready → push → ready → close → deleted with a cost report', async () => {
  const { m, gh, kube, advance } = setup();

  const p = await m.handlePullRequest(prPayload('opened'));
  assert.equal(p.namespace, NS);
  assert.equal(p.url, 'http://pr-7-demo-app.203.0.113.10.nip.io');
  assert.equal(p.status, 'provisioning');
  assert.match(gh.commentFor('acme/Demo_App', 7)[0], /deploying/);

  // Not in the cluster yet: still provisioning.
  advance(30_000);
  assert.equal((await m.reconcile('acme/Demo_App', 7)).status, 'provisioning');

  kube.provision(NS, SHA1);
  advance(90_000);
  const ready = await m.reconcile('acme/Demo_App', 7);
  assert.equal(ready.status, 'ready');
  const comments = gh.commentFor('acme/Demo_App', 7);
  assert.equal(comments.length, 1, 'one comment is edited in place, never re-posted');
  assert.match(comments[0], /Preview environment is ready/);
  assert.match(comments[0], /http:\/\/pr-7-demo-app\.203\.0\.113\.10\.nip\.io/);
  assert.match(comments[0], /Time to ready \| 2m 0s/);
  const dep = [...gh.deployments.values()][0];
  assert.deepEqual(dep.statuses.map((s) => s.state), ['in_progress', 'success']);

  // New commit: back to provisioning until the new image is rolled out.
  await m.handlePullRequest(prPayload('synchronize', { sha: SHA2 }));
  advance(30_000);
  assert.equal((await m.reconcile('acme/Demo_App', 7)).status, 'provisioning', 'old sha must not count as ready');
  kube.rollout(NS, SHA2, true);
  advance(HOUR);
  assert.equal((await m.reconcile('acme/Demo_App', 7)).status, 'ready');

  // Run for 10 more hours, metering every hour.
  for (let i = 0; i < 10; i++) { advance(HOUR); await m.reconcile('acme/Demo_App', 7); }

  await m.handlePullRequest(prPayload('closed', { state: 'closed', sha: SHA2 }));
  assert.match(gh.commentFor('acme/Demo_App', 7)[0], /Tearing down/);
  advance(60_000);
  assert.equal((await m.reconcile('acme/Demo_App', 7)).status, 'tearing_down', 'namespace still exists');

  kube.namespaces.delete(NS); // ArgoCD pruned it
  advance(60_000);
  const done = await m.reconcile('acme/Demo_App', 7);
  assert.equal(done.status, 'deleted');

  // Footprint: 0.5 cores, 0.75 GiB (seed pod finished, not counted), 1 GiB PVC,
  // charged from the first sample that saw the namespace until it disappeared.
  const hours = (30_000 + HOUR + 10 * HOUR + 60_000 + 60_000) / HOUR;
  assert.ok(Math.abs(done.usage.cpuCoreHours - 0.5 * hours) < 1e-9, `cpu ${done.usage.cpuCoreHours}`);
  const expected = 0.5 * hours * 0.031611 + 0.75 * hours * 0.004237 + 1 * hours * (0.08 / 730);
  assert.ok(Math.abs(done.finalCost.total - expected) < 1e-9);
  assert.equal(done.finalCost.source, 'metered');

  const final = gh.commentFor('acme/Demo_App', 7)[0];
  assert.match(final, /torn down: total cost \$0\.21/);
  assert.match(final, /Deploys \| 2/);
  assert.equal(dep.statuses.at(-1).state, 'success', 'first deployment untouched by the second');
  assert.equal([...gh.deployments.values()][1].statuses.at(-1).state, 'inactive');
});

test('duplicate webhook deliveries do not create a second deployment', async () => {
  const { m, gh } = setup();
  await m.handlePullRequest(prPayload('opened'));
  await m.handlePullRequest(prPayload('opened'));
  assert.equal(gh.deployments.size, 1);
  assert.equal(gh.comments.size, 1);
});

test('concurrent webhooks for the same PR are serialised', async () => {
  const { m, gh } = setup();
  await Promise.all([m.handlePullRequest(prPayload('opened')), m.handlePullRequest(prPayload('reopened'))]);
  assert.equal(gh.comments.size, 1);
});

test('failed seed job marks the preview failed and recovers on the next push', async () => {
  const { m, gh, kube, advance } = setup();
  await m.handlePullRequest(prPayload('opened'));
  kube.provision(NS, SHA1, { ready: false });
  kube.namespaces.get(NS).jobs = [{ metadata: { name: 'seed' }, status: { conditions: [{ type: 'Failed', status: 'True', message: 'BackoffLimitExceeded' }] } }];
  advance(30_000);
  const failed = await m.reconcile('acme/Demo_App', 7);
  assert.equal(failed.status, 'failed');
  assert.match(gh.commentFor('acme/Demo_App', 7)[0], /failed to deploy[\s\S]*BackoffLimitExceeded/);

  await m.handlePullRequest(prPayload('synchronize', { sha: SHA2 }));
  kube.provision(NS, SHA2);
  advance(30_000);
  assert.equal((await m.reconcile('acme/Demo_App', 7)).status, 'ready');
});

test('label gating: only labelled PRs get previews, removing the label tears down', async () => {
  const { m, gh } = setup({ preview: { label: 'preview' } });
  assert.equal(await m.handlePullRequest(prPayload('opened')), null);
  assert.equal(gh.comments.size, 0);

  const p = await m.handlePullRequest(prPayload('labeled', { labels: ['preview'], label: 'preview' }));
  assert.equal(p.status, 'provisioning');
  const q = await m.handlePullRequest(prPayload('unlabeled', { labels: [], label: 'preview' }));
  assert.equal(q.status, 'tearing_down');
});

test('a namespace ArgoCD failed to prune is deleted after the grace period', async () => {
  const { m, kube, advance } = setup();
  await m.handlePullRequest(prPayload('opened'));
  kube.provision(NS, SHA1);
  await m.reconcile('acme/Demo_App', 7);
  await m.handlePullRequest(prPayload('closed', { state: 'closed' }));
  advance(5 * 60_000);
  await m.reconcile('acme/Demo_App', 7);
  assert.deepEqual(kube.deleted, [], 'still inside the grace period');
  advance(6 * 60_000);
  await m.reconcile('acme/Demo_App', 7);
  assert.deepEqual(kube.deleted, [NS]);
  assert.equal((await m.reconcile('acme/Demo_App', 7)).status, 'deleted');
});

test('namespaces not labelled as ours are never force-deleted', async () => {
  const { m, kube, advance } = setup();
  await m.handlePullRequest(prPayload('opened'));
  kube.provision(NS, SHA1, { managed: false });
  await m.handlePullRequest(prPayload('closed', { state: 'closed' }));
  advance(60 * 60_000);
  await m.reconcile('acme/Demo_App', 7);
  assert.deepEqual(kube.deleted, []);
});

test('GitHub outages do not break the lifecycle, and a deleted comment is re-posted', async () => {
  const { m, gh, kube, advance } = setup();
  gh.failNext = new Error('502 Bad Gateway');
  const p = await m.handlePullRequest(prPayload('opened'));
  assert.equal(p.status, 'provisioning');

  gh.comments.clear(); // someone deleted the bot's comment
  kube.provision(NS, SHA1);
  advance(30_000);
  await m.reconcile('acme/Demo_App', 7);
  assert.match(gh.commentFor('acme/Demo_App', 7)[0], /ready/);
});

test('final cost comes from OpenCost when configured, metered cost when it is down', async () => {
  for (const [opencost, expected] of [[{ ok: true, body: { data: [{ [NS]: { cpuCost: 1, ramCost: 0.5, pvCost: 0.25, totalCost: 1.75 } }] } }, 'opencost'], [{ ok: false }, 'metered']]) {
    const urls = [];
    const fetchImpl = async (url) => { urls.push(String(url)); return { ok: opencost.ok, status: opencost.ok ? 200 : 503, json: async () => opencost.body }; };
    const gh = new FakeGitHub();
    const kube = new FakeKube();
    let clock = Date.parse('2026-12-01T09:00:00Z');
    const m = new PreviewManager({ config: testConfig({ cost: { opencostUrl: 'http://opencost.opencost:9003' } }), github: gh, kube, log: silentLog, now: () => clock, fetchImpl });
    await m.handlePullRequest(prPayload('opened'));
    await m.handlePullRequest(prPayload('closed', { state: 'closed' }));
    clock += HOUR;
    const done = await m.reconcile('acme/Demo_App', 7);
    assert.equal(done.finalCost.source, expected);
    if (expected === 'opencost') assert.equal(done.finalCost.total, 1.75);
    assert.match(urls[0], /window=2026-12-01T09%3A00%3A00Z%2C2026-12-01T10%3A00%3A00Z/);
    assert.match(urls[0], /aggregate=namespace/);
  }
});
