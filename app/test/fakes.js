// In-memory stand-ins for GitHub and the Kubernetes API.

export class FakeGitHub {
  constructor() {
    this.comments = new Map(); // id -> { repo, issue, body }
    this.deployments = new Map(); // id -> { ref, environment, statuses: [] }
    this.nextId = 1;
    this.failNext = null;
  }
  #maybeFail() {
    if (this.failNext) { const e = this.failNext; this.failNext = null; throw e; }
  }
  async createComment(_inst, repo, issue, body) {
    this.#maybeFail();
    const id = this.nextId++;
    this.comments.set(id, { repo, issue, body });
    return id;
  }
  async updateComment(_inst, _repo, id, body) {
    this.#maybeFail();
    if (!this.comments.has(id)) throw Object.assign(new Error('Not Found'), { status: 404 });
    this.comments.get(id).body = body;
  }
  async createDeployment(_inst, _repo, d) {
    this.#maybeFail();
    const id = this.nextId++;
    this.deployments.set(id, { ...d, statuses: [] });
    return id;
  }
  async setDeploymentStatus(_inst, _repo, id, s) {
    this.#maybeFail();
    this.deployments.get(id).statuses.push(s);
  }
  commentFor(repo, issue) {
    return [...this.comments.values()].filter((c) => c.repo === repo && c.issue === issue).map((c) => c.body);
  }
}

export class FakeKube {
  constructor() {
    this.namespaces = new Map(); // name -> { ns, pods, pvcs, deployments, statefulsets, jobs }
    this.deleted = [];
  }
  /** Simulate ArgoCD syncing a preview: namespace, 1 web pod, 1 db pod, 1 PVC, a seed job. */
  provision(name, sha, { ready = true, managed = true } = {}) {
    this.namespaces.set(name, {
      ns: { metadata: { name, labels: managed ? { 'app.kubernetes.io/managed-by': 'preview-controller' } : {} }, status: { phase: 'Active' } },
      pods: [
        pod('web', '250m', '256Mi'),
        pod('postgres', '250m', '512Mi'),
        { ...pod('seed', '100m', '128Mi'), status: { phase: 'Succeeded' } },
      ],
      pvcs: [{ status: { capacity: { storage: '1Gi' } } }],
      deployments: [deployment('web', sha, ready)],
      statefulsets: [{ metadata: { name: 'postgres' }, spec: { replicas: 1 }, status: { readyReplicas: ready ? 1 : 0 } }],
      jobs: [{ metadata: { name: 'seed' }, status: ready ? { succeeded: 1 } : {} }],
    });
  }
  rollout(name, sha, ready) {
    this.namespaces.get(name).deployments = [deployment('web', sha, ready)];
  }
  async getNamespace(n) { return this.namespaces.get(n)?.ns ?? null; }
  async deleteNamespace(n) { this.deleted.push(n); this.namespaces.delete(n); }
  async listPods(n) { return this.namespaces.get(n)?.pods ?? []; }
  async listPvcs(n) { return this.namespaces.get(n)?.pvcs ?? []; }
  async listDeployments(n) { return this.namespaces.get(n)?.deployments ?? []; }
  async listStatefulSets(n) { return this.namespaces.get(n)?.statefulsets ?? []; }
  async listJobs(n) { return this.namespaces.get(n)?.jobs ?? []; }
}

function pod(name, cpu, memory) {
  return {
    metadata: { name },
    spec: { nodeName: 'node-1', containers: [{ name, resources: { requests: { cpu, memory } } }] },
    status: { phase: 'Running' },
  };
}

function deployment(name, sha, ready) {
  return {
    metadata: { name, generation: 2 },
    spec: { replicas: 1, template: { metadata: { annotations: { 'preview.platform/sha': sha } } } },
    status: { observedGeneration: 2, updatedReplicas: ready ? 1 : 0, availableReplicas: ready ? 1 : 0 },
  };
}

export function testConfig(overrides = {}) {
  return {
    preview: { baseDomain: '203.0.113.10.nip.io', scheme: 'http', namespacePrefix: 'preview-', label: null, teardownGraceSeconds: 600, argocdUrl: null, ...overrides.preview },
    cost: { opencostUrl: null, cpuCoreHour: 0.031611, memoryGbHour: 0.004237, storageGbMonth: 0.08, currency: 'USD', ...overrides.cost },
  };
}

export function prPayload(action, { number = 7, sha = 'a'.repeat(40), labels = [], state = 'open', label } = {}) {
  return {
    action,
    label: label ? { name: label } : undefined,
    installation: { id: 99 },
    repository: { full_name: 'acme/Demo_App' },
    pull_request: { number, state, title: 'Add checkout page', user: { login: 'octocat' }, head: { sha, ref: 'feature/checkout' }, labels: labels.map((name) => ({ name })) },
  };
}
