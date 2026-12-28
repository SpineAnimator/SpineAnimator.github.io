import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, createVerify, webcrypto } from 'node:crypto';
import { dispatchRunnerWorkflow } from '../workers/spine-psd-converter/worker.mjs';

globalThis.crypto ||= webcrypto;

test('GitHub App auth dispatches the PSD runner workflow immediately', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' }
  });
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith('/access_tokens'))
      return new Response(JSON.stringify({ token: 'installation-token' }), {
        status: 201, headers: { 'content-type': 'application/json' }
      });
    return new Response(null, { status: 204 });
  };
  try {
    const result = await dispatchRunnerWorkflow({
      GITHUB_APP_ID: '12345',
      GITHUB_APP_INSTALLATION_ID: '67890',
      GITHUB_APP_PRIVATE_KEY: privateKey,
      ALLOWED_REPOSITORY: 'SpineAnimator/SpineAnimator.github.io'
    });
    assert.deepEqual(result, { dispatched: true });
    assert.equal(calls.length, 2);
    const jwt = calls[0].init.headers.authorization.slice('Bearer '.length);
    const [header, payload, signature] = jwt.split('.');
    assert.equal(JSON.parse(Buffer.from(header, 'base64url').toString()).alg, 'RS256');
    assert.equal(JSON.parse(Buffer.from(payload, 'base64url').toString()).iss, '12345');
    const verifier = createVerify('RSA-SHA256');
    verifier.update(header + '.' + payload);
    verifier.end();
    assert.equal(verifier.verify(publicKey, Buffer.from(signature, 'base64url')), true);
    assert.equal(calls[1].url, 'https://api.github.com/repos/SpineAnimator/SpineAnimator.github.io/actions/workflows/psd-to-spine.yml/dispatches');
    assert.equal(calls[1].init.headers.authorization, 'Bearer installation-token');
    assert.deepEqual(JSON.parse(calls[1].init.body), { ref: 'main' });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('missing GitHub App credentials preserve the five-minute scheduled fallback', async () => {
  const result = await dispatchRunnerWorkflow({});
  assert.deepEqual(result, { dispatched: false, reason: 'github_app_not_configured' });
});
