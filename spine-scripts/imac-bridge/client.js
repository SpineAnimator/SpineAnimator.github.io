(() => {
  'use strict';
  const DEFAULT_BASE = globalThis.SA_IMAC_BRIDGE_BASE || 'http://127.0.0.1:8765';
  async function pair({baseUrl=DEFAULT_BASE,fetchImpl=globalThis.fetch}={}) {
    const response=await fetchImpl(baseUrl+'/v1/pair',{method:'GET',cache:'no-store'});
    if(!response.ok)throw new Error('iMac bridge pairing failed (HTTP '+response.status+').');
    const data=await response.json();
    if(typeof data.token!=='string'||!/^[a-f0-9]{64}$/.test(data.token))throw new Error('iMac bridge returned an invalid pairing token.');
    return data.token;
  }
  async function convert(file,{baseUrl=DEFAULT_BASE,token,fetchImpl=globalThis.fetch}={}) {
    if(!file||typeof file.arrayBuffer!=='function'||! /\.(psd|psb)$/i.test(file.name||''))throw new Error('Select a PSD or PSB file.');
    if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))throw new Error('iMac bridge session is not paired.');
    const bytes=await file.arrayBuffer();
    const response=await fetchImpl(baseUrl+'/v1/convert',{method:'POST',
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(file.name)},
      body:bytes,cache:'no-store'});
    if(!response.ok){
      const body=await response.json().catch(()=>({}));
      throw new Error(body?.error?.message||'iMac Photoshop conversion failed (HTTP '+response.status+').');
    }
    const blob=await response.blob();
    if(blob.size<22||blob.type!=='application/zip')throw new Error('iMac bridge returned an invalid conversion archive.');
    return {blob,jobId:response.headers.get('x-sa-job-id'),sourceSha256:response.headers.get('x-sa-source-sha256')};
  }
  const api=Object.freeze({DEFAULT_BASE,pair,convert});
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(typeof globalThis!=='undefined')globalThis.SAImacBridge=api;
})();
