/* Durable asynchronous client for the public Cloudflare planning API. */
(function(root,factory){
  const api=factory(root);
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.SpinePlannerClient=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(root){
  'use strict';
  const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const TRANSIENT_HTTP=new Set([408,425,429,500,502,503,504]);
  const DEFAULT_TIMEOUT_MS=20*60*1000+30*1000;
  const DEFAULT_REQUEST_TIMEOUT_MS=15000;
  const MAX_RESPONSE_BYTES=20*1024*1024;

  function transient(error){
    if(error?.remoteCode==='ANALYSIS_SCHEMA'||
       /ANALYSIS_SCHEMA|Invalid visual subject/i.test(String(error?.message||'')))return false;
    return error?.code==='NETWORK_ERROR'||error?.code==='NETWORK_TIMEOUT'||
      TRANSIENT_HTTP.has(error?.status);
  }
  function parseResponse(result,label){
    try{return JSON.parse(new TextDecoder().decode(result.bytes));}
    catch(_){throw Error(label+' returned malformed JSON.');}
  }
  function createRequestId(options){
    const value=options.requestId;
    if(value!==undefined){
      if(typeof value!=='string'||!UUID.test(value))throw Error('AI planner request ID must be a UUID.');
      return value;
    }
    if(typeof options.createRequestId==='function'){
      const generated=options.createRequestId();
      if(typeof generated==='string'&&UUID.test(generated))return generated;
      throw Error('AI planner request ID generator returned an invalid UUID.');
    }
    const cryptoImpl=options.crypto||root.crypto;
    if(typeof cryptoImpl?.randomUUID==='function')return cryptoImpl.randomUUID();
    throw Error('Secure AI planner request ID generation is unavailable.');
  }

  async function fetchPlannerWithRetry(body,options={}){
    if(typeof body!=='string')throw Error('AI planner request body must be JSON text.');
    if(typeof options.fetchLimited!=='function')throw Error('AI planner network adapter is unavailable.');
    const baseUrl=String(options.baseUrl||'').replace(/\/$/,'');
    if(!/^https:\/\//i.test(baseUrl))throw Error('AI planner API must use HTTPS.');
    const requestId=createRequestId(options);
    const timeoutMs=options.timeoutMs===undefined?DEFAULT_TIMEOUT_MS:options.timeoutMs;
    const requestTimeoutMs=options.requestTimeoutMs===undefined?DEFAULT_REQUEST_TIMEOUT_MS:options.requestTimeoutMs;
    const pollIntervalMs=options.pollIntervalMs===undefined?2500:options.pollIntervalMs;
    const maxAttempts=options.maxAttempts===undefined?3:options.maxAttempts;
    if(!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>DEFAULT_TIMEOUT_MS)
      throw Error('AI planner overall timeout is invalid.');
    if(!Number.isInteger(requestTimeoutMs)||requestTimeoutMs<1||requestTimeoutMs>60000)
      throw Error('AI planner request timeout is invalid.');
    if(!Number.isInteger(pollIntervalMs)||pollIntervalMs<0||pollIntervalMs>30000)
      throw Error('AI planner poll interval is invalid.');
    if(!Number.isInteger(maxAttempts)||maxAttempts<1||maxAttempts>3)
      throw Error('AI planner submit retry limit is invalid.');
    const now=options.now||Date.now;
    const sleep=options.sleep||((delay)=>new Promise(resolve=>root.setTimeout(resolve,delay)));
    const notify=typeof options.message==='function'?options.message:()=>{};
    const deadline=now()+timeoutMs;
    let receipt=null,lastError=null;

    // A retry of the submit POST reuses one request ID. Once a job ID is known,
    // all further recovery is GET-only: generation is never submitted twice.
    for(let attempt=1;attempt<=maxAttempts;attempt++){
      try{
        const submitted=await options.fetchLimited(baseUrl+'/api/plan-async',{
          method:'POST',
          headers:{'content-type':'application/json','X-Request-ID':requestId},
          body
        },MAX_RESPONSE_BYTES,'AI planner submit',requestTimeoutMs);
        receipt=parseResponse(submitted,'AI planner submit');
        break;
      }catch(error){
        lastError=error;
        if(attempt>=maxAttempts||!transient(error)||now()>=deadline)throw error;
        const delay=Number.isFinite(error?.retryAfterMs)&&error.retryAfterMs>0
          ?Math.min(error.retryAfterMs,60000):(attempt===1?800:1600);
        notify('AI planner submit interrupted; retry '+(attempt+1)+'/'+maxAttempts+': '+
          String(error.message||error).slice(0,140));
        await sleep(Math.min(delay,Math.max(0,deadline-now())));
      }
    }
    if(!receipt||!UUID.test(receipt.jobId||'')||
       !['queued','running'].includes(receipt.status))
      throw Error('AI planner returned an invalid async job receipt.');

    const jobId=receipt.jobId;
    const startedAt=now();
    while(now()<deadline){
      await sleep(Math.min(pollIntervalMs,Math.max(0,deadline-now())));
      if(now()>=deadline)break;
      let statusResponse;
      try{
        statusResponse=await options.fetchLimited(baseUrl+'/api/plan-status?id='+encodeURIComponent(jobId),{
          method:'GET'
        },MAX_RESPONSE_BYTES,'AI planner status',requestTimeoutMs);
      }catch(error){
        if(!transient(error)||now()>=deadline)throw error;
        notify('AI planner status check interrupted; continuing job '+jobId.slice(0,8)+
          ' without resubmitting.');
        continue;
      }
      const status=parseResponse(statusResponse,'AI planner status');
      if(status?.status==='complete'&&status.plan&&typeof status.plan==='object'){
        const bytes=new TextEncoder().encode(JSON.stringify(status.plan)).buffer;
        return{response:statusResponse.response,bytes,jobId,requestId};
      }
      if(status?.status==='failed'||status?.error){
        const detail=status.error?.message||
          (typeof status.error==='string'?status.error:'AI planning job failed.');
        throw Error(String(detail).slice(0,500));
      }
      if(!['queued','running','pending','in_progress'].includes(status?.status))
        throw Error('AI planner returned an unknown async job status.');
      notify('AI planning… '+Math.floor((now()-startedAt)/1000)+'s');
    }
    throw Error('AI planner planning job '+jobId+' exceeded the 20-minute 30-second job deadline.');
  }

  return{fetchPlannerWithRetry,transient,DEFAULT_TIMEOUT_MS,DEFAULT_REQUEST_TIMEOUT_MS};
});
