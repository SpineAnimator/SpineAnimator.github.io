import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const handoff = readFileSync(new URL('../sa-handoff.js', import.meta.url), 'utf8');

test('PSD2JSON layer map retains source names, source indices, hierarchy and bounds', () => {
  assert.match(app, /sourceIndex=Number\.isInteger\(item\.sourceIndex\)/);
  assert.match(app, /item\.hierarchy\)\?item\.hierarchy\.slice\(0,-1\):\[\]/);
  assert.match(app, /bounds:\{\.\.\.item\.bounds\}/);
  assert.match(app, /sourceName:item\.name/);
  assert.match(handoff, /sourceName:layer\.sourceName, sourceIndex:layer\.sourceIndex/);
});

test('PSD2JSON archive scope does not claim omitted or hidden source layers are preserved', () => {
  assert.match(app, /hidden or omitted source layers cannot be reconstructed/i);
  assert.doesNotMatch(app, /Hidden layers remain in source metadata/);
  assert.match(page, /Only the raster layers included by the PSD2JSON export/);
});

test('PSD2JSON composite is explicitly marked unverified against Photoshop', () => {
  assert.match(app, /compositeAudit:\{status:'not-checked'/);
  assert.match(page, /no independent flattened Photoshop composite/);
  assert.match(app, /Photoshop pixel parity is not certified/);
});

test('legacy direct PSD parser and Photoshop layer-effect rasterizer are not loaded', () => {
  assert.doesNotMatch(app + page, /ag-psd|agPsd|readPsd|SpineLayerEffects/);
  assert.match(page, /zip-reader\.js/);
  assert.match(page, /psd2json-import\.js/);
});
