import { JsonStore } from './store.js';
import { namespaceReadiness } from './k8s.js';
import { sampleNamespace, accumulate, emptyUsage, priceUsage, fetchOpenCost } from './cost.js';
import { renderComment } from './comments.js';
import { slug } from './format.js';

const OPEN_ACTIONS = new Set(['opened', 'reopened', 'synchronize', 'ready_for_review']);

/**
 * Owns the lifecycle of every preview:
 *
 *   provisioning ──► ready ──(push)──► provisioning ...
 *        │              │
 *        └─► failed ◄───┘          (any) ──(PR closed)──► tearing_down ──► deleted
 *
 * ArgoCD (ApplicationSet pull-request generator) does the actual creating and
 * pruning. This class observes the cluster, reports to GitHub and meters cost.
 */
export class PreviewManager {
  constructor({ config, github, kube, store = new JsonStore(null), log, now = () => Date.now(), fetchImpl = fetch }) {
    this.cfg = config;
    this.github = github;
    this.kube = kube;
    this.store = store;
    this.log = log;
    this.now = now;
    this.fetch = fetchImpl;
    this.locks = new Map();
  }

  namespaceFor(repo, number) {
    return `${this.cfg.preview.namespacePrefix}${slug(repo.split('/')[1])}-pr-${number}`;
  }

  urlFor(repo, number) {
    const { scheme, baseDomain } = this.cfg.preview;
    return `${scheme}://pr-${number}-${slug(repo.split('/')[1])}.${baseDomain}`;
  }

