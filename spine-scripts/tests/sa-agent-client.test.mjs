import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import agentClient from '../sa-agent-client.js';
const { createAgentPsdClient } = agentClient;

const API='https://spine-psd-converter.spine-animator-f8692224.workers.dev';
const zip=new Uint8Array([0x50,0x4b,0x03,0x04,0,0,0,0]).buffer;
const zipSha=createHash('sha256').update(Buffer.from(zip)).digest('hex');
const psd=new Uint8Array(26);
psd.set([0x38,0x42,0x50,0x53,0,1]);
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});

test('SA Agent client uploads PSD chunks with server token and returns a stable ZIP URL',async()=>{
 const calls=[];
 const client=createAgentPsdClient({apiBase:API,token:'server-only-token-1234567890',pollIntervalMs:0,
  sleep:async()=>{},fetchImpl:async(url,init={})=>{
   calls.push({url,init});
   if(url===API+'/health')return json({service:'spine-psd-converter',enabled:true,engine:'psd-tools'});
   if(url===API+'/api/uploads')return json({uploadId:'a'.repeat(32),chunkSize:13,partCount:2},201);
   if(url===API+'/api/uploads/'+ 'a'.repeat(32) +'/0' || url===API+'/api/uploads/'+ 'a'.repeat(32) +'/1')return new Response(null,{status:204});
   if(url===API+'/api/uploads/'+ 'a'.repeat(32) +'/complete')return json({jobId:'b'.repeat(32),status:'queued'},202);
   if(url===API+'/api/jobs/'+ 'b'.repeat(32))return json({jobId:'b'.repeat(32),status:'succeeded',result:{engine:'psd-tools',layerCount:2,canvas:{width:10,height:20},sha256:zipSha}});
   if(url===API+'/api/jobs/'+ 'b'.repeat(32) +'/download')return new Response(zip,{status:200});
   throw new Error('Unexpected request '+url);
  }});
 const result=await client.convert({fileName:'hero.psd',bytes:psd});
 assert.equal(result.job.status,'succeeded');
 assert.equal(result.resultUrl,API+'/api/jobs/'+ 'b'.repeat(32) +'/download');
 assert.equal(result.bytes.byteLength,zip.byteLength);
 assert.equal(result.resultSha256,zipSha);
 assert.ok(calls.filter(x=>x.init.headers?.authorization==='Bearer server-only-token-1234567890').length>=5);
 assert.equal(calls.filter(x=>x.init.method==='PUT').length,2);
});

test('SA Agent client rejects ZIP bytes that do not match the server receipt hash',async()=>{
 const client=createAgentPsdClient({apiBase:API,token:'server-only-token-1234567890',pollIntervalMs:0,sleep:async()=>{},
  fetchImpl:async url=>{
   if(url===API+'/health')return json({service:'spine-psd-converter',enabled:true,engine:'psd-tools'});
   if(url===API+'/api/uploads')return json({uploadId:'a'.repeat(32),chunkSize:26,partCount:1},201);
   if(url===API+'/api/uploads/'+ 'a'.repeat(32) +'/0')return new Response(null,{status:204});
   if(url===API+'/api/uploads/'+ 'a'.repeat(32) +'/complete')return json({jobId:'b'.repeat(32),status:'queued'},202);
   if(url===API+'/api/jobs/'+ 'b'.repeat(32))return json({jobId:'b'.repeat(32),status:'succeeded',result:{engine:'psd-tools',layerCount:1,canvas:{width:1,height:1},sha256:'0'.repeat(64)}});
   if(url===API+'/api/jobs/'+ 'b'.repeat(32) +'/download')return new Response(zip,{status:200});
   throw new Error('Unexpected request '+url);
  }});
 await assert.rejects(client.convert({fileName:'hero.psd',bytes:psd}),/SHA-256 does not match/);
});

test('SA Agent client rejects missing server credentials before network access',()=>{
 let requests=0;
 assert.throws(()=>createAgentPsdClient({apiBase:API,fetchImpl:async()=>{requests++;}}),/service token/);
 assert.equal(requests,0);
});

test('SA Agent client rejects a non-PSD payload before upload',async()=>{
 const client=createAgentPsdClient({apiBase:API,token:'server-only-token-1234567890',fetchImpl:async()=>{throw new Error('must not call network');}});
 await assert.rejects(client.convert({fileName:'hero.psd',bytes:new Uint8Array(26).fill(1)}),/valid PSD or PSB/);
});
