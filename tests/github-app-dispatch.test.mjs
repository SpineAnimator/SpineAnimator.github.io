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


test('Worker streams completed private GitHub Actions artifact through authenticated proxy', async () => {
  const { default: worker } = await import('../workers/spine-psd-converter/worker.mjs');
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' }
  });
  const values = new Map();
  const env = {
    ALLOWED_ORIGIN: 'https://spineanimator.github.io',
    ALLOWED_REPOSITORY: 'SpineAnimator/SpineAnimator.github.io',
    GITHUB_APP_ID: '12345',
    GITHUB_APP_INSTALLATION_ID: '67890',
    GITHUB_APP_PRIVATE_KEY: privateKey,
    JOBS: {
      async get(key, type) {
        const value = values.get(key);
        if (value === undefined) return null;
        return type === 'json' ? JSON.parse(value) : value;
      },
      async put(key, value) { values.set(key, value); },
      async delete(key) { values.delete(key); },
      async list({ prefix }) { return { keys: [...values.keys()].filter(k => k.startsWith(prefix)).map(name => ({ name })) }; }
    }
  };
  const jobId = 'a'.repeat(32);
  values.set('job:' + jobId, JSON.stringify({
    jobId, status: 'succeeded', resultArtifactId: 98765, resultSha256: 'b'.repeat(64),
    layerCount: 2, canvas: { width: 64, height: 64 }, engine: 'adobe-photoshop-uxp'
  }));
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith('/access_tokens'))
      return new Response(JSON.stringify({ token: 'installation-token' }), { status: 201 });
    return new Response(Buffer.from([0x50, 0x4b, 0x03, 0x04, ...Buffer.from('private-spine-artifact')]), {
      status: 200, headers: { 'content-type': 'application/zip' }
    });
  };
  try {
    const response = await worker.fetch(new Request('https://converter.test/api/jobs/' + jobId + '/download', {
      headers: { origin: 'https://spineanimator.github.io' }
    }), env);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(calls[1].url, 'https://api.github.com/repos/SpineAnimator/SpineAnimator.github.io/actions/artifacts/98765/zip');
    assert.equal(calls[1].init.headers.authorization, 'Bearer installation-token');
    assert.deepEqual([...new Uint8Array(await response.arrayBuffer()).subarray(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
