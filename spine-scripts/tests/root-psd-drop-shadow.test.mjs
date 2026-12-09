import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../app.js', import.meta.url), 'utf8');

test('PSD layer effects construct ImageData with the rasterized output dimensions', () => {
  assert.match(
    source,
    //new ImageData\\\(new Uint8ClampedArray\\\(effectResult\\.data\\\),\\s\*effectWidth,\\s\*effectHeight\\\)//,
    'expanded drop-shadow pixels must use the dimensions returned by the rasterizer'
  );
});

test('PSD layer bounds include the rasterizer expansion offset', () => {
  assert.match(
    source,
    /x:\s*bounds\.x\s*\+\s*effectOffset\.x/,
    'expanded shadow canvas must be positioned using its negative padding offset'
  );
  assert.match(
    source,
    /y:\s*bounds\.y\s*\+\s*effectOffset\.y/,
    'expanded shadow canvas must be positioned using its negative padding offset'
  );
});
