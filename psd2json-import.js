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
    if (jsonFiles.length !== 1) throw new Error('Select exactly one PSD2JSON .json file together with its PNG layer files.');
    const [jsonName, jsonFile] = jsonFiles[0];
    let metadata;
    try { metadata = JSON.parse(await jsonFile.text()); }
    catch (_) { throw new Error('PSD2JSON metadata is not valid JSON: ' + jsonName); }
    const parsedDocument = validateDocument(metadata);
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
      compositionVerified: false,
      loadedBytes: Array.from(files.values()).reduce((sum, file) => sum + file.size, 0)
    };
  }


  function hasEnabledEffects(value, depth) {
    if (!value || typeof value !== 'object' || depth > 10) return false;
    if (Array.isArray(value)) return value.some(item => hasEnabledEffects(item, depth + 1));
    if (value.enabled === true) return true;
    return Object.values(value).some(item => hasEnabledEffects(item, depth + 1));
  }

  let agPsdParserPromise = null;
  async function loadAgPsdParser() {
    if (root.agPsd && typeof root.agPsd.readPsd === 'function') return root.agPsd;
    if (!agPsdParserPromise) {
      agPsdParserPromise = import('https://cdn.jsdelivr.net/npm/ag-psd@34.2.8/+esm').then(parser => {
        if (!parser || typeof parser.readPsd !== 'function' ||
            typeof parser.getLayerCanvas !== 'function' ||
            typeof parser.getCompositeCanvas !== 'function')
          throw new Error('The pinned ag-psd module is missing required browser APIs.');
        root.agPsd = parser;
        return parser;
      }).catch(error => {
        agPsdParserPromise = null;
        throw error;
      });
    }
    return agPsdParserPromise;
  }

  function collectPsdLayers(items, output, usedIds, groupPath, parentVisible, parser, pixelBudget) {
    if (!Array.isArray(items)) return;
    for (const layer of items) {
      if (!layer || typeof layer !== 'object') continue;
      if (!parentVisible || layer.hidden === true) continue;
      const name = String(layer.name || 'Layer ' + (output.length + 1));
      const path = groupPath.concat(name);
      const opacity = Number.isFinite(Number(layer.opacity)) ? Number(layer.opacity) : 1;
      const blendMode = String(layer.blendMode || 'normal').toLowerCase();
      if (Array.isArray(layer.children)) {
        if (!['normal', 'pass through', 'pass-through', 'passthrough'].includes(blendMode) || opacity < 0.999)
          throw new Error('Unsupported group blend mode or opacity in "' + name + '". Rasterize this group in Photoshop before importing.');
        if (layer.mask && layer.mask.disabled !== true || layer.vectorMask && layer.vectorMask.disabled !== true ||
            hasEnabledEffects(layer.effects, 0))
          throw new Error('Group masks or layer effects are not supported by the browser PSD route: ' + name);
        collectPsdLayers(layer.children, output, usedIds, path, true, parser, pixelBudget);
        continue;
      }
      const left = Number(layer.left ?? 0), top = Number(layer.top ?? 0);
      const right = Number(layer.right ?? left), bottom = Number(layer.bottom ?? top);
      const expectedWidth = right - left, expectedHeight = bottom - top;
      if (right <= left || bottom <= top) continue;
      if (!['normal'].includes(blendMode) || layer.clipping === true || opacity < 0 || opacity > 1)
        throw new Error('Unsupported blend/clipping/opacity setting in PSD layer "' + name + '".');
      if ((layer.mask && layer.mask.disabled !== true) ||
          (layer.vectorMask && layer.vectorMask.disabled !== true) ||
          hasEnabledEffects(layer.effects, 0) || layer.adjustment)
        throw new Error('This PSD layer uses a mask, adjustment or layer effect that the browser route cannot reproduce safely: ' + name);
      if (![left, top, right, bottom, expectedWidth, expectedHeight].every(Number.isInteger) ||
          left < -50000 || top < -50000 || expectedWidth < 1 || expectedHeight < 1 ||
          expectedWidth > 16384 || expectedHeight > 16384)
        throw new Error('PSD layer bounds are invalid: ' + name);
      pixelBudget.total += expectedWidth * expectedHeight;
      if (pixelBudget.total > 50000000)
        throw new Error('Visible PSD layer bitmaps exceed the 50-megapixel decode budget.');
      const canvas = layer.canvas || parser.getLayerCanvas(layer);
      const width = Number(canvas?.width), height = Number(canvas?.height);
      if (!canvas || width !== expectedWidth || height !== expectedHeight)
        throw new Error('Visible PSD layer pixels could not be decoded with matching bounds: ' + name);
      if (opacity === 0) continue;
      const pngCanvas = document.createElement('canvas');
      pngCanvas.width = width; pngCanvas.height = height;
      const context = pngCanvas.getContext('2d', { alpha: true });
      if (!context) throw new Error('Browser could not allocate PNG canvas for PSD layer: ' + name);
      context.globalAlpha = opacity;
      context.drawImage(canvas, 0, 0);
      const image = pngCanvas.toDataURL('image/png');
      if (!/^data:image\/png;base64,/i.test(image))
        throw new Error('Browser could not encode PSD layer as PNG: ' + name);
      output.push({
        id: makeUniqueId(name, output.length, usedIds),
        image,
        bounds: { x: left, y: top, width, height },
        name,
        hierarchy: path
      });
      if (output.length > MAX_LAYERS)
        throw new Error('PSD/PSB contains more than ' + MAX_LAYERS + ' visible raster layers.');
    }
  }

  async function importPsdFile(file) {
    if (!file || !/\.(?:psd|psb)$/i.test(String(file.name || '')))
      throw new Error('Choose a .psd or .psb file.');
    if (!Number.isSafeInteger(file.size) || file.size < 26 || file.size > MAX_IMAGE_BYTES)
      throw new Error('PSD/PSB file must be between 26 bytes and 180 MiB.');
    const bytes = await file.arrayBuffer();
    const header = new Uint8Array(bytes, 0, 6);
    if (header[0] !== 0x38 || header[1] !== 0x42 || header[2] !== 0x50 || header[3] !== 0x53)
      throw new Error('The selected file is not a Photoshop PSD/PSB document.');
    const version = (header[4] << 8) | header[5];
    const isPsb = /\.psb$/i.test(file.name);
    if ((isPsb && version !== 2) || (!isPsb && version !== 1))
      throw new Error('The file extension does not match its Photoshop PSD/PSB signature.');
    let parser;
    try { parser = await loadAgPsdParser(); }
    catch (error) {
      throw new Error('The browser PSD parser could not load: ' + String(error?.message || error).slice(0, 220));
    }
    let documentData;
    try {
      documentData = parser.readPsd(bytes, {
        useRawData: true,
        useRawThumbnail: true,
        totalMemoryLimit: 512 * 1024 * 1024,
        throwForMissingFeatures: true
      });
    } catch (error) {
      throw new Error('PSD/PSB parsing failed safely: ' + String(error?.message || error).slice(0, 260));
    }
    const width = Number(documentData.width), height = Number(documentData.height);
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
        width > 16384 || height > 16384 || width * height > MAX_DOCUMENT_PIXELS)
      throw new Error('PSD/PSB canvas dimensions are invalid or exceed 25 megapixels.');
    if (documentData.bitsPerChannel !== 8 || documentData.colorMode !== 3)
      throw new Error('The browser PSD route currently supports 8-bit RGB documents only. Convert the source to 8-bit RGB in Photoshop and retry.');
    const layers = [];
    collectPsdLayers(documentData.children, layers, new Set(), [], true, parser, { total: 0 });
    if (!layers.length) throw new Error('PSD/PSB contains no supported visible raster layers.');
    const mergedCanvas = documentData.canvas || parser.getCompositeCanvas(documentData);
    if (!mergedCanvas || typeof mergedCanvas.toDataURL !== 'function')
      throw new Error('The PSD/PSB has no decoded merged composite. Save the file in Photoshop with Maximize Compatibility enabled.');
    const composite = document.createElement('canvas');
    composite.width = width; composite.height = height;
    const context = composite.getContext('2d', { alpha: true });
    if (!context) throw new Error('Browser could not create the PSD/PSB composite preview.');
    context.drawImage(mergedCanvas, 0, 0);
    return {
      width, height, composite, layers,
      sourceName: file.name,
      sourceFormat: isPsb ? 'PSB' : 'PSD',
      compositionVerified: false,
      loadedBytes: file.size
    };
  }

  const api = { safePath, flattenLayers, validateDocument, readPngDimensions, makeUniqueId, importFiles, importPsdFile };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.SpinePSD2JSON = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
