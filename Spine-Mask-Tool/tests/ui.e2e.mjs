import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, extname, sep } from "node:path";
import { execFileSync } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { deflateSync } from "node:zlib";

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE);
const root=resolve(process.cwd());
const mime={".html":"text/html",".js":"text/javascript",".css":"text/css",".json":"application/json",".png":"image/png"};
const server=createServer(async(req,res)=>{
 try{
  const pathname=decodeURIComponent(new URL(req.url,"http://127.0.0.1").pathname);
  let file=resolve(root,"."+pathname);
  if(pathname.endsWith("/"))file=resolve(file,"index.html");
  if(file!==root&&!file.startsWith(root+sep)){res.writeHead(403).end();return;}
  const data=await readFile(file);
  res.writeHead(200,{"content-type":mime[extname(file)]||"application/octet-stream"});
  res.end(data);
 }catch{res.writeHead(404).end("Not found");}
});
await new Promise(resolve=>server.listen(4173,"127.0.0.1",resolve));

function crc32(buffer){
 let crc=0xffffffff;
 for(const byte of buffer){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}
 return (crc^0xffffffff)>>>0;
}
function colorFixturePng(){
 const width=48,height=48,raw=Buffer.alloc(height*(1+width*4));
 for(let y=0;y<height;y++){
  const row=y*(1+width*4);raw[row]=0;
  for(let x=0;x<width;x++){
   const p=row+1+x*4;
   if(x>=8&&x<width-8&&y>=8&&y<height-8){
    const color=x<width/2?[220,20,20]:[20,20,220];
    raw[p]=color[0];raw[p+1]=color[1];raw[p+2]=color[2];raw[p+3]=255;
   }
  }
 }
 function chunk(type,data){
  const name=Buffer.from(type),out=Buffer.alloc(12+data.length);
  out.writeUInt32BE(data.length,0);name.copy(out,4);data.copy(out,8);
  out.writeUInt32BE(crc32(Buffer.concat([name,data])),8+data.length);
  return out;
 }
 const ihdr=Buffer.alloc(13);
 ihdr.writeUInt32BE(width,0);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=6;
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),
  chunk("IHDR",ihdr),chunk("IDAT",deflateSync(raw)),chunk("IEND",Buffer.alloc(0))]);
}
function skeleton(){
 return {
  skeleton:{spine:"4.3.26",images:"./images/"},
  bones:[{name:"root"},{name:"bodyBone",parent:"root"},{name:"eyesBone",parent:"root"}],
  slots:[
   {name:"body",bone:"bodyBone",attachment:"body"},
   {name:"eyes",bone:"eyesBone",attachment:"eyes"}
  ],
  skins:[{name:"default",attachments:{
   body:{body:{type:"region",path:"body",width:48,height:48,x:-18,y:0}},
   eyes:{eyes:{type:"region",path:"eyes",width:48,height:48,x:18,y:0}}
  }}],
  animations:{idle:{bones:{root:{translate:[{time:0,x:0,y:0},{time:1,x:0,y:0}]}}}}
 };
}

