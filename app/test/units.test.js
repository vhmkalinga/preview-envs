import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import { parseQuantity } from '../src/k8s.js';
import { podRequests, accumulate, priceUsage, emptyUsage } from '../src/cost.js';
import { verifySignature, signPayload } from '../src/webhook.js';
import { createAppJwt, GitHubClient } from '../src/github.js';
import { slug, duration, money } from '../src/format.js';

test('parseQuantity handles Kubernetes suffixes', () => {
  assert.equal(parseQuantity('250m'), 0.25);
  assert.equal(parseQuantity('2'), 2);
  assert.equal(parseQuantity('512Mi'), 512 * 1024 ** 2);
  assert.equal(parseQuantity('1Gi'), 1024 ** 3);
  assert.equal(parseQuantity('1G'), 1e9);
  assert.equal(parseQuantity(undefined), 0);
  assert.throws(() => parseQuantity('12Qx'));
});

test('podRequests uses max(sum of containers, largest init container)', () => {
  const pod = {
    spec: {
      initContainers: [{ resources: { requests: { cpu: '1', memory: '64Mi' } } }],
      containers: [
        { resources: { requests: { cpu: '100m', memory: '128Mi' } } },
        { resources: { requests: { cpu: '200m', memory: '128Mi' } } },
      ],
    },
  };
  const r = podRequests(pod);
  assert.equal(r.cpu, 1);
  assert.equal(r.mem, 256 * 1024 ** 2);
});

test('accumulate charges the previous footprint for the elapsed time', () => {
  const u = accumulate(emptyUsage(), { cpuCores: 2, memoryGb: 4, storageGb: 10 }, 30 * 60_000);
  assert.deepEqual(u, { cpuCoreHours: 1, memoryGbHours: 2, storageGbHours: 5 });
  assert.deepEqual(accumulate(u, null, 1e9), u, 'nothing running, nothing charged');
  const c = priceUsage(u, { cpuCoreHour: 0.03, memoryGbHour: 0.004, storageGbMonth: 0.073 });
  assert.ok(Math.abs(c.total - (0.03 + 0.008 + 0.0005)) < 1e-12);
});

test('webhook signatures are verified against the raw body', () => {
  const body = Buffer.from('{"action":"opened"}');
  const sig = signPayload('s3cret', body);
  assert.ok(verifySignature('s3cret', body, sig));
  assert.ok(!verifySignature('wrong', body, sig));
  assert.ok(!verifySignature('s3cret', Buffer.from('{"action":"closed"}'), sig));
  assert.ok(!verifySignature('s3cret', body, undefined));
  assert.ok(!verifySignature('s3cret', body, 'sha256=short'));
});

test('GitHub App JWT is RS256-signed with backdated iat', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs1', format: 'pem' });
  const jwt = createAppJwt('12345', pem, 1_000_000);
  const [h, p, s] = jwt.split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'RS256', typ: 'JWT' });
  assert.deepEqual(JSON.parse(Buffer.from(p, 'base64url')), { iat: 999_940, exp: 1_000_540, iss: '12345' });
  const v = createVerify('RSA-SHA256');
  v.update(`${h}.${p}`);
  assert.ok(v.verify(publicKey, s, 'base64url'));
});

test('installation tokens are cached until close to expiry', async () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  let now = Date.parse('2026-12-01T00:00:00Z');
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(`${init.method} ${new URL(url).pathname}`);
    const body = url.endsWith('/access_tokens')
      ? { token: `tok-${calls.length}`, expires_at: new Date(now + 3_600_000).toISOString() }
      : { id: 555 };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  const gh = new GitHubClient({ appId: '1', privateKey: privateKey.export({ type: 'pkcs1', format: 'pem' }), fetchImpl, now: () => now });
  assert.equal(await gh.createComment(9, 'o/r', 3, 'hi'), 555);
  await gh.createComment(9, 'o/r', 3, 'again');
  now += 56 * 60_000; // inside the 5-minute refresh window
  await gh.createComment(9, 'o/r', 3, 'later');
  assert.deepEqual(calls, [
    'POST /app/installations/9/access_tokens', 'POST /repos/o/r/issues/3/comments',
    'POST /repos/o/r/issues/3/comments',
    'POST /app/installations/9/access_tokens', 'POST /repos/o/r/issues/3/comments',
  ]);
});

test('formatting helpers', () => {
  assert.equal(slug('My_Great.Repo'), 'my-great-repo');
  assert.equal(slug('a'.repeat(40)).length, 30);
  assert.equal(duration(125_000), '2m 5s');
  assert.equal(duration(50 * 3_600_000), '2d 2h');
  assert.equal(money(0.0123), '$0.0123');
  assert.equal(money(12.5), '$12.50');
});
