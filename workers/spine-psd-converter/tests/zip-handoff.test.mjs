import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import worker from '../worker.mjs';

const JOB_ID='a'.repeat(32);
const TOKEN='orchestrator-token-12345678901234567890';
const ORIGIN='https://spineanimator.github.io';
const ZIP=new Uint8Array([0x50,0x4b,0x03,0x04,...new Array(32).fill(5),0x50,0x4b,0x05,0x06,...new Array(18).fill(0)]);
const SHA=createHash('sha256').update(ZIP).digest('hex');

function environment({expectedSha=SHA,token=TOKEN,orchestratorStatus=200}={}) {
  const job={
    jobId:JOB_ID,status:'succeeded',sourceUploadId:'b'.repeat(32),sourceFileName:'source.psd',ip:'203.0.113.7',
    resultPartCount:1,resultSize:ZIP.byteLength,resultSha256:expectedSha,
    ip:'203.0.113.7'
  };
  const calls=[];
  const env={
    ALLOWED_ORIGIN:ORIGIN,
    SA_AGENT_ORCHESTRATOR_TOKEN:token,
    SA_AGENT_ORCHESTRATOR:{fetch:async request=>{
      const bytes=new Uint8Array(await request.clone().arrayBuffer());
      calls.push({request,bytes});
      return Response.json({schema:'symbiotyc.sa.zip-handoff.v1',status:'accepted',
        receiptId:'receipt-1',sourceJobId:JOB_ID,fileName:'source_spine.zip',
        bytes:bytes.length,sha256:SHA,receivedAt:'2026-12-29T00:00:00.000Z'},{status:orchestratorStatus});
    }},
    JOBS:{
      get:async(key,type)=>{
        if(key==='job:'+JOB_ID)return type==='json'?job:null;
        if(key==='upload:'+'b'.repeat(32))return type==='json'?{uploadId:'b'.repeat(32),ip:'203.0.113.7',fileName:'source.psd'}:null;
        if(key==='result:'+JOB_ID+':part:0')return type==='arrayBuffer'?ZIP.buffer.slice(0):null;
        return null;
      },
      put:async()=>{},
      delete:async()=>{}
    }
  };
  return {env,calls};
}
const request=()=>new Request('https://converter.example/api/jobs/'+JOB_ID+'/handoff',{
  method:'POST',headers:{origin:ORIGIN,'cf-connecting-ip':'203.0.113.7'}
});

test('converter forwards a completed ZIP server-to-server and returns matching SA receipt',async()=>{
  const {env,calls}=environment();
  const response=await worker.fetch(request(),env);
  assert.equal(response.status,200);
  const receipt=await response.json();
  assert.equal(receipt.status,'accepted');
  assert.equal(receipt.sha256,SHA);
  assert.equal(receipt.sourceJobId,JOB_ID);
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0].bytes,ZIP);
  assert.equal(calls[0].request.headers.get('authorization'),'Bearer '+TOKEN);
});

test('converter refuses ZIP whose stored bytes do not match the conversion receipt',async()=>{
  const {env,calls}=environment({expectedSha:'0'.repeat(64)});
  const response=await worker.fetch(request(),env);
  assert.equal(response.status,502);
  assert.equal(calls.length,0);
});

test('converter fails closed when the private Orchestrator binding or credential is absent',async()=>{
  const {env,calls}=environment();
  delete env.SA_AGENT_ORCHESTRATOR;
  const response=await worker.fetch(request(),env);
  assert.equal(response.status,503);
  assert.equal(calls.length,0);
});

test("health confirms the server-only Orchestrator binding and ZIP ingress readiness", async () => {
  const { env } = environment();
  env.SA_AGENT_ORCHESTRATOR = { fetch: async request => {
    assert.equal(new URL(request.url).pathname, "/health");
    return Response.json({ ok:true, zipIngressConfigured:true, hostBindingConfigured:true, hostCredentialConfigured:true, zipHostBindingConfigured:true });
  }};
  const response = await worker.fetch(new Request("https://converter.example/health", {
    headers:{origin:ORIGIN}
  }), env);
  const health = await response.json();
  assert.equal(health.handoffConfigured, true);
  assert.equal(JSON.stringify(health).includes(TOKEN), false);
});

test("health fails closed when Orchestrator ZIP ingress is not configured", async () => {
  const { env } = environment();
  env.SA_AGENT_ORCHESTRATOR = { fetch: async () =>
    Response.json({ ok:true, zipIngressConfigured:false, hostBindingConfigured:true, hostCredentialConfigured:true, zipHostBindingConfigured:true })
  };
  const response = await worker.fetch(new Request("https://converter.example/health", {
    headers:{origin:ORIGIN}
  }), env);
  const health = await response.json();
  assert.equal(health.handoffConfigured, false);
});
