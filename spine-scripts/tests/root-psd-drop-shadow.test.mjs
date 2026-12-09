import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { rasterizeLayerEffects } = require('../../layer-effects.js');
const source = readFileSync(new URL('../../app.js', import.meta.url), 'utf8');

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


function opaqueSquare(size) {
  const data = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    data[i * 4] = 180; data[i * 4 + 1] = 180; data[i * 4 + 2] = 180; data[i * 4 + 3] = 255;
  }
  return data;
}

function changedPixels(before, after) {
  let changed = 0;
  for (let i = 0; i < before.length; i += 4) {
    if (before[i] !== after[i] || before[i + 1] !== after[i + 1] ||
        before[i + 2] !== after[i + 2] || before[i + 3] !== after[i + 3]) changed++;
  }
  return changed;
}

test('rasterizes both enabled Photoshop inner-shadow instances', () => {
  const input = opaqueSquare(7);
  const result = rasterizeLayerEffects({
    width: 7, height: 7, data: input,
    effects: { innerShadow: [
      { enabled: true, size: { units: 'Pixels', value: 2 }, distance: { units: 'Pixels', value: 1 },
        choke: { units: 'Pixels', value: 0 }, angle: 45, opacity: 0.8, color: { r: 0, g: 0, b: 0 }, blendMode: 'multiply' },
      { enabled: true, size: { units: 'Pixels', value: 1 }, distance: { units: 'Pixels', value: 0 },
        choke: { units: 'Pixels', value: 0 }, angle: 135, opacity: 0.35, color: { r: 20, g: 40, b: 80 }, blendMode: 'multiply' }
    ]}
  });
  assert.deepEqual(result.unsupported, []);
  assert.ok(result.applied.includes('innerShadow'));
  assert.ok(changedPixels(input, result.data) > 0);
});

test('rasterizes Photoshop bevel edge lighting from ag-psd fields', () => {
  const input = opaqueSquare(7);
  const result = rasterizeLayerEffects({
    width: 7, height: 7, data: input,
    effects: { bevel: {
      enabled: true, style: 'inner bevel', technique: 'smooth', direction: 'up',
      size: { units: 'Pixels', value: 2 }, soften: { units: 'Pixels', value: 0 },
      angle: 45, altitude: 45, strength: 100,
      highlightColor: { r: 255, g: 255, b: 255 }, highlightBlendMode: 'screen', highlightOpacity: 0.8,
      shadowColor: { r: 0, g: 0, b: 0 }, shadowBlendMode: 'multiply', shadowOpacity: 0.8,
      useGlobalLight: false, useTexture: false, useShape: false, range: 50
    }}
  });
  assert.deepEqual(result.unsupported, []);
  assert.ok(result.applied.includes('bevel'));
  assert.ok(changedPixels(input, result.data) > 0);
});

test('applies closed ag-psd vector mask geometry to source alpha', () => {
  const input = opaqueSquare(3);
  const result = rasterizeLayerEffects({
    width: 3, height: 3, data: input,
    vectorMask: { disable: false, invert: false, fillStartsWithAllPixels: false, paths: [{
      open: false, fillRule: 'non-zero', operation: 'combine',
      knots: [
        { linked: true, points: [0, 0, 0, 0, 2, 0] },
        { linked: true, points: [2, 0, 2, 0, 2, 2] },
        { linked: true, points: [2, 2, 2, 2, 0, 2] },
        { linked: true, points: [0, 2, 0, 2, 0, 0] }
      ]
    }]}
  });
  assert.deepEqual(result.unsupported, []);
  assert.ok(result.applied.includes('vectorMask'));
  assert.equal(result.data[3], 255);
  assert.equal(result.data[(2 * 3 + 2) * 4 + 3], 0);
});

test('rejects unsupported vector-mask geometry rather than exporting unmasked pixels', () => {
  const result = rasterizeLayerEffects({
    width: 1, height: 1, data: opaqueSquare(1),
    vectorMask: { disable: false, paths: [{ open: true, fillRule: 'non-zero', knots: [] }] }
  });
  assert.deepEqual(result.unsupported, ['vectorMask: invalid or unsupported path geometry']);
});


test('root PSD export passes vector-mask path and density into the rasterizer before diagnostics', () => {
  assert.match(source, /vectorMask:\s*layer\.vectorMask/);
  assert.match(source, /vectorMaskOffset:\s*layer\.vectorMaskOffset/);
  assert.match(source, /vectorMaskDensity:\s*layer\.mask\?\.vectorMaskDensity\s*\?\?\s*layer\.vectorMaskDensity/);
  assert.match(source, /vectorMaskFeather:\s*layer\.mask\?\.vectorMaskFeather\s*\?\?\s*layer\.vectorMaskFeather/);
  assert.match(source, /key === 'vectorMask'[\s\S]{0,180}effectResult\.applied\.includes\('vectorMask'\)/);
});
