import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let zipReader;
try { zipReader = require('../zip-reader.js'); } catch (_) { zipReader = null; }

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function makeZip(entries, method = 8) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, value] of entries) {
    const nameBytes = Buffer.from(name);
    const raw = Buffer.from(value);
    const packed = method === 8 ? deflateRawSync(raw) : raw;
    const crc = crc32(raw);
    const local = Buffer.alloc(30 + nameBytes.length + packed.length);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBytes.length, 26);
    nameBytes.copy(local, 30); packed.copy(local, 30 + nameBytes.length);
    const central = Buffer.alloc(46 + nameBytes.length);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6); central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(offset, 42);
    nameBytes.copy(central, 46);
    locals.push(local); centrals.push(central); offset += local.length;
  }
  const centralBytes = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10); eocd.writeUInt32LE(centralBytes.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBytes, eocd]);
}

test('ZIP reader extracts deflated and stored files from the central directory', async () => {
  assert.ok(zipReader, 'zip-reader.js must exist');
  const bytes = makeZip([['total.json', '{"size":[2,3]}'], ['layers/a.png', 'png-bytes']]);
  const entries = await zipReader.readZipEntries(bytes, async data => new Uint8Array(require('node:zlib').inflateRawSync(data)));
  assert.equal(new TextDecoder().decode(entries.get('total.json')), '{"size":[2,3]}');
  assert.equal(new TextDecoder().decode(entries.get('layers/a.png')), 'png-bytes');
  const stored = await zipReader.readZipEntries(makeZip([['stored.txt', 'plain']], 0));
  assert.equal(new TextDecoder().decode(stored.get('stored.txt')), 'plain');
});

test('ZIP reader rejects traversal, duplicate names, encrypted entries and unsupported methods', async () => {
  assert.ok(zipReader, 'zip-reader.js must exist');
  await assert.rejects(zipReader.readZipEntries(makeZip([['../escape.png', 'x']])), /unsafe|path/i);
  await assert.rejects(zipReader.readZipEntries(makeZip([['same.json', '1'], ['same.json', '2']])), /duplicate/i);
  const encrypted = makeZip([['locked.json', '{}']]);
  encrypted.writeUInt16LE(1, 6);
  encrypted.writeUInt16LE(1, encrypted.length - 22 - 46 - Buffer.byteLength('locked.json') + 8);
  await assert.rejects(zipReader.readZipEntries(encrypted), /encrypted/i);
  const unsupported = makeZip([['odd.bin', 'x']], 99);
  await assert.rejects(zipReader.readZipEntries(unsupported), /compression|method/i);
});

test('ZIP reader rejects local/central header mismatches, invalid offsets and symbolic links', async () => {
  assert.ok(zipReader, 'zip-reader.js must exist');

  const localNameMismatch = makeZip([['valid.json', '{}']], 0);
  localNameMismatch[30] ^= 1;
  await assert.rejects(zipReader.readZipEntries(localNameMismatch), /local and central filenames disagree/i);

  const localFlagsMismatch = makeZip([['valid.json', '{}']], 0);
  localFlagsMismatch.writeUInt16LE(8, 6);
  await assert.rejects(zipReader.readZipEntries(localFlagsMismatch), /local and central ZIP headers disagree/i);

  const invalidOffset = makeZip([['valid.json', '{}']], 0);
  const centralOffset = invalidOffset.length - 22 - (46 + Buffer.byteLength('valid.json'));
  invalidOffset.writeUInt32LE(0xfffffff0, centralOffset + 42);
  await assert.rejects(zipReader.readZipEntries(invalidOffset), /truncated ZIP structure|local file header/i);

  const symbolicLink = makeZip([['link.json', '{}']], 0);
  const symlinkCentralOffset = symbolicLink.length - 22 - (46 + Buffer.byteLength('link.json'));
  symbolicLink.writeUInt32LE((0o120777 << 16) >>> 0, symlinkCentralOffset + 38);
  await assert.rejects(zipReader.readZipEntries(symbolicLink), /symbolic links are not allowed/i);
});

test('ZIP reader verifies CRC and rejects truncated archives and expansion bombs', async () => {
  assert.ok(zipReader, 'zip-reader.js must exist');
  const corrupt = makeZip([['data.json', '{"ok":true}']], 0);
  corrupt[30 + Buffer.byteLength('data.json')] ^= 0x01;
  await assert.rejects(zipReader.readZipEntries(corrupt), /CRC|checksum/i);
  await assert.rejects(zipReader.readZipEntries(Buffer.from([1, 2, 3])), /central|ZIP|archive/i);
  await assert.rejects(zipReader.readZipEntries(makeZip([['huge.txt', 'x'.repeat(1024)] ]), undefined, {maxExpandedBytes: 16}), /expanded|limit/i);
});
