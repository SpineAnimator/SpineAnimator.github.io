(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const API = {
    studio: 'https://spine-studio.spine-animator-f8692224.workers.dev',
    planner: 'https://spine-plan-api.spine-animator-f8692224.workers.dev',
    exporter: 'https://spine-generator.spine-animator-f8692224.workers.dev'
  };
  const state = { file:null, kind:null, psd:null, layers:[], selected:new Set(), composite:null, prepared:false, busy:false, timer:null, objectUrl:null };
  let contourModelPromise=null;
  const messages = [
    ['PSD PREPARE','Reading the document structure and source canvas.'],
    ['LAYER SCAN','Inspecting visibility, groups and layer bounds.'],
    ['PIXEL CHECK','Checking transparency and attachment boundaries.'],
    ['SOURCE MAP','Mapping layer names and draw order for Spine.'],
    ['AI HANDOFF','Preparing a private request for the animation agents.']
  ];
  function status(id,text,kind=''){const el=$(id);el.textContent=text;el.className='status'+(kind?' '+kind:'');}
  function setBusy(on,kind='PSD'){
    state.busy=on;
    $('processingOverlay').classList.toggle('show',on);
    $('leftProgress').classList.toggle('show',on);
    $('prepare').disabled=on||!state.file;
    $('animate').disabled=on||!state.prepared;
    $('processingTitle').textContent=kind==='PNG'?'AI CONTOUR PREPARE':'PSD PREPARE';
    if(state.timer)clearInterval(state.timer);
    if(on){let i=0;const paint=()=>{$('processingTitle').textContent=messages[i%messages.length][0];$('processingSub').textContent=messages[i%messages.length][1];i++;};paint();state.timer=setInterval(paint,1250);}
  }
  function bytesLabel(n){if(n<1024)return n+' B';if(n<1048576)return (n/1024).toFixed(1)+' KB';return (n/1048576).toFixed(2)+' MB';}
  function pixelDataToRgba8(data,width,height,sourceLabel='unknown PSD image source'){
    const expectedLength=width*height*4;
    if(!Number.isSafeInteger(expectedLength)||expectedLength<4||data?.length!==expectedLength){
      const diagnostic={source:sourceLabel,width,height,dataType:data?.constructor?.name||typeof data,
        dataLength:data?.length??null,expectedLength,bytesPerElement:data?.BYTES_PER_ELEMENT||null};
      window.__saPsdImageDataSourceFailure=diagnostic;
      throw Error('PSD pixel buffer does not match RGBA geometry: '+JSON.stringify(diagnostic));
    }
    if(data instanceof Uint8ClampedArray)return data;
    const rgba=new Uint8ClampedArray(expectedLength);
    if(data instanceof Uint8Array){
      rgba.set(data);
      return rgba;
    }
    if(data instanceof Uint16Array){
      // ag-psd stores 16-bit RGBA samples in 0..65535; match its canvas conversion.
      for(let i=0;i<expectedLength;i++)rgba[i]=data[i]>>>8;
      return rgba;
    }
    if(data instanceof Float32Array){
      // ag-psd stores 32-bit RGB in linear 0..1 and alpha in linear 0..1.
      for(let i=0;i<expectedLength;i+=4){
        for(let channel=0;channel<3;channel++){
          const linear=Math.max(0,Math.min(1,Number.isFinite(data[i+channel])?data[i+channel]:0));
          rgba[i+channel]=Math.round(Math.pow(linear,1/2.2)*255);
        }
        const alpha=Math.max(0,Math.min(1,Number.isFinite(data[i+3])?data[i+3]:0));
        rgba[i+3]=Math.round(alpha*255);
      }
      return rgba;
    }
    const diagnostic={source:sourceLabel,width,height,dataType:data?.constructor?.name||typeof data,
      dataLength:data.length,expectedLength,bytesPerElement:data.BYTES_PER_ELEMENT||null};
    window.__saPsdImageDataSourceFailure=diagnostic;
    throw Error('Unsupported PSD pixel buffer semantics: '+JSON.stringify(diagnostic));
  }
  function pixelDataSemantics(data){
    if(data instanceof Float32Array)return 'float32-linear-rgb-alpha-0..1';
    if(data instanceof Uint16Array)return 'uint16-rgba-0..65535';
    if(data instanceof Uint8ClampedArray)return 'uint8clamped-rgba-0..255';
    if(data instanceof Uint8Array)return 'uint8-rgba-0..255';
    return data?.constructor?.name||'unknown';
  }
  function canvasOf(value,sourceLabel='unknown PSD image source'){
    if(!value)return null;
    if(value instanceof HTMLCanvasElement)return value;
    const image=value.imageData||value;
    if(image instanceof ImageData){const c=document.createElement('canvas');c.width=image.width;c.height=image.height;c.getContext('2d').putImageData(image,0,0);return c;}
    if(image.data&&Number.isFinite(image.width)&&Number.isFinite(image.height)){
      const width=image.width,height=image.height,data=image.data;
      const rgba=pixelDataToRgba8(data,width,height,sourceLabel);
      const c=document.createElement('canvas');c.width=width;c.height=height;
      c.getContext('2d').putImageData(new ImageData(rgba,width,height),0,0);return c;
    }
    if(image.canvas instanceof HTMLCanvasElement)return image.canvas;
    return null;
  }
  function canvasFromImage(file){return new Promise((resolve,reject)=>{const url=URL.createObjectURL(file),img=new Image();img.onload=()=>{URL.revokeObjectURL(url);const c=document.createElement('canvas');c.width=img.naturalWidth;c.height=img.naturalHeight;c.getContext('2d').drawImage(img,0,0);resolve(c);};img.onerror=()=>{URL.revokeObjectURL(url);reject(Error('Could not decode PNG image'));};img.src=url;});}
  function alphaBounds(canvas){
    const {width:w,height:h}=canvas,ctx=canvas.getContext('2d',{willReadFrequently:true}),d=ctx.getImageData(0,0,w,h).data;
    let x0=w,y0=h,x1=-1,y1=-1;
    for(let y=0;y<h;y++)for(let x=0;x<w;x++)if(d[(y*w+x)*4+3]>0){if(x<x0)x0=x;if(y<y0)y0=y;if(x>x1)x1=x;if(y>y1)y1=y;}
    if(x1<0)return{x:0,y:0,width:w,height:h};
    return{x:x0,y:y0,width:x1-x0+1,height:y1-y0+1};
  }
  function applyOpacity(source,opacity){
    if(!Number.isFinite(opacity)||opacity<0||opacity>1)throw Error('PSD layer opacity must resolve to 0..1.');
    if(opacity===1)return source;
    const rasterizer=window.SpineLayerEffects;
    if(!rasterizer?.applyLayerOpacity)throw Error('PSD layer-opacity rasterizer failed to load.');
    const pixels=source.getContext('2d',{willReadFrequently:true}).getImageData(0,0,source.width,source.height);
    const data=rasterizer.applyLayerOpacity(pixels.data,source.width,source.height,opacity*255);
    const out=document.createElement('canvas');out.width=source.width;out.height=source.height;
    out.getContext('2d').putImageData(new ImageData(data,source.width,source.height),0,0);
    return out;
  }
  function makeAttachment(source,scale,padding,trim){
    const bounds=trim?alphaBounds(source):{x:0,y:0,width:source.width,height:source.height};
    const pad=Math.max(0,Math.round(padding*scale)),w=Math.max(1,Math.round(bounds.width*scale)+pad*2),h=Math.max(1,Math.round(bounds.height*scale)+pad*2);
    if(w*h>25000000)throw Error('A layer exceeds the 25-megapixel attachment limit.');
    const out=document.createElement('canvas');out.width=w;out.height=h;
    out.getContext('2d').drawImage(source,bounds.x,bounds.y,bounds.width,bounds.height,pad,pad,Math.round(bounds.width*scale),Math.round(bounds.height*scale));
    return{canvas:out,offset:{x:bounds.x,y:bounds.y},bounds:{width:w,height:h}};
  }
  function parsePsdHeader(buffer){
    const view=new DataView(buffer);
    if(buffer.byteLength<26)return{byteLength:buffer.byteLength,headerComplete:false};
    const version=view.getUint16(4,false);
    let signedLayerCount=null;
    if(version===1){
      try{
        let offset=26;
        const colorModeLength=view.getUint32(offset,false);offset+=4+colorModeLength;
        const imageResourcesLength=view.getUint32(offset,false);offset+=4+imageResourcesLength;
        const layerMaskLength=view.getUint32(offset,false);offset+=4;
        if(layerMaskLength>=4&&offset+6<=buffer.byteLength){
          const layerInfoLength=view.getUint32(offset,false);offset+=4;
          if(layerInfoLength>=2&&offset+2<=buffer.byteLength)signedLayerCount=view.getInt16(offset,false);
        }
      }catch{}
    }
    return{
      byteLength:buffer.byteLength,version,
      channels:view.getUint16(12,false),height:view.getUint32(14,false),
      width:view.getUint32(18,false),bitsPerChannel:view.getUint16(22,false),
      colorMode:view.getUint16(24,false),signedLayerCount,
      globalAlphaFlag:signedLayerCount!==null?signedLayerCount<0:null,
      colorModeName:({0:'bitmap',1:'grayscale',2:'indexed',3:'RGB',4:'CMYK',7:'multichannel',8:'duotone',9:'Lab'})[view.getUint16(24,false)]||'unknown'
    };
  }
  function readPsdWithImageDataAudit(parser,buffer){
    const NativeImageData=window.ImageData;
    let constructorFailure=null;
    const auditedImageData=new Proxy(NativeImageData,{construct(target,args){
      const data=args[0],width=args[1],height=args[2];
      const trace=()=>((new Error('ImageData construction trace')).stack||'').split('\n').slice(1,9);
      if(ArrayBuffer.isView(data)&&Number.isInteger(width)&&width>0){
        const rowLength=width*4;
        const inferredHeight=args.length<3?data.length/rowLength:height;
        const expectedLength=Number.isInteger(height)?width*height*4:null;
        const invalid=args.length<3
          ? data.length%rowLength!==0
          : !Number.isInteger(height)||height<1||data.length!==expectedLength;
        if(invalid){
          constructorFailure={
            dataType:data.constructor?.name||'TypedArray',
            dataLength:data.length,width,
            height:Number.isInteger(height)?height:null,
            inferredHeight:Number.isInteger(inferredHeight)?inferredHeight:null,
            expectedLength,rowLength,remainder:data.length%rowLength,
            byteLength:data.byteLength,bytesPerElement:data.BYTES_PER_ELEMENT||null,
            overload:args.length<3?'data+width':'data+width+height',
            stack:trace()
          };
        }
      }
      try{return Reflect.construct(target,args,target);}
      catch(error){
        if(!constructorFailure){
          constructorFailure={
            dataType:ArrayBuffer.isView(data)?data.constructor?.name||'TypedArray':typeof data,
            dataLength:ArrayBuffer.isView(data)?data.length:null,
            width:Number.isInteger(width)?width:null,
            height:Number.isInteger(height)?height:null,
            byteLength:ArrayBuffer.isView(data)?data.byteLength:null,
            bytesPerElement:ArrayBuffer.isView(data)?data.BYTES_PER_ELEMENT||null:null,
            overload:args.length<3?'data+width':'data+width+height',
            constructorError:String(error?.message||error),stack:trace()
          };
        }else constructorFailure.constructorError=String(error?.message||error);
        throw error;
      }
    }});
    try{
      window.ImageData=auditedImageData;
      return parser.readPsd(buffer,{skipThumbnail:true,useImageData:true});
    }catch(error){
      const header=parsePsdHeader(buffer);
      if(constructorFailure){
        window.__saPsdImageDataFailure={header,invalidBuffer:constructorFailure,error:String(error?.message||error)};
        throw Error('PSD ImageData buffer mismatch: '+JSON.stringify(window.__saPsdImageDataFailure));
      }
      window.__saPsdParseFailure={
        header,
        error:String(error?.message||error),
        errorName:error?.name||null,
        stack:(error?.stack||'').split('\n').slice(0,12)
      };
      throw error;
    }finally{window.ImageData=NativeImageData;}
  }
  function parsePsd(buffer){
    const sig=new Uint8Array(buffer,0,Math.min(4,buffer.byteLength));
    if(sig.length!==4||String.fromCharCode(...sig)!=='8BPS')throw Error('Invalid PSD / PSB header.');
    const parser=window.agPsd||window['ag-psd'];if(!parser?.readPsd)throw Error('PSD parser failed to load.');
    const headerAudit=parsePsdHeader(buffer);
    const psd=readPsdWithImageDataAudit(parser,buffer);
    if(window.__SA_DEBUG_PSD__===true){
      window.__saPsdPixelDataTestHooks={toRgba8:pixelDataToRgba8,semantics:pixelDataSemantics};
    }
    // Capture source metadata before canvas conversion or layer rendering can fail.
    // Pixel buffers are deliberately excluded: this is a structural diagnostic only.
    const diagnosticLayers=[];
    const collectDiagnosticLayers=(container,depth=0,path=[],parentOpacity=1)=>{
      for(const layer of container?.children||[]){
        if(diagnosticLayers.length>=1000)break;
        const image=layer.imageData||layer.canvas||null;
        const effects=layer.effects&&typeof layer.effects==='object'?layer.effects:null;
        const rawOpacity=layer.opacity===undefined?1:Number(layer.opacity);
        const localOpacity=Math.max(0,Math.min(1,rawOpacity>1?rawOpacity/255:rawOpacity));
        const effectiveOpacity=parentOpacity*localOpacity;
        const masks={
          layer:!!(layer.mask||layer.layerMask),
          user:!!layer.userMask,real:!!layer.realMask,
          vector:!!layer.vectorMask,filter:!!layer.filterMask
        };
        const entry={
          index:diagnosticLayers.length,name:typeof layer.name==='string'?layer.name:null,
          id:layer.layerId??layer.id??null,depth,groupPath:path,
          kind:Array.isArray(layer.children)?'group':'raster',
          hidden:layer.hidden===true,visible:layer.hidden!==true,
          bounds:{left:Number.isFinite(layer.left)?layer.left:null,top:Number.isFinite(layer.top)?layer.top:null,
            right:Number.isFinite(layer.right)?layer.right:null,bottom:Number.isFinite(layer.bottom)?layer.bottom:null},
          imageData:image?{width:Number.isFinite(image.width)?image.width:null,height:Number.isFinite(image.height)?image.height:null,
            dataType:image.data?.constructor?.name||null,semantics:pixelDataSemantics(image.data),
            dataLength:Number.isFinite(image.data?.length)?image.data.length:null}:null,
          opacity:layer.opacity??null,localOpacity,effectiveOpacity,parentOpacity,
          fillOpacity:layer.fillOpacity??null,
          blendMode:layer.blendMode??'normal',clipping:layer.clipping===true,
          knockout:layer.knockout??null,masks,
          blendSemantics:{
            blendClippendElements:layer.blendClippendElements===true,
            blendInteriorElements:layer.blendInteriorElements===true,
            transparencyShapesLayer:layer.transparencyShapesLayer===true,
            transparencyProtected:layer.transparencyProtected===true,
            protectedComposite:layer.protected?.composite===true,
            protectedPosition:layer.protected?.position===true,
            hasBlendingRanges:!!layer.blendingRanges,
            blendingRangeCount:Array.isArray(layer.blendingRanges?.ranges)?layer.blendingRanges.ranges.length:0,
            channelBlendingRestrictionCount:Array.isArray(layer.channelBlendingRestrictions)?layer.channelBlendingRestrictions.length:0,
            filterEffectsMaskCount:Array.isArray(layer.filterEffectsMasks)?layer.filterEffectsMasks.length:0
          },
          effects:effects?Object.keys(effects):[],
          flags:{adjustment:!!layer.adjustment,text:!!(layer.text||layer.textData||layer.typeTool),
            vector:!!(layer.vectorFill||layer.shape),smartObject:!!(layer.smartObject||layer.placedLayer||layer.linkedLayer),
            sectionDivider:layer.sectionDivider?.key??null,background:!!layer.isBackground}
        };
        diagnosticLayers.push(entry);
        if(Array.isArray(layer.children))collectDiagnosticLayers(layer,depth+1,[...path,entry.name||('Layer '+entry.index)],effectiveOpacity);
      }
    };
    collectDiagnosticLayers(psd);
    window.__saPsdLayerTreeDiagnostic={
      status:'captured-before-layer-conversion',
      header:{width:psd.width??null,height:psd.height??null,colorMode:psd.colorMode??null,
        bitsPerChannel:psd.bitsPerChannel??null,channels:psd.channels??null},
      compositePixelData:{type:psd.imageData?.data?.constructor?.name||null,
        semantics:pixelDataSemantics(psd.imageData?.data),length:psd.imageData?.data?.length??null},
      compositeAlphaSemantics:{
        signedLayerCount:headerAudit.signedLayerCount,
        globalAlphaFlag:headerAudit.globalAlphaFlag,
        alphaChannelNames:Array.isArray(psd.imageResources?.alphaChannelNames)?psd.imageResources.alphaChannelNames:[],
        globalLayerMaskPresent:!!psd.globalLayerMaskInfo,
        mergedTransparencyChannelExpected:headerAudit.globalAlphaFlag===true
      },
      layerCount:diagnosticLayers.length,truncated:diagnosticLayers.length>=1000,
      layers:diagnosticLayers
    };
    const resolutionInfo=psd.imageResources?.resolutionInfo;
    const resolutionValue=Number.isFinite(resolutionInfo?.horizontalResolution)&&resolutionInfo.horizontalResolution>0
      ? resolutionInfo.horizontalResolution : null;
    const resolutionDpi=resolutionInfo?.horizontalResolutionUnit==='PPI'
      ? resolutionValue
      : resolutionInfo?.horizontalResolutionUnit==='PPCM'&&resolutionValue!==null ? resolutionValue*2.54 : null;
    const psdEffectResolutionScale=resolutionDpi!==null ? resolutionDpi/72 : 1;
    if(!Number.isInteger(psd.width)||!Number.isInteger(psd.height)||psd.width<1||psd.height<1||psd.width*psd.height>25000000)throw Error('Unsupported PSD canvas dimensions.');
    const candidates=[psd.imageData,psd.canvas,psd].map((value,index)=>canvasOf(value,'composite candidate '+index)).filter(Boolean);
    const composite=candidates.find(c=>c.width===psd.width&&c.height===psd.height);
    if(!composite)throw Error('PSD composite is missing or does not match the original canvas.');
    const rows=[],flat=[],sourceLayers=[],debugRawLayers=[],names=new Set(),unsupported=[];
    const ignoreHidden=$('ignoreHidden').checked,ignoreBg=$('ignoreBackground').checked;
    const scale=Number($('scale').value)/100,padding=Number($('padding').value),trim=$('trimWhitespace').checked;
    let sourceIndex=0;
    const hasData=value=>!!value&&(Array.isArray(value)?value.length>0:typeof value==='object'?Object.keys(value).length>0:true);
    const safeId=value=>String(value||'layer').replace(/[^\w.-]/g,'_').slice(0,70)||'layer';
    function addUnsupported(name,reason){unsupported.push(name+': '+reason);}
    function inspectFeatures(layer,name){
      const reasons=[];
      const blend=String(layer.blendMode||'normal').toLowerCase();
      if(layer.adjustment)addUnsupported(name,'adjustment layers are not supported');
      if(hasData(layer.text)||hasData(layer.textData)||hasData(layer.typeTool))addUnsupported(name,'text layers are not supported');
      if(hasData(layer.mask)||hasData(layer.userMask)||hasData(layer.realMask)||hasData(layer.layerMask))addUnsupported(name,'layer masks are not supported');
      if(hasData(layer.vectorMask)||hasData(layer.vectorFill)||hasData(layer.shape))addUnsupported(name,'vector layers or vector masks are not supported');
      if(hasData(layer.layerEffects)||hasData(layer.filterMask))addUnsupported(name,'legacy layer effects and filter masks are not supported');
      if(layer.clipping)addUnsupported(name,'clipping masks are not supported');
      if(blend&&!['normal','pass through','passthrough'].includes(blend))addUnsupported(name,'blend mode '+blend+' is not supported');
      const opacity=layer.opacity===undefined?255:Number(layer.opacity);
      if(!Number.isFinite(opacity)||opacity<0||opacity>255)addUnsupported(name,'layer opacity outside 0..255 is not supported');
      const fillOpacity=layer.fillOpacity===undefined?255:Number(layer.fillOpacity);
      if(!Number.isFinite(fillOpacity)||fillOpacity!==255)addUnsupported(name,'fill opacity other than 100% is not supported');
      if(layer.knockout)addUnsupported(name,'knockout compositing is not supported');
      return reasons;
    }
    function walk(group,depth=0,parentVisible=true,groupPath=[],inheritedExcludedReason=null,parentOpacity=1){
      const children=group.children||[];
      for(const layer of children){
        const index=sourceIndex++;
        const sourceName=typeof layer.name==='string'?layer.name:'Layer '+index;
        const visible=parentVisible&&layer.hidden!==true;
        let id=safeId(sourceName);
        if(names.has(id))id=id+'__record_'+index;
        let suffix=1;while(names.has(id))id=safeId(sourceName)+'__record_'+index+'_'+suffix++;
        names.add(id);
        const sourceRecordId=layer.layerId??layer.id??null;
        const rawOpacity=layer.opacity===undefined?1:Number(layer.opacity);
        const opacity=rawOpacity<=1?Math.round(rawOpacity*255):rawOpacity;
        const ownOpacity=opacity/255;
        const effectiveOpacity=parentOpacity*ownOpacity;
        if(!Number.isFinite(effectiveOpacity)||effectiveOpacity<0||effectiveOpacity>1)addUnsupported(sourceName,'effective group/layer opacity is outside 0..1');
        const isGroup=Array.isArray(layer.children)&&layer.children.length>0;
        const left=Number(layer.left||0),top=Number(layer.top||0);
        const rawCanvas=isGroup?null:canvasOf(layer.imageData||layer.canvas||layer,'layer '+index+' '+sourceName);
        const sourceBounds={x:left,y:top,width:rawCanvas?.width||Math.max(0,Number(layer.right||left)-left),height:rawCanvas?.height||Math.max(0,Number(layer.bottom||top)-top)};
        const hasSmartSource=hasData(layer.smartObject)||hasData(layer.placedLayer)||hasData(layer.linkedLayer);
        const record={id,sourceName,sourceIndex:index,sourceRecordId:sourceRecordId===null?null:String(sourceRecordId),
          kind:isGroup?'group':'raster',visible,opacity,depth,groupPath:[...groupPath],bounds:sourceBounds,selected:false,...(hasSmartSource?{rasterizedFromSmartObject:!!rawCanvas}:{})};
        if(inheritedExcludedReason){
          record.excludedReason=inheritedExcludedReason;sourceLayers.push(record);
          if(isGroup)walk(layer,depth+1,visible,[...groupPath,sourceName],inheritedExcludedReason,effectiveOpacity);
          continue;
        }
        if(/\[ignore\]/i.test(sourceName)){
          record.kind='ignored';record.excludedReason='ignore-tag';sourceLayers.push(record);
          if(isGroup)walk(layer,depth+1,visible,[...groupPath,sourceName],'ignore-tag',effectiveOpacity);
          continue;
        }
        sourceLayers.push(record);
        if(!visible&&ignoreHidden){
          record.excludedReason='hidden-layer';
          if(isGroup){rows.push({type:'group',name:sourceName,depth,visible,sourceIndex:index});walk(layer,depth+1,visible,[...groupPath,sourceName],'hidden-layer',effectiveOpacity);}
          continue;
        }
        if(ignoreBg&&((sourceName||'').toLowerCase()==='background'||layer.isBackground)){
          record.excludedReason='background-layer';
          if(isGroup)walk(layer,depth+1,visible,[...groupPath,sourceName],'background-layer',effectiveOpacity);
          continue;
        }
        const tagMatch=sourceName.match(/\[(bone|slot|skin|mesh|linkedmesh|clip|overlay|merge|draworder|event)\]/i);
        if(tagMatch)addUnsupported(sourceName,'Legacy layer-export tag ['+tagMatch[1]+'] is not mapped by the browser exporter');
        inspectFeatures(layer,sourceName);
        if(isGroup){
          if(hasData(layer.effects))addUnsupported(sourceName,'group layer effects are not supported by the raster attachment renderer');
          rows.push({type:'group',name:sourceName,depth,visible,sourceIndex:index});
          walk(layer,depth+1,visible,[...groupPath,sourceName],null,effectiveOpacity);continue;
        }
        if(!rawCanvas){
          if(hasSmartSource)addUnsupported(sourceName,'Smart Object does not expose rasterized pixel content');
          if(layer.adjustment||hasData(layer.text)||hasSmartSource||hasData(layer.vectorMask))record.kind='unsupported';
          else record.kind='empty';
          continue;
        }
        let attachmentSource=applyOpacity(rawCanvas,Math.max(0,Math.min(1,effectiveOpacity))),effectOffset={x:0,y:0};
        if(hasData(layer.effects)){
          const rasterizer=window.SpineLayerEffects;
          if(!rasterizer?.rasterizeLayerEffects)throw Error('PSD layer-effect rasterizer failed to load.');
          const effectResult=rasterizer.rasterizeLayerEffects({
            width:attachmentSource.width,height:attachmentSource.height,
            data:attachmentSource.getContext('2d',{willReadFrequently:true}).getImageData(0,0,attachmentSource.width,attachmentSource.height).data,
            effects:layer.effects,
            resolutionScale:psdEffectResolutionScale,
            globalAngle:psd.imageResources?.globalAngle
          });
          if(effectResult.unsupported.length)addUnsupported(sourceName,'unsupported Photoshop effects: '+effectResult.unsupported.join(', '));
          effectOffset=effectResult.offset||effectOffset;
          const baked=document.createElement('canvas');
          baked.width=effectResult.width||attachmentSource.width;
          baked.height=effectResult.height||attachmentSource.height;
          baked.getContext('2d').putImageData(new ImageData(effectResult.data,baked.width,baked.height),0,0);
          attachmentSource=baked;
        }
        const attachment=makeAttachment(attachmentSource,scale,padding,trim);
        const x=left+effectOffset.x+attachment.offset.x,y=top+effectOffset.y+attachment.offset.y;
        const item={...record,canvas:attachment.canvas,selected:visible,sourceBounds,
          bounds:{x:Math.round(x*scale-padding*scale),y:Math.round(y*scale-padding*scale),
            width:attachment.bounds.width,height:attachment.bounds.height}};
        record.selected=visible;record.exportId=id;
        flat.push(item);rows.push({type:'layer',item,depth});
        if(window.__SA_DEBUG_PSD__===true)debugRawLayers.push({visible:item.visible,canvas:rawCanvas,bounds:{x:left,y:top,width:rawCanvas.width,height:rawCanvas.height}});
      }
    }
    walk(psd);
    if(!flat.length)throw Error('No supported raster layers found.');
    if(flat.length>250)throw Error('This web pipeline currently accepts up to 250 raster layers.');
    const outWidth=Math.round(psd.width*scale),outHeight=Math.round(psd.height*scale);
    const renderLayerOrder=items=>{
      const canvas=document.createElement('canvas');canvas.width=outWidth;canvas.height=outHeight;
      const context=canvas.getContext('2d');
      for(const layer of items)if(layer.visible)context.drawImage(layer.canvas,layer.bounds.x,layer.bounds.y);
      return canvas;
    };
    let rendered=renderLayerOrder(flat.slice().reverse());
    let debugRawCandidates=null;
    let compositeAudit={status:'not-checked',reason:'Scaling, trimming or padding changes source geometry.'};
    if(scale===1&&!trim&&padding===0){
      const original=composite.getContext('2d',{willReadFrequently:true}).getImageData(0,0,psd.width,psd.height).data;
      const audit=canvas=>{
        const rebuilt=canvas.getContext('2d',{willReadFrequently:true}).getImageData(0,0,psd.width,psd.height).data;
        let mismatchPixels=0,maxChannelDelta=0,alphaMismatchPixels=0,originalAlphaPixels=0,rebuiltAlphaPixels=0;
        let mismatchOver1=0,mismatchOver2=0,mismatchOver4=0,mismatchOver8=0,totalChannelDelta=0;
        let visualMismatchPixels=0,visualMismatchOver2=0,visualMismatchOver4=0,visualMismatchOver8=0,visualMismatchOver16=0,visualMismatchOver32=0,visualMismatchOver64=0,visualTotalChannelDelta=0,visualMaxChannelDelta=0;
        const channelMismatchPixels=[0,0,0,0],samples=[];
        const regions=Array.from({length:9},(_,index)=>({index,originalAlphaPixels:0,rebuiltAlphaPixels:0,alphaMismatchPixels:0,visualMismatchOver2Pixels:0}));
        let mismatchBounds={left:psd.width,top:psd.height,right:-1,bottom:-1};
        for(let p=0;p<original.length;p+=4){
          let changed=false,pixelDelta=0;
          const pixel=p/4,x=pixel%psd.width,y=Math.floor(pixel/psd.width);
          const region=regions[Math.min(2,Math.floor(y*3/psd.height))*3+Math.min(2,Math.floor(x*3/psd.width))];
          if(original[p+3]>0)region.originalAlphaPixels++;
          if(rebuilt[p+3]>0)region.rebuiltAlphaPixels++;
          if(original[p+3]!==rebuilt[p+3])region.alphaMismatchPixels++;
          if(original[p+3]>0)originalAlphaPixels++;
          if(rebuilt[p+3]>0)rebuiltAlphaPixels++;
          for(let k=0;k<4;k++){
            const delta=Math.abs(original[p+k]-rebuilt[p+k]);
            totalChannelDelta+=delta;
            if(delta){changed=true;channelMismatchPixels[k]++;if(delta>maxChannelDelta)maxChannelDelta=delta;if(delta>pixelDelta)pixelDelta=delta;}
          }
          if(original[p+3]!==rebuilt[p+3])alphaMismatchPixels++;
          if(pixelDelta>1)mismatchOver1++;
          if(pixelDelta>2)mismatchOver2++;
          if(pixelDelta>4)mismatchOver4++;
          if(pixelDelta>8)mismatchOver8++;
          let visualChanged=false,visualPixelDelta=0;
          const originalAlpha=original[p+3]/255,rebuiltAlpha=rebuilt[p+3]/255;
          for(let channel=0;channel<3;channel++){
            const delta=Math.abs(Math.round(original[p+channel]*originalAlpha)-Math.round(rebuilt[p+channel]*rebuiltAlpha));
            visualTotalChannelDelta+=delta;if(delta>visualMaxChannelDelta)visualMaxChannelDelta=delta;
            if(delta){visualChanged=true;if(delta>visualPixelDelta)visualPixelDelta=delta;}
          }
          const alphaDelta=Math.abs(original[p+3]-rebuilt[p+3]);
          visualTotalChannelDelta+=alphaDelta;if(alphaDelta>visualMaxChannelDelta)visualMaxChannelDelta=alphaDelta;
          if(alphaDelta){visualChanged=true;if(alphaDelta>visualPixelDelta)visualPixelDelta=alphaDelta;}
          if(visualChanged)visualMismatchPixels++;
          if(visualPixelDelta>2)visualMismatchOver2++;
          if(visualPixelDelta>4)visualMismatchOver4++;
          if(visualPixelDelta>8)visualMismatchOver8++;
          if(visualPixelDelta>16)visualMismatchOver16++;
          if(visualPixelDelta>32)visualMismatchOver32++;
          if(visualPixelDelta>64)visualMismatchOver64++;
          if(visualPixelDelta>2)region.visualMismatchOver2Pixels++;
          if(changed){
            mismatchPixels++;
            mismatchBounds.left=Math.min(mismatchBounds.left,x);
            mismatchBounds.top=Math.min(mismatchBounds.top,y);
            mismatchBounds.right=Math.max(mismatchBounds.right,x);
            mismatchBounds.bottom=Math.max(mismatchBounds.bottom,y);
            if(samples.length<12)samples.push({x,y,
              original:Array.from(original.slice(p,p+4)),rebuilt:Array.from(rebuilt.slice(p,p+4))});
          }
        }
        const totalPixels=psd.width*psd.height;
        return {mismatchPixels,mismatchRatio:mismatchPixels/totalPixels,maxChannelDelta,
          mismatchOver1,mismatchOver1Ratio:mismatchOver1/totalPixels,
          mismatchOver2,mismatchOver2Ratio:mismatchOver2/totalPixels,
          mismatchOver4,mismatchOver4Ratio:mismatchOver4/totalPixels,
          mismatchOver8,mismatchOver8Ratio:mismatchOver8/totalPixels,
          meanAbsoluteChannelDelta:totalChannelDelta/(totalPixels*4),
          visualMismatchPixels,visualMismatchRatio:visualMismatchPixels/totalPixels,
          visualMismatchOver2,visualMismatchOver2Ratio:visualMismatchOver2/totalPixels,
          visualMismatchOver4Ratio:visualMismatchOver4/totalPixels,visualMismatchOver8Ratio:visualMismatchOver8/totalPixels,
          visualMismatchOver16Ratio:visualMismatchOver16/totalPixels,visualMismatchOver32Ratio:visualMismatchOver32/totalPixels,
          visualMismatchOver64Ratio:visualMismatchOver64/totalPixels,
          visualMeanAbsoluteChannelDelta:visualTotalChannelDelta/(totalPixels*4),
          visualMaxChannelDelta,alphaMismatchPixels,alphaMismatchRatio:alphaMismatchPixels/totalPixels,
          channelMismatchPixels,originalAlphaPixels,rebuiltAlphaPixels,
          regions,mismatchBounds:mismatchPixels?mismatchBounds:{left:0,top:0,right:0,bottom:0},samples};
      };
      const forwardCanvas=renderLayerOrder(flat),reverseCanvas=renderLayerOrder(flat.slice().reverse());
      const forward=audit(forwardCanvas),reverse=audit(reverseCanvas);
      const best=forward.visualMismatchOver2<=reverse.visualMismatchOver2
        ?{...forward,direction:'forward',canvas:forwardCanvas}
        :{...reverse,direction:'reverse',canvas:reverseCanvas};
      const visualEquivalent=best.visualMismatchOver2Ratio<=0.05&&best.visualMeanAbsoluteChannelDelta<=5.1;
      const auditStatus=best.mismatchPixels===0?'exact':visualEquivalent?'equivalent':'mismatch';
      rendered=best.canvas;
      compositeAudit={status:auditStatus,mismatchPixels:best.mismatchPixels,mismatchRatio:best.mismatchRatio,
        visualMismatchPixels:best.visualMismatchPixels,visualMismatchOver2Ratio:best.visualMismatchOver2Ratio,
        visualMeanAbsoluteChannelDelta:best.visualMeanAbsoluteChannelDelta,maxChannelDelta:best.maxChannelDelta,
        alphaMismatchPixels:best.alphaMismatchPixels,alphaMismatchRatio:best.alphaMismatchRatio,
        mergedAlphaPixels:best.originalAlphaPixels,reconstructedAlphaPixels:best.rebuiltAlphaPixels,
        direction:best.direction,candidates:{forward,reverse},width:psd.width,height:psd.height,
        comparison:'premultiplied-alpha ag-psd merged composite vs visible raster-layer reconstruction; 95% pixel agreement gate'};
      if(auditStatus==='mismatch'){
        const alphaConflict=best.alphaMismatchRatio>0.05;
        const detail=alphaConflict
          ? 'saved merged transparency conflicts with the visible layer stack ('+best.alphaMismatchPixels+'/'+(psd.width*psd.height)+' pixels); '
          : 'merged composite and visible layer reconstruction differ; ';
        addUnsupported('PSD composite',detail+'95% visual parity gate not met (forward '+forward.visualMismatchOver2Ratio+', reverse '+reverse.visualMismatchOver2Ratio+'); export is locked');
      }
      if(window.__SA_DEBUG_PSD__===true){
        const rawForward=renderLayerOrder(debugRawLayers),rawReverse=renderLayerOrder(debugRawLayers.slice().reverse());
        const rawForwardAudit=audit(rawForward),rawReverseAudit=audit(rawReverse);
        debugRawCandidates={forward:{mismatchRatio:rawForwardAudit.mismatchRatio,visualMismatchOver2Ratio:rawForwardAudit.visualMismatchOver2Ratio,visualMeanAbsoluteChannelDelta:rawForwardAudit.visualMeanAbsoluteChannelDelta,alphaMismatchPixels:rawForwardAudit.alphaMismatchPixels},
          reverse:{mismatchRatio:rawReverseAudit.mismatchRatio,visualMismatchOver2Ratio:rawReverseAudit.visualMismatchOver2Ratio,visualMeanAbsoluteChannelDelta:rawReverseAudit.visualMeanAbsoluteChannelDelta,alphaMismatchPixels:rawReverseAudit.alphaMismatchPixels}};
      }
    }
    if(window.__SA_DEBUG_PSD__===true){window.__saPsdAudit={...compositeAudit,rawCandidates:debugRawCandidates};window.__saPsdUnsupported=unsupported;}
    return{width:outWidth,height:outHeight,originalWidth:psd.width,originalHeight:psd.height,
      composite:rendered,layers:flat,rows,sourceLayers,compositeAudit,unsupported};
  }
  function drawPreview(canvas){
    const target=$('previewCanvas'),area=$('previewArea');
    target.width=canvas.width;target.height=canvas.height;
    target.getContext('2d').clearRect(0,0,target.width,target.height);
    target.getContext('2d').drawImage(canvas,0,0);
    target.hidden=false;$('previewEmpty').hidden=true;
    $('previewDimensions').textContent=canvas.width+' × '+canvas.height+' px';
  }
  function renderLayers(rows){
    const root=$('layerList');root.replaceChildren();
    for(const row of rows){
      if(row.type==='group'){
        const el=document.createElement('div');el.className='layer-item layer-group';el.style.paddingLeft=(8+row.depth*14)+'px';
        const icon=document.createElement('span');icon.className='layer-icon';icon.textContent=row.visible?'▾':'▹';
        const name=document.createElement('span');name.className='layer-name';name.textContent=row.name;
        el.append(icon,name);root.append(el);continue;
      }
      const item=row.item,el=document.createElement('label');el.className='layer-item';el.style.paddingLeft=(7+row.depth*14)+'px';
      const cb=document.createElement('input');cb.type='checkbox';cb.checked=item.selected;cb.disabled=!item.visible;
      cb.title=item.visible?'Include this source layer in animation':'Hidden in source PSD; retained in source-layer map but not animated';
      cb.dataset.layerId=item.id;
      cb.addEventListener('change',()=>{item.selected=cb.checked;state.selected=new Set(state.layers.filter(x=>x.selected&&x.visible).map(x=>x.id));$('animate').disabled=!state.prepared||($('selectionOnly').checked&&state.selected.size===0);});
      const icon=document.createElement('span');icon.className='layer-icon';icon.textContent=item.visible?'▧':'◌';if(!item.visible)icon.title='Hidden in source PSD';
      const name=document.createElement('span');name.className='layer-name';name.textContent=item.sourceName;
      const dims=document.createElement('span');dims.className='layer-dims';dims.textContent=item.bounds.width+'×'+item.bounds.height+(item.visible?'':' · hidden');
      el.append(cb,icon,name,dims);root.append(el);
    }
    const hidden=state.layers.filter(x=>!x.visible).length;
    $('layerCount').textContent=state.layers.length+' raster · '+hidden+' hidden retained';
  }
  function selectFile(file){
    if(!file)return;
    const ext=file.name.split('.').pop().toLowerCase();
    if(!['psd','psb','png'].includes(ext)){status('leftStatus','Choose a PSD, PSB or PNG file.','error');return;}
    if(file.size>180*1024*1024){status('leftStatus','File exceeds the 180 MB browser intake limit.','error');return;}
    state.file=file;state.kind=ext;state.psd=null;state.layers=[];state.selected.clear();state.prepared=false;$('downloadPsd').disabled=true;
    $('workspace').classList.add('has-file');$('fileInfo').classList.add('show');
    $('fileName').textContent=file.name;$('fileType').textContent=ext.toUpperCase();$('fileMeta').textContent=bytesLabel(file.size);
    $('previewName').textContent=file.name;$('previewState').textContent='LOADED';
    $('prepare').disabled=false;$('reset').disabled=false;$('animate').disabled=true;
    $('layerList').innerHTML='<div class="preview-empty">Preparing layer structure…</div>';
    $('layerWarning').classList.remove('show');status('leftStatus','Source selected. Click Prepare source.');status('agentStatus','Waiting for source preparation.');
    $('previewEmpty').hidden=false;$('previewCanvas').hidden=true;
    // Opening a source immediately expands the workspace and starts its preparation.
    prepare();
  }

  // PNG-to-Spine is deliberately fail-closed until semantic anatomy and mask QA are integrated.
  function downloadLayeredPsd(){
    throw Error('PSD reconstruction is not implemented in this browser pipeline. No PSD export is created.');
  }

  async function prepare(){
    if(!state.file||state.busy)return;
    setBusy(true,state.kind==='png'?'PNG':'PSD');
    try{
      if(state.kind==='png'){
        const image=await canvasFromImage(state.file);drawPreview(image);
        state.psd={width:image.width,height:image.height,composite:image,layers:[],unsupported:['PNG requires semantic anatomical decomposition']};
        state.layers=[];state.selected.clear();state.prepared=false;
        renderLayers([]);
        $('downloadPsd').disabled=true;
        $('layerWarning').textContent='PNG preview only. Production segmentation is locked: the system must identify named anatomical parts, infer joints and occlusion, create source-aligned transparent masks, minimize the part count for the requested motion, and pass independent geometry/art review. No generic visual regions or unnamed layers will be exported.';
        $('layerWarning').classList.add('show');
        $('previewState').textContent='ANATOMY PIPELINE REQUIRED';
        status('leftStatus','Image loaded at original dimensions. High-quality anatomical decomposition is not yet connected; no layers were fabricated.','error');
        status('agentStatus','Blocked before animation. Connect A2 semantic decomposition, A3 rig feasibility and A5 independent mask/art review in the SA operation graph.','error');
      }else{
        const buffer=await state.file.arrayBuffer();const parsed=parsePsd(buffer);
        state.psd=parsed;state.layers=parsed.layers;state.selected=new Set(parsed.layers.filter(x=>x.visible).map(x=>x.id));
        drawPreview(parsed.composite);renderLayers(parsed.rows);
        if(parsed.unsupported.length){$('layerWarning').textContent='Unsupported PSD features or source-composite mismatch were detected. They are not silently discarded: '+parsed.unsupported.slice(0,8).join(' · ');$('layerWarning').classList.add('show');}
        state.prepared=parsed.unsupported.length===0;$('animate').disabled=!state.prepared;
        $('previewState').textContent=state.prepared?'BROWSER PARSED':'SOURCE NEEDS REVIEW';
        if(state.prepared){
          const hidden=parsed.layers.filter(x=>!x.visible).length;
          status('leftStatus','Browser parser reconstructed '+parsed.layers.length+' raster layers; '+hidden+' hidden layers remain in the source map. Composite audit: '+parsed.compositeAudit.status+'.','success');
          status('agentStatus','Source metadata preserves original names, duplicate names, visibility and bounds. Pixel-level equivalence with external editors is not certified.');
        }else{
          status('leftStatus','Browser parser found unsupported PSD features or a composite mismatch. Export is locked.','error');
          status('agentStatus','Resolve unsupported features and achieve an exact source-composite audit before AI export.','error');
        }
      }
    }catch(error){status('leftStatus',error.message||String(error),'error');$('previewState').textContent='PREPARE FAILED';}
    finally{setBusy(false);$('animate').disabled=!state.prepared||($('selectionOnly').checked&&state.selected.size===0);}
  }
  async function requestPlan(body){
    const id=crypto.randomUUID();
    const start=await fetch(API.planner+'/api/plan-async',{method:'POST',headers:{'content-type':'application/json','x-request-id':id},body});
    const startData=await start.json().catch(()=>({}));
    if(!start.ok||!startData.jobId)throw Error(startData?.error?.message||startData?.error||('AI planner HTTP '+start.status));
    const deadline=Date.now()+20*60*1000;
    while(Date.now()<deadline){
      await new Promise(r=>setTimeout(r,2500));
      const res=await fetch(API.planner+'/api/plan-status?id='+encodeURIComponent(startData.jobId));
      const data=await res.json().catch(()=>({}));
      if(!res.ok)throw Error(data?.error?.message||'AI planner status unavailable');
      if(data.status==='complete'&&data.plan)return data.plan;
      if(data.status==='failed'||data.error)throw Error(data.error?.message||'AI animation planning failed');
      status('agentStatus','AI animation agent: '+(data.status||'working')+' · '+Math.floor((Date.now()- (deadline-20*60*1000))/1000)+'s');
    }
    throw Error('AI animation planning timed out after 20 minutes.');
  }
  async function animate(){
    if(!state.prepared||state.busy)return;
    const description=$('motion').value.trim();if(!description){status('agentStatus','Describe the motion before starting the animation agent.','error');return;}
    const selectionOnly=$('selectionOnly').checked;
    const selected=state.layers.filter(x=>x.visible&&(!selectionOnly||x.selected));
    if(!selected.length){status('agentStatus','Select at least one visible source layer. Hidden layers remain preserved in source metadata but are not animated by default.','error');return;}
    if(!$('writeJson').checked||$('writeTemplate').checked){status('agentStatus','The connected server exporter currently requires Spine JSON and does not yet support template-data export. Keep Spine JSON enabled and Template data disabled.','error');return;}
    if((state.psd.unsupported||[]).length){status('agentStatus','Resolve unsupported PSD features before export. This source is fail-closed.','error');return;}
    state.busy=true;$('animate').disabled=true;$('previewState').textContent='AI + SPINE EXPORT';
    $('processingTitle').textContent='AI ANIMATION';$('processingSub').textContent='Sending source artwork and source-layer metadata to the animation agents.';$('processingOverlay').classList.add('show');
    try{
      const sceneCanvas=document.createElement('canvas');sceneCanvas.width=state.psd.width;sceneCanvas.height=state.psd.height;
      const sceneContext=sceneCanvas.getContext('2d');
      for(const layer of selected.slice().reverse())sceneContext.drawImage(layer.canvas,layer.bounds.x,layer.bounds.y);
      const composite=sceneCanvas.toDataURL('image/png');
      const layers=selected.map(x=>({id:x.id,sourceName:x.sourceName,sourceIndex:x.sourceIndex,visible:x.visible,
        opacity:x.opacity,depth:x.depth,groupPath:x.groupPath,image:x.canvas.toDataURL('image/png'),bounds:x.bounds}));
      const sourceLayers=state.psd.sourceLayers.map(x=>({...x,selected:!!state.layers.find(layer=>layer.id===x.id)?.selected}));
      const sourceFileName=state.file.name;
      const compositeAudit=state.psd.compositeAudit;
      const instructions=state.kind==='png'
        ?'The source is one flattened PNG partitioned into disjoint AI-generated pixel masks. There is no original layer order or hidden anatomy to infer. Preserve the supplied region order and exact source composite at frame zero; treat mask regions as visual cutouts, not anatomical labels. Keep every supplied source mask exactly once. Create genuinely animated Spine scene clips with different numeric poses at distinct timestamps. Do not emit static fallback motion, empty clips, duplicate keys, or invented source layers.'
        :'Preserve sourceName exactly, including duplicate names, and preserve sourceIndex, sourceRecordId, visibility, opacity and original bounds. The id field is a unique technical identifier only; never rename, merge or invent source layers. Preserve visible draw order and the exact frame-zero composite. Hidden layers remain in source metadata and are not animated by this export. Create genuinely animated Spine scene clips with different numeric poses at distinct timestamps. Do not emit static fallback motion, empty clips, duplicate keys, or invented source layers.';
      const sourceEnvelope=await window.SASourceHandoff.createSourceEnvelope({
        fileBytes:new Uint8Array(await state.file.arrayBuffer()),
        fileName:sourceFileName,
        canvas:{width:state.psd.width,height:state.psd.height},
        composite,
        layers,sourceLayers,compositeAudit,
        unsupported:state.psd.unsupported||[]
      });
      const body=JSON.stringify({...sourceEnvelope,description,instructions});
      if(body.length>19*1024*1024)throw Error('AI request exceeds the planner 19 MiB limit. Reduce source size or layer count.');
      status('agentStatus','Queued with the AI animation planner…');
      const plan=await requestPlan(body);
      if(!plan?.scene||!Array.isArray(plan.scene.clips)||!plan.scene.clips.length)throw Error('AI planner returned no valid animation clips.');
      const hasNonStaticTransform=plan.scene.clips.some(clip=>(clip.tracks||[]).some(track=>
        ['x','y','z','rotation','scaleX','scaleY','depth'].includes(track.property)&&Array.isArray(track.keys)&&track.keys.length>=2&&
        new Set(track.keys.map(key=>key.value)).size>1&&new Set(track.keys.map(key=>key.time)).size>1));
      if(!hasNonStaticTransform)throw Error('AI planner returned no non-static numeric transform keyframes. ZIP export is blocked; no successful animation is claimed.');
      const exportBody=JSON.stringify({schema:'symbiotyc.sa.export.v1',source:sourceEnvelope.source,canvas:{width:state.psd.width,height:state.psd.height},scene:plan.scene,layers,sourceLayers,sourceFileName,compositeAudit});
      if(exportBody.length>19*1024*1024)throw Error('Spine export request exceeds the 19 MiB limit.');
      status('agentStatus','AI plan ready. Sending scene, source layers and exact-name map to the Spine ZIP generator…');
      const result=await fetch(API.exporter+'/api/build',{method:'POST',headers:{'content-type':'application/json'},body:exportBody});
      if(!result.ok){const err=await result.json().catch(()=>({}));throw Error(err?.error?.message||err?.error||('Spine generator HTTP '+result.status));}
      const zip=await result.arrayBuffer();if(zip.byteLength<22||new Uint8Array(zip,0,4).some((v,i)=>v!==[80,75,3,4][i]))throw Error('Spine generator returned an invalid ZIP.');
      if(state.objectUrl)URL.revokeObjectURL(state.objectUrl);
      state.objectUrl=URL.createObjectURL(new Blob([zip],{type:'application/zip'}));
      const link=document.createElement('a');link.href=state.objectUrl;link.download=state.file.name.replace(/\.(psd|psb|png)$/i,'')+'_spine43.zip';link.click();
      $('previewState').textContent='ZIP GENERATED';status('agentStatus','Spine ZIP generated and downloaded. Original source names are retained in source-layer-map.json. Not release-ready: import, render and review every clip in Spine Editor 4.3.26 before production.','success');
    }catch(error){status('agentStatus',error.message||String(error),'error');$('previewState').textContent='PIPELINE FAILED';}
    finally{$('processingOverlay').classList.remove('show');state.busy=false;$('animate').disabled=!state.prepared||($('selectionOnly').checked&&state.selected.size===0);}
  }
  function reset(){
    if(state.objectUrl)URL.revokeObjectURL(state.objectUrl);
    if(state.timer)clearInterval(state.timer);
    $('downloadPsd').disabled=true;
    Object.assign(state,{file:null,kind:null,psd:null,layers:[],selected:new Set(),composite:null,prepared:false,busy:false,objectUrl:null});
    $('sourceFile').value='';$('workspace').classList.remove('has-file');$('fileInfo').classList.remove('show');
    $('previewCanvas').hidden=true;$('previewEmpty').hidden=false;$('previewDimensions').textContent='No image';$('previewName').textContent='No source loaded';$('previewState').textContent='IDLE';
    $('layerList').innerHTML='<div class="preview-empty">Your PSD layer structure will appear here.</div>';$('layerCount').textContent='0 layers';$('layerWarning').classList.remove('show');
    $('prepare').disabled=true;$('reset').disabled=true;$('animate').disabled=true;$('downloadPsd').disabled=true;$('motion').value='';
    status('leftStatus','Waiting for a source file.');status('agentStatus','Browser-side ag-psd parser ready. Pixel-level equivalence with external editors is not certified.');
  }
  $('sourceFile').addEventListener('change',e=>selectFile(e.target.files?.[0]));
  $('dropzone').addEventListener('dragover',e=>{e.preventDefault();$('dropzone').classList.add('drag');});
  $('dropzone').addEventListener('dragleave',()=> $('dropzone').classList.remove('drag'));
  $('dropzone').addEventListener('drop',e=>{e.preventDefault();$('dropzone').classList.remove('drag');selectFile(e.dataTransfer.files?.[0]);});
  $('prepare').addEventListener('click',prepare);$('animate').addEventListener('click',animate);$('reset').addEventListener('click',reset);$('downloadPsd').addEventListener('click',()=>{try{downloadLayeredPsd();}catch(error){status('leftStatus',error.message||String(error),'error');}});
  $('selectAll').addEventListener('click',()=>{state.layers.forEach(x=>x.selected=x.visible);state.selected=new Set(state.layers.filter(x=>x.selected).map(x=>x.id));$('layerList').querySelectorAll('input[type=checkbox]').forEach(x=>{x.checked=x.dataset.layerId?!!state.layers.find(l=>l.id===x.dataset.layerId)?.selected:false;});$('animate').disabled=!state.prepared||($('selectionOnly').checked&&state.selected.size===0);});
  $('scale').addEventListener('input',()=>{$('scaleValue').textContent=$('scale').value+'%';if(state.file)state.prepared=false;$('animate').disabled=true;});
  $('padding').addEventListener('input',()=>{$('paddingValue').textContent=$('padding').value+' px';if(state.file)state.prepared=false;$('animate').disabled=true;});
  ['ignoreHidden','ignoreBackground','trimWhitespace'].forEach(id=>$(id).addEventListener('change',()=>{if(state.file){state.prepared=false;$('animate').disabled=true;status('leftStatus','Source-preservation settings changed. Prepare the source again to apply them.');}}));
  $('selectionOnly').addEventListener('change',()=>{$('animate').disabled=!state.prepared||($('selectionOnly').checked&&state.selected.size===0);});
  reset();
})();