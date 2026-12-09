import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Verify GitHub's X-Hub-Signature-256 header against the raw request body.
 * Must run on the exact bytes received, before any JSON parsing.
 */
export function verifySignature(secret, rawBody, signatureHeader) {
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) return false;
  const expected = Buffer.from(
    'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex'),
  );
  const received = Buffer.from(signatureHeader);
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export function signPayload(secret, rawBody) {
  return 'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex');
}
