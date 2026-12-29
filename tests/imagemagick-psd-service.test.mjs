import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../workers/spine-psd-converter/worker.mjs';

const ORIGIN = 'https://spineanimator.github.io';
class MemoryKV {
  constructor(){this.values=new Map();}
  async get(key,type){const value=this.values.get(key);if(value===undefined)return null;if(type==='json')return JSON.parse(String(value));return String(value);}
  async put(key,value){this.values.set(key,value);}
  async delete(key){this.values.delete(key);}
  async list({prefix}){return{keys:[...this.values.keys()].filter(name=>name.startsWith(prefix)).map(name=>({name}))};}
}
function req(path,{method='GET',body,headers={}}={}) {
  return new Request('https://converter.test'+path,{method,headers:{origin:ORIGIN,'cf-connecting-ip':'203.0.113.42',...headers},body});
}
function env(){return{ALLOWED_ORIGIN:ORIGIN,ALLOWED_REPOSITORY:'SpineAnimator/SpineAnimator.github.io',ALLOWED_WORKFLOW_REF:'SpineAnimator/SpineAnimator.github.io/.github/workflows/psd-to-spine.yml@refs/heads/main',OIDC_AUDIENCE:'2spine-psd-converter',JOBS:new MemoryKV(),ADOBE_API_ENABLED:'false'};}

test('iPhone upload endpoint accepts PSD and PSB and advertises native Adobe processing',async()=>{
 const e=env();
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
