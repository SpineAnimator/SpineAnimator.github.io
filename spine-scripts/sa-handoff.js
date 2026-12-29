(() => {
  'use strict';

  const DEFAULT_MAX_SOURCE_BYTES = 512 * 1024 * 1024;
  const PNG_DATA_URL = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;

  function fail(message) {
    throw new Error('SA source handoff: ' + message);
  }

  function bytesOf(value) {
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    fail('original PSD/PSB bytes are required');
  }

  function validatePsd(bytes, fileName, maxSourceBytes) {
    if (!Number.isSafeInteger(bytes.byteLength) || bytes.byteLength < 8 || bytes.byteLength > maxSourceBytes) {
      fail('source file is empty, truncated or exceeds the configured size limit');
    }
    if (String.fromCharCode(...bytes.subarray(0, 4)) !== '8BPS' ||
        bytes[4] !== 0 || ![1, 2].includes(bytes[5])) {
      fail('source does not have a valid PSD or PSB signature');
    }
    if (typeof fileName !== 'string' || fileName.length > 180 ||
        /[\\/\0]/.test(fileName) || !/\.(psd|psb)$/i.test(fileName)) {
      fail('source filename must be a simple PSD/PSB basename');
    }
  }

  function validateBounds(bounds, label, allowEmpty = false) {
    if (!bounds || !['x','y','width','height'].every(key => Number.isFinite(bounds[key])) ||
        (allowEmpty ? (bounds.width < 0 || bounds.height < 0) : (bounds.width <= 0 || bounds.height <= 0)) ||
        Math.abs(bounds.x) > 1000000 || Math.abs(bounds.y) > 1000000 ||
        bounds.width > 1000000 || bounds.height > 1000000) {
      fail(label + ' bounds are invalid');
    }
    return {x:bounds.x,y:bounds.y,width:bounds.width,height:bounds.height};
  }

  function validatePng(value, label) {
    if (typeof value !== 'string' || value.length > 32 * 1024 * 1024 || !PNG_DATA_URL.test(value)) {
      fail(label + ' must be a bounded PNG data URL');
    }
    return value;
  }

  async function sha256(bytes, cryptoImpl) {
    if (!cryptoImpl || !cryptoImpl.subtle) fail('WebCrypto SHA-256 is unavailable');
    const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const digest = new Uint8Array(await cryptoImpl.subtle.digest('SHA-256', copy));
    return [...digest].map(value => value.toString(16).padStart(2, '0')).join('');
  }

  async function createSourceEnvelope(input, options = {}) {
    if (!input || typeof input !== 'object') fail('source input is required');
    const bytes = bytesOf(input.fileBytes);
    const maxSourceBytes = options.maxSourceBytes || DEFAULT_MAX_SOURCE_BYTES;
    validatePsd(bytes, input.fileName, maxSourceBytes);
    const sourceSha256 = await sha256(bytes, options.cryptoImpl || globalThis.crypto);
    const receipt = input.conversionReceipt;
    if (!receipt || receipt.engine !== 'imagemagick+psd-tools') {
      fail('a server-side ImageMagick + psd-tools conversion receipt is required');
    }
    if (receipt.sourceSha256 !== sourceSha256) {
      fail('conversion receipt source SHA-256 does not match the original PSD/PSB bytes');
    }
    if (Array.isArray(input.unsupported) && input.unsupported.length) {
      fail('unsupported PSD features must be resolved before SA handoff');
    }
    if (input.compositeAudit && input.compositeAudit.status === 'mismatch') {
      fail('source composite audit reports a pixel mismatch');
    }
    const canvas = input.canvas;
    if (!canvas || !Number.isInteger(canvas.width) || !Number.isInteger(canvas.height) ||
        canvas.width < 1 || canvas.height < 1 || canvas.width * canvas.height > 25000000) {
      fail('source canvas dimensions are invalid');
    }
    if (!Array.isArray(input.layers) || !input.layers.length || input.layers.length > 250) {
      fail('one to 250 raster attachments are required');
    }
    if (!Array.isArray(input.sourceLayers) || input.sourceLayers.length > 1000) {
      fail('source layer map exceeds the 1000-record SA contract limit');
    }
    if (!Number.isInteger(receipt.layerCount) || receipt.layerCount !== input.layers.length ||
        !receipt.canvas || receipt.canvas.width !== canvas.width || receipt.canvas.height !== canvas.height ||
        !Number.isFinite(receipt.compositionParity) || receipt.compositionParity < 0.95) {
      fail('conversion receipt does not match the verified canvas, layer count or 95% composition gate');
    }
    const ids = new Set();
    const layers = input.layers.map((layer, index) => {
      if (!layer || typeof layer.id !== 'string' || !layer.id || ids.has(layer.id)) {
        fail('raster layers must have unique technical IDs');
      }
      ids.add(layer.id);
      if (typeof layer.sourceName !== 'string' || !Number.isInteger(layer.sourceIndex)) {
        fail('raster source identity metadata is incomplete');
      }
      if (layer.visible !== true) {
        fail('only visible layers may be raster attachments');
      }
      if (!Number.isFinite(layer.opacity) || layer.opacity < 0 || layer.opacity > 255) {
        fail('raster layer opacity is invalid');
      }
      if (!Array.isArray(layer.groupPath) || !layer.groupPath.every(part => typeof part === 'string')) {
        fail('raster layer group path is invalid');
      }
      return {
        id:layer.id, sourceName:layer.sourceName, sourceIndex:layer.sourceIndex,
        visible:layer.visible, opacity:layer.opacity, depth:Number(layer.depth)||0,
        groupPath:layer.groupPath.slice(),
        image:validatePng(layer.image,'layer '+index+' image'),
        bounds:validateBounds(layer.bounds,'layer '+index)
      };
    });
    const sourceLayers = input.sourceLayers.map((layer,index) => {
      if (!layer || typeof layer.sourceName !== 'string' ||
          !Number.isInteger(layer.sourceIndex) || typeof layer.visible !== 'boolean') {
        fail('source layer '+index+' identity metadata is incomplete');
      }
      return {
        id:String(layer.id || ('source-'+index)),
        sourceName:layer.sourceName,
        sourceIndex:layer.sourceIndex,
        sourceRecordId:layer.sourceRecordId === null || layer.sourceRecordId === undefined ? null : String(layer.sourceRecordId),
        kind:String(layer.kind || 'unknown'),
        visible:layer.visible,
        opacity:Number.isFinite(layer.opacity) ? layer.opacity : null,
        depth:Number.isFinite(layer.depth) ? layer.depth : 0,
        groupPath:Array.isArray(layer.groupPath) ? layer.groupPath.map(String) : [],
        bounds:layer.bounds ? validateBounds(layer.bounds,'source layer '+index,true) : null,
        selected:!!layer.selected,
        excludedReason:layer.excludedReason || null
      };
    });
    const composite = validatePng(input.composite,'composite');
    const audit = input.compositeAudit && typeof input.compositeAudit === 'object'
      ? {...input.compositeAudit} : {status:'not-checked',reason:'No pixel audit supplied'};
    return {
      schema:'symbiotyc.sa.source.v1',
      source:{
        fileName:input.fileName,
        format:input.fileName.toLowerCase().endsWith('.psb')?'psb':'psd',
        sha256:sourceSha256,
        bytes:bytes.byteLength,
        canvas:{width:canvas.width,height:canvas.height}
      },
      conversion:{
        engine:receipt.engine,
        sourceSha256,
        layerCount:receipt.layerCount,
        canvas:{width:receipt.canvas.width,height:receipt.canvas.height},
        compositionParity:receipt.compositionParity
      },
      fileName:input.fileName,
      image:composite,
      canvas:{width:canvas.width,height:canvas.height},
      sourceFileName:input.fileName,
      compositeAudit:audit,
      layers,
      sourceLayers,
      createdAt:new Date().toISOString()
    };
  }

  const api = Object.freeze({createSourceEnvelope});
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof globalThis !== 'undefined') globalThis.SASourceHandoff = api;
})();
