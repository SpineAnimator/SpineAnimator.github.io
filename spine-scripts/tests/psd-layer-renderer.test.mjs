import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {rasterizeLayerSource,applyRasterMask}=require('../../psd-layer-renderer.js');

test('raster mask multiplies source alpha and preserves RGB',()=>{
  const source={width:2,height:1,data:new Uint8ClampedArray([255,10,20,255,30,40,50,128])};
  const mask={width:2,height:1,data:new Uint8ClampedArray([0,0,0,255,255,255,255,255])};
  const result=applyRasterMask(source,{imageData:mask,defaultColor:0},{x:0,y:0});
  assert.deepEqual([...result.data],[255,10,20,0,30,40,50,128]);
  assert.equal(result.applied,true);
});

test('raster mask respects layer-to-mask offsets and default color',()=>{
  const source={width:2,height:1,data:new Uint8ClampedArray([1,2,3,255,4,5,6,255])};
  const mask={left:1,top:0,defaultColor:255,imageData:{width:1,height:1,data:new Uint8ClampedArray([0,0,0,255])}};
  const result=applyRasterMask(source,mask,{x:0,y:0});
  assert.equal(result.data[3],255);
  assert.equal(result.data[7],0);
});

test('disabled raster masks are not applied',()=>{
  const source={width:1,height:1,data:new Uint8ClampedArray([10,20,30,200])};
  const result=rasterizeLayerSource({ ...source,layer:{mask:{disabled:true}},bounds:{x:0,y:0},documentSize:{width:1,height:1}});
  assert.deepEqual([...result.data],[10,20,30,200]);
  assert.deepEqual(result.applied,[]);
});

test('vector masks with no path data fail closed with a diagnostic',()=>{
  const source={width:1,height:1,data:new Uint8ClampedArray([10,20,30,200])};
  const result=rasterizeLayerSource({ ...source,layer:{vectorMask:{paths:[]}},bounds:{x:0,y:0},documentSize:{width:1,height:1}});
  assert.ok(result.unsupported.some(reason=>reason.startsWith('vectorMask:')));
});
