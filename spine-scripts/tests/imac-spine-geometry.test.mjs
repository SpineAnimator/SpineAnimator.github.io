import test from 'node:test';
import assert from 'node:assert/strict';
await import('../imac-bridge/spine-geometry.js');
const {attachmentBounds,attachmentTransform}=globalThis.SASpineGeometry;

test('maps Spine coordinates to PSD top-left pixel bounds',()=>{
 const bounds=attachmentBounds({name:'part',bone:'root'},{x:10,y:20,width:100,height:40},[{name:'root'}],{layoutCenterX:150,layoutCenterY:200});
 assert.deepEqual(bounds,{x:110,y:160,width:100,height:40});
});
test('composes parent and child bone translations',()=>{
 const bones=[{name:'root',x:5,y:6},{name:'child',parent:'root',x:10,y:-2}];
 const bounds=attachmentBounds({name:'part',bone:'child'},{x:3,y:4,width:10,height:8},bones,{layoutCenterX:50,layoutCenterY:60});
 assert.deepEqual(bounds,{x:63,y:48,width:10,height:8});
});
test('exposes the canvas center and affine matrix for a rotated attachment',()=>{
 const transform=attachmentTransform({name:'part',bone:'root'},{x:10,y:5,rotation:90,width:10,height:4},[{name:'root'}],{layoutCenterX:100,layoutCenterY:100});
 assert.deepEqual(transform.center,{x:110,y:95});
 assert.ok(Math.abs(transform.matrix.a)<1e-9&&Math.abs(transform.matrix.b-1)<1e-9);
});
test('computes axis-aligned bounds for a rotated attachment',()=>{
 const bounds=attachmentBounds({name:'part',bone:'root'},{rotation:90,width:10,height:4},[{name:'root'}],{layoutCenterX:100,layoutCenterY:100});
 assert.ok(Math.abs(bounds.x-98)<1e-9);
 assert.ok(Math.abs(bounds.y-95)<1e-9);
 assert.ok(Math.abs(bounds.width-4)<1e-9);
 assert.ok(Math.abs(bounds.height-10)<1e-9);
});
test('applies bone scaling and rejects invalid hierarchy',()=>{
 const bounds=attachmentBounds({name:'part',bone:'root'},{width:10,height:8},[{name:'root',scaleX:2,scaleY:0.5}],{layoutCenterX:0,layoutCenterY:0});
 assert.deepEqual(bounds,{x:-10,y:-2,width:20,height:4});
 assert.throws(()=>attachmentBounds({name:'x',bone:'missing'},{width:1,height:1},[],{layoutCenterX:0,layoutCenterY:0}),/missing bone/);
});
