import test from 'node:test';
import assert from 'node:assert/strict';
import handoff from '../sa-handoff.js';
import layerEffects from '../../layer-effects.js';
const { createSourceEnvelope } = handoff;

const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';

const input=()=>({
  fileName:'hero.psd',
  fileBytes:new Uint8Array([0x38,0x42,0x50,0x53,0,1,0,0]),
  canvas:{width:1024,height:768},
  composite:png,
  layers:[
    {id:'arm__1',sourceName:'Arm',sourceIndex:0,visible:true,opacity:255,depth:0,groupPath:[],image:png,bounds:{x:10,y:20,width:30,height:40}},
    {id:'arm__2',sourceName:'Arm',sourceIndex:1,visible:true,opacity:255,depth:0,groupPath:[],image:png,bounds:{x:40,y:20,width:30,height:40}}
  ],
  sourceLayers:[
    {id:'arm__1',sourceName:'Arm',sourceIndex:0,sourceRecordId:'10',kind:'raster',visible:true,opacity:255,depth:0,groupPath:[],bounds:{x:10,y:20,width:30,height:40},selected:true},
    {id:'arm__2',sourceName:'Arm',sourceIndex:1,sourceRecordId:'11',kind:'raster',visible:true,opacity:255,depth:0,groupPath:[],bounds:{x:40,y:20,width:30,height:40},selected:true},
    {id:'hidden__3',sourceName:'Hidden detail',sourceIndex:2,sourceRecordId:'12',kind:'raster',visible:false,opacity:255,depth:0,groupPath:[],bounds:{x:1,y:2,width:3,height:4},selected:false}
  ],
  compositeAudit:{status:'exact',width:1024,height:768,mismatchPixels:0,maxChannelDelta:0}
});

test('SA source envelope preserves original PSD identity, duplicate names, hidden layers and coordinates',async()=>{
 const envelope=await createSourceEnvelope(input());
 assert.equal(envelope.schema,'symbiotyc.sa.source.v1');
 assert.equal(envelope.source.fileName,'hero.psd');
 assert.match(envelope.source.sha256,/^[a-f0-9]{64}$/);
 assert.equal(envelope.layers.length,2);
 assert.equal(envelope.layers[0].opacity,255,'source opacity must remain in the original ag-psd 0–255 scale');
 assert.deepEqual(envelope.layers.map(x=>x.sourceName),['Arm','Arm']);
 assert.deepEqual(envelope.sourceLayers.map(x=>x.sourceName),['Arm','Arm','Hidden detail']);
 assert.equal(envelope.sourceLayers[2].visible,false);
 assert.deepEqual(envelope.layers[0].bounds,{x:10,y:20,width:30,height:40});
 assert.equal(envelope.compositeAudit.status,'exact');
});

test('SA source envelope rejects a hidden attachment even if it is selected',async()=>{
 const hidden=input();hidden.layers[0].visible=false;
 await assert.rejects(createSourceEnvelope(hidden),/only visible layers may be raster attachments/);
});

test('SA source envelope rejects invalid PSD signature and unsupported/mismatched sources',async()=>{
 const bad=input();bad.fileBytes=new Uint8Array([1,2,3,4,0,1,0,0]);
 await assert.rejects(createSourceEnvelope(bad),/PSD or PSB signature/);
 const mismatch=input();mismatch.compositeAudit={status:'mismatch',mismatchPixels:12};
 await assert.rejects(createSourceEnvelope(mismatch),/composite audit/);
 const unsupported=input();unsupported.unsupported=['layer mask'];
 await assert.rejects(createSourceEnvelope(unsupported),/unsupported PSD features/);
});

test('SA source envelope rejects duplicate technical IDs and unsafe image bounds',async()=>{
 const duplicate=input();duplicate.layers[1].id='arm__1';
 await assert.rejects(createSourceEnvelope(duplicate),/unique technical IDs/);
 const badBounds=input();badBounds.layers[0].bounds.width=0;
 await assert.rejects(createSourceEnvelope(badBounds),/bounds/);
});

test('SA source envelope rejects malformed PNG payloads and oversized source',async()=>{
 const badImage=input();badImage.layers[0].image='data:text/html;base64,PHNjcmlwdD4=';
 await assert.rejects(createSourceEnvelope(badImage),/PNG data URL/);
 const oversized=input();oversized.fileBytes=new Uint8Array(16*1024*1024+1);
 oversized.fileBytes.set([0x38,0x42,0x50,0x53,0,1,0,0]);
 await assert.rejects(createSourceEnvelope(oversized,{maxSourceBytes:16*1024*1024}),/size limit/);
});


