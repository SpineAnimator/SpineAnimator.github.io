import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const root=new URL("../../",import.meta.url);
const read=path=>readFile(new URL(path,root),"utf8");
test("primary converter accepts PSD and PSB from a mobile file picker and auto-processes",async()=>{
 const html=await read("spine-scripts/index.html");
 const app=await read("spine-scripts/upload-app.js");
 const client=await read("spine-scripts/converter-client.js");
 for(const value of ['accept=".psd,.psb,application/octet-stream"','id="file"','iPhone','upload-app.js'])
  assert.ok(html.includes(value),"missing mobile upload contract: "+value);
 assert.ok(app.includes("addEventListener('change'"));
 assert.ok(app.includes("client.uploadFile(file"));
 assert.ok(client.includes("async function uploadFile(file, options)"));
 assert.ok(client.includes("file.slice(start"));
 assert.ok(client.includes("/api/uploads/"));
 assert.ok(client.includes("/complete"));
 assert.ok(client.includes("pollJob(createdJob.jobId"));
 assert.doesNotMatch(html+app,/ag-psd|photopea\.com/i);
});
