const MAX_ENTRIES = 10000;
const DEFAULT_SA_MOTION_BRIEF = 'Create a polished, expressive, seamless character idle animation. Preserve the source artwork, proportions, composition and draw order. Use subtle breathing, a restrained weight shift and secondary motion only where the visible artwork supports it; do not invent missing body parts or assets.';
const decoder = new TextDecoder('utf-8', { fatal: true });

function isValidZipArchive(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 22 || bytes.byteLength > 24 * 1024 * 1024) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const minEnd = Math.max(0, bytes.byteLength - 22 - 0xffff);
  let end = -1;
  for (let offset = bytes.byteLength - 22; offset >= minEnd; offset--) {
    if (view.getUint32(offset, true) === 0x06054b50) { end = offset; break; }
  }
  if (end < 0 || end + 22 > bytes.byteLength) return false;
  const disk = view.getUint16(end + 4, true);
  const centralDisk = view.getUint16(end + 6, true);
  const diskEntries = view.getUint16(end + 8, true);
  const totalEntries = view.getUint16(end + 10, true);
  const centralSize = view.getUint32(end + 12, true);
  const centralOffset = view.getUint32(end + 16, true);
  const commentLength = view.getUint16(end + 20, true);
  if (disk !== 0 || centralDisk !== 0 || diskEntries !== totalEntries ||
      totalEntries < 1 || totalEntries > MAX_ENTRIES || totalEntries === 0xffff ||
      centralSize === 0xffffffff || centralOffset === 0xffffffff ||
      end + 22 + commentLength !== bytes.byteLength ||
      centralOffset + centralSize !== end || centralOffset > end) return false;

  let cursor = centralOffset;
  const names = new Set();
  const localRanges = [];
  for (let index = 0; index < totalEntries; index++) {
    if (cursor + 46 > end || view.getUint32(cursor, true) !== 0x02014b50) return false;
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const crc = view.getUint32(cursor + 16, true);
    const compressed = view.getUint32(cursor + 20, true);
    const uncompressed = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const entryCommentLength = view.getUint16(cursor + 32, true);
    const startDisk = view.getUint16(cursor + 34, true);
    const localOffset = view.getUint32(cursor + 42, true);
    const entryEnd = cursor + 46 + nameLength + extraLength + entryCommentLength;
    if (!nameLength || entryEnd > end || (flags & 0x2041) !== 0 ||
        ![0, 8].includes(method) || startDisk !== 0 ||
        compressed === 0xffffffff || uncompressed === 0xffffffff || localOffset === 0xffffffff) return false;

    let name;
    try { name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength)); }
    catch (_) { return false; }
    if (!name || name.startsWith('/') || name.includes('\\') || name.includes('\0') ||
        /^[A-Za-z]:/.test(name) || name.split('/').some(part => part === '..') || names.has(name)) return false;
    names.add(name);

    if (localOffset + 30 > centralOffset || view.getUint32(localOffset, true) !== 0x04034b50) return false;
    const localFlags = view.getUint16(localOffset + 6, true);
    const localMethod = view.getUint16(localOffset + 8, true);
    const localCrc = view.getUint32(localOffset + 14, true);
    const localCompressed = view.getUint32(localOffset + 18, true);
    const localUncompressed = view.getUint32(localOffset + 22, true);
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataOffset + compressed;
    if (localFlags !== flags || localMethod !== method || localNameLength !== nameLength ||
        dataOffset > centralOffset || dataEnd > centralOffset) return false;
    for (let n = 0; n < nameLength; n++) {
      if (bytes[localOffset + 30 + n] !== bytes[cursor + 46 + n]) return false;
    }
    if ((flags & 8) === 0 && (localCrc !== crc || localCompressed !== compressed || localUncompressed !== uncompressed)) return false;
    localRanges.push([localOffset, dataEnd]);
    cursor = entryEnd;
  }
  if (cursor !== end) return false;
  localRanges.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < localRanges.length; i++) {
    if (localRanges[i][0] < localRanges[i - 1][1]) return false;
  }
  return true;
}

