'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { safePath, flattenLayers, validateDocument, readPngDimensions, makeUniqueId } = require('../psd2json-import.js');

const layer = (overrides = {}) => ({
  name: 'spark', index: 0, namePath: ['spark'], indexPath: [0],
  blendMode: 'normal', set: false, empty: false,
  path: 'spark.png', bounds: [10, 20, 30, 45], ...overrides
});

test('accepts PSD2JSON document metadata and returns canvas dimensions and pixel bounds', () => {
  const result = validateDocument({
    name: 'fixture.psd', size: [1050, 677], resolution: 72,
    options: { flattenOpacity: true, outsideBounds: false },
    layers: [layer()]
  });
  assert.equal(result.width, 1050);
  assert.equal(result.height, 677);
  assert.deepEqual(result.layers[0].bounds, { x: 10, y: 20, width: 20, height: 25 });
});

test('preserves nested PSD2JSON group hierarchy while extracting raster leaves', () => {
  const result = validateDocument({
    size: [100, 100], options: { flattenOpacity: true },
    layers: [{ name: 'UI', index: 0, set: true, blendMode: 'pass through', layers: [layer({ index: 1, name: 'button' })] }]
  });
  assert.deepEqual(result.layers[0].hierarchy, ['UI', 'button']);
});

test('rejects path traversal, absolute paths and non-PNG layer assets', () => {
  for (const path of ['../outside.png', '/absolute.png', 'folder\\evil.png', 'https://x/y.png', 'image.jpg']) {
    assert.throws(() => safePath(path), /unsafe|not a PNG/);
  }
});

test('rejects non-normal Photoshop blend modes instead of silently changing appearance', () => {
  assert.throws(() => validateDocument({
    size: [100, 100], options: { flattenOpacity: true },
    layers: [layer({ blendMode: 'multiply' })]
  }), /Unsupported Photoshop blend mode/);
});

test('rejects unsupported group blend modes rather than silently changing group appearance', () => {
  assert.throws(() => validateDocument({
    size: [100, 100], options: { flattenOpacity: true },
    layers: [{ name: 'FX', index: 0, set: true, blendMode: 'multiply', layers: [layer()] }]
  }), /Unsupported Photoshop blend mode on PSD2JSON group/);
});

test('requires PSD2JSON to bake opacity into the PNG assets', () => {
  assert.throws(() => validateDocument({
    size: [100, 100], options: { flattenOpacity: false },
    layers: [layer()]
  }), /flattenOpacity=true/);
});

test('rejects invalid canvas sizes and excessive pixel counts', () => {
  assert.throws(() => validateDocument({
    size: [0, 100], options: { flattenOpacity: true }, layers: [layer()]
  }), /dimensions/);
  assert.throws(() => validateDocument({
    size: [6000, 6000], options: { flattenOpacity: true }, layers: [layer()]
  }), /25 megapixels/);
});

test('skips PSD2JSON empty layers but rejects raster layers with missing bounds', () => {
  const valid = validateDocument({
    size: [100, 100], options: { flattenOpacity: true },
    layers: [layer({ empty: true, path: null, bounds: [0, 0, 0, 0] }), layer({ index: 1 })]
  });
  assert.equal(valid.layers.length, 1);
  assert.throws(() => validateDocument({
    size: [100, 100], options: { flattenOpacity: true },
    layers: [layer({ bounds: undefined })]
  }), /missing bounds/);
});

test('validates PNG signature and IHDR dimensions before decoding layer assets', async () => {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13, false);
  bytes.set([73, 72, 68, 82], 12);
  view.setUint32(16, 2, false);
  view.setUint32(20, 3, false);
  assert.deepEqual(await readPngDimensions(new Blob([bytes])), { width: 2, height: 3 });
  await assert.rejects(readPngDimensions(new Blob([new Uint8Array(24)])), /not a valid PNG/);
});

test('generates unique stable layer IDs for repeated Photoshop layer names', () => {
  const used = new Set();
  assert.equal(makeUniqueId('shine', 0, used), 'shine');
  assert.equal(makeUniqueId('shine', 1, used), 'shine_1');
  assert.equal(makeUniqueId('shine', 2, used), 'shine_2');
});

