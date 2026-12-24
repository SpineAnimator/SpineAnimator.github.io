import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { rasterizeLayerEffects, rasterizeLayerMask, mergeClippingStack } = require('../../layer-effects.js');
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
  const centerX = 3, centerY = 3;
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

function maskRgba(values, width, height, extra = {}) {
  const data = new Uint8ClampedArray(values.length * 4);
  values.forEach((value, i) => {
    data[i * 4] = value; data[i * 4 + 1] = value; data[i * 4 + 2] = value;
    data[i * 4 + 3] = 255;
  });
  return { imageData: { data, width, height }, left: 0, top: 0, ...extra };
}
function maskSource(alphaValues) {
  const data = new Uint8ClampedArray(alphaValues.length * 4);
  alphaValues.forEach((alpha, i) => { data[i * 4 + 3] = alpha; });
  return data;
}
test('bitmap mask multiplies source alpha: black hides, white reveals, gray is partial', () => {
  const result = rasterizeLayerMask({ data: maskSource([255,255,255]), width: 3, height: 1, mask: maskRgba([0,128,255],3,1) });
  assert.deepEqual([result.data[3],result.data[7],result.data[11]],[0,128,255]);
  assert.equal(result.unsupported.length,0);
});
test('bitmap mask respects bounds and defaultColor outside its pixels', () => {
  const result = rasterizeLayerMask({ data: maskSource([255,255,255]), width: 3, height: 1, mask: maskRgba([255],1,1,{left:1,defaultColor:0}) });
  assert.deepEqual([result.data[3],result.data[7],result.data[11]],[0,255,0]);
});
test('bitmap mask respects positionRelativeToLayer offsets', () => {
  const result = rasterizeLayerMask({ data: maskSource([255,255,255]), width: 3, height: 1, layerLeft:10, layerTop:4, mask: maskRgba([255],1,1,{left:1,positionRelativeToLayer:true,defaultColor:0}) });
  assert.deepEqual([result.data[3],result.data[7],result.data[11]],[0,255,0]);
});
test('bitmap mask density blends with full visibility', () => {
  const result = rasterizeLayerMask({ data: maskSource([255]), width:1, height:1, mask: maskRgba([0],1,1,{userMaskDensity:0.5}) });
  assert.equal(result.data[3],128);
});
test('disabled bitmap masks are no-ops and feathered masks remain unsupported', () => {
  const source=maskSource([200]);
  const disabled=rasterizeLayerMask({data:source,width:1,height:1,mask:maskRgba([0],1,1,{disabled:true})});
  assert.equal(disabled.data[3],200);
  const feathered=rasterizeLayerMask({data:source,width:1,height:1,mask:maskRgba([255],1,1,{userMaskFeather:2})});
  assert.ok(feathered.unsupported.some(item=>/feather/i.test(item)));
});
test('bitmap mask normalizes 16-bit and float samples', () => {
  const source=maskSource([255]);
  const a=rasterizeLayerMask({data:source,width:1,height:1,mask:{imageData:{data:new Uint16Array([0,0,0,65535]),width:1,height:1}}});
  const b=rasterizeLayerMask({data:source,width:1,height:1,mask:{imageData:{data:new Float32Array([0.5,0.5,0.5,1]),width:1,height:1}}});
  assert.equal(a.data[3],0);
  assert.equal(b.data[3],128);
});


function clippingLayer(id, rgba, bounds, clipping = false) {
  const width = bounds.width, height = bounds.height;
  return { id, name:id, clipping, bounds:{...bounds}, width, height, data:new Uint8ClampedArray(rgba) };
}

test('clipping layers are merged into the nearest base and omitted as separate attachments', () => {
  const base = clippingLayer('base', [255,0,0,255, 0,0,0,0], {x:0,y:0,width:2,height:1});
  const clipped = clippingLayer('shine', [0,0,255,255, 0,255,0,255], {x:0,y:0,width:2,height:1}, true);
  const below = clippingLayer('below', [10,20,30,255], {x:0,y:0,width:1,height:1});
  const result = mergeClippingStack([base,clipped,below]);
  assert.deepEqual(result.map(layer=>layer.id), ['base','below']);
  assert.deepEqual([...result[0].data], [0,0,255,255, 0,0,0,0]);
  assert.deepEqual([...base.data], [255,0,0,255, 0,0,0,0], 'the source base pixels must not be mutated');
});

test('clipping layers are clipped by the base alpha and global pixel bounds', () => {
  const base = clippingLayer('base', [255,0,0,255, 255,0,0,0], {x:10,y:10,width:2,height:1});
  const clipped = clippingLayer('clip', [255,255,0,255, 0,0,255,255, 0,255,0,255], {x:9,y:10,width:3,height:1}, true);
  const result = mergeClippingStack([base,clipped]);
  assert.deepEqual([...result[0].data], [0,0,255,255, 255,0,0,0]);
});

test('each clipped layer uses the original base alpha, not alpha added by previous clipped layers', () => {
  const base = clippingLayer('base', [255,255,255,128], {x:0,y:0,width:1,height:1});
  const red = clippingLayer('red', [255,0,0,255], {x:0,y:0,width:1,height:1}, true);
  const blue = clippingLayer('blue', [0,0,255,255], {x:0,y:0,width:1,height:1}, true);
  const result = mergeClippingStack([base,red,blue]);
  assert.equal(result.length,1);
  assert.equal(result[0].data[3],223);
});

test('a clipping layer without a base below fails closed', () => {
  const clipped = clippingLayer('orphan', [0,0,0,255], {x:0,y:0,width:1,height:1}, true);
  assert.throws(()=>mergeClippingStack([clipped]), /no base layer below/i);
});
