(function (root) {
  'use strict';
  const MAX_DOCUMENT_PIXELS = 25000000;
  const MAX_LAYERS = 250;
  const MAX_IMAGE_BYTES = 180 * 1024 * 1024;

  function safePath(value) {
    if (typeof value !== 'string' || !value.trim()) throw new Error('PSD2JSON layer has no PNG path.');
    let path;
    try { path = decodeURIComponent(value); } catch (_) { throw new Error('PSD2JSON contains an invalid encoded PNG path.'); }
    path = path.replace(/^\.\//, '');
    if (path.startsWith('/') || path.includes('\\') || /^[a-z]+:/i.test(path) ||
        path.split('/').some(part => !part || part === '.' || part === '..'))
      throw new Error('PSD2JSON contains an unsafe PNG path: ' + value);
    if (!/\.png$/i.test(path)) throw new Error('PSD2JSON layer image is not a PNG: ' + value);
    return path;
  }

  function isPassThrough(mode) { return ['pass through', 'pass-through', 'passthrough'].includes(String(mode || '').toLowerCase()); }

  function makeUniqueId(name, index, used) {
    const base = String(name || 'layer_' + index).replace(/[^\w.-]/g, '_').slice(0, 70) || 'layer_' + index;
    let id = base, suffix = 1;
    while (used.has(id)) id = base + '_' + suffix++;
    used.add(id);
    return id;
  }

  function flattenLayers(layers, output, pathNames) {
    if (!Array.isArray(layers)) throw new Error('PSD2JSON layers must be an array.');
    for (const layer of layers) {
      if (layer && layer.visible === false) continue;
      if (!layer || typeof layer !== 'object' || typeof layer.name !== 'string' ||
          !Number.isInteger(layer.index) || layer.index < 0 || typeof layer.set !== 'boolean')
        throw new Error('PSD2JSON contains invalid layer metadata.');
      if (layer.set) {
        const groupMode = String(layer.blendMode || '').toLowerCase();
        if (groupMode !== 'normal' && !isPassThrough(groupMode))
          throw new Error('Unsupported Photoshop blend mode on PSD2JSON group "' + layer.name + '": ' + layer.blendMode + '. Merge/rasterize this group in Photoshop before export.');
        if (!Array.isArray(layer.layers)) throw new Error('PSD2JSON group is missing its child layers: ' + layer.name);
        flattenLayers(layer.layers, output, pathNames.concat(layer.name));
        continue;
      }
      if (layer.empty === true) continue;
      if (layer.empty !== false || !Array.isArray(layer.bounds) || layer.bounds.length !== 4)
        throw new Error('PSD2JSON raster layer is missing bounds or empty-state metadata: ' + layer.name);
      const [left, top, right, bottom] = layer.bounds.map(Number);
      if (![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top)
        throw new Error('PSD2JSON layer has invalid bounds: ' + layer.name);
      const mode = String(layer.blendMode || '').toLowerCase();
      if (mode !== 'normal')
        throw new Error('Unsupported Photoshop blend mode in PSD2JSON layer "' + layer.name + '": ' + layer.blendMode + '. Rasterize it in Photoshop before export.');
      output.push({
        name: layer.name,
        index: layer.index,
        path: safePath(layer.path),
        bounds: { x: left, y: top, width: right - left, height: bottom - top },
        hierarchy: pathNames.concat(layer.name)
      });
      if (output.length > MAX_LAYERS) throw new Error('PSD2JSON package exceeds the 250 visible-layer limit.');
    }
  }

  function validateDocument(metadata) {
    if (!metadata || typeof metadata !== 'object' || !Array.isArray(metadata.size) ||
        metadata.size.length !== 2 || !Array.isArray(metadata.layers))
      throw new Error('Selected JSON is not a PSD2JSON document.');
    const width = Number(metadata.size[0]), height = Number(metadata.size[1]);
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
        width * height > MAX_DOCUMENT_PIXELS)
      throw new Error('PSD2JSON document dimensions are invalid or exceed 25 megapixels.');
    if (metadata.options?.flattenOpacity !== true)
      throw new Error('Re-export with PSD2JSON option flattenOpacity=true so each PNG contains the original layer opacity.');
    const layers = [];
    flattenLayers(metadata.layers, layers, []);
    if (!layers.length) throw new Error('PSD2JSON contains no non-empty visible raster layers.');
    return { width, height, layers };
  }

  function fileIndex(fileList) {
    const map = new Map();
    let total = 0;
    for (const file of Array.from(fileList || [])) {
      const key = String(file.webkitRelativePath || file.name || '').replace(/^\/+/, '');
      if (!key) continue;
      if (file.size > MAX_IMAGE_BYTES) throw new Error('PSD2JSON package contains an oversized file.');
      total += file.size;
      if (total > MAX_IMAGE_BYTES) throw new Error('PSD2JSON package exceeds the 180 MB upload limit.');
      if (map.has(key)) throw new Error('PSD2JSON package contains duplicate file paths: ' + key);
      map.set(key, file);
    }
    return map;
  }

  function findImage(files, path) {
    if (files.has(path)) return files.get(path);
    const matches = Array.from(files.entries()).filter(([key]) => key.split('/').pop() === path.split('/').pop());
    if (matches.length === 1) return matches[0][1];
    if (matches.length > 1) throw new Error('Ambiguous PSD2JSON image filename: ' + path);
    throw new Error('PSD2JSON PNG is missing: ' + path + '. Select the JSON and all exported PNG files together.');
  }

  async function readPngDimensions(file) {
    if (!file || typeof file.slice !== 'function') throw new Error('PSD2JSON image file is unreadable.');
    const bytes = await file.slice(0, 24).arrayBuffer();
    if (bytes.byteLength !== 24) throw new Error('PSD2JSON layer image is truncated: ' + file.name);
    const view = new DataView(bytes);
    const signature = [137, 80, 78, 71, 13, 10, 26, 10];
    for (let i = 0; i < signature.length; i++)
      if (view.getUint8(i) !== signature[i]) throw new Error('PSD2JSON layer asset is not a valid PNG: ' + file.name);
    if (view.getUint32(8, false) !== 13 ||
        String.fromCharCode(view.getUint8(12), view.getUint8(13), view.getUint8(14), view.getUint8(15)) !== 'IHDR')
      throw new Error('PSD2JSON PNG header is invalid: ' + file.name);
    const width = view.getUint32(16, false), height = view.getUint32(20, false);
    if (!width || !height || width * height > MAX_DOCUMENT_PIXELS)
      throw new Error('PSD2JSON PNG dimensions are invalid: ' + file.name);
    return { width, height };
  }

  function dataURL(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Could not read PSD2JSON PNG: ' + file.name));
      reader.onload = () => resolve(String(reader.result));
      reader.readAsDataURL(file);
    });
  }

  function loadImage(url, name) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('PSD2JSON PNG could not be decoded: ' + name));
      image.src = url;
    });
  }

  async function importFiles(fileList) {
    const files = fileIndex(fileList);
    const jsonFiles = Array.from(files.entries()).filter(([key]) => /\.json$/i.test(key));
    const manifestFiles = jsonFiles.filter(([key]) => /(^|\/)layers_manifest\.json$/i.test(key));
    const metadataFiles = jsonFiles.filter(([key]) => !/(^|\/)layers_manifest\.json$/i.test(key));
    if (metadataFiles.length !== 1 || manifestFiles.length > 1)
      throw new Error('Select one PSD2JSON metadata JSON, its optional layers_manifest.json, and all PNG layer files.');
    const [jsonName, jsonFile] = metadataFiles[0];
    let metadata, manifest = null;
    try { metadata = JSON.parse(await jsonFile.text()); }
    catch (_) { throw new Error('PSD2JSON metadata is not valid JSON: ' + jsonName); }
    if (manifestFiles.length) {
      const [manifestName, manifestFile] = manifestFiles[0];
      try { manifest = JSON.parse(await manifestFile.text()); }
      catch (_) { throw new Error('PSD2JSON layer manifest is not valid JSON: ' + manifestName); }
      if (!manifest || typeof manifest !== 'object' || !Array.isArray(manifest.layers))
        throw new Error('PSD2JSON layer manifest has an invalid structure: ' + manifestName);
    }
    const parsedDocument = validateDocument(metadata);
    if (manifest) {
      const manifestCanvas = manifest.canvas;
      if (!manifestCanvas || Number(manifestCanvas.width) !== parsedDocument.width ||
          Number(manifestCanvas.height) !== parsedDocument.height ||
          manifest.format !== 'PSD2JSON' ||
          Number(manifest.layerCount) !== parsedDocument.layers.length ||
          manifest.layers.length !== parsedDocument.layers.length)
        throw new Error('PSD2JSON layer manifest does not match the imported document canvas or layer count.');
      for (let i = 0; i < parsedDocument.layers.length; i++) {
        const source = parsedDocument.layers[i];
        const sidecar = manifest.layers[i];
        const bounds = sidecar && sidecar.bounds;
        if (!sidecar || sidecar.name !== source.name || Number(sidecar.index) !== source.index ||
            !bounds || Number(bounds.x) !== source.bounds.x || Number(bounds.y) !== source.bounds.y ||
            Number(bounds.width) !== source.bounds.width || Number(bounds.height) !== source.bounds.height)
          throw new Error('PSD2JSON layer manifest does not match layer metadata at position ' + i + '.');
      }
    }
    const canvas = document.createElement('canvas');
    canvas.width = parsedDocument.width;
    canvas.height = parsedDocument.height;
    const context = canvas.getContext('2d', { alpha: true, willReadFrequently: true });
    if (!context) throw new Error('Browser could not create the PSD2JSON preview canvas.');
    const outputLayers = [];
    const usedIds = new Set();
    for (const item of parsedDocument.layers) {
      const file = findImage(files, item.path);
      if (!/\.png$/i.test(file.name || item.path)) throw new Error('PSD2JSON layer image must be PNG: ' + item.path);
      const pngSize = await readPngDimensions(file);
      const url = await dataURL(file);
      const image = await loadImage(url, item.path);
      const expectedWidth = Math.round(item.bounds.width);
      const expectedHeight = Math.round(item.bounds.height);
      if (pngSize.width !== image.naturalWidth || pngSize.height !== image.naturalHeight)
        throw new Error('PSD2JSON PNG header dimensions do not match decoded image: ' + item.path);
      if (Math.abs(image.naturalWidth - expectedWidth) > 1 || Math.abs(image.naturalHeight - expectedHeight) > 1)
        throw new Error('PSD2JSON bounds do not match PNG dimensions for "' + item.name + '". Re-export the package without resizing layer images.');
      context.drawImage(image, item.bounds.x, item.bounds.y);
      outputLayers.push({
        id: makeUniqueId(item.name, item.index, usedIds),
        sourceIndex: item.index,
        image: url,
        bounds: item.bounds,
        name: item.name,
        hierarchy: item.hierarchy
      });
    }
    return {
      width: parsedDocument.width,
      height: parsedDocument.height,
      composite: canvas,
      layers: outputLayers,
      sourceName: metadata.name || jsonName,
      sourceFormat: 'PSD2JSON',
      manifest,
      compositionVerified: false,
      loadedBytes: Array.from(files.values()).reduce((sum, file) => sum + file.size, 0)
    };
  }

  const api = { safePath, flattenLayers, validateDocument, readPngDimensions, makeUniqueId, importFiles };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.SpinePSD2JSON = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
