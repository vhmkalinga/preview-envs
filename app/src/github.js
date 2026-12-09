import { createSign } from 'node:crypto';

const b64url = (buf) => Buffer.from(buf).toString('base64url');

/** Build the short-lived RS256 JWT that authenticates as the GitHub App itself. */
export function createAppJwt(appId, privateKeyPem, nowSeconds = Math.floor(Date.now() / 1000)) {
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  // iat is backdated 60s to tolerate clock drift; GitHub caps exp at 10 minutes.
  const payload = b64url(JSON.stringify({ iat: nowSeconds - 60, exp: nowSeconds + 540, iss: String(appId) }));
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  return `${header}.${payload}.${signer.sign(privateKeyPem, 'base64url')}`;
}

export class GitHubError extends Error {
  constructor(status, method, path, body) {
    super(`GitHub ${method} ${path} -> ${status}: ${body.slice(0, 300)}`);
    this.status = status;
  }
}

/**
 * Minimal GitHub REST client: just the calls this app needs, authenticated
 * with per-installation tokens that are cached until shortly before expiry.
 */
export class GitHubClient {
  constructor({ appId, privateKey, apiUrl = 'https://api.github.com', fetchImpl = fetch, now = () => Date.now() }) {
    this.appId = appId;
    this.privateKey = privateKey;
    this.apiUrl = apiUrl.replace(/\/$/, '');
    this.fetch = fetchImpl;
    this.now = now;
    this.tokens = new Map(); // installationId -> { token, expiresAt }
  }

  async #request(method, path, { token, body } = {}) {
    const res = await this.fetch(this.apiUrl + path, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
        'user-agent': 'preview-controller',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) throw new GitHubError(res.status, method, path, text);
    return text ? JSON.parse(text) : null;
  }

  async installationToken(installationId) {
    const cached = this.tokens.get(installationId);
    if (cached && cached.expiresAt - 5 * 60_000 > this.now()) return cached.token;
    const jwt = createAppJwt(this.appId, this.privateKey, Math.floor(this.now() / 1000));
    const data = await this.#request('POST', `/app/installations/${installationId}/access_tokens`, { token: jwt });
    this.tokens.set(installationId, { token: data.token, expiresAt: Date.parse(data.expires_at) });
    return data.token;
  }

  async #as(installationId, method, path, body) {
    const token = await this.installationToken(installationId);
    return this.#request(method, path, { token, body });
  }

  async createComment(installationId, repo, issueNumber, body) {
    const c = await this.#as(installationId, 'POST', `/repos/${repo}/issues/${issueNumber}/comments`, { body });
    return c.id;
  }

  async updateComment(installationId, repo, commentId, body) {
    await this.#as(installationId, 'PATCH', `/repos/${repo}/issues/comments/${commentId}`, { body });
  }

  /** A transient GitHub Deployment gives the PR a native "View deployment" button. */
  async createDeployment(installationId, repo, { ref, environment, description }) {
    const d = await this.#as(installationId, 'POST', `/repos/${repo}/deployments`, {
      ref,
      environment,
      description,
      auto_merge: false,
      required_contexts: [],
      transient_environment: true,
      production_environment: false,
    });
    return d.id;
  }

  async setDeploymentStatus(installationId, repo, deploymentId, { state, environmentUrl, description }) {
    await this.#as(installationId, 'POST', `/repos/${repo}/deployments/${deploymentId}/statuses`, {
      state,
      environment_url: environmentUrl,
      description,
    });
  }
}
