import test from 'node:test';
import assert from 'node:assert/strict';
await import('../imac-bridge/source-map.js');
const {resolveSourceRecord}=globalThis.SAImacSourceMap;

test('maps an ordinary Spine slot to its original PSD source record',()=>{
 const record={id:'layer-1',sourceName:'button',sourceIndex:4,kind:'raster',groupPath:['UI']};
 assert.equal(resolveSourceRecord({name:'button'},'button',{path:'button'},[record]),record);
});
test('maps duplicate attachment copy suffixes deterministically by source order',()=>{
 const top={id:'top',sourceName:'shine',sourceIndex:12,kind:'raster',groupPath:['FX']};
 const lower={id:'lower',sourceName:'shine',sourceIndex:5,kind:'raster',groupPath:['FX']};
 assert.equal(resolveSourceRecord({name:'shine'},'shine',{path:'shine'},[lower,top]),top);
 assert.equal(resolveSourceRecord({name:'shine__copy2'},'shine',{path:'shine__copy2'},[lower,top],new Set([top.sourceIndex])),lower);
});
test('uses bone-qualified slot names to disambiguate same-named layers in groups',()=>{
 const left={id:'left',sourceName:'spark',sourceIndex:3,kind:'raster',groupPath:['fx','left']};
 const right={id:'right',sourceName:'spark',sourceIndex:9,kind:'raster',groupPath:['fx','right']};
 assert.equal(resolveSourceRecord({name:'fx__left__spark'},'spark',{path:'spark'},[left,right]),left);
});
test('refuses ambiguous same-name source layers rather than guessing',()=>{
 const a={id:'a',sourceName:'spark',sourceIndex:1,kind:'raster',groupPath:['left']};
 const b={id:'b',sourceName:'spark',sourceIndex:2,kind:'raster',groupPath:['right']};
 assert.throws(()=>resolveSourceRecord({name:'custom-slot'},'spark',{path:'spark'},[a,b]),/Ambiguous source-layer mapping/);
});

test('normalizes Photoshop bone/folder tags when matching group paths',()=>{
 const tagged={id:'tagged',sourceName:'spark',sourceIndex:7,kind:'raster',groupPath:['[bone:fx]','[folder:left]']};
 const other={id:'other',sourceName:'spark',sourceIndex:9,kind:'raster',groupPath:['[bone:fx]','[folder:right]']};
 assert.equal(resolveSourceRecord({name:'fx__left__spark'},'spark',{path:'spark'},[tagged,other]),tagged);
});

test('uses source bounds to disambiguate duplicate names before suffix ordering',()=>{
 const left={id:'left',sourceName:'button',sourceIndex:3,kind:'raster',groupPath:['ui'],bounds:{x:10,y:20,width:30,height:12}};
 const right={id:'right',sourceName:'button',sourceIndex:9,kind:'raster',groupPath:['ui'],bounds:{x:200,y:20,width:30,height:12}};
 const target={x:201,y:20,width:30,height:12};
 assert.equal(resolveSourceRecord({name:'button'},'button',{path:'button'},[left,right],new Set(),target),right);
});
