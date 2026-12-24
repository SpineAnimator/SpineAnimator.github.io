(function(root){
  'use strict';
  const SUPPORTED=new Set(['gradientOverlay','solidFill','dropShadow']);
  function finite(value,fallback){if(value===null||value===undefined||value==='')return fallback;let number;try{number=Number(value);}catch(_){return fallback;}return Number.isFinite(number)?number:fallback;}
  function clamp(value,min=0,max=1){return Math.max(min,Math.min(max,value));}
  function active(effect){return effect&&effect.enabled===true;}
  function stopValue(stops,t,valueKey,defaultValue){
    if(!Array.isArray(stops)||!stops.length)return defaultValue;
    const sorted=stops.slice().sort((a,b)=>a.location-b.location);
    if(t<=sorted[0].location)return finite(sorted[0][valueKey],defaultValue);
    if(t>=sorted[sorted.length-1].location)return finite(sorted[sorted.length-1][valueKey],defaultValue);
    for(let i=0;i<sorted.length-1;i++){
      const a=sorted[i],b=sorted[i+1];
      if(t<a.location||t>b.location)continue;
      const span=b.location-a.location;
      if(span<=0)return finite(b[valueKey],defaultValue);
      let u=clamp((t-a.location)/span);
      const midpoint=finite(a.midpoint,0.5);
      if(midpoint<=0||midpoint>=1)throw new Error('Gradient stop midpoint must be between 0 and 1');
      if(midpoint!==0.5)u=Math.pow(u,Math.log(0.5)/Math.log(midpoint));
      return finite(a[valueKey],defaultValue)+(finite(b[valueKey],defaultValue)-finite(a[valueKey],defaultValue))*u;
    }
    return defaultValue;
  }
  function colorAt(stops,t){
    const sorted=(Array.isArray(stops)?stops:[]).slice().sort((a,b)=>a.location-b.location);
    if(!sorted.length)throw new Error('Solid gradient requires color stops');
    if(t<=sorted[0].location)return sorted[0].color;
    if(t>=sorted[sorted.length-1].location)return sorted[sorted.length-1].color;
    for(let i=0;i<sorted.length-1;i++){
      const a=sorted[i],b=sorted[i+1];
      if(t<a.location||t>b.location)continue;
      const span=b.location-a.location;
      let u=span>0?clamp((t-a.location)/span):1;
      const midpoint=finite(a.midpoint,0.5);
      if(midpoint<=0||midpoint>=1)throw new Error('Gradient stop midpoint must be between 0 and 1');
      if(midpoint!==0.5)u=Math.pow(u,Math.log(0.5)/Math.log(midpoint));
      return {r:a.color.r+(b.color.r-a.color.r)*u,g:a.color.g+(b.color.g-a.color.g)*u,b:a.color.b+(b.color.b-a.color.b)*u};
    }
    return sorted[sorted.length-1].color;
  }
  function gradientPosition(x,y,width,height,effect){
    const angle=finite(effect.angle,NaN);
    const scale=finite(effect.scale,100)/100;
    if(!Number.isFinite(angle)||!(scale>0))throw new Error('Linear gradient angle and positive scale are required');
    const rad=angle*Math.PI/180,dx=Math.cos(rad),dy=Math.sin(rad);
    const extent=Math.abs(dx)*Math.max(0,width-1)/2+Math.abs(dy)*Math.max(0,height-1)/2;
    if(extent===0)return 0.5;
    const offset=effect.offset||{x:0,y:0};
    const ox=finite(offset.x,0)*width,oy=finite(offset.y,0)*height;
    let t=0.5+(((x-(width-1)/2-ox)*dx)+((y-(height-1)/2-oy)*dy))/(2*extent*scale);
    if(effect.reverse===true)t=1-t;
    return clamp(t);
  }
  function applyOverlay(data,width,height,effect,kind){
    const opacity=clamp(finite(effect.opacity,1));
    const invalid=[];
    if(effect.blendMode&&effect.blendMode!=='normal')invalid.push('blendMode='+effect.blendMode);
    if(kind==='solidFill'){
      if(invalid.length)throw new Error(invalid.join('; '));
      const c=effect.color;
      if(!c||![c.r,c.g,c.b].every(Number.isFinite))throw new Error('solidFill requires RGB color');
      for(let p=0;p<data.length;p+=4){
        const a=opacity;
        if(a===0||data[p+3]===0)continue;
        data[p]=Math.round(c.r*a+data[p]*(1-a));
        data[p+1]=Math.round(c.g*a+data[p+1]*(1-a));
        data[p+2]=Math.round(c.b*a+data[p+2]*(1-a));
      }
      return;
    }
    if(effect.type!=='linear')invalid.push('type='+(effect.type||'missing'));
    const gradient=effect.gradient;
    if(!gradient||gradient.type!=='solid')invalid.push('gradient type='+(gradient?.type||'missing'));
    if(invalid.length)throw new Error(invalid.join('; '));
    const colors=gradient.colorStops||[];
    if(!colors.length||colors.some(s=>!s.color||![s.color.r,s.color.g,s.color.b].every(Number.isFinite)))throw new Error('invalid color stops');
    const alphas=gradient.opacityStops||[];
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const p=(y*width+x)*4,baseAlpha=data[p+3]/255;
      if(baseAlpha===0)continue;
      const t=gradientPosition(x,y,width,height,effect),c=colorAt(colors,t);
      const a=opacity*clamp(stopValue(alphas,t,'opacity',1));
      data[p]=Math.round(c.r*a+data[p]*(1-a));
      data[p+1]=Math.round(c.g*a+data[p+1]*(1-a));
      data[p+2]=Math.round(c.b*a+data[p+2]*(1-a));
    }
  }
  function boxBlurAxis(source,width,height,radius,horizontal){
    if(radius<=0)return source;
    const output=new Float32Array(source.length);
    const lineLength=horizontal?width:height,lineCount=horizontal?height:width;
    const kernel=radius*2+1;
    for(let line=0;line<lineCount;line++){
      let sum=0;
      const at=index=>horizontal?line*width+index:index*width+line;
      for(let k=-radius;k<=radius;k++)if(k>=0&&k<lineLength)sum+=source[at(k)];
      for(let position=0;position<lineLength;position++){
        output[at(position)]=sum/kernel;
        const remove=position-radius,add=position+radius+1;
        if(remove>=0)sum-=source[at(remove)];
        if(add<lineLength)sum+=source[at(add)];
      }
    }
    return output;
  }
  function boxBlurAlpha(source,width,height,radius){
    if(radius<=0)return source;
    const first=Math.floor(radius/2),second=radius-first;
    const radii=[first,second].filter(value=>value>0);
    let output=source;
    for(const passRadius of radii)output=boxBlurAxis(output,width,height,passRadius,true);
    for(const passRadius of radii)output=boxBlurAxis(output,width,height,passRadius,false);
    return output;
  }
  function gaussianBlurAlpha(source,width,height,sigma){
    if(sigma<=0)return source;
    const support=Math.max(1,Math.ceil(sigma*2));
    const kernel=new Float32Array(support*2+1);
    let total=0;
    for(let offset=-support;offset<=support;offset++){
      const weight=Math.exp(-(offset*offset)/(2*sigma*sigma));
      kernel[offset+support]=weight;
      total+=weight;
    }
    for(let i=0;i<kernel.length;i++)kernel[i]/=total;
    const horizontal=new Float32Array(source.length);
    const output=new Float32Array(source.length);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      let value=0;
      for(let offset=-support;offset<=support;offset++){
        const sx=x+offset;
        if(sx>=0&&sx<width)value+=source[y*width+sx]*kernel[offset+support];
      }
      horizontal[y*width+x]=value;
    }
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      let value=0;
      for(let offset=-support;offset<=support;offset++){
        const sy=y+offset;
        if(sy>=0&&sy<height)value+=horizontal[sy*width+x]*kernel[offset+support];
      }
      output[y*width+x]=value;
    }
    return output;
  }
  function dilateAlpha(source,width,height,radius){
    if(radius<=0)return source;
    const whole=Math.floor(radius),fraction=radius-whole;
    if(width*height*Math.max(1,whole*2+1)>250000000)
      throw new Error('dropShadow spread exceeds the safe processing budget');
    const output=new Float32Array(source.length),deque=new Int32Array(width);
    for(let dy=-whole;dy<=whole;dy++){
      const horizontalRadius=Math.floor(Math.sqrt(Math.max(0,radius*radius-dy*dy)));
      const edgeDistance=Math.sqrt((horizontalRadius+1)*(horizontalRadius+1)+dy*dy);
      const edgeWeight=fraction>0?clamp(radius+1-edgeDistance):0;
      for(let y=0;y<height;y++){
        const sourceY=y+dy;
        if(sourceY<0||sourceY>=height)continue;
        const row=sourceY*width,outRow=y*width;
        let head=0,tail=0,right=-1;
        for(let x=0;x<width;x++){
          const left=x-horizontalRadius,rightBound=x+horizontalRadius;
          while(right<rightBound&&right+1<width){
            right++;
            const value=source[row+right];
            while(tail>head&&source[row+deque[tail-1]]<=value)tail--;
            deque[tail++]=right;
          }
          while(head<tail&&deque[head]<left)head++;
          const value=tail>head?source[row+deque[head]]:0;
          if(value>output[outRow+x])output[outRow+x]=value;
          if(edgeWeight>0){
            const edgeLeft=x-horizontalRadius-1,edgeRight=x+horizontalRadius+1;
            if(edgeLeft>=0)output[outRow+x]=Math.max(output[outRow+x],source[row+edgeLeft]*edgeWeight);
            if(edgeRight<width)output[outRow+x]=Math.max(output[outRow+x],source[row+edgeRight]*edgeWeight);
          }
        }
      }
    }
    return output;
  }
  function measure(effectValue,resolutionScale){
    const object=effectValue&&typeof effectValue==='object'&&Object.prototype.hasOwnProperty.call(effectValue,'value');
    const raw=object?effectValue.value:effectValue;
    const value=finite(raw,NaN);
    const unit=object?String(effectValue.units||'').toLowerCase():'';
    const unitless=!(object&&unit.includes('pixel'));
    return {value:unitless?value*resolutionScale:value,unitless};
  }
  function rasterizeDropShadow(data,width,height,effect,resolutionScale=1,effectScalePresent=false,globalAngle=0){
    if(effect.blendMode&&effect.blendMode!=='normal')throw new Error('blendMode='+effect.blendMode);
    resolutionScale=finite(resolutionScale,1);
    const sizeMeasure=measure(effect.size,resolutionScale);
    const distanceMeasure=measure(effect.distance,resolutionScale);
    const size=sizeMeasure.value,distance=distanceMeasure.value;
    const angle=finite(effect.useGlobalLight?globalAngle:effect.angle,NaN);
    let opacity=finite(effect.opacity,1);
    if(opacity>1)opacity/=255;
    const chokeValue=effect.choke&&typeof effect.choke==='object'&&Object.prototype.hasOwnProperty.call(effect.choke,'value')
      ? effect.choke.value : effect.choke;
    const choke=finite(chokeValue,0);
    if(!Number.isFinite(size)||size<0||size>128||!Number.isFinite(distance)||distance<0||distance>4096||
       !Number.isFinite(angle)||!Number.isFinite(choke)||choke<0||choke>100||!Number.isFinite(opacity)||opacity<0||opacity>1||
       !Number.isFinite(resolutionScale)||resolutionScale<=0||resolutionScale>100)
      throw new Error('dropShadow requires valid size, distance, angle, choke and opacity');
    const rawColor=effect.color||{r:0,g:0,b:0};
    const color={r:finite(rawColor.r,NaN),g:finite(rawColor.g,NaN),b:finite(rawColor.b,NaN)};
    if(![color.r,color.g,color.b].every(Number.isFinite)||[color.r,color.g,color.b].some(v=>v<0||v>255))
      throw new Error('dropShadow requires an RGB color in 0..255');
    const spreadRadius=size*choke/100,blurRadius=Math.max(0,size-spreadRadius);
    const rad=angle*Math.PI/180,dx=-Math.cos(rad)*distance,dy=Math.sin(rad)*distance;
    const padding=Math.ceil(size+distance+2+(effectScalePresent?1:0));
    const padLeft=padding,padRight=padding,padTop=padding,padBottom=padding;
    const outWidth=width+padLeft+padRight,outHeight=height+padTop+padBottom;
    if(outWidth*outHeight>64*1024*1024)throw new Error('dropShadow expanded canvas exceeds the pixel limit');
    const mask=new Float32Array(outWidth*outHeight);
    // Translate the alpha field with bilinear sampling so non-integer offsets survive.
    for(let y=0;y<outHeight;y++){
      const sourceY=y-padTop-dy,y0=Math.floor(sourceY),fy=sourceY-y0,y1=y0+1;
      for(let x=0;x<outWidth;x++){
        const sourceX=x-padLeft-dx,x0=Math.floor(sourceX),fx=sourceX-x0,x1=x0+1;
        let alpha=0;
        for(const [sy,wy] of [[y0,1-fy],[y1,fy]]){
          if(sy<0||sy>=height||wy<=0)continue;
          for(const [sx,wx] of [[x0,1-fx],[x1,fx]]){
            if(sx<0||sx>=width||wx<=0)continue;
            alpha+=(data[(sy*width+sx)*4+3]/255)*wy*wx;
          }
        }
        mask[y*outWidth+x]=alpha;
      }
    }
    const spread=dilateAlpha(mask,outWidth,outHeight,spreadRadius);
    const blurred=gaussianBlurAlpha(spread,outWidth,outHeight,blurRadius/2);
    const output=new Uint8ClampedArray(outWidth*outHeight*4);
    for(let i=0;i<blurred.length;i++){
      const alpha=clamp(blurred[i]*opacity);
      if(alpha<=0)continue;
      const p=i*4;
      output[p]=Math.round(color.r);output[p+1]=Math.round(color.g);output[p+2]=Math.round(color.b);
      output[p+3]=Math.round(alpha*255);
    }
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const src=(y*width+x)*4,dst=((y+padTop)*outWidth+x+padLeft)*4;
      const sourceAlpha=data[src+3]/255;
      if(sourceAlpha<=0)continue;
      const destAlpha=output[dst+3]/255,combined=sourceAlpha+destAlpha*(1-sourceAlpha);
      output[dst]=Math.round((data[src]*sourceAlpha+output[dst]*destAlpha*(1-sourceAlpha))/combined);
      output[dst+1]=Math.round((data[src+1]*sourceAlpha+output[dst+1]*destAlpha*(1-sourceAlpha))/combined);
      output[dst+2]=Math.round((data[src+2]*sourceAlpha+output[dst+2]*destAlpha*(1-sourceAlpha))/combined);
      output[dst+3]=Math.round(combined*255);
    }
    return {data:output,width:outWidth,height:outHeight,offset:{x:-padLeft,y:-padTop}};
  }
  function rasterizeLayerMask(input){
    const {data,width,height,mask}=input||{};
    if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||
       !data||data.length!==width*height*4)throw new TypeError('Layer mask source pixel dimensions are invalid');
    const output=new Uint8ClampedArray(data),unsupported=[];
    if(!mask||mask.disabled===true)return {data:output,applied:false,unsupported};
    if(finite(mask.userMaskFeather,0)>0||finite(mask.vectorMaskFeather,0)>0){
      unsupported.push('feathered mask requires Photoshop-compatible blur');
      return {data:output,applied:false,unsupported};
    }
    let imageData=mask.imageData;
    if(!imageData&&mask.canvas&&typeof mask.canvas.getContext==='function'){
      const context=mask.canvas.getContext('2d');
      if(context)imageData=context.getImageData(0,0,mask.canvas.width,mask.canvas.height);
    }
    if(!imageData||!imageData.data||!Number.isInteger(imageData.width)||!Number.isInteger(imageData.height)||
       imageData.width<1||imageData.height<1||imageData.data.length!==imageData.width*imageData.height*4){
      unsupported.push('bitmap mask pixels are unavailable or invalid');
      return {data:output,applied:false,unsupported};
    }
    const maskData=imageData.data,mw=imageData.width,mh=imageData.height;
    const layerLeft=finite(input.layerLeft,0),layerTop=finite(input.layerTop,0);
    const originX=finite(mask.left,0)+(mask.positionRelativeToLayer===true?layerLeft:0);
    const originY=finite(mask.top,0)+(mask.positionRelativeToLayer===true?layerTop:0);
    const defaultValue=clamp(finite(mask.defaultColor,0)/255)*255;
    const density=clamp(finite(mask.userMaskDensity,1));
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const mx=layerLeft+x-originX,my=layerTop+y-originY;
      const rawValue=mx>=0&&my>=0&&mx<mw&&my<mh
        ? maskData[(Math.floor(my)*mw+Math.floor(mx))*4]
        : defaultValue;
      const value=maskData instanceof Uint16Array
        ? clamp(rawValue/65535)
        : maskData instanceof Float32Array
          ? clamp(rawValue<=1?rawValue:rawValue/255)
          : clamp(rawValue/255);
      const p=(y*width+x)*4+3;
      const visibility=1-density+density*value;
      output[p]=Math.round(output[p]*visibility);
    }
    return {data:output,applied:true,unsupported};
  }
  function applyLayerOpacity(data,width,height,opacity){
    if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||
       !data||data.length!==width*height*4)throw new TypeError('Layer opacity pixel buffer dimensions are invalid');
    if(!Number.isInteger(opacity)||opacity<0||opacity>255)throw new RangeError('Layer opacity must be in 0..255');
    const output=new Uint8ClampedArray(data);
    for(let p=3;p<output.length;p+=4)output[p]=Math.round(output[p]*opacity/255);
    return output;
  }
  function rasterizeLayerEffects(input){
    const {width,height,effects}=input||{};
    if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||!input.data||input.data.length!==width*height*4)
      throw new TypeError('Layer pixel buffer dimensions are invalid');
    let data=new Uint8ClampedArray(input.data),outputWidth=width,outputHeight=height;
    const applied=[],unsupported=[],shadows=[];
    let offset={x:0,y:0};
    if(!effects||effects.disabled===true)return {data,width:outputWidth,height:outputHeight,offset,applied,unsupported};
    for(const key of Object.keys(effects)){
      if(key==='disabled'||key==='scale')continue;
      const raw=effects[key],items=Array.isArray(raw)?raw:[raw];
      for(let i=0;i<items.length;i++){
        const effect=items[i];
        if(!active(effect))continue;
        if(!SUPPORTED.has(key)){unsupported.push(key+(Array.isArray(raw)?'['+i+']':''));continue;}
        if(key==='dropShadow'){shadows.push({effect,label:key+(Array.isArray(raw)?'['+i+']':'')});continue;}
        try{applyOverlay(data,outputWidth,outputHeight,effect,key);if(!applied.includes(key))applied.push(key);}
        catch(error){unsupported.push(key+(Array.isArray(raw)?'['+i+']':'')+': '+String(error.message||error));}
      }
    }
    for(const item of shadows){
      try{
        const result=rasterizeDropShadow(data,outputWidth,outputHeight,item.effect,finite(input.resolutionScale,1),Number.isFinite(Number(effects.scale)),finite(input.globalAngle,0));
        data=result.data;outputWidth=result.width;outputHeight=result.height;
        offset={x:offset.x+result.offset.x,y:offset.y+result.offset.y};
        if(!applied.includes('dropShadow'))applied.push('dropShadow');
      }catch(error){unsupported.push(item.label+': '+String(error.message||error));}
    }
    return {data,width:outputWidth,height:outputHeight,offset,applied,unsupported};
  }
  function mergeClippingStack(layers){
    if(!Array.isArray(layers))throw new TypeError('Clipping stack must be an array');
    const output=[];
    let base=null,baseAlpha=null;
    function validate(layer,label){
      const width=Number(layer?.width),height=Number(layer?.height),bounds=layer?.bounds;
      if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||
         !layer.data||layer.data.length!==width*height*4)
        throw new TypeError(label+' has invalid RGBA dimensions');
      if(!bounds||!Number.isInteger(bounds.x)||!Number.isInteger(bounds.y)||
         bounds.width!==width||bounds.height!==height)
        throw new TypeError(label+' has invalid global pixel bounds');
    }
    function compositeClippedLayer(target,source,maskAlpha){
      const data=new Uint8ClampedArray(target.data);
      for(let sy=0;sy<source.height;sy++){
        const globalY=source.bounds.y+sy,ty=globalY-target.bounds.y;
        if(ty<0||ty>=target.height)continue;
        for(let sx=0;sx<source.width;sx++){
          const globalX=source.bounds.x+sx,tx=globalX-target.bounds.x;
          if(tx<0||tx>=target.width)continue;
          const sourceIndex=(sy*source.width+sx)*4;
          const targetIndex=(ty*target.width+tx)*4;
          const clipBaseAlpha=maskAlpha[targetIndex/4]/255;
          const sourceAlpha=(source.data[sourceIndex+3]/255)*clipBaseAlpha;
          if(sourceAlpha<=0)continue;
          const destinationAlpha=data[targetIndex+3]/255;
          const outputAlpha=sourceAlpha+destinationAlpha*(1-sourceAlpha);
          if(outputAlpha<=0)continue;
          for(let channel=0;channel<3;channel++){
            data[targetIndex+channel]=Math.round(
              (source.data[sourceIndex+channel]*sourceAlpha+
               data[targetIndex+channel]*destinationAlpha*(1-sourceAlpha))/outputAlpha
            );
          }
          data[targetIndex+3]=Math.round(outputAlpha*255);
        }
      }
      return data;
    }
    for(let index=0;index<layers.length;index++){
      const layer=layers[index];
      validate(layer,'PSD layer '+index);
      if(layer.clipping===true){
        if(!base)throw new Error('Clipping layer has no base layer below it: '+String(layer.name||layer.id||index));
        base.data=compositeClippedLayer(base,layer,baseAlpha);
        const diagnostic=layer.diagnostic||{id:layer.id||null,name:layer.name||null};
        base.mergedClippingLayers.push(diagnostic);
        continue;
      }
      if(base)output.push(base);
      base={...layer,data:new Uint8ClampedArray(layer.data),
        mergedClippingLayers:Array.isArray(layer.mergedClippingLayers)?layer.mergedClippingLayers.slice():[]};
      baseAlpha=new Uint8Array(base.width*base.height);
      for(let pixel=0;pixel<baseAlpha.length;pixel++)baseAlpha[pixel]=base.data[pixel*4+3];
    }
    if(base)output.push(base);
    return output;
  }
  const api={rasterizeLayerEffects,rasterizeLayerMask,applyLayerOpacity,mergeClippingStack};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  root.SpineLayerEffects=api;
})(typeof globalThis!=='undefined'?globalThis:this);
