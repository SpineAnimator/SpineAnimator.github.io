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


test('drop-shadow choke spread follows a circular one-pixel radius', () => {
  const pixels = new Uint8ClampedArray(4);
  pixels[0] = 255; pixels[1] = 255; pixels[2] = 255; pixels[3] = 255;
  const result = rasterizeLayerEffects({
    width: 1, height: 1, data: pixels,
    effects: { dropShadow: { enabled: true, size: 1, distance: 0, choke: 100, angle: 0, opacity: 1, color: { r: 0, g: 0, b: 0 } } }
  });
  const centerX = -result.offset.x, centerY = -result.offset.y;
  const alphaAt = (x, y) => result.data[((y * result.width + x) * 4) + 3];
  const shadowOffsets = [[0, -1], [1, 0], [0, 1], [-1, 0]];
  assert.ok(shadowOffsets.every(([dx, dy]) => alphaAt(centerX + dx, centerY + dy) > 0),
    'one-pixel choke spread must include the four cardinal neighbors');
  assert.equal(alphaAt(centerX - 1, centerY - 1), 0,
    'a one-pixel circular spread must not fill a diagonal corner outside its radius');
  assert.equal(alphaAt(centerX + 1, centerY - 1), 0);
  assert.equal(alphaAt(centerX - 1, centerY + 1), 0);
  assert.equal(alphaAt(centerX + 1, centerY + 1), 0);
});

test('multiple Photoshop drop shadows are rendered independently from the same source alpha', () => {
  const pixels = new Uint8ClampedArray([220, 180, 90, 255]);
  const shadow = {
    enabled: true, size: 1, distance: 0, choke: 0,
    angle: 0, opacity: 0.5, color: { r: 0, g: 0, b: 0 }
  };
  const result = rasterizeLayerEffects({
    width: 1, height: 1, data: pixels,
    effects: { dropShadow: [shadow, { ...shadow }] }
  });
  assert.equal(result.width, 7,
    'two shadows must share one expanded source canvas rather than expanding each other');
  assert.equal(result.height, 7,
    'shadow bounds must be based on the source alpha, not a previous shadow result');
  assert.deepEqual(result.offset, { x: -3, y: -3 });
  assert.deepEqual([...pixels], [220, 180, 90, 255],
    'source pixels must remain immutable');
});

test('Photoshop gradient overlay scale uses the normalized ag-psd fraction', () => {
  const pixels = new Uint8ClampedArray(5 * 4);
  for (let x = 0; x < 5; x++) {
    pixels[x * 4] = 255; pixels[x * 4 + 1] = 255; pixels[x * 4 + 2] = 255; pixels[x * 4 + 3] = 255;
  }
  const result = rasterizeLayerEffects({
    width: 5, height: 1, data: pixels,
    effects: {
      gradientOverlay: {
        enabled: true, type: 'linear', angle: 0, scale: 1, reverse: false,
        offset: { x: 0, y: 0 }, opacity: 1, blendMode: 'normal',
        gradient: {
          type: 'solid',
          colorStops: [
            { location: 0, midpoint: 0.5, color: { r: 0, g: 0, b: 0 } },
            { location: 1, midpoint: 0.5, color: { r: 255, g: 255, b: 255 } }
          ],
          opacityStops: [
            { location: 0, midpoint: 0.5, opacity: 1 },
            { location: 1, midpoint: 0.5, opacity: 1 }
          ]
        }
      }
    }
  });
  assert.deepEqual([0, 1, 2, 3, 4].map(x => result.data[x * 4]),
    [0, 64, 128, 191, 255],
    'scale=1 from ag-psd represents 100%, not 1%');
});
