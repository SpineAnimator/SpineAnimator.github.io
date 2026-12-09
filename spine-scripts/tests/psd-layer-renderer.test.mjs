import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {rasterizeLayerSource,applyRasterMask,applyVectorMask}=require('../../psd-layer-renderer.js');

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

test('vector mask Bézier coordinates remain document pixels, including values below one pixel',()=>{
  const previousDocument=globalThis.document;
  const calls=[];
  const context={
    beginPath(){calls.push(['beginPath']);},
    moveTo(x,y){calls.push(['moveTo',x,y]);},
    bezierCurveTo(...values){calls.push(['bezierCurveTo',...values]);},
    closePath(){calls.push(['closePath']);},
    fill(rule){calls.push(['fill',rule]);},
    fillRect(...values){calls.push(['fillRect',...values]);},
    drawImage(...values){calls.push(['drawImage',this.globalCompositeOperation,...values]);},
    getImageData(_x,_y,width,height){return {data:new Uint8ClampedArray(width*height*4).map((value,index)=>index%4===3?255:0)};}
  };
  globalThis.document={createElement(){return {width:0,height:0,getContext(){return context;}};}};
  try{
    const source={width:4,height:4,data:new Uint8ClampedArray(4*4*4).fill(255)};
    const vectorMask={paths:[{open:false,fillRule:'non-zero',knots:[
      {points:[0.25,0.5,0.5,0.75,0.75,1]},
      {points:[1.25,1.5,1.75,2,2.25,2.5]}
    ]}]};
    applyVectorMask(source,vectorMask,{width:100,height:100},{x:20,y:30});
    assert.deepEqual(calls.find(call=>call[0]==='moveTo'),['moveTo',-19.5,-29.25]);
    assert.deepEqual(calls.find(call=>call[0]==='bezierCurveTo'),[
      'bezierCurveTo',-19.25,-29,-18.75,-28.5,-18.25,-28
    ]);
  }finally{
    if(previousDocument===undefined)delete globalThis.document;
    else globalThis.document=previousDocument;
  }
});


test('rasterizer accepts ag-psd mask objects that expose pixels directly',()=>{
  const source={width:1,height:1,data:new Uint8ClampedArray([11,22,33,255])};
  const directMask={width:1,height:1,data:new Uint8ClampedArray([0,0,0,128]),defaultColor:0};
  const result=rasterizeLayerSource({...source,layer:{mask:directMask},bounds:{x:0,y:0}});
  assert.deepEqual(result.applied,['mask']);
  assert.deepEqual(result.unsupported,[]);
  assert.equal(result.data[3],128);
});

test('raster mask coordinates are layer-relative when positionRelativeToLayer is true',()=>{
  const source={width:2,height:1,data:new Uint8ClampedArray([1,2,3,255,4,5,6,255])};
  const mask={positionRelativeToLayer:true,left:0,top:0,defaultColor:0,
    imageData:{width:1,height:1,data:new Uint8ClampedArray([255,255,255,255])}};
  const result=applyRasterMask(source,mask,{x:100,y:200});
  assert.equal(result.data[3],255);
  assert.equal(result.data[7],0);
});


test('raster mask density reduces mask strength instead of multiplying coverage',()=>{
  const source={width:1,height:1,data:new Uint8ClampedArray([10,20,30,200])};
  const mask={positionRelativeToLayer:true,userMaskDensity:0,
    imageData:{width:1,height:1,data:new Uint8ClampedArray([0,0,0,255])}};
  const result=applyRasterMask(source,mask,{x:12,y:34});
  assert.equal(result.data[3],200);
});

test('ag-psd userMaskDensity uses normalized 0..1 values',()=>{
  const source={width:1,height:1,data:new Uint8ClampedArray([10,20,30,200])};
  const mask={userMaskDensity:0.5,imageData:{width:1,height:1,data:new Uint8ClampedArray([0,0,0,255])}};
  const result=rasterizeLayerSource({...source,layer:{mask},bounds:{x:0,y:0}});
  assert.equal(result.data[3],100);
});

test('feathered raster masks fail closed instead of silently dropping feather',()=>{
  const source={width:1,height:1,data:new Uint8ClampedArray([10,20,30,255])};
  const result=rasterizeLayerSource({...source,
    layer:{mask:{userMaskFeather:2,imageData:{width:1,height:1,data:new Uint8ClampedArray([0,0,0,255])}}},
    bounds:{x:0,y:0}
  });
  assert.ok(result.unsupported.some(reason=>reason.includes('feathered raster masks')));
  assert.deepEqual([...result.data],[10,20,30,255]);
});

test('vector mask initial all-pixels fill is respected',()=>{
  const previousDocument=globalThis.document;
  const context={
    beginPath(){},moveTo(){},bezierCurveTo(){},closePath(){},fill(){},fillRect(){},drawImage(){},
    getImageData(_x,_y,width,height){return {data:new Uint8ClampedArray(width*height*4).map((value,index)=>index%4===3?255:0)};}
  };
  globalThis.document={createElement(){return {width:0,height:0,getContext(){return context;}};}};
  try{
    const source={width:1,height:1,data:new Uint8ClampedArray([1,2,3,200])};
    const result=applyVectorMask(source,{fillStartsWithAllPixels:true,paths:[{
      open:false,fillRule:'non-zero',knots:[
        {points:[0,0,0,0,0,0]},{points:[1,0,1,0,1,0]}
      ]
    }]},{width:1,height:1},{x:0,y:0});
    assert.equal(result.data[3],200);
  }finally{
    if(previousDocument===undefined)delete globalThis.document;
    else globalThis.document=previousDocument;
  }
});

