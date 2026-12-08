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
  function applyLayerOpacity(input,width,height,opacity){
    if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||
      !input||input.length!==width*height*4)throw new TypeError('Layer pixel buffer dimensions are invalid');
    if(!Number.isFinite(opacity)||opacity<0||opacity>255)throw new RangeError('Layer opacity must be within the ag-psd 0..255 range');
    const factor=opacity/255,data=new Uint8ClampedArray(input);
    if(factor!==1)for(let p=3;p<data.length;p+=4)data[p]=Math.round(data[p]*factor);
    return data;
  }
  function unitPixels(value,label,scale=1,defaultValue=0){
    if(value===undefined||value===null)return defaultValue;
    if(typeof value==='number')return value*scale;
    if(typeof value!=='object'||!Number.isFinite(value.value))throw new Error(label+' must be a pixel measurement');
    const units=String(value.units||'Pixels').toLowerCase();
    if(!['pixel','pixels','px'].includes(units))throw new Error(label+' unit '+units+' is not supported');
    // ag-psd already normalizes explicit pixel-unit values. Applying the
    // effect/document scale again double-scales high-resolution PSDs.
    return value.value;
  }
  function boxBlur(input,width,height,radius){
    if(radius<1)return new Float32Array(input);
    const horizontal=new Float32Array(input.length),output=new Float32Array(input.length),span=radius*2+1;
    for(let y=0;y<height;y++){
      let sum=0;for(let x=0;x<=Math.min(width-1,radius);x++)sum+=input[y*width+x];
      for(let x=0;x<width;x++){
        horizontal[y*width+x]=sum/span;
        const remove=x-radius,add=x+radius+1;
        if(remove>=0)sum-=input[y*width+remove];
        if(add<width)sum+=input[y*width+add];
      }
    }
    for(let x=0;x<width;x++){
      let sum=0;for(let y=0;y<=Math.min(height-1,radius);y++)sum+=horizontal[y*width+x];
      for(let y=0;y<height;y++){
        output[y*width+x]=sum/span;
        const remove=y-radius,add=y+radius+1;
        if(remove>=0)sum-=horizontal[remove*width+x];
        if(add<height)sum+=horizontal[add*width+x];
      }
    }
    return output;
  }
  function gaussianBlur(mask,width,height,radius){
    if(!(radius>0))return new Float32Array(mask);
    if(radius>512)throw new Error('dropShadow blur exceeds 512 pixels');
    const sigma=Math.max(0.5,radius),n=3,ideal=Math.sqrt(12*sigma*sigma/n+1);
    let lower=Math.floor(ideal);if(lower%2===0)lower--;
    lower=Math.max(1,lower);
    const upper=lower+2;
    const count=Math.round((12*sigma*sigma-n*lower*lower-4*n*lower-3*n)/(-4*lower-4));
    let result=new Float32Array(mask);
    for(let i=0;i<n;i++)result=boxBlur(result,width,height,Math.floor(((i<count?lower:upper)-1)/2));
    return result;
  }
  function filterAlphaRow(mask,width,row,radius,dilate,out,deque){
    const rowOffset=row*width;
    let head=0,tail=0;
    for(let x=-radius;x<width+radius;x++){
      const value=x<0||x>=width?0:mask[rowOffset+x];
      while(head<tail&&deque[head]<x-radius*2)head++;
      while(head<tail){
        const last=deque[tail-1],lastValue=last<0||last>=width?0:mask[rowOffset+last];
        if(dilate?lastValue<=value:lastValue>=value)tail--;
        else break;
      }
      deque[tail++]=x;
      const outputX=x-radius;
      if(outputX>=0&&outputX<width){
        const best=deque[head];
        out[outputX]=best<0||best>=width?0:mask[rowOffset+best];
      }
    }
  }
  function spreadAlpha(mask,width,height,choke){
    const radius=Math.ceil(Math.abs(choke));
    if(!radius)return new Float32Array(mask);
    if(radius>64)throw new Error('dropShadow spread exceeds 64 pixels');
    const dilate=choke>0,out=new Float32Array(mask.length);
    if(!dilate)out.fill(1);
    const row=new Float32Array(width),deque=new Int32Array(width+radius*2+1);
    for(let dy=-radius;dy<=radius;dy++){
      const horizontalRadius=Math.floor(Math.sqrt(radius*radius-dy*dy));
      const firstSourceY=Math.max(0,-dy),lastSourceY=Math.min(height,height-dy);
      for(let sourceY=firstSourceY;sourceY<lastSourceY;sourceY++){
        filterAlphaRow(mask,width,sourceY,horizontalRadius,dilate,row,deque);
        const targetOffset=(sourceY+dy)*width;
        if(dilate){
          for(let x=0;x<width;x++)if(row[x]>out[targetOffset+x])out[targetOffset+x]=row[x];
        }else{
          for(let x=0;x<width;x++)if(row[x]<out[targetOffset+x])out[targetOffset+x]=row[x];
        }
      }
    }
    if(!dilate){
      for(let y=0;y<Math.min(radius,height);y++)out.fill(0,y*width,(y+1)*width);
      for(let y=Math.max(0,height-radius);y<height;y++)out.fill(0,y*width,(y+1)*width);
    }
    return out;
  }
  function applyDropShadows(data,width,height,effects,scale,globalAngle){
    const specs=[];
    for(const effect of effects){
      const size=unitPixels(effect.size,'dropShadow.size',scale,0);
      const distance=unitPixels(effect.distance,'dropShadow.distance',scale,0);
      const choke=unitPixels(effect.choke,'dropShadow.choke',scale,0);
      const localAngle=finite(effect.angle,NaN);
      const angle=effect.useGlobalLight===true&&Number.isFinite(globalAngle)?globalAngle:localAngle;
      const opacity=finite(effect.opacity,1),color=effect.color;
      if(!Number.isFinite(angle)||size<0||distance<0||!Number.isFinite(choke)||opacity<0||opacity>1||
        !color||![color.r,color.g,color.b].every(Number.isFinite))
        throw new Error('dropShadow requires a valid angle, pixel size/distance, 0..1 opacity and RGB color');
      if(effect.blendMode&&effect.blendMode!=='normal')throw new Error('dropShadow blend mode '+effect.blendMode+' is not supported');
      const radians=angle*Math.PI/180;
      specs.push({size,distance,choke,dx:Math.cos(radians)*distance,dy:Math.sin(radians)*distance,opacity,color});
    }
    const reach=Math.max(0,...specs.map(s=>Math.abs(s.dx)+Math.abs(s.dy)+s.size*1.5+Math.abs(s.choke)));
    const pad=Math.ceil(reach+2),outWidth=width+pad*2,outHeight=height+pad*2;
    if(pad>1024)throw new Error('dropShadow expansion exceeds 1024 pixels');
    if(outWidth*outHeight>25000000)throw new Error('dropShadow-expanded layer exceeds 25 megapixels');
    const backdrop=new Uint8ClampedArray(outWidth*outHeight*4);
    for(const spec of specs){
      const alpha=new Float32Array(outWidth*outHeight);
      for(let y=0;y<height;y++)for(let x=0;x<width;x++)alpha[(y+pad)*outWidth+x+pad]=data[(y*width+x)*4+3]/255;
      const spread=spreadAlpha(alpha,outWidth,outHeight,spec.choke);
      const blurred=gaussianBlur(spread,outWidth,outHeight,spec.size);
      const cr=clamp(spec.color.r/255),cg=clamp(spec.color.g/255),cb=clamp(spec.color.b/255);
      for(let y=0;y<outHeight;y++)for(let x=0;x<outWidth;x++){
        const a=clamp(blurred[y*outWidth+x]*spec.opacity);
        if(a<=0)continue;
        const tx=x+spec.dx,ty=y+spec.dy,x0=Math.floor(tx),y0=Math.floor(ty),fx=tx-x0,fy=ty-y0;
        for(const [ox,oy,w] of [[0,0,(1-fx)*(1-fy)],[1,0,fx*(1-fy)],[0,1,(1-fx)*fy],[1,1,fx*fy]]){
          if(w<=0)continue;
          const xx=x0+ox,yy=y0+oy;if(xx<0||yy<0||xx>=outWidth||yy>=outHeight)continue;
          const p=(yy*outWidth+xx)*4,sa=a*w,da=backdrop[p+3]/255,oa=sa+da*(1-sa);
          if(oa<=0)continue;
          backdrop[p]=Math.round((cr*sa+backdrop[p]/255*da*(1-sa))/oa*255);
          backdrop[p+1]=Math.round((cg*sa+backdrop[p+1]/255*da*(1-sa))/oa*255);
          backdrop[p+2]=Math.round((cb*sa+backdrop[p+2]/255*da*(1-sa))/oa*255);
          backdrop[p+3]=Math.round(oa*255);
        }
      }
    }
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const src=(y*width+x)*4,dst=((y+pad)*outWidth+x+pad)*4,sa=data[src+3]/255,da=backdrop[dst+3]/255,oa=sa+da*(1-sa);
      if(oa<=0)continue;
      for(let channel=0;channel<3;channel++)backdrop[dst+channel]=Math.round((data[src+channel]/255*sa+backdrop[dst+channel]/255*da*(1-sa))/oa*255);
      backdrop[dst+3]=Math.round(oa*255);
    }
    return {data:backdrop,width:outWidth,height:outHeight,offset:{x:-pad,y:-pad}};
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
  function rasterizeLayerEffects(input){
    const {width,height,effects}=input||{};
    if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||!input.data||input.data.length!==width*height*4)
      throw new TypeError('Layer pixel buffer dimensions are invalid');
    let data=new Uint8ClampedArray(input.data),outWidth=width,outHeight=height,offset={x:0,y:0};
    const applied=[],unsupported=[],shadows=[];
    if(!effects||effects.disabled===true)return {data,width:outWidth,height:outHeight,offset,applied,unsupported};
    for(const key of Object.keys(effects)){
      if(key==='disabled'||key==='scale')continue;
      const raw=effects[key],items=Array.isArray(raw)?raw:[raw];
      for(let i=0;i<items.length;i++){
        const effect=items[i];
        if(!active(effect))continue;
        if(!SUPPORTED.has(key)){unsupported.push(key+(Array.isArray(raw)?'['+i+']':''));continue;}
        if(key==='dropShadow'){shadows.push(effect);continue;}
        try{applyOverlay(data,outWidth,outHeight,effect,key);if(!applied.includes(key))applied.push(key);}
        catch(error){unsupported.push(key+(Array.isArray(raw)?'['+i+']':'')+': '+String(error.message||error));}
      }
    }
    if(shadows.length){
      try{
        const resolutionScale=finite(input.resolutionScale,1);
        const effectScale=finite(effects.scale,resolutionScale);
        if(!(effectScale>0))throw new Error('dropShadow resolution scale must be positive');
        const result=applyDropShadows(data,outWidth,outHeight,shadows,effectScale,input.globalAngle);
        data=result.data;outWidth=result.width;outHeight=result.height;offset=result.offset;applied.push('dropShadow');
      }catch(error){unsupported.push('dropShadow: '+String(error.message||error));}
    }
    return {data,width:outWidth,height:outHeight,offset,applied,unsupported};
  }
  const api={rasterizeLayerEffects,applyLayerOpacity};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  root.SpineLayerEffects=api;
})(typeof globalThis!=='undefined'?globalThis:this);
