// Live public-site regression for the manual hierarchy selection and combined clipping mask.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {execFileSync} from "node:child_process";
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE);
const launchOptions={headless:true,args:["--no-sandbox","--disable-dev-shm-usage"]};
if(process.env.CHROME_PATH)launchOptions.executablePath=process.env.CHROME_PATH;
const browser=await chromium.launch(launchOptions);
const page=await browser.newPage({acceptDownloads:true});
const errors=[];page.on("pageerror",e=>errors.push(e.message));
await page.addInitScript(()=>{
  const original=window.fetch.bind(window);
  window.fetch=(input,...args)=>{
    const url=String(input);
    if(url.includes("workers.dev")||url.includes("/v2/"))return Promise.reject(new Error("UI-only CI blocks external project upload"));
    return original(input,...args);
  };
  window.__spineMaskBridgeRequests=0;
  window.addEventListener("message",event=>{
    const message=event.data;
    if(event.source!==window||message?.channel!=="spine-mask-native-v1"||message.type!=="request")return;
    window.__spineMaskBridgeRequests++;
    window.postMessage({channel:"spine-mask-native-v1",type:"response",id:message.id,ok:false,error:"Native Messaging bridge unavailable in browser CI"},location.origin);
  });
});
try{
  const url=process.env.SPINE_MASK_TEST_URL||"https://spineanimator.github.io/Spine-Mask-Tool/";
  const response=await page.goto(url,{waitUntil:"load",timeout:60000});
  assert.equal(response.status(),200);
  await page.waitForFunction(()=>!!window.SpineMaskAgentControl,{timeout:45000});
  assert.equal(await page.locator("#do-all").isVisible(),true);
  assert.equal(await page.locator("#quick-from-spine").isVisible(),true);
  assert.equal(await page.locator("#agent-toggle").isVisible(),true);
  const simpleSurface=await page.evaluate(()=>{
    const hidden=[".chips",".fields",".control-panel",".file-zone",".preview-head",
      ".preview-meta",".actions",".status-line",".quick-bridge-status",".quick-hint",".version"];
    return {agentMode:document.body.classList.contains("agent-mode"),
      hidden:hidden.every(selector=>{
        const e=document.querySelector(selector);
        return !e||getComputedStyle(e).display==="none"||getComputedStyle(e).visibility==="hidden";
      }),text:document.body.innerText};
  });
  assert.equal(simpleSurface.agentMode,false,"Simple must be the default mode");
  assert.equal(simpleSurface.hidden,true,"Simple mode must hide explanatory and advanced text");
  assert.match(simpleSurface.text,/Spine Mask Tool/);
  assert.match(simpleSurface.text,/Agents/);
  assert.match(simpleSurface.text,/Make Mask|Сделать маску/);
  assert.match(simpleSurface.text,/Project folder/);
  assert.equal(await page.locator("#quick-install-bridge").count(),0,
    "End users must not be asked to install a native Bridge manually.");
  assert.equal(await page.locator("#bridge-install").count(),0,
    "The advanced view must not expose a manual Bridge installer.");
  assert.doesNotMatch(simpleSurface.text,/Drop files|No image supplied|One clipping mask|Spine Editor Bridge/);
  console.log("PUBLIC_SITE_BOOT",{
    selectionTree:await page.locator("#selection-tree").count(),
    projectFiles:await page.locator("#project-files").count(),
    makeButton:await page.locator("#do-all").textContent()
  });
  const png64=await page.evaluate(()=>{
    const c=document.createElement("canvas");c.width=64;c.height=64;
    const g=c.getContext("2d");g.fillStyle="#ffb320";g.fillRect(5,5,54,54);
    g.clearRect(20,17,24,12);g.clearRect(20,37,24,12);
    return c.toDataURL("image/png").split(",")[1];
  });
  const texture=Buffer.from(png64,"base64");
  const scene={skeleton:{spine:"4.3.26",width:124,height:64,images:"./images/"},
    bones:[{name:"root"},{name:"left",parent:"root",x:-30},{name:"right",parent:"root",x:30},{name:"spacer",parent:"root",y:120}],
    slots:[
      {name:"image_a",bone:"left",attachment:"partA"},
      {name:"spacer",bone:"spacer",attachment:"partSpacer"},
      {name:"image_b",bone:"right",attachment:"partB"},
      {name:"hotspot",bone:"root",attachment:"hotspot"}
    ],
    skins:[{name:"default",attachments:{
      image_a:{partA:{type:"region",path:"part-a",width:48,height:48}},
      spacer:{partSpacer:{type:"region",path:"spacer",width:8,height:8}},
      image_b:{partB:{type:"region",path:"part-b",width:48,height:48}},
      hotspot:{hotspot:{type:"region",path:"hotspot",width:8,height:8}}
    }}],animations:{idle:{bones:{left:{rotate:[{time:0,angle:0},{time:1,angle:25}]},right:{rotate:[{time:0,angle:0},{time:1,angle:-25}]}}}}};
  await page.locator("#project-files").setInputFiles([
    {name:"scene.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(scene))},
    {name:"part-a.png",mimeType:"image/png",buffer:texture},
    {name:"part-b.png",mimeType:"image/png",buffer:texture},
    {name:"spacer.png",mimeType:"image/png",buffer:texture},
    {name:"hotspot.png",mimeType:"image/png",buffer:texture}
  ]);
  await page.waitForTimeout(1200);
  console.log("PUBLIC_SITE_IMPORT",{
    selectionTree:await page.locator("#selection-tree").count(),
    rows:await page.locator("#selection-tree .tree-row").count(),
    status:await page.locator("#status").textContent(),
    makeButton:await page.locator("#do-all").textContent()
  });
  await page.waitForSelector("#selection-tree .tree-row",{timeout:20000});
  const leftBone=page.locator('#selection-tree input[data-tree-type="bone"][data-tree-id="left"]');
  const rightSlot=page.locator('#selection-tree input[data-tree-type="slot"][data-tree-id="image_b"]');
  const a=page.locator("#selection-tree label.tree-row").filter({hasText:"partA"}).locator("input");
  const b=page.locator("#selection-tree label.tree-row").filter({hasText:"partB"}).locator("input");
  await a.check();
  assert.equal(await a.isChecked(),true,"An individual image attachment must be selectable");
  assert.equal(await b.isChecked(),false,"Selecting one image must not select another image");
  assert.match(await page.locator("#do-all").textContent(),/Make Mask · 1/);
  await a.uncheck();
  await leftBone.check();
  await rightSlot.check();
  assert.equal(await a.isChecked(),true,"Selecting a bone must select its attached image");
  assert.equal(await b.isChecked(),true,"Selecting a slot must select its attached image");
  const spacer=page.locator("#selection-tree label.tree-row").filter({hasText:"partSpacer"}).locator("input");
  assert.equal(await spacer.isChecked(),false,"An unselected image between selected slots stays unselected");
  assert.match(await page.locator("#do-all").textContent(),/Make Mask · 2/);
  assert.match(await page.locator("#do-all").getAttribute("title"),/Selection is ready|intermediate slots/,"The selected non-adjacent layers must leave Make Mask in a ready state.");
  const wait=page.waitForEvent("download",{timeout:60000});
  await page.locator("#do-all").click();
  const download=await wait;

  const zipPath=path.join(process.env.RUNNER_TEMP,"manual-multi-mask-ui.zip");
  await download.saveAs(zipPath);
  const py=[
    "import sys,zipfile,json,os",
    "mode=sys.argv[2]; expected_generated={'auto_mask_image_a','auto_mask_image_b'} if mode=='pages' else {'auto_mask_multi'}; expected_ends={'image_a','image_b'} if mode=='pages' else {'image_b'}",
    "z=zipfile.ZipFile(sys.argv[1]); n=z.namelist()",
    "assert len(n)==len(set(n)), 'ZIP contains duplicate entry paths'",
    "assert all(any(os.path.basename(x)==name for x in n) for name in ['part-a.png','part-b.png','spacer.png','hotspot.png']), 'original textures missing: '+repr(n)",
    "p=next(x for x in n if x.endswith('-mask.json')); j=json.loads(z.read(p))",
    "generated=[s['name'] for s in j['slots'] if s['name'].startswith('auto_mask_')]",
    "assert len(generated)==len(expected_generated) and len(generated)==len(set(generated)) and set(generated)==expected_generated, 'unexpected generated masks: '+repr(generated)",
    "clips=[a for s in j['skins'] for slot in s['attachments'].values() for a in slot.values() if a.get('type')=='clipping']",
    "assert len(clips)==len(expected_ends) and {a['end'] for a in clips}==expected_ends, 'unexpected clipping attachments: '+repr(clips)",
    "assert j['animations']['idle']['bones']['left']['rotate'][-1]['angle']==25",
    "assert j['animations']['idle']['bones']['right']['rotate'][-1]['angle']==-25",
    "assert j['skins'][0]['attachments']['spacer']['partSpacer']['path']=='spacer'",
    "assert j['skins'][0]['attachments']['hotspot']['hotspot']['path']=='hotspot'",
    "assert mode!='source' or (j['slots'][0]['name']=='auto_mask_multi' and j['slots'][0]['bone']=='root')",
    "print('FIRST_MAKE_MASK_EXPORT_PASS',mode,generated,len(clips))"
  ].join("; ");
  execFileSync("python3",["-c",py,zipPath,"source"],{stdio:"inherit"});
  // Re-import the first generated ZIP, then perform Make Mask again on that project.
  await page.locator("#project-files").setInputFiles(zipPath);
  await page.waitForFunction(()=>/loaded/i.test(document.querySelector("#status")?.textContent||""),{timeout:30000});
  await page.waitForSelector("#selection-tree .tree-row",{timeout:20000});
  const repeatLeft=page.locator('#selection-tree input[data-tree-type="bone"][data-tree-id="left"]');
  const repeatRight=page.locator('#selection-tree input[data-tree-type="slot"][data-tree-id="image_b"]');
  if(await repeatLeft.isChecked())await repeatLeft.uncheck();
  if(await repeatRight.isChecked())await repeatRight.uncheck();
  await repeatLeft.check();
  await repeatRight.check();
  const repeatA=page.locator("#selection-tree label.tree-row").filter({hasText:"partA"}).locator("input");
  const repeatB=page.locator("#selection-tree label.tree-row").filter({hasText:"partB"}).locator("input");
  assert.equal(await repeatA.isChecked(),true,"Re-import must preserve the first selected layer");
  assert.equal(await repeatB.isChecked(),true,"Re-import must preserve the second selected layer");
  const secondWait=page.waitForEvent("download",{timeout:60000});
  await page.locator("#do-all").click();
  const secondDownload=await secondWait;
  assert.match(secondDownload.suggestedFilename(),/-complete-spine-mask\.zip$/);
  const secondZipPath=path.join(process.env.RUNNER_TEMP,"manual-multi-mask-ui-repeat.zip");
  await secondDownload.saveAs(secondZipPath);
  const repeatPy=[
    "import sys,zipfile,json,os",
    "mode=sys.argv[2]; expected_generated={'auto_mask_image_a','auto_mask_image_b'} if mode=='pages' else {'auto_mask_multi'}; expected_ends={'image_a','image_b'} if mode=='pages' else {'image_b'}",
    "z=zipfile.ZipFile(sys.argv[1]); n=z.namelist()",
    "assert len(n)==len(set(n)), 'repeat ZIP contains duplicate entry paths'",
    "assert all(any(os.path.basename(x)==name for x in n) for name in ['part-a.png','part-b.png','spacer.png','hotspot.png']), 'repeat export lost original textures'",
    "p=next(x for x in n if x.endswith('-mask.json')); j=json.loads(z.read(p))",
    "generated=[s['name'] for s in j['slots'] if s['name'].startswith('auto_mask_')]",
    "assert len(generated)==len(expected_generated) and len(generated)==len(set(generated)) and set(generated)==expected_generated, 'repeat Make Mask duplicated or lost generated slots: '+repr(generated)",
    "clips=[a for s in j['skins'] for slot in s['attachments'].values() for a in slot.values() if a.get('type')=='clipping']",
    "assert len(clips)==len(expected_ends) and {a['end'] for a in clips}==expected_ends, 'repeat Make Mask duplicated or lost clipping attachments: '+repr(clips)",
    "print('REPEAT_MAKE_MASK_REIMPORT_NO_DUPLICATES_PASS',mode,generated,len(clips))"
  ].join("; ");
  execFileSync("python3",["-c",repeatPy,secondZipPath,"source"],{stdio:"inherit"});
  // Exercise real Mesh UV-triangle rasterization and weighted clipping output.
  const meshScene={
    skeleton:{spine:"4.3.26",width:64,height:64,images:"./images/"},
    bones:[{name:"root"},{name:"left",parent:"root",x:-4},{name:"right",parent:"root",x:4}],
    slots:[{name:"bodyMesh",bone:"left",attachment:"bodyMesh"}],
    skins:[{name:"default",attachments:{bodyMesh:{bodyMesh:{
      type:"mesh",path:"mesh",uvs:[0,0,1,0,1,1,0,1],triangles:[0,1,2,2,3,0],
      vertices:[
        1,1,-27,-27,1,
        2,1,27,-27,0.5,2,27,-27,0.5,
        1,2,27,27,1,
        1,1,-27,27,1
      ]
    }}}}],
    animations:{idle:{bones:{left:{rotate:[{time:0,angle:0},{time:1,angle:15}]},right:{rotate:[{time:0,angle:0},{time:1,angle:-15}]}}}}
  };
  await page.locator("#project-files").setInputFiles([
    {name:"mesh-scene.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify(meshScene))},
    {name:"mesh.png",mimeType:"image/png",buffer:texture}
  ]);
  await page.waitForSelector('#selection-tree label.tree-row',{timeout:20000});
  const meshChoice=page.locator("#selection-tree label.tree-row").filter({hasText:"bodyMesh [mesh] (default)"}).locator("input");
  await meshChoice.check();
  assert.match(await page.locator("#do-all").textContent(),/Make Mask · 1/);
  const meshDownloadWait=page.waitForEvent("download",{timeout:60000});
  await page.locator("#do-all").click();
  let meshDownload;
  try {
    meshDownload=await meshDownloadWait;
    assert.match(meshDownload.suggestedFilename(),/-complete-spine-mask\.zip$/);
  } catch(error) {
    const diagnostic=await page.evaluate(()=>({
      status:document.querySelector("#status")?.textContent||"",
      button:document.querySelector("#do-all")?.textContent||"",
      disabled:!!document.querySelector("#do-all")?.disabled,
      checked:[...document.querySelectorAll("#selection-tree input:checked")].map(input=>({
        type:input.dataset.treeType,id:input.dataset.treeId,
        label:input.closest("label")?.textContent||""
      }))
    }));
    throw new Error("Mesh Make Mask did not produce a ZIP download: "+
      JSON.stringify(diagnostic)+"; "+error.message);
  }
  const meshZipPath=path.join(process.env.RUNNER_TEMP,"manual-mesh-mask-ui.zip");
  await meshDownload.saveAs(meshZipPath);
  const meshPy=[
    "import sys,zipfile,json",
    "z=zipfile.ZipFile(sys.argv[1]); names=z.namelist()",
    "assert len(names)==len(set(names)), 'Mesh export ZIP has duplicate paths'",
    "assert any(name.endswith('/mesh.png') or name=='mesh.png' for name in names), 'Mesh texture was not preserved'",
    "p=next(name for name in names if name.endswith('-mask.json')); j=json.loads(z.read(p))",
    "assert j['skeleton']['spine']=='4.3.26'",
    "assert j['skins'][0]['attachments']['bodyMesh']['bodyMesh']['type']=='mesh', 'source Mesh attachment was lost'",
    "clip=next(a for skin in j['skins'] for slots in skin['attachments'].values() for a in slots.values() if a.get('type')=='clipping')",
    "assert clip['vertexCount']>=3 and len(clip['vertices'])>clip['vertexCount']*2, 'weighted clipping geometry was not exported'",
    "from functools import reduce",
    "cursor,counts=reduce(lambda state,_:(state[0]+1+4*clip['vertices'][state[0]],state[1]+[clip['vertices'][state[0]]]),range(clip['vertexCount']),(0,[]))",
    "assert cursor==len(clip['vertices']) and all(1<=count<=12 for count in counts), 'invalid weighted clipping vertex stream'",
    "assert any(count>1 for count in counts), 'Mesh deform weights were not propagated into clipping vertices'",
    "assert j['animations']['idle']['bones']['left']['rotate'][-1]['angle']==15",
    "assert j['animations']['idle']['bones']['right']['rotate'][-1]['angle']==-15",
    "print('SPINE_MASK_MESH_UV_AND_WEIGHTED_EXPORT_PASS',clip['vertexCount'])"
  ].join("; ");
  execFileSync("python3",["-c",meshPy,meshZipPath],{stdio:"inherit"});
  assert.deepEqual(errors,[]);
  console.log("SPINE_MASK_PUBLIC_LIVE_REPEAT_MAKE_MASK_E2E_PASS",fs.statSync(zipPath).size,fs.statSync(secondZipPath).size);
}catch(error){
  console.error("SPINE_MASK_PUBLIC_LIVE_MULTI_OBJECT_E2E_FAILED",String(error?.message||error),errors);
  throw error;
}finally{await browser.close();}
