import test from 'node:test';
import assert from 'node:assert/strict';
import effects from '../../layer-effects.js';

const { rasterizeLayerEffects } = effects;

function rgba(width, height, pixels) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (const [x, y, color] of pixels) data.set(color, (y * width + x) * 4);
  return data;
}

test('enabled drop shadow expands attachment bounds and retains original pixels', () => {
  const input = {
    width: 1,
    height: 1,
    data: rgba(1, 1, [[0, 0, [0, 0, 0, 255]]]),
    effects: {
      dropShadow: [{
        enabled: true,
        angle: 0,
        distance: { units: 'Pixels', value: 3 },
        size: { units: 'Pixels', value: 1 },
        opacity: 1,
        color: { r: 20, g: 40, b: 60 },
        blendMode: 'normal'
      }]
    }
  };
  const result = rasterizeLayerEffects(input);
  assert.deepEqual(result.unsupported, []);
  assert.deepEqual(result.applied, ['dropShadow']);
  assert.ok(result.width > input.width);
  assert.ok(result.height > input.height);
  assert.ok(result.offset.x < 0 && result.offset.y < 0);
  const sourceX = -result.offset.x;
  const sourceY = -result.offset.y;
  const sourcePixel = (sourceY * result.width + sourceX) * 4;
  assert.deepEqual(Array.from(result.data.slice(sourcePixel, sourcePixel + 4)), [0, 0, 0, 255]);
  const shadowX = sourceX + 3;
  const shadowY = sourceY;
  const shadowPixel = (shadowY * result.width + shadowX) * 4;
  assert.ok(result.data[shadowPixel + 3] > 0, 'shadow must extend beyond the source alpha');
});

test('disabled drop shadow does not alter dimensions or pixels', () => {
  const data = rgba(2, 1, [[0, 0, [200, 100, 50, 255]]]);
  const result = rasterizeLayerEffects({
    width: 2, height: 1, data,
    effects: { dropShadow: [{ enabled: false, angle: 90, distance: { units: 'Pixels', value: 5 }, size: { units: 'Pixels', value: 3 } }] }
  });
  assert.equal(result.width, 2);
  assert.equal(result.height, 1);
  assert.deepEqual(result.offset, { x: 0, y: 0 });
  assert.deepEqual(Array.from(result.data), Array.from(data));
  assert.deepEqual(result.unsupported, []);
});

test('unsupported active layer effects remain fail-closed', () => {
  const result = rasterizeLayerEffects({
    width: 1, height: 1, data: rgba(1, 1, []),
    effects: { patternOverlay: { enabled: true } }
  });
  assert.deepEqual(result.unsupported, ['patternOverlay']);
});
