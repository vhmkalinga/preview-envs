import { readFileSync } from 'node:fs';

/**
 * Tiny in-cluster Kubernetes client over fetch. The pod's service-account CA is
 * trusted through NODE_EXTRA_CA_CERTS (set by the Helm chart), so plain fetch works.
 */
export class KubeClient {
  constructor({ apiUrl, tokenPath, fetchImpl = fetch }) {
    this.apiUrl = apiUrl.replace(/\/$/, '');
    this.tokenPath = tokenPath;
    this.fetch = fetchImpl;
  }

  // Projected service-account tokens rotate, so re-read the file on every call.
  #token() {
    return readFileSync(this.tokenPath, 'utf8').trim();
  }

  async #request(method, path, { allow404 = false } = {}) {
    const res = await this.fetch(this.apiUrl + path, {
      method,
      headers: { authorization: `Bearer ${this.#token()}`, accept: 'application/json' },
    });
    if (allow404 && res.status === 404) return null;
    if (!res.ok) throw new Error(`Kubernetes ${method} ${path} -> ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return res.json();
  }

  getNamespace(name) {
    return this.#request('GET', `/api/v1/namespaces/${name}`, { allow404: true });
  }

  deleteNamespace(name) {
    return this.#request('DELETE', `/api/v1/namespaces/${name}`, { allow404: true });
  }

  async listPods(ns) {
    return (await this.#request('GET', `/api/v1/namespaces/${ns}/pods`)).items;
  }

  async listPvcs(ns) {
    return (await this.#request('GET', `/api/v1/namespaces/${ns}/persistentvolumeclaims`)).items;
  }

  async listDeployments(ns) {
    return (await this.#request('GET', `/apis/apps/v1/namespaces/${ns}/deployments`)).items;
  }

  async listStatefulSets(ns) {
    return (await this.#request('GET', `/apis/apps/v1/namespaces/${ns}/statefulsets`)).items;
  }

  async listJobs(ns) {
    return (await this.#request('GET', `/apis/batch/v1/namespaces/${ns}/jobs`)).items;
  }
}

/** Parse a Kubernetes quantity ("250m", "1.5", "512Mi", "1G") to a plain number of base units. */
export function parseQuantity(q) {
  if (q === undefined || q === null || q === '') return 0;
  const m = String(q).trim().match(/^([0-9.]+)([a-zA-Z]*)$/);
  if (!m) throw new Error(`Unparseable quantity: ${q}`);
  const n = Number(m[1]);
  const factors = {
    '': 1, m: 1e-3, k: 1e3, M: 1e6, G: 1e9, T: 1e12,
    Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3, Ti: 1024 ** 4,
  };
  if (!(m[2] in factors)) throw new Error(`Unknown quantity suffix in ${q}`);
  return n * factors[m[2]];
}

/**
 * Inspect a preview namespace and decide whether it is serving `expectedSha`.
 * Every Deployment must be rolled out, carry the expected commit annotation and
 * have all replicas available; StatefulSets must be ready; the seed Job (if any)
 * must have succeeded. Returns { ready, failed, reason }.
 */
export async function namespaceReadiness(kube, ns, expectedSha) {
  const nsObj = await kube.getNamespace(ns);
  if (!nsObj) return { ready: false, failed: false, reason: 'namespace not created yet' };

  const [deployments, statefulsets, jobs] = await Promise.all([
    kube.listDeployments(ns), kube.listStatefulSets(ns), kube.listJobs(ns),
  ]);
  if (deployments.length === 0) return { ready: false, failed: false, reason: 'no deployments yet' };

  for (const job of jobs) {
    const failedCond = job.status?.conditions?.find((c) => c.type === 'Failed' && c.status === 'True');
    if (failedCond) return { ready: false, failed: true, reason: `job ${job.metadata.name} failed: ${failedCond.message ?? failedCond.reason}` };
  }
  for (const d of deployments) {
    const sha = d.spec?.template?.metadata?.annotations?.['preview.platform/sha'];
    if (expectedSha && sha && sha !== expectedSha) return { ready: false, failed: false, reason: `${d.metadata.name} still on ${sha.slice(0, 7)}` };
    const want = d.spec?.replicas ?? 1;
    const s = d.status ?? {};
    const rolledOut = (s.observedGeneration ?? 0) >= d.metadata.generation
      && (s.updatedReplicas ?? 0) === want && (s.availableReplicas ?? 0) === want;
    if (!rolledOut) {
      const stuck = s.conditions?.find((c) => c.type === 'Progressing' && c.reason === 'ProgressDeadlineExceeded');
      if (stuck) return { ready: false, failed: true, reason: `${d.metadata.name}: rollout exceeded its progress deadline` };
      return { ready: false, failed: false, reason: `${d.metadata.name} rolling out` };
    }
  }
  for (const s of statefulsets) {
    if ((s.status?.readyReplicas ?? 0) < (s.spec?.replicas ?? 1)) return { ready: false, failed: false, reason: `${s.metadata.name} not ready` };
  }
  for (const job of jobs) {
    if (!job.status?.succeeded) return { ready: false, failed: false, reason: `job ${job.metadata.name} running` };
  }
  return { ready: true, failed: false, reason: 'all workloads ready' };
}
