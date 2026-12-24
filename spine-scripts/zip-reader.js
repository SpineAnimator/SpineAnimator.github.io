(() => {
  'use strict';

  const DEFAULT_LIMITS = Object.freeze({
    maxArchiveBytes: 200 * 1024 * 1024,
    maxExpandedBytes: 200 * 1024 * 1024,
    maxFileBytes: 180 * 1024 * 1024,
    maxFiles: 300
  });

  function fail(message) { throw new Error('PSD2JSON ZIP: ' + message); }
  function viewOf(input) {
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    fail('archive bytes are required');
  }
  function u16(view, offset) {
    if (offset < 0 || offset + 2 > view.length) fail('truncated ZIP structure');
    return view[offset] | (view[offset + 1] << 8);
  }
  function u32(view, offset) {
    if (offset < 0 || offset + 4 > view.length) fail('truncated ZIP structure');
    return (view[offset] | (view[offset + 1] << 8) | (view[offset + 2] << 16) | (view[offset + 3] << 24)) >>> 0;
  }
  function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
      crc ^= byte;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }
  function safeName(name) {
    if (!name || name.includes('\\') || name.startsWith('/') ||
        /^[a-z][a-z0-9+.-]*:/i.test(name) ||
        name.split('/').some(part => part === '.' || part === '..' || part === '')) {
      fail('archive contains an unsafe file path: ' + name);
    }
    return name;
  }
  async function inflateRaw(bytes) {
    if (typeof DecompressionStream !== 'function') fail('this browser does not support ZIP deflate decompression');
    let stream;
    try { stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')); }
    catch (_) { fail('this browser does not support raw DEFLATE ZIP entries'); }
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function readZipEntries(input, inflate = inflateRaw, limits = {}) {
    const bytes = viewOf(input);
    const cap = {...DEFAULT_LIMITS, ...limits};
    if (bytes.length < 22 || bytes.length > cap.maxArchiveBytes) fail('archive is truncated or exceeds the compressed size limit');
    const min = Math.max(0, bytes.length - 22 - 0xffff);
    let eocd = -1;
    for (let i = bytes.length - 22; i >= min; i--) {
      if (u32(bytes, i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) fail('end-of-central-directory record is missing');
    if (u16(bytes, eocd + 4) !== 0 || u16(bytes, eocd + 6) !== 0) fail('multi-disk ZIP archives are unsupported');
    const diskCount = u16(bytes, eocd + 8), count = u16(bytes, eocd + 10);
    const centralSize = u32(bytes, eocd + 12), centralOffset = u32(bytes, eocd + 16);
    const commentLength = u16(bytes, eocd + 20);
    if (eocd + 22 + commentLength !== bytes.length) fail('ZIP end record has trailing or truncated comment data');
    if (diskCount !== count || count === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff)
      fail('ZIP64 or inconsistent entry counts are unsupported');
    if (count > cap.maxFiles) fail('archive contains too many files');
    if (centralOffset + centralSize !== eocd) fail('central directory bounds are invalid');

    const decoder = new TextDecoder('utf-8', {fatal:true});
    const records = [];
    const names = new Set();
    let cursor = centralOffset, expanded = 0;
    for (let index = 0; index < count; index++) {
      if (u32(bytes, cursor) !== 0x02014b50) fail('central directory entry is invalid');
      const flags = u16(bytes, cursor + 8), method = u16(bytes, cursor + 10);
      const expectedCrc = u32(bytes, cursor + 16), compressedSize = u32(bytes, cursor + 20);
      const uncompressedSize = u32(bytes, cursor + 24), nameLength = u16(bytes, cursor + 28);
      const extraLength = u16(bytes, cursor + 30), commentSize = u16(bytes, cursor + 32);
      const diskStart = u16(bytes, cursor + 34), externalAttributes = u32(bytes, cursor + 38);
      const localOffset = u32(bytes, cursor + 42);
      const end = cursor + 46 + nameLength + extraLength + commentSize;
      if (end > centralOffset + centralSize) fail('central directory entry is truncated');
      if (diskStart !== 0 || localOffset === 0xffffffff || compressedSize === 0xffffffff || uncompressedSize === 0xffffffff)
        fail('multi-disk and ZIP64 entries are unsupported');
      if (flags & 1) fail('encrypted ZIP entries are unsupported');
      if (method !== 0 && method !== 8) fail('unsupported compression method ' + method);
      if (uncompressedSize > cap.maxFileBytes) fail('archive entry exceeds the per-file size limit');
      const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
      let name;
      try { name = decoder.decode(nameBytes); } catch (_) { fail('archive filename is not valid UTF-8'); }
      cursor = end;
      if (name.endsWith('/')) continue;
      safeName(name);
      if (names.has(name)) fail('duplicate archive path: ' + name);
      names.add(name);
      const unixMode = externalAttributes >>> 16;
      if (((unixMode >>> 12) & 0xf) === 0xa) fail('symbolic links are not allowed in the archive');
      expanded += uncompressedSize;
      if (expanded > cap.maxExpandedBytes) fail('expanded archive exceeds the size limit');
      records.push({name,nameBytes,flags,method,expectedCrc,compressedSize,uncompressedSize,localOffset});
    }
    if (cursor !== centralOffset + centralSize) fail('central directory size does not match its entries');

    const result = new Map();
    for (const record of records) {
      const at = record.localOffset;
      if (u32(bytes, at) !== 0x04034b50) fail('local file header is invalid: ' + record.name);
      const localFlags = u16(bytes, at + 6), localMethod = u16(bytes, at + 8);
      const localNameLength = u16(bytes, at + 26), localExtraLength = u16(bytes, at + 28);
      if (localFlags !== record.flags || localMethod !== record.method) fail('local and central ZIP headers disagree: ' + record.name);
      const nameStart = at + 30, dataStart = nameStart + localNameLength + localExtraLength;
      const localName = bytes.subarray(nameStart, nameStart + localNameLength);
      if (localName.length !== record.nameBytes.length || localName.some((v,i)=>v!==record.nameBytes[i]))
        fail('local and central filenames disagree: ' + record.name);
      const dataEnd = dataStart + record.compressedSize;
      if (dataStart < nameStart || dataEnd > centralOffset) fail('compressed file data is truncated: ' + record.name);
      const packed = bytes.subarray(dataStart, dataEnd);
      let data;
      try { data = record.method === 0 ? new Uint8Array(packed) : await inflate(packed); }
      catch (error) { fail('could not decompress ' + record.name + ': ' + (error.message || error)); }
      if (!(data instanceof Uint8Array)) data = new Uint8Array(data);
      if (data.length !== record.uncompressedSize) fail('expanded size mismatch: ' + record.name);
      if (crc32(data) !== record.expectedCrc) fail('CRC checksum mismatch: ' + record.name);
      result.set(record.name, data);
    }
    return result;
  }

  const api = Object.freeze({readZipEntries, crc32});
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof globalThis !== 'undefined') globalThis.SAZipReader = api;
})();