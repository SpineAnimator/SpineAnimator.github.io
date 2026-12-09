import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require=createRequire(import.meta.url);
const {rasterizeLayerEffects}=require('../../layer-effects.js');

function pixel(){return {width:1,height:1,data:new Uint8ClampedArray([40,80,120,255])};}

test('stroke, innerShadow and bevel stay fail-closed until their rasterizers are implemented',()=>{
  for(const key of ['stroke','innerShadow','bevel']){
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
    stroke:[{enabled:true}],solidFill:{enabled:true,color:{r:200,g:100,b:50},opacity:1}
  }});
  assert.deepEqual(result.applied,['solidFill']);
  assert.ok(result.unsupported.some(item=>item.startsWith('stroke')));
  assert.equal(result.data.length,4);
  assert.equal(result.data[3],255);
});
