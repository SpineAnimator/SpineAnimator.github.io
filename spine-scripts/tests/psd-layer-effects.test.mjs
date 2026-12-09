import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require=createRequire(import.meta.url);
const {rasterizeLayerEffects}=require('../../layer-effects.js');

function pixel(){return {width:1,height:1,data:new Uint8ClampedArray([40,80,120,255])};}

test('smooth inner bevel shades opaque edges while preserving source alpha',()=>{
  const width=9,height=9,data=new Uint8ClampedArray(width*height*4);
  for(let y=1;y<8;y++)for(let x=1;x<8;x++){const p=(y*width+x)*4;data[p]=120;data[p+1]=100;data[p+2]=80;data[p+3]=255;}
  const result=rasterizeLayerEffects({width,height,data,effects:{bevel:{enabled:true,size:{units:'Pixels',value:2},angle:135,altitude:45,strength:100,style:'inner bevel',technique:'smooth',direction:'up',highlightColor:{r:255,g:255,b:255},shadowColor:{r:0,g:0,b:0},highlightOpacity:0.8,shadowOpacity:0.8}}});
  assert.deepEqual(result.applied,['bevel']);assert.deepEqual(result.unsupported,[]);
  const edge=(1*width+4)*4,center=(4*width+4)*4;
  assert.notDeepEqual([...result.data.slice(edge,edge+3)],[120,100,80]);
  assert.deepEqual([...result.data.slice(center,center+3)],[120,100,80]);
  for(let p=3;p<result.data.length;p+=4)assert.equal(result.data[p],data[p]);
});

test('unsupported bevel styles and shape contours fail closed without changing pixels',()=>{
  for(const bevel of [{enabled:true,size:{units:'Pixels',value:2},style:'outer bevel'},{enabled:true,size:{units:'Pixels',value:2},style:'inner bevel',useShape:true}]){
    const result=rasterizeLayerEffects({...pixel(),effects:{bevel}});
    assert.ok(result.unsupported.some(item=>item.startsWith('bevel:')));assert.deepEqual([...result.data],[40,80,120,255]);
  }
});

test('standard inner shadow darkens the inside edge and preserves alpha',()=>{
  const width=7,height=7,data=new Uint8ClampedArray(width*height*4);
  for(let y=1;y<6;y++)for(let x=1;x<6;x++){const p=(y*width+x)*4;data[p]=200;data[p+1]=180;data[p+2]=160;data[p+3]=255;}
  const result=rasterizeLayerEffects({width,height,data,effects:{innerShadow:[{enabled:true,size:{units:'Pixels',value:2},distance:{units:'Pixels',value:0},angle:0,choke:{units:'Pixels',value:0},opacity:1,color:{r:0,g:0,b:0},blendMode:'normal'}]}});
  assert.deepEqual(result.applied,['innerShadow']);assert.deepEqual(result.unsupported,[]);
  const edge=(1*width+1)*4,center=(3*width+3)*4;
  assert.ok(result.data[edge]<200);assert.ok(result.data[center]>result.data[edge]);assert.equal(result.data[edge+3],255);assert.equal(result.data[center+3],255);
});

test('inner-shadow rejects out-of-range choke and RGB values without modifying pixels',()=>{
  for(const effect of [{enabled:true,size:{units:'Pixels',value:2},distance:{units:'Pixels',value:1},angle:45,choke:125,opacity:1,color:{r:0,g:0,b:0}},{enabled:true,size:{units:'Pixels',value:2},distance:{units:'Pixels',value:1},angle:45,choke:0,opacity:1,color:{r:300,g:0,b:0}}]){
    const result=rasterizeLayerEffects({...pixel(),effects:{innerShadow:[effect]}});assert.ok(result.unsupported.some(item=>item.startsWith('innerShadow:')));assert.deepEqual([...result.data],[40,80,120,255]);
  }
});

test('inner shadow with another active effect fails closed atomically until Photoshop order is verified',()=>{
  const result=rasterizeLayerEffects({...pixel(),effects:{innerShadow:[{enabled:true,size:{units:'Pixels',value:2},distance:{units:'Pixels',value:1},angle:45,opacity:1,color:{r:0,g:0,b:0}}],solidFill:{enabled:true,color:{r:200,g:100,b:50},opacity:1}}});
  assert.deepEqual([...result.data],[40,80,120,255]);assert.deepEqual(result.applied,[]);
  assert.ok(result.unsupported.some(item=>item.startsWith('innerShadow[0]: combined Photoshop effect ordering is not verified')));
  assert.ok(result.unsupported.some(item=>item.startsWith('solidFill: mixed Photoshop effect ordering is not verified')));
});