test('SA source envelope rejects source-layer maps above the server contract limit',async()=>{
 const oversized=input();
 oversized.sourceLayers=Array.from({length:1001},(_,index)=>({
  id:'source-'+index,sourceName:'Layer '+index,sourceIndex:index,
  kind:'raster',visible:true,opacity:255,depth:0,groupPath:[],
  bounds:{x:0,y:0,width:1,height:1}
 }));
 await assert.rejects(createSourceEnvelope(oversized),/source layer map exceeds the 1000-record SA contract limit/);
});


const { rasterizeLayerEffects } = layerEffects;
function shadowFixture(width,height,pixels){
 const data=new Uint8ClampedArray(width*height*4);
 for(const [x,y,color] of pixels)data.set(color,(y*width+x)*4);
 return data;
}
test('drop shadow rasterization expands attachment bounds and retains source pixels',()=>{
 const input={width:1,height:1,data:shadowFixture(1,1,[[0,0,[0,0,0,255]]]),effects:{dropShadow:[{
  enabled:true,angle:0,distance:{units:'Pixels',value:3},size:{units:'Pixels',value:1},
  opacity:1,color:{r:20,g:40,b:60},blendMode:'normal'
 }]}};
 const result=rasterizeLayerEffects(input);
 assert.deepEqual(result.unsupported,[]);
 assert.deepEqual(result.applied,['dropShadow']);
 assert.ok(result.width>1&&result.height>1);
 assert.ok(result.offset.x<0&&result.offset.y<0);
 const sx=-result.offset.x,sy=-result.offset.y,source=(sy*result.width+sx)*4;
 assert.deepEqual(Array.from(result.data.slice(source,source+4)),[0,0,0,255]);
 const shadow=(sy*result.width+sx-3)*4;
 assert.ok(result.data[shadow+3]>0,'shadow extends beyond original source alpha in the direction opposite the light');
 const leftShadow=(sy*result.width+sx-4)*4,rightShadow=(sy*result.width+sx-2)*4;
 assert.ok(result.data[leftShadow+3]>0&&result.data[rightShadow+3]>0,'blur must extend on both sides of the shadow offset');
 assert.equal(result.data[leftShadow+3],result.data[rightShadow+3],'blur kernel must be symmetric around the offset shadow');
});
test('real PSD fixture drop-shadow scale is interpreted as a normalized ag-psd fraction',()=>{
 const data=shadowFixture(1,1,[[0,0,[255,255,255,255]]]);
 const result=rasterizeLayerEffects({width:1,height:1,data,effects:{
  scale:1,
  dropShadow:[{
   enabled:true,
   size:{value:2,units:'Pixels'},
   distance:{value:3,units:'Pixels'},
   choke:{value:0,units:'Pixels'},
   angle:4,
   opacity:0.65,
   color:{r:51.00311279296875,g:1.003875732421875,b:0},
   blendMode:'normal'
  }]
 }});
 assert.deepEqual(result.unsupported,[]);
 assert.deepEqual(result.applied,['dropShadow']);
 assert.deepEqual(result.offset,{x:-8,y:-8});
 assert.equal(result.width,17);
 assert.equal(result.height,17);
 const source=(8*result.width+8)*4;
 assert.deepEqual(Array.from(result.data.slice(source,source+4)),[255,255,255,255]);
});
test('drop shadow uses document global light angle when enabled',()=>{
 const data=shadowFixture(1,1,[[0,0,[255,255,255,255]]]);
 const result=rasterizeLayerEffects({
  width:1,height:1,data,globalAngle:90,
  effects:{dropShadow:[{
   enabled:true,size:{value:0,units:'Pixels'},distance:{value:3,units:'Pixels'},
   choke:{value:0,units:'Pixels'},angle:0,useGlobalLight:true,opacity:1,
   color:{r:0,g:0,b:0},blendMode:'normal'
  }]}
 });
 assert.deepEqual(result.unsupported,[]);
 const alphaAt=(x,y)=>result.data[(y*result.width+x)*4+3];
 assert.ok(alphaAt(5,8)>0,'global 90-degree light angle must move the shadow vertically');
 assert.equal(alphaAt(8,5),0,'local 0-degree angle must not override enabled global light');
});
test('drop shadow spread is a percentage of size and blur uses the remaining radius',()=>{
 const data=shadowFixture(1,1,[[0,0,[255,255,255,255]]]);
 const result=rasterizeLayerEffects({width:1,height:1,data,effects:{dropShadow:[{
  enabled:true,size:{value:10,units:'Pixels'},distance:{value:0,units:'Pixels'},
  choke:{value:50,units:'Pixels'},angle:0,opacity:1,color:{r:0,g:0,b:0},blendMode:'normal'
 }]}});
 assert.deepEqual(result.unsupported,[]);
 assert.deepEqual(result.offset,{x:-12,y:-12});
 assert.equal(result.width,25);
 const pad=-result.offset.x;
 const alphaAt=(x,y)=>result.data[(y*result.width+x)*4+3];
 assert.ok(alphaAt(pad+10,pad)>0,'spread plus the remaining blur reaches the full size');
 assert.equal(alphaAt(pad+11,pad),0,'shadow coverage is truncated at the configured size');
});
test('fractional drop shadow spread retains antialiased edge coverage',()=>{
 const data=shadowFixture(1,1,[[0,0,[255,255,255,255]]]);
 const result=rasterizeLayerEffects({width:1,height:1,data,effects:{dropShadow:[{
  enabled:true,size:{value:10,units:'Pixels'},distance:{value:0,units:'Pixels'},
  choke:{value:95,units:'Pixels'},angle:0,opacity:1,color:{r:0,g:0,b:0},blendMode:'normal'
 }]}});
 assert.deepEqual(result.unsupported,[]);
 const pad=-result.offset.x;
 const edgeAlpha=result.data[(pad*result.width+pad+10)*4+3];
 assert.ok(Math.abs(edgeAlpha-128)<=1,'fractional spread fringe should be antialiased at approximately 50 percent coverage');
});
test('global light 133-degree angle casts the shadow down and to the right',()=>{
 const data=shadowFixture(1,1,[[0,0,[255,255,255,255]]]);
 const result=rasterizeLayerEffects({
  width:1,height:1,data,globalAngle:133,
  effects:{dropShadow:[{
   enabled:true,size:{value:0,units:'Pixels'},distance:{value:3,units:'Pixels'},
   choke:{value:0,units:'Pixels'},angle:0,useGlobalLight:true,opacity:1,
   color:{r:0,g:0,b:0},blendMode:'normal'
  }]}
 });
 assert.deepEqual(result.unsupported,[]);
 const pad=-result.offset.x;
 const alphaAt=(x,y)=>result.data[(y*result.width+x)*4+3];
 assert.ok(alphaAt(pad+2,pad+2)>0,'global light from 133 degrees must cast the shadow down-right');
 assert.equal(alphaAt(pad-2,pad+2),0,'the shadow must not be cast down-left');
});
test('pixel-unit drop shadows are not double-scaled by document resolution',()=>{
 const data=shadowFixture(1,1,[[0,0,[255,255,255,255]]]);
 const result=rasterizeLayerEffects({
  width:1,height:1,data,resolutionScale:300/72,
  effects:{dropShadow:[{
   enabled:true,size:{value:2,units:'Pixels'},distance:{value:3,units:'Pixels'},
   choke:{value:0,units:'Pixels'},angle:0,opacity:0.65,
   color:{r:51,g:1,b:0},blendMode:'normal'
  }]}
 });
 assert.deepEqual(result.unsupported,[]);
 assert.deepEqual(result.applied,['dropShadow']);
 assert.deepEqual(result.offset,{x:-7,y:-7});
 assert.equal(result.width,15);
 assert.equal(result.height,15);
});
test('unitless drop-shadow measurements can use document-resolution fallback',()=>{
 const data=shadowFixture(1,1,[[0,0,[255,255,255,255]]]);
 const result=rasterizeLayerEffects({
  width:1,height:1,data,resolutionScale:300/72,
  effects:{dropShadow:[{
   enabled:true,size:2,distance:3,choke:0,angle:0,opacity:0.65,
   color:{r:51,g:1,b:0},blendMode:'normal'
  }]}
 });
 assert.deepEqual(result.unsupported,[]);
 assert.deepEqual(result.offset,{x:-23,y:-23});
 assert.equal(result.width,47);
 assert.equal(result.height,47);
});
test('real PSD drop-shadow bounds expand all four fixture layer sizes by 9 pixels per edge',()=>{
 const dimensions=[[132,133],[110,136],[75,121],[122,137]];
 for(const [width,height] of dimensions){
  const data=shadowFixture(width,height,[[Math.floor(width/2),Math.floor(height/2),[255,255,255,255]]]);
  const result=rasterizeLayerEffects({width,height,data,effects:{
   scale:1,
   dropShadow:[{
    enabled:true,size:{value:2,units:'Pixels'},distance:{value:3,units:'Pixels'},
    choke:{value:0,units:'Pixels'},angle:4,opacity:0.65,
    color:{r:51.00311279296875,g:1.003875732421875,b:0},blendMode:'normal'
   }]
  }});
  assert.deepEqual(result.unsupported,[]);
  assert.deepEqual(result.offset,{x:-8,y:-8});
  assert.equal(result.width,width+16);
  assert.equal(result.height,height+16);
 }
});
test('disabled drop shadow leaves source dimensions and pixels unchanged',()=>{
 const data=shadowFixture(2,1,[[0,0,[200,100,50,255]]]);
 const result=rasterizeLayerEffects({width:2,height:1,data,effects:{dropShadow:[{
  enabled:false,angle:90,distance:{units:'Pixels',value:5},size:{units:'Pixels',value:3}
 }]}});
 assert.equal(result.width,2);assert.equal(result.height,1);
 assert.deepEqual(result.offset,{x:0,y:0});
 assert.deepEqual(Array.from(result.data),Array.from(data));
 assert.deepEqual(result.unsupported,[]);
});
test('layer opacity scales alpha without changing source RGB or dimensions',()=>{
 const data=shadowFixture(2,1,[[0,0,[120,80,40,255]],[1,0,[20,40,60,128]]]);
 const result=layerEffects.applyLayerOpacity(data,2,1,128);
 assert.deepEqual(Array.from(result),[120,80,40,128,20,40,60,64]);
});
test('layer opacity rejects values outside the ag-psd 0..255 contract',()=>{
 const data=shadowFixture(1,1,[[0,0,[1,2,3,255]]]);
 assert.throws(()=>layerEffects.applyLayerOpacity(data,1,1,256),/0..255/);
});
test('unknown active effects remain fail-closed',()=>{
 const result=rasterizeLayerEffects({width:1,height:1,data:shadowFixture(1,1,[]),effects:{patternOverlay:{enabled:true}}});
 assert.deepEqual(result.unsupported,['patternOverlay']);
});

