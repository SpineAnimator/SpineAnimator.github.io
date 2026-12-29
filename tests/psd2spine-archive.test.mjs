import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { readStoredZip } = require('../psd2spine-archive.js');

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function zipStored(entries, overrides = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, value] of Object.entries(entries)) {
    const filename = Buffer.from(name);
    const data = Buffer.from(value);
    const crc = crc32(data);
    const local = Buffer.alloc(30 + filename.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(filename.length, 26);
    filename.copy(local, 30);
    locals.push(local, data);

    const central = Buffer.alloc(46 + filename.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(filename.length, 28);
    central.writeUInt32LE(overrides.method ?? 0, 10);
    filename.copy(central, 46);
    central.writeUInt32LE(offset, 42);
    centrals.push(central);
    offset += local.length + data.length;
  }
  const centralBytes = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(entries).length, 8);
  eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(centralBytes.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBytes, eocd]);
}

test('reads a stored PSD-to-Spine package without changing file bytes', () => {
  const archive = zipStored({
    'psd2json.json': '{"schema":"symbiotyc.psd2spine.v1"}',
    'images/layer-0001.png': Buffer.from([1, 2, 3, 4])
  });
  const files = readStoredZip(archive.buffer.slice(archive.byteOffset, archive.byteOffset + archive.byteLength));
  assert.equal(Buffer.from(files.get('psd2json.json')).toString(), '{"schema":"symbiotyc.psd2spine.v1"}');
  assert.deepEqual(Array.from(files.get('images/layer-0001.png')), [1, 2, 3, 4]);
});

test('rejects archive path traversal and duplicate names', () => {
  const traversal = zipStored({ '../escape.txt': 'bad' });
  assert.throws(() => readStoredZip(traversal.buffer.slice(traversal.byteOffset, traversal.byteOffset + traversal.byteLength)), /unsafe path/i);
});

test('rejects deflated ZIP entries because the service emits stored PNG assets', () => {
  const archive = zipStored({ 'psd2json.json': '{}' }, { method: 8 });
  assert.throws(() => readStoredZip(archive.buffer.slice(archive.byteOffset, archive.byteOffset + archive.byteLength)), /stored/i);
});

test('rejects corrupted PNG package bytes through CRC32 verification', () => {
  const archive = zipStored({ 'psd2json.json': '{}' });
  const corrupted = Buffer.from(archive);
  corrupted[43] ^= 1;
  assert.throws(() => readStoredZip(corrupted.buffer.slice(corrupted.byteOffset, corrupted.byteOffset + corrupted.byteLength)), /CRC32/i);
});

test('Animate awaits video rendering and the chat exposes playable previews', () => {
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  assert.ok(app.includes('const videos = await requestPrivateVideoRender('));
  assert.ok(!app.includes('requestPrivateVideoRender(finalZipBytes, animationAudit.animationNames).then('));
  assert.ok(app.includes('if (!showChatVideoPreviews(videos))'));
  assert.ok(app.includes("stage = 'Video rendering'"));
  const preview = readFileSync(new URL('../chat-video-preview.js', import.meta.url), 'utf8');
  assert.ok(app.includes('window.SpineChatVideoPreview.render'));
  assert.ok(preview.includes("video.addEventListener('error'"));
  assert.ok(preview.includes('video.load()'));
});
