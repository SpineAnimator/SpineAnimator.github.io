import test from 'node:test';
import assert from 'node:assert/strict';
import pixelData from '../pixel-data.js';

test('PSD pixel channel formats normalize to tightly packed RGBA', () => {
  const cases = [
    { name: 'RGBA', input: [10, 20, 30, 40, 50, 60, 70, 80], expected: [10, 20, 30, 40, 50, 60, 70, 80] },
    { name: 'RGB', input: [10, 20, 30, 50, 60, 70], expected: [10, 20, 30, 255, 50, 60, 70, 255] },
    { name: 'grayscale-alpha', input: [25, 90, 180, 220], expected: [25, 25, 25, 90, 180, 180, 180, 220] },
    { name: 'grayscale', input: [25, 180], expected: [25, 25, 25, 255, 180, 180, 180, 255] }
  ];
  for (const item of cases) {
    const result = pixelData.toRgba(new Uint8Array(item.input), 2, 1, 'fixture');
    assert.ok(result instanceof Uint8ClampedArray, item.name);
    assert.deepEqual(Array.from(result), item.expected, item.name);
  }
});

test('PSD pixel normalization rejects malformed dimensions and byte lengths with layer context', () => {
  assert.throws(
    () => pixelData.toRgba(new Uint8Array(15), 2, 2, 'broken-layer'),
    /broken-layer.*15 bytes.*2×2.*RGBA, RGB, grayscale-alpha or grayscale/
  );
  assert.throws(
    () => pixelData.toRgba(new Uint8Array(4), 0, 1, 'zero-layer'),
    /Invalid PSD pixel dimensions.*zero-layer/
  );
});
