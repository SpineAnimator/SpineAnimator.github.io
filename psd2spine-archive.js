(function (root) {
  'use strict';

  const MAX_ENTRIES = 512;
  const MAX_TOTAL_BYTES = 220 * 1024 * 1024;
  const decoder = new TextDecoder('utf-8', { fatal: true });

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc ^= bytes[i];
      for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function safeArchivePath(name) {
    if (!name || name.startsWith('/') || name.includes('\\') || /^[a-z]+:/i.test(name) ||
        name.split('/').some(part => !part || part === '.' || part === '..')) {
      throw new Error('PSD-to-Spine ZIP contains an unsafe path: ' + String(name).slice(0, 120));
    }
    return name;
  }

  function readStoredZip(buffer) {
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 22 || buffer.byteLength > MAX_TOTAL_BYTES)
      throw new Error('PSD-to-Spine ZIP is empty or exceeds the 220 MB limit.');
    const view = new DataView(buffer);
    const minEocd = Math.max(0, buffer.byteLength - 22 - 65535);
    let eocd = -1;
    for (let p = buffer.byteLength - 22; p >= minEocd; p--) {
      if (view.getUint32(p, true) === 0x06054b50) { eocd = p; break; }
    }
    if (eocd < 0) throw new Error('PSD-to-Spine ZIP directory is missing.');
    const disk = view.getUint16(eocd + 4, true);
    const centralDisk = view.getUint16(eocd + 6, true);
    const diskEntries = view.getUint16(eocd + 8, true);
    const count = view.getUint16(eocd + 10, true);
    const centralSize = view.getUint32(eocd + 12, true);
    const centralOffset = view.getUint32(eocd + 16, true);
    const commentLength = view.getUint16(eocd + 20, true);
    if (disk || centralDisk || diskEntries !== count || !count || count > MAX_ENTRIES ||
        count === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff ||
        centralOffset + centralSize !== eocd || eocd + 22 + commentLength !== buffer.byteLength) {
      throw new Error('PSD-to-Spine ZIP directory is inconsistent or uses unsupported ZIP64 features.');
    }

    const entries = new Map();
    const ranges = [];
    let cursor = centralOffset;
    let totalBytes = 0;
    for (let index = 0; index < count; index++) {
      if (cursor + 46 > eocd || view.getUint32(cursor, true) !== 0x02014b50)
        throw new Error('PSD-to-Spine ZIP central directory entry is corrupt.');
      const flags = view.getUint16(cursor + 8, true);
      const method = view.getUint16(cursor + 10, true);
      const expectedCrc = view.getUint32(cursor + 16, true);
      const compressedSize = view.getUint32(cursor + 20, true);
      const uncompressedSize = view.getUint32(cursor + 24, true);
      const nameLength = view.getUint16(cursor + 28, true);
      const extraLength = view.getUint16(cursor + 30, true);
      const commentSize = view.getUint16(cursor + 32, true);
      const startDisk = view.getUint16(cursor + 34, true);
      const externalAttributes = view.getUint32(cursor + 38, true);
      const localOffset = view.getUint32(cursor + 42, true);
      const recordEnd = cursor + 46 + nameLength + extraLength + commentSize;
      if (recordEnd > eocd || (flags & 1) || (flags & 8) || method !== 0 || startDisk ||
          compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff ||
          compressedSize !== uncompressedSize) {
        throw new Error('PSD-to-Spine ZIP must contain unencrypted, stored (uncompressed) files only.');
      }
      const unixMode = externalAttributes >>> 16;
      if (((unixMode >>> 12) & 0xf) === 0xa) throw new Error('PSD-to-Spine ZIP symlinks are not allowed.');
      const name = safeArchivePath(decoder.decode(new Uint8Array(buffer, cursor + 46, nameLength)));
      if (entries.has(name)) throw new Error('PSD-to-Spine ZIP contains a duplicate path: ' + name);
      if (localOffset + 30 > centralOffset || view.getUint32(localOffset, true) !== 0x04034b50)
        throw new Error('PSD-to-Spine ZIP local header is corrupt: ' + name);
      const localFlags = view.getUint16(localOffset + 6, true);
      const localMethod = view.getUint16(localOffset + 8, true);
      const localCrc = view.getUint32(localOffset + 14, true);
      const localCompressed = view.getUint32(localOffset + 18, true);
      const localUncompressed = view.getUint32(localOffset + 22, true);
      const localNameLength = view.getUint16(localOffset + 26, true);
      const localExtraLength = view.getUint16(localOffset + 28, true);
      const localName = decoder.decode(new Uint8Array(buffer, localOffset + 30, localNameLength));
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      const dataEnd = dataStart + compressedSize;
      if (localName !== name || localFlags !== flags || localMethod !== method ||
          dataEnd > centralOffset || dataEnd > buffer.byteLength ||
          localCrc !== expectedCrc || localCompressed !== compressedSize || localUncompressed !== uncompressedSize) {
        throw new Error('PSD-to-Spine ZIP local and central records disagree: ' + name);
      }
      const bytes = new Uint8Array(buffer, dataStart, compressedSize);
      if (crc32(bytes) !== expectedCrc) throw new Error('PSD-to-Spine ZIP CRC32 check failed: ' + name);
      totalBytes += bytes.byteLength;
      if (totalBytes > MAX_TOTAL_BYTES) throw new Error('PSD-to-Spine ZIP expands beyond the 220 MB safety limit.');
      entries.set(name, new Uint8Array(bytes));
      ranges.push([localOffset, dataEnd, name]);
      cursor = recordEnd;
    }
    if (cursor !== centralOffset + centralSize) throw new Error('PSD-to-Spine ZIP central directory size is invalid.');
    ranges.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < ranges.length; i++) {
      if (ranges[i][0] < ranges[i - 1][1]) throw new Error('PSD-to-Spine ZIP entries overlap.');
    }
    return entries;
  }

  function loadImage(url, label) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Photoshop UXP PNG could not be decoded: ' + label));
      image.src = url;
    });
  }

  function toDataUrl(bytes) {
    const blob = new Blob([bytes], { type: 'image/png' });
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Could not read exported PNG data.'));
      reader.readAsDataURL(blob);
    });
  }

  async function importArchive(buffer) {
    const entries = readStoredZip(buffer);
    const metadataBytes = entries.get('psd2json.json');
    const compositeBytes = entries.get('composite.png');
    const manifestBytes = entries.get('layers_manifest.json');
    if (!metadataBytes || !compositeBytes || !manifestBytes)
      throw new Error('Photoshop package must include psd2json.json, layers_manifest.json and composite.png.');
    let metadata, manifest;
    try {
      metadata = JSON.parse(decoder.decode(metadataBytes));
      manifest = JSON.parse(decoder.decode(manifestBytes));
    } catch (_) {
      throw new Error('Photoshop package metadata is not valid UTF-8 JSON.');
    }
    const width = Number(metadata.canvas?.width);
    const height = Number(metadata.canvas?.height);
    if (metadata.schema !== 'symbiotyc.psd2spine.v1' || !Number.isInteger(width) ||
        !Number.isInteger(height) || width < 1 || height < 1 || width * height > 25000000 ||
        !Array.isArray(metadata.layers) || metadata.layers.length < 1 || metadata.layers.length > 250) {
      throw new Error('Photoshop package schema, canvas or visible layer count is invalid.');
    }
    if (manifest.validation?.passed !== true || !Number.isFinite(manifest.validation?.compositionParity) || manifest.validation.compositionParity < 0.95)
      throw new Error('Photoshop package did not pass the 95% composition parity gate.');
    const compositeUrl = URL.createObjectURL(new Blob([compositeBytes], { type: 'image/png' }));
    let composite;
    try {
      const compositeImage = await loadImage(compositeUrl, 'composite.png');
      if (compositeImage.naturalWidth !== width || compositeImage.naturalHeight !== height)
        throw new Error('Photoshop composite dimensions do not match the source canvas.');
      composite = document.createElement('canvas');
      composite.width = width;
      composite.height = height;
      const context = composite.getContext('2d', { alpha: true });
      if (!context) throw new Error('Browser could not create the Photoshop composite preview.');
      context.drawImage(compositeImage, 0, 0);
    } finally {
      URL.revokeObjectURL(compositeUrl);
    }

    const ids = new Set();
    const layers = [];
    for (const item of metadata.layers) {
      const id = String(item.id || '');
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(id) || ids.has(id))
        throw new Error('Photoshop package has an invalid or duplicate layer ID.');
      ids.add(id);
      const bounds = item.bounds;
      if (!bounds || !Number.isInteger(bounds.x) || !Number.isInteger(bounds.y) ||
          !Number.isInteger(bounds.width) || !Number.isInteger(bounds.height) ||
          bounds.width < 1 || bounds.height < 1 || Math.abs(bounds.x) > 50000 || Math.abs(bounds.y) > 50000)
        throw new Error('Photoshop package has invalid pixel bounds for layer: ' + id);
      const path = 'images/' + id + '.png';
      const png = entries.get(path);
      if (!png || png.length < 24 || [137,80,78,71,13,10,26,10].some((n, i) => png[i] !== n))
        throw new Error('Photoshop package is missing a valid PNG for layer: ' + id);
      const pngView = new DataView(png.buffer, png.byteOffset, png.byteLength);
      if (String.fromCharCode(...png.slice(12, 16)) !== 'IHDR' ||
          pngView.getUint32(16, false) !== bounds.width || pngView.getUint32(20, false) !== bounds.height)
        throw new Error('Photoshop PNG dimensions do not match manifest bounds for layer: ' + id);
      const imageUrl = URL.createObjectURL(new Blob([png], { type: 'image/png' }));
      try {
        const image = await loadImage(imageUrl, id);
        layers.push({
          id, name: String(item.name || id), bounds: { ...bounds },
          hierarchy: Array.isArray(item.hierarchy) ? item.hierarchy.map(String) : [],
          image: await toDataUrl(png),
          sourceLayerIds: Array.isArray(item.sourceLayerIds) ? item.sourceLayerIds.map(String) : [id],
          alphaStats: item.alphaStats || null
        });
        if (image.naturalWidth !== bounds.width || image.naturalHeight !== bounds.height)
          throw new Error('Decoded Photoshop PNG dimensions changed for layer: ' + id);
      } finally {
        URL.revokeObjectURL(imageUrl);
      }
    }
    return {
      width, height, composite, layers,
      sourceName: String(metadata.sourceName || 'Photoshop PSD'),
      sourceFormat: 'Adobe Photoshop API v2 / UXP',
      mode: 'RGB',
      layerCount: layers.length,
      sourceOrigin: 'Adobe Photoshop API v2',
      compositionVerified: true,
      loadedBytes: buffer.byteLength,
      manifest
    };
  }

  const api = { crc32, safeArchivePath, readStoredZip, importArchive };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.SpinePSD2JSONArchive = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
