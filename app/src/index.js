import { loadConfig } from './config.js';
import { GitHubClient } from './github.js';
import { KubeClient } from './k8s.js';
import { JsonStore } from './store.js';
import { PreviewManager } from './previews.js';
import { createApp } from './server.js';
import { log } from './log.js';

const config = loadConfig();
const manager = new PreviewManager({
  config,
  github: new GitHubClient(config.github),
  kube: new KubeClient(config.k8s),
  store: new JsonStore(config.dataDir),
  log,
});

const server = createApp({
  manager,
  webhookSecret: config.github.webhookSecret,
  argocdWebhookUrl: config.argocdAppsetWebhookUrl,
  log,
});
server.listen(config.port, () => log.info('preview-controller listening', { port: config.port }));

// Reconcile loop: readiness, metering and teardown verification. Ticks never overlap.
let stopped = false;
let timer;
async function tick() {
  await manager.reconcileAll().catch((err) => log.error('reconcile loop failed', { err: err.message }));
  if (!stopped) timer = setTimeout(tick, config.reconcileIntervalSeconds * 1000);
}
tick();

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    stopped = true;
    clearTimeout(timer);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
