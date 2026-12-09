(function(root){
  'use strict';
  const SUPPORTED=new Set(['gradientOverlay','solidFill','dropShadow','innerShadow','stroke','bevel']);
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
    let hasFinite=false;
    for(let i=0;i<length;i++)if(Number.isFinite(values[i])&&values[i]<1e19){hasFinite=true;break;}
    if(!hasFinite){for(let i=0;i<length;i++)output[i]=1e20;return;}
    let k=0;
    vertices[0]=0;boundaries[0]=-Infinity;boundaries[1]=Infinity;
    for(let q=1;q<length;q++){
      let v=vertices[k];
      let intersection=((values[q]+q*q)-(values[v]+v*v))/(2*q-2*v);
      while(intersection<=boundaries[k]){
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
  function applyInnerShadows(data,width,height,effects,scale,globalAngle){
    const result=new Uint8ClampedArray(data);
    for(const effect of effects){
      const size=unitPixels(effect.size,'innerShadow.size',scale,0);
      const distance=unitPixels(effect.distance,'innerShadow.distance',scale,0);
      const choke=unitPixels(effect.choke,'innerShadow.choke',1,0);
      const localAngle=finite(effect.angle,NaN);
      if(effect.useGlobalLight===true&&!Number.isFinite(globalAngle))
        throw new Error('innerShadow global-light angle is missing; refusing to substitute the local angle');
      const angle=effect.useGlobalLight===true?globalAngle:localAngle;
      const opacity=finite(effect.opacity,1),color=effect.color;
      if(!Number.isFinite(angle)||size<0||size>512||distance<0||distance>512||
        !Number.isFinite(choke)||choke<0||choke>100||opacity<0||opacity>1||
        !color||![color.r,color.g,color.b].every(channel=>Number.isFinite(channel)&&channel>=0&&channel<=255))
        throw new Error('innerShadow requires angle, size/distance within 0..512 px, choke within 0..100, opacity within 0..1 and RGB channels within 0..255');
      if(effect.blendMode&&effect.blendMode!=='normal')throw new Error('innerShadow blend mode '+effect.blendMode+' is not supported');
      if(effect.contour||effect.antialiased===false)throw new Error('innerShadow contour and disabled antialiasing are not supported');
      const length=width*height,inverse=new Float32Array(length);
      for(let i=0;i<length;i++)inverse[i]=1-result[i*4+3]/255;
      const spread=Math.max(0,Math.min(100,choke));
      const grown=spreadAlpha(inverse,width,height,Math.min(512,size*spread/100));
      const blurRadius=Math.max(0,size-size*spread/100),sigma=blurRadius*0.45;
      const blurred=gaussianBlur(grown,width,height,sigma,blurRadius);
      const radians=angle*Math.PI/180,dx=-Math.cos(radians)*distance,dy=Math.sin(radians)*distance;
      const cr=clamp(color.r/255),cg=clamp(color.g/255),cb=clamp(color.b/255);
      for(let y=0;y<height;y++)for(let x=0;x<width;x++){
        const sx=x-dx,sy=y-dy,x0=Math.floor(sx),y0=Math.floor(sy),fx=sx-x0,fy=sy-y0;
        let shadow=0;
        for(const [ox,oy,w] of [[0,0,(1-fx)*(1-fy)],[1,0,fx*(1-fy)],[0,1,(1-fx)*fy],[1,1,fx*fy]]){
          const xx=x0+ox,yy=y0+oy;
          if(w>0&&xx>=0&&yy>=0&&xx<width&&yy<height)shadow+=blurred[yy*width+xx]*w;
        }
        const p=(y*width+x)*4,sa=clamp(shadow*opacity)*result[p+3]/255;
        if(sa<=0)continue;
        result[p]=Math.round(cr*sa*255+result[p]*(1-sa));
        result[p+1]=Math.round(cg*sa*255+result[p+1]*(1-sa));
        result[p+2]=Math.round(cb*sa*255+result[p+2]*(1-sa));
      }
    }
    return {data:result,width,height,offset:{x:0,y:0}};
  }
  function applyDropShadows(data,width,height,effects,scale,globalAngle){
    const specs=[];
    for(const effect of effects){
      const size=unitPixels(effect.size,'dropShadow.size',scale,0);
      const distance=unitPixels(effect.distance,'dropShadow.distance',scale,0);
      const spreadPercent=unitPixels(effect.choke,'dropShadow.spread',1,0);
      const localAngle=finite(effect.angle,NaN);
      if(effect.useGlobalLight===true&&!Number.isFinite(globalAngle))
        throw new Error('dropShadow global-light angle is missing; refusing to substitute the local angle');
      const angle=effect.useGlobalLight===true?globalAngle:localAngle;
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
  function applySolidStroke(data,width,height,effect,scale){
    const size=unitPixels(effect.size,'stroke.size',scale,0);
    const opacity=finite(effect.opacity,1),position=effect.position||'outside',color=effect.color;
    if(!(size>0)||size>512)throw new Error('stroke size must be greater than 0 and at most 512 pixels');
    if(!['inside','center','outside'].includes(position))throw new Error('stroke position '+position+' is not supported');
    if((effect.fillType||'color')!=='color')throw new Error('only solid-color stroke fill is supported');
    if(effect.blendMode&&effect.blendMode!=='normal')throw new Error('stroke blend mode '+effect.blendMode+' is not supported');
    if(!Number.isFinite(opacity)||opacity<0||opacity>1)throw new Error('stroke opacity must be within 0..1');
    if(!color||![color.r,color.g,color.b].every(channel=>Number.isFinite(channel)&&channel>=0&&channel<=255)||
      (color.a!==undefined&&(!Number.isFinite(color.a)||color.a<0||color.a>255)))
      throw new Error('stroke requires RGB channels and optional RGBA alpha within 0..255');
    const colorAlpha=color.a===undefined?1:color.a/255;
    const pad=Math.ceil(position==='inside'?1:position==='center'?size/2+1:size+1);
    const outWidth=width+pad*2,outHeight=height+pad*2;
    if(outWidth*outHeight>25000000)throw new Error('stroke-expanded layer exceeds 25 megapixels');
    const length=outWidth*outHeight,inside=new Uint8Array(length),outside=new Uint8Array(length);
    const expanded=new Uint8ClampedArray(length*4);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const source=(y*width+x)*4,target=((y+pad)*outWidth+x+pad)*4,a=data[source+3];
      expanded.set(data.subarray(source,source+4),target);
      if(a>0)inside[(y+pad)*outWidth+x+pad]=1;
    }
    for(let i=0;i<length;i++)outside[i]=inside[i]?0:1;
    const toSource=distanceTransform2D(inside,outWidth,outHeight);
    const toTransparent=distanceTransform2D(outside,outWidth,outHeight);
    const half=size/2,cr=color.r,cg=color.g,cb=color.b;
    for(let i=0;i<length;i++){
      const sourceAlpha=expanded[i*4+3]/255;
      const dSource=Math.sqrt(toSource[i]),dTransparent=Math.sqrt(toTransparent[i]);
      let coverage=0;
      if(position==='outside'&&sourceAlpha===0)coverage=clamp(size+0.5-dSource);
      else if(position==='inside'&&sourceAlpha>0)coverage=clamp(size+0.5-dTransparent)*sourceAlpha;
      else if(position==='center'){
        if(sourceAlpha===0)coverage=clamp(half+0.5-dSource);
        else coverage=clamp(half+0.5-dTransparent)*sourceAlpha;
      }
      const sa=coverage*opacity*colorAlpha;
      if(sa<=0)continue;
      const p=i*4,da=expanded[p+3]/255,oa=sa+da*(1-sa);
      if(oa<=0)continue;
      expanded[p]=Math.round((cr*sa+expanded[p]*da*(1-sa))/oa);
      expanded[p+1]=Math.round((cg*sa+expanded[p+1]*da*(1-sa))/oa);
      expanded[p+2]=Math.round((cb*sa+expanded[p+2]*da*(1-sa))/oa);
      expanded[p+3]=Math.round(oa*255);
    }
    return {data:expanded,width:outWidth,height:outHeight,offset:{x:-pad,y:-pad}};
  }
  function applySmoothInnerBevel(data,width,height,effect,scale,globalAngle){
    const size=unitPixels(effect.size,'bevel.size',scale,0);
    const angle=effect.useGlobalLight===true?globalAngle:effect.angle;
    const altitude=finite(effect.altitude,30);
    const strength=finite(effect.strength,100)/100;
    const highlightOpacity=finite(effect.highlightOpacity,0.75);
    const shadowOpacity=finite(effect.shadowOpacity,0.75);
    const highlight=effect.highlightColor||{r:255,g:255,b:255};
    const shadow=effect.shadowColor||{r:0,g:0,b:0};
    if(!(size>0)||size>128||!Number.isFinite(angle)||!Number.isFinite(altitude)||altitude<0||altitude>90||
      !Number.isFinite(strength)||strength<0||strength>10||
      !Number.isFinite(highlightOpacity)||highlightOpacity<0||highlightOpacity>1||
      !Number.isFinite(shadowOpacity)||shadowOpacity<0||shadowOpacity>1||
      ![highlight.r,highlight.g,highlight.b,shadow.r,shadow.g,shadow.b].every(v=>Number.isFinite(v)&&v>=0&&v<=255))
      throw new Error('bevel requires valid size, light angle/altitude, strength, opacities and RGB colors');
    if((effect.style||'inner bevel')!=='inner bevel')throw new Error('only inner bevel style is supported');
    if((effect.technique||'smooth')!=='smooth')throw new Error('only smooth bevel technique is supported');
    if(effect.direction&&effect.direction!=='up'&&effect.direction!=='down')throw new Error('unsupported bevel direction');
    if(effect.useTexture||effect.useShape||effect.contour||effect.shapeContour||effect.antialiasGloss)
      throw new Error('bevel texture, custom contours, shape contours and gloss antialiasing are not supported');
    if(effect.blendMode&&effect.blendMode!=='normal')throw new Error('bevel requires normal highlight/shadow blend modes');
    const paddedWidth=width+2,paddedHeight=height+2;
    if(paddedWidth*paddedHeight>25000000)throw new Error('bevel distance field exceeds 25 megapixels');
    const transparent=new Uint8Array(paddedWidth*paddedHeight);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      if(data[(y*width+x)*4+3]>=128)transparent[(y+1)*paddedWidth+x+1]=0;
      else transparent[(y+1)*paddedWidth+x+1]=1;
    }
    const distances=distanceTransform2D(transparent,paddedWidth,paddedHeight);
    const heightField=new Float32Array(width*height);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const p=(y*width+x)*4;
      heightField[y*width+x]=data[p+3]===0?0:clamp((Math.sqrt(distances[(y+1)*paddedWidth+x+1])-0.5)/size);
    }
    const radians=angle*Math.PI/180,alt=altitude*Math.PI/180;
    const lx=Math.cos(radians)*Math.cos(alt),ly=-Math.sin(radians)*Math.cos(alt),lz=Math.sin(alt);
    const output=new Uint8ClampedArray(data);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const p=(y*width+x)*4,alpha=data[p+3]/255;
      if(alpha===0)continue;
      const at=(xx,yy)=>heightField[Math.max(0,Math.min(height-1,yy))*width+Math.max(0,Math.min(width-1,xx))];
      let gx=(at(x+1,y)-at(x-1,y))*0.5,gy=(at(x,y+1)-at(x,y-1))*0.5;
      if(effect.direction==='down'){gx=-gx;gy=-gy;}
      const inv=1/Math.sqrt(gx*gx+gy*gy+1),nx=-gx*inv,ny=-gy*inv,nz=inv;
      const diffuse=nx*lx+ny*ly+nz*lz;
      const hi=clamp(diffuse)*highlightOpacity*strength*alpha;
      const lo=clamp(-diffuse)*shadowOpacity*strength*alpha;
      for(let c=0;c<3;c++){
        const hc=highlight[['r','g','b'][c]],sc=shadow[['r','g','b'][c]];
        const afterHighlight=hc*hi+data[p+c]*(1-hi);
        output[p+c]=Math.round(sc*lo+afterHighlight*(1-lo));
      }
    }
    return {data:output,width,height,offset:{x:0,y:0}};
  }
  function rasterizeLayerEffects(input){
    const {width,height,effects}=input||{};
    if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||!input.data||input.data.length!==width*height*4)
      throw new TypeError('Layer pixel buffer dimensions are invalid');
    let data=new Uint8ClampedArray(input.data),outWidth=width,outHeight=height,offset={x:0,y:0};
    const applied=[],unsupported=[],shadows=[],innerShadows=[],strokes=[],bevels=[],activeEffectKeys=new Set();
    if(!effects||effects.disabled===true)return {data,width:outWidth,height:outHeight,offset,applied,unsupported};
    for(const key of Object.keys(effects)){
      if(key==='disabled'||key==='scale')continue;
      const raw=effects[key],items=Array.isArray(raw)?raw:[raw];
      for(let i=0;i<items.length;i++){
        const effect=items[i];
        if(!active(effect))continue;
        activeEffectKeys.add(key);
        if(!SUPPORTED.has(key)){unsupported.push(key+(Array.isArray(raw)?'['+i+']':''));continue;}
        if(key==='dropShadow'){shadows.push(effect);continue;}
        if(key==='innerShadow'){innerShadows.push(effect);continue;}
        if(key==='stroke'){strokes.push({effect,index:i});continue;}
        if(key==='bevel'){bevels.push({effect,index:i});continue;}
        try{applyOverlay(data,outWidth,outHeight,effect,key);if(!applied.includes(key))applied.push(key);}
        catch(error){unsupported.push(key+(Array.isArray(raw)?'['+i+']':'')+': '+String(error.message||error));}
      }
    }
    if(bevels.length){
      if(activeEffectKeys.size>1||bevels.length>1){
        unsupported.push('bevel: combined Photoshop effect ordering or multiple bevel stacking is not verified');
      }else{
        for(const entry of bevels){
          try{
            const effectScale=finite(effects.scale,finite(input.resolutionScale,1));
            if(!(effectScale>0))throw new Error('bevel resolution scale must be positive');
            const result=applySmoothInnerBevel(data,outWidth,outHeight,entry.effect,effectScale,input.globalAngle);
            data=result.data;applied.push('bevel');
          }catch(error){unsupported.push('bevel: '+String(error.message||error));}
        }
      }
    }
    if(innerShadows.length&&(activeEffectKeys.size>1||innerShadows.length>1)){
      unsupported.push(innerShadows.length>1
        ?'innerShadow: stacking multiple inner shadows is not verified'
        :'innerShadow: combined Photoshop effect ordering is not verified');
      innerShadows.length=0;
    }
    if(strokes.length){
      for(const entry of strokes){
        try{
          const effectScale=finite(effects.scale,finite(input.resolutionScale,1));
          if(!(effectScale>0))throw new Error('stroke resolution scale must be positive');
          const result=applySolidStroke(data,outWidth,outHeight,entry.effect,effectScale);
          data=result.data;outWidth=result.width;outHeight=result.height;
          offset={x:offset.x+result.offset.x,y:offset.y+result.offset.y};
          if(!applied.includes('stroke'))applied.push('stroke');
        }catch(error){unsupported.push('stroke['+entry.index+']: '+String(error.message||error));}
      }
    }
    if(innerShadows.length){
      try{
        const resolutionScale=finite(input.resolutionScale,1);
        const effectScale=finite(effects.scale,resolutionScale);
        if(!(effectScale>0))throw new Error('innerShadow resolution scale must be positive');
        const result=applyInnerShadows(data,outWidth,outHeight,innerShadows,effectScale,input.globalAngle);
        data=result.data;applied.push('innerShadow');
      }catch(error){unsupported.push('innerShadow: '+String(error.message||error));}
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
