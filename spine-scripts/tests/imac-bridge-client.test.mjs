import test from 'node:test';
import assert from 'node:assert/strict';
await import('../imac-bridge/client.js');
const bridge = globalThis.SAImacBridge;

test('pair accepts only a 64-character bridge token',async()=>{
 const token='a'.repeat(64);
 assert.equal(await bridge.pair({fetchImpl:async()=>({ok:true,json:async()=>({token})})}),token);
 await assert.rejects(bridge.pair({fetchImpl:async()=>({ok:true,json:async()=>({token:'bad'})})}),/invalid pairing token/);
});
test('pair fails when local iMac bridge is unreachable',async()=>{
 await assert.rejects(bridge.pair({fetchImpl:async()=>({ok:false,status:503})}),/HTTP 503/);
});
test('convert requires PSD/PSB and a paired session',async()=>{
 await assert.rejects(bridge.convert({name:'image.png',arrayBuffer:async()=>new ArrayBuffer(8)},{token:'a'.repeat(64)}),/PSD or PSB/);
 await assert.rejects(bridge.convert({name:'image.psd',arrayBuffer:async()=>new ArrayBuffer(8)},{token:'bad'}),/not paired/);
});
test('convert sends original file bytes and accepts only ZIP response',async()=>{
 const file={name:'scene.psd',arrayBuffer:async()=>new Uint8Array([1,2,3]).buffer};
 let request;
 const result=await bridge.convert(file,{token:'b'.repeat(64),fetchImpl:async(url,options)=>{
  request={url,options};
  return {ok:true,blob:async()=>new Blob([new Uint8Array(24)],{type:'application/zip'}),
    headers:{get:name=>name==='x-sa-job-id'?'job-1':name==='x-sa-source-sha256'?'c'.repeat(64):null}};
 }});
 assert.equal(request.url,'http://127.0.0.1:8765/v1/convert');
 assert.equal(request.options.headers['X-File-Name'],'scene.psd');
 assert.equal(request.options.body.byteLength,3);
 assert.equal(result.jobId,'job-1');
});
test('convert rejects non-ZIP response',async()=>{
 const file={name:'scene.psb',arrayBuffer:async()=>new ArrayBuffer(8)};
 await assert.rejects(bridge.convert(file,{token:'c'.repeat(64),fetchImpl:async()=>({
  ok:true,blob:async()=>new Blob(['nope'],{type:'text/plain'}),headers:{get:()=>null}
 })}),/invalid conversion archive/);
});
