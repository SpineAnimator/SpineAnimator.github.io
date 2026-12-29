'use strict';

const DEFAULT_API='https://spine-psd-converter.spine-animator-f8692224.workers.dev';
const MAX_BYTES=90*1024*1024;
const JOB_ID=/^[a-f0-9]{32}$/;

function fail(message){throw new Error('SA PSD API: '+message);}
function asBytes(value){
 if(value instanceof Uint8Array)return value;
 if(value instanceof ArrayBuffer)return new Uint8Array(value);
 if(ArrayBuffer.isView(value))return new Uint8Array(value.buffer,value.byteOffset,value.byteLength);
 fail('PSD/PSB bytes are required');
}
function validateSource(fileName,value){
 const bytes=asBytes(value);
 if(typeof fileName!=='string'||!/\.(?:psd|psb)$/i.test(fileName)||/[\\/\0]/.test(fileName)||fileName.length>180)
  fail('fileName must be a safe PSD/PSB basename');
 if(bytes.byteLength<26||bytes.byteLength>MAX_BYTES)fail('source size must be between 26 bytes and 90 MiB');
 if(String.fromCharCode(...bytes.subarray(0,4))!=='8BPS'||![1,2].includes((bytes[4]<<8)|bytes[5]))
  fail('source must have a valid PSD or PSB signature');
 return bytes;
}
function createAgentPsdClient(options={}){
 const base=String(options.apiBase||DEFAULT_API).replace(/\/+$/,'');
 let parsed;
 try{parsed=new URL(base);}catch{fail('API base URL is invalid');}
 if(parsed.protocol!=='https:'||parsed.username||parsed.password||parsed.search||parsed.hash)fail('API base URL must be clean HTTPS');
 const token=String(options.token||'');
 if(token.length<20||/[\r\n]/.test(token))fail('server service token is required');
 const fetchImpl=options.fetchImpl||globalThis.fetch;
 if(typeof fetchImpl!=='function')fail('fetch is unavailable');
 const chunkSize=Number.isSafeInteger(options.chunkSize)?Math.max(1,Math.min(2*1024*1024,options.chunkSize)):2*1024*1024;
 const timeoutMs=Number.isSafeInteger(options.timeoutMs)?options.timeoutMs:10*60*1000;
 const pollIntervalMs=Number.isSafeInteger(options.pollIntervalMs)?options.pollIntervalMs:5000;
 const now=options.now||Date.now;
 const sleep=options.sleep||((ms)=>new Promise(resolve=>setTimeout(resolve,ms)));
 async function request(url,init={},label='request'){
  const response=await fetchImpl(url,{...init,headers:{...(init.headers||{}),authorization:'Bearer '+token}});
  if(!response.ok){
   let detail='';try{const body=await response.json();detail=body.error?.message||body.error||body.message||'';}catch{}
   fail(label+' failed (HTTP '+response.status+')'+(detail?': '+String(detail).slice(0,240):''));
  }
  return response;
 }
 async function readJson(response,label){
  try{return await response.json();}catch{fail(label+' returned invalid JSON');}
 }
 async function convert({fileName,bytes,onProgress=()=>{}}={}){
  const source=validateSource(fileName,bytes);
  const health=await readJson(await request(base+'/health',{method:'GET'},'health check'),'health check');
  if(health.service!=='spine-psd-converter'||health.enabled!==true||health.engine!=='psd-tools')
   fail('converter is not ready for psd-tools layer extraction');
  const created=await readJson(await request(base+'/api/uploads',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({fileName,size:source.byteLength})},'create upload'),'create upload');
  if(!/^[a-f0-9]{32}$/.test(String(created.uploadId||''))||!Number.isSafeInteger(created.chunkSize)||created.chunkSize<1||
    !Number.isSafeInteger(created.partCount)||created.partCount<1||created.partCount!==Math.ceil(source.byteLength/created.chunkSize))
   fail('server returned invalid upload parameters');
  const uploadedParts=[];
  for(let index=0;index<created.partCount;index++){
   const start=index*created.chunkSize,end=Math.min(source.byteLength,start+created.chunkSize);
   const chunk=source.subarray(start,end);
   onProgress({stage:'uploading',uploadedBytes:end,totalBytes:source.byteLength,part:index+1,parts:created.partCount});
   await request(base+'/api/uploads/'+created.uploadId+'/'+index,{method:'PUT',headers:{'content-type':'application/octet-stream'},body:chunk},'upload chunk '+(index+1));
   uploadedParts.push(index);
  }
  const queued=await readJson(await request(base+'/api/uploads/'+created.uploadId+'/complete',{
   method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({uploadedParts})
  },'queue conversion'),'queue conversion');
  if(!JOB_ID.test(String(queued.jobId||'')))fail('server returned invalid job ID');
  const deadline=now()+timeoutMs;
  let job;
  while(now()<deadline){
   job=await readJson(await request(base+'/api/jobs/'+queued.jobId,{method:'GET',cache:'no-store'},'job status'),'job status');
   onProgress({stage:job.status,job});
   if(job.status==='failed')fail((job.error?.code||'CONVERSION_FAILED')+': '+(job.error?.message||'server conversion failed'));
   if(job.status==='succeeded')break;
   if(!['queued','processing'].includes(job.status))fail('unexpected conversion state '+job.status);
   await sleep(Math.min(pollIntervalMs,Math.max(0,deadline-now())));
  }
  if(job?.status!=='succeeded')fail('conversion job timed out');
  const resultUrl=base+'/api/jobs/'+queued.jobId+'/download';
  const resultResponse=await request(resultUrl,{method:'GET',cache:'no-store'},'download Spine ZIP');
  const resultBytes=await resultResponse.arrayBuffer();
  const signature=new Uint8Array(resultBytes,0,Math.min(4,resultBytes.byteLength));
  if(signature.length!==4||signature[0]!==0x50||signature[1]!==0x4b||signature[2]!==0x03||signature[3]!==0x04)
   fail('conversion result is not a ZIP archive');
  if(!/^[a-f0-9]{64}$/i.test(String(job.result?.sha256||''))||!globalThis.crypto?.subtle)
   fail('server result hash or WebCrypto is unavailable');
  const digest=new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',resultBytes));
  const resultSha256=Array.from(digest,value=>value.toString(16).padStart(2,'0')).join('');
  if(resultSha256!==String(job.result.sha256).toLowerCase())fail('downloaded ZIP SHA-256 does not match the server receipt');
  return {job,resultUrl,bytes:resultBytes,health,resultSha256};
 }
 return Object.freeze({convert});
}
const api={createAgentPsdClient};
if(typeof module==='object'&&module.exports)module.exports=api;
if(typeof globalThis!=='undefined')globalThis.SASpineAgentAPI=api;
