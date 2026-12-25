import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker, { MAX_UPLOAD_BYTES, UPLOAD_CHUNK_BYTES } from '../workers/spine-psd-converter/worker.mjs';

const ORIGIN = 'https://spineanimator.github.io';

class MemoryKV {
  constructor() { this.values = new Map(); }
  async get(key, type) {
    const value = this.values.get(key);
    if (value === undefined) return null;
    if (type === 'json') return JSON.parse(typeof value === 'string' ? value : new TextDecoder().decode(value));
    if (type === 'arrayBuffer') {
      const bytes = value instanceof Uint8Array ? value : new TextEncoder().encode(String(value));
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    }
    return typeof value === 'string' ? value : new TextDecoder().decode(value);
  }
  async put(key, value) {
    if (value instanceof ArrayBuffer) this.values.set(key, new Uint8Array(value.slice(0)));
    else if (ArrayBuffer.isView(value)) this.values.set(key, new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)));
    else this.values.set(key, value);
  }
  async delete(key) { this.values.delete(key); }
  async list({ prefix }) {
    return { keys: [...this.values.keys()].filter(key => key.startsWith(prefix)).map(name => ({ name })) };
  }
}

function makeEnv(overrides = {}) {
  return {
    ADOBE_API_ENABLED: 'true',
    ALLOWED_ORIGIN: ORIGIN,
    ALLOWED_REPOSITORY: 'SpineAnimator/SpineAnimator.github.io',
    ALLOWED_WORKFLOW_REF: 'SpineAnimator/SpineAnimator.github.io/.github/workflows/psd-to-spine.yml@refs/heads/main',
    OIDC_AUDIENCE: '2spine-psd-converter',
    JOBS: new MemoryKV(),
    ...overrides
  };
}

function request(path, { method = 'GET', body, origin = ORIGIN, ip = '203.0.113.10', headers = {} } = {}) {
  return new Request('https://converter.test' + path, {
    method,
    headers: { origin, 'cf-connecting-ip': ip, ...headers },
    body
  });
}

test('chunked PSD upload creates a queued Cloud Photoshop job without requiring a public URL', async () => {
  const env = makeEnv();
  const bytes = new Uint8Array(64);
  bytes.set([0x38, 0x42, 0x50, 0x53]); // Photoshop PSD/PSB signature: 8BPS

  const created = await worker.fetch(request('/api/uploads', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fileName: 'total win.psd', size: bytes.byteLength })
  }), env);
  assert.equal(created.status, 201);
  const upload = await created.json();
  assert.match(upload.uploadId, /^[a-f0-9]{32}$/);
  assert.equal(upload.chunkSize, UPLOAD_CHUNK_BYTES);
  assert.equal(upload.partCount, 1);

  const part = await worker.fetch(request('/api/uploads/' + upload.uploadId + '/0', {
    method: 'PUT',
    headers: { 'content-type': 'application/octet-stream' },
    body: bytes
  }), env);
  assert.equal(part.status, 204);

  const completed = await worker.fetch(request('/api/uploads/' + upload.uploadId + '/complete', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ uploadedParts: [0] })
  }), env);
  assert.equal(completed.status, 202);
  const jobView = await completed.json();
  assert.equal(jobView.status, 'queued');

  const job = await env.JOBS.get('job:' + jobView.jobId, 'json');
  assert.equal(job.sourceUploadId, upload.uploadId);
  assert.equal(job.sourceFileName, 'source.psd');
  assert.equal(job.sourceSize, bytes.byteLength);
  assert.equal(job.sourceUrl, undefined);
});

test('PSD upload rejects invalid file signatures and incomplete chunks', async () => {
  const env = makeEnv();
  const created = await worker.fetch(request('/api/uploads', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fileName: 'bad.psb', size: 32 })
  }), env);
  const upload = await created.json();
  const invalid = new Uint8Array(32);
  const part = await worker.fetch(request('/api/uploads/' + upload.uploadId + '/0', {
    method: 'PUT',
    headers: { 'content-type': 'application/octet-stream' },
    body: invalid
  }), env);
  assert.equal(part.status, 415);

  const complete = await worker.fetch(request('/api/uploads/' + upload.uploadId + '/complete', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}'
  }), env);
  assert.equal(complete.status, 409);
  assert.equal((await complete.json()).error.code, 'UPLOAD_INCOMPLETE');
});

test('PSD upload enforces official origin, Adobe readiness, extension and size limit', async () => {
  const originEnv = makeEnv();
  const wrongOrigin = await worker.fetch(request('/api/uploads', {
    method: 'POST', origin: 'https://attacker.example',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fileName: 'source.psd', size: 32 })
  }), originEnv);
  assert.equal(wrongOrigin.status, 403);

  const disabledEnv = makeEnv({ ADOBE_API_ENABLED: 'false' });
  const disabled = await worker.fetch(request('/api/uploads', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fileName: 'source.psd', size: 32 })
  }), disabledEnv);
  assert.equal(disabled.status, 503);
  assert.equal((await disabled.json()).error.code, 'ADOBE_API_NOT_CONFIGURED');

  const env = makeEnv();
  const badExtension = await worker.fetch(request('/api/uploads', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fileName: 'source.zip', size: 32 })
  }), env);
  assert.equal(badExtension.status, 400);

  const tooLarge = await worker.fetch(request('/api/uploads', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fileName: 'source.psd', size: MAX_UPLOAD_BYTES + 1 })
  }), env);
  assert.equal(tooLarge.status, 413);
});