test('drop shadow blur produces a smooth Gaussian-like falloff',()=>{
 const data=shadowFixture(1,1,[[0,0,[255,255,255,255]]]);
 const result=rasterizeLayerEffects({width:1,height:1,data,effects:{dropShadow:[{
  enabled:true,size:{value:4,units:'Pixels'},distance:{value:0,units:'Pixels'},
  choke:{value:0,units:'Pixels'},angle:0,opacity:1,color:{r:0,g:0,b:0},blendMode:'normal'
 }]}});
 assert.deepEqual(result.unsupported,[]);
 const pad=-result.offset.x;
 const alphaAt=(x)=>result.data[(pad*result.width+pad+x)*4+3];
 assert.ok(alphaAt(1)>alphaAt(2),'Gaussian-like shadow must decay away from the source');
 assert.ok(alphaAt(2)>alphaAt(3),'blur falloff must not be a flat box kernel');
 assert.ok(alphaAt(3)>alphaAt(4),'blur tails must decay smoothly toward the configured radius');
 assert.equal(alphaAt(5),0,'blur must not exceed the configured radius');
});


test('SA source envelope v2 binds the ZIP archive digest to PSD2JSON provenance without relabeling it as the PSD digest',async()=>{
 const archive=new Uint8Array([0x50,0x4b,0x03,0x04,0,0,0,0,1,2,3,4]);
 const source=input();
 source.fileName='hero.psd2json.zip';
 source.fileBytes=archive;
 source.originalFileName='hero.psd';
 const envelope=await createSourceEnvelope(source);
 assert.equal(envelope.schema,'symbiotyc.sa.source.v2');
 assert.equal(envelope.source.fileName,'hero.psd2json.zip');
 assert.equal(envelope.source.format,'psd2json-export');
 assert.equal(envelope.source.bytes,archive.byteLength);
 assert.equal(envelope.source.provenance.originalFileName,'hero.psd');
 assert.equal(envelope.source.provenance.archiveSha256,envelope.source.sha256);
 assert.equal(envelope.sourceFileName,'hero.psd');
});

test('SA source envelope v2 rejects invalid ZIP signatures and unsafe original PSD names',async()=>{
 const invalid=input();
 invalid.fileName='hero.psd2json.zip';
 invalid.fileBytes=new Uint8Array([1,2,3,4,0,0,0,0]);
 invalid.originalFileName='hero.psd';
 await assert.rejects(createSourceEnvelope(invalid),/ZIP signature/i);
 const unsafe=input();
 unsafe.fileName='hero.psd2json.zip';
 unsafe.fileBytes=new Uint8Array([0x50,0x4b,0x03,0x04,0,0,0,0]);
 unsafe.originalFileName='../hero.psd';
 await assert.rejects(createSourceEnvelope(unsafe),/original.*basename|filename/i);
});
