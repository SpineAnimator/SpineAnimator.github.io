import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('hidden PSD layers remain in the complete source map when excluded from animation', () => {
  assert.doesNotMatch(app, /if\s*\(ignoreHidden\s*&&\s*!visible\)\s*continue/);
  assert.match(app, /sourceLayers\.push\(record\)/);
  assert.match(app, /record\.excludedReason\s*=\s*['"]hidden-layer['"]/);
  assert.match(app, /selected:visible,sourceBounds/);
  assert.match(app, /record\.selected=visible/);\n  assert.match(app, /record\.excludedReason='hidden-layer';[\\s\\S]{0,140}if\\(isGroup\\)walk\\(layer,depth\\+1,visible/);
  assert.match(page, /Exclude hidden layers from animation/);
});

test('background PSD layers remain in the source map when excluded from animation', () => {
  assert.doesNotMatch(app, /if\s*\(ignoreBg\s*&&[\s\S]{0,120}?\)\s*continue/);
  assert.match(app, /record\.excludedReason\s*=\s*['"]background-layer['"]/);\n  assert.match(app, /record\.excludedReason='background-layer';[\\s\\S]{0,100}if\\(isGroup\\)walk\\(layer,depth\\+1,visible/);
  assert.match(page, /Exclude Background layer from animation/);
});
