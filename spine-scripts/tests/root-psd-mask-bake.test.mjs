import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { applyRasterMask } = require('../../layer-masks.js');

function rgba(width, height, alpha = 255) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let p = 0; p < data.length; p += 4) {
    data[p] = 210; data[p + 1] = 120; data[p + 2] = 60; data[p + 3] = alpha;
  }
  return data;
}

test('raster layer mask multiplies source alpha by grayscale coverage without changing RGB', () => {
  const data = rgba(2, 1);
  const result = applyRasterMask({
    data, width: 2, height: 1, layerLeft: 0, layerTop: 0,
    mask: { left: 0, top: 0, defaultColor: 0, imageData: {
      width: 2, height: 1,
      data: new Uint8ClampedArray([255,255,255,255, 128,128,128,255])
    } }
  });
  assert.deepEqual([...result], [210,120,60,255, 210,120,60,128]);
});

test('raster layer mask uses defaultColor outside its bitmap bounds', () => {
  const data = rgba(3, 1);
  const result = applyRasterMask({
    data, width: 3, height: 1, layerLeft: 0, layerTop: 0,
    mask: { left: 1, top: 0, defaultColor: 0, imageData: {
      width: 1, height: 1, data: new Uint8ClampedArray([255,255,255,255])
    } }
  });
  assert.deepEqual([result[3], result[7], result[11]], [0,255,0]);
});

test('raster layer mask honors density and disabled state', () => {
  const data = rgba(1, 1);
  const mask = { left: 0, top: 0, defaultColor: 0, userMaskDensity: 0.5,
    imageData: { width: 1, height: 1, data: new Uint8ClampedArray([0,0,0,255]) } };
  const result = applyRasterMask({ data, width: 1, height: 1, mask });
  assert.equal(result[3], 128);
  const disabled = applyRasterMask({ data, width: 1, height: 1, mask: { ...mask, disabled: true } });
  assert.equal(disabled[3], 255);
});

test('raster layer mask rejects malformed RGBA buffers instead of silently skipping them', () => {
  assert.throws(() => applyRasterMask({
    data: rgba(2, 1), width: 2, height: 1,
    mask: { imageData: { width: 2, height: 1, data: new Uint8ClampedArray(3) } }
  }), /mask.*RGBA|RGBA.*mask/i);
});