test('drop shadow requiring global light fails closed when document angle is absent',()=>{
  const result=rasterizeLayerEffects({...pixel(),effects:{dropShadow:[{enabled:true,useGlobalLight:true,size:{units:'Pixels',value:2},distance:{units:'Pixels',value:1},angle:45,opacity:1,color:{r:0,g:0,b:0}}]}});
  assert.ok(result.unsupported.some(item=>item.includes('global-light angle is missing')));assert.deepEqual([...result.data],[40,80,120,255]);
});

test('inner shadow requiring global light fails closed when document angle is absent',()=>{
  const result=rasterizeLayerEffects({...pixel(),effects:{innerShadow:[{enabled:true,useGlobalLight:true,size:{units:'Pixels',value:2},distance:{units:'Pixels',value:1},angle:45,opacity:1,color:{r:0,g:0,b:0}}]}});
  assert.ok(result.unsupported.some(item=>item.includes('global-light angle is missing')));assert.deepEqual([...result.data],[40,80,120,255]);
});

test('multiple inner shadows are composited in source array order',()=>{
  const width=7,height=7,data=new Uint8ClampedArray(width*height*4);
  for(let y=1;y<6;y++)for(let x=1;x<6;x++){const p=(y*width+x)*4;data[p]=200;data[p+1]=180;data[p+2]=160;data[p+3]=255;}
  const shadow={enabled:true,size:{units:'Pixels',value:2},distance:{units:'Pixels',value:0},angle:0,choke:{units:'Pixels',value:0},opacity:0.6,color:{r:0,g:0,b:0},blendMode:'normal'};
  const single=rasterizeLayerEffects({width,height,data,effects:{innerShadow:[shadow]}});
  const stacked=rasterizeLayerEffects({width,height,data,effects:{innerShadow:[shadow,{...shadow}]}});
  assert.deepEqual(stacked.applied,['innerShadow']);assert.deepEqual(stacked.unsupported,[]);
  const edge=(1*width+1)*4;assert.ok(stacked.data[edge]<single.data[edge],'two shadows should composite sequentially');
  for(let p=3;p<stacked.data.length;p+=4)assert.equal(stacked.data[p],data[p]);
});

test('unsupported inner-shadow blend modes fail closed',()=>{
  const result=rasterizeLayerEffects({...pixel(),effects:{innerShadow:[{enabled:true,size:{units:'Pixels',value:2},distance:{units:'Pixels',value:1},angle:45,opacity:1,color:{r:0,g:0,b:0},blendMode:'multiply'}]}});
  assert.ok(result.unsupported.some(item=>item.startsWith('innerShadow:')));assert.deepEqual([...result.data],[40,80,120,255]);
});

test('disabled Photoshop effects do not alter source pixels or report unsupported work',()=>{
  const result=rasterizeLayerEffects({...pixel(),effects:{stroke:[{enabled:false}],innerShadow:[{enabled:false}],bevel:{enabled:false}}});
  assert.deepEqual([...result.data],[40,80,120,255]);assert.deepEqual(result.applied,[]);assert.deepEqual(result.unsupported,[]);
});

test('mixed supported and unsupported effect types fail closed without partial compositing',()=>{
  const result=rasterizeLayerEffects({...pixel(),effects:{innerShadow:[{enabled:true}],solidFill:{enabled:true,color:{r:200,g:100,b:50},opacity:1}}});
  assert.deepEqual([...result.data],[40,80,120,255]);assert.deepEqual(result.applied,[]);
  assert.ok(result.unsupported.some(item=>item.startsWith('innerShadow[0]: combined Photoshop effect ordering is not verified')));
  assert.ok(result.unsupported.some(item=>item.startsWith('solidFill: mixed Photoshop effect ordering is not verified')));
});

test('solid-color stroke supports ag-psd RGBA colors and applies color alpha',()=>{
  const result=rasterizeLayerEffects({...pixel(),effects:{stroke:[{enabled:true,size:{units:'Pixels',value:2},position:'outside',fillType:'color',color:{r:255,g:0,b:0,a:128},opacity:1,blendMode:'normal'}]}});
  assert.deepEqual(result.applied,['stroke']);assert.deepEqual(result.unsupported,[]);
  const adjacent=((3*result.width)+2)*4;assert.equal(result.data[adjacent],255);assert.equal(result.data[adjacent+3],128);
});

test('solid-color outside stroke expands bounds and preserves source pixels',()=>{
  const result=rasterizeLayerEffects({...pixel(),effects:{stroke:[{enabled:true,size:{units:'Pixels',value:1},position:'outside',fillType:'color',color:{r:255,g:0,b:0},opacity:1,blendMode:'normal'}]}});
  assert.deepEqual(result.applied,['stroke']);assert.deepEqual(result.unsupported,[]);assert.equal(result.width,5);assert.equal(result.height,5);assert.deepEqual(result.offset,{x:-2,y:-2});
  const center=((2*result.width)+2)*4;assert.deepEqual([...result.data.slice(center,center+4)],[40,80,120,255]);assert.ok(result.data.some((value,index)=>index%4===0&&value===255));
});