const MAX_REQUEST_BYTES = 19 * 1024 * 1024;
const MAX_PSD_BYTES = 90 * 1024 * 1024;
const MAX_ZIP_BYTES = 24 * 1024 * 1024;

function json(body,status=200){
  return Response.json(body,{status,headers:{'cache-control':'no-store','x-content-type-options':'nosniff'}});
}
function error(code,message,status){return json({error:{code,message}},status);}
function equalSecret(a,b){
  if(typeof a!=='string'||typeof b!=='string'||a.length!==b.length)return false;
  let diff=0;for(let i=0;i<a.length;i++)diff|=a.charCodeAt(i)^b.charCodeAt(i);
  return diff===0;
}
function bearer(request){const match=/^Bearer ([^ \t\r\n]+)$/.exec(request.headers.get('authorization')||'');return match?.[1]||'';}
function validPsdFilename(value) {
  return typeof value === 'string' && value.length <= 180 &&
    /^[A-Za-z0-9][A-Za-z0-9._ -]*\.(?:psd|psb)$/i.test(value) &&
    !value.includes('/') && !value.includes('\\') && !/[\0\r\n]/.test(value);
}
function validPsdHeader(bytes){
  if(!(bytes instanceof Uint8Array)||bytes.byteLength<26||bytes.byteLength>MAX_PSD_BYTES)return false;
  const version=(bytes[4]<<8)|bytes[5];
  return bytes[0]===0x38&&bytes[1]===0x42&&bytes[2]===0x50&&bytes[3]===0x53&&(version===1||version===2);
}
function validPngDataUrl(value){
  if(typeof value!=='string'||!value.startsWith('data:image/png;base64,'))return false;
  const encoded=value.slice('data:image/png;base64,'.length);
  return encoded.length>0&&/^[A-Za-z0-9+/]+={0,2}$/.test(encoded);
}
function validSource(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||!['symbiotyc.sa.source.v1','symbiotyc.sa.source.v2'].includes(value.schema))return false;
  const source=value.source;
  const format=String(source?.format||'').toLowerCase();
  if(!['psd','psb','psd2json-export'].includes(format))return false;
  if(typeof source.fileName!=='string'||source.fileName.length>180||
     source.fileName.includes('/')||
     [...source.fileName].some(ch=>ch.charCodeAt(0)===92||ch.charCodeAt(0)<32||ch.charCodeAt(0)===127)||
     !(format==='psd2json-export'?source.fileName.toLowerCase().endsWith('.zip'):source.fileName.toLowerCase().endsWith('.'+format)))return false;
  if(format==='psd2json-export'){
    const provenance=source.provenance;
    if(value.schema!=='symbiotyc.sa.source.v2'||!provenance||provenance.kind!=='psd2json-export'||
       provenance.archiveSha256!==source.sha256||provenance.archiveBytes!==source.bytes||
       typeof provenance.originalFileName!=='string'||!/\.(psd|psb)$/i.test(provenance.originalFileName)||
       /[\\/\\\\\\0-\\x1f\\x7f]/.test(provenance.originalFileName))return false;
  }else if(value.schema!=='symbiotyc.sa.source.v1')return false;
  if(!/^[a-f0-9]{64}$/.test(source.sha256||'')||!Number.isSafeInteger(source.bytes)||source.bytes<8||source.bytes>512*1024*1024)return false;
  if(!source.canvas||!Number.isInteger(source.canvas.width)||!Number.isInteger(source.canvas.height)||
     source.canvas.width<1||source.canvas.height<1||source.canvas.width*source.canvas.height>25000000)return false;
  if(!Array.isArray(value.layers)||value.layers.length<1||value.layers.length>250||
     !Array.isArray(value.sourceLayers)||value.sourceLayers.length>1000)return false;
  if(!validPngDataUrl(value.image))return false;
  const sourceIds=new Set(),sourceIndices=new Set();
  for(const layer of value.sourceLayers){
    if(!layer||typeof layer.id!=='string'||!layer.id||layer.id.length>180||sourceIds.has(layer.id)||
       typeof layer.sourceName!=='string'||layer.sourceName.length>1024||
       !Number.isInteger(layer.sourceIndex)||layer.sourceIndex<0||sourceIndices.has(layer.sourceIndex)||
       typeof layer.kind!=='string'||layer.kind.length>64||typeof layer.visible!=='boolean'||
       !(layer.opacity===null||(Number.isFinite(layer.opacity)&&layer.opacity>=0&&layer.opacity<=255))||
       !Number.isFinite(layer.depth)||!Array.isArray(layer.groupPath)||layer.groupPath.length>64||
       !layer.groupPath.every(part=>typeof part==='string'&&part.length<=1024)||
       !(layer.bounds===null||(layer.bounds&&['x','y','width','height'].every(k=>Number.isFinite(layer.bounds[k]))&&
         layer.bounds.width>=0&&layer.bounds.height>=0&&Math.abs(layer.bounds.x)<=1000000&&
         Math.abs(layer.bounds.y)<=1000000&&layer.bounds.width<=1000000&&layer.bounds.height<=1000000))||
       typeof layer.selected!=='boolean'||
       !(layer.excludedReason===null||typeof layer.excludedReason==='string')||
       !(layer.sourceRecordId===null||typeof layer.sourceRecordId==='string'))return false;
    sourceIds.add(layer.id);sourceIndices.add(layer.sourceIndex);
  }
  const ids=new Set();
  for(const layer of value.layers){
    if(!layer||typeof layer.id!=='string'||!layer.id||ids.has(layer.id)||
       typeof layer.sourceName!=='string'||!Number.isInteger(layer.sourceIndex)||
       typeof layer.visible!=='boolean'||!Number.isFinite(layer.opacity)||
       layer.opacity<0||layer.opacity>255||
       !Array.isArray(layer.groupPath)||!layer.groupPath.every(x=>typeof x==='string')||
       !layer.bounds||!['x','y','width','height'].every(k=>Number.isFinite(layer.bounds[k]))||
       layer.bounds.width<=0||layer.bounds.height<=0||!validPngDataUrl(layer.image))return false;
    ids.add(layer.id);
  }
  return true;
}