test('upload CORS preflight allows binary PUT requests', async () => {
  const response = await worker.fetch(request('/api/uploads', {
    method: 'OPTIONS',
    headers: { 'access-control-request-method': 'PUT', 'access-control-request-headers': 'content-type' }
  }), makeEnv());
  assert.equal(response.status, 204);
  assert.match(response.headers.get('access-control-allow-methods'), /PUT/);
});


test('PSD and PSB upload headers must match their declared extension and reserved bytes', async () => {
  for (const item of [
    { fileName: 'wrong.psd', version: 2, code: 'PSD_VERSION_MISMATCH' },
    { fileName: 'wrong.psb', version: 1, code: 'PSB_VERSION_MISMATCH' }
  ]) {
    const env = makeEnv();
    const created = await worker.fetch(request('/api/uploads', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fileName: item.fileName, size: 32 })
    }), env);
    const upload = await created.json();
    const bytes = new Uint8Array(32);
    bytes.set([0x38, 0x42, 0x50, 0x53, 0, item.version]);
    const response = await worker.fetch(request('/api/uploads/' + upload.uploadId + '/0', {
      method: 'PUT',
      headers: { 'content-type': 'application/octet-stream' },
      body: bytes
    }), env);
    assert.equal(response.status, 415);
    assert.equal((await response.json()).error.code, item.code);
  }

  const env = makeEnv();
  const created = await worker.fetch(request('/api/uploads', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fileName: 'reserved.psd', size: 32 })
  }), env);
  const upload = await created.json();
  const bytes = new Uint8Array(32);
  bytes.set([0x38, 0x42, 0x50, 0x53, 0, 1]);
  bytes[6] = 1;
  const response = await worker.fetch(request('/api/uploads/' + upload.uploadId + '/0', {
    method: 'PUT',
    headers: { 'content-type': 'application/octet-stream' },
    body: bytes
  }), env);
  assert.equal(response.status, 415);
  assert.equal((await response.json()).error.code, 'PSD_HEADER_RESERVED_INVALID');
});

test('upload part reader rejects oversized streamed bodies without content-length', async () => {
  const env = makeEnv();
  const created = await worker.fetch(request('/api/uploads', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fileName: 'small.psd', size: 32 })
  }), env);
  const upload = await created.json();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(33));
      controller.close();
    }
  });
  const part = await worker.fetch(new Request(
    'https://converter.test/api/uploads/' + upload.uploadId + '/0',
    {
      method: 'PUT',
      headers: { origin: ORIGIN, 'cf-connecting-ip': '203.0.113.10', 'content-type': 'application/octet-stream' },
      body: stream,
      duplex: 'half'
    }
  ), env);
  assert.equal(part.status, 413);
  assert.equal((await part.json()).error.code, 'UPLOAD_PART_TOO_LARGE');
});

test('active upload and queue operations stop when Adobe API is disabled mid-session', async () => {
  const env = makeEnv();
  const create = async (fileName) => {
    const response = await worker.fetch(request('/api/uploads', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fileName, size: 32 })
    }), env);
    return response.json();
  };
  const pending = await create('pending.psd');
  env.ADOBE_API_ENABLED = 'false';
  const blockedBytes = new Uint8Array(32);
  blockedBytes.set([0x38, 0x42, 0x50, 0x53, 0, 1]);
  const blockedPart = await worker.fetch(request('/api/uploads/' + pending.uploadId + '/0', {
    method: 'PUT',
    headers: { 'content-type': 'application/octet-stream' },
    body: blockedBytes
  }), env);
  assert.equal(blockedPart.status, 503);
  assert.equal((await blockedPart.json()).error.code, 'ADOBE_API_NOT_CONFIGURED');

  const completeEnv = makeEnv();
  const completeUpload = await worker.fetch(request('/api/uploads', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fileName: 'complete.psd', size: 32 })
  }), completeEnv);
  const completeSession = await completeUpload.json();
  const bytes = new Uint8Array(32);
  bytes.set([0x38, 0x42, 0x50, 0x53, 0, 1]);
  const part = await worker.fetch(request('/api/uploads/' + completeSession.uploadId + '/0', {
    method: 'PUT',
    headers: { 'content-type': 'application/octet-stream' },
    body: bytes
  }), completeEnv);
  assert.equal(part.status, 204);
  completeEnv.ADOBE_API_ENABLED = 'false';
  const complete = await worker.fetch(request('/api/uploads/' + completeSession.uploadId + '/complete', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ uploadedParts: [0] })
  }), completeEnv);
  assert.equal(complete.status, 503);
  assert.equal((await complete.json()).error.code, 'ADOBE_API_NOT_CONFIGURED');
});

test('internal queue claim remains disabled when Adobe readiness is turned off', () => {
  const source = readFileSync(new URL('../workers/spine-psd-converter/worker.mjs', import.meta.url), 'utf8');
  const claim = source.slice(source.indexOf('async function claimJob'), source.indexOf('async function completeJob'));
  assert.ok(claim.includes('ADOBE_API_ENABLED'));
});
