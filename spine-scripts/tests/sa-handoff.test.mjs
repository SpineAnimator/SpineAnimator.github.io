import test from 'node:test';
import assert from 'node:assert/strict';
import handoff from '../sa-handoff.js';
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
