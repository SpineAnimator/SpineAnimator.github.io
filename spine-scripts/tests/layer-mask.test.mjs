import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { applyLayerMaskToRgba, rasterizeVectorMaskToRgba } = require('../../layer-mask.js');

test('layer mask multiplies source alpha by grayscale mask values', () => {
  const source = new Uint8ClampedArray([
    255, 0, 0, 255,
    0, 255, 0, 200
  ]);
  const result = applyLayerMaskToRgba({
    width: 2, height: 1, data: source, layerLeft: 0, layerTop: 0,
    mask: {
      left: 0, top: 0, defaultColor: 255, positionRelativeToLayer: false,
      imageData: { width: 2, height: 1, data: new Uint8ClampedArray([
        128, 128, 128, 255,
        0, 0, 0, 255
      ]) }
    }
  });
  assert.equal(result.applied, true);
  assert.deepEqual([...result.data], [255, 0, 0, 128, 0, 255, 0, 0]);
  assert.deepEqual([...source], [255, 0, 0, 255, 0, 255, 0, 200]);
});

test('layer mask default color applies outside absolute mask bounds', () => {
  const source = new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255]);
  const result = applyLayerMaskToRgba({
    width: 2, height: 1, data: source, layerLeft: 0, layerTop: 0,
    mask: {
      left: 1, top: 0, defaultColor: 0, positionRelativeToLayer: false,
      imageData: { width: 1, height: 1, data: new Uint8ClampedArray([255, 255, 255, 255]) }
    }
  });
  assert.deepEqual([...result.data], [1, 2, 3, 0, 4, 5, 6, 255]);
});

test('layer mask coordinates can be relative to the source layer', () => {
  const source = new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 255]);
  const result = applyLayerMaskToRgba({
    width: 2, height: 1, data: source, layerLeft: 10, layerTop: 20,
    mask: {
      left: 1, top: 0, defaultColor: 255, positionRelativeToLayer: true,
      imageData: { width: 1, height: 1, data: new Uint8ClampedArray([128, 128, 128, 255]) }
    }
  });
  assert.deepEqual([...result.data], [10, 20, 30, 255, 40, 50, 60, 128]);
});

test('disabled or absent layer masks leave source pixels unchanged', () => {
  const source = new Uint8ClampedArray([1, 2, 3, 200]);
  const disabled = applyLayerMaskToRgba({
    width: 1, height: 1, data: source, layerLeft: 0, layerTop: 0,
    mask: { disabled: true, imageData: { width: 1, height: 1, data: new Uint8ClampedArray([0, 0, 0, 255]) } }
  });
  const absent = applyLayerMaskToRgba({ width: 1, height: 1, data: source, layerLeft: 0, layerTop: 0, mask: null });
  assert.equal(disabled.applied, false);
  assert.equal(absent.applied, false);
  assert.deepEqual([...disabled.data], [...source]);
  assert.deepEqual([...absent.data], [...source]);
});

test('malformed layer mask pixel buffers are rejected', () => {
  assert.throws(() => applyLayerMaskToRgba({
    width: 1, height: 1, data: new Uint8ClampedArray([1, 2, 3, 255]), layerLeft: 0, layerTop: 0,
    mask: { left: 0, top: 0, defaultColor: 255, imageData: { width: 1, height: 1, data: new Uint8ClampedArray([255]) } }
  }), /mask pixel buffer/);
});

const appSource = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const pageSource = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('browser PSD page loads the layer-mask rasterizer before the app', () => {
  const maskScript = pageSource.indexOf('../layer-mask.js');
  const appScript = pageSource.indexOf('./app.js');
  assert.ok(maskScript >= 0 && appScript > maskScript,
    'layer-mask.js must load before app.js');
});

test('PSD import applies active pixel masks before opacity and layer effects', () => {
  const maskApply = appSource.indexOf('maskRenderer.applyLayerMaskToRgba');
  const opacityApply = appSource.indexOf('attachmentSource=applyOpacity');
  const effectApply = appSource.indexOf('rasterizer.rasterizeLayerEffects');
  assert.ok(maskApply >= 0 && opacityApply > maskApply && effectApply > opacityApply,
    'mask alpha must be applied before opacity and effect rasterization');
  assert.match(appSource, /const layerImageData=layer\.imageData\?\.imageData\|\|layer\.imageData/);
  assert.match(appSource, /new Uint8ClampedArray\(layerImageData\.data\)/,
    'mask application must start from ag-psd decoded bytes rather than a lossy canvas readback');
});

test('vector-mask rasterizer is available for browser path rendering', () => {
  assert.equal(typeof rasterizeVectorMaskToRgba, 'function');
  assert.match(appSource, /rasterizeVectorMaskToRgba/);
  assert.match(appSource, /activeVectorMask/);
});

test('vector-mask rasterizer fails closed when browser canvas is unavailable', () => {
  const result = rasterizeVectorMaskToRgba({
    width: 4, height: 4, layerLeft: 0, layerTop: 0,
    vectorMask: { paths: [] }
  });
  assert.equal(result.applied, false);
  assert.equal(result.reason, 'canvas-unavailable');
});

test('Photoshop text layers with decoded raster pixels are accepted as raster attachments', () => {
  const inspectStart = appSource.indexOf('function inspectFeatures');
  const walkStart = appSource.indexOf('function walk', inspectStart);
  const inspect = appSource.slice(inspectStart, walkStart);
  assert.match(inspect, /hasRasterizedPixels/);
  assert.match(inspect, /hasData\(layer\.text\).*&&!hasRasterizedPixels/);
  assert.match(appSource, /inspectFeatures\(layer,sourceName,!!rawCanvas\)/);
});

test('Photoshop text layers without decoded raster pixels remain fail-closed', () => {
  const inspectStart = appSource.indexOf('function inspectFeatures');
  const walkStart = appSource.indexOf('function walk', inspectStart);
  const inspect = appSource.slice(inspectStart, walkStart);
  assert.match(inspect, /hasData\(layer\.text\).*&&!hasRasterizedPixels/);
  assert.match(appSource, /if\(layer\.adjustment\|\|hasData\(layer\.text\)\|\|hasSmartSource/);
});
