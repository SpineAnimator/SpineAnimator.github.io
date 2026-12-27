import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const root=new URL("../../",import.meta.url);
const read=path=>readFile(new URL(path,root),"utf8");

test("Spine 3.8 page has canonical, social and WebApplication metadata",async()=>{
 const html=await read("spine-scripts/index.html");
 assert.ok(html.includes('content="index,follow'));
 assert.ok(html.includes('href="https://spineanimator.github.io/spine-scripts/"'));
 assert.ok(html.includes('property="og:title"'));
 assert.ok(html.includes('name="twitter:card"'));
 const match=html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
 assert.ok(match);
 assert.equal(JSON.parse(match[1])["@type"],"WebApplication");
});

test("Spine 3.8 primary route exposes the browser PSD conversion contract",async()=>{
 const html=await read("spine-scripts/index.html");
 for(const value of ["PSD → Spine 3.8","ag-psd@34.2.4","photopea.com","const PAD = 1","const SAME = 0.98","spine: '3.8.99'","const ADDITIVE =","similarity(o.img, img) >= SAME","id=\"file\""])
  assert.ok(html.includes(value),"missing Spine 3.8 contract: "+value);
});

test("Cloud Photoshop UXP Spine 4.3 route remains available separately",async()=>{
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
