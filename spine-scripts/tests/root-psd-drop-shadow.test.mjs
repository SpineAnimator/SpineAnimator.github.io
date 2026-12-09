import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';

const require = createRequire(import.meta.url);
const { rasterizeLayerEffects } = require('../../layer-effects.js');
const source = readFileSync(new URL('../../app.js', import.meta.url), 'utf8');
const spineSource = readFileSync(new URL('../app.js', import.meta.url), 'utf8');

test('drop-shadow rasterizer returns an expanded, dimensionally valid RGBA buffer', () => {
  const width = 8, height = 6;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 2; y < 4; y++) for (let x = 2; x < 5; x++) {
    const p = (y * width + x) * 4;
    pixels[p] = 240; pixels[p + 1] = 180; pixels[p + 2] = 40; pixels[p + 3] = 255;
  }
  const result = rasterizeLayerEffects({
    width, height, data: pixels,
    effects: { dropShadow: { enabled: true, size: 3, distance: 5, choke: 0, angle: 45, opacity: 0.65, color: { r: 0, g: 0, b: 0 } } }
  });
  assert.ok(result.width > width, 'shadow must expand the output width');
  assert.ok(result.height > height, 'shadow must expand the output height');
  assert.equal(result.data.length, result.width * result.height * 4);
  assert.ok(result.offset.x < 0 && result.offset.y < 0, 'expanded image must report its negative origin offset');
  assert.ok(result.applied.includes('dropShadow'));
  assert.deepEqual(result.unsupported, []);
});

test('PSD layer effects construct ImageData with the rasterized output dimensions', () => {
  assert.match(
    source,
    /new ImageData\(new Uint8ClampedArray\(effectResult\.data\),\s*effectWidth,\s*effectHeight\)/,
    'expanded drop-shadow pixels must use the dimensions returned by the rasterizer'
  );
});

test('PSD layer bounds include the rasterizer expansion offset', () => {
  assert.match(
    source,
    /x:\s*Number\(layer\.left\s*\|\|\s*0\)\s*\+\s*Number\(effectOffset\.x\s*\|\|\s*0\)/,
    'expanded shadow canvas must be positioned using its negative padding offset'
  );
  assert.match(
    source,
    /y:\s*Number\(layer\.top\s*\|\|\s*0\)\s*\+\s*Number\(effectOffset\.y\s*\|\|\s*0\)/,
    'expanded shadow canvas must be positioned using its negative padding offset'
  );
});

test('root PSD parser retries Canvas decoding when ag-psd ImageData construction fails on malformed channel dimensions', () => {
  assert.match(
    source,
    /try\s*\{\s*psd\s*=\s*parser\.readPsd\(buffer,\s*\{\s*useImageData:\s*true,\s*skipThumbnail:\s*true\s*\}\s*\)\s*;?\s*\}\s*catch\s*\(error\)/,
    'root parser must isolate the ImageData decode failure and retry through ag-psd Canvas decoding'
  );
  assert.match(
    source,
    /if\s*\(!\/ImageData.*multiple of.*width/i,
    'fallback must be restricted to the known ImageData row-stride error'
  );
  assert.match(
    source,
    /parser\.readPsd\(buffer,\s*\{\s*skipThumbnail:\s*true\s*\}\s*\)/,
    'fallback must use ag-psd Canvas decoding without useImageData'
  );
});


test('Spine Scripts retries Canvas decoding only for the known ImageData row-stride exception', () => {
  assert.match(
    spineSource,
    /let psd;\s*try\s*\{\s*psd\s*=\s*parser\.readPsd\(buffer,\s*\{\s*skipThumbnail:\s*true,\s*useImageData:\s*true\s*\}\s*\)\s*;?\s*\}\s*catch\s*\(error\)/,
    'Spine Scripts parser must isolate the ImageData decoder failure'
  );
  assert.match(
    spineSource,
    /if\s*\(!\/ImageData.*multiple of.*width\/i\.test\(String\(error\?\.message\s*\|\|\s*error\)\)\)throw error/,
    'Spine Scripts must rethrow unrelated parser errors'
  );
  assert.match(
    spineSource,
    /parser\.readPsd\(buffer,\s*\{\s*skipThumbnail:\s*true\s*\}\s*\)/,
    'Spine Scripts must retry through Canvas decoding without useImageData'
  );
});

test('Spine Scripts validates all RGBA buffers before constructing ImageData', () => {
  assert.match(spineSource, /image\.data\.length!==expected/);
  assert.match(spineSource, /new ImageData\(new Uint8ClampedArray\(image\.data\),image\.width,image\.height\)/);
  assert.match(spineSource, /data\.length!==source\.width\*source\.height\*4/);
  assert.match(spineSource, /new ImageData\(new Uint8ClampedArray\(data\),source\.width,source\.height\)/);
  assert.match(spineSource, /effectResult\.data\.length!==baked\.width\*baked\.height\*4/);
  assert.match(spineSource, /new ImageData\(new Uint8ClampedArray\(effectResult\.data\),baked\.width,baked\.height\)/);
});

test('root PSD canvas adapter rejects fractional dimensions and malformed RGBA buffers before ImageData', () => {
  const start = source.indexOf('  function canvasOf(');
  const end = source.indexOf('\\n  function parse(', start);
  assert.ok(start >= 0 && end > start, 'root PSD canvas adapter must remain available for focused tests');
  const adapterSource = source.slice(start, end).trim();
  const writes = [];
  class FakeCanvas {
    constructor() {
      this.width = 0; this.height = 0;
      this.context = { putImageData(image) { writes.push(image); }, drawImage() {} };
    }
    getContext() { return this.context; }
  }
  class FakeImageData {
    constructor(data, width, height) {
      if (!Number.isInteger(width) || !Number.isInteger(height) || data.length !== width * height * 4)
        throw new RangeError('ImageData dimensions do not match RGBA buffer');
      this.data = data; this.width = width; this.height = height;
    }
  }
  const canvasOf = runInNewContext('(' + adapterSource + ')', {
    HTMLCanvasElement: FakeCanvas,
    document: { createElement: () => new FakeCanvas() },
    ImageData: FakeImageData,
    Uint8ClampedArray
  });
  const valid = canvasOf({ width: 2, height: 1, data: new Uint8Array(8) }, 'layer "valid"');
  assert.equal(valid.width, 2);
  assert.equal(valid.height, 1);
  assert.equal(writes.length, 1);
  assert.throws(
    () => canvasOf({ width: 2.5, height: 1, data: new Uint8Array(10) }, 'layer "fractional"'),
    /PSD_IMAGE_DATA_DIMENSIONS_INVALID.*fractional.*2.5×1/
  );
  assert.throws(
    () => canvasOf({ width: 2, height: 1, data: new Uint8Array(7) }, 'layer "truncated"'),
    /PSD_IMAGE_DATA_BUFFER_INVALID.*truncated.*7.*2×1.*8/
  );
  assert.equal(writes.length, 1, 'invalid input must not reach ImageData');
});

