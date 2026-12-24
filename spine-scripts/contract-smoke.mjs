import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here=path.dirname(fileURLToPath(import.meta.url));
const html=fs.readFileSync(path.join(here,'index.html'),'utf8');
const app=fs.readFileSync(path.join(here,'app.js'),'utf8');
const handoff=fs.readFileSync(path.join(here,'sa-handoff.js'),'utf8');
const zip=fs.readFileSync(path.join(here,'zip-reader.js'),'utf8');
const inputTag=id=>{
  const match=html.match(new RegExp('<input id="'+id+'"[^>]*>'));
  assert.ok(match,'missing input '+id);
  return match[0];
};

assert.ok(html.includes('../psd2json-import.js'),'PSD2JSON JSON + PNG importer must be loaded');
assert.ok(html.includes('./zip-reader.js'),'bounded ZIP reader must be loaded');
assert.ok(!/ag-psd|agPsd|readPsd/.test(html+app),'legacy direct PSD parser must be removed');
assert.ok(html.includes('Parser provenance:'),'visible source provenance note is required');
assert.ok(html.includes('no independent flattened Photoshop composite'),'missing independent composite must be disclosed');
assert.ok(html.includes('Only the raster layers included by the PSD2JSON export'),'archive layer scope must be disclosed');
assert.ok(html.includes('app.js?v=20261222a'),'app.js cache key must match the reviewed source');
assert.ok(!html.includes('GitHub + Photoshop'),'misleading Photoshop branding must be absent');
assert.match(html,/accept="\.zip,\.png,application\/zip,image\/png"/,'only ZIP and PNG preview inputs may be accepted');
assert.match(inputTag('ignoreHidden'),/checked disabled/,'hidden layers must not be made selectable');
assert.ok(html.includes('./visibility-policy.js?v=20261222a'),'visibility policy must load before the app');
assert.ok(app.includes('SAZipReader.readZipEntries'),'ZIP reader must be used for archive input');
assert.ok(app.includes('SpinePSD2JSON.importFiles'),'PSD2JSON importer must validate JSON and PNG assets');
assert.ok(app.includes('sourceIndex=Number.isInteger(item.sourceIndex)'),'original PSD2JSON layer indices must be retained');
assert.ok(app.includes('item.hierarchy'),'source group hierarchy must be retained');
assert.ok(app.includes('originalFileName'),'original PSD/PSB basename must be retained separately');
assert.ok(app.includes("compositeAudit:{status:'not-checked'"),'PSD2JSON composition must not be reported as verified');
assert.ok(app.includes('hidden or omitted source layers cannot be reconstructed'),'omitted source layers must not be claimed as preserved');
assert.ok(app.includes('source-layer-map'),'UI must disclose source-layer metadata output');
assert.ok(app.includes('no non-static numeric transform keyframes'),'static plans must be rejected before ZIP export');
assert.ok(app.includes('API.exporter')&&app.includes('spine-generator.spine-animator-f8692224.workers.dev'),'export must use the selected generator Worker');
assert.ok(app.includes('API.planner')&&app.includes('spine-plan-api.spine-animator-f8692224.workers.dev'),'planning must use the selected planner Worker');
assert.ok(app.includes('Not release-ready'),'UI must not claim production completion');
assert.ok(app.includes('Spine Editor 4.3.26'),'native editor validation requirement must remain visible');

assert.ok(handoff.includes('symbiotyc.sa.source.v1'),'legacy source envelope compatibility must remain');
assert.ok(handoff.includes('symbiotyc.sa.source.v2'),'PSD2JSON source envelope v2 must be supported');
assert.ok(handoff.includes("format:'psd2json-export'"),'archive must be identified as PSD2JSON, not as PSD bytes');
assert.ok(handoff.includes('archiveSha256,archiveBytes:bytes.byteLength,originalFileName:input.originalFileName'),'ZIP digest and original PSD name must be separate provenance fields');
assert.ok(handoff.includes('sourceLayers.length > 1000'),'browser handoff must enforce the private SA source-layer limit');
assert.ok(handoff.includes('only visible layers may be raster attachments'),'SA handoff must reject hidden PNG attachments');
assert.ok(app.includes('Preserve each exported PSD2JSON layer name exactly'),'AI instructions must preserve exported names verbatim');
assert.ok(app.includes('never rename, merge or invent exported layers'),'AI instructions must prohibit source layer renaming/merging');
assert.ok(zip.includes('maxExpandedBytes')&&zip.includes('CRC checksum mismatch'),'ZIP reader must enforce expansion and CRC checks');

console.log(JSON.stringify({ok:true,checks:30,scope:'PSD2JSON ZIP browser pipeline contract'}));