  /** Serialise all work on one preview so webhooks and the reconcile loop never interleave. */
  #withLock(key, fn) {
    const prev = this.locks.get(key) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    this.locks.set(key, next);
    return next.finally(() => { if (this.locks.get(key) === next) this.locks.delete(key); });
  }

  #wantsPreview(pr) {
    const label = this.cfg.preview.label;
    return !label || (pr.labels ?? []).some((l) => l.name === label);
  }

  // ── webhooks ──────────────────────────────────────────────────────────────

  async handlePullRequest(payload) {
    const { action, pull_request: pr, repository, installation } = payload;
    const repo = repository.full_name;
    const key = JsonStore.key(repo, pr.number);
    const labelEvent = (action === 'labeled' || action === 'unlabeled')
      && this.cfg.preview.label && payload.label?.name === this.cfg.preview.label;

    return this.#withLock(key, async () => {
      if (action === 'closed' || (action === 'unlabeled' && labelEvent)) {
        return this.#beginTeardown(repo, pr.number);
      }
      const startsPreview = OPEN_ACTIONS.has(action) || (action === 'labeled' && labelEvent);
      if (!startsPreview || pr.state !== 'open' || !this.#wantsPreview(pr)) return null;
      return this.#deploy(repo, pr, installation.id);
    });
  }

  async #deploy(repo, pr, installationId) {
    const t = this.now();
    let p = this.store.get(repo, pr.number);
    const sameCommit = p && p.headSha === pr.head.sha && !['deleted', 'tearing_down'].includes(p.status);
    if (sameCommit) return p; // duplicate delivery

    if (!p || p.status === 'deleted') {
      // New preview (or a reopened PR after a full teardown): start a fresh cost ledger.
      p = {
        repo,
        number: pr.number,
        title: pr.title,
        author: pr.user?.login,
        namespace: this.namespaceFor(repo, pr.number),
        url: this.urlFor(repo, pr.number),
        createdAt: t,
        usage: emptyUsage(),
        lastRates: null,
        lastSampleAt: null,
        deploys: 0,
        commentId: p?.commentId ?? null,
      };
    }
    Object.assign(p, {
      installationId,
      title: pr.title,
      headSha: pr.head.sha,
      branch: pr.head.ref,
      status: 'provisioning',
      statusReason: null,
      lastDeployStartedAt: t,
      readyAt: null,
      closedAt: null,
      deletedAt: null,
      finalCost: null,
      deploys: (p.deploys ?? 0) + 1,
    });
    this.store.put(p);
    this.log.info('preview deploying', { repo, pr: p.number, sha: p.headSha, ns: p.namespace });

    await this.#safe('create deployment', async () => {
      p.deploymentId = await this.github.createDeployment(installationId, repo, {
        ref: p.headSha,
        environment: `preview/pr-${p.number}`,
        description: `Preview for PR #${p.number}`,
      });
      await this.github.setDeploymentStatus(installationId, repo, p.deploymentId, {
        state: 'in_progress', environmentUrl: p.url, description: 'Deploying',
      });
    });
    await this.#publishComment(p);
    return this.store.put(p);
  }

  async #beginTeardown(repo, number) {
    const p = this.store.get(repo, number);
    if (!p || ['tearing_down', 'deleted'].includes(p.status)) return p;
    p.status = 'tearing_down';
    p.closedAt = this.now();
    this.store.put(p);
    this.log.info('preview tearing down', { repo, pr: number, ns: p.namespace });
    if (p.deploymentId) {
      await this.#safe('deactivate deployment', () => this.github.setDeploymentStatus(p.installationId, repo, p.deploymentId, {
        state: 'inactive', description: 'PR closed',
      }));
    }
    await this.#publishComment(p);
    return this.store.put(p);
  }

  // ── reconcile loop ────────────────────────────────────────────────────────

  async reconcileAll() {
    const active = this.store.all().filter((p) => p.status !== 'deleted');
    for (const p of active) {
      await this.#withLock(JsonStore.key(p.repo, p.number), () => this.reconcile(p.repo, p.number))
        .catch((err) => this.log.error('reconcile failed', { repo: p.repo, pr: p.number, err: err.message }));
    }
  }

  async reconcile(repo, number) {
    const p = this.store.get(repo, number);
    if (!p || p.status === 'deleted') return p;

    await this.#meter(p);

    if (p.status === 'provisioning' || p.status === 'failed') {
      const r = await namespaceReadiness(this.kube, p.namespace, p.headSha);
      if (r.ready) await this.#markReady(p);
      else if (r.failed && p.status !== 'failed') await this.#markFailed(p, r.reason);
      else p.statusReason = r.reason;
    } else if (p.status === 'tearing_down') {
      await this.#checkTeardown(p);
    }
    return this.store.put(p);
  }

  async #meter(p) {
    const t = this.now();
    p.usage = accumulate(p.usage, p.lastRates, p.lastSampleAt ? t - p.lastSampleAt : 0);
    const exists = await this.kube.getNamespace(p.namespace);
    p.lastRates = exists ? await sampleNamespace(this.kube, p.namespace) : null;
    p.lastSampleAt = t;
  }

  async #markReady(p) {
    p.status = 'ready';
    p.statusReason = null;
    p.readyAt = this.now();
    this.log.info('preview ready', { repo: p.repo, pr: p.number, sha: p.headSha, secondsToReady: (p.readyAt - p.lastDeployStartedAt) / 1000 });
    if (p.deploymentId) {
      await this.#safe('deployment success', () => this.github.setDeploymentStatus(p.installationId, p.repo, p.deploymentId, {
        state: 'success', environmentUrl: p.url, description: 'Preview is live',
      }));
    }
    await this.#publishComment(p);
  }

  async #markFailed(p, reason) {
    p.status = 'failed';
    p.statusReason = reason;
    this.log.warn('preview failed', { repo: p.repo, pr: p.number, reason });
    if (p.deploymentId) {
      await this.#safe('deployment failure', () => this.github.setDeploymentStatus(p.installationId, p.repo, p.deploymentId, {
        state: 'failure', environmentUrl: p.url, description: reason.slice(0, 140),
      }));
    }
    await this.#publishComment(p);
  }

  async #checkTeardown(p) {
    const ns = await this.kube.getNamespace(p.namespace);
    if (ns) {
      const overdue = this.now() - p.closedAt > this.cfg.preview.teardownGraceSeconds * 1000;
      const managed = ns.metadata?.labels?.['app.kubernetes.io/managed-by'] === 'preview-controller';
      if (overdue && managed && ns.status?.phase !== 'Terminating') {
        this.log.warn('namespace outlived teardown grace period, deleting it', { ns: p.namespace });
        await this.kube.deleteNamespace(p.namespace);
      }
      return;
    }
    p.status = 'deleted';
    p.deletedAt = this.now();
    p.lastRates = null;
    p.finalCost = await this.#finalCost(p);
    this.log.info('preview deleted', { repo: p.repo, pr: p.number, cost: p.finalCost.total, source: p.finalCost.source });
    await this.#publishComment(p);
  }

  async #finalCost(p) {
    if (this.cfg.cost.opencostUrl) {
      try {
        const oc = await fetchOpenCost(this.cfg.cost.opencostUrl, p.namespace, p.createdAt, p.deletedAt, this.fetch);
        if (oc) return oc;
      } catch (err) {
        this.log.warn('OpenCost unavailable, using metered cost', { err: err.message });
      }
    }
    return { ...priceUsage(p.usage, this.cfg.cost), source: 'metered' };
  }

  // ── reporting ─────────────────────────────────────────────────────────────

  /** Cost of a preview as of now: final if deleted, metered-to-date otherwise. */
  costOf(p) {
    if (p.finalCost) return p.finalCost;
    const usage = accumulate(p.usage, p.lastRates, p.lastSampleAt ? this.now() - p.lastSampleAt : 0);
    return { ...priceUsage(usage, this.cfg.cost), source: 'metered' };
  }

  async #publishComment(p) {
    const body = renderComment(p, { prices: this.cfg.cost, argocdUrl: this.cfg.preview.argocdUrl, now: this.now() });
    await this.#safe('publish comment', async () => {
      if (p.commentId) {
        try {
          return await this.github.updateComment(p.installationId, p.repo, p.commentId, body);
        } catch (err) {
          if (err.status !== 404) throw err; // comment was deleted by a human: post a new one
        }
      }
      p.commentId = await this.github.createComment(p.installationId, p.repo, p.number, body);
    });
  }

  // GitHub being briefly unavailable must never wedge the lifecycle: log and move on.
  async #safe(what, fn) {
    try {
      await fn();
    } catch (err) {
      this.log.error(`github: ${what} failed`, { err: err.message });
    }
  }
}
