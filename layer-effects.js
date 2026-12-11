(function(root){
  'use strict';
  const SUPPORTED=new Set(['gradientOverlay','solidFill','dropShadow']);
  function finite(value,fallback){return Number.isFinite(value)?value:fallback;}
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
  function radialBlurAlpha(source,width,height,radius){
    if(radius<=0)return source;
    const sigma=Math.max(0.5,radius/2),kernel=new Float32Array(radius*2+1);
    let kernelSum=0;
    for(let k=-radius;k<=radius;k++){const weight=Math.exp(-(k*k)/(2*sigma*sigma));kernel[k+radius]=weight;kernelSum+=weight;}
    for(let i=0;i<kernel.length;i++)kernel[i]/=kernelSum;
    const horizontal=new Float32Array(source.length),blurred=new Float32Array(source.length);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      let sum=0;
      for(let k=-radius;k<=radius;k++){const xx=x+k;if(xx>=0&&xx<width)sum+=source[y*width+xx]*kernel[k+radius];}
      horizontal[y*width+x]=sum;
    }
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      let sum=0;
      for(let k=-radius;k<=radius;k++){const yy=y+k;if(yy>=0&&yy<height)sum+=horizontal[yy*width+x]*kernel[k+radius];}
      blurred[y*width+x]=sum;
    }
    // Separable Gaussian kernels have square support. Clip the result to the
    // Euclidean radius Photoshop's Size parameter defines.
    const infinity=radius+2,distances=new Float32Array(source.length);
    for(let i=0;i<source.length;i++)distances[i]=source[i]>0?0:infinity;
    const diagonal=Math.SQRT2;
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const i=y*width+x;let d=distances[i];
      if(x>0)d=Math.min(d,distances[i-1]+1);
      if(y>0)d=Math.min(d,distances[i-width]+1);
      if(x>0&&y>0)d=Math.min(d,distances[i-width-1]+diagonal);
      if(x+1<width&&y>0)d=Math.min(d,distances[i-width+1]+diagonal);
      distances[i]=d;
    }
    for(let y=height-1;y>=0;y--)for(let x=width-1;x>=0;x--){
      const i=y*width+x;let d=distances[i];
      if(x+1<width)d=Math.min(d,distances[i+1]+1);
      if(y+1<height)d=Math.min(d,distances[i+width]+1);
      if(x+1<width&&y+1<height)d=Math.min(d,distances[i+width+1]+diagonal);
      if(x>0&&y+1<height)d=Math.min(d,distances[i+width-1]+diagonal);
      distances[i]=d;
      if(d>radius+0.001)blurred[i]=0;
    }
    return blurred;
  }
  function spreadAlpha(source,width,height,radius){
    if(radius<=0)return source;
    const whole=Math.floor(radius),fraction=radius-whole,maxOffset=whole+(fraction>0?1:0);
    const output=new Float32Array(source.length),deque=new Int32Array(width);
    for(let dy=-maxOffset;dy<=maxOffset;dy++){
      const absY=Math.abs(dy),verticalWeight=absY<=whole?1:fraction;
      const horizontalRadius=absY<=whole?Math.sqrt(Math.max(0,radius*radius-absY*absY)):0;
      const horizontalWhole=Math.floor(horizontalRadius),horizontalFraction=horizontalRadius-horizontalWhole;
      for(let sy=0;sy<height;sy++){
        const row=sy*width;let head=0,tail=0,nextAdd=0;
        const targetY=sy-dy;
        if(targetY<0||targetY>=height)continue;
        const targetRow=targetY*width;
        for(let x=0;x<width;x++){
          const right=Math.min(width-1,x+horizontalWhole);
          while(nextAdd<=right){
            const value=source[row+nextAdd];
            while(tail>head&&source[row+deque[tail-1]]<=value)tail--;
            deque[tail++]=nextAdd++;
          }
          const left=x-horizontalWhole;
          while(tail>head&&deque[head]<left)head++;
          let value=tail>head?source[row+deque[head]]:0;
          if(horizontalFraction>0){
            const before=x-horizontalWhole-1,after=x+horizontalWhole+1;
            if(before>=0)value=Math.max(value,source[row+before]*horizontalFraction);
            if(after<width)value=Math.max(value,source[row+after]*horizontalFraction);
          }
          output[targetRow+x]=Math.max(output[targetRow+x],value*verticalWeight);
        }
      }
    }
    return output;
  }
  function effectMeasure(input,resolutionScale,fallback){
    if(input&&typeof input==='object'){
      const value=finite(input.value,NaN);
      if(!Number.isFinite(value))return fallback;
      const units=String(input.units||'').toLowerCase();
      return units==='pixel'||units==='pixels'?value:value*resolutionScale;
    }
    const value=finite(input,NaN);
    return Number.isFinite(value)?value*resolutionScale:fallback;
  }
  function rasterizeDropShadow(data,width,height,effect,context={}){
    if(effect.blendMode&&effect.blendMode!=='normal')throw new Error('blendMode='+effect.blendMode);
    const resolutionScale=finite(context.resolutionScale,1);
    const size=effectMeasure(effect.size,resolutionScale,NaN);
    const distance=effectMeasure(effect.distance,resolutionScale,NaN);
    const angle=effect.useGlobalLight===true?finite(context.globalAngle,NaN):finite(effect.angle,NaN);
    let opacity=finite(effect.opacity,1);
    const choke=effectMeasure(effect.choke,1,0);
    if(opacity>1)opacity/=255;
    if(!Number.isFinite(size)||size<0||size>128||!Number.isFinite(distance)||distance<0||distance>4096||
       !Number.isFinite(angle)||!Number.isFinite(choke)||choke<0||choke>100||!Number.isFinite(opacity)||opacity<0||opacity>1)
      throw new Error('dropShadow requires valid size, distance, angle, choke and opacity');
    const color=effect.color||{r:0,g:0,b:0};
    if(![color.r,color.g,color.b].every(Number.isFinite)||[color.r,color.g,color.b].some(v=>v<0||v>255))
      throw new Error('dropShadow requires an RGB color in 0..255');
    const radius=Math.ceil(size),rad=angle*Math.PI/180;
    // Photoshop stores the light direction; the cast shadow travels away from it.
    const dx=-Math.cos(rad)*distance,dy=Math.sin(rad)*distance;
    const shiftX=Math.round(dx),shiftY=Math.round(dy);
    const effectScale=finite(context.effects?.scale,NaN);
    // Preserve the one-pixel antialias guard for zero-blur shadows and ag-psd's
    // normalized effect-scale bounds used by the real PSD fixtures.
    const padding=Math.ceil(size+Math.max(Math.abs(dx),Math.abs(dy)))+2+
      (effectScale===1?1:0);
    const padLeft=padding,padRight=padding,padTop=padding,padBottom=padding;
    const outWidth=width+padLeft+padRight,outHeight=height+padTop+padBottom;
    if(outWidth*outHeight>64*1024*1024)throw new Error('dropShadow expanded canvas exceeds the pixel limit');
    const mask=new Float32Array(outWidth*outHeight);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const alpha=data[(y*width+x)*4+3]/255;
      if(alpha<=0)continue;
      const tx=x+padLeft+shiftX,ty=y+padTop+shiftY;
      if(tx<0||ty<0||tx>=outWidth||ty>=outHeight)continue;
      const index=ty*outWidth+tx;
      mask[index]=Math.max(mask[index],alpha);
    }
    const spread=spreadAlpha(mask,outWidth,outHeight,size*choke/100);
    const blurRadius=Math.floor(size*(1-choke/100));
    const blurred=radialBlurAlpha(spread,outWidth,outHeight,blurRadius);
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
        const result=rasterizeDropShadow(data,outputWidth,outputHeight,item.effect,input);
        data=result.data;outputWidth=result.width;outputHeight=result.height;
        offset={x:offset.x+result.offset.x,y:offset.y+result.offset.y};
        if(!applied.includes('dropShadow'))applied.push('dropShadow');
      }catch(error){unsupported.push(item.label+': '+String(error.message||error));}
    }
    return {data,width:outputWidth,height:outputHeight,offset,applied,unsupported};
  }
  const api={rasterizeLayerEffects,applyLayerOpacity};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  root.SpineLayerEffects=api;
})(typeof globalThis!=='undefined'?globalThis:this);
