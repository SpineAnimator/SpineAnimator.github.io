import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const root=new URL("../../",import.meta.url);
const read=path=>readFile(new URL(path,root),"utf8");
test("Spine 3.8 converter keeps the required PSD export contract",async()=>{
 const html=await read("spine-scripts/index.html");
 for(const value of ["ag-psd@34.2.4","photopea.com","JSON.stringify({ environment: {} })","e.origin !== 'https://www.photopea.com'","postMessage(msg, 'https://www.photopea.com')","const PAD = 1","const SAME = 0.98","spine: '3.8.99'","const ADDITIVE =","similarity(o.img, img) >= SAME","function trim(","async function convert(file)"])
  assert.ok(html.includes(value),"missing Spine 3.8 contract: "+value);
});
