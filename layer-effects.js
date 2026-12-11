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
  function boxBlurAlpha(source,width,height,radius){
    if(radius<=0)return source;
    const temp=new Float32Array(source.length),out=new Float32Array(source.length);
    const kernel=radius*2+1;
    for(let y=0;y<height;y++){
      let sum=0;
      for(let k=-radius;k<=radius;k++)if(k>=0&&k<width)sum+=source[y*width+k];
      for(let x=0;x<width;x++){
        temp[y*width+x]=sum/kernel;
        const remove=x-radius,add=x+radius+1;
        if(remove>=0)sum-=source[y*width+remove];
        if(add<width)sum+=source[y*width+add];
      }
    }
    for(let x=0;x<width;x++){
      let sum=0;
      for(let k=-radius;k<=radius;k++)if(k>=0&&k<height)sum+=temp[k*width+x];
      for(let y=0;y<height;y++){
        out[y*width+x]=sum/kernel;
        const remove=y-radius,add=y+radius+1;
        if(remove>=0)sum-=temp[remove*width+x];
        if(add<height)sum+=temp[add*width+x];
      }
    }
    return out;
  }
  function maxFilterAlpha(source,width,height,radius){
    if(radius<=0)return source;
    const horizontal=new Float32Array(source.length),output=new Float32Array(source.length);
    const queue=new Int32Array(Math.max(width,height)+1);
    for(let y=0;y<height;y++){
      let head=0,tail=0,next=0;
      for(let x=0;x<width;x++){
        const right=Math.min(width-1,x+radius);
        while(next<=right){
          const value=source[y*width+next];
          while(tail>head&&source[y*width+queue[tail-1]]<=value)tail--;
          queue[tail++]=next++;
        }
        const left=x-radius;
        while(tail>head&&queue[head]<left)head++;
        horizontal[y*width+x]=source[y*width+queue[head]];
      }
    }
    for(let x=0;x<width;x++){
      let head=0,tail=0,next=0;
      for(let y=0;y<height;y++){
        const bottom=Math.min(height-1,y+radius);
        while(next<=bottom){
          const value=horizontal[next*width+x];
          while(tail>head&&horizontal[queue[tail-1]*width+x]<=value)tail--;
          queue[tail++]=next++;
        }
        const top=y-radius;
        while(tail>head&&queue[head]<top)head++;
        output[y*width+x]=horizontal[queue[head]*width+x];
      }
    }
    return output;
  }
  function diskMaxFilterAlpha(source,width,height,radius){
    const output=new Float32Array(source.length),limit=Math.ceil(radius);
    const queue=new Int32Array(width+1);
    for(let dy=-limit;dy<=limit;dy++){
      const dx=Math.floor(Math.sqrt(Math.max(0,radius*radius-dy*dy)));
      for(let y=0;y<height;y++){
        const sy=y+dy;if(sy<0||sy>=height)continue;
        const row=sy*width,out=y*width;
        let head=0,tail=0,next=0;
        for(let x=0;x<width;x++){
          const right=Math.min(width-1,x+dx);
          while(next<=right){
            const value=source[row+next];
            while(tail>head&&source[row+queue[tail-1]]<=value)tail--;
            queue[tail++]=next++;
          }
          const left=x-dx;
          while(tail>head&&queue[head]<left)head++;
          const value=source[row+queue[head]];
          if(value>output[out+x])output[out+x]=value;
        }
      }
    }
    return output;
  }
  function fractionalMaxFilter(source,width,height,radius){
    const whole=Math.floor(radius),fraction=radius-whole;
    const low=diskMaxFilterAlpha(source,width,height,whole);
    if(fraction===0)return low;
    const high=diskMaxFilterAlpha(source,width,height,whole+1),output=new Float32Array(source.length);
    for(let i=0;i<output.length;i++)output[i]=low[i]*(1-fraction)+high[i]*fraction;
    return output;
  }
  function gaussianBlurAlpha(source,width,height,radius){
    if(radius<=0)return source;
    const support=Math.ceil(radius),sigma=Math.max(0.25,radius/3),kernel=[];
    let total=0;
    for(let offset=-support;offset<=support;offset++){
      const weight=Math.exp(-0.5*(offset/sigma)*(offset/sigma));
      kernel.push(weight);total+=weight;
    }
    for(let i=0;i<kernel.length;i++)kernel[i]/=total;
    const horizontal=new Float32Array(source.length),output=new Float32Array(source.length);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      let sum=0;
      for(let k=-support;k<=support;k++){
        const xx=x+k;if(xx>=0&&xx<width)sum+=source[y*width+xx]*kernel[k+support];
      }
      horizontal[y*width+x]=sum;
    }
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      let sum=0;
      for(let k=-support;k<=support;k++){
        const yy=y+k;if(yy>=0&&yy<height)sum+=horizontal[yy*width+x]*kernel[k+support];
      }
      output[y*width+x]=sum;
    }
    return output;
  }
  function fractionalGaussianBlur(source,width,height,radius){
    if(radius>0&&radius<1)return source;
    const whole=Math.floor(radius),fraction=radius-whole;
    const low=gaussianBlurAlpha(source,width,height,whole);
    if(fraction===0)return low;
    const high=gaussianBlurAlpha(source,width,height,whole+1),output=new Float32Array(source.length);
    for(let i=0;i<output.length;i++)output[i]=low[i]*(1-fraction)+high[i]*fraction;
    return output;
  }
  function fractionalBoxBlur(source,width,height,radius){
    if(radius>0&&radius<1)return source;
    const whole=Math.floor(radius),fraction=radius-whole;
    const low=boxBlurAlpha(source,width,height,whole);
    if(fraction===0)return low;
    const high=boxBlurAlpha(source,width,height,whole+1),output=new Float32Array(source.length);
    for(let i=0;i<output.length;i++)output[i]=low[i]*(1-fraction)+high[i]*fraction;
    return output;
  }
  function rasterizeDropShadow(data,width,height,effect,globalAngle=0,resolutionScale=1){
    if(effect.blendMode&&effect.blendMode!=='normal')throw new Error('blendMode='+effect.blendMode);
    const measurement=(raw,fallback=NaN)=>{
      if(raw&&typeof raw==='object'&&Number.isFinite(raw.value)){
        const units=String(raw.units||'').toLowerCase();
        if(units==='pixels'||units==='pixel'||units==='px')return raw.value;
        return raw.value*resolutionScale;
      }
      return Number.isFinite(raw)?raw*resolutionScale:fallback;
    };
    const size=measurement(effect.size),distance=measurement(effect.distance),angle=finite(effect.useGlobalLight===true?globalAngle:effect.angle,NaN);
    let opacity=finite(effect.opacity,1);
    const choke=measurement(effect.choke,0);
    if(opacity>1)opacity/=255;
    if(!Number.isFinite(size)||size<0||size>128||!Number.isFinite(distance)||distance<0||distance>4096||
       !Number.isFinite(angle)||!Number.isFinite(choke)||choke<0||choke>100||!Number.isFinite(opacity)||opacity<0||opacity>1)
      throw new Error('dropShadow requires valid size, distance, angle, choke and opacity');
    const color=effect.color||{r:0,g:0,b:0};
    if(![color.r,color.g,color.b].every(Number.isFinite)||[color.r,color.g,color.b].some(v=>v<0||v>255))
      throw new Error('dropShadow requires an RGB color in 0..255');
    const rad=angle*Math.PI/180;
    const dx=-Math.cos(rad)*distance,dy=Math.sin(rad)*distance;
    const shiftX=Math.round(dx),shiftY=Math.round(dy);
    const pad=Math.ceil(size+Math.abs(dx)+Math.abs(dy))+2;
    const outWidth=width+pad*2,outHeight=height+pad*2;
    if(outWidth*outHeight>64*1024*1024)throw new Error('dropShadow expanded canvas exceeds the pixel limit');
    const mask=new Float32Array(outWidth*outHeight);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const alpha=data[(y*width+x)*4+3]/255;
      if(alpha<=0)continue;
      const tx=x+pad+shiftX,ty=y+pad+shiftY;
      if(tx<0||ty<0||tx>=outWidth||ty>=outHeight)continue;
      const index=ty*outWidth+tx;
      mask[index]=Math.max(mask[index],alpha);
    }
    const spread=size*choke/100,rawBlur=size-spread,blur=rawBlur>5?rawBlur*1.125:rawBlur;
    const expanded=fractionalMaxFilter(mask,outWidth,outHeight,spread);
    const blurred=blur>5?fractionalGaussianBlur(expanded,outWidth,outHeight,blur):fractionalBoxBlur(expanded,outWidth,outHeight,blur);
    const output=new Uint8ClampedArray(outWidth*outHeight*4);
    for(let i=0;i<blurred.length;i++){
      const alpha=clamp(blurred[i]*opacity);
      if(alpha<=0)continue;
      const p=i*4;
      output[p]=Math.round(color.r);output[p+1]=Math.round(color.g);output[p+2]=Math.round(color.b);
      output[p+3]=Math.round(alpha*255);
    }
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const src=(y*width+x)*4,dst=((y+pad)*outWidth+x+pad)*4;
      const sourceAlpha=data[src+3]/255;
      if(sourceAlpha<=0)continue;
      const destAlpha=output[dst+3]/255,combined=sourceAlpha+destAlpha*(1-sourceAlpha);
      output[dst]=Math.round((data[src]*sourceAlpha+output[dst]*destAlpha*(1-sourceAlpha))/combined);
      output[dst+1]=Math.round((data[src+1]*sourceAlpha+output[dst+1]*destAlpha*(1-sourceAlpha))/combined);
      output[dst+2]=Math.round((data[src+2]*sourceAlpha+output[dst+2]*destAlpha*(1-sourceAlpha))/combined);
      output[dst+3]=Math.round(combined*255);
    }
    return {data:output,width:outWidth,height:outHeight,offset:{x:-pad,y:-pad}};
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
        const result=rasterizeDropShadow(data,outputWidth,outputHeight,item.effect,finite(input.globalAngle,0),finite(input.resolutionScale,1));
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
