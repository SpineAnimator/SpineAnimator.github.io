import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { compareRGBA } = require('../../source-composition.js');
const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const composition = readFileSync(new URL('../../source-composition.js', import.meta.url), 'utf8');

test('ag-psd parse boundary requests ImageData rather than canvas-backed pixel data', () => {
  assert.match(app, /parser\.readPsd\(buffer,\s*\{[^}]*useImageData\s*:\s*true[^}]*\}\)/);
});

test('canvasOf transfers ImageData through putImageData without manual alpha conversion', () => {
  assert.match(app, /if\s*\(image\s+instanceof\s+ImageData\)[\s\S]{0,220}?putImageData\(image,\s*0,\s*0\)/);
  assert.match(app, /new ImageData\(new Uint8ClampedArray\(image\.data\),\s*image\.width,\s*image\.height\)/);
  assert.doesNotMatch(app, /(?:premultiply|unpremultiply|premultiplied)Alpha\s*\(/i);
});

test('RGBA comparator treats ImageData inputs as straight-alpha samples', () => {
  const straightA = new Uint8ClampedArray([200, 100, 50, 128]);
  const straightB = new Uint8ClampedArray([200, 100, 50, 128]);
  const result = compareRGBA(straightA, straightB);
  assert.equal(result.equivalent, true);
  assert.equal(result.meanAbsoluteError, 0);
});

test('straight-alpha and premultiplied-alpha buffers are not silently mixed', () => {
  const straight = new Uint8ClampedArray([200, 100, 50, 128]);
  const premultiplied = new Uint8ClampedArray([100, 50, 25, 128]);
  const result = compareRGBA(straight, premultiplied);
  assert.equal(result.equivalent, false);
  assert.ok(result.meanAbsoluteError > 0);
});

test('comparison implementation documents its straight-alpha input contract', () => {
  assert.match(composition, /reference\[i\+c\]\s*\*\s*alphaA/);
  assert.match(composition, /candidate\[i\+c\]\s*\*\s*alphaB/);
});