async function sha256(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return [...digest].map(value => value.toString(16).padStart(2, '0')).join('');
}
function validZipFilename(value) {
  return typeof value === 'string' && value.length <= 120 &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*\.zip$/i.test(value) &&
    !value.includes('/') && !value.includes('\\') && !/[\0\r\n]/.test(value);
}

export function createSAAgentOrchestrator(){
  return Object.freeze({
    async fetch(request,env={}){
      const url=new URL(request.url);
      if(request.method==='GET'&&url.pathname==='/health'){
        return json({ok:true,runtime:'sa-agent-orchestrator',
          ingressConfigured:typeof env.SA_ORCHESTRATOR_INGRESS_TOKEN==='string'&&env.SA_ORCHESTRATOR_INGRESS_TOKEN.length>=32,
          zipIngressConfigured:typeof env.SA_ORCHESTRATOR_ZIP_INGRESS_TOKEN==='string'&&env.SA_ORCHESTRATOR_ZIP_INGRESS_TOKEN.length>=32,
          hostBindingConfigured:!!env.SA_AGENT_HOST,
          hostCredentialConfigured:typeof env.SA_AGENT_HOST_TOKEN==='string'&&env.SA_AGENT_HOST_TOKEN.length>=32,
          zipHostBindingConfigured:!!env.SA_AGENT_ZIP_HOST,
          animationRuntimeBindingConfigured:!!env.SA_ANIMATION_RUNTIME&&typeof env.SA_ANIMATION_RUNTIME.fetch==='function',
          privateServiceBindingIngress:env.SA_ORCHESTRATOR_SERVICE_BINDING_ONLY==='true'});
      }
            const taskRoute = url.pathname.match(/^\/v3\/tasks\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})(\/artifact)?$/);
      const taskRead = request.method === 'GET' && taskRoute;
      const allowedPost = request.method === 'POST' && ['/v1/convert','/v2/convert','/v3/import-zip'].includes(url.pathname);
      if (!taskRead && !allowedPost) return error('NOT_FOUND','Route not found.',404);
      const ingressToken = url.pathname.startsWith('/v3/')
        ? env.SA_ORCHESTRATOR_ZIP_INGRESS_TOKEN
        : env.SA_ORCHESTRATOR_INGRESS_TOKEN;
      const privateServiceBindingOnly = env.SA_ORCHESTRATOR_SERVICE_BINDING_ONLY === 'true';
      if (!privateServiceBindingOnly) {
        if(typeof ingressToken!=='string'||ingressToken.length<32)
          return error('ORCHESTRATOR_NOT_CONFIGURED','The server-side ingress credential is not configured.',503);
        if(!equalSecret(bearer(request),ingressToken))
          return error('UNAUTHORIZED','A valid service Bearer token is required.',401);
      } else if (request.headers.has('authorization') &&
          (typeof ingressToken!=='string'||ingressToken.length<32||!equalSecret(bearer(request),ingressToken))) {
        return error('UNAUTHORIZED','A supplied service Bearer token is invalid.',401);
      }
      if (taskRead) {
        if (!env.SA_ANIMATION_RUNTIME || typeof env.SA_ANIMATION_RUNTIME.fetch !== 'function')
          return error('ANIMATION_RUNTIME_BINDING_MISSING','The private SA Animation Runtime service binding is required.',503);
        let taskResponse, task;
        try {
          taskResponse = await env.SA_ANIMATION_RUNTIME.fetch(new Request(
            'https://sa-animation-runtime.internal/v1/tasks/' + taskRoute[1],
            { method: 'GET', headers: { 'cache-control': 'no-store' } }
          ));
          task = await taskResponse.json().catch(() => null);
        } catch (_) {
          return error('ANIMATION_RUNTIME_UNAVAILABLE','The private SA Animation Runtime could not return task status.',502);
        }
        if (!taskResponse.ok)
          return error(task?.error?.code || 'TASK_STATUS_FAILED', task?.error?.message || 'SA Runtime task status request failed.', taskResponse.status);
        if (!taskRoute[2]) return json(task, 200);
        if (task?.status !== 'completed')
          return error('ARTIFACT_NOT_READY','SA Runtime has not completed this task.',409);
        const artifactRef = (Array.isArray(task.execution?.artifactRefs) ? task.execution.artifactRefs : [])
          .find(ref => /^[a-f0-9]{64}$/.test(String(ref?.sha256 || '')) && ref.nativeProject === true);
        if (!artifactRef)
          return error('ARTIFACT_NOT_FOUND','Completed SA Runtime task has no verified native Spine artifact.',404);
        let artifactResponse;
        try {
          artifactResponse = await env.SA_ANIMATION_RUNTIME.fetch(new Request(
            'https://sa-animation-runtime.internal/v1/artifacts/' + artifactRef.sha256,
            { method: 'GET', headers: { 'cache-control': 'no-store' } }
          ));
        } catch (_) {
          return error('ARTIFACT_DOWNLOAD_FAILED','The private SA Runtime artifact endpoint is unavailable.',502);
        }
        if (!artifactResponse.ok)
          return error('ARTIFACT_DOWNLOAD_FAILED','The private SA Runtime could not return the verified artifact.',artifactResponse.status);
        const headers = new Headers(artifactResponse.headers);
        headers.set('content-type','application/zip');
        headers.set('content-disposition','attachment; filename="' + (validZipFilename(artifactRef.filename) ? artifactRef.filename : 'sa-spine-project.zip') + '"');
        headers.set('cache-control','private, no-store');
        headers.set('x-content-type-options','nosniff');
        return new Response(artifactResponse.body,{status:200,headers});
      }
      if(url.pathname==='/v3/import-zip'){
        if(!/^application\/zip(?:;|$)/i.test(request.headers.get('content-type')||''))
          return error('CONTENT_TYPE','Use application/zip for a completed Spine package.',415);
        const fileName=request.headers.get('x-archive-filename')||'';
        const expectedSha=String(request.headers.get('x-archive-sha256')||'').toLowerCase();
        const sourceJobId=request.headers.get('x-source-job-id')||'';
        if(!validZipFilename(fileName)||!/^[a-f0-9]{64}$/.test(expectedSha)||!/^[a-f0-9]{32}$/.test(sourceJobId))
          return error('INVALID_ARCHIVE_METADATA','A safe ZIP filename, SHA-256 and source job ID are required.',422);
        const length=Number(request.headers.get('content-length')||0);
        if(length>MAX_ZIP_BYTES)return error('PAYLOAD_TOO_LARGE','Spine ZIP exceeds the 24 MiB handoff limit.',413);
        let archive;
        try{
          const raw=await request.arrayBuffer();
          if(raw.byteLength<22||raw.byteLength>MAX_ZIP_BYTES)return error('INVALID_ARCHIVE','ZIP archive is empty, truncated or exceeds the handoff limit.',422);
          archive=new Uint8Array(raw);
        }catch(_){return error('INVALID_ARCHIVE','ZIP request body could not be read.',400);}
        if(!isValidZipArchive(archive))
          return error('INVALID_ARCHIVE','Request body is not a structurally valid Spine ZIP archive.',422);
        const actualSha=await sha256(archive);
        if(actualSha!==expectedSha)return error('ARCHIVE_SHA256_MISMATCH','ZIP SHA-256 does not match X-Archive-SHA256.',422);
      if(url.pathname==='/v3/import-zip'&&(!env.SA_ANIMATION_RUNTIME||typeof env.SA_ANIMATION_RUNTIME.fetch!=='function'))
        return error('ANIMATION_RUNTIME_BINDING_MISSING','The private SA Animation Runtime service binding is required.',503);
        if(!env.SA_AGENT_ZIP_HOST||typeof env.SA_AGENT_ZIP_HOST.fetch!=='function')
          return error('ZIP_HOST_BINDING_UNAVAILABLE','The private SA Agent ZIP Host service binding is not configured.',503);
        if(typeof env.SA_AGENT_ZIP_HOST_TOKEN!=='string'||env.SA_AGENT_ZIP_HOST_TOKEN.length<32)
          return error('ORCHESTRATOR_NOT_CONFIGURED','The private ZIP Host service credential is not configured.',503);
        try{
          const upstream=await env.SA_AGENT_ZIP_HOST.fetch(new Request('https://sa-agent-zip.internal/v1/import-zip',{
            method:'POST',
            headers:{
              'authorization':'Bearer '+env.SA_AGENT_ZIP_HOST_TOKEN,
              'content-type':'application/zip',
              'x-archive-filename':fileName,
              'x-archive-sha256':actualSha,
              'x-source-job-id':sourceJobId,
              'cache-control':'no-store'
            },
            body:archive,
            signal:request.signal
          }));
          const receipt=await upstream.json().catch(()=>null);
          if(!upstream.ok)return error(receipt?.error?.code||'HOST_HANDOFF_FAILED',receipt?.error?.message||'Private Host rejected the ZIP handoff.',upstream.status);
          if(!receipt||receipt.schema!=='symbiotyc.sa.zip-handoff.v1'||receipt.status!=='accepted'||
             receipt.sha256!==actualSha||receipt.bytes!==archive.byteLength||receipt.sourceJobId!==sourceJobId)
            return error('INVALID_HANDOFF_RECEIPT','Private Host receipt does not match the submitted ZIP.',502);
          const motionBrief=String(request.headers.get('x-sa-motion-brief')||DEFAULT_SA_MOTION_BRIEF).trim();
          if(!motionBrief||motionBrief.length>12000)
            return error('INVALID_MOTION_BRIEF','SA motion brief must contain 1..12000 characters.',422);
          let taskResponse,taskReceipt;
          try {
            taskResponse=await env.SA_ANIMATION_RUNTIME.fetch(new Request('https://sa-animation-runtime.internal/v1/source-packages',{
              method:'POST',
              headers:{
                'content-type':'application/zip',
                'idempotency-key':'psd2spine:'+sourceJobId,
                'x-sa-motion-brief':motionBrief,
                'x-sa-project-id':'psd2spine-'+sourceJobId,
                'cache-control':'no-store'
              },
              body:archive,
              signal:request.signal
            }));
            taskReceipt=await taskResponse.json().catch(()=>null);
          } catch (_) {
            return error('ANIMATION_RUNTIME_UNAVAILABLE','The private SA Animation Runtime could not accept the verified source ZIP.',502);
          }
          if(!taskResponse.ok)
            return error(taskReceipt?.error?.code||'ANIMATION_TASK_SUBMISSION_FAILED',
              taskReceipt?.error?.message||'SA Animation Runtime rejected the source ZIP.',taskResponse.status);
          if(!taskReceipt||taskReceipt.schema!=='symbiotyc.sa.animation-task-receipt/1'||
             typeof taskReceipt.taskId!=='string'||taskReceipt.sourceSha256!==actualSha||
             !['queued','accepted'].includes(taskReceipt.status))
            return error('ANIMATION_TASK_RECEIPT_INVALID','SA Runtime receipt does not match the accepted source ZIP.',502);
          return json({...receipt,animationTask:{
            schema:taskReceipt.schema,taskId:taskReceipt.taskId,status:taskReceipt.status,
            sourceSha256:taskReceipt.sourceSha256,replayed:taskReceipt.replayed===true
          }},200);
        }catch(_){return error('HOST_UNAVAILABLE','The private SA Agent Host could not accept the ZIP artifact.',502);}
      }

      // v2 streams original PSD/PSB bytes to the private Host. The Host then
      // calls the dedicated chunked psd-tools Worker using server credentials.
      if(!env.SA_AGENT_HOST||typeof env.SA_AGENT_HOST.fetch!=='function')
        return error('HOST_BINDING_UNAVAILABLE','The private SA Agent Host service binding is not configured.',503);
      if(typeof env.SA_AGENT_HOST_TOKEN!=='string'||env.SA_AGENT_HOST_TOKEN.length<32)
        return error('ORCHESTRATOR_NOT_CONFIGURED','The private Host service credential is not configured.',503);

      if(url.pathname==='/v2/convert'){
        if(!/^application\/octet-stream(?:;|$)/i.test(request.headers.get('content-type')||''))
          return error('CONTENT_TYPE','Use application/octet-stream for raw PSD/PSB bytes.',415);
        const fileName=request.headers.get('x-source-filename')||'';
        if(!validPsdFilename(fileName))return error('INVALID_FILENAME','X-Source-Filename must be a safe PSD/PSB basename.',422);
        const length=Number(request.headers.get('content-length')||0);
        if(length>MAX_PSD_BYTES)return error('PAYLOAD_TOO_LARGE','PSD/PSB source exceeds the 90 MiB request limit.',413);
        let sourceBytes;
        try{
          const raw=await request.arrayBuffer();
          if(raw.byteLength>MAX_PSD_BYTES)return error('PAYLOAD_TOO_LARGE','PSD/PSB source exceeds the 90 MiB request limit.',413);
          sourceBytes=new Uint8Array(raw);
        }catch(_){return error('INVALID_SOURCE','PSD/PSB request body could not be read.',400);}
        if(!validPsdHeader(sourceBytes))return error('INVALID_SOURCE','Request body must contain a valid PSD or PSB signature.',422);
        try{
          const upstream=await env.SA_AGENT_HOST.fetch(new Request('https://sa-agent.internal/v2/convert',{
            method:'POST',
            headers:{
              'authorization':'Bearer '+env.SA_AGENT_HOST_TOKEN,
              'content-type':'application/octet-stream',
              'x-source-filename':fileName,
              'cache-control':'no-store'
            },
            body:sourceBytes,
            signal:request.signal
          }));
          if(!upstream.ok){
            const body=await upstream.text();
            return new Response(body,{status:upstream.status,headers:{
              'content-type':upstream.headers.get('content-type')||'application/json',
              'cache-control':'no-store','x-content-type-options':'nosniff'
            }});
          }
          if(!(upstream.headers.get('content-type')||'').toLowerCase().includes('application/zip'))
            return error('INVALID_CONVERSION_ARTIFACT','The private Host did not return an application/zip artifact.',502);
          const result=await upstream.arrayBuffer();
          if(result.byteLength<22||result.byteLength>MAX_ZIP_BYTES)
            return error('INVALID_CONVERSION_ARTIFACT','The private Host ZIP is empty or exceeds the artifact limit.',502);
          const signature=new Uint8Array(result,0,4);
          if(signature[0]!==0x50||signature[1]!==0x4b)
            return error('INVALID_CONVERSION_ARTIFACT','The private Host response is not a ZIP archive.',502);
          const headers={
          'content-type':'application/zip',
            'content-disposition':'attachment; filename="photoshop-to-spine-4.3.zip"',
            'cache-control':'no-store','x-content-type-options':'nosniff'
          };
          for(const name of ['x-sa-agent-capability','x-sa-agent-job-id','x-sa-agent-source-sha256','x-sa-agent-result-sha256']){
            const value=upstream.headers.get(name);if(value)headers[name]=value;
          }
          return new Response(result,{status:200,headers});
        }catch(_){return error('HOST_UNAVAILABLE','The private SA Agent Host could not complete the conversion.',502);}
      }
      if(!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||''))
        return error('CONTENT_TYPE','Use application/json.',415);
      const length=Number(request.headers.get('content-length')||0);
      if(length>MAX_REQUEST_BYTES)return error('PAYLOAD_TOO_LARGE','Source envelope exceeds the 19 MiB request limit.',413);
      let bytes,payload;
      try{
        bytes=await request.arrayBuffer();
        if(bytes.byteLength>MAX_REQUEST_BYTES)return error('PAYLOAD_TOO_LARGE','Source envelope exceeds the 19 MiB request limit.',413);
        payload=JSON.parse(new TextDecoder().decode(bytes));
      }catch(_){return error('INVALID_JSON','Request body must be valid JSON.',400);}
      if(!payload||typeof payload!=='object'||!payload.source||!['psd','psb','psd2json-export'].includes(String(payload.source.format||'').toLowerCase())||
         !validSource(payload.source.envelope)||String(payload.source.envelope.source.format||'').toLowerCase()!==String(payload.source.format).toLowerCase()){
        return error('INVALID_SOURCE','A matching PSD/PSB or PSD2JSON source and supported versioned envelope are required.',422);
      }
      try{
        const upstream=await env.SA_AGENT_HOST.fetch(new Request('https://sa-agent.internal/v1/convert',{
          method:'POST',
          headers:{'authorization':'Bearer '+env.SA_AGENT_HOST_TOKEN,'content-type':'application/json','cache-control':'no-store'},
          body:bytes,
          signal:request.signal
        }));
        if(!upstream.ok){
          const body=await upstream.text();
          return new Response(body,{status:upstream.status,headers:{
            'content-type':upstream.headers.get('content-type')||'application/json',
            'cache-control':'no-store','x-content-type-options':'nosniff'
          }});
        }
          if(!(upstream.headers.get('content-type')||'').toLowerCase().includes('application/zip'))
          return error('INVALID_CONVERSION_ARTIFACT','The private Host did not return an application/zip artifact.',502);
        const result=await upstream.arrayBuffer();
        if(result.byteLength<22||result.byteLength>MAX_ZIP_BYTES)
          return error('INVALID_CONVERSION_ARTIFACT','The private Host ZIP is empty or exceeds the artifact limit.',502);
        const signature=new Uint8Array(result,0,4);
        if(signature[0]!==0x50||signature[1]!==0x4b)
          return error('INVALID_CONVERSION_

--- TRUNCATED ---
Response was ~6,197 tokens (limit: 6,000). Use more specific queries to reduce response size.