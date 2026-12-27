import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const root=new URL("../../",import.meta.url);
const read=path=>readFile(new URL(path,root),"utf8");
test("Spine 3.8 converter keeps the required PSD export contract",async()=>{
 const html=await read("spine-scripts/index.html");
 assert.match(html,/ag-psd@34\\.2\\.4/);
 assert.match(html,/photopea\\.com/);
 assert.match(html,/const PAD = 1/);
 assert.match(html,/const SAME = 0\\.98/);
 assert.match(html,/spine: '3\\.8\\.99'/);
 assert.match(html,/const ADDITIVE =/);
 assert.match(html,/similarity\\(o\\.img, img\\) >= SAME/);
 assert.match(html,/function trim\\(/);
 assert.match(html,/async function convert\\(file\\)/);
});
