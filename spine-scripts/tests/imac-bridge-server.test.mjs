import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const serverPath=path.resolve('imac-bridge/server.mjs');
const origin='https://spineanimator.github.io';

test('iMac bridge restricts origins, pairs browser memory token and validates PSD uploads',async t=>{
 const home=await mkdtemp(path.join(os.tmpdir(),'sa-imac-bridge-'));
 const port=18000+Math.floor(Math.random()*10000);
 const child=spawn(process.execPath,[serverPath],{env:{...process.env,HOME:home,SA_IMAC_BRIDGE_PORT:String(port)},stdio:'ignore'});
 t.after(async()=>{child.kill('SIGTERM');await Promise.race([once(child,'exit'),new Promise(r=>setTimeout(r,1000))]);await rm(home,{recursive:true,force:true});});
 const base='http://127.0.0.1:'+port;
 let health;
 for(let i=0;i<50;i++){
  try{health=await fetch(base+'/v1/health',{headers:{Origin:origin}});if(health.ok)break;}catch{}
  await new Promise(r=>setTimeout(r,50));
 }
 assert.equal(health?.status,200);
 const denied=await fetch(base+'/v1/pair',{headers:{Origin:'https://evil.example'}});
 assert.equal(denied.status,403);
 const paired=await fetch(base+'/v1/pair',{headers:{Origin:origin}});
 const {token}=await paired.json();
 assert.match(token,/^[a-f0-9]{64}$/);
 const noAuth=await fetch(base+'/v1/convert',{method:'POST',headers:{Origin:origin,'X-File-Name':'x.psd'},body:new Uint8Array([0x38,0x42,0x50,0x53,0,1,0,0])});
 assert.equal(noAuth.status,401);
 const badName=await fetch(base+'/v1/convert',{method:'POST',headers:{Origin:origin,Authorization:'Bearer '+token,'X-File-Name':'../bad.psd'},body:new Uint8Array([0x38,0x42,0x50,0x53,0,1,0,0])});
 assert.equal(badName.status,400);
 const badPsd=await fetch(base+'/v1/convert',{method:'POST',headers:{Origin:origin,Authorization:'Bearer '+token,'X-File-Name':'bad.psd'},body:new Uint8Array([1,2,3,4,0,1,0,0])});
 assert.equal(badPsd.status,422);
 const preflight=await fetch(base+'/v1/convert',{method:'OPTIONS',headers:{Origin:origin,'Access-Control-Request-Method':'POST','Access-Control-Request-Private-Network':'true'}});
 assert.equal(preflight.status,204);
 assert.equal(preflight.headers.get('access-control-allow-private-network'),'true');
 assert.match((await fetch(base+'/v1/health',{headers:{Origin:origin}})).headers.get('access-control-expose-headers')||'',/x-sa-source-sha256/);
});
