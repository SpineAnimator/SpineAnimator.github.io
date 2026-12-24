import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { rasterizeLayerEffects } = require('../../layer-effects.js');
const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('legacy Photoshop layer-effect rasterizer is no longer part of the PSD2JSON browser route', () => {
  assert.doesNotMatch(app + page, /SpineLayerEffects|rasterizeLayerEffects|ag-psd|readPsd/);
  assert.match(page, /psd2json-import\.js/);
  assert.match(page, /zip-reader\.js/);
});

test('independent layer-effect helper remains deterministic but is not claimed as PSD2JSON parity', () => {
  const pixels = new Uint8ClampedArray([255, 255, 255, 255]);
  const result = rasterizeLayerEffects({width:1,height:1,data:pixels,effects:{
    dropShadow:[{enabled:true,size:{value:2,units:'Pixels'},distance:{value:3,units:'Pixels'},
      choke:{value:0,units:'Pixels'},angle:0,opacity:1,color:{r:0,g:0,b:0},blendMode:'normal'}]
  }});
  assert.deepEqual(result.unsupported, []);
  assert.ok(result.width > 1 && result.height > 1);
  assert.equal(result.data.length, result.width * result.height * 4);
});