test('solid-color inside stroke overlays source alpha without changing canvas bounds',()=>{
  const result=rasterizeLayerEffects({...pixel(),effects:{stroke:[{enabled:true,size:{units:'Pixels',value:1},position:'inside',fillType:'color',color:{r:255,g:0,b:0},opacity:1,blendMode:'normal'}]}});
  assert.deepEqual(result.applied,['stroke']);assert.deepEqual(result.unsupported,[]);assert.equal(result.width,3);assert.equal(result.height,3);assert.deepEqual(result.offset,{x:-1,y:-1});
  const center=((1*result.width)+1)*4;assert.ok(result.data[center]>40);assert.equal(result.data[center+3],255);
});

test('gradient and pattern strokes remain fail-closed',()=>{
  for(const fillType of ['gradient','pattern']){const result=rasterizeLayerEffects({...pixel(),effects:{stroke:[{enabled:true,size:{units:'Pixels',value:2},position:'outside',fillType,color:{r:255,g:0,b:0},opacity:1}]}});assert.deepEqual([...result.data],[40,80,120,255]);assert.ok(result.unsupported.some(item=>item.startsWith('stroke')));}
});

test('active stroke diagnostics preserve original effect-array indices',()=>{
  const result=rasterizeLayerEffects({...pixel(),effects:{stroke:[{enabled:false},{enabled:true,size:{units:'Pixels',value:2},position:'outside',fillType:'gradient',color:{r:255,g:0,b:0},opacity:1}]}});
  assert.ok(result.unsupported.some(item=>item.startsWith('stroke[1]:')));assert.ok(!result.unsupported.some(item=>item.startsWith('stroke[0]:')));
});

test('solid-color stroke accepts ag-psd FRGB effect colors',()=>{
  const result=rasterizeLayerEffects({...pixel(),effects:{stroke:[{enabled:true,size:{units:'Pixels',value:1},position:'outside',fillType:'color',color:{fr:1,fg:0.5,fb:0},opacity:1,blendMode:'normal'}]}});
  assert.deepEqual(result.applied,['stroke']);assert.deepEqual(result.unsupported,[]);
  const edge=((2*result.width)+1)*4;
  assert.equal(result.data[edge],255);assert.equal(result.data[edge+1],128);assert.equal(result.data[edge+2],0);
});
test('mixed effect stacks fail closed atomically with per-effect diagnostics',()=>{
  const source=pixel();
  const result=rasterizeLayerEffects({...source,effects:{
    stroke:[{enabled:true,size:{units:'Pixels',value:2},position:'outside',fillType:'color',color:{r:255,g:0,b:0},opacity:1}],
    bevel:{enabled:true,size:{units:'Pixels',value:2},style:'inner bevel',technique:'smooth',angle:135,altitude:45}
  }});
  assert.deepEqual([...result.data],[40,80,120,255]);
  assert.deepEqual(result.applied,[]);
  assert.ok(result.unsupported.some(item=>item.startsWith('stroke[0]: mixed Photoshop effect ordering is not verified')));
  assert.ok(result.unsupported.some(item=>item.startsWith('bevel: mixed Photoshop effect ordering is not verified')));
});


test('FRGB colors are normalized for solid fills and gradient stops',()=>{
  const fill=rasterizeLayerEffects({...pixel(),effects:{solidFill:{enabled:true,color:{fr:1,fg:0.5,fb:0},opacity:1}}});
  assert.deepEqual(fill.applied,['solidFill']);assert.deepEqual(fill.unsupported,[]);
  assert.deepEqual([...fill.data],[255,128,0,255]);
  const gradient=rasterizeLayerEffects({...pixel(),effects:{gradientOverlay:{enabled:true,type:'linear',angle:0,scale:100,opacity:1,gradient:{type:'solid',colorStops:[{location:0,color:{fr:1,fg:0,fb:0}},{location:1,color:{fr:0,fg:0,fb:1}}]}}}});
  assert.deepEqual(gradient.applied,['gradientOverlay']);assert.deepEqual(gradient.unsupported,[]);
});

