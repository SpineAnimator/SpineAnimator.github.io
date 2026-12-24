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
    ['PSD2JSON PREPARE','Reading the archive and source canvas.'],
    ['LAYER SCAN','Inspecting exported layer hierarchy and bounds.'],
    ['PIXEL CHECK','Checking transparency and attachment boundaries.'],
    ['SOURCE MAP','Mapping PSD2JSON names and draw order for Spine.'],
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
  function canvasOf(value){
    if(!value)return null;
    if(value instanceof HTMLCanvasElement)return value;
    const image=value.imageData||value;
    if(image instanceof ImageData){const c=document.createElement('canvas');c.width=image.width;c.height=image.height;c.getContext('2d').putImageData(image,0,0);return c;}
    if(image.data&&Number.isFinite(image.width)&&Number.isFinite(image.height)){
      const c=document.createElement('canvas');c.width=image.width;c.height=image.height;
      c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(image.data),image.width,image.height),0,0);return c;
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
  function canvasFromDataUrl(url){
    return new Promise((resolve,reject)=>{
      const image=new Image();
      image.onload=()=>{
        const canvas=document.createElement('canvas');
        canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
        canvas.getContext('2d').drawImage(image,0,0);
        resolve(canvas);
      };
      image.onerror=()=>reject(Error('Could not decode PSD2JSON layer PNG'));
      image.src=url;
    });
  }
  async function parsePsd2JsonArchive(file){
    if(!window.SAZipReader?.readZipEntries||!window.SpinePSD2JSON?.importFiles)
      throw Error('PSD2JSON ZIP reader or layer importer failed to load.');
    const archiveBytes=new Uint8Array(await file.arrayBuffer());
    const entries=await window.SAZipReader.readZipEntries(archiveBytes);
    const files=[];
    for(const [name,data] of entries){
      const type=/\.json$/i.test(name)?'application/json':/\.png$/i.test(name)?'image/png':'application/octet-stream';
      files.push(new File([data],name,{type}));
    }
    const imported=await window.SpinePSD2JSON.importFiles(files);
    const layers=[],rows=[],sourceLayers=[];
    for(const item of imported.layers){
      const canvas=await canvasFromDataUrl(item.image);
      const sourceIndex=Number.isInteger(item.sourceIndex)?item.sourceIndex:layers.length;
      const groupPath=Array.isArray(item.hierarchy)?item.hierarchy.slice(0,-1):[];
      const record={
        id:item.id,sourceName:item.name,sourceIndex,sourceRecordId:null,
        kind:'raster',visible:true,opacity:255,depth:groupPath.length,groupPath,
        bounds:{...item.bounds},selected:true
      };
      const layer={...record,canvas,selected:true,sourceBounds:{...item.bounds}};
      layers.push(layer);sourceLayers.push({...record});
      rows.push({type:'layer',item:layer,depth:groupPath.length});
    }
    if(!layers.length)throw Error('PSD2JSON archive contains no raster layers.');
    const originalFileName=String(imported.sourceName||'');
    if(!/^[^/\\\u0000-\u001f\u007f]{1,180}\.(psd|psb)$/i.test(originalFileName))
      throw Error('PSD2JSON metadata must preserve the original PSD/PSB basename.');
    return {
      width:imported.width,height:imported.height,originalWidth:imported.width,originalHeight:imported.height,
      composite:imported.composite,layers,rows,sourceLayers,originalFileName,
      archiveBytes,compositeAudit:{status:'not-checked',reason:'PSD2JSON export has no independent flattened Photoshop composite.'},
      unsupported:[]
    };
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
    if(!['zip','png'].includes(ext)){status('leftStatus','Choose a PSD2JSON ZIP export or PNG preview. Direct PSD/PSB input is disabled.','error');return;}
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
        const parsed=await parsePsd2JsonArchive(state.file);
        state.psd=parsed;['ignoreBackground','trimWhitespace','scale','padding'].forEach(id=>$(id).disabled=true);state.layers=parsed.layers;state.selected=new Set(parsed.layers.filter(x=>x.visible).map(x=>x.id));
        drawPreview(parsed.composite);renderLayers(parsed.rows);
        if(parsed.unsupported.length){$('layerWarning').textContent='Unsupported PSD features or source-composite mismatch were detected. They are not silently discarded: '+parsed.unsupported.slice(0,8).join(' · ');$('layerWarning').classList.add('show');}
        state.prepared=parsed.unsupported.length===0;$('animate').disabled=!state.prepared;
        $('previewState').textContent=state.prepared?'BROWSER PARSED':'SOURCE NEEDS REVIEW';
        if(state.prepared){
            status('leftStatus','Imported '+parsed.layers.length+' raster layers from PSD2JSON. Only layers present in the archive are available; omitted or hidden source layers are not recoverable. Composite audit: '+parsed.compositeAudit.status+'.','success');
          status('agentStatus','Original PSD filename, exported layer names, hierarchy and bounds are preserved. Photoshop pixel parity is not certified.');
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
    const selected=state.layers.filter(x=>window.SASourceVisibility.shouldIncludeAttachment(x,selectionOnly));
    if(!selected.length){status('agentStatus','Select at least one exported raster layer. Layers omitted from the PSD2JSON archive cannot be recovered.','error');return;}
    if(!$('writeJson').checked||$('writeTemplate').checked){status('agentStatus','The connected server exporter currently requires Spine JSON and does not yet support template-data export. Keep Spine JSON enabled and Template data disabled.','error');return;}
    if((state.psd.unsupported||[]).length){status('agentStatus','Resolve unsupported PSD2JSON archive content before export. This source is fail-closed.','error');return;}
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
      const sourceFileName=state.psd.originalFileName||state.file.name;
      const compositeAudit=state.psd.compositeAudit;
      const instructions=state.kind==='png'
        ?'The source is one flattened PNG partitioned into disjoint AI-generated pixel masks. There is no original layer order or hidden anatomy to infer. Preserve the supplied region order and exact source composite at frame zero; treat mask regions as visual cutouts, not anatomical labels. Keep every supplied source mask exactly once. Create genuinely animated Spine scene clips with different numeric poses at distinct timestamps. Do not emit static fallback motion, empty clips, duplicate keys, or invented source layers.'
        :'Preserve each exported PSD2JSON layer name exactly, including duplicate names, sourceIndex, hierarchy, opacity and original bounds. The id field is a unique technical identifier only; never rename, merge or invent exported layers. Preserve the exported draw order. This ZIP contains only the raster layers included by the PSD2JSON export; hidden or omitted source layers cannot be reconstructed from it. The frame-zero composite is reconstructed from those PNGs and is not independently verified against Photoshop. Create genuinely animated Spine scene clips with different numeric poses at distinct timestamps. Do not emit static fallback motion, empty clips, duplicate keys, or invented source layers.';
      const sourceEnvelope=await window.SASourceHandoff.createSourceEnvelope({
        archiveBytes:state.psd.archiveBytes,
        fileBytes:state.psd.archiveBytes,
        fileName:state.file.name,
        originalFileName:sourceFileName,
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
      const link=document.createElement('a');link.href=state.objectUrl;link.download=state.file.name.replace(/\.(psd|psb|png|zip)$/i,'')+'_spine43.zip';link.click();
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
    status('leftStatus','Waiting for a source file.');status('agentStatus','PSD2JSON ZIP importer ready. Pixel-level equivalence with Photoshop is not certified.');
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