(function(root){
  'use strict';

  function finite(value,fallback){
    if(value===null||value===undefined||value==='')return fallback;
    const number=Number(value);
    return Number.isFinite(number)?number:fallback;
  }

  function applyLayerMaskToRgba(options){
    const input=options||{};
    const width=Number(input.width),height=Number(input.height);
    const source=input.data;
    if(!Number.isInteger(width)||width<1||!Number.isInteger(height)||height<1||
       !source||source.length!==width*height*4)
      throw new Error('layer mask source pixel buffer must be width × height × 4 RGBA');
    const output=new Uint8ClampedArray(source);
    const mask=input.mask;
    if(!mask||mask.disabled===true)return{data:output,applied:false};
    const image=mask.imageData;
    if(!image||!Number.isInteger(image.width)||image.width<1||
       !Number.isInteger(image.height)||image.height<1||!image.data)
      return{data:output,applied:false,reason:'mask-image-unavailable'};
    const maskWidth=image.width,maskHeight=image.height,maskData=image.data;
    if(maskData.length!==maskWidth*maskHeight*4)
      throw new Error('layer mask pixel buffer must be width × height × 4 RGBA');
    const layerLeft=finite(input.layerLeft,0),layerTop=finite(input.layerTop,0);
    const maskLeft=finite(mask.left,0)+(mask.positionRelativeToLayer===true?layerLeft:0);
    const maskTop=finite(mask.top,0)+(mask.positionRelativeToLayer===true?layerTop:0);
    const defaultColor=Math.max(0,Math.min(255,Math.round(finite(mask.defaultColor,255))));
    const invert=mask.invert===true;
    for(let y=0;y<height;y++){
      const documentY=layerTop+y,maskY=documentY-maskTop;
      for(let x=0;x<width;x++){
        const documentX=layerLeft+x,maskX=documentX-maskLeft;
        let value=defaultColor;
        if(maskX>=0&&maskY>=0&&maskX<maskWidth&&maskY<maskHeight)
          value=maskData[(maskY*maskWidth+maskX)*4];
        if(invert)value=255-value;
        const p=(y*width+x)*4;
        output[p+3]=Math.round(output[p+3]*value/255);
      }
    }
    return{data:output,applied:true};
  }

  function rasterizeVectorMaskToRgba(options){
    const input=options||{};
    const width=Number(input.width),height=Number(input.height);
    const layerLeft=finite(input.layerLeft,0),layerTop=finite(input.layerTop,0);
    const vectorMask=input.vectorMask;
    if(!Number.isInteger(width)||width<1||!Number.isInteger(height)||height<1)
      throw new Error('vector mask target dimensions must be positive integers');
    if(!vectorMask||vectorMask.disable===true)return{applied:false,disabled:true};
    if(!root.document?.createElement)return{applied:false,reason:'canvas-unavailable'};
    const paths=vectorMask.paths;
    if(!Array.isArray(paths)||paths.length===0)return{applied:false,reason:'vector-mask-paths-unavailable'};
    const supportedOperations=new Set(['combine','subtract']);
    for(const path of paths){
      const operation=String(path.operation||'combine').toLowerCase();
      if(path.open===true||!Array.isArray(path.knots)||path.knots.length<2||!supportedOperations.has(operation))
        return{applied:false,reason:'unsupported-vector-path-operation-or-geometry'};
      for(const knot of path.knots){
        const points=knot?.points;
        if(!Array.isArray(points)||points.length!==6||points.some(value=>!Number.isFinite(Number(value))))
          return{applied:false,reason:'invalid-vector-path-knot'};
      }
    }
    const canvas=root.document.createElement('canvas');
    canvas.width=width;canvas.height=height;
    const context=canvas.getContext('2d',{willReadFrequently:true});
    if(!context)return{applied:false,reason:'canvas-context-unavailable'};
    if(vectorMask.fillStartsWithAllPixels===true){
      context.fillStyle='#fff';context.fillRect(0,0,width,height);
    }
    for(const path of paths){
      context.globalCompositeOperation=String(path.operation||'combine').toLowerCase()==='subtract'
        ?'destination-out':'source-over';
      context.fillStyle='#fff';
      context.beginPath();
      const knots=path.knots,first=knots[0].points;
      context.moveTo(Number(first[2])-layerLeft,Number(first[3])-layerTop);
      for(let index=0;index<knots.length;index++){
        const current=knots[index].points,next=knots[(index+1)%knots.length].points;
        context.bezierCurveTo(
          Number(current[4])-layerLeft,Number(current[5])-layerTop,
          Number(next[0])-layerLeft,Number(next[1])-layerTop,
          Number(next[2])-layerLeft,Number(next[3])-layerTop
        );
      }
      context.closePath();
      context.fill(path.fillRule==='even-odd'?'evenodd':'nonzero');
    }
    context.globalCompositeOperation='source-over';
    const rgba=context.getImageData(0,0,width,height).data;
    const data=new Uint8ClampedArray(rgba.length),invert=vectorMask.invert===true;
    for(let index=0;index<rgba.length;index+=4){
      const value=invert?255-rgba[index+3]:rgba[index+3];
      data[index]=data[index+1]=data[index+2]=value;
      data[index+3]=255;
    }
    return{
      applied:true,
      mask:{
        left:layerLeft,top:layerTop,defaultColor:0,positionRelativeToLayer:false,
        imageData:{width,height,data}
      }
    };
  }

  const api={applyLayerMaskToRgba,rasterizeVectorMaskToRgba};
  if(typeof module==='object'&&module.exports)module.exports=api;
  root.SpineLayerMasks=api;
})(typeof window!=='undefined'?window:globalThis);
