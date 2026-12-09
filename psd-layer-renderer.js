(function(root){
  'use strict';
  function validPixels(image){
    return image&&image.data&&Number.isInteger(image.width)&&Number.isInteger(image.height)&&
      image.width>0&&image.height>0&&image.data.length===image.width*image.height*4;
  }
  function maskPixels(mask){
    if(!mask||mask.disabled===true)return null;
    const image=mask.imageData||mask;
    if(validPixels(image))return {...image,maskChannel:mask.imageData?0:3};
    if(mask.canvas&&typeof document!=='undefined'){
      const canvas=mask.canvas,ctx=canvas.getContext('2d',{willReadFrequently:true});
      const data=ctx.getImageData(0,0,canvas.width,canvas.height).data;
      return {data,width:canvas.width,height:canvas.height,maskChannel:0};
    }
    return null;
  }
  function applyRasterMask(input,mask,layerBounds){
    const source=maskPixels(mask);
    if(!source)return {data:new Uint8ClampedArray(input.data),width:input.width,height:input.height,applied:false,reason:'mask pixel data unavailable'};
    const {width,height}=input;
    const data=new Uint8ClampedArray(input.data);
    const relative=mask.positionRelativeToLayer===true;
    const left=relative?layerBounds.x+(Number.isFinite(mask.left)?mask.left:0):(Number.isFinite(mask.left)?mask.left:Number.isFinite(mask.bounds?.left)?mask.bounds.left:0);
    const top=relative?layerBounds.y+(Number.isFinite(mask.top)?mask.top:0):(Number.isFinite(mask.top)?mask.top:Number.isFinite(mask.bounds?.top)?mask.bounds.top:0);
    const defaultAlpha=(Number.isFinite(mask.defaultColor)?mask.defaultColor:0)/255;
    const density=Number.isFinite(mask.userMaskDensity)?Math.max(0,Math.min(1,mask.userMaskDensity)):
      Number.isFinite(mask.density)?Math.max(0,Math.min(1,mask.density)):1;
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const mx=x+layerBounds.x-left,my=y+layerBounds.y-top;
      const p=(y*width+x)*4;
      let alpha=defaultAlpha;
      if(mx>=0&&my>=0&&mx<source.width&&my<source.height){
        const sample=source.data[(Math.floor(my)*source.width+Math.floor(mx))*4+(source.maskChannel||0)];
        alpha=sample/255;
      }
      // Photoshop mask density controls mask strength: 0% disables the mask,
      // while 100% applies its full grayscale coverage.
      const effectiveAlpha=1-(1-alpha)*density;
      data[p+3]=Math.round(data[p+3]*Math.max(0,Math.min(1,effectiveAlpha)));
    }
    return {data,width,height,applied:true};
  }
  function pointXY(knot,index){
    const p=knot.points||[];
    const x=Number(p[index*2]),y=Number(p[index*2+1]);
    if(!Number.isFinite(x)||!Number.isFinite(y))throw new Error('Vector mask contains invalid Bézier coordinates');
    // ag-psd exposes Photoshop path coordinates in document pixels, including fractions.
    return {x,y};
  }
  function applyVectorMask(input,vectorMask,documentSize,layerBounds){
    if(!vectorMask||vectorMask.disable===true)return {data:new Uint8ClampedArray(input.data),width:input.width,height:input.height,applied:false};
    const paths=vectorMask.paths;
    if(!Array.isArray(paths)||!paths.length)throw new Error('Vector mask path data is empty');
    if(typeof document==='undefined')throw new Error('Vector mask rasterization requires a browser canvas');
    const canvas=document.createElement('canvas');canvas.width=input.width;canvas.height=input.height;
    const ctx=canvas.getContext('2d');
    if(!ctx)throw new Error('Vector mask canvas context is unavailable');
    if(vectorMask.fillStartsWithAllPixels===true){
      ctx.fillStyle='#fff';ctx.fillRect(0,0,input.width,input.height);
    }
    const operations={combine:'source-over',subtract:'destination-out',intersect:'destination-in',exclude:'xor'};
    for(const path of paths){
      const knots=path.knots||[];
      if(path.open===true)throw new Error('Open Bézier subpaths cannot define a filled vector mask');
      if(knots.length<2)throw new Error('Vector mask contains a subpath with fewer than two knots');
      const operation=path.operation||'combine';
      const composite=operations[operation];
      if(!composite)throw new Error('Unsupported vector mask path operation: '+operation);
      const shape=document.createElement('canvas');shape.width=input.width;shape.height=input.height;
      const shapeCtx=shape.getContext('2d');
      if(!shapeCtx)throw new Error('Vector mask path canvas context is unavailable');
      shapeCtx.beginPath();
      const firstAnchor=pointXY(knots[0],1);
      shapeCtx.moveTo(firstAnchor.x-layerBounds.x,firstAnchor.y-layerBounds.y);
      for(let i=1;i<knots.length;i++){
        const prev=knots[i-1],next=knots[i];
        const c1=pointXY(prev,2),c2=pointXY(next,0),end=pointXY(next,1);
        shapeCtx.bezierCurveTo(c1.x-layerBounds.x,c1.y-layerBounds.y,c2.x-layerBounds.x,c2.y-layerBounds.y,end.x-layerBounds.x,end.y-layerBounds.y);
      }
      shapeCtx.closePath();
      shapeCtx.fill(path.fillRule==='even-odd'?'evenodd':'nonzero');
      ctx.globalCompositeOperation=composite;
      ctx.drawImage(shape,0,0);
    }
    ctx.globalCompositeOperation='source-over';
    const alpha=ctx.getImageData(0,0,input.width,input.height).data;
    const data=new Uint8ClampedArray(input.data);
    const invert=vectorMask.invert===true;
    const density=Math.max(0,Math.min(1,Number.isFinite(vectorMask.density)?vectorMask.density:1));
    for(let p=0;p<data.length;p+=4){let a=alpha[p+3]/255;if(invert)a=1-a;a=1-(1-a)*density;data[p+3]=Math.round(data[p+3]*a);}
    return {data,width:input.width,height:input.height,applied:true};
  }
  function rasterizeLayerSource(input){
    let result={data:new Uint8ClampedArray(input.data),width:input.width,height:input.height,applied:[] ,unsupported:[]};
    const bounds=input.bounds||{x:0,y:0};
    for(const [key,mask] of [['mask',input.layer?.mask],['realMask',input.layer?.realMask],['userMask',input.layer?.userMask]]){
      if(!mask||mask.disabled===true)continue;
      // ag-psd may attach vector-mask metadata to `mask` without raster pixels.
      // Such metadata is consumed by applyVectorMask below, not a raster pass.
      if(!maskPixels(mask)&&Number.isFinite(mask.vectorMaskDensity))continue;
      if(Number(mask.userMaskFeather||0)>0){result.unsupported.push(key+': Photoshop feathered raster masks are not yet supported');continue;}
      const next=applyRasterMask(result,mask,bounds);
      if(next.applied)result={...next,applied:[...result.applied,key],unsupported:result.unsupported};
      else result.unsupported.push(key+': '+next.reason);
    }
    if(input.layer?.vectorMask&&!input.layer.vectorMask.disable){
      const vectorMask=input.layer.vectorMask;
      const maskMetas=[input.layer.mask,input.layer.realMask,input.layer.userMask].filter(Boolean);
      if(maskMetas.some(mask=>Number(mask.vectorMaskFeather||0)>0)){
        result.unsupported.push('vectorMask: Photoshop feathered vector masks are not yet supported');return result;
      }
      try{
        const densityMeta=maskMetas.find(mask=>Number.isFinite(mask.vectorMaskDensity));
        const density=densityMeta?densityMeta.vectorMaskDensity:255;
        const next=applyVectorMask(result,{...vectorMask,density},input.documentSize,bounds);
        result={...next,applied:[...result.applied,'vectorMask'],unsupported:result.unsupported};
      }catch(error){result.unsupported.push('vectorMask: '+String(error.message||error));}
    }
    return result;
  }
  const api={rasterizeLayerSource,applyRasterMask,applyVectorMask};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  root.SpineLayerRenderer=api;
})(typeof globalThis!=='undefined'?globalThis:this);
