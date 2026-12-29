import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here=path.dirname(fileURLToPath(import.meta.url));
const html=fs.readFileSync(path.join(here,'index.html'),'utf8');
const app=fs.readFileSync(path.join(here,'upload-app.js'),'utf8');
const client=fs.readFileSync(path.join(here,'converter-client.js'),'utf8');
const handoff=fs.readFileSync(path.join(here,'sa-handoff.js'),'utf8');
const agentClient=fs.readFileSync(path.join(here,'sa-agent-client.js'),'utf8');
const worker=fs.readFileSync(path.join(here,'../workers/spine-psd-converter/worker.mjs'),'utf8');

assert.ok(html.includes('PSD / PSB → Spine layers'),'mobile PSD upload page is missing');
assert.ok(html.includes('accept=".psd,.psb,application/octet-stream"'),'file picker must accept PSD and PSB');
assert.ok(html.includes('iPhone'),'iPhone upload guidance is missing');
assert.ok(html.includes('upload-app.js'),'automatic upload app must be loaded');
assert.ok(app.includes("addEventListener('change'"),'file selection must trigger processing automatically');
assert.ok(html.includes('id="dropzone"'),'full-page drop zone must exist');
assert.ok(app.includes("addEventListener('dragover'"),'the page must accept dragover');
assert.ok(app.includes("addEventListener('drop'"),'dropped PSD/PSB files must trigger conversion');
assert.ok(app.includes('client.uploadFile(file'),'selected file must upload to the server');
assert.ok(app.includes("receipt.engine !== 'psd-tools'"),'result must require the psd-tools raw layer export receipt');
assert.ok(client.includes("health.engine !== 'psd-tools'"),'health check must require the psd-tools engine');
assert.ok(client.includes("health.compositing !== false"),'health check must reject compositing');
assert.ok(client.includes("health.imageMagick !== false"),'health check must reject ImageMagick');
assert.ok(html.includes('8-bit PSD/PSB'),'8-bit-only source limit must be visible to users');
assert.ok(html.includes('без композитинга'),'the page must state that layers are exported without compositing');
assert.ok(client.includes('async function uploadFile(file, options)'),'chunked upload client is missing');
assert.ok(client.includes('/api/uploads/'),'chunked upload endpoint is missing');
assert.ok(client.includes('pollJob(queued.jobId'),'upload must wait for server processing');
assert.ok(handoff.includes('symbiotyc.sa.source.v1'),'existing SA source handoff contract must remain intact');
assert.doesNotMatch(html+app,/ag-psd|agPsd|readPsd|photopea\.com/i,'browser PSD parser and Photopea must not load on the primary route');


assert.ok(html.includes('id="dropzone"'),'full-page drag-and-drop zone must exist');
assert.ok(app.includes("addEventListener('dragover'"),'dropzone must accept dragover');
assert.ok(app.includes("addEventListener('drop'"),'dropzone must process dropped PSD/PSB files');
assert.ok(agentClient.includes('createAgentPsdClient'),'the server-side SA Agent API client must export its documented factory');
assert.ok(!html.includes('sa-agent-client.js')&&!app.includes('window.SASpineAgentAPI'),'the private-token SA Agent client must never be loaded into the public browser');
assert.ok(app.includes('resultUrl'),'successful conversion must expose a stable ZIP result URL');

console.log(JSON.stringify({ok:true,checks:22,scope:'full-page PSD/PSB drag-and-drop plus SA Agent API'}));
