import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../workers/spine-psd-converter/worker.mjs';

const ORIGIN = 'https://spineanimator.github.io';
class MemoryKV {
  constructor(){this.values=new Map();}
  async get(key,type){const value=this.values.get(key);if(value===undefined)return null;if(type==='json')return typeof value==='string'?JSON.parse(value):value;if(type==='arrayBuffer'){const bytes=value instanceof Uint8Array?value:Buffer.from(String(value));return bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);}return String(value);}
  async put(key,value){this.values.set(key,value);}
  async delete(key){this.values.delete(key);}
  async list({prefix}){return{keys:[...this.values.keys()].filter(name=>name.startsWith(prefix)).map(name=>({name}))};}
}
function req(path,{method='GET',body,headers={}}={}) {
  return new Request('https://converter.test'+path,{method,headers:{origin:ORIGIN,'cf-connecting-ip':'203.0.113.42',...headers},body});
}
function env(){return{ALLOWED_ORIGIN:ORIGIN,ALLOWED_REPOSITORY:'SpineAnimator/SpineAnimator.github.io',ALLOWED_WORKFLOW_REF:'SpineAnimator/SpineAnimator.github.io/.github/workflows/psd-to-spine.yml@refs/heads/main',OIDC_AUDIENCE:'2spine-psd-converter',JOBS:new MemoryKV(),ADOBE_API_ENABLED:'false'};}

test('iPhone upload endpoint accepts PSD and PSB and advertises native Adobe processing',async()=>{
 const e=env(); e.ADOBE_API_ENABLED='true';
 for(const fileName of ['artwork.psd','artwork.psb']){
  const response=await worker.fetch(req('/api/uploads',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({fileName,size:64})}),e);
  assert.equal(response.status,201);
  const upload=await response.json();
  assert.match(upload.uploadId,/^[a-f0-9]{32}$/);
  assert.equal(upload.partCount,1);
 }
 const health=await worker.fetch(req('/health'),e);
 const data=await health.json();
 assert.equal(data.enabled,true);
 assert.equal(data.engine,'Adobe Photoshop UXP');
});

test('iPhone upload rejects wrong origin, invalid extension and files above 90 MiB',async()=>{
 const e=env();
 const wrong=await worker.fetch(new Request('https://converter.test/api/uploads',{method:'POST',headers:{origin:'https://evil.example','content-type':'application/json'},body:JSON.stringify({fileName:'a.psd',size:64})}),e);
 assert.equal(wrong.status,403);
 const ext=await worker.fetch(req('/api/uploads',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({fileName:'a.zip',size:64})}),e);
 assert.equal(ext.status,400);
 const big=await worker.fetch(req('/api/uploads',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({fileName:'a.psb',size:90*1024*1024+1})}),e);
 assert.equal(big.status,413);
});

test('Adobe can read a PSD through a random expiring Worker URL without exposing KV upload keys',async()=>{
 const e=env(), token='A'.repeat(43), jobId='b'.repeat(32), uploadId='c'.repeat(32);
 await e.JOBS.put('job:'+jobId,JSON.stringify({jobId,status:'processing',sourceUploadId:uploadId,adobeSourceToken:token}));
 await e.JOBS.put('upload:'+uploadId,JSON.stringify({uploadId,status:'queued',partCount:2,size:4,fileName:'source.psd'}));
 await e.JOBS.put('upload:'+uploadId+':part:0',Uint8Array.from([56,66]));
 await e.JOBS.put('upload:'+uploadId+':part:1',Uint8Array.from([80,83]));
 await e.JOBS.put('adobe-source:'+token,JSON.stringify({jobId}));
 const response=await worker.fetch(req('/internal/adobe-source/'+token),e);
 assert.equal(response.status,200);
 assert.equal(response.headers.get('cache-control'),'private, no-store');
 assert.deepEqual([...new Uint8Array(await response.arrayBuffer())],[56,66,80,83]);
 await e.JOBS.delete('adobe-source:'+token);
 const revoked=await worker.fetch(req('/internal/adobe-source/'+token),e);
 assert.equal(revoked.status,404);
});

test('PSD/PSB upload stays disabled until Adobe API readiness is explicitly enabled',async()=>{
 const e=env();
 const response=await worker.fetch(req('/api/uploads',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({fileName:'artwork.psd',size:64})}),e);
 assert.equal(response.status,503);
 const health=await worker.fetch(req('/health'),e);
 assert.equal((await health.json()).enabled,false);
});