test('vector mask boolean path operations map to Photoshop compositing operators',()=>{
  const previousDocument=globalThis.document;
  const operations=[];
  globalThis.document={createElement(){
    const context={
      beginPath(){},moveTo(){},bezierCurveTo(){},closePath(){},fill(){},fillRect(){},
      drawImage(){operations.push(this.globalCompositeOperation);},
      getImageData(_x,_y,width,height){return {data:new Uint8ClampedArray(width*height*4).map((value,index)=>index%4===3?255:0)};}
    };
    return {width:0,height:0,getContext(){return context;}};
  }};
  try{
    const source={width:1,height:1,data:new Uint8ClampedArray([1,2,3,200])};
    const paths=['combine','subtract','intersect','exclude'].map(operation=>({
      operation,open:false,fillRule:'non-zero',knots:[
        {points:[0,0,0,0,0,0]},{points:[1,0,1,0,1,0]}
      ]
    }));
    const result=rasterizeLayerSource({...source,layer:{vectorMask:{paths}},bounds:{x:0,y:0},documentSize:{width:1,height:1}});
    assert.deepEqual(operations,['source-over','destination-out','destination-in','xor']);
    assert.deepEqual(result.unsupported,[]);
    assert.deepEqual(result.applied,['vectorMask']);
  }finally{
    if(previousDocument===undefined)delete globalThis.document;
    else globalThis.document=previousDocument;
  }
});




test('ag-psd vectorMaskDensity uses normalized 0..1 values',()=>{
  const previousDocument=globalThis.document;
  const context={beginPath(){},moveTo(){},bezierCurveTo(){},closePath(){},fill(){},fillRect(){},drawImage(){},
    getImageData(_x,_y,width,height){return {data:new Uint8ClampedArray(width*height*4).map((value,index)=>index%4===3?255:0)};}};
  globalThis.document={createElement(){return {width:0,height:0,getContext(){return context;}};}};
  try{
    const source={width:1,height:1,data:new Uint8ClampedArray([1,2,3,200])};
    const layer={vectorMask:{invert:true,paths:[{open:false,fillRule:'non-zero',knots:[
      {points:[0,0,0,0,0,0]},{points:[1,0,1,0,1,0]}
    ]}]},mask:{vectorMaskDensity:0.5}};
    const result=rasterizeLayerSource({...source,layer,bounds:{x:0,y:0},documentSize:{width:1,height:1}});
    assert.equal(result.data[3],100);
    assert.deepEqual(result.unsupported,[]);
  }finally{
    if(previousDocument===undefined)delete globalThis.document;
    else globalThis.document=previousDocument;
  }
});

test('vector mask density zero leaves source fully visible',()=>{
  const previousDocument=globalThis.document;
  const context={
    beginPath(){},moveTo(){},bezierCurveTo(){},closePath(){},fill(){},fillRect(){},drawImage(){},
    getImageData(_x,_y,width,height){return {data:new Uint8ClampedArray(width*height*4).map((value,index)=>index%4===3?255:0)};}
  };
  globalThis.document={createElement(){return {width:0,height:0,getContext(){return context;}};}};
  try{
    const source={width:1,height:1,data:new Uint8ClampedArray([1,2,3,180])};
    const layer={vectorMask:{paths:[{open:false,fillRule:'non-zero',knots:[
      {points:[0,0,0,0,0,0]},{points:[1,0,1,0,1,0]}
    ]}]},mask:{vectorMaskDensity:0}};
    const result=rasterizeLayerSource({...source,layer,bounds:{x:0,y:0},documentSize:{width:1,height:1}});
    assert.equal(result.data[3],180);
  }finally{
    if(previousDocument===undefined)delete globalThis.document;
    else globalThis.document=previousDocument;
  }
});

test('vector subpaths may use independent Photoshop fill rules',()=>{
  const previousDocument=globalThis.document;
  const fills=[];
  globalThis.document={createElement(){
    const context={
      beginPath(){},moveTo(){},bezierCurveTo(){},closePath(){},fill(rule){fills.push(rule);},fillRect(){},drawImage(){},
      getImageData(_x,_y,width,height){return {data:new Uint8ClampedArray(width*height*4).map((value,index)=>index%4===3?255:0)};}
    };
    return {width:0,height:0,getContext(){return context;}};
  }};
  try{
    const source={width:1,height:1,data:new Uint8ClampedArray([1,2,3,180])};
    const paths=['non-zero','even-odd'].map(fillRule=>({open:false,fillRule,knots:[
      {points:[0,0,0,0,0,0]},{points:[1,0,1,0,1,0]}
    ]}));
    const result=rasterizeLayerSource({...source,layer:{vectorMask:{paths}},bounds:{x:0,y:0},documentSize:{width:1,height:1}});
    assert.deepEqual(fills,['nonzero','evenodd']);
    assert.deepEqual(result.unsupported,[]);
    assert.deepEqual(result.applied,['vectorMask']);
  }finally{
    if(previousDocument===undefined)delete globalThis.document;
    else globalThis.document=previousDocument;
  }
});
