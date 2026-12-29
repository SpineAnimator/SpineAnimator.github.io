import test from 'node:test';
import assert from 'node:assert/strict';
import worker, { MAX_UPLOAD_BYTES, UPLOAD_CHUNK_BYTES } from '../workers/spine-psd-converter/worker.mjs';

const ORIGIN = 'https://spineanimator.github.io';

class MemoryKV {
  constructor() { this.values = new Map(); }
  async get(key, type) {
    const value = this.values.get(key);
    if (value === undefined) return null;
    if (type === 'json') return typeof value === 'string' ? JSON.parse(value) : value;
    if (type === 'arrayBuffer') {
      const bytes = value instanceof Uint8Array ? value : Buffer.from(String(value));
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    }
    return String(value);
  }
  async put(key, value) { this.values.set(key, value); }
  async delete(key) { this.values.delete(key); }
  async list({ prefix }) {
    return { keys: [...this.values.keys()].filter(key => key.startsWith(prefix)).map(name => ({ name })) };
  }
}

function req(path, { method = 'GET', body, origin = ORIGIN, headers = {} } = {}) {
  return new Request('https://converter.test' + path, {
    method,
    headers: { origin, 'cf-connecting-ip': '203.0.113.42', ...headers },
    body
  });
}

function env() {
  return {
    ALLOWED_ORIGIN: ORIGIN,
    ALLOWED_REPOSITORY: 'SpineAnimator/SpineAnimator.github.io',
    ALLOWED_WORKFLOW_REF: 'SpineAnimator/SpineAnimator.github.io/.github/workflows/psd-to-spine.yml@refs/heads/main',
    OIDC_AUDIENCE: '2spine-psd-converter',
    JOBS: new MemoryKV()
  };
}

test('health advertises direct psd-tools layer extraction', async () => {
  const response = await worker.fetch(req('/health'), env());
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.service, 'spine-psd-converter');
  assert.equal(data.enabled, true);
  assert.equal(data.engine, 'psd-tools');
  assert.equal(data.compositing, false);
  assert.equal(data.imageMagick, false);
  assert.equal(data.layerExport, 'raw-topil-png');
  assert.deepEqual(data.formats, ['psd', 'psb']);
  assert.equal(data.maxUploadBytes, MAX_UPLOAD_BYTES);
});

test('PSD and PSB uploads are accepted without Adobe credentials or feature flags', async () => {
  const e = env();
  for (const fileName of ['artwork.psd', 'artwork.psb']) {
    const response = await worker.fetch(req('/api/uploads', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fileName, size: 64 })
    }), e);
    assert.equal(response.status, 201);
    const upload = await response.json();
    assert.match(upload.uploadId, /^[a-f0-9]{32}$/);
    assert.equal(upload.chunkSize, UPLOAD_CHUNK_BYTES);
    assert.equal(upload.partCount, 1);
  }
});

test('chunked upload validates the PSD signature and queues the source for the server runner', async () => {
  const e = env();
  const bytes = new Uint8Array(64);
  bytes.set([0x38, 0x42, 0x50, 0x53]);
  const created = await worker.fetch(req('/api/uploads', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fileName: 'character.psd', size: bytes.byteLength })
  }), e);
  assert.equal(created.status, 201);
  const upload = await created.json();

  const part = await worker.fetch(req('/api/uploads/' + upload.uploadId + '/0', {
    method: 'PUT',
    headers: { 'content-type': 'application/octet-stream' },
    body: bytes
  }), e);
  assert.equal(part.status, 204);

  const completed = await worker.fetch(req('/api/uploads/' + upload.uploadId + '/complete', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ uploadedParts: [0] })
  }), e);
  assert.equal(completed.status, 202);
  const queued = await completed.json();
  assert.equal(queued.status, 'queued');
  const job = await e.JOBS.get('job:' + queued.jobId, 'json');
  assert.equal(job.sourceUploadId, upload.uploadId);
  assert.equal(job.sourceFileName, 'source.psd');
  assert.equal(job.sourceSize, 64);
});

test('upload rejects wrong origin, invalid extension and files above 90 MiB', async () => {
  const e = env();
  const wrong = await worker.fetch(req('/api/uploads', {
    method: 'POST', origin: 'https://evil.example',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fileName: 'a.psd', size: 64 })
  }), e);
  assert.equal(wrong.status, 403);

  const ext = await worker.fetch(req('/api/uploads', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fileName: 'a.zip', size: 64 })
  }), e);
  assert.equal(ext.status, 400);

  const big = await worker.fetch(req('/api/uploads', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ fileName: 'a.psb', size: MAX_UPLOAD_BYTES + 1 })
  }), e);
  assert.equal(big.status, 413);
});
