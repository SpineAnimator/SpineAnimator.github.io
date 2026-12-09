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
  assert.match(app, /record\.selected=visible/);
  assert.match(app, /walk\(layer,depth\+1,visible,\[\.\.\.groupPath,sourceName\],\x27hidden-layer\x27,effectiveOpacity\)/);
  assert.match(page, /Exclude hidden layers from animation/);
});

test('background PSD layers remain in the source map when excluded from animation', () => {
  assert.doesNotMatch(app, /if\s*\(ignoreBg\s*&&[\s\S]{0,120}?\)\s*continue/);
  assert.match(app, /record\.excludedReason\s*=\s*['"]background-layer['"]/);
  assert.match(app, /walk\(layer,depth\+1,visible,\[\.\.\.groupPath,sourceName\],\x27background-layer\x27,effectiveOpacity\)/);
  assert.match(page, /Exclude Background layer from animation/);
});

test('ignored and Background groups preserve descendants without animating them', () => {
  assert.match(app, /function walk\(group,depth=0,parentVisible=true,groupPath=\[\],inheritedExcludedReason=null,parentOpacity=1\)/);
  assert.match(app, /record\.excludedReason=inheritedExcludedReason/);
  assert.match(app, /walk\(layer,depth\+1,visible,\[\.\.\.groupPath,sourceName\],'ignore-tag',effectiveOpacity\)/);
  assert.match(app, /walk\(layer,depth\+1,visible,\[\.\.\.groupPath,sourceName\],'background-layer',effectiveOpacity\)/);
  assert.match(app, /walk\(layer,depth\+1,visible,\[\.\.\.groupPath,sourceName\],'hidden-layer',effectiveOpacity\)/);
});


test('priority browser PSD parser rasterizes supported layer effects and preserves expanded offsets',()=>{
  assert.match(page, /..\/layer-effects\.js/);
  assert.match(app, /window\.SpineLayerEffects/);
  assert.match(app, /rasterizeLayerEffects\(/);
  assert.match(app, /function applyOpacity\(source,opacity\)/);
  assert.match(app, /applyOpacity\(rawCanvas,Math\.max\(0,Math\.min\(1,effectiveOpacity\)\)\)/);
  assert.match(app, /parentOpacity=1/);
  assert.match(app, /effectOffset\.x\+attachment\.offset\.x/);
  assert.match(app, /effectOffset\.y\+attachment\.offset\.y/);
  assert.match(app, /const children=group\.children\|\|\[\]/);
  assert.match(app, /const renderLayerOrder=items=>/);
  assert.match(app, /for\(const layer of items\)if\(layer\.visible\)context\.drawImage/);
  assert.match(app, /const forwardCanvas=renderLayerOrder\(flat\),reverseCanvas=renderLayerOrder\(flat\.slice\(\)\.reverse\(\)\)/);
  assert.match(app, /if\(auditStatus==='mismatch'\)[\s\S]*?addUnsupported\('PSD composite'/);
  assert.match(app, /rasterizedFromSmartObject/);
  assert.match(app, /Smart Object does not expose rasterized pixel content/);
  assert.doesNotMatch(app, /hasData\(layer\.smartObject\).*addUnsupported/);
  assert.match(app, /mismatchRatio:mismatchPixels\/totalPixels/);
  assert.doesNotMatch(app, /hasData\(layer\.effects\)\)addUnsupported\(name,'layer effects and filter masks are not supported'\)/);
});

test('priority ag-psd parser converts decoded channel samples by bit-depth semantics',()=>{
  assert.match(app,/readPsd\(buffer,\{skipThumbnail:true,useImageData:true\}\)/);
  assert.match(app,/image\.data&&Number\.isFinite\(image\.width\)&&Number\.isFinite\(image\.height\)/);
  assert.match(app,/const expectedLength=width\*height\*4/);
  assert.match(app,/data\?\.length!==expectedLength/);
  assert.match(app,/data instanceof Uint16Array/);
  assert.match(app,/data\[i\]>>>8/);
  assert.match(app,/data instanceof Float32Array/);
  assert.match(app,/Math\.pow\(linear,1\/2\.2\)\*255/);
  assert.match(app,/rgba\[i\+3\]=Math\.round\(alpha\*255\)/);
  assert.match(app,/new ImageData\(rgba,width,height\)/);
  assert.match(app,/window\.__saPsdImageDataSourceFailure=diagnostic/);
  assert.doesNotMatch(app,/subarray\(0,\s*expectedLength\)|slice\(0,\s*expectedLength\)/);
});
