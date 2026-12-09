import { readFileSync } from 'node:fs';

function required(env, name) {
  const v = env[name];
  if (!v) throw new Error(`Missing required environment variable ${name}`);
  return v;
}

function num(env, name, fallback) {
  const v = env[name];
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number, got "${v}"`);
  return n;
}

/**
 * All runtime configuration comes from the environment so the same image runs
 * locally, in tests and in the cluster (where the Helm chart sets these).
 */
export function loadConfig(env = process.env) {
  const privateKey = env.GITHUB_PRIVATE_KEY
    ?? (env.GITHUB_PRIVATE_KEY_PATH ? readFileSync(env.GITHUB_PRIVATE_KEY_PATH, 'utf8') : undefined);

  return {
    port: num(env, 'PORT', 8080),
    dataDir: env.DATA_DIR ?? './data',

    github: {
      appId: required(env, 'GITHUB_APP_ID'),
      privateKey: privateKey ?? required(env, 'GITHUB_PRIVATE_KEY'),
      webhookSecret: required(env, 'GITHUB_WEBHOOK_SECRET'),
      apiUrl: env.GITHUB_API_URL ?? 'https://api.github.com',
    },

    preview: {
      // pr-42.<baseDomain>; with nip.io this needs no DNS at all.
      baseDomain: required(env, 'PREVIEW_BASE_DOMAIN'),
      scheme: env.PREVIEW_SCHEME ?? 'https',
      // Must match the ApplicationSet template: namespace = `${prefix}${repo-name}-pr-${number}`.
      namespacePrefix: env.PREVIEW_NAMESPACE_PREFIX ?? 'preview-',
      // Optional: link failed previews to their ArgoCD Application.
      argocdUrl: env.ARGOCD_URL || null,
      // Optional: only PRs carrying this label get a preview (mirror it in the ApplicationSet).
      label: env.PREVIEW_LABEL || null,
      // After a PR closes, ArgoCD should prune the namespace. If it is still
      // there after this long, the controller deletes it itself.
      teardownGraceSeconds: num(env, 'TEARDOWN_GRACE_SECONDS', 600),
    },

    // Optional: forward pull_request webhooks to ArgoCD's ApplicationSet controller so
    // previews are created/deleted immediately instead of on its next poll.
    argocdAppsetWebhookUrl: env.ARGOCD_APPSET_WEBHOOK_URL || null,

    reconcileIntervalSeconds: num(env, 'RECONCILE_INTERVAL_SECONDS', 30),

    cost: {
      // If set, final costs come from OpenCost's allocation API; otherwise the
      // controller's own request-based metering is used.
      opencostUrl: env.OPENCOST_URL || null,
      // Defaults are on-demand AWS us-east-1 rates (the same defaults OpenCost ships with).
      cpuCoreHour: num(env, 'PRICE_CPU_CORE_HOUR', 0.031611),
      memoryGbHour: num(env, 'PRICE_MEMORY_GB_HOUR', 0.004237),
      storageGbMonth: num(env, 'PRICE_STORAGE_GB_MONTH', 0.08),
      currency: env.COST_CURRENCY ?? 'USD',
    },

    k8s: {
      apiUrl: env.KUBE_API_URL ?? 'https://kubernetes.default.svc',
      tokenPath: env.KUBE_TOKEN_PATH ?? '/var/run/secrets/kubernetes.io/serviceaccount/token',
    },
  };
}