function meshSkeleton(){
 return {
  skeleton:{spine:"4.3.26",images:"./images/"},
  bones:[{name:"root"},{name:"bodyBone",parent:"root",x:-25},{name:"eyesBone",parent:"root",x:25}],
  slots:[{name:"body",bone:"bodyBone",attachment:"bodyMesh"},{name:"eyes",bone:"eyesBone",attachment:"eyesMesh"}],
  skins:[{name:"default",attachments:{
   body:{bodyMesh:{type:"mesh",path:"body",uvs:[0,0,1,0,1,1,0,1],triangles:[0,1,2,0,2,3],
    vertices:[-15,-20,15,-20,15,20,-15,20]}},
   eyes:{eyesMesh:{type:"mesh",path:"eyes",uvs:[0,0,1,0,1,1,0,1],triangles:[0,1,2,0,2,3],
    vertices:[1,2,-15,-20,1,1,2,15,-20,1,1,2,15,20,1,1,2,-15,20,1]}}
  }}],
  animations:{idle:{bones:{root:{translate:[{time:0,x:0,y:0},{time:1,x:0,y:0}]}}}}
 };
}
async function importMeshFixture(page){
 await page.locator("#project-files").setInputFiles([
  {name:"mesh-fixture.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(meshSkeleton()))},
  {name:"body.png",mimeType:"image/png",buffer:colorFixturePng()},
  {name:"eyes.png",mimeType:"image/png",buffer:colorFixturePng()}
 ]);
 await page.waitForFunction(()=>window.SpineMaskAgentControl?.getSelectableObjects()?.length===2);
}
function packedClipBoneIndices(clip){
 const result=new Set();let cursor=0;
 for(let i=0;i<clip.vertexCount;i++){
  const count=clip.vertices[cursor++];
  for(let j=0;j<count;j++){result.add(clip.vertices[cursor++]);cursor+=3;}
 }
 assert.equal(cursor,clip.vertices.length,"weighted clip vertex stream must be fully consumed");
 return result;
}
async function importFixture(page){
 await page.locator("#project-files").setInputFiles([
  {name:"fixture.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(skeleton()))},
  {name:"body.png",mimeType:"image/png",buffer:colorFixturePng()},
  {name:"eyes.png",mimeType:"image/png",buffer:colorFixturePng()}
 ]);
 await page.waitForFunction(()=>{
  const canvas=document.querySelector("#scene-preview");
  if(!canvas)return false;
  const data=canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height).data;
  let colored=0;
  for(let i=0;i<data.length;i+=4)if(data[i]>100||data[i+2]>100)colored++;
  return colored>500;
 });
}

function atlasSkeleton() {
 return {
  skeleton:{spine:"4.3.26",images:"./images/"},
  bones:[{name:"root"}],
  slots:[{name:"btn_again",bone:"root",attachment:"fr"}],
  skins:[{name:"default",attachments:{
   btn_again:{fr:{type:"region",path:"total win/editable/btn_again/fr",width:48,height:48}}
  }}],
  animations:{idle:{bones:{root:{translate:[{time:0,x:0,y:0},{time:1,x:0,y:0}]}}}}
 };
}
async function importAtlasFixture(page) {
 const atlas=[
  "TOTAL_WIN.png","size: 48, 48","format: RGBA8888",
  "filter: Linear,Linear","repeat: none","fr",
  "  rotate: false","  xy: 0, 0","  size: 48, 48",
  "  orig: 48, 48","  offset: 0, 0",""
 ].join("\n");
 await page.locator("#project-files").setInputFiles([
  {name:"total-win.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(atlasSkeleton()))},
  {name:"TOTAL_WIN.png",mimeType:"image/png",buffer:colorFixturePng()},
  {name:"total win.atlas",mimeType:"text/plain",buffer:Buffer.from(atlas)}
 ]);
 await page.waitForFunction(()=>{
  const canvas=document.querySelector("#scene-preview");
  if(!canvas)return false;
  const pixels=canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height).data;
  let colored=0;
  for(let i=0;i<pixels.length;i+=4)if(pixels[i]>100||pixels[i+2]>100)colored++;
  return colored>200;
 });
}
async function saveAtlasZip(download,outDir) {
 const path=resolve(outDir,download.suggestedFilename());
 await download.saveAs(path);
 const entries=execFileSync("unzip",["-Z1",path],{encoding:"utf8"}).trim().split(/\r?\n/);
 const jsonName=entries.find(name=>name.endsWith("-mask.json"));
 assert.ok(jsonName,"atlas ZIP must contain modified Spine JSON");
 const exported=JSON.parse(execFileSync("unzip",["-p",path,jsonName],{encoding:"utf8"}));
 return {path,entries,exported};
}
async function findSceneColorPoints(page){
 return page.evaluate(()=>{
  const canvas=document.querySelector("#scene-preview");
  const rect=canvas.getBoundingClientRect();
  const fit=Math.min(rect.width/canvas.width,rect.height/canvas.height);
  const drawWidth=canvas.width*fit,drawHeight=canvas.height*fit;
  const offsetX=(rect.width-drawWidth)/2,offsetY=(rect.height-drawHeight)/2;
  const data=canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height).data;
  const red=[],blue=[];
  for(let y=0;y<canvas.height;y++)for(let x=0;x<canvas.width;x++){
   const p=(y*canvas.width+x)*4;
   const r=data[p],g=data[p+1],b=data[p+2],a=data[p+3];
   if(a<150)continue;
   if(x<canvas.width/2&&r>120&&r>g*2&&r>b*2)red.push({x,y});
   if(x>=canvas.width/2&&b>120&&b>g*2&&b>r*2)blue.push({x,y});
  }
  const center=points=>{
   if(!points.length)return null;
   const bounds=points.reduce((box,p)=>({
    left:Math.min(box.left,p.x),right:Math.max(box.right,p.x),
    top:Math.min(box.top,p.y),bottom:Math.max(box.bottom,p.y)
   }),{left:Infinity,right:-Infinity,top:Infinity,bottom:-Infinity});
   return {x:Math.round((bounds.left+bounds.right)/2),y:Math.round((bounds.top+bounds.bottom)/2)};
  };
  const pos=point=>point?{x:offsetX+point.x*fit,y:offsetY+point.y*fit}:null;
  const redCenter=center(red),blueCenter=center(blue);
  return {red:pos(redCenter),blue:pos(blueCenter),
   raw:{red:redCenter,blue:blueCenter,redPixels:red.length,bluePixels:blue.length,
    rect:{width:rect.width,height:rect.height},canvas:{width:canvas.width,height:canvas.height},
    fit,offsetX,offsetY,drawWidth,drawHeight}};
 });
}
async function saveZip(download,outDir){
 const path=resolve(outDir,download.suggestedFilename());
 await download.saveAs(path);
 const entries=execFileSync("unzip",["-Z1",path],{encoding:"utf8"}).trim().split(/\r?\n/);
 const jsonName=entries.find(name=>name.endsWith("-mask.json"));
 assert.ok(jsonName,"result ZIP must contain the modified Spine skeleton JSON");
 assert.ok(entries.some(name=>/^images\/body\.png$/i.test(name)));
 assert.ok(entries.some(name=>/^images\/eyes\.png$/i.test(name)));
 const exported=JSON.parse(execFileSync("unzip",["-p",path,jsonName],{encoding:"utf8"}));
 const clips=exported.slots.filter(slot=>slot.attachment==="clip");
 assert.equal(clips.length,1,"adjacent selected slots must use one shared clipping attachment");
 const skin=exported.skins.find(item=>item.name==="default");
 const clip=skin?.attachments?.[clips[0].name]?.clip;
 assert.ok(clip,"shared clipping attachment must exist in the default skin");
 assert.equal(clip.end,"eyes","the shared clipping range must finish on the last selected slot");
 assert.equal(clip.type,"clipping");
 assert.ok(clip.vertexCount>=3&&clip.vertexCount<=240);
 assert.ok(clip.vertices.length>clip.vertexCount*2,
  "the one contour must use weighted vertices spanning the two selected bones");
 assert.ok(exported.animations?.idle,"original Spine animation must survive export");
 return {path,entries,exported,clip};
}

