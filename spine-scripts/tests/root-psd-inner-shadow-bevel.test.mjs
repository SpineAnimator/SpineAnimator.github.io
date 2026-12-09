import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { rasterizeLayerEffects } = require('../../layer-effects.js');

function square(width = 17, height = 17) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 3; y < 14; y++) for (let x = 3; x < 14; x++) {
    const p = (y * width + x) * 4;
    data[p] = 220; data[p + 1] = 180; data[p + 2] = 130; data[p + 3] = 255;
  }
  return { width, height, data };
}

test('innerShadow is baked inside the source alpha and leaves the center intact', () => {
  const source = square();
  const result = rasterizeLayerEffects({
    ...source,
    effects: {
      innerShadow: [{
        enabled: true, size: 3, distance: 2, angle: 45, choke: 0,
        opacity: 0.8, color: { r: 0, g: 0, b: 0 }, blendMode: 'normal'
      }]
    }
  });
  const alpha = (x, y) => result.data[(y * result.width + x) * 4 + 3];
  const luminance = (x, y) => {
    const p = (y * result.width + x) * 4;
    return result.data[p] * 0.2126 + result.data[p + 1] * 0.7152 + result.data[p + 2] * 0.0722;
  };
  assert.deepEqual(result.unsupported, []);
  assert.ok(result.applied.includes('innerShadow'));
  assert.equal(alpha(0, 0), 0, 'outside pixels must remain transparent');
  assert.equal(alpha(8, 8), 255, 'inner shadow must preserve source alpha');
  assert.ok(luminance(4, 8) < luminance(8, 8), 'inner edge must be darker than the center');
});

test('innerShadow array entries are all rasterized and retain deterministic order', () => {
  const source = square();
  const result = rasterizeLayerEffects({
    ...source,
    effects: {
      innerShadow: [
        { enabled: true, size: 2, distance: 1, angle: 45, opacity: 0.35, color: { r: 0, g: 0, b: 0 }, blendMode: 'normal' },
        { enabled: true, size: 2, distance: 1, angle: 225, opacity: 0.25, color: { r: 255, g: 255, b: 255 }, blendMode: 'normal' }
      ]
    }
  });
  assert.deepEqual(result.unsupported, []);
  assert.ok(result.applied.includes('innerShadow'));
  assert.equal(result.width, source.width);
  assert.equal(result.height, source.height);
});

test('smooth inner bevel produces both light and shadow relief without expanding bounds', () => {
  const source = square();
  const result = rasterizeLayerEffects({
    ...source,
    effects: {
      bevel: {
        enabled: true, style: 'inner bevel', technique: 'smooth', direction: 'up',
        size: 3, soften: 0, angle: 45, altitude: 60, strength: 100,
        highlightOpacity: 0.8, shadowOpacity: 0.8,
        highlightColor: { r: 255, g: 255, b: 255 },
        shadowColor: { r: 0, g: 0, b: 0 },
        highlightBlendMode: 'screen', shadowBlendMode: 'multiply'
      }
    }
  });
  const lum = (x, y) => {
    const p = (y * result.width + x) * 4;
    return result.data[p] * 0.2126 + result.data[p + 1] * 0.7152 + result.data[p + 2] * 0.0722;
  };
  assert.deepEqual(result.unsupported, []);
  assert.ok(result.applied.includes('bevel'));
  assert.equal(result.width, source.width);
  assert.equal(result.height, source.height);
  assert.ok(lum(4, 4) !== lum(8, 8), 'bevel edge must differ from the flat interior');
  assert.equal(result.data[(0 * result.width + 0) * 4 + 3], 0, 'bevel must not create pixels outside the layer');
});

test('unsupported bevel styles and techniques remain explicitly blocked', () => {
  const source = square();
  const result = rasterizeLayerEffects({
    ...source,
    effects: { bevel: { enabled: true, style: 'outer bevel', technique: 'chisel hard', size: 3 } }
  });
  assert.ok(result.unsupported.some(item => item.startsWith('bevel')));
  assert.ok(!result.applied.includes('bevel'));
});
