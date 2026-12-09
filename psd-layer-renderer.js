(function(root){
  'use strict';
  function validPixels(image){
    return image&&image.data&&Number.isInteger(image.width)&&Number.isInteger(image.height)&&
      image.width>0&&image.height>0&&image.data.length===image.width*image.height*4;
  }
  function maskPixels(mask){
    if(!mask||mask.disabled===true)return null;
    const image=mask.imageData||mask;
    if(validPixels(image))return image;
    if(mask.canvas&&typeof document!=='undefined'){
      const canvas=mask.canvas,ctx=canvas.getContext('2d',{willReadFrequently:true});
      const data=ctx.getImageData(0,0,canvas.width,canvas.height).data;
      return {data,width:canvas.width,height:canvas.height};
    }
    return null;
  }
  function applyRasterMask(input,mask,layerBounds){
    const source=maskPixels(mask);
    if(!source)return {data:new Uint8ClampedArray(input.data),width:input.width,height:input.height,applied:false,reason:'mask pixel data unavailable'};
    const {width,height}=input;
    const data=new Uint8ClampedArray(input.data);
    const left=Number.isFinite(mask.left)?mask.left:Number.isFinite(mask.bounds?.left)?mask.bounds.left:0;
    const top=Number.isFinite(mask.top)?mask.top:Number.isFinite(mask.bounds?.top)?mask.bounds.top:0;
    const defaultAlpha=(Number.isFinite(mask.defaultColor)?mask.defaultColor:0)/255;
    const density=Number.isFinite(mask.userMaskDensity)?mask.userMaskDensity/255:
      Number.isFinite(mask.density)?mask.density/255:1;
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const mx=x+layerBounds.x-left,my=y+layerBounds.y-top;
      const p=(y*width+x)*4;
      let alpha=defaultAlpha;
      if(mx>=0&&my>=0&&mx<source.width&&my<source.height){
        const sample=source.data[(Math.floor(my)*source.width+Math.floor(mx))*4];
        alpha=sample/255;
      }
      data[p+3]=Math.round(data[p+3]*Math.max(0,Math.min(1,alpha*density)));
    }
    return {data,width,height,applied:true};
  }
  function pointXY(knot,index,width,height){
    const p=knot.points||[];
    let x=Number(p[index*2]),y=Number(p[index*2+1]);
    if(!Number.isFinite(x)||!Number.isFinite(y))throw new Error('Vector mask contains invalid Bézier coordinates');
    // ag-psd stores Photoshop path coordinates normalized to the document canvas.
    if(Math.abs(x)<=1&&Math.abs(y)<=1){x*=width;y*=height;}
    return {x,y};
  }
  function applyVectorMask(input,vectorMask,documentSize,layerBounds){
    if(!vectorMask||vectorMask.disable===true)return {data:new Uint8ClampedArray(input.data),width:input.width,height:input.height,applied:false};
    const paths=vectorMask.paths;
    if(!Array.isArray(paths)||!paths.length)throw new Error('Vector mask path data is empty');
    if(typeof document==='undefined')throw new Error('Vector mask rasterization requires a browser canvas');
    const canvas=document.createElement('canvas');canvas.width=input.width;canvas.height=input.height;
    const ctx=canvas.getContext('2d');
    ctx.beginPath();
    for(const path of paths){
      const knots=path.knots||[];
      if(knots.length<2)continue;
      const first=pointXY(knots[0],0,documentSize.width,documentSize.height);
      const firstAnchor=pointXY(knots[0],1,documentSize.width,documentSize.height);
      ctx.moveTo(firstAnchor.x-layerBounds.x,firstAnchor.y-layerBounds.y);
      for(let i=1;i<knots.length;i++){
        const prev=knots[i-1],next=knots[i];
        const c1=pointXY(prev,2,documentSize.width,documentSize.height);
        const c2=pointXY(next,0,documentSize.width,documentSize.height);
        const end=pointXY(next,1,documentSize.width,documentSize.height);
        ctx.bezierCurveTo(c1.x-layerBounds.x,c1.y-layerBounds.y,c2.x-layerBounds.x,c2.y-layerBounds.y,end.x-layerBounds.x,end.y-layerBounds.y);
      }
      if(!path.open)ctx.closePath();
    }
    ctx.fill(vectorMask.fillRule==='even-odd'?'evenodd':'nonzero');
    const alpha=ctx.getImageData(0,0,input.width,input.height).data;
    const data=new Uint8ClampedArray(input.data);
    const invert=vectorMask.invert===true;
    for(let p=0;p<data.length;p+=4){let a=alpha[p+3]/255;if(invert)a=1-a;data[p+3]=Math.round(data[p+3]*a);}
    return {data,width:input.width,height:input.height,applied:true};
  }
  function rasterizeLayerSource(input){
    let result={data:new Uint8ClampedArray(input.data),width:input.width,height:input.height,applied:[] ,unsupported:[]};
    const bounds=input.bounds||{x:0,y:0};
    for(const [key,mask] of [['mask',input.layer?.mask],['realMask',input.layer?.realMask],['userMask',input.layer?.userMask]]){
      if(!mask||mask.disabled===true||!mask.imageData&&!mask.canvas)continue;
      const next=applyRasterMask(result,mask,bounds);
      if(next.applied)result={...next,applied:[...result.applied,key],unsupported:result.unsupported};
      else result.unsupported.push(key+': '+next.reason);
    }
    if(input.layer?.vectorMask&&!input.layer.vectorMask.disable){
      try{
        const next=applyVectorMask(result,input.layer.vectorMask,input.documentSize,bounds);
        result={...next,applied:[...result.applied,'vectorMask'],unsupported:result.unsupported};
      }catch(error){result.unsupported.push('vectorMask: '+String(error.message||error));}
    }
    return result;
  }
  const api={rasterizeLayerSource,applyRasterMask,applyVectorMask};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  root.SpineLayerRenderer=api;
})(typeof globalThis!=='undefined'?globalThis:this);