test('imports a JSON plus PNG file selection into the expected layer and preview model', async () => {
  const previous = { FileReader: global.FileReader, Image: global.Image, document: global.document };
  const draws = [];
  class Reader {
    readAsDataURL() {
      this.result = 'data:image/png;base64,AA==';
      queueMicrotask(() => this.onload());
    }
  }
  class MockImage {
    set src(value) {
      this._src = value;
      this.naturalWidth = 2;
      this.naturalHeight = 3;
      queueMicrotask(() => this.onload());
    }
  }
  const context = { drawImage: (...args) => draws.push(args) };
  global.FileReader = Reader;
  global.Image = MockImage;
  global.document = { createElement: () => ({
    width: 0, height: 0, getContext: () => context
  }) };
  try {
    const png = new Uint8Array(24);
    png.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
    const view = new DataView(png.buffer);
    view.setUint32(8, 13, false);
    png.set([73, 72, 68, 82], 12);
    view.setUint32(16, 2, false);
    view.setUint32(20, 3, false);
    const metadata = {
      name: 'sample.psd', size: [100, 80], options: { flattenOpacity: true },
      layers: [layer({ bounds: [4, 5, 6, 8] })]
    };
    const jsonFile = new File([JSON.stringify(metadata)], 'sample.json', { type: 'application/json' });
    const pngFile = new File([png], 'spark.png', { type: 'image/png' });
    const manifestFile = new File([JSON.stringify({ source: 'sample.psd', format: 'PSD2JSON', canvas: { width: 100, height: 80 }, layerCount: 1, layers: [{ name: 'spark', index: 0, bounds: { x: 4, y: 5, width: 2, height: 3 } }] })], 'layers_manifest.json', { type: 'application/json' });
    const result = await require('../psd2json-import.js').importFiles([jsonFile, manifestFile, pngFile]);
    assert.equal(result.width, 100);
    assert.equal(result.height, 80);
    assert.equal(result.sourceName, 'sample.psd');
    assert.equal(result.manifest.source, 'sample.psd');
    assert.equal(result.layers.length, 1);
    assert.equal(result.layers[0].id, 'spark');
    assert.deepEqual(result.layers[0].bounds, { x: 4, y: 5, width: 2, height: 3 });
    assert.equal(draws.length, 1);
    const mismatchedManifest = new File([JSON.stringify({ source: 'sample.psd', format: 'PSD2JSON', canvas: { width: 101, height: 80 }, layerCount: 1, layers: [{ name: 'spark', index: 0, bounds: { x: 4, y: 5, width: 2, height: 3 } }] })], 'layers_manifest.json', { type: 'application/json' });
    await assert.rejects(
      require('../psd2json-import.js').importFiles([jsonFile, mismatchedManifest, pngFile]),
      /manifest does not match/
    );

    const manifestCases = [
      { source: 'sample.psd', format: 'PSD2JSON', canvas: { width: 100, height: 80 }, layerCount: 2, layers: [{ name: 'spark', index: 0, bounds: { x: 4, y: 5, width: 2, height: 3 } }] },
      { source: 'sample.psd', format: 'PSD2JSON', canvas: { width: 100, height: 80 }, layerCount: 1, layers: [{ name: 'renamed', index: 0, bounds: { x: 4, y: 5, width: 2, height: 3 } }] },
      { source: 'sample.psd', format: 'PSD2JSON', canvas: { width: 100, height: 80 }, layerCount: 1, layers: [{ name: 'spark', index: 9, bounds: { x: 4, y: 5, width: 2, height: 3 } }] },
      { source: 'sample.psd', format: 'PSD2JSON', canvas: { width: 100, height: 80 }, layerCount: 1, layers: [{ name: 'spark', index: 0, bounds: { x: 4, y: 5, width: 99, height: 3 } }] }
    ];
    for (const invalidManifest of manifestCases) {
      const sidecar = new File([JSON.stringify(invalidManifest)], 'layers_manifest.json', { type: 'application/json' });
      await assert.rejects(
        require('../psd2json-import.js').importFiles([jsonFile, sidecar, pngFile]),
        /manifest does not match/
      );
    }
  } finally {
    global.FileReader = previous.FileReader;
    global.Image = previous.Image;
    global.document = previous.document;
  }
});


test('excludes hidden PSD2JSON raster layers and entire hidden groups', () => {
  const result = validateDocument({
    size: [100, 100], options: { flattenOpacity: true },
    layers: [
      layer({ index: 0, name: 'visible' }),
      layer({ index: 1, name: 'hidden', visible: false }),
      { name: 'Hidden Group', index: 2, set: true, visible: false, blendMode: 'normal', layers: [layer({ index: 3, name: 'child' })] }
    ]
  });
  assert.deepEqual(result.layers.map(item => item.name), ['visible']);
});
