import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { compareRGBA } = require('../../source-composition.js');
const app = readFileSync(new URL('../../app.js', import.meta.url), 'utf8');

test('ag-psd ImageData output is passed to canvas without alpha conversion', () => {
  assert.match(app, /readPsd\(buffer,\s*\{\s*useImageData:\s*true/);
  assert.match(app, /putImageData\(new ImageData\(new Uint8ClampedArray\(img\.data\),\s*width,\s*height\),\s*0,\s*0\)/);
  assert.doesNotMatch(app, /img\.data\[[^\]]+\]\s*\*=\s*.*alpha/i);
});

test('straight and premultiplied RGBA buffers compare as the same visual pixel', () => {
  const straight = new Uint8ClampedArray([200, 100, 50, 128]);
  const premultiplied = new Uint8ClampedArray([100, 50, 25, 128]);
  const result = compareRGBA(straight, premultiplied, {
    referenceAlphaMode: 'straight',
    candidateAlphaMode: 'premultiplied',
    channelTolerance: 1
  });
  assert.equal(result.equivalent, true);
  assert.equal(result.changedPixelRatio, 0);
});

test('straight-alpha comparison remains the default for ImageData buffers', () => {
  const a = new Uint8ClampedArray([200, 100, 50, 128]);
  const b = new Uint8ClampedArray([200, 100, 50, 128]);
  assert.equal(compareRGBA(a, b, { channelTolerance: 1 }).equivalent, true);
});

test('premultiplied buffers are not multiplied by alpha a second time', () => {
  const premultiplied = new Uint8ClampedArray([100, 50, 25, 128]);
  const result = compareRGBA(premultiplied, premultiplied, {
    referenceAlphaMode: 'premultiplied',
    candidateAlphaMode: 'premultiplied',
    channelTolerance: 1
  });
  assert.equal(result.equivalent, true);
  assert.equal(result.meanAbsoluteError, 0);
});

test('unknown alpha representation is rejected instead of silently miscompared', () => {
  assert.throws(() => compareRGBA(
    new Uint8ClampedArray([1, 2, 3, 4]),
    new Uint8ClampedArray([1, 2, 3, 4]),
    { candidateAlphaMode: 'unknown' }
  ), /alpha mode must be straight or premultiplied/);
});