const browser=await chromium.launch({headless:true,args:["--no-sandbox","--disable-dev-shm-usage"]});
try{
 // The Bridge download must be the native one-click installer for the detected OS.
 for (const [platform, asset] of [
  ["MacIntel","Spine-Mask-Bridge-macOS.zip"],
  ["Win32","Spine-Mask-Bridge-Windows.exe"],
  ["Linux x86_64","Spine-Mask-Bridge-Linux.tar.gz"]
 ]) {
  const installPage=await browser.newPage({viewport:{width:1200,height:800}});
  await installPage.addInitScript(value=>{
   Object.defineProperty(navigator,"userAgentData",{get:()=>undefined,configurable:true});
   Object.defineProperty(navigator,"platform",{get:()=>value,configurable:true});
  },platform);
  await installPage.goto("http://127.0.0.1:4173/Spine-Mask-Tool/",{waitUntil:"domcontentloaded"});
  await installPage.waitForFunction(()=>document.querySelector("#bridge-install")?.textContent.includes("one-click"));
  const link=installPage.locator("#quick-install-bridge");
  assert.ok((await link.getAttribute("href"))?.endsWith(asset),
   "the installer link must match "+platform);
  assert.equal(await link.textContent(),"Download one-click installer");
  // The setup details live in the advanced panel, hidden in the default simple view.
  const help=await installPage.locator("#bridge-setup").textContent();
  assert.match(help,/do not install an extension or agent separately/i);
  assert.doesNotMatch(help,/INSTALL[.]command/);
  if(platform==="MacIntel")assert.match(help,/SpineMaskInstaller[.]app/);
  await installPage.close();
 }
 const page=await browser.newPage({acceptDownloads:true,viewport:{width:1440,height:900}});
 const errors=[];page.on("pageerror",error=>errors.push(String(error)));
 await page.goto("http://127.0.0.1:4173/Spine-Mask-Tool/",{waitUntil:"domcontentloaded"});
 assert.equal(await page.locator("#scene-select-mode").count(),0);
 assert.equal(await page.locator("#scene-color-mode").count(),0);
 assert.equal(await page.locator(".selection-panel").count(),1,
  "the hierarchy selection panel must be available in the default view");
 assert.equal(await page.locator("#selection-tree").count(),1,
  "the slot and attachment tree must be available without switching to agent mode");
 await importFixture(page);
 const selectable=await page.evaluate(()=>window.SpineMaskAgentControl?.getSelectableObjects()||[]);
 assert.ok(selectable.some(item=>item.slot==="body"&&item.attachment==="body")&&
  selectable.some(item=>item.slot==="eyes"&&item.attachment==="eyes"),
  "imported Spine slots must appear as explicit selectable objects");
 let picks=await findSceneColorPoints(page);
 assert.ok(picks.red&&picks.blue,"full assembled scene must display both slot textures in their original bone positions: "+JSON.stringify(picks.raw));
 const scene=page.locator("#scene-preview");
 await scene.click({position:picks.blue});
 await page.waitForFunction(()=>window.SpineMaskAgentControl?.getStatus()?.selectedColorRules===1);
 // Adding a color chip can resize the responsive preview; recalculate the
 // second pick against the current canvas rectangle, not its stale position.
 picks=await findSceneColorPoints(page);
 assert.ok(picks.red,"red target must remain visible after the first color sample");
 await scene.click({position:picks.red});
 await page.waitForTimeout(250);
 const diagnostics=await page.evaluate(()=>({
  status:window.SpineMaskAgentControl?.getStatus(),
  colors:window.SpineMaskAgentControl?.getColorSelections(),
  pick:window.SpineMaskAgentControl?.getScenePickDiagnostic()
 }));
 assert.equal(diagnostics.status?.selectedColorTargets,2,
  "Expected one picked color in each slot; picks="+JSON.stringify(picks)+" diagnostic="+JSON.stringify(diagnostics));
 const selected=diagnostics.status;
 assert.equal(selected.selectedColorRules,2);
 assert.equal(selected.selectedColorTargets,2);
 const outDir=await mkdtemp(resolve(tmpdir(),"spine-mask-connected-"));
 const downloadPromise=page.waitForEvent("download",{timeout:30000});
 await page.locator("#do-all").click();
 const download=await downloadPromise;
 const result=await saveZip(download,outDir);
 assert.ok(result.clip.vertexCount>=3);
 const generated=await page.evaluate(()=>window.SpineMaskAgentControl.getStatus());
 assert.equal(generated.result?.connectedContour,true,"output must be a connected contour");
 assert.ok(generated.result?.connectedBridgeCount>=1,"selected slot shapes must be connected by invisible bridges");
 assert.equal(generated.result?.slotMaskCount,1,"adjacent selected slots must use one shared clip");
 assert.match(await page.locator("#summary").textContent(),/ONE CONNECTED MASK/);
 // Real mesh regression: unweighted and weighted attachments must be rasterized
 // from their triangles/UVs, then their source bone influences transferred to
 // the shared clipping polygon.
 await page.reload({waitUntil:"domcontentloaded"});
 await importMeshFixture(page);
 const meshSelections=await page.evaluate(()=>window.SpineMaskAgentControl.setSelectedObjects([
  {slot:"body",attachment:"bodyMesh"},{slot:"eyes",attachment:"eyesMesh"}
 ]));
 assert.equal(meshSelections.length,2,"both Mesh attachments must resolve to exact selectable objects");
 const meshOutDir=await mkdtemp(resolve(tmpdir(),"spine-mask-mesh-"));
 const meshDownloadPromise=page.waitForEvent("download",{timeout:30000});
 await page.locator("#do-all").click();
 const meshDownload=await meshDownloadPromise;
 const meshResult=await saveZip(meshDownload,meshOutDir);
 const meshBones=packedClipBoneIndices(meshResult.clip);
 assert.ok(meshBones.has(1)&&meshBones.has(2),
  "weighted clipping vertices must retain both source Mesh bone influences");
 assert.ok(meshResult.clip.vertices.length>meshResult.clip.vertexCount*2,
  "Mesh clipping output must use Spine weighted-vertex encoding");
 // Atlas regression: the nested Spine path is packed as region "fr" in TOTAL_WIN.png.
 await page.reload({waitUntil:"domcontentloaded"});
 await importAtlasFixture(page);
 let atlasPicks=await findSceneColorPoints(page);
 assert.ok(atlasPicks.red&&atlasPicks.blue,"packed atlas artwork must render in full-scene preview");
 const atlasScene=page.locator("#scene-preview");
 await atlasScene.click({position:atlasPicks.blue});
 await page.waitForFunction(()=>window.SpineMaskAgentControl?.getStatus()?.selectedColorRules===1);
 atlasPicks=await findSceneColorPoints(page);
 await atlasScene.click({position:atlasPicks.red});
 await page.waitForFunction(()=>window.SpineMaskAgentControl?.getStatus()?.selectedColorRules===2);
 const atlasOutDir=await mkdtemp(resolve(tmpdir(),"spine-mask-atlas-"));
 const atlasDownloadPromise=page.waitForEvent("download",{timeout:30000});
 await page.locator("#do-all").click();
 const atlasDownload=await atlasDownloadPromise;
 const atlasZip=await saveAtlasZip(atlasDownload,atlasOutDir);
 assert.ok(atlasZip.entries.includes("images/TOTAL_WIN.png"),"packed page PNG must be preserved in ZIP");
 assert.ok(atlasZip.entries.includes("images/total win.atlas"),"atlas metadata must be preserved in ZIP");
 assert.equal(atlasZip.exported.skins[0].attachments.btn_again.fr.path,"fr",
  "exported attachment path must target the packed atlas region name");
 assert.equal(atlasZip.exported.slots.find(slot=>slot.attachment==="clip")?.attachment,"clip");
 // Native .spine import must use the local project picker and read referenced artwork.
 const nativePage=await browser.newPage({acceptDownloads:true,viewport:{width:1440,height:900}});
 const nativeResources={
  "skeleton.json":Buffer.from(JSON.stringify(skeleton())),
  "images/body.png":colorFixturePng(),
  "images/eyes.png":colorFixturePng()
 };
 const nativeEncoded=Object.fromEntries(Object.entries(nativeResources).map(([key,value])=>[key,value.toString("base64")]));
 await nativePage.addInitScript(({resources})=>{
  window.__nativeBridgeRequests=[];
  window.__nativeMaskChunks=[];
  window.__nativeMaskOutput=null;
  window.addEventListener("message",event=>{
   const request=event.data;
   if(event.source!==window||request?.channel!=="spine-mask-native-v1"||request.type!=="request")return;
   window.__nativeBridgeRequests.push(request.method);
   const response={channel:"spine-mask-native-v1",type:"response",id:request.id,ok:true,result:null};
   if(request.method==="ping")response.result={connected:true,protocol:"spinemask/1",platform:"Linux",
    capabilities:["multi-slot-clipping","weighted-clipping","atlas-region-page-textures"]};
   else if(request.method==="open_project")response.result={connected:true,open:false,reason:"no_unambiguous_open_spine_project"};
   else if(request.method==="choose_project")response.result={connected:true,open:true,session:"fixture-session",
    source:"fixture.spine",files:Object.entries(resources).map(([key,base64])=>{
     const binary=atob(base64);return {key,name:key.split("/").pop(),size:binary.length};
    })};
   else if(request.method==="read_chunk"){
    const base64=resources[request.params.key];
    if(!base64){response.ok=false;response.error="FILE_NOT_IN_CURRENT_PROJECT";}
    else{
     const binary=atob(base64),offset=request.params.offset;
     const chunk=binary.slice(offset,offset+48*1024);
     response.result={key:request.params.key,offset,total:binary.length,
      base64:btoa(chunk)};
    }
   }else if(request.method==="begin_result"){
    response.result={stage:"fixture-result-stage",status:"receiving"};
   }else if(request.method==="write_chunk"){
    const binary=atob(request.params.base64),offset=request.params.offset;
    window.__nativeMaskChunks.push({offset,binary});
    response.result={name:request.params.name,written:offset+binary.length};
   }else if(request.method==="commit_result"){
    const ordered=[...window.__nativeMaskChunks].sort((a,b)=>a.offset-b.offset);
    const joined=ordered.map(item=>item.binary).join("");
    const bytes=Uint8Array.from(joined,char=>char.charCodeAt(0));
    window.__nativeMaskOutput=JSON.parse(new TextDecoder().decode(bytes));
    response.result={saved:true,imported:true,opened:true,project:"fixture-mask.spine"};
   }else{response.ok=false;response.error="UNEXPECTED_BRIDGE_METHOD:"+request.method;}
   setTimeout(()=>window.postMessage(response,location.origin),0);
  });
 },{resources:nativeEncoded});
 await nativePage.goto("http://127.0.0.1:4173/Spine-Mask-Tool/",{waitUntil:"domcontentloaded"});
 await nativePage.locator("#project-files").setInputFiles({
  name:"fixture.spine",mimeType:"application/octet-stream",buffer:Buffer.from("native Spine project fixture")
 });
 await nativePage.waitForFunction(()=>{
  const canvas=document.querySelector("#scene-preview");
  if(!canvas)return false;
  const pixels=canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height).data;
  let colored=0;
  for(let i=0;i<pixels.length;i+=4)if(pixels[i]>100||pixels[i+2]>100)colored++;
  return colored>500;
 },{timeout:10000});
 const nativeBridgeCalls=await nativePage.evaluate(()=>window.__nativeBridgeRequests);
 assert.ok(nativeBridgeCalls.includes("choose_project"),
  "uploading .spine must ask the local Bridge to select the saved project");
 assert.ok(nativeBridgeCalls.includes("read_chunk"),
  "native import must read the skeleton and referenced images from the local project");
 assert.equal(nativeBridgeCalls.includes("begin_import"),false,
  "uploading only .spine bytes cannot provide the referenced local textures");
 assert.match(await nativePage.locator("#bridge-status").textContent(),/Project scene loaded/,
  "the complete project scene must be assembled after native import");
 const applyButton=nativePage.locator("#apply-to-spine");
 assert.equal(await applyButton.isDisabled(),true,"Apply stays disabled until a mask exists");
 const nativePicks=await findSceneColorPoints(nativePage);
 assert.ok(nativePicks.blue,"native scene exposes a selectable texture color");
 await nativePage.locator("#scene-preview").click({position:nativePicks.blue});
 await nativePage.waitForFunction(()=>window.SpineMaskAgentControl?.getStatus()?.selectedColorRules===1);
 const nativeMaskDownload=nativePage.waitForEvent("download",{timeout:30000});
 await nativePage.locator("#do-all").click();
 await nativeMaskDownload;
 assert.equal(await applyButton.isDisabled(),false,"Apply enables after Make Mask");
 await applyButton.click();
 await nativePage.waitForFunction(()=>/Mask applied/.test(document.querySelector("#bridge-status")?.textContent||""));
 const roundTrip=await nativePage.evaluate(()=>window.__nativeMaskOutput);
 assert.ok(roundTrip,"Apply sends completed Spine JSON through native Bridge");
 assert.deepEqual(roundTrip.animations,skeleton().animations,"animation timelines survive");
 assert.deepEqual(roundTrip.bones,skeleton().bones,"bones and hierarchy survive");
 for(const slot of skeleton().slots)assert.ok(roundTrip.slots.some(item=>item.name===slot.name&&item.bone===slot.bone),"original slots survive");
 const originalSkin=roundTrip.skins.find(item=>item.name==="default");
 assert.equal(originalSkin.attachments.body.body.path,"body","body texture path survives");
 assert.equal(originalSkin.attachments.eyes.eyes.path,"eyes","eyes texture path survives");
 assert.equal(roundTrip.slots.filter(slot=>slot.attachment==="clip").length,1,"one clipping attachment is added");
 await nativePage.close();
 // A legacy installed host must produce explicit restart-and-reinstall guidance.
 const outdatedPage=await browser.newPage({viewport:{width:1440,height:900}});
 await outdatedPage.addInitScript(()=>{
  window.__outdatedBridgeCalls=[];
  window.addEventListener("message",event=>{
   const request=event.data;
   if(event.source!==window||request?.channel!=="spine-mask-native-v1"||request.type!=="request")return;
   window.__outdatedBridgeCalls.push(request.method);
   const response={channel:"spine-mask-native-v1",type:"response",id:request.id,ok:true,
    result:{connected:true,protocol:"spinemask/1",platform:"Darwin",
     capabilities:["multi-slot-clipping","weighted-clipping"]}};
   setTimeout(()=>window.postMessage(response,location.origin),0);
  });
 });
 await outdatedPage.goto("http://127.0.0.1:4173/Spine-Mask-Tool/",{waitUntil:"domcontentloaded"});
 await outdatedPage.locator("#project-files").setInputFiles({
  name:"legacy-fixture.spine",mimeType:"application/octet-stream",buffer:Buffer.from("native Spine project fixture")
 });
 await outdatedPage.waitForFunction(()=>/Bridge update required/.test(document.querySelector("#status")?.textContent||""));
 const upgradeMessage=await outdatedPage.locator("#status").textContent();
 assert.match(upgradeMessage,/Cmd\+Q/,
  "outdated Bridge guidance must tell macOS users to quit the dedicated browser completely");
 assert.match(upgradeMessage,/run the latest Bridge installer again/i,
  "outdated Bridge guidance must explain that the installer must be rerun");
 assert.equal(await outdatedPage.locator("#bridge-install").textContent(),"Update Bridge");
 assert.match(await outdatedPage.locator("#bridge-install").getAttribute("href"),/Spine-Mask-Bridge-/);
 const outdatedCalls=await outdatedPage.evaluate(()=>window.__outdatedBridgeCalls);
 assert.deepEqual(outdatedCalls,["ping"],
  "the app must refuse project import when the required atlas capability is absent");
 await outdatedPage.close();
 assert.deepEqual(errors,[]);
 assert.deepEqual(errors,[]);
 console.log(JSON.stringify({
  workflow:"scene-eyedropper-two-slots-one-connected-mask-and-mesh-triangle-influence-transfer",
  selectedTargets:selected.selectedColorTargets,selectedColors:selected.selectedColorRules,
  clippingSlots:result.exported.slots.filter(slot=>slot.attachment==="clip").length,
  vertices:result.clip.vertexCount,weightedVertices:result.clip.vertices.length,meshVertices:meshResult.clip.vertexCount,meshBoneIndices:[...meshBones],
  zipEntries:result.entries
 }));
}finally{
 await browser.close();
 await new Promise(resolve=>server.close(resolve));
}
