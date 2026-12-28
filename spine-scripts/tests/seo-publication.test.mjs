import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const root=new URL("../../",import.meta.url);
const read=path=>readFile(new URL(path,root),"utf8");

test("Spine Scripts page exposes mobile PSD/PSB upload metadata",async()=>{
 const html=await read("spine-scripts/index.html");
 assert.ok(html.includes('content="index,follow'));
 assert.ok(html.includes('href="https://spineanimator.github.io/spine-scripts/"'));
 assert.ok(html.includes('property="og:title"'));
 assert.ok(html.includes('name="twitter:card"'));
 const match=html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
 assert.ok(match);
 assert.equal(JSON.parse(match[1])["@type"],"WebApplication");
 assert.ok(html.includes('accept=".psd,.psb,application/octet-stream"'));
 assert.ok(html.includes('iPhone'));
 assert.ok(html.includes('upload-app.js'));
 assert.doesNotMatch(html,/ag-psd|photopea\.com/i);
});

test("Spine Scripts page auto-uploads the selected file and displays the server ZIP",async()=>{
 const html=await read("spine-scripts/index.html");
 const app=await read("spine-scripts/upload-app.js");
 const client=await read("spine-scripts/converter-client.js");
 assert.ok(html.includes('id="file"'));
 assert.ok(app.includes("addEventListener('change'"));
 assert.ok(app.includes("client.uploadFile(file"));
 assert.ok(app.includes("URL.createObjectURL"));
 assert.ok(client.includes("async function uploadFile(file, options)"));
 assert.ok(client.includes("/api/uploads/"));
 assert.ok(client.includes("/complete"));
 assert.ok(client.includes("pollJob(createdJob.jobId"));
});

test("Cloud Photoshop URL converter remains separately available",async()=>{
 const html=await read("cloud-psd-to-spine43/index.html");
 const app=await read("spine-scripts/app.js");
 const client=await read("spine-scripts/converter-client.js");
 assert.ok(html.includes("Cloud Photoshop"));
 assert.ok(html.includes("UXP .psjs"));
 assert.ok(html.includes("../spine-scripts/converter-client.js"));
 assert.ok(html.includes("../spine-scripts/app.js"));
 assert.ok(html.includes("../psd2spine-archive.js"));
 assert.ok(app.includes("client.convertSource"));
 assert.ok(client.includes("checkHealth"));
 assert.doesNotMatch(html+app+client,/ag-psd|agPsd|readPsd|parsePsd\s*\(/i);
});

test("robots and sitemap publish four canonical routes",async()=>{
 const robots=await read("robots.txt");
 const sitemap=await read("sitemap.xml");
 assert.ok(robots.includes("Sitemap: https://spineanimator.github.io/sitemap.xml"));
 for(const route of [
  "https://spineanimator.github.io/",
  "https://spineanimator.github.io/Spine-Mask-Tool/",
  "https://spineanimator.github.io/spine-scripts/",
  "https://spineanimator.github.io/cloud-psd-to-spine43/"
 ]) assert.ok(sitemap.includes("<loc>"+route+"</loc>"),"missing sitemap route: "+route);
 assert.equal((sitemap.match(/<loc>/g)||[]).length,4);
});