test('FRGB colors are normalized for inner and drop shadows',()=>{
  const width=7,height=7,data=new Uint8ClampedArray(width*height*4);
  for(let y=1;y<6;y++)for(let x=1;x<6;x++){const p=(y*width+x)*4;data[p]=200;data[p+1]=180;data[p+2]=160;data[p+3]=255;}
  const inner=rasterizeLayerEffects({width,height,data,effects:{innerShadow:[{enabled:true,size:{units:'Pixels',value:2},distance:{units:'Pixels',value:0},angle:0,choke:{units:'Pixels',value:0},opacity:1,color:{fr:0,fg:0,fb:0},blendMode:'normal'}]}});
  assert.deepEqual(inner.applied,['innerShadow']);assert.deepEqual(inner.unsupported,[]);
  const drop=rasterizeLayerEffects({...pixel(),effects:{dropShadow:[{enabled:true,size:{units:'Pixels',value:0},distance:{units:'Pixels',value:0},angle:0,opacity:1,color:{fr:1,fg:0,fb:0},blendMode:'normal'}]}});
  assert.deepEqual(drop.applied,['dropShadow']);assert.deepEqual(drop.unsupported,[]);
});

test('FRGB bevel highlight and shadow colors are accepted',()=>{
  const width=9,height=9,data=new Uint8ClampedArray(width*height*4);
  for(let y=1;y<8;y++)for(let x=1;x<8;x++){const p=(y*width+x)*4;data[p]=120;data[p+1]=100;data[p+2]=80;data[p+3]=255;}
  const result=rasterizeLayerEffects({width,height,data,effects:{bevel:{enabled:true,size:{units:'Pixels',value:2},angle:135,altitude:45,strength:100,style:'inner bevel',technique:'smooth',direction:'up',highlightColor:{fr:1,fg:1,fb:1},shadowColor:{fr:0,fg:0,fb:0},highlightOpacity:0.8,shadowOpacity:0.8}}});
  assert.deepEqual(result.applied,['bevel']);assert.deepEqual(result.unsupported,[]);
});



test('two inner shadows combined with bevel fail closed atomically until Photoshop stack order is verified',()=>{
  const source=pixel();
  const shadow={enabled:true,size:{units:'Pixels',value:2},distance:{units:'Pixels',value:1},angle:45,opacity:0.6,color:{r:0,g:0,b:0},blendMode:'normal'};
  const result=rasterizeLayerEffects({...source,effects:{
    innerShadow:[shadow,{...shadow}],
    bevel:{enabled:true,size:{units:'Pixels',value:2},angle:135,altitude:45,style:'inner bevel',technique:'smooth',highlightColor:{r:255,g:255,b:255},shadowColor:{r:0,g:0,b:0}}
  }});
  assert.deepEqual([...result.data],[40,80,120,255]);
  assert.deepEqual(result.applied,[]);
  assert.ok(result.unsupported.some(item=>item.startsWith('innerShadow[0]: combined Photoshop effect ordering is not verified')));
  assert.ok(result.unsupported.some(item=>item.startsWith('innerShadow[1]: combined Photoshop effect ordering is not verified')));
  assert.ok(result.unsupported.some(item=>item.startsWith('bevel: mixed Photoshop effect ordering is not verified')));
});

test('bevel rejects unsupported highlight and shadow blend modes',()=>{
  for(const field of ['highlightBlendMode','shadowBlendMode']){
    const result=rasterizeLayerEffects({...pixel(),effects:{bevel:{enabled:true,size:{units:'Pixels',value:2},angle:135,altitude:45,style:'inner bevel',technique:'smooth',[field]:'multiply'}}});
    assert.ok(result.unsupported.some(item=>item.startsWith('bevel:')&&item.includes('blend modes')));
    assert.deepEqual([...result.data],[40,80,120,255]);
    assert.deepEqual(result.applied,[]);
  }
});


test('preserves raw descriptor order as metadata but keeps mixed effects fail-closed until Photoshop parity is verified',()=>{
  const shadow={enabled:true};
  const result=rasterizeLayerEffects({...pixel(),effects:{
    innerShadow:[shadow,{...shadow}],
    bevel:{enabled:true},
    descriptorStackOrder:[
      {type:'innerShadow',index:0,descriptorKey:'innerShadowMulti'},
      {type:'innerShadow',index:1,descriptorKey:'innerShadowMulti'},
      {type:'bevel',index:0,descriptorKey:'ebbl'}
    ]
  }});
  assert.deepEqual([...result.data],[40,80,120,255]);
  assert.deepEqual(result.applied,[]);
  assert.equal(result.unsupported.length,3);
  assert.ok(result.unsupported.every(item=>item.includes(
    'descriptor source order preserved [innerShadow[0] (innerShadowMulti), innerShadow[1] (innerShadowMulti), bevel[0] (ebbl)]'
  )));
  assert.ok(result.unsupported.every(item=>item.includes(
    'Photoshop paint/compositing semantics remain unverified'
  )));
});
