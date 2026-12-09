import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require=createRequire(import.meta.url);
const {rasterizeLayerEffects}=require('../../layer-effects.js');

function pixel(){return {width:1,height:1,data:new Uint8ClampedArray([40,80,120,255])};}

test('stroke, innerShadow and bevel stay fail-closed until their rasterizers are implemented',()=>{
  for(const key of ['innerShadow','bevel']){
    const result=rasterizeLayerEffects({...pixel(),effects:{[key]:[{enabled:true}]}});
    assert.deepEqual([...result.data],[40,80,120,255],key+' must not silently alter source pixels');
    assert.ok(result.unsupported.some(item=>item.startsWith(key)),key+' must be reported as unsupported');
  }
});

test('disabled Photoshop effects do not alter source pixels or report unsupported work',()=>{
  const result=rasterizeLayerEffects({...pixel(),effects:{
    stroke:[{enabled:false}],innerShadow:[{enabled:false}],bevel:{enabled:false}
  }});
  assert.deepEqual([...result.data],[40,80,120,255]);
  assert.deepEqual(result.applied,[]);
  assert.deepEqual(result.unsupported,[]);
});

test('effect renderer reports unsupported effect types without discarding supported output',()=>{
  const result=rasterizeLayerEffects({...pixel(),effects:{
    innerShadow:[{enabled:true}],solidFill:{enabled:true,color:{r:200,g:100,b:50},opacity:1}
  }});
  assert.deepEqual(result.applied,['solidFill']);
  assert.ok(result.unsupported.some(item=>item.startsWith('innerShadow')));
  assert.equal(result.data.length,4);
  assert.equal(result.data[3],255);
});

test('solid-color outside stroke expands bounds and preserves source pixels',()=>{
  const result=rasterizeLayerEffects({...pixel(),effects:{stroke:[{
    enabled:true,size:{units:'Pixels',value:1},position:'outside',fillType:'color',
    color:{r:255,g:0,b:0},opacity:1,blendMode:'normal'
  }]}});
  assert.deepEqual(result.applied,['stroke']);
  assert.deepEqual(result.unsupported,[]);
  assert.equal(result.width,5);
  assert.equal(result.height,5);
  assert.deepEqual(result.offset,{x:-2,y:-2});
  const center=((2*result.width)+2)*4;
  assert.deepEqual([...result.data.slice(center,center+4)],[40,80,120,255]);
  assert.ok(result.data.some((value,index)=>index%4===0&&value===255));
});

test('solid-color inside stroke overlays source alpha without changing canvas bounds',()=>{
  const result=rasterizeLayerEffects({...pixel(),effects:{stroke:[{
    enabled:true,size:{units:'Pixels',value:1},position:'inside',fillType:'color',
    color:{r:255,g:0,b:0},opacity:1,blendMode:'normal'
  }]}});
  assert.deepEqual(result.applied,['stroke']);
  assert.deepEqual(result.unsupported,[]);
  assert.equal(result.width,3);
  assert.equal(result.height,3);
  assert.deepEqual(result.offset,{x:-1,y:-1});
  const center=((1*result.width)+1)*4;
  assert.ok(result.data[center]>40);
  assert.equal(result.data[center+3],255);
});

test('gradient and pattern strokes remain fail-closed',()=>{
  for(const fillType of ['gradient','pattern']){
    const result=rasterizeLayerEffects({...pixel(),effects:{stroke:[{
      enabled:true,size:{units:'Pixels',value:2},position:'outside',fillType,
      color:{r:255,g:0,b:0},opacity:1
    }]}});
    assert.deepEqual([...result.data],[40,80,120,255]);
    assert.ok(result.unsupported.some(item=>item.startsWith('stroke')));
  }
});

test('active stroke diagnostics preserve original effect-array indices',()=>{
  const result=rasterizeLayerEffects({...pixel(),effects:{stroke:[
    {enabled:false},
    {enabled:true,size:{units:'Pixels',value:2},position:'outside',fillType:'gradient',
      color:{r:255,g:0,b:0},opacity:1}
  ]}});
  assert.ok(result.unsupported.some(item=>item.startsWith('stroke[1]:')),
    'unsupported active stroke must retain its source array index');
  assert.ok(!result.unsupported.some(item=>item.startsWith('stroke[0]:')),
    'disabled stroke must not shift the diagnostic index');
});
