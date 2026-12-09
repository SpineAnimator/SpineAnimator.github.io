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
  function effectPixels(value,scale=1){
    if(Number.isFinite(value))return Math.max(0,value*scale);
    if(!value||!Number.isFinite(value.value))return 0;
    const units=String(value.units||'Pixels').toLowerCase();
    if(['pixel','pixels','px','none'].includes(units))return Math.max(0,value.value);
    if(['point','points'].includes(units))return Math.max(0,value.value*96/72);
    throw new Error('unsupported effect measurement unit='+units);
  }
  function blurFloat(source,width,height,radius){
    if(radius<=0)return new Float32Array(source);
    const r=Math.max(1,Math.ceil(radius)),tmp=new Float32Array(source.length),out=new Float32Array(source.length);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      let sum=0,count=0;
      for(let k=-r;k<=r;k++){const xx=x+k;if(xx>=0&&xx<width){sum+=source[y*width+xx];count++;}}
      tmp[y*width+x]=sum/count;
    }
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      let sum=0,count=0;
      for(let k=-r;k<=r;k++){const yy=y+k;if(yy>=0&&yy<height){sum+=tmp[yy*width+x];count++;}}
      out[y*width+x]=sum/count;
    }
    return out;
  }
  function blendValue(base,color,mode){
    const b=base/255,c=color/255;
    if(mode==='multiply')return b*c*255;
    if(mode==='screen')return (1-(1-b)*(1-c))*255;
    if(mode==='darken')return Math.min(b,c)*255;
    if(mode==='lighten')return Math.max(b,c)*255;
    if(mode==='normal'||!mode)return color;
    throw new Error('unsupported blend mode='+mode);
  }
  function compositeEffectColor(data,p,color,alpha,mode){
    const a=clamp(alpha);if(a<=0)return;
    for(let c=0;c<3;c++){
      const channel=['r','g','b'][c],blended=blendValue(data[p+c],color[channel],mode);
      data[p+c]=Math.round(data[p+c]*(1-a)+blended*a);
    }
  }
  function contourValue(contour,value){
    if(!contour||!Array.isArray(contour.curve)||contour.curve.length<2)return clamp(value);
    if(contour.curve.some(p=>p.curved===true))throw Error('curved Photoshop effect contours are unsupported');
    const points=contour.curve.slice().sort((a,b)=>a.x-b.x),x=clamp(value)*255;
    if(x<=points[0].x)return clamp(points[0].y/255);
    if(x>=points[points.length-1].x)return clamp(points[points.length-1].y/255);
    for(let i=0;i<points.length-1;i++){const a=points[i],b=points[i+1];if(x>=a.x&&x<=b.x){const t=(x-a.x)/Math.max(1,b.x-a.x);return clamp((a.y+(b.y-a.y)*t)/255);}}
    return clamp(value);
  }
  function applyInnerShadows(data,width,height,shadows,effectScale,globalAngle){
    for(const effect of shadows){
      const size=effectPixels(effect.size,effectScale),distance=effectPixels(effect.distance,effectScale);
      const choke=effectPixels(effect.choke,effectScale);
      const angle=(effect.useGlobalLight&&Number.isFinite(globalAngle)?globalAngle:finite(effect.angle,120))*Math.PI/180;
      const dx=Math.cos(angle)*distance,dy=-Math.sin(angle)*distance;
      const alpha=new Float32Array(width*height);
      for(let i=0;i<alpha.length;i++)alpha[i]=data[i*4+3]/255;
      const shifted=new Float32Array(alpha.length);
      for(let y=0;y<height;y++)for(let x=0;x<width;x++){
        const sx=x-dx,sy=y-dy,x0=Math.floor(sx),y0=Math.floor(sy),fx=sx-x0,fy=sy-y0;
        const sample=(xx,yy)=>xx<0||yy<0||xx>=width||yy>=height?0:alpha[yy*width+xx];
        shifted[y*width+x]=sample(x0,y0)*(1-fx)*(1-fy)+sample(x0+1,y0)*fx*(1-fy)+sample(x0,y0+1)*(1-fx)*fy+sample(x0+1,y0+1)*fx*fy;
      }
      const blurred=blurFloat(shifted,width,height,Math.max(0.5,size*0.5));
      const color=effect.color||{r:0,g:0,b:0},opacity=clamp(finite(effect.opacity,1)),mode=effect.blendMode||'multiply';
      for(let i=0;i<alpha.length;i++){
        if(alpha[i]<=0)continue;
        const edge=contourValue(effect.contour,clamp((1-blurred[i]+choke/Math.max(1,size+choke))*alpha[i]));
        compositeEffectColor(data,i*4,color,edge*opacity,mode);
      }
    }
  }
  function applyBevel(data,width,height,effect,effectScale,globalAngle){
    const size=effectPixels(effect.size,effectScale);
    if(size<=0)throw new Error('bevel size must be positive');
    if(effect.useTexture===true||effect.useShape===true)throw new Error('bevel texture/shape contours are unsupported');
    if(effect.technique&&effect.technique!=='smooth')throw new Error('bevel technique '+effect.technique+' is unsupported');
    if(effect.style&&!['inner bevel','outer bevel'].includes(effect.style))throw new Error('bevel style '+effect.style+' is unsupported');
    const alpha=new Float32Array(width*height),distance=new Float32Array(width*height);
    for(let i=0;i<alpha.length;i++){alpha[i]=data[i*4+3]/255;distance[i]=alpha[i]>0?1e6:0;}
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const i=y*width+x;if(alpha[i]<=0)continue;
      if(x===0||y===0||x===width-1||y===height-1||alpha[i-1]===0||alpha[i+1]===0||alpha[i-width]===0||alpha[i+width]===0)distance[i]=0.5;
    }
    const diag=Math.SQRT2;
    for(let pass=0;pass<2;pass++){
      const yStart=pass===0?0:height-1,yEnd=pass===0?height:-1,yStep=pass===0?1:-1;
      const xStart=pass===0?0:width-1,xEnd=pass===0?width:-1,xStep=pass===0?1:-1;
      for(let y=yStart;y!==yEnd;y+=yStep)for(let x=xStart;x!==xEnd;x+=xStep){
        const i=y*width+x;if(alpha[i]<=0)continue;
        const neighbors=pass===0?[[-1,0,1],[0,-1,1],[-1,-1,diag],[1,-1,diag]]:[[1,0,1],[0,1,1],[1,1,diag],[-1,1,diag]];
        for(const [ox,oy,cost] of neighbors){const xx=x+ox,yy=y+oy;if(xx>=0&&yy>=0&&xx<width&&yy<height)distance[i]=Math.min(distance[i],distance[yy*width+xx]+cost);}
      }
    }
    const angle=(effect.useGlobalLight&&Number.isFinite(globalAngle)?globalAngle:finite(effect.angle,120))*Math.PI/180;
    const altitude=finite(effect.altitude,30)*Math.PI/180,lx=Math.cos(angle)*Math.cos(altitude),ly=-Math.sin(angle)*Math.cos(altitude),lz=Math.sin(altitude);
    const highlight=effect.highlightColor||{r:255,g:255,b:255},shadow=effect.shadowColor||{r:0,g:0,b:0};
    const direction=effect.direction==='down'?-1:1,style=effect.style||'inner bevel';
    const hOpacity=clamp(finite(effect.highlightOpacity,0.75))*clamp(finite(effect.strength,100)/100);
    const sOpacity=clamp(finite(effect.shadowOpacity,0.75))*clamp(finite(effect.strength,100)/100);
    const hMode=effect.highlightBlendMode||'screen',sMode=effect.shadowBlendMode||'multiply';
    const soften=effectPixels(effect.soften,effectScale),dist=soften?blurFloat(distance,width,height,soften):distance;
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const i=y*width+x;if(alpha[i]<=0||dist[i]>size+soften)continue;
      const left=dist[y*width+Math.max(0,x-1)],right=dist[y*width+Math.min(width-1,x+1)];
      const up=dist[Math.max(0,y-1)*width+x],down=dist[Math.min(height-1,y+1)*width+x];
      let nx=left-right,ny=up-down,nz=1;const length=Math.hypot(nx,ny,nz)||1;
      nx/=length;ny/=length;nz/=length;
      let light=(nx*lx+ny*ly+nz*lz)*direction;if(style==='outer bevel')light=-light;
      const falloff=contourValue(effect.contour,clamp(1-dist[i]/Math.max(1,size+soften))),intensity=Math.abs(light)*falloff,p=i*4;
      if(light>=0)compositeEffectColor(data,p,highlight,intensity*hOpacity,hMode);
      else compositeEffectColor(data,p,shadow,intensity*sOpacity,sMode);
    }
  }
  function flattenVectorPath(path){
    if(!path||path.open!==false||!Array.isArray(path.knots)||path.knots.length<3)throw new Error('invalid or unsupported path geometry');
    const knots=path.knots,points=[],anchor=k=>({x:k.points[2],y:k.points[3]});
    for(let i=0;i<knots.length;i++){
      const a=knots[i],b=knots[(i+1)%knots.length];
      if(!Array.isArray(a.points)||a.points.length!==6||!Array.isArray(b.points)||b.points.length!==6)throw new Error('invalid or unsupported path geometry');
      const p0=anchor(a),p1={x:a.points[4],y:a.points[5]},p2={x:b.points[0],y:b.points[1]},p3=anchor(b);
      const curve=(p0.x-p1.x)**2+(p0.y-p1.y)**2+(p2.x-p3.x)**2+(p2.y-p3.y)**2;
      const steps=Math.max(2,Math.min(32,Math.ceil(Math.sqrt(curve)/2)));
      for(let step=0;step<steps;step++){
        const t=step/steps,u=1-t;
        points.push({x:u*u*u*p0.x+3*u*u*t*p1.x+3*u*t*t*p2.x+t*t*t*p3.x,
          y:u*u*u*p0.y+3*u*u*t*p1.y+3*u*t*t*p2.y+t*t*t*p3.y});
      }
    }
    return points;
  }
  function pointInPath(x,y,points,rule){
    let winding=0,inside=false;
    for(let i=0,j=points.length-1;i<points.length;j=i++){
      const a=points[j],b=points[i];
      if((a.y>y)!==(b.y>y)){const cross=(b.x-a.x)*(y-a.y)/(b.y-a.y)+a.x;if(x<cross)inside=!inside;}
      if(a.y<=y){if(b.y>y&&(b.x-a.x)*(y-a.y)-(x-a.x)*(b.y-a.y)>0)winding++;}
      else if(b.y<=y&&(b.x-a.x)*(y-a.y)-(x-a.x)*(b.y-a.y)<0)winding--;
    }
    return rule==='non-zero'?winding!==0:inside;
  }
  function applyVectorMask(data,width,height,mask,input){
    if(!mask||mask.disable===true)return false;
    if(!Array.isArray(mask.paths)||!mask.paths.length)throw new Error('invalid or unsupported path geometry');
    const feather=finite(input.vectorMaskFeather,finite(mask.vectorMaskFeather,0));if(feather>0)throw new Error('vector-mask feather is unsupported');
    const polygons=mask.paths.map(flattenVectorPath),offset=input.vectorMaskOffset||{x:0,y:0};
    const density=clamp(finite(input.vectorMaskDensity,finite(mask.vectorMaskDensity,1)));
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      let covered=mask.fillStartsWithAllPixels===true;
      for(let p=0;p<mask.paths.length;p++){
        const path=mask.paths[p],inside=pointInPath(x+0.5-(offset.x||0),y+0.5-(offset.y||0),polygons[p],path.fillRule);
        const op=path.operation||'combine';
        if(op==='subtract')covered=covered&&!inside;
        else if(op==='intersect')covered=covered&&inside;
        else if(op==='exclude')covered=covered!==inside;
        else if(op==='combine')covered=covered||inside;
        else throw new Error('unsupported vector-mask path operation='+op);
      }
      if(mask.invert===true)covered=!covered;
      const i=(y*width+x)*4;
      data[i+3]=Math.round(data[i+3]*(1-density+density*(covered?1:0)));
    }
    return true;
  }
  function rasterizeLayerEffects(input){
    const {width,height,effects}=input||{};
    if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||!input.data||input.data.length!==width*height*4)
      throw new TypeError('Layer pixel buffer dimensions are invalid');
    let data=new Uint8ClampedArray(input.data),outWidth=width,outHeight=height,offset={x:0,y:0};
    const applied=[],unsupported=[],dropShadows=[],innerShadows=[],bevels=[];
    if(effects&&effects.disabled!==true){
      for(const key of Object.keys(effects)){
        if(key==='disabled'||key==='scale')continue;
        const raw=effects[key],items=Array.isArray(raw)?raw:[raw];
        for(let i=0;i<items.length;i++){
          const effect=items[i];if(!active(effect))continue;
          if(!SUPPORTED.has(key)){unsupported.push(key+(Array.isArray(raw)?'['+i+']':''));continue;}
          if(key==='dropShadow'){dropShadows.push(effect);continue;}
          if(key==='innerShadow'){innerShadows.push(effect);continue;}
          if(key==='bevel'){bevels.push(effect);continue;}
          try{applyOverlay(data,outWidth,outHeight,effect,key);if(!applied.includes(key))applied.push(key);}
          catch(error){unsupported.push(key+(Array.isArray(raw)?'['+i+']':'')+': '+String(error.message||error));}
        }
      }
      const resolutionScale=finite(input.resolutionScale,1),effectScale=finite(effects.scale,resolutionScale);
      if(!(effectScale>0)){
        if(dropShadows.length)unsupported.push('dropShadow: resolution scale must be positive');
        if(innerShadows.length)unsupported.push('innerShadow: resolution scale must be positive');
        if(bevels.length)unsupported.push('bevel: resolution scale must be positive');
      }else{
        if(dropShadows.length)try{
          const result=applyDropShadows(data,outWidth,outHeight,dropShadows,effectScale,input.globalAngle);
          data=result.data;outWidth=result.width;outHeight=result.height;offset=result.offset;applied.push('dropShadow');
        }catch(error){unsupported.push('dropShadow: '+String(error.message||error));}
        if(innerShadows.length)try{applyInnerShadows(data,outWidth,outHeight,innerShadows,effectScale,input.globalAngle);applied.push('innerShadow');}
          catch(error){unsupported.push('innerShadow: '+String(error.message||error));}
        for(const bevel of bevels)try{applyBevel(data,outWidth,outHeight,bevel,effectScale,input.globalAngle);if(!applied.includes('bevel'))applied.push('bevel');}
          catch(error){unsupported.push('bevel: '+String(error.message||error));}
      }
    }
    if(input.vectorMask&&input.vectorMask.disable!==true){
      try{if(applyVectorMask(data,outWidth,outHeight,input.vectorMask,input))applied.push('vectorMask');}
      catch(error){unsupported.push('vectorMask: '+String(error.message||error));}
    }
    return {data,width:outWidth,height:outHeight,offset,applied,unsupported};
  }
  const api={rasterizeLayerEffects,applyLayerOpacity};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  root.SpineLayerEffects=api;
})(typeof globalThis!=='undefined'?globalThis:this);
