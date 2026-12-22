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

  const api={applyLayerMaskToRgba};
  if(typeof module==='object'&&module.exports)module.exports=api;
  root.SpineLayerMasks=api;
})(typeof window!=='undefined'?window:globalThis);
