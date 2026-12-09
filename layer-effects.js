(function(root){
  'use strict';
  const SUPPORTED=new Set(['gradientOverlay','solidFill','dropShadow','innerShadow','bevel']);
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
  function gaussianBlur(mask,width,height,sigma,truncateRadius){
    if(!(sigma>0)||!(truncateRadius>0))return new Float32Array(mask);
    const radius=Math.round(truncateRadius);
    if(radius>512)throw new Error('dropShadow blur exceeds 512 pixels');
    const taps=radius*2+1,work=width*height*taps*2;
    if(work>200000000)throw new Error('dropShadow Gaussian blur exceeds the 200 million sample work budget');
    const weights=new Float64Array(taps);
    let weightSum=0;
    for(let i=-radius;i<=radius;i++){
      const weight=Math.exp(-(i*i)/(2*sigma*sigma));
      weights[i+radius]=weight;weightSum+=weight;
    }
    for(let i=0;i<taps;i++)weights[i]/=weightSum;
    const horizontal=new Float32Array(mask.length),out=new Float32Array(mask.length);
    for(let y=0;y<height;y++){
      const row=y*width;
      for(let x=0;x<width;x++){
        let sum=0;
        for(let k=-radius;k<=radius;k++){
          const xx=x+k;
          if(xx>=0&&xx<width)sum+=mask[row+xx]*weights[k+radius];
        }
        horizontal[row+x]=sum;
      }
    }
    for(let y=0;y<height;y++){
      const row=y*width;
      for(let x=0;x<width;x++){
        let sum=0;
        for(let k=-radius;k<=radius;k++){
          const yy=y+k;
          if(yy>=0&&yy<height)sum+=horizontal[yy*width+x]*weights[k+radius];
        }
        out[row+x]=sum;
      }
    }
    return out;
  }
  function distanceTransform1D(values,length,output,vertices,boundaries){
    let first=-1;
    for(let i=0;i<length;i++)if(Number.isFinite(values[i])&&values[i]<1e19){first=i;break;}
    if(first<0){for(let i=0;i<length;i++)output[i]=1e20;return;}
    let k=0;
    vertices[0]=first;boundaries[0]=-Infinity;boundaries[1]=Infinity;
    for(let q=first+1;q<length;q++){
      if(!Number.isFinite(values[q])||values[q]>=1e19)continue;
      let v=vertices[k];
      let intersection=((values[q]+q*q)-(values[v]+v*v))/(2*q-2*v);
      while(k>0&&intersection<=boundaries[k]){
        k--;v=vertices[k];
        intersection=((values[q]+q*q)-(values[v]+v*v))/(2*q-2*v);
      }
      k++;vertices[k]=q;boundaries[k]=intersection;boundaries[k+1]=Infinity;
    }
    k=0;
    for(let q=0;q<length;q++){
      while(boundaries[k+1]<q)k++;
      const delta=q-vertices[k];
      output[q]=values[vertices[k]]+delta*delta;
    }
  }
  function distanceTransform2D(inside,width,height){
    const length=inside.length,maximum=Math.max(width,height),infinity=1e20;
    const horizontal=new Float32Array(length),distances=new Float32Array(length);
    const values=new Float32Array(maximum),output=new Float32Array(maximum);
    const vertices=new Int32Array(maximum),boundaries=new Float64Array(maximum+1);
    for(let y=0;y<height;y++){
      const row=y*width;
      for(let x=0;x<width;x++)values[x]=inside[row+x]?0:infinity;
      distanceTransform1D(values,width,output,vertices,boundaries);
      for(let x=0;x<width;x++)horizontal[row+x]=output[x];
    }
    for(let x=0;x<width;x++){
      for(let y=0;y<height;y++)values[y]=horizontal[y*width+x];
      distanceTransform1D(values,height,output,vertices,boundaries);
      for(let y=0;y<height;y++)distances[y*width+x]=output[y];
    }
    return distances;
  }
  function spreadAlpha(mask,width,height,amount){
    if(!(amount>0))return new Float32Array(mask);
    if(amount>512)throw new Error('dropShadow spread exceeds 512 pixels');
    const boosted=new Float32Array(mask.length),unique=new Set();
    for(let i=0;i<mask.length;i++){
      const value=Math.min(1,mask[i]*128);
      boosted[i]=value;
      if(value>0)unique.add(value);
    }
    if(!unique.size)return new Float32Array(mask);
    const sorted=Array.from(unique).sort((a,b)=>a-b);
    const budget=Math.min(16,Math.max(8,Math.floor((1<<24)/Math.max(mask.length,1))));
    let levels=sorted;
    if(levels.length>budget){
      const selected=[];
      for(let i=0;i<budget;i++){
        const position=i*(levels.length-1)/(budget-1);
        selected.push(levels[Math.ceil(position)]);
      }
      levels=Array.from(new Set(selected));
    }
    if(mask.length*levels.length*2>200000000)
      throw new Error('dropShadow spread exceeds the 200 million sample work budget');
    const grown=new Float32Array(mask.length);
    let below=0;
    for(const level of levels){
      const inside=new Uint8Array(mask.length);
      let insideCount=0;
      for(let i=0;i<mask.length;i++){
        if(boosted[i]>=level){inside[i]=1;insideCount++;}
      }
      if(!insideCount)break;
      if(insideCount===mask.length){
        const contribution=level-below;
        for(let i=0;i<grown.length;i++)grown[i]+=contribution;
      }else{
        const squared=distanceTransform2D(inside,width,height);
        const contribution=level-below;
        for(let i=0;i<grown.length;i++){
          const coverage=Math.max(0,Math.min(1,amount+1-Math.sqrt(squared[i])));
          grown[i]+=contribution*coverage;
        }
      }
      below=level;
    }
    const result=new Float32Array(mask.length);
    for(let i=0;i<result.length;i++)result[i]=Math.max(mask[i],grown[i]);
    return result;
  }
  function applyDropShadows(data,width,height,effects,scale,globalAngle){
    const specs=[];
    for(const effect of effects){
      const size=unitPixels(effect.size,'dropShadow.size',scale,0);
      const distance=unitPixels(effect.distance,'dropShadow.distance',scale,0);
      const spreadPercent=unitPixels(effect.choke,'dropShadow.spread',1,0);
      const localAngle=finite(effect.angle,NaN);
      const angle=effect.useGlobalLight===true&&Number.isFinite(globalAngle)?globalAngle:localAngle;
      const opacity=finite(effect.opacity,1),color=effect.color;
      if(!Number.isFinite(angle)||size<0||distance<0||!Number.isFinite(spreadPercent)||opacity<0||opacity>1||
        !color||![color.r,color.g,color.b].every(Number.isFinite))
        throw new Error('dropShadow requires a valid angle, pixel size/distance, 0..1 opacity and RGB color');
      if(effect.blendMode&&effect.blendMode!=='normal')throw new Error('dropShadow blend mode '+effect.blendMode+' is not supported');
      const spread=Math.max(0,Math.min(100,spreadPercent));
      const grow=size*spread/100;
      const blurRadius=size-grow;
      const sigma=blurRadius*0.45;
      const radians=angle*Math.PI/180;
      specs.push({
        size,distance,spread,grow,blurRadius,sigma,
        dx:-Math.cos(radians)*distance,dy:Math.sin(radians)*distance,
        opacity,color
      });
    }
    const reach=Math.max(0,...specs.map(s=>Math.abs(s.dx)+Math.abs(s.dy)+s.size));
    const pad=Math.ceil(reach+2),outWidth=width+pad*2,outHeight=height+pad*2;
    if(pad>1024)throw new Error('dropShadow expansion exceeds 1024 pixels');
    if(outWidth*outHeight>25000000)throw new Error('dropShadow-expanded layer exceeds 25 megapixels');
    const backdrop=new Uint8ClampedArray(outWidth*outHeight*4);
    for(const spec of specs){
      const alpha=new Float32Array(outWidth*outHeight);
      for(let y=0;y<height;y++)for(let x=0;x<width;x++)alpha[(y+pad)*outWidth+x+pad]=data[(y*width+x)*4+3]/255;
      const spread=spreadAlpha(alpha,outWidth,outHeight,spec.grow);
      const blurred=gaussianBlur(spread,outWidth,outHeight,spec.sigma,spec.blurRadius);
      const shifted=new Float32Array(outWidth*outHeight);
      for(let y=0;y<outHeight;y++)for(let x=0;x<outWidth;x++){
        const a=blurred[y*outWidth+x];
        if(a<=0)continue;
        const tx=x+spec.dx,ty=y+spec.dy,x0=Math.floor(tx),y0=Math.floor(ty),fx=tx-x0,fy=ty-y0;
        for(const [ox,oy,w] of [[0,0,(1-fx)*(1-fy)],[1,0,fx*(1-fy)],[0,1,(1-fx)*fy],[1,1,fx*fy]]){
          if(w<=0)continue;
          const xx=x0+ox,yy=y0+oy;if(xx<0||yy<0||xx>=outWidth||yy>=outHeight)continue;
          shifted[yy*outWidth+xx]+=a*w;
        }
      }
      const cr=clamp(spec.color.r/255),cg=clamp(spec.color.g/255),cb=clamp(spec.color.b/255);
      for(let i=0;i<shifted.length;i++){
        const sa=clamp(shifted[i]*spec.opacity);
        if(sa<=0)continue;
        const p=i*4,da=backdrop[p+3]/255,oa=sa+da*(1-sa);
        if(oa<=0)continue;
        backdrop[p]=Math.round((cr*sa+backdrop[p]/255*da*(1-sa))/oa*255);
        backdrop[p+1]=Math.round((cg*sa+backdrop[p+1]/255*da*(1-sa))/oa*255);
        backdrop[p+2]=Math.round((cb*sa+backdrop[p+2]/255*da*(1-sa))/oa*255);
        backdrop[p+3]=Math.round(oa*255);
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

  function sampleBilinear(values,width,height,x,y){
    const x0=Math.floor(x),y0=Math.floor(y),fx=x-x0,fy=y-y0;
    const at=(xx,yy)=>xx<0||yy<0||xx>=width||yy>=height?0:values[yy*width+xx];
    return at(x0,y0)*(1-fx)*(1-fy)+at(x0+1,y0)*fx*(1-fy)+at(x0,y0+1)*(1-fx)*fy+at(x0+1,y0+1)*fx*fy;
  }
  function applyInnerShadows(data,width,height,effects,scale,globalAngle){
    for(const effect of effects){
      const size=unitPixels(effect.size,'innerShadow.size',scale,0);
      const distance=unitPixels(effect.distance,'innerShadow.distance',scale,0);
      const choke=unitPixels(effect.choke,'innerShadow.choke',1,0);
      const angle=effect.useGlobalLight===true&&Number.isFinite(globalAngle)?globalAngle:finite(effect.angle,NaN);
      const opacity=finite(effect.opacity,1),color=effect.color;
      if(!Number.isFinite(angle)||size<0||distance<0||choke<0||opacity<0||opacity>1||
        !color||![color.r,color.g,color.b].every(Number.isFinite))
        throw new Error('innerShadow requires valid angle, pixel size/distance, choke, 0..1 opacity and RGB color');
      if(effect.blendMode&&effect.blendMode!=='normal')throw new Error('innerShadow blend mode '+effect.blendMode+' is not supported');
      if(size>512||distance>512||choke>100)throw new Error('innerShadow parameters exceed supported bounds');
      const alpha=new Float32Array(width*height);
      for(let i=0;i<alpha.length;i++)alpha[i]=data[i*4+3]/255;
      const outside=new Float32Array(alpha.length);
      let hasTransparentPixel=false;
      for(let i=0;i<alpha.length;i++){outside[i]=1-alpha[i];if(alpha[i]<0.999)hasTransparentPixel=true;}
      if(!hasTransparentPixel)throw new Error('innerShadow needs transparent exterior pixels to define the layer boundary');
      const spread=choke>0?spreadAlpha(outside,width,height,choke):outside;
      const blurred=gaussianBlur(spread,width,height,size*0.45,Math.ceil(size*2.5));
      const radians=angle*Math.PI/180,dx=-Math.cos(radians)*distance,dy=Math.sin(radians)*distance;
      const cr=clamp(color.r/255),cg=clamp(color.g/255),cb=clamp(color.b/255);
      for(let y=0;y<height;y++)for(let x=0;x<width;x++){
        const i=y*width+x,p=i*4,a=alpha[i];
        if(a<=0)continue;
        const shadow=clamp(sampleBilinear(blurred,width,height,x-dx,y-dy)*opacity*a);
        if(shadow<=0)continue;
        const blend=(base,ink)=>base*(1-shadow)+ink*shadow;
        data[p]=Math.round(blend(data[p]/255,cr)*255);
        data[p+1]=Math.round(blend(data[p+1]/255,cg)*255);
        data[p+2]=Math.round(blend(data[p+2]/255,cb)*255);
      }
    }
  }
  function applySmoothInnerBevel(data,width,height,effect,scale,globalAngle){
    const style=effect.style||'inner bevel',technique=effect.technique||'smooth',direction=effect.direction||'up';
    if(style!=='inner bevel'||technique!=='smooth'||!['up','down'].includes(direction))
      throw new Error('only smooth inner bevel with up/down direction is supported');
    const size=unitPixels(effect.size,'bevel.size',scale,0);
    const soften=unitPixels(effect.soften,'bevel.soften',scale,0);
    const angle=effect.useGlobalLight===true&&Number.isFinite(globalAngle)?globalAngle:finite(effect.angle,NaN);
    const altitude=finite(effect.altitude,NaN),strength=finite(effect.strength,100);
    const hiOpacity=finite(effect.highlightOpacity,1),shOpacity=finite(effect.shadowOpacity,1);
    const hi=effect.highlightColor,sh=effect.shadowColor;
    if(!(size>0)||size>512||soften<0||soften>128||!Number.isFinite(angle)||!Number.isFinite(altitude)||
      altitude<0||altitude>90||strength<0||strength>1000||hiOpacity<0||hiOpacity>1||shOpacity<0||shOpacity>1||
      !hi||!sh||![hi.r,hi.g,hi.b,sh.r,sh.g,sh.b].every(Number.isFinite))
      throw new Error('bevel requires valid smooth inner bevel geometry, light and RGB colors');
    const hiMode=effect.highlightBlendMode||'screen',shMode=effect.shadowBlendMode||'multiply';
    if(!['normal','screen'].includes(hiMode)||!['normal','multiply'].includes(shMode))
      throw new Error('bevel blend modes must be screen/normal for highlight and multiply/normal for shadow');
    const outside=new Uint8Array(width*height),alpha=new Float32Array(width*height);
    let hasExterior=false;
    for(let i=0;i<outside.length;i++){alpha[i]=data[i*4+3]/255;outside[i]=alpha[i]<0.5?1:0;if(outside[i])hasExterior=true;}
    if(!hasExterior)throw new Error('bevel needs transparent exterior pixels to define the layer boundary');
    const distanceMap=distanceTransform2D(outside,width,height);
    const lightAngle=angle*Math.PI/180,alt=altitude*Math.PI/180;
    let lx=Math.cos(lightAngle)*Math.cos(alt),ly=-Math.sin(lightAngle)*Math.cos(alt),lz=Math.sin(alt);
    if(direction==='down'){lx=-lx;ly=-ly;lz=-lz;}
    const blur=soften>0?gaussianBlur(Float32Array.from(distanceMap,v=>Math.sqrt(v)),width,height,soften*0.45,Math.ceil(soften*2.5)):null;
    const hiColor=[hi.r,hi.g,hi.b],shColor=[sh.r,sh.g,sh.b];
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const i=y*width+x,p=i*4;if(alpha[i]<=0||!inside[i])continue;
      const d=blur?blur[i]:Math.sqrt(distanceMap[i]);
      if(d>size+soften)continue;
      const gx=(Math.sqrt(distanceMap[y*width+Math.min(width-1,x+1)])-Math.sqrt(distanceMap[y*width+Math.max(0,x-1)]))*0.5;
      const gy=(Math.sqrt(distanceMap[Math.min(height-1,y+1)*width+x])-Math.sqrt(distanceMap[Math.max(0,y-1)*width+x]))*0.5;
      const gl=Math.hypot(gx,gy)||1,nx=gx/gl,ny=gy/gl;
      const slope=clamp(1-d/Math.max(size,1),0,1)*Math.min(1,strength/100);
      const nz=Math.sqrt(Math.max(0,1-slope*slope));
      const dot=nx*lx*slope+ny*ly*slope+nz*lz;
      const h=clamp(Math.max(0,dot)*hiOpacity*alpha[i]);
      const s=clamp(Math.max(0,-dot)*shOpacity*alpha[i]);
      for(let c=0;c<3;c++){
        let base=data[p+c]/255;
        if(h>0){const color=hiColor[c]/255;const mixed=hiMode==='screen'?1-(1-base)*(1-color):color;base=base*(1-h)+mixed*h;}
        if(s>0){const color=shColor[c]/255;const mixed=shMode==='multiply'?base*color:color;base=base*(1-s)+mixed*s;}
        data[p+c]=Math.round(clamp(base)*255);
      }
    }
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
    const applied=[],unsupported=[],shadows=[],innerShadows=[],bevels=[];
    if(!effects||effects.disabled===true)return {data,width:outWidth,height:outHeight,offset,applied,unsupported};
    for(const key of Object.keys(effects)){
      if(key==='disabled'||key==='scale')continue;
      const raw=effects[key],items=Array.isArray(raw)?raw:[raw];
      for(let i=0;i<items.length;i++){
        const effect=items[i];
        if(!active(effect))continue;
        if(!SUPPORTED.has(key)){unsupported.push(key+(Array.isArray(raw)?'['+i+']':''));continue;}
        if(key==='dropShadow'){shadows.push(effect);continue;}
        if(key==='innerShadow'){innerShadows.push(effect);continue;}
        if(key==='bevel'){bevels.push(effect);continue;}
        try{applyOverlay(data,outWidth,outHeight,effect,key);if(!applied.includes(key))applied.push(key);}
        catch(error){unsupported.push(key+(Array.isArray(raw)?'['+i+']':'')+': '+String(error.message||error));}
      }
    }
    if(innerShadows.length){
      try{
        const resolutionScale=finite(input.resolutionScale,1),effectScale=finite(effects.scale,resolutionScale);
        if(!(effectScale>0))throw new Error('innerShadow resolution scale must be positive');
        applyInnerShadows(data,outWidth,outHeight,innerShadows,effectScale,input.globalAngle);applied.push('innerShadow');
      }catch(error){unsupported.push('innerShadow: '+String(error.message||error));}
    }
    if(bevels.length){
      try{
        if(bevels.length!==1)throw new Error('multiple bevel instances are not supported');
        const resolutionScale=finite(input.resolutionScale,1),effectScale=finite(effects.scale,resolutionScale);
        if(!(effectScale>0))throw new Error('bevel resolution scale must be positive');
        applySmoothInnerBevel(data,outWidth,outHeight,bevels[0],effectScale,input.globalAngle);applied.push('bevel');
      }catch(error){unsupported.push('bevel: '+String(error.message||error));}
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
