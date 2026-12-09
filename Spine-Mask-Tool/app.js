import { imageMask, applyColorSelection, availableRegions, exportJson, exportLocalEditorMask, exportLocalEditorMultiMask, exportLocalEditorSlotMasks, maskVertices, findSpineTextureIndex, parseSpineAtlas, findSpineAtlasRegion } from "./core.js?v=spine-atlas-region-textures-20261209";
import { submitSpineProject, pollSpineResult } from "./linux-api.js?v=20261119";

const $ = id => document.getElementById(id);
const filesInput = $("files"), targetInput = $("target"), canvas = $("preview"), sceneCanvas = $("scene-preview");
const ctx = canvas.getContext("2d", { willReadFrequently: true });
const sceneCtx = sceneCanvas.getContext("2d", { willReadFrequently: true });
const state = { images: [], atlases: [], atlasCrops: new Map(), json: null, binary: null, source: null, sourceFile: null, result: null, scene: null, sceneMode: "layers", lastScenePickDiagnostic: null, base: "mask", fillImage: null, bridge: null, selectedChoiceIndexes: new Set(), treeChoices: [], colorSelections: [] };

let quickFileFallbackAvailable = false;
let quickBusy = false;
let explicitMakeMaskAction = false;
let simpleBridgeRequested = false;
let bridgeInstalled = false;
let bridgeNeedsUpdate = false;
let linuxVerifyBusy = false;
let linuxResultUrl = null;
function configureBridgeDownload() {
  const platform = String(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || "").toLowerCase();
  const asset = platform.includes("win")
    ? "Spine-Mask-Bridge-Windows.exe"
    : platform.includes("mac")
      ? "Spine-Mask-Bridge-macOS.zip"
      : "Spine-Mask-Bridge-Linux.tar.gz";
  const url = "https://github.com/SpineAnimator/Spine-Resize/releases/download/spine-mask-bridge-v1/" + asset;
  for (const id of ["quick-install-bridge", "bridge-install"]) {
    const link = $(id);
    if (!link) continue;
    link.href = url;
    link.removeAttribute("download");
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "Install Bridge";
  }
}
configureBridgeDownload();
function reflectBridgeInstall() {
  const label = bridgeNeedsUpdate ? "Update Bridge" : "Install Bridge";
  for (const id of ["quick-install-bridge", "bridge-install"]) {
    const link = $(id);
    if (!link) continue;
    link.hidden = bridgeInstalled;
    link.textContent = label;
    link.setAttribute("aria-label", label);
  }
}
function status(message, error = false) {
  $("status").textContent = message;
  $("status").dataset.error = error ? "yes" : "no";
}
function clearResult() {
  state.result = null;
  $("download-json").disabled = true;
  $("download-png").hidden = true;
  $("native-preview").disabled = true;
  $("download-spine-zip").disabled = true;
  $("native-result").hidden = true;
  $("native-status").textContent = "";
  if (state.nativeAbort) state.nativeAbort.abort();
  if (state.nativeURL) URL.revokeObjectURL(state.nativeURL);
  state.nativeURL = null;

  $("summary").textContent = "No mask generated.";
}
function basename(x) { return String(x || "").replace(/\\/g, "/").split("/").pop().replace(/\.[^.]+$/, "").toLowerCase(); }
function setTargets() {
  const choices = state.json ? availableRegions(state.json) : [];
  const imagePicker = $("image-source");
  imagePicker.replaceChildren();
  imagePicker.add(new Option("Choose an image...", ""));
  for (let i = 0; i < state.images.length; i++) imagePicker.add(new Option(state.images[i].file.name, String(i)));
  $("image-row").hidden = state.images.length === 0;
  targetInput.replaceChildren();
  if (choices.length > 1)
    targetInput.add(new Option("Choose exact target region for color mask...", ""));
  for (let i = 0; i < choices.length; i++) {
    const c = choices[i], opt = document.createElement("option");
    opt.value = String(i);
    opt.textContent = c.slot + " / " + c.attachment + " (" + c.skin + ")";
    targetInput.append(opt);
  }
  state.choices = choices;
  $("target-row").hidden = choices.length === 0;
  if (state.json && choices.length === 0)
    status("Skeleton loaded, but no region attachments found. Provide a region attachment in Spine.", true);
  renderSelectionTree();
}

function boneMap(){return new Map((state.json?.bones||[]).map(b=>[b.name,b]));}
function descendantsOf(name){const map=boneMap(),out=new Set([name]);let changed=true;while(changed){changed=false;for(const b of map.values())if(b.parent&&out.has(b.parent)&&!out.has(b.name)){out.add(b.name);changed=true;}}return out;}
function updateMakeButton(){
 const button=$("do-all"),agentButton=$("generate"),n=state.selectedChoiceIndexes?.size||0;
 const colorOnlyTarget=!!state.source&&state.colorSelections.length>0&&(!state.json||!!selectedRegion());
 const canMake=n>0||colorOnlyTarget||(!state.json&&!state.binary&&!!state.source);
 const ready=canMake||!!state.binary,disabled=quickBusy||!ready;
 const countLabel=n?" · "+n:state.colorSelections.length?" · "+state.colorSelections.length+" colors":"";
 button.textContent="Make Mask"+countLabel;
 agentButton.textContent="Generate mask"+countLabel;
 button.disabled=agentButton.disabled=disabled;
 const title=canMake?"Selection is ready. Press Make Mask to generate and apply the clipping mask.":
   state.json?"Select Spine layer(s), or choose a texture and sample colors, then press Make Mask.":
   state.binary?"Import the binary project through Spine Editor.":
   "Open a Spine project or image first.";
 button.title=agentButton.title=title;
}
function syncTreeChecks(){const root=$("selection-tree");if(!root)return;for(const box of root.querySelectorAll('input[type="checkbox"]')){const type=box.dataset.treeType,id=box.dataset.treeId;let keys=[];if(type==="bone"){const d=descendantsOf(id);keys=state.treeChoices.filter(e=>{const s=state.json.slots.find(x=>x.name===e.choice.slot);return s&&d.has(s.bone);}).map(e=>e.choiceIndex);}else if(type==="slot")keys=state.treeChoices.filter(e=>e.choice.slot===id).map(e=>e.choiceIndex);else keys=[Number(id)];const count=keys.filter(k=>state.selectedChoiceIndexes.has(k)).length;box.checked=keys.length>0&&count===keys.length;box.indeterminate=count>0&&count<keys.length;}}
function renderSelectionTree(){
 const root=$("selection-tree");if(!root)return;root.replaceChildren();state.selectedChoiceIndexes=new Set();state.treeChoices=[];
 if(!state.json){
  // Image-only imports have no skeleton tree to build, but the full scene
  // canvas is still the primary preview and must update immediately.
  renderScenePreview();
  updateMakeButton();
  return;
 }
 const slots=state.json.slots||[],seen=new Set();
 for(let i=0;i<(state.choices||[]).length;i++){const c=state.choices[i],k=c.slot+"|"+c.attachment+"|"+c.path;if(seen.has(k))continue;seen.add(k);state.treeChoices.push({choiceIndex:i,choice:c});}
 const children=new Map();for(const b of state.json.bones||[]){const p=b.parent||"";if(!children.has(p))children.set(p,[]);children.get(p).push(b);}
 const entriesForSlot=name=>state.treeChoices.filter(e=>e.choice.slot===name);
 const makeRow=(parent,label,type,id,keys,level)=>{const row=document.createElement("label");row.className="tree-row";row.style.setProperty("--depth",level);const input=document.createElement("input");input.type="checkbox";input.disabled=!keys().length;input.dataset.treeType=type;input.dataset.treeId=id;const span=document.createElement("span");span.textContent=label;row.append(input,span);parent.append(row);input.addEventListener("change",()=>{for(const k of keys()){if(input.checked)state.selectedChoiceIndexes.add(k);else state.selectedChoiceIndexes.delete(k);}syncTreeChecks();renderScenePreview();clearResult();state.editorOpenResult=null;state.actionErrorLabel=null;selectSource(false,true);updateMakeButton();status("Layer selection updated. Press Make Mask when ready.");});return input;};
 const drawBone=(bone,parent,level)=>{const branch=document.createElement("div");branch.className="tree-branch";parent.append(branch);const d=descendantsOf(bone.name);const own=state.treeChoices.filter(e=>{const s=slots.find(x=>x.name===e.choice.slot);return s&&d.has(s.bone);});makeRow(branch,bone.name,"bone",bone.name,()=>own.map(e=>e.choiceIndex),level);const nested=document.createElement("div");nested.className="tree-children";branch.append(nested);
  for(const slot of slots.filter(s=>s.bone===bone.name)){const entries=entriesForSlot(slot.name);if(!entries.length)continue;makeRow(nested,slot.name,"slot",slot.name,()=>entries.map(e=>e.choiceIndex),level+1);const sub=document.createElement("div");sub.className="tree-children";nested.append(sub);for(const e of entries)makeRow(sub,e.choice.attachment,"attachment",String(e.choiceIndex),()=>[e.choiceIndex],level+2);}
  for(const child of children.get(bone.name)||[])drawBone(child,nested,level+1);
 };
 const boneNames=new Set((state.json.bones||[]).map(b=>b.name));for(const b of state.json.bones||[])if(!b.parent||!boneNames.has(b.parent))drawBone(b,root,0);
 syncTreeChecks();
 updateMakeButton();
 renderScenePreview();
}
function multiplyMatrix(a,b){return[a[0]*b[0]+a[2]*b[1],a[1]*b[0]+a[3]*b[1],a[0]*b[2]+a[2]*b[3],a[1]*b[2]+a[3]*b[3],a[0]*b[4]+a[2]*b[5]+a[4],a[1]*b[4]+a[3]*b[5]+a[5]];}
function invertMatrix(m){const z=m[0]*m[3]-m[1]*m[2];if(Math.abs(z)<1e-10)throw Error("Invalid bone transform.");const a=m[3]/z,b=-m[1]/z,c=-m[2]/z,d=m[0]/z;return[a,b,c,d,-a*m[4]-c*m[5],-b*m[4]-d*m[5]];}
function setupBoneMatrices(){
 const bones=boneMap(),cache=new Map(),active=new Set();
 const get=name=>{
  if(cache.has(name))return cache.get(name);
  const b=bones.get(name);if(!b)throw Error("Missing selected bone: "+name);
  if(active.has(name))throw Error("Bone cycle.");
  active.add(name);
  const r=(Number(b.rotation)||0)*Math.PI/180;
  const shx=(Number(b.shearX)||0)*Math.PI/180,shy=(Number(b.shearY)||0)*Math.PI/180;
  const sx=Number(b.scaleX??1),sy=Number(b.scaleY??1);
  const local=[
   Math.cos(r+shx)*sx,Math.sin(r+shx)*sx,
   Math.cos(r+Math.PI/2+shy)*sy,Math.sin(r+Math.PI/2+shy)*sy,
   Number(b.x)||0,Number(b.y)||0
  ];
  const m=b.parent?multiplyMatrix(get(b.parent),local):local;
  active.delete(name);cache.set(name,m);return m;
 };
 for(const n of bones.keys())get(n);
 return{bones,cache};
}
function commonBone(names,data){const chains=names.map(n=>{const a=[];let b=data.bones.get(n);while(b){a.push(b.name);b=b.parent?data.bones.get(b.parent):null;}return a;});return(chains[0]||[]).find(n=>chains.every(c=>c.includes(n)));}
function atlasRegionImage(region,page){
 const key=region.page+"|"+region.name+"|"+region.x+","+region.y+","+region.width+","+region.height;
 if(state.atlasCrops.has(key))return state.atlasCrops.get(key);
 const packed=document.createElement("canvas");
 packed.width=region.width;packed.height=region.height;
 packed.getContext("2d").drawImage(page.image,region.x,region.y,region.width,region.height,0,0,region.width,region.height);
 const cropWidth=[90,270].includes(region.rotate)?region.height:region.width;
 const cropHeight=[90,270].includes(region.rotate)?region.width:region.height;
 let upright=packed;
 if(region.rotate){
  upright=document.createElement("canvas");upright.width=cropWidth;upright.height=cropHeight;
  const context=upright.getContext("2d");
  if(region.rotate===90){context.translate(0,cropHeight);context.rotate(-Math.PI/2);}
  else if(region.rotate===270){context.translate(cropWidth,0);context.rotate(Math.PI/2);}
  else{context.translate(cropWidth,cropHeight);context.rotate(Math.PI);}
  context.drawImage(packed,0,0);
 }
 const width=Math.round(region.originalWidth),height=Math.round(region.originalHeight);
 if(width<1||height<1||width*height>24000000)throw Error("Atlas region "+region.name+" exceeds the safe image size.");
 const image=document.createElement("canvas");image.width=width;image.height=height;
 const offsetX=Math.round(region.offsetX||0);
 const offsetY=height-Math.round(region.offsetY||0)-cropHeight;
 if(offsetX<0||offsetY<0||offsetX+cropWidth>width||offsetY+cropHeight>height)
  throw Error("Atlas trim offsets are outside the original region bounds for "+region.name+".");
 image.getContext("2d").drawImage(upright,offsetX,offsetY);
 const safeName=(region.name.split("/").pop()||"atlas-region").replace(/[^a-z0-9._-]/gi,"_");
 const result={image,file:{name:"atlas-region-"+safeName+".png",webkitRelativePath:"images/atlas-region-"+safeName+".png"},atlasRegion:region};
 state.atlasCrops.set(key,result);
 return result;
}
function sourceForChoice(c){
 const names=state.images.map(x=>x.file.name);
 const index=findSpineTextureIndex(c,names);
 if(index>=0)return state.images[index];
 const regions=state.atlases.flatMap(atlas=>atlas.regions);
 const region=findSpineAtlasRegion(c,regions);
 if(region){
  const pageIndex=findSpineTextureIndex({path:region.page,attachment:region.page},names);
  if(pageIndex<0)throw Error("Spine Atlas region "+region.name+" was found, but its page image "+region.page+" is missing.");
  return atlasRegionImage(region,state.images[pageIndex]);
 }
 const imported=names.length?names.slice(0,20).join(", "):"none";
 const atlasHint=state.atlases.length?" · Atlas files parsed: "+state.atlases.length:" · No .atlas metadata was imported";
 throw Error("Missing texture for "+c.attachment+" (Spine path: "+(c.path||"not specified")+
  "). Imported textures: "+imported+(names.length>20?", …":"")+atlasHint);
}
function normalizeWildcardTexturePaths(project,entries){
 const skins=Array.isArray(project.skins)?project.skins:
  Object.entries(project.skins||{}).map(([name,attachments])=>({name,attachments}));
 for(const entry of entries){
  const choice=entry.choice,pattern=String(choice.path||choice.attachment||"");
  if(!pattern.includes("*")&&!pattern.includes("?"))continue;
  const asset=sourceForChoice(choice);
  const skin=skins.find(item=>item.name===(choice.skin||"default"));
  const region=skin?.attachments?.[choice.slot]?.[choice.attachment];
  if(!region||typeof region!=="object")throw Error("Could not normalize wildcard path for "+choice.slot+" / "+choice.attachment);
  // The exported ZIP stores region PNGs under images/ using their exact names.
  // Replace the glob only in the output copy so licensed Spine Editor can load
  // the concrete texture while the imported source JSON remains unchanged.
  region.path=basename(asset.file.name);
 }
}
function composeSelectedArtwork(entries){
 const slots=state.json.slots||[],bd=setupBoneMatrices(),selectedSlots=[...new Set(entries.map(e=>e.choice.slot))].sort((a,b)=>slots.findIndex(s=>s.name===a)-slots.findIndex(s=>s.name===b));
 const first=slots.findIndex(s=>s.name===selectedSlots[0]),last=slots.findIndex(s=>s.name===selectedSlots.at(-1));
 const names=selectedSlots.map(n=>slots.find(s=>s.name===n).bone),clipBone=commonBone(names,bd);if(!clipBone)throw Error("No common parent bone was found.");
 for(const name of names){
  let bone=bd.bones.get(name);
  while(bone){
   if(bone.transform&&bone.transform!=="normal")
    throw Error("Multi-bone masking does not yet support the inheritance mode "+bone.transform+" on bone "+bone.name+".");
   bone=bone.parent?bd.bones.get(bone.parent):null;
  }
 }
 const inv=invertMatrix(bd.cache.get(clipBone)),items=[];
 for(const e of entries){const c=e.choice,slot=slots.find(s=>s.name===c.slot),asset=sourceForChoice(c);if(!asset)throw Error("Missing texture for "+c.attachment);const im=asset.image,d=c.data||{},w=Number(d.width)||im.width,h=Number(d.height)||im.height,r=(Number(d.rotation)||0)*Math.PI/180,sx=Number(d.scaleX??1),sy=Number(d.scaleY??1),co=Math.cos(r),si=Math.sin(r);
  const a=co*w*sx/im.width,b=si*w*sx/im.width,cc=si*h*sy/im.height,dd=-co*h*sy/im.height,x=Number(d.x)||0,y=Number(d.y)||0;
  const attach=[a,b,cc,dd,x-a*im.width/2-cc*im.height/2,y-b*im.width/2-dd*im.height/2],m=multiplyMatrix(inv,multiplyMatrix(bd.cache.get(slot.bone),attach));
  const corners=[[0,0],[im.width,0],[0,im.height],[im.width,im.height]].map(([px,py])=>[m[0]*px+m[2]*py+m[4],m[1]*px+m[3]*py+m[5]]);items.push({im,m,corners,boneName:slot.bone,slotIndex:slots.findIndex(s=>s.name===slot.name)});
 }
 const xs=items.flatMap(x=>x.corners.map(p=>p[0])),ys=items.flatMap(x=>x.corners.map(p=>p[1])),minX=Math.min(...xs),maxX=Math.max(...xs),minY=Math.min(...ys),maxY=Math.max(...ys),scale=Math.min(1,1400/Math.max(maxX-minX,maxY-minY)),width=Math.max(1,Math.ceil((maxX-minX)*scale)),height=Math.max(1,Math.ceil((maxY-minY)*scale));
 if(width*height>2400000)throw Error("Selected artwork too large.");
 const canvas=document.createElement("canvas");canvas.width=width;canvas.height=height;const ctx=canvas.getContext("2d",{willReadFrequently:true});
 for(const item of items){const m=item.m;ctx.setTransform(m[0]*scale,-m[1]*scale,m[2]*scale,-m[3]*scale,(m[4]-minX)*scale,(maxY-m[5])*scale);ctx.drawImage(item.im,0,0);}ctx.setTransform(1,0,0,1,0,0);
 return{canvas,minX,maxY,scale,clipBone,selectedSlots,firstSlot:selectedSlots[0],lastSlot:selectedSlots.at(-1),items,boneData:bd};
}

function activeSceneSkinName() {
  const skins=Array.isArray(state.json?.skins)?state.json.skins:
    Object.entries(state.json?.skins||{}).map(([name,attachments])=>({name,attachments}));
  const requested=String(state.json?.skeleton?.skin||"");
  return skins.find(skin=>skin.name===requested)?.name||
    skins.find(skin=>skin.name==="default")?.name||skins[0]?.name||"default";
}
function activeSceneItems() {
  if(!state.json)return [];
  const slots=state.json.slots||[],skinName=activeSceneSkinName(),items=[];
  for(let slotIndex=0;slotIndex<slots.length;slotIndex++){
    const slot=slots[slotIndex];
    if(!slot.attachment||slot.attachment==="clip")continue;
    const candidates=state.treeChoices.filter(entry=>
      entry.choice.slot===slot.name&&entry.choice.attachment===slot.attachment);
    if(!candidates.length)continue;
    const entry=candidates.find(item=>(item.choice.skin||"default")===skinName)||candidates[0];
    const asset=sourceForChoice(entry.choice);
    if(!asset)continue;
    items.push({entry,slot,slotIndex,im:asset.image,file:asset.file,data:entry.choice.data||{}});
  }
  return items;
}
function drawSceneColorSelectionOverlay(){
  if(!state.colorSelections.length)return;
  const pixels=sceneCtx.getImageData(0,0,sceneCanvas.width,sceneCanvas.height);
  const data=pixels.data,includes=state.colorSelections.filter(rule=>rule.mode==="include"),
    excludes=state.colorSelections.filter(rule=>rule.mode==="exclude");
  const matches=(offset,rule)=>{
    const r=data[offset]-rule.color[0],g=data[offset+1]-rule.color[1],b=data[offset+2]-rule.color[2];
    const tolerance=Number(rule.tolerance??COLOR_SAMPLE_TOLERANCE);
    return .299*r*r+.587*g*g+.114*b*b<=tolerance*tolerance;
  };
  for(let p=0;p<data.length;p+=4){
    if(data[p+3]<24)continue;
    const excluded=excludes.some(rule=>matches(p,rule));
    const included=!includes.length||includes.some(rule=>matches(p,rule));
    if(excluded){data[p]=255;data[p+1]=Math.round(data[p+1]*.28);data[p+2]=Math.round(data[p+2]*.28);}
    else if(includes.length&&included){data[p]=Math.round(data[p]*.28);data[p+1]=255;data[p+2]=Math.round(data[p+2]*.58);}
    else if(includes.length){data[p]=Math.round(data[p]*.3);data[p+1]=Math.round(data[p+1]*.3);data[p+2]=Math.round(data[p+2]*.3);}
  }
  sceneCtx.putImageData(pixels,0,0);
}
function renderImportedImageFallback(){
  sceneCanvas.width=1000;sceneCanvas.height=600;
  sceneCtx.setTransform(1,0,0,1,0,0);
  sceneCtx.clearRect(0,0,sceneCanvas.width,sceneCanvas.height);
  sceneCtx.fillStyle="#101010";sceneCtx.fillRect(0,0,sceneCanvas.width,sceneCanvas.height);
  const imageTiles=[];
  if(state.images.length){
    const gap=18,cols=Math.min(3,state.images.length),rows=Math.ceil(state.images.length/cols);
    const cellW=(sceneCanvas.width-gap*(cols+1))/cols;
    const cellH=(sceneCanvas.height-gap*(rows+1))/rows;
    state.images.forEach((record,index)=>{
      const col=index%cols,row=Math.floor(index/cols);
      const x=gap+col*(cellW+gap),y=gap+row*(cellH+gap);
      const fit=Math.max(0,Math.min((cellW-12)/record.image.width,(cellH-32)/record.image.height));
      const w=record.image.width*fit,h=record.image.height*fit;
      const drawX=x+(cellW-w)/2,drawY=y+8+(cellH-32-h)/2;
      sceneCtx.drawImage(record.image,drawX,drawY,w,h);
      imageTiles.push({record,x:drawX,y:drawY,width:w,height:h});
      sceneCtx.fillStyle="#bbb";sceneCtx.font="14px system-ui";sceneCtx.textAlign="center";
      sceneCtx.fillText(record.file.name,x+cellW/2,y+cellH-8,cellW-12);
    });
    state.scene={items:[],imageTiles,previewFallback:true};
    if(state.colorSelections.length)drawSceneColorSelectionOverlay();
  }else{
    sceneCtx.fillStyle="#888";sceneCtx.font="18px system-ui";sceneCtx.textAlign="center";
    sceneCtx.fillText("Open a Spine project to preview its complete scene",500,300);
    state.scene={items:[],imageTiles:[]};
  }
  return !!imageTiles.length;
}
function hasVisibleScenePreview(){
  return !!(state.scene?.items?.length || state.scene?.imageTiles?.length);
}
function renderScenePreview(){
  sceneCanvas.width=1000;sceneCanvas.height=600;
  sceneCtx.setTransform(1,0,0,1,0,0);
  sceneCtx.clearRect(0,0,sceneCanvas.width,sceneCanvas.height);
  sceneCtx.fillStyle="#101010";sceneCtx.fillRect(0,0,sceneCanvas.width,sceneCanvas.height);
  if(!state.json){
    renderImportedImageFallback();
    return;
  }
  let bones,sourceItems;
  try{bones=setupBoneMatrices();sourceItems=activeSceneItems();}
  catch(error){
    // A malformed/unsupported transform must not hide textures that were
    // successfully imported from the open Spine Editor project.
    renderImportedImageFallback();
    return;
  }
  const items=[];
  for(const source of sourceItems){
    const bone=bones.cache.get(source.slot.bone);if(!bone)continue;
    const d=source.data,im=source.im,w=Number(d.width)||im.width,h=Number(d.height)||im.height;
    const angle=(Number(d.rotation)||0)*Math.PI/180,sx=Number(d.scaleX??1),sy=Number(d.scaleY??1);
    const co=Math.cos(angle),si=Math.sin(angle);
    const a=co*w*sx/im.width,b=si*w*sx/im.width,cc=si*h*sy/im.height,dd=-co*h*sy/im.height;
    const x=Number(d.x)||0,y=Number(d.y)||0;
    const attachment=[a,b,cc,dd,x-a*im.width/2-cc*im.height/2,y-b*im.width/2-dd*im.height/2];
    const matrix=multiplyMatrix(bone,attachment);
    const corners=[[0,0],[im.width,0],[0,im.height],[im.width,im.height]]
      .map(point=>pointThroughMatrix(matrix,point));
    items.push({...source,matrix,inverse:invertMatrix(matrix),corners});
  }
  if(!items.length){
    // Keep a useful visual preview even when the active skin has no resolvable
    // region attachments (for example, editor exports with alternate skins).
    renderImportedImageFallback();
    return;
  }
  const xs=items.flatMap(item=>item.corners.map(point=>point[0]));
  const ys=items.flatMap(item=>item.corners.map(point=>point[1]));
  const minX=Math.min(...xs),maxX=Math.max(...xs),minY=Math.min(...ys),maxY=Math.max(...ys);
  const sceneWidth=Math.max(1,maxX-minX),sceneHeight=Math.max(1,maxY-minY);
  const scale=Math.min(1,sceneCanvas.width*.86/sceneWidth,sceneCanvas.height*.82/sceneHeight);
  const width=Math.max(1,Math.ceil(sceneWidth*scale)),height=Math.max(1,Math.ceil(sceneHeight*scale));
  const offsetX=(sceneCanvas.width-width)/2,offsetY=(sceneCanvas.height-height)/2;
  const ordered=[...items].sort((a,b)=>a.slotIndex-b.slotIndex);
  for(const item of ordered){
    const m=item.matrix;
    const slotAlpha=typeof item.slot.color==="string"&&item.slot.color.length===8
      ?parseInt(item.slot.color.slice(6,8),16)/255:1;
    sceneCtx.save();sceneCtx.globalAlpha=Number.isFinite(slotAlpha)?slotAlpha:1;
    const blend=String(item.slot.blend||"normal").toLowerCase();
    sceneCtx.globalCompositeOperation=blend==="additive"?"lighter":
      blend==="multiply"?"multiply":blend==="screen"?"screen":"source-over";
    sceneCtx.setTransform(m[0]*scale,-m[1]*scale,m[2]*scale,-m[3]*scale,
      offsetX+(m[4]-minX)*scale,offsetY+(maxY-m[5])*scale);
    sceneCtx.drawImage(item.im,0,0);sceneCtx.restore();
  }
  drawSceneColorSelectionOverlay();
  for(const item of ordered){
    if(!state.selectedChoiceIndexes.has(item.entry.choiceIndex))continue;
    const corners=item.corners.map(([x,y])=>[offsetX+(x-minX)*scale,offsetY+(maxY-y)*scale]);
    sceneCtx.beginPath();corners.forEach(([x,y],index)=>index?sceneCtx.lineTo(x,y):sceneCtx.moveTo(x,y));
    sceneCtx.closePath();sceneCtx.strokeStyle="#35d6a0";sceneCtx.lineWidth=2.5;sceneCtx.stroke();
  }
  state.scene={items,minX,maxY,scale,offsetX,offsetY,width,height,activeSkin:activeSceneSkinName()};
}
function scenePointFromEvent(event){
  const rect=sceneCanvas.getBoundingClientRect();if(!rect.width||!rect.height||!state.scene)return null;
  const fit=Math.min(rect.width/sceneCanvas.width,rect.height/sceneCanvas.height);
  const drawWidth=sceneCanvas.width*fit,drawHeight=sceneCanvas.height*fit;
  const left=rect.left+(rect.width-drawWidth)/2,top=rect.top+(rect.height-drawHeight)/2;
  const x=event.clientX-left,y=event.clientY-top;
  if(x<0||y<0||x>=drawWidth||y>=drawHeight)return null;
  return{x:x/drawWidth*sceneCanvas.width,y:y/drawHeight*sceneCanvas.height};
}
function sceneHitAt(point){
  const scene=state.scene;
  if(!scene||!point)return null;
  if(!state.json){
    for(let index=(scene.imageTiles||[]).length-1;index>=0;index--){
      const tile=scene.imageTiles[index];
      if(point.x<tile.x||point.y<tile.y||point.x>=tile.x+tile.width||point.y>=tile.y+tile.height)continue;
      const x=Math.max(0,Math.min(tile.record.image.width-1,Math.floor((point.x-tile.x)/tile.width*tile.record.image.width)));
      const y=Math.max(0,Math.min(tile.record.image.height-1,Math.floor((point.y-tile.y)/tile.height*tile.record.image.height)));
      const alpha=imagePixelAt(tile.record.image,x,y).alpha;
      if(alpha>=24)return{tile,item:{im:tile.record.image},x,y,alpha};
    }
    return null;
  }
  const world=[scene.minX+(point.x-scene.offsetX)/scene.scale,scene.maxY-(point.y-scene.offsetY)/scene.scale];
  const checks=[];
  // renderScenePreview draws attachments in ascending slotIndex; the final
  // attachment is visually topmost, so hit-testing must use that same order.
  const drawOrder=[...scene.items].sort((a,b)=>a.slotIndex-b.slotIndex);
  for(let index=drawOrder.length-1;index>=0;index--){
    const item=drawOrder[index],local=pointThroughMatrix(item.inverse,world);
    const x=Math.floor(local[0]),y=Math.floor(local[1]);
    if(x<0||y<0||x>=item.im.width||y>=item.im.height){
      checks.push({slot:item.slot.name,attachment:item.entry.choice.attachment,local:[x,y],
        imageSize:[item.im.width,item.im.height],inBounds:false,alpha:null});
      continue;
    }
    const alpha=imagePixelAt(item.im,x,y).alpha;
    const sampled=alpha>=24?{x,y,alpha}:
      state.sceneMode==="colors"?nearestVisibleTexel(item.im,local[0],local[1],2):null;
    checks.push({slot:item.slot.name,attachment:item.entry.choice.attachment,local:[x,y],
      imageSize:[item.im.width,item.im.height],inBounds:true,alpha,
      sampledPixel:sampled?{x:sampled.x,y:sampled.y}:null});
    if(sampled)return{item,x:sampled.x,y:sampled.y,alpha:sampled.alpha,world,checks};
  }
  return{item:null,world,checks};
}
function setSceneMode(mode){
  state.sceneMode=mode==="colors"?"colors":"layers";
  const selecting=state.sceneMode==="layers";
  const layerButton=$("scene-select-mode"),colorButton=$("scene-color-mode");
  layerButton?.setAttribute("aria-pressed",String(selecting));
  colorButton?.setAttribute("aria-pressed",String(!selecting));
  if(sceneCanvas)sceneCanvas.dataset.mode=state.sceneMode;
  const instructions=$("scene-instructions");
  if(instructions)instructions.textContent=
    "Full Spine scene · click visible artwork to select/deselect its layer, or choose layers in the hierarchy. Selected objects combine into one mask. Color sampling · click a color to include it; hold Option/Alt and click to exclude it.";
}
function addSceneColorSample(hit,event){
  const image=hit.item.im, sample=imagePixelAt(image,hit.x,hit.y);
  if(sample.alpha<24){status("Transparent pixel. Sample visible artwork on the scene.",true);return false;}
  const mode=event.altKey?"exclude":"include";
  const existing=state.colorSelections.findIndex(rule=>rule.mode===mode&&colorSamplesMatch(rule,sample.color));
  if(existing>=0){
    state.colorSelections.splice(existing,1);
    status("Removed "+mode+" color #"+colorHex(sample.color)+". Press Make Mask to update the contour.");
  }else{
    if(state.colorSelections.length>=24){status("The color selection is limited to 24 samples. Remove a sample before adding another.",true);return false;}
    state.colorSelections.push({mode,color:sample.color,tolerance:COLOR_SAMPLE_TOLERANCE});
    state.editorOpenResult=null;
    status((mode==="exclude"?"Excluded ":"Included ")+"color #"+colorHex(sample.color)+". Press Make Mask to update the contour.");
  }
  return true;
}
function handleSceneColorPick(event){
  const point=scenePointFromEvent(event),hit=sceneHitAt(point);
  if(!hit?.item){status("Click visible artwork in the full scene to sample a color.",true);return;}
  if(hit.item.entry){
    if(!state.selectedChoiceIndexes.has(hit.item.entry.choiceIndex))
      state.selectedChoiceIndexes.add(hit.item.entry.choiceIndex);
    syncTreeChecks();
    selectSource(false,true);
  }else if(hit.tile){
    state.source=hit.tile.record.image;
    state.sourceFile=hit.tile.record.file;
    $("source-name").textContent=state.sourceFile.name+" · "+state.source.width+" × "+state.source.height;
  }
  if(!addSceneColorSample(hit,event))return;
  clearResult();
  renderScenePreview();
  renderColorSelections();
  updateMakeButton();
}
function selectSceneObject(event){
  const scene=state.scene,point=scenePointFromEvent(event),hit=sceneHitAt(point);
  if(!scene||!point||!hit?.item){
    state.lastScenePickDiagnostic={received:true,sceneReady:!!scene,canvasPoint:point||null,hit:null,checks:hit?.checks||[]};
    if(state.json)state.selectedChoiceIndexes.clear();
    syncTreeChecks();renderScenePreview();clearResult();
    state.editorOpenResult=null;state.actionErrorLabel=null;
    selectSource(false,true);updateMakeButton();
    status("Scene selection cleared. Choose a layer or sample colors, then press Make Mask.");
    return;
  }
  if(hit.tile){
    state.source=hit.tile.record.image;
    state.sourceFile=hit.tile.record.file;
    $("source-name").textContent=state.sourceFile.name+" · "+state.source.width+" × "+state.source.height;
    state.editorOpenResult=null;state.actionErrorLabel=null;
    showPreview();clearResult();updateMakeButton();
    status("Selected "+state.sourceFile.name+". Switch to Sample colors to choose colors, then press Make Mask.");
    return;
  }
  const choice=hit.item.entry.choice,hitChoice=choice;
  state.lastScenePickDiagnostic={
    received:true,canvasPoint:point,worldPoint:hit.world,
    scene:{minX:scene.minX,maxY:scene.maxY,scale:scene.scale,offsetX:scene.offsetX,offsetY:scene.offsetY},
    checks:hit.checks,hit:{choiceIndex:hit.item.entry.choiceIndex,slot:hitChoice.slot,attachment:hitChoice.attachment}
  };
  if(state.selectedChoiceIndexes.has(hit.item.entry.choiceIndex))state.selectedChoiceIndexes.delete(hit.item.entry.choiceIndex);
  else state.selectedChoiceIndexes.add(hit.item.entry.choiceIndex);
  syncTreeChecks();renderScenePreview();clearResult();
  state.editorOpenResult=null;state.actionErrorLabel=null;
  selectSource(false,true);updateMakeButton();
  status("Selected "+choice.slot+" / "+choice.attachment+". Press Make Mask when the layer and color selections are ready.");
}
function pointThroughMatrix(matrix,point){
 return[
  matrix[0]*point[0]+matrix[2]*point[1]+matrix[4],
  matrix[1]*point[0]+matrix[3]*point[1]+matrix[5]
 ];
}
// Spine 4.3 supports weighted clipping vertices. Assign each outline point to
// the selected source bone whose visible texel generated the nearest contour
// point, then express that point in the source bone's setup-pose coordinates.
function weightedMaskVertices(composition,maskPoints){
 const bones=state.json.bones||[],worldFromClip=composition.boneData.cache.get(composition.clipBone);
 if(!worldFromClip)throw Error("Common clipping bone transform is unavailable.");
 const sources=composition.items.map(item=>{
  const boneIndex=bones.findIndex(b=>b.name===item.boneName);
  if(boneIndex<0)throw Error("Selected image bone is missing from the skeleton.");
  const imageCanvas=document.createElement("canvas");
  imageCanvas.width=item.im.width;imageCanvas.height=item.im.height;
  const imageContext=imageCanvas.getContext("2d",{willReadFrequently:true});
  imageContext.drawImage(item.im,0,0);
  const alpha=imageContext.getImageData(0,0,imageCanvas.width,imageCanvas.height).data;
  const boneWorld=composition.boneData.cache.get(item.boneName);
  if(!boneWorld)throw Error("Selected image bone transform is unavailable.");
  return{
   ...item,boneIndex,alpha,imageFromClip:invertMatrix(item.m),
   boneFromClip:multiplyMatrix(invertMatrix(boneWorld),worldFromClip)
  };
 });
 return maskPoints.map(([px,py])=>{
  const point=[composition.minX+px/composition.scale,composition.maxY-py/composition.scale];
  let best=null;
  for(const source of sources){
   const imagePoint=pointThroughMatrix(source.imageFromClip,point);
   const baseX=Math.floor(imagePoint[0]),baseY=Math.floor(imagePoint[1]);
   let nearest=null;
   for(let dy=-4;dy<=4;dy++)for(let dx=-4;dx<=4;dx++){
    const x=baseX+dx,y=baseY+dy;
    if(x<0||y<0||x>=source.im.width||y>=source.im.height)continue;
    if(source.alpha[(y*source.im.width+x)*4+3]<8)continue;
    const candidate=pointThroughMatrix(source.m,[x+0.5,y+0.5]);
    const distance=(candidate[0]-point[0])**2+(candidate[1]-point[1])**2;
    if(!nearest||distance<nearest.distance)nearest={distance};
   }
   // Bridge/slit contour points may lie in the transparent gap between images.
   // In that case, bind to the nearest edge of the closest selected region.
   if(!nearest){
    const x=Math.max(0,Math.min(source.im.width-1,imagePoint[0]));
    const y=Math.max(0,Math.min(source.im.height-1,imagePoint[1]));
    const candidate=pointThroughMatrix(source.m,[x+0.5,y+0.5]);
    nearest={distance:(candidate[0]-point[0])**2+(candidate[1]-point[1])**2};
   }
   if(!best||nearest.distance<best.distance||
      (nearest.distance===best.distance&&source.slotIndex>best.source.slotIndex))
    best={distance:nearest.distance,source};
  }
  if(!best)throw Error("Could not assign a clipping vertex to a selected image bone.");
  const local=pointThroughMatrix(best.source.boneFromClip,point);
  return{influences:[{boneIndex:best.source.boneIndex,x:local[0],y:local[1],weight:1}]};
 });
}
async function generateSelectedObjects(){
 const entries=state.treeChoices.filter(e=>state.selectedChoiceIndexes.has(e.choiceIndex));
 if(!entries.length)throw Error("Select an object in the tree.");
 const groups=new Map();
 for(const entry of entries){
  const skin=entry.choice.skin||"default",key=entry.choice.slot+"\u0000"+skin;
  if(!groups.has(key))groups.set(key,{slot:entry.choice.slot,skin,entries:[]});
  groups.get(key).entries.push(entry);
 }
 if(groups.size>80)throw Error("Select at most 80 slot/skin groups to preserve the 240-vertex mobile budget.");
 const perMaskBudget=Math.max(3,Math.floor(240/groups.size));
 const generated=[];
 for(const group of groups.values()){
  const composition=composeSelectedArtwork(group.entries);
  if(composition.selectedSlots.length!==1)
   throw Error("Each independent clipping mask must target exactly one Spine slot.");
  const image=composition.canvas.getContext("2d",{willReadFrequently:true})
    .getImageData(0,0,composition.canvas.width,composition.canvas.height);
  const mask=imageMask(image,{
   highlightFaces:$("highlight-edges").checked,
   colorSelections:state.colorSelections,
   vertexBudget:perMaskBudget
  });
  const points=mask.points.map(([x,y])=>[
   composition.minX+x/composition.scale,
   composition.maxY-y/composition.scale
  ]);
  generated.push({
   slot:group.slot,skin:group.skin,attachment:group.entries[0].choice.attachment,
   composition,mask,points,clipBone:composition.clipBone
  });
 }
 const totalVertices=generated.reduce((sum,item)=>sum+item.mask.points.length,0);
 if(totalVertices>240)
  throw Error("Combined mobile clipping budget exceeded: "+totalVertices+" vertices for "+generated.length+" slot/skin masks.");
 const output=exportLocalEditorSlotMasks(state.json,generated.map(item=>({
  slot:item.slot,skin:item.skin,attachment:item.attachment,
  clipBone:item.clipBone,points:item.points
 })));
 normalizeWildcardTexturePaths(output.json,entries);
 const first=generated[0],stats={
  ...first.mask.stats,
  vertices:totalVertices,
  mobileVertexBudget:240,
  concurrentSkeletons:30,
  totalSceneClippingVertices:totalVertices*30,
  mobileQualityPassed:generated.every(item=>item.mask.stats.mobileQualityPassed),
  innerHolesPreserved:generated.every(item=>item.mask.stats.innerHolesPreserved),
  highlightApplied:generated.every(item=>item.mask.stats.highlightApplied),
  shapes:generated.reduce((sum,item)=>sum+item.mask.stats.shapes,0),
  darkLeakPercent:Math.max(...generated.map(item=>item.mask.stats.darkLeakPercent||0)),
  missingLightPercent:Math.max(...generated.map(item=>item.mask.stats.missingLightPercent||0)),
  slotMaskCount:generated.length,
  perSlot:generated.map(item=>({
   slot:item.slot,skin:item.skin,vertices:item.mask.stats.vertices,
   mobileVertexBudget:item.mask.stats.mobileVertexBudget,
   innerHolesPreserved:item.mask.stats.innerHolesPreserved,
   highlightApplied:item.mask.stats.highlightApplied
  }))
 };
 const aggregateMask={...first.mask,stats};
 state.source=first.composition.canvas;
 state.sourceFile=null;
 state.result={
  mask:aggregateMask,masks:generated.map(item=>item.mask),json:output.json,
  slot:output.clippingSlots[first.slot],clippingSlots:output.clippingSlots,
  imageOnly:false,multi:true,selectedSlots:output.selectedSlots,
  weightedBones:generated.length
 };
 showPreview(first.mask);
 $("download-json").disabled=false;$("native-preview").disabled=false;
 $("download-spine-zip").disabled=false;$("download-png").hidden=true;
 $("summary").textContent=generated.length+" SLOT MASKS · "+totalVertices+" vertices";
 status("Independent slot masks ready.");
}

async function decode(file) {
  if (typeof createImageBitmap === "function") return createImageBitmap(file);
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(Error("Unable to decode image.")); };
    img.src = url;
  });
}

// Import ordinary project files or a ZIP without sending source bytes anywhere.
// ZIP entries are validated from the central directory before decompression.
async function unpackSpineZip(file) {
  const maxArchive=128*1024*1024, maxFiles=240, maxEntry=32*1024*1024;
  if(file.size>maxArchive) throw Error("ZIP exceeds 128 MB. Open its folder instead.");
  const buf=new Uint8Array(await file.arrayBuffer()), dv=new DataView(buf.buffer);
  const get16=p=>dv.getUint16(p,true),get32=p=>dv.getUint32(p,true);
  let end=-1;
  for(let p=buf.length-22;p>=Math.max(0,buf.length-65557);p--){
    if(get32(p)===0x06054b50 && p+22+get16(p+20)<=buf.length){end=p;break;}
  }
  if(end<0)throw Error("ZIP central directory not found.");
  const count=get16(end+10), directorySize=get32(end+12);
  let cursor=get32(end+16);
  if(count>maxFiles||cursor+directorySize>buf.length||get16(end+8)!==count)
    throw Error("ZIP is too large or uses an unsupported directory format.");
  const files=[];let uncompressedTotal=0;
  const supported=/\.(json|spine|skel|atlas|png|webp|jpe?g)$/i;
  for(let i=0;i<count;i++){
    if(cursor+46>buf.length||get32(cursor)!==0x02014b50)throw Error("Invalid ZIP entry header.");
    const flags=get16(cursor+8),method=get16(cursor+10),crc=get32(cursor+16);
    const compressed=get32(cursor+20),size=get32(cursor+24);
    const nameLength=get16(cursor+28),extra=get16(cursor+30),comment=get16(cursor+32);
    const local=get32(cursor+42),nameEnd=cursor+46+nameLength;
    if(nameEnd+extra+comment>buf.length)throw Error("Truncated ZIP directory.");
    const entryName=new TextDecoder().decode(buf.subarray(cursor+46,nameEnd)).replace(/\\/g,"/");
    cursor=nameEnd+extra+comment;
    if(entryName.endsWith("/")||entryName.startsWith("__MACOSX/")||!supported.test(entryName))continue;
    if(entryName.startsWith("/")||entryName.split("/").some(part=>part===".."||part==="."))throw Error("Unsafe ZIP entry path.");
    if(flags&1||![0,8].includes(method))throw Error("Encrypted or unsupported ZIP compression.");
    if(size>maxEntry||compressed>maxEntry||size+uncompressedTotal>maxArchive)
      throw Error("ZIP contains a file larger than the local import limit.");
    if(local+30>buf.length||get32(local)!==0x04034b50)throw Error("Invalid ZIP local header.");
    const start=local+30+get16(local+26)+get16(local+28);
    if(start+compressed>buf.length)throw Error("Truncated ZIP member.");
    const body=buf.slice(start,start+compressed);
    let decoded;
    if(method===0)decoded=body;
    else{
      if(typeof DecompressionStream!=="function")
        throw Error("This browser cannot unpack ZIP. Choose an extracted folder.");
      try{
        const stream=new Blob([body]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
        decoded=new Uint8Array(await new Response(stream).arrayBuffer());
      }catch(e){throw Error("Unable to expand ZIP member "+entryName+": "+e.message);}
    }
    if(decoded.length!==size||crc32(decoded)!==crc)
      throw Error("ZIP verification failed for "+entryName);
    uncompressedTotal+=size;
    const name=entryName.split("/").at(-1);
    const mime=/\.png$/i.test(name)?"image/png":/\.webp$/i.test(name)?"image/webp":/\.jpe?g$/i.test(name)?"image/jpeg":"application/octet-stream";
    files.push(new File([decoded],name,{type:mime,lastModified:file.lastModified}));
  }
  if(!files.length)throw Error("ZIP has no Spine skeleton or region images.");
  return files;
}
async function importProjectFiles(fileList, replace=false) {
  const selected=Array.from(fileList||[]);
  if(!selected.length)return {status:"empty"};
  try{
    const imported=[];
    for(const file of selected){
      if(/\.zip$/i.test(file.name))imported.push(...await unpackSpineZip(file));
      else imported.push(file);
    }
    if(replace)$("reset").click();
    await addFiles(imported);
    if(state.binary&&!state.json)$("bridge-setup").open=true;
    if(!state.json&&!state.images.length&&!state.binary)
      return {status:"failed",error:"No supported Spine skeleton or image was imported."};
    return {status:"loaded",mode:state.json?"spine-json":state.binary?"spine-binary":"image",
      skeleton:!!state.json,imageCount:state.images.length};
  }catch(error){
    status("Project import: "+error.message,true);
    return {status:"failed",error:String(error?.message||error)};
  }
}

async function addFiles(fileList, fromBridge = false) {
  if (!fromBridge) state.bridge = null;
  clearResult();
  const files = Array.from(fileList || []);
  const imageDecodeErrors = [];
  try {
    for (const file of files) {
      if (/\.json$/i.test(file.name)) {
        const obj = JSON.parse(await file.text());
        if (!Array.isArray(obj.slots) || !obj.skins) continue; // ignore archive metadata JSON, not a skeleton
        state.json = obj; state.binary = null;
        state.base = basename(file.name);
      } else if (/\.(spine|skel)$/i.test(file.name)) {
        if (!state.json) {
          state.binary = file;
          state.base = basename(file.name);
        }
      } else if (file.type.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(file.name)) {
        let image;
        try {
          image = await decode(file);
        } catch (error) {
          imageDecodeErrors.push(file.name + ": " + String(error?.message || error));
          continue;
        }
        state.images = state.images.filter(x => x.file.name !== file.name);
        state.images.push({ image, file });
        if (!state.json && !state.binary) state.base = basename(file.name);
      } else if (/\.(atlas|txt)$/i.test(file.name)) {
        const text=await file.text(),regions=parseSpineAtlas(text);
        if(regions.length)state.atlases=state.atlases.filter(item=>item.file.name!==file.name).concat({file,text,regions});
      }
    }
    let convertError=null;
    if(state.binary && !state.json && /\.spine$/i.test(state.binary.name)){
      try {
        status("Converting selected .spine using the locally installed Spine Editor…");
        const data=await convertLocalSpineBinary(state.binary);
        if(!Array.isArray(data.slots)||!data.skins)throw Error("Spine CLI exported invalid skeleton data.");
        state.json=data;
        state.base=basename(state.binary.name);
        state.binary=null;
      }catch(error){
        convertError=String(error?.message||error);
        $("bridge-setup").open=true;
      }
    }
    setTargets();
    selectSource();
    const skippedImages = imageDecodeErrors.length
      ? " · skipped " + imageDecodeErrors.length + " unreadable image(s): " + imageDecodeErrors.slice(0, 3).join("; ")
      : "";
    if (state.binary && !state.json && convertError)
      status("Native Spine conversion: "+convertError+" · Install Bridge or choose a JSON export with images.",true);
    else if (state.binary && !state.json) status("Binary .spine / .skel needs conversion. Import from Spine Editor using the Bridge, or supply its exported JSON with region PNGs.", true);
    else if (state.json && state.images.length) status("Spine JSON loaded · " + state.images.length + " texture(s) ready" + skippedImages + ". Select layers or sample colors, then press Make Mask.", imageDecodeErrors.length > 0 && state.images.length === 0);
    else if (state.json) status("Spine JSON loaded, but no texture could be decoded" + skippedImages + ".", true);
    else if (state.images.length) status("Image loaded. A new Spine 4.3 skeleton with one clipping attachment will be created." + skippedImages, imageDecodeErrors.length > 0 && state.images.length === 0);
    else status("No Spine JSON or region image found. Select a project ZIP, folder or exported Spine JSON with images.", true);
    // Generation is explicit: the artist chooses objects in the hierarchy first.
  } catch (e) { status(e.message, true); }
}
function imageThumbnail(image) {
  const width = 84, height = 52;
  const scale = Math.min(width / image.width, height / image.height);
  const drawWidth = Math.max(1, Math.round(image.width * scale));
  const drawHeight = Math.max(1, Math.round(image.height * scale));
  const thumb = document.createElement("canvas");
  thumb.width = width;
  thumb.height = height;
  const context = thumb.getContext("2d");
  context.drawImage(image, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
  return thumb.toDataURL("image/png");
}
function renderPreviewImageChoices() {
  const root = $("preview-image-choices");
  if (!root) return;
  root.replaceChildren();
  if (!state.images.length) {
    const empty = document.createElement("span");
    empty.className = "preview-image-empty";
    empty.textContent = "Open a Spine project with region images to see previews here.";
    root.append(empty);
    return;
  }
  state.images.forEach((record, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "preview-image-choice";
    button.dataset.imageIndex = String(index);
    button.setAttribute("aria-pressed", String(record.image === state.source));
    button.setAttribute("aria-label", "Preview " + record.file.name + " for color sampling");
    button.title = "Show " + record.file.name + " in the color-sampling preview";
    const thumbnail = document.createElement("img");
    thumbnail.alt = "";
    thumbnail.src = record.thumbnail || (record.thumbnail = imageThumbnail(record.image));
    const label = document.createElement("span");
    label.textContent = record.file.name;
    button.append(thumbnail, label);
    button.addEventListener("click", () => {
      $("image-source").value = String(index);
      selectSource(true);
      status("Previewing " + record.file.name + ". Click the large picture to include a color; hold Option/Alt and click to exclude it.");
    });
    root.append(button);
  });
}
function selectSource(fromPicker = false, preserveColors = false) {
  const previousSource = state.source;
  const selected = targetInput.value === ""
    ? state.treeChoices.find(entry => state.selectedChoiceIndexes.has(entry.choiceIndex))?.choice || null
    : (state.choices?.[Number(targetInput.value)] || null);
  const picker = $("image-source");
  if (!fromPicker) {
    let matched = -1;
    if (selected) {
      matched = state.images.findIndex(f => basename(f.file.name) === basename(selected.path));
      if (matched < 0) matched = state.images.findIndex(f => basename(f.file.name) === basename(selected.attachment));
    } else if (!state.json && state.images.length === 1) matched = 0;
    picker.value = matched < 0 ? "" : String(matched);
  }
  const index = picker.value === "" ? -1 : Number(picker.value);
  const imageRecord = index >= 0 ? state.images[index] : null;
  if (fromPicker && state.json && imageRecord) {
    const imageName = basename(imageRecord.file.name);
    const matching = (state.choices || []).map((choice, choiceIndex) => ({
      choice, choiceIndex
    })).filter(({choice}) =>
      basename(choice.path) === imageName || basename(choice.attachment) === imageName
    );
    if (matching.length === 1) targetInput.value = String(matching[0].choiceIndex);
    else if (!state.selectedChoiceIndexes.size && matching.length > 1) targetInput.value = "";
  }
  state.source = imageRecord?.image || null;
  state.sourceFile = imageRecord?.file || null;
  if (state.source !== previousSource) {
    if(!preserveColors)state.editorOpenResult = null;
    renderColorSelections();
  }
  if (state.source) {
    $("source-name").textContent = state.sourceFile.name + " · " + state.source.width + " × " + state.source.height;
    showPreview();
  } else {
    $("source-name").textContent = "No image supplied";
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
  renderPreviewImageChoices();
  clearResult();
  updateMakeButton();
}
// The Spine clipping attachment needs a connected polygon, but the visible
// image must use the ORIGINAL artwork silhouette, never the bridge/slit map.
// Applying this alpha to the second image makes the routing geometry invisible.
function visibleAlphaCanvas(mask) {
  if (!mask?.visibleAlpha || mask.visibleAlpha.length !== mask.analysisWidth*mask.analysisHeight)
    throw Error("Visible silhouette alpha is unavailable.");
  const a=document.createElement("canvas");
  a.width=mask.analysisWidth; a.height=mask.analysisHeight;
  const context=a.getContext("2d",{willReadFrequently:true});
  const pixels=context.createImageData(a.width,a.height);
  for(let i=0;i<mask.visibleAlpha.length;i++){
    const j=i*4;
    pixels.data[j]=pixels.data[j+1]=pixels.data[j+2]=255;
    pixels.data[j+3]=mask.visibleAlpha[i];
  }
  context.putImageData(pixels,0,0);
  return a;
}
function createMaskedTexture(mask,w,h,secondImage=null){
  const texture=document.createElement("canvas");
  texture.width=w;texture.height=h;
  const paint=texture.getContext("2d",{willReadFrequently:true});
  if(secondImage) paint.drawImage(secondImage,0,0,w,h);
  else {
    const gradient=paint.createLinearGradient(0,0,w,h);
    gradient.addColorStop(0,"#2192e4");gradient.addColorStop(.5,"#12bdad");
    gradient.addColorStop(1,"#f39922");
    paint.fillStyle=gradient;paint.fillRect(0,0,w,h);
  }
  const alpha=visibleAlphaCanvas(mask);
  paint.globalCompositeOperation="destination-in";
  // Nearest-neighbour keeps transparent background pixels fully transparent
  // even if a one-pixel gap is located between two letter strokes.
  paint.imageSmoothingEnabled=false;
  paint.drawImage(alpha,0,0,w,h);
  paint.globalCompositeOperation="source-over";
  return texture;
}
function drawColorSelectionPreview() {
  if (!state.source || !state.colorSelections.length) return;
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = pixels.data, count = canvas.width * canvas.height;
  const base = new Uint8Array(count);
  for (let i = 0; i < count; i++) base[i] = data[i * 4 + 3] >= 24 ? 1 : 0;
  const includes = state.colorSelections.filter(rule => rule.mode === "include");
  const excludes = state.colorSelections.filter(rule => rule.mode === "exclude");
  const included = includes.length
    ? applyColorSelection(base, pixels, includes)
    : base;
  const excluded = new Uint8Array(count);
  for (const rule of excludes) {
    const matched = applyColorSelection(base, pixels, [
      { mode: "include", color: rule.color, tolerance: rule.tolerance }
    ]);
    for (let i = 0; i < count; i++) if (matched[i]) excluded[i] = 1;
  }
  const overlay = ctx.createImageData(canvas.width, canvas.height);
  for (let i = 0; i < count; i++) {
    if (!base[i]) continue;
    const p = i * 4;
    if (excluded[i]) {
      overlay.data[p] = 255;
      overlay.data[p + 1] = 48;
      overlay.data[p + 2] = 48;
      overlay.data[p + 3] = 160;
    } else if (included[i]) {
      overlay.data[p] = 42;
      overlay.data[p + 1] = 220;
      overlay.data[p + 2] = 155;
      overlay.data[p + 3] = 112;
    } else if (includes.length) {
      overlay.data[p] = 0;
      overlay.data[p + 1] = 0;
      overlay.data[p + 2] = 0;
      overlay.data[p + 3] = 150;
    }
  }
  ctx.putImageData(overlay, 0, 0);
}
function showPreview(mask) {
  if(!state.source)return;
  const w=state.source.width,h=state.source.height;
  const scale=Math.min(1,1100/Math.max(w,h));
  canvas.width=Math.max(1,Math.round(w*scale));
  canvas.height=Math.max(1,Math.round(h*scale));
  ctx.clearRect(0,0,canvas.width,canvas.height);
  if(!mask || state.colorSelections.length){
    // While choosing colors, keep the original artwork visible so included
    // and excluded regions can be inspected before regenerating the mask.
    ctx.drawImage(state.source,0,0,canvas.width,canvas.height);
    drawColorSelectionPreview();
    return;
  }
  const texture=createMaskedTexture(mask,canvas.width,canvas.height,state.fillImage||null);
  ctx.drawImage(texture,0,0);
  if(!$("show-points").checked)return; // no routing outlines in normal preview
  const sx=canvas.width/mask.analysisWidth,sy=canvas.height/mask.analysisHeight;
  ctx.beginPath();
  mask.points.forEach(([x,y],i)=>i?ctx.lineTo(x*sx,y*sy):ctx.moveTo(x*sx,y*sy));
  ctx.closePath();
  ctx.strokeStyle="#ff9b28";ctx.lineWidth=1;ctx.stroke();
  ctx.fillStyle="#75e4ff";
  if(mask.points.length<1200)for(const [x,y] of mask.points)
    ctx.fillRect(x*sx-1,y*sy-1,2,2);
}

const COLOR_SAMPLE_TOLERANCE = 24;
function colorHex(color) {
  return color.map(value => Math.max(0, Math.min(255, Math.round(value)))
    .toString(16).padStart(2, "0")).join("").toUpperCase();
}
function colorSamplesMatch(a, b) {
  return a.color.every((value, i) => Math.abs(value - b[i]) <= 2);
}
function renderColorSelections() {
  const root = $("color-picks");
  if (!root) return;
  root.replaceChildren();
  state.colorSelections.forEach((rule, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "color-pick-chip " + rule.mode;
    button.dataset.colorIndex = String(index);
    button.style.setProperty("--sample-color", "rgb(" + rule.color.join(",") + ")");
    const sign = rule.mode === "exclude" ? "−" : "+";
    button.textContent = sign + " #" + colorHex(rule.color) + " ×";
    button.title = "Remove this " + rule.mode + " color sample";
    root.append(button);
  });
  $("clear-color-picks").disabled = state.colorSelections.length === 0;
  $("color-pick-help").textContent = state.colorSelections.length
    ? state.colorSelections.length + (state.colorSelections.length === 1 ? " color sample selected" : " color samples selected")
    : "No color samples selected.";
}
function imagePixelAt(source, x, y) {
  const probe = document.createElement("canvas");
  probe.width = 1;
  probe.height = 1;
  const probeContext = probe.getContext("2d", { willReadFrequently: true });
  probeContext.imageSmoothingEnabled = false;
  probeContext.drawImage(source, x, y, 1, 1, 0, 0, 1, 1);
  const pixel = probeContext.getImageData(0, 0, 1, 1).data;
  return { color: [pixel[0], pixel[1], pixel[2]], alpha: pixel[3] };
}
function nearestVisibleTexel(source,localX,localY,radius=2){
  const centerX=Math.floor(localX),centerY=Math.floor(localY);
  const left=Math.max(0,centerX-radius),top=Math.max(0,centerY-radius);
  const right=Math.min(source.width-1,centerX+radius),bottom=Math.min(source.height-1,centerY+radius);
  if(right<left||bottom<top)return null;
  const width=right-left+1,height=bottom-top+1,probe=document.createElement("canvas");
  probe.width=width;probe.height=height;
  const context=probe.getContext("2d",{willReadFrequently:true});
  context.imageSmoothingEnabled=false;
  context.drawImage(source,left,top,width,height,0,0,width,height);
  const pixels=context.getImageData(0,0,width,height).data;
  let best=null;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const index=(y*width+x)*4,alpha=pixels[index+3];
    if(alpha<24)continue;
    const sourceX=left+x,sourceY=top+y;
    const distance=(sourceX+.5-localX)**2+(sourceY+.5-localY)**2;
    if(!best||distance<best.distance){
      best={distance,x:sourceX,y:sourceY,alpha};
    }
  }
  return best?{x:best.x,y:best.y,alpha:best.alpha}:null;
}
function previewPixelCoordinates(event) {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height || !canvas.width || !canvas.height) return null;
  // The canvas uses object-fit:contain; account for the centered letterbox.
  const scale = Math.min(rect.width / canvas.width, rect.height / canvas.height);
  const drawWidth = canvas.width * scale, drawHeight = canvas.height * scale;
  const left = rect.left + (rect.width - drawWidth) / 2;
  const top = rect.top + (rect.height - drawHeight) / 2;
  const localX = event.clientX - left, localY = event.clientY - top;
  if (localX < 0 || localY < 0 || localX >= drawWidth || localY >= drawHeight) return null;
  return {
    x: Math.max(0, Math.min(state.source.width - 1, Math.floor(localX / drawWidth * state.source.width))),
    y: Math.max(0, Math.min(state.source.height - 1, Math.floor(localY / drawHeight * state.source.height)))
  };
}
function handlePreviewColorPick(event) {
  if (!state.source) return;
  const point = previewPixelCoordinates(event);
  if (!point) return;
  let sample;
  try {
    sample = imagePixelAt(state.source, point.x, point.y);
  } catch (error) {
    status("Eyedropper could not sample this pixel: " + error.message, true);
    return;
  }
  if (sample.alpha < 24) {
    status("Transparent pixel. Sample a visible color on the artwork.", true);
    return;
  }
  const mode = event.altKey ? "exclude" : "include";
  const existing = state.colorSelections.findIndex(rule =>
    rule.mode === mode && colorSamplesMatch(rule, sample.color));
  if (existing >= 0) {
    state.colorSelections.splice(existing, 1);
    status("Removed " + mode + " color #" + colorHex(sample.color) + ". Press Make Mask to update the contour.");
  } else {
    if (state.colorSelections.length >= 24) {
      status("The color selection is limited to 24 samples. Remove a sample before adding another.", true);
      return;
    }
    state.colorSelections.push({
      mode,
      color: sample.color,
      tolerance: COLOR_SAMPLE_TOLERANCE
    });
    state.editorOpenResult = null;
    status((mode === "exclude" ? "Excluded " : "Included ") +
      "color #" + colorHex(sample.color) + ". Press Make Mask to update the contour.");
  }
  clearResult();
  showPreview();
  renderColorSelections();
  updateMakeButton();
}
sceneCanvas.addEventListener("click",event=>{
  if(state.sceneMode==="colors"||event.altKey)handleSceneColorPick(event);
  else selectSceneObject(event);
});
$("scene-select-mode").addEventListener("click",()=>setSceneMode("layers"));
$("scene-color-mode").addEventListener("click",()=>setSceneMode("colors"));
setSceneMode("layers");
canvas.addEventListener("click", handlePreviewColorPick);
canvas.addEventListener("contextmenu", event => {
  if (event.altKey) event.preventDefault();
});
$("color-picks").addEventListener("click", event => {
  const button = event.target.closest("button[data-color-index]");
  if (!button) return;
  const index = Number(button.dataset.colorIndex);
  if (!Number.isInteger(index) || index < 0 || index >= state.colorSelections.length) return;
  state.colorSelections.splice(index, 1);
  clearResult();
  showPreview();
  renderColorSelections();
  updateMakeButton();
  status("Removed color sample. Press Make Mask to update the contour.");
});
$("clear-color-picks").addEventListener("click", () => {
  if (!state.colorSelections.length) return;
  state.colorSelections = [];
  clearResult();
  showPreview();
  renderColorSelections();
  updateMakeButton();
  status("Cleared all eyedropper color rules. Press Make Mask to rebuild the silhouette.");
});

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob), a = document.createElement("a");
  a.href = url; a.download = filename; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
function setAgentMode(enabled) {
  document.body.classList.toggle("agent-mode", !!enabled);
  const toggle = $("agent-toggle");
  toggle.textContent = enabled ? "Simple" : "Agents";
  toggle.setAttribute("aria-expanded", String(!!enabled));
}
setAgentMode(new URLSearchParams(location.search).get("mode") === "agent");
$("agent-toggle").addEventListener("click", () => {
  setAgentMode(!document.body.classList.contains("agent-mode"));
});

function selectedRegion() {
  return targetInput.value === "" ? null : (state.choices?.[Number(targetInput.value)] || null);
}
async function generate() {
  if (state.binary && !state.json) {
    status("Binary .spine needs conversion by a licensed Spine Editor. It cannot be merged into this browser-only JSON exporter.", true);
    return;
  }
  if (!state.source) { status("Select the exact PNG region to trace (not a packed atlas page).", true); return; }
  if (state.json && !selectedRegion()) { status("Select a region attachment from the skeleton.", true); return; }
  $("generate").disabled = true;
  status("Tracing all visible parts and connecting the internal contours…");
  await new Promise(resolve => requestAnimationFrame(resolve));
  try {
    const originalW = state.source.width, originalH = state.source.height;
    const max = Math.max(originalW, originalH);
    const scale = Math.min(1, 850 / max);
    const aw = Math.max(1, Math.round(originalW * scale));
    const ah = Math.max(1, Math.round(originalH * scale));
    const work = document.createElement("canvas"); work.width = aw; work.height = ah;
    const wc = work.getContext("2d", { willReadFrequently: true });
    wc.clearRect(0, 0, aw, ah);
    wc.drawImage(state.source, 0, 0, aw, ah);
    const settings = { highlightFaces: $("highlight-edges").checked, colorSelections: state.colorSelections };
    const mask = imageMask(wc.getImageData(0,0,aw,ah), settings);
    if (mask.points.length < 3) throw Error("Clipping polygon must have at least 3 vertices.");
    const selected = selectedRegion();
    const points = mask.points.map(([x,y]) => [x / aw * originalW, y / ah * originalH]);
    const output = exportJson(state.json, selected, points, originalW, originalH);
    state.result = { mask, json: output.json, slot: output.slot, imageOnly: !state.json };
    showPreview(mask);
    $("download-json").disabled = false;
    $("native-preview").disabled = false;
    $("download-spine-zip").disabled = false;
    $("download-png").hidden = !!state.json;
    const s = mask.stats;
    $("summary").textContent = "ONE CLIPPING MASK · " + s.vertices + "/" + s.mobileVertexBudget +
      " vertices · " + s.concurrentSkeletons + " mobile skeletons: " +
      s.totalSceneClippingVertices + " total · " +
      (s.highlightApplied ? "Light faces only" : "Full silhouette") + " · Invisible connectors";
    const profile = s.highlightRequested
      ? (s.highlightApplied ? "Automatic light-face edges; dark shadows excluded."
         : "Light-edge mode used standard silhouette fallback (" + s.highlightReason + ").")
      : "Full silhouette edge mode.";
    status(profile + " Mobile geometry: " + s.vertices +
      " vertices; dark coverage " + s.darkLeakPercent + "%; lost light " +
      s.missingLightPercent + "%. JSON and ZIP are ready.");
  } catch (e) {
    state.result = null;
    $("download-json").disabled = true;
    status("Mask failed validation: " + e.message, true);
  } finally { $("generate").disabled = false; }
}
filesInput.addEventListener("change", e => {
  const selected=Array.from(e.target.files||[]);
  void importProjectFiles(selected,selected.some(file=>/\.(zip|spine|skel|json)$/i.test(file.name)));
});
$("open-project").addEventListener("click",()=> $("project-files").click());
$("open-folder").addEventListener("click",()=> $("project-folder").click());
$("open-editor").addEventListener("click",()=> void connectEditor(false));
$("project-files").addEventListener("change", async e => {
  if (!e.target.files?.length) return;
  const result = await importProjectFiles(e.target.files, true);
  if (result.status === "loaded") {
    quickFileFallbackAvailable = false;
    $("quick-choose-project").hidden = true;
    status("Project loaded. Select layers or sample colors, then press Make Mask.");
  }
});
$("project-folder").addEventListener("change",e=>{void importProjectFiles(e.target.files,true);});
targetInput.addEventListener("change", () => {selectSource();status("Target region selected. Press Make Mask to generate.");});
$("image-source").addEventListener("change", () => {selectSource(true);status("Preview texture selected. Sample colors if needed, then press Make Mask.");});
$("generate").addEventListener("click", () => void invokeMakeMaskFromButton());

// Reuse the validated generator and preserved-project ZIP exporter. Never
// replace the original upload or silently choose an ambiguous Spine region.
async function doEverything() {
  if (quickBusy) return;
  const button = document.body.classList.contains("agent-mode") ? $("generate") : $("do-all");
  if (!state.source && !state.json && !state.binary) {
    simpleBridgeRequested = true;
    await connectEditor(false);
    const bridgeWaitStarted = Date.now();
    while ((connectEditor.busy || connectEditor.manualQueued) &&
           Date.now() - bridgeWaitStarted < 215000) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!state.source && !state.json && !state.binary) {
      quickFileFallbackAvailable = true;
      const choose = $("quick-choose-project");
      choose.hidden = false;
      choose.textContent = "Choose project files";
      choose.setAttribute("aria-label", "Choose project files");
      status("Bridge unavailable or no open project. Choose project files, select layers or colors, then press Make Mask.");
      return;
    }
  }
  if (state.binary && !state.json) {
    setAgentMode(true);
    status("This binary Spine project needs the native Bridge or an exported JSON with images.", true);
    return;
  }
  const hasLayerSelection = !!state.json && state.selectedChoiceIndexes.size > 0;
  const hasColorOnlySelection = !!state.source && state.colorSelections.length > 0 &&
    (!state.json || !!selectedRegion());
  if (state.json && !hasLayerSelection && !hasColorOnlySelection) {
    status("Select one or more Spine layers, or choose a texture and sample colors, then press Make Mask.", true);
    updateMakeButton();
    return;
  }
  if (!state.json && !state.source) {
    setAgentMode(true);
    status("Select a source image first.", true);
    return;
  }
  quickBusy = true;
  updateMakeButton();
  button.textContent = "Creating…";
  try {
    if (hasLayerSelection) await generateSelectedObjects();
    else await generate();
    if (!state.result) throw Error("Mask generation failed. Review the selection and preview.");
    let editorWriteResult = null;
    if (state.bridge && state.json) {
      editorWriteResult = await writeToEditor(++bridgeWriteEpoch);
      if (editorWriteResult !== true) editorWriteResult = false;
    }
    const zip = await buildPreservedSpineProjectZip();
    downloadBlob(new Blob([zip], { type: "application/zip" }),
      (state.base || "mask") + "-complete-spine-mask.zip");
    const editorFailure = editorWriteResult === false
      ? ($("bridge-status").textContent || "The local Spine Editor did not confirm the save.")
      : state.json && !state.bridge
        ? "Spine Bridge is not connected. Click Spine to import the live project; this ZIP is saved locally."
        : null;
    status(editorFailure
      ? "Spine ZIP saved locally. Editor sync failed: " + editorFailure
      : state.bridge && state.editorOpenResult === true
        ? "Mask opened in Spine. Complete Spine ZIP also saved; verifying with licensed Editor…"
        : "Mask generated by explicit Make Mask action. Complete Spine ZIP saved; verifying with licensed Editor…",
      !!editorFailure);
    void verifyLinuxZip(zip,{download:false}).then(result => {
      if (editorFailure) {
        const linux = result?.status === "ready"
          ? " Licensed Ubuntu Editor verification also produced a ZIP."
          : " Linux verification: " + (result?.error || "not confirmed.");
        status("Spine ZIP saved locally. Local Editor sync failed: " + editorFailure + linux, true);
      }
    });
  } catch (error) {
    state.actionErrorLabel = /continuous selected slot range|non-consecutive group/i.test(error.message) ? "Select consecutive items" : "Mask failed";
    status("Make Mask failed: " + error.message, true);
  } finally {
    quickBusy = false;
    updateMakeButton();
    if (state.actionErrorLabel) button.textContent = state.actionErrorLabel;
    else if (state.editorOpenResult === true) button.textContent = "Opened in Spine";
    else if (state.editorOpenResult === "saved") button.textContent = "Saved";
    else if (state.editorOpenResult === false) button.textContent = "Spine error";
  }
}
async function invokeMakeMaskFromButton(){
  explicitMakeMaskAction=true;
  try{return await window.SpineMaskAgentControl.makeMask();}
  finally{explicitMakeMaskAction=false;}
}
async function verifyLinuxZip(zip=null,{download=true}={}){
  if(linuxVerifyBusy)return {status:"busy"};
  linuxVerifyBusy=true;
  const control=$("linux-verify");
  control.disabled=true;
  try{
    if(!zip){
      if(!state.result)throw Error("Press Make Mask before verifying the Spine project.");
      zip=await buildPreservedSpineProjectZip();
    }
    const link=$("linux-result-link");
    link.hidden=true;
    if(linuxResultUrl){URL.revokeObjectURL(linuxResultUrl);linuxResultUrl=null;}
    status("Uploading full Spine ZIP to private Linux CI (up to 64 MiB)…");
    const job=await submitSpineProject(zip,(state.base||"spine")+"-mask.zip");
    state.linuxCI={id:job.id,status:"queued"};
    status("Ubuntu Spine Editor 4.3.26 verification queued: "+job.id);
    const native=await pollSpineResult(job,{onStatus:report=>{
      state.linuxCI={id:job.id,status:report.status};
      if(report.status==="queued")status("Ubuntu Spine Editor verification running or queued: "+job.id);
    }});
    linuxResultUrl=URL.createObjectURL(new Blob([native.bytes],{type:"application/zip"}));
    link.href=linuxResultUrl;
    link.hidden=false;
    state.linuxCI={id:job.id,status:"ready",bytes:native.bytes.length,
      inputSha256:native.inputSha256,outputSha256:native.outputSha256};
    status("Linux Spine Editor verified complete project. Native ZIP available.");
    const filename=(state.base||"spine")+"-linux-native.zip";
    if(download)downloadBlob(new Blob([native.bytes],{type:"application/zip"}),filename);
    return {status:"ready",bytes:native.bytes,filename,jobId:job.id,verifiedBy:"Spine Editor 4.3.26",
      inputSha256:native.inputSha256,outputSha256:native.outputSha256,receipt:native.receipt};
  }catch(error){
    state.linuxCI={status:"failed",error:String(error?.message||error)};
    status("Linux CI: "+error.message+" · The local Spine ZIP is unaffected.",true);
    return {status:"failed",error:String(error?.message||error)};
  }finally{linuxVerifyBusy=false;control.disabled=false;}
}
$("linux-verify").addEventListener("click",()=>void verifyLinuxZip());
$("do-all").addEventListener("click", () => void invokeMakeMaskFromButton());
$("quick-from-spine").addEventListener("click", () => {
  simpleBridgeRequested = true;
  $("quick-bridge-status").hidden = false;
  bridgeStatus("Connecting to open Spine Editor…");
  void connectEditor(false);
});
$("quick-choose-project").addEventListener("click", () => {
  if (quickFileFallbackAvailable || !bridgeInstalled) {
    $("project-files").click();
    return;
  }
  simpleBridgeRequested = true;
  void connectEditor(false, true);
});
$("highlight-edges").addEventListener("change", () => {
  clearResult();
  if(state.source)showPreview();
  updateMakeButton();
  status("Mask mode changed. Press Make Mask to rebuild the clipping mask.");
});
// Stable agent interface. No image data is exposed here or transmitted.
Object.defineProperty(window,"SpineMaskAgentControl",{
  value:Object.freeze({
    getHighlightEdges:()=>$("highlight-edges").checked,
    getColorSelections:()=>state.colorSelections.map(rule=>({...rule,color:[...rule.color]})),
    getScenePickDiagnostic:()=>state.lastScenePickDiagnostic,
    setHighlightEdges:enabled=>{
      $("highlight-edges").checked=!!enabled;
      return $("highlight-edges").checked;
    },
    loadFiles:async files=>importProjectFiles(files,true),
    getSelectableObjects:()=>state.treeChoices.map(entry=>{
      const slot=(state.json?.slots||[]).find(item=>item.name===entry.choice.slot);
      return {choiceIndex:entry.choiceIndex,slot:entry.choice.slot,attachment:entry.choice.attachment,
        skin:entry.choice.skin||"default",path:entry.choice.path||"",bone:slot?.bone||null,
        selected:state.selectedChoiceIndexes.has(entry.choiceIndex)};
    }),
    setSelectedObjects:targets=>{
      if(!Array.isArray(targets)||!targets.length)throw Error("Exact mask targets are required.");
      const matched=[];
      for(const target of targets){
        if(!target||typeof target!=="object"||typeof target.slot!=="string"||
          typeof target.attachment!=="string")throw Error("Each mask target needs exact slot and attachment names.");
        const candidates=state.treeChoices.filter(entry=>{
          const c=entry.choice;
          return c.slot===target.slot&&c.attachment===target.attachment&&
            (target.skin===undefined||(c.skin||"default")===target.skin)&&
            (target.path===undefined||(c.path||"")===target.path);
        });
        if(candidates.length!==1)throw Error("Mask target did not resolve uniquely: "+target.slot+"/"+target.attachment);
        matched.push(candidates[0]);
      }
      if(new Set(matched.map(x=>x.choiceIndex)).size!==matched.length)
        throw Error("Duplicate mask targets are not allowed.");
      state.selectedChoiceIndexes=new Set(matched.map(x=>x.choiceIndex));
      syncTreeChecks();renderScenePreview();updateMakeButton();clearResult();
      return matched.map(entry=>({choiceIndex:entry.choiceIndex,slot:entry.choice.slot,
        attachment:entry.choice.attachment,skin:entry.choice.skin,path:entry.choice.path}));
    },
    makeMask:async()=>{
      if(!explicitMakeMaskAction)throw Error("Press Make Mask to generate and open the selected mask in Spine.");
      explicitMakeMaskAction=false;
      return doEverything();
    },
    runFullWorkflow:async()=>{
      if(!explicitMakeMaskAction)throw Error("Press Make Mask to run the agent workflow and open the mask in Spine.");
      explicitMakeMaskAction=false;
      if(!state.json)throw Error("A Spine JSON skeleton with region images is required for automated masking.");
      const hasLayerSelection=state.selectedChoiceIndexes.size>0;
      const hasColorOnlySelection=!!state.source&&state.colorSelections.length>0&&!!selectedRegion();
      if(!hasLayerSelection&&!hasColorOnlySelection)
        throw Error("Select Spine layer(s) or sample colors before making a mask.");
      if(hasLayerSelection)await generateSelectedObjects();
      else await generate();
      if(!state.result?.json)throw Error("Mask generation did not produce a Spine JSON result.");
      if(state.bridge){
        const opened=await writeToEditor(++bridgeWriteEpoch);
        if(!opened)return {status:"failed",error:$("bridge-status").textContent||"Spine Editor did not confirm opening."};
      }
      const prepared=await buildPreservedSpineProjectZip();
      const native=await verifyLinuxZip(prepared,{download:false});
      if(native.status!=="ready"||!(native.bytes instanceof Uint8Array))
        return {status:"failed",error:native.error||"Native Spine Editor verification did not complete.",
          mask:{result:state.result.mask.stats,linux:state.linuxCI||{status:"failed"}}};
      return {status:"ready",artifact:{bytes:native.bytes,filename:native.filename},
        mask:{result:state.result.mask.stats,linux:{status:"ready",id:native.jobId,bytes:native.bytes.length,
          inputSha256:native.inputSha256,outputSha256:native.outputSha256,receipt:native.receipt,
          verifiedBy:native.verifiedBy}}};
    },
    generate:async()=>{
      if(!explicitMakeMaskAction)throw Error("Press Make Mask to generate the selected mask.");
      explicitMakeMaskAction=false;
      return doEverything();
    },
    verifyLinuxCI:()=>verifyLinuxZip(),
    getLinuxStatus:()=>state.linuxCI||{status:"idle"},
    getStatus:()=>({ready:!!state.result,selectionPending:false,
      mode:$("highlight-edges").checked?"light-faces":"silhouette",
      selectedTargets:state.selectedChoiceIndexes.size,selectedColorRules:state.colorSelections.length,
      editor:state.editorOpenResult===true?"opened":state.editorOpenResult==="saved"?"saved":state.editorOpenResult===false?"error":"not-opened",
      preview:{visible:hasVisibleScenePreview(),
        mode:state.scene?.previewFallback?"texture-fallback":"assembled",
        imageCount:state.scene?.imageTiles?.length||state.scene?.items?.length||0},
      result:state.result?{vertices:state.result.mask.stats.vertices,
        highlightApplied:state.result.mask.stats.highlightApplied,
        mobileQualityPassed:state.result.mask.stats.mobileQualityPassed,
        mobileVertexBudget:state.result.mask.stats.mobileVertexBudget,
        concurrentSkeletons:state.result.mask.stats.concurrentSkeletons,
        totalSceneClippingVertices:state.result.mask.stats.totalSceneClippingVertices,
        darkLeakPercent:state.result.mask.stats.darkLeakPercent,
        missingLightPercent:state.result.mask.stats.missingLightPercent}:null})
  }),
  writable:false,configurable:false
});
$("show-points").addEventListener("change", () => showPreview(state.result?.mask));
$("download-json").addEventListener("click", () => {
  if (!state.result) return;
  downloadBlob(new Blob([JSON.stringify(state.result.json, null, 2)], { type: "application/json" }),
    (state.base || "spine") + "-mask.json");
});
$("download-png").addEventListener("click", async () => {
  if (!state.source) return;
  const c = document.createElement("canvas");
  c.width = state.source.width; c.height = state.source.height;
  c.getContext("2d").drawImage(state.source,0,0);
  const blob = await new Promise(r => c.toBlob(r, "image/png"));
  if (blob) downloadBlob(blob, "image.png");
});
$("reset").addEventListener("click", () => {
  state.images = []; state.atlases=[];state.atlasCrops.clear();state.json = null; state.binary = null; state.source = null;state.scene=null;
  state.colorSelections = [];
  renderColorSelections();
  state.bridge = null;
  state.sourceFile = null; state.choices = []; filesInput.value = "";
  $("project-files").value=""; $("project-folder").value="";
  targetInput.replaceChildren(); $("target-row").hidden = true;
  $("image-source").replaceChildren(); $("image-row").hidden = true;
  renderPreviewImageChoices();
  $("source-name").textContent = "No image supplied";
  state.fillImage?.close?.(); state.fillImage=null;
  $("native-fill").value="";
  ctx.clearRect(0, 0, canvas.width, canvas.height); clearResult();renderScenePreview();
  
status("Open a Spine project ZIP, folder or JSON + images. For a live .spine project use Import from Spine Editor.");
});
for (const evt of ["dragenter","dragover"]) document.addEventListener(evt, e => {
  e.preventDefault(); document.body.classList.add("dragging");
});
document.addEventListener("dragleave", e => { if (!e.relatedTarget) document.body.classList.remove("dragging"); });
document.addEventListener("drop", e => {
  e.preventDefault(); document.body.classList.remove("dragging");
  if (e.dataTransfer?.files.length) void importProjectFiles(e.dataTransfer.files,
    Array.from(e.dataTransfer.files).some(file=>/\.(zip|spine|skel|json)$/i.test(file.name)));
});
// Upload only selected clipping vertices and the user-authorized replacement
// texture, never the source artwork itself. The gateway erases data after a
// successful result retrieval, or when its short retention expires.
const NATIVE_GATEWAY="https://spine-mask-native-gateway.vladyslavchaplygin.workers.dev";
const bytes=x=>new TextEncoder().encode(x);
function crc32(data){
  let v=0xffffffff;
  for (const n of data){v^=n;for(let i=0;i<8;i++)v=(v>>>1)^((v&1)?0xedb88320:0)}
  return (v^0xffffffff)>>>0;
}
function zipMemory(files){
  const locals=[],centrals=[];let offset=0;
  const join=items=>{const n=items.reduce((v,x)=>v+x.length,0),out=new Uint8Array(n);let p=0;for(const x of items){out.set(x,p);p+=x.length}return out};
  for(const [name,data] of files){
    const n=bytes(name),size=data.length,c=crc32(data);
    const a=new Uint8Array(30),v=new DataView(a.buffer);
    v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);
    v.setUint16(6,0x800,true); // UTF-8 paths (including localized Spine images)
    v.setUint32(14,c,true);v.setUint32(18,size,true);v.setUint32(22,size,true);v.setUint16(26,n.length,true);
    locals.push(a,n,data);
    const b=new Uint8Array(46),w=new DataView(b.buffer);
    w.setUint32(0,0x02014b50,true);w.setUint16(4,20,true);w.setUint16(6,20,true);
    w.setUint16(8,0x800,true);
    w.setUint32(16,c,true);w.setUint32(20,size,true);w.setUint32(24,size,true);w.setUint16(28,n.length,true);
    w.setUint32(42,offset,true);
    centrals.push(b,n);
    offset+=a.length+n.length+size;
  }
  const cd=join(centrals),eocd=new Uint8Array(22),dv=new DataView(eocd.buffer);
  dv.setUint32(0,0x06054b50,true);dv.setUint16(8,files.length,true);dv.setUint16(10,files.length,true);
  dv.setUint32(12,cd.length,true);dv.setUint32(16,offset,true);
  return join([...locals,cd,eocd]);
}
function nativeStatus(text,error=false){
  $("native-status").textContent=text;
  $("native-status").dataset.error=error?"yes":"no";
}
// The ZIP is self-contained: one Spine clip and a fill texture with alpha
// equal to the ORIGINAL silhouette. Rendering the included fill never shows
// connector pixels, even when the clip must remain one contiguous polygon.

// User download must retain the ACTUAL skeleton and every supplied asset.
// The tiny scene.json + fill.png package below is only for private native PNG
// rendering, not a replacement for the artist's Spine project.
async function buildPreservedSpineProjectZip(){
  if(!state.result?.json)throw Error("Generate a mask first.");
  const base=(state.base||"spine").replace(/[^a-z0-9_-]/gi,"_").slice(0,80)||"spine";
  const output=[[base+"-mask.json",bytes(JSON.stringify(state.result.json,null,2))]];
  const seen=new Set([output[0][0].toLowerCase()]);
  let total=output[0][1].length;
  function safeImagePath(file){
    const relative=String(file.webkitRelativePath||"").replace(/\\/g,"/");
    const parts=relative.split("/");
    const folder=parts.findIndex(x=>x.toLowerCase()==="images");
    const suffix=folder>=0?parts.slice(folder+1):[file.name];
    if(!suffix.length||suffix.some(x=>!x||x==="."||x===".."||x.includes("/")||x.includes("\\")||/[\x00-\x1f]/.test(x)))
      throw Error("Unsafe source image path.");
    return "images/"+suffix.join("/");
  }
  for(const item of state.images){
    const path=safeImagePath(item.file);
    const key=path.toLowerCase();
    if(seen.has(key))throw Error("Duplicate image path in Spine project: "+path);
    const buffer=new Uint8Array(await item.file.arrayBuffer());
    total+=buffer.length;
    if(total>128*1024*1024)throw Error("Project ZIP exceeds 128 MB.");
    output.push([path,buffer]);seen.add(key);
  }
  for(const atlas of state.atlases){
    const name=String(atlas.file.name||"").split(/[\\/]/).pop();
    if(!name||name==="."||name===".."||/[\\x00-\\x1f]/.test(name))throw Error("Unsafe Spine atlas filename.");
    const key=name.toLowerCase();
    if(seen.has(key))throw Error("Duplicate atlas path in Spine project: "+name);
    const pages=new Set(atlas.regions.map(region=>region.page));
    const rewritten=atlas.text.split(/\r?\n/).map(line=>{
      const page=line.trim();
      return line&&!/^\s/.test(line)&&pages.has(page)?"images/"+page.split(/[\\/]/).pop():line;
    }).join("\n");
    const buffer=bytes(rewritten);
    total+=buffer.length;
    if(total>128*1024*1024)throw Error("Project ZIP exceeds 128 MB.");
    output.push([name,buffer]);seen.add(key);
  }
  if(state.result.imageOnly){
    const canvas=document.createElement("canvas");
    canvas.width=state.source.width;canvas.height=state.source.height;
    canvas.getContext("2d").drawImage(state.source,0,0);
    const blob=await new Promise((resolve,reject)=>canvas.toBlob(x=>
      x?resolve(x):reject(Error("Could not encode image-only Spine texture.")),"image/png"));
    const path="images/image.png";
    if(!seen.has(path)){
      const data=new Uint8Array(await blob.arrayBuffer());
      total+=data.length;
      if(total>128*1024*1024)throw Error("Project ZIP exceeds 128 MB.");
      output.push([path,data]);seen.add(path);
    }
  }
  if(output.length<2)throw Error("Spine source images are missing.");
  if(output.length>240)throw Error("Too many project assets for this ZIP.");
  return zipMemory(output);
}

async function buildInvisibleBridgePackage(){
  if(!state.result||!state.source)throw Error("Generate a mask first.");
  const mask=state.result.mask;
  if(mask.points.length>2500)throw Error("Native Spine limit: 2500 clip vertices.");
  const sw=state.source.width,sh=state.source.height;
  const ratio=Math.min(1,512/Math.max(sw,sh));
  const w=Math.max(1,Math.round(sw*ratio)),h=Math.max(1,Math.round(sh*ratio));
  const scaled=mask.points.map(([x,y])=>[x*w/mask.analysisWidth,y*h/mask.analysisHeight]);
  const vertices=maskVertices(scaled,w,h,{width:w,height:h});
  const scene={
    skeleton:{spine:"4.3.26",x:-w/2,y:-h/2,width:w,height:h,images:"./images/"},
    bones:[{name:"root"}],
    slots:[{name:"mask",bone:"root",attachment:"clip"},{name:"fill",bone:"root",attachment:"fill"}],
    skins:[{name:"default",attachments:{
      mask:{clip:{type:"clipping",end:"fill",vertexCount:scaled.length,vertices}},
      fill:{fill:{type:"region",path:"fill",width:w,height:h}}
    }}],
    animations:{"mask-preview":{bones:{root:{translate:[{time:0,x:0,y:0},{time:.1,x:0,y:0}]}}}}
  };
  const secondary=$("native-fill").files?.[0];
  let sourceFill=state.fillImage;
  if(secondary&&!sourceFill)sourceFill=await decode(secondary);
  const c=createMaskedTexture(mask,w,h,sourceFill);
  if(sourceFill!==state.fillImage)sourceFill?.close?.();
  const png=await new Promise((resolve,reject)=>c.toBlob(b=>b?resolve(b):reject(Error("Could not encode replacement image.")),"image/png"));
  const zip=zipMemory([
    ["scene.json",bytes(JSON.stringify(scene))],
    ["images/fill.png",new Uint8Array(await png.arrayBuffer())]
  ]);
  if(zip.length>1048576)throw Error("Native request exceeds the 1 MB private upload limit.");
  return zip;
}

async function nativeRender(){
  if(!state.result||!state.source)return;
  const mask=state.result.mask;
  if(mask.points.length>2500){nativeStatus("Native Editor limit: simplify mask below 2500 vertices.",true);return;}
  $("native-preview").disabled=true;
  $("native-result").hidden=true;
  state.nativeAbort?.abort();
  if(state.nativeURL)URL.revokeObjectURL(state.nativeURL);
  state.nativeURL=null;
  const controller=new AbortController();
  state.nativeAbort=controller;
  const signal=controller.signal;
  try{
    const zip=await buildInvisibleBridgePackage();
    nativeStatus("Uploading encrypted-in-transit mask geometry to private gateway…");
    const sessionResponse=await fetch(NATIVE_GATEWAY+"/v1/sessions",{method:"POST",signal});
    if(!sessionResponse.ok)throw Error("Private gateway could not open a session (HTTP "+sessionResponse.status+").");
    const {id,uploadToken,resultToken}=await sessionResponse.json();
    if(!id||!uploadToken||!resultToken)throw Error("Invalid gateway session.");
    const upload=await fetch(NATIVE_GATEWAY+"/v1/sessions/"+id+"/input",{
      method:"PUT",headers:{Authorization:"Bearer "+uploadToken,"Content-Type":"application/zip"},
      body:zip,signal
    });
    if(upload.status!==202)throw Error("Private upload failed (HTTP "+upload.status+").");
    nativeStatus("Queued for licensed Spine Editor 4.3.26. Waiting for native PNG…");
    for(let attempt=0;attempt<170;attempt++){
      await new Promise((resolve,reject)=>{
        const t=setTimeout(resolve,5000);
        signal.addEventListener("abort",()=>{clearTimeout(t);reject(Error("Cancelled."))},{once:true});
      });
      const r=await fetch(NATIVE_GATEWAY+"/v1/sessions/"+id+"/result",{
        headers:{Authorization:"Bearer "+resultToken},signal,cache:"no-store"
      });
      if(r.status===202)continue;
      if(!r.ok)throw Error("Native result unavailable (HTTP "+r.status+").");
      const blob=await r.blob();
      if(blob.type!=="image/png"||blob.size<50)throw Error("Invalid native PNG.");
      state.nativeURL=URL.createObjectURL(blob);
      $("native-image").src=state.nativeURL;
      $("native-result").hidden=false;
      nativeStatus("Rendered by licensed Spine Editor 4.3.26.");
      return;
    }
    throw Error("Private session expired before the native Editor returned the image.");
  }catch(e){
    if(!signal.aborted)nativeStatus("Native render: "+e.message,true);
  }finally{
    if(state.nativeAbort===controller)state.nativeAbort=null;
    $("native-preview").disabled=!state.result;
  }
}
$("native-fill").addEventListener("change",async()=>{
  try {
    state.fillImage?.close?.();state.fillImage=null;
    const file=$("native-fill").files?.[0];
    if(file)state.fillImage=await decode(file);
    if(state.result)showPreview(state.result.mask);
  }catch(e){nativeStatus("Unable to read second image: "+e.message,true);}
});
$("download-spine-zip").addEventListener("click",async()=>{
  if(!state.result)return;
  const button=$("download-spine-zip");
  button.disabled=true;
  try{
    const zip=await buildPreservedSpineProjectZip();
    downloadBlob(new Blob([zip],{type:"application/zip"}),(state.base||"mask")+"-complete-spine-mask.zip");
  }catch(e){nativeStatus("Spine ZIP: "+e.message,true);}
  finally{button.disabled=!state.result;}
});
$("native-preview").addEventListener("click",nativeRender);
$("native-download").addEventListener("click",()=>{
  if(!state.nativeURL)return;
  const a=document.createElement("a");
  a.href=state.nativeURL;a.download=(state.base||"mask")+"-spine-native.png";
  document.body.append(a);a.click();a.remove();
});



// Chrome extension Native Messaging bridge. Content-script messages run inside
// the browser's isolated world: postMessage is the only page transport. This
// never sends NDA images to GitHub, Cloudflare, or any other network service.
const BRIDGE_CHANNEL="spine-mask-native-v1";
const bridgePending=new Map();
let bridgeWriteEpoch=0, bridgeWriterBusy=false, bridgeLastRendered=0;
const requestBridge=(method,params={},deadline=25000)=>new Promise((resolve,reject)=>{
  const id="mask_"+crypto.randomUUID().replaceAll("-","");
  const timer=setTimeout(()=>{
    bridgePending.delete(id);reject(new Error("Chrome Native Messaging bridge unavailable"));
  },deadline);
  bridgePending.set(id,{resolve,reject,timer});
  window.postMessage({channel:BRIDGE_CHANNEL,type:"request",id,method,params},location.origin);
});
window.addEventListener("message",event=>{
  if(event.source!==window||event.origin!==location.origin)return;
  const m=event.data;
  if(!m||m.channel!==BRIDGE_CHANNEL||m.type!=="response"||!bridgePending.has(m.id))return;
  const pending=bridgePending.get(m.id);
  clearTimeout(pending.timer);bridgePending.delete(m.id);
  if(m.ok===true)pending.resolve(m.result);
  else pending.reject(new Error(String(m.error||"Native bridge unavailable")));
});
function bridgeStatus(message,error=false){
  const element=$("bridge-status");
  if(element){element.textContent=message;element.dataset.error=error?"yes":"no";}
  // Simple must show Bridge progress and failure without switching to Agents.
  const canChooseFiles = /no unambiguous open Spine project|bridge unavailable|native messaging bridge not connected|native messaging host unavailable|bridge.*disconnected|bridge.*timeout/i.test(message);
  quickFileFallbackAvailable = canChooseFiles;
  if(simpleBridgeRequested){
    const quick=$("quick-bridge-status");
    quick.textContent=message;quick.hidden=false;
    quick.dataset.error=error?"yes":"no";
    const choose=$("quick-choose-project");
    choose.hidden=!canChooseFiles;
    if(canChooseFiles){
      choose.textContent="Choose project files";
      choose.setAttribute("aria-label","Choose project files");
    }
    reflectBridgeInstall();
  }
}
function decode64(s){
  const raw=atob(s),out=new Uint8Array(raw.length);
  for(let i=0;i<raw.length;i++)out[i]=raw.charCodeAt(i);
  return out;
}
function encode64(part){
  let output="";
  for(let i=0;i<part.length;i+=8192)
    output+=String.fromCharCode(...part.subarray(i,i+8192));
  return btoa(output);
}
function imageFileMime(name){
  if(/\.png$/i.test(name))return "image/png";
  if(/\.jpe?g$/i.test(name))return "image/jpeg";
  if(/\.webp$/i.test(name))return "image/webp";
  return "application/json";
}
async function readBridgeFile(session,item){
  const parts=[],max=32*1024*1024;
  if(!Number.isInteger(item.size)||item.size<0||item.size>max)
    throw Error("Source image or skeleton too large for local bridge.");
  let received=0;
  while(received<item.size){
    const packet=await requestBridge("read_chunk",{session,key:item.key,offset:received},25000);
    if(!packet||packet.offset!==received||packet.total!==item.size)
      throw Error("Local Spine project changed during read.");
    const segment=decode64(packet.base64||"");
    if(segment.length===0||received+segment.length>item.size)
      throw Error("Invalid native project chunk.");
    parts.push(segment);received+=segment.length;
  }
  return new File(parts,item.name,{type:imageFileMime(item.name)});
}

// The browser's user-selected .spine bytes are sent ONLY to the local Chrome
// Native Messaging host. No server, absolute path or filesystem read is used.
async function convertLocalSpineBinary(file){
  if(file.size<=0||file.size>32*1024*1024)
    throw Error("Native conversion supports .spine files up to 32 MB.");
  const response=await requestBridge("ping",{},5500);
  if(response?.protocol!=="spinemask/1")throw Error("Spine Mask Bridge needs an update.");
  const raw=new Uint8Array(await file.arrayBuffer());
  const hashed=new Uint8Array(await crypto.subtle.digest("SHA-256",raw));
  const digest=[...hashed].map(x=>x.toString(16).padStart(2,"0")).join("");
  const start=await requestBridge("begin_import",{
    name:file.name,size:raw.length,sha256:digest
  },15000);
  if(!start?.session)throw Error("Local Spine import session unavailable.");
  const chunkSize=48*1024;
  for(let offset=0;offset<raw.length;offset+=chunkSize){
    const piece=raw.subarray(offset,Math.min(offset+chunkSize,raw.length));
    const res=await requestBridge("import_chunk",{
      session:start.session,offset,base64:encode64(piece)
    },25000);
    if(res?.written!==offset+piece.length)
      throw Error("Spine native import verification failed.");
  }
  const completed=await requestBridge("finish_import",{session:start.session},195000);
  if(!completed||completed.session!==start.session||
     !Number.isInteger(completed.size)||completed.size<20||completed.size>32*1024*1024)
    throw Error("Native Spine export did not return valid JSON metadata.");
  const blocks=[],expected=completed.size;
  let received=0;
  while(received<expected){
    const res=await requestBridge("read_import_chunk",{
      session:start.session,offset:received
    },25000);
    if(!res||res.offset!==received||res.total!==expected)
      throw Error("Native Spine export changed during read.");
    const part=decode64(res.base64||"");
    if(!part.length||received+part.length>expected)
      throw Error("Invalid native JSON data chunk.");
    blocks.push(part);received+=part.length;
  }
  const buffer=new Uint8Array(expected);
  let offset=0;
  for(const block of blocks){buffer.set(block,offset);offset+=block.length;}
  try{return JSON.parse(new TextDecoder().decode(buffer));}
  catch(error){throw Error("Spine native export returned invalid JSON.");}
}

async function connectEditor(auto=false,choose=false){
  if(connectEditor.busy){
    if(!auto){
      connectEditor.manualQueued=true;
      connectEditor.chooseQueued=!!choose || !!connectEditor.chooseQueued;
      bridgeStatus("Completing bridge check; requested import will start automatically…");
    }
    return;
  }
  connectEditor.busy=true;
  bridgeStatus("Connecting to locally installed Spine Editor…");
  try{
    const ping=await requestBridge("ping",{},auto?1200:2500);
    if(ping?.protocol!=="spinemask/1"||ping?.connected!==true){
      bridgeNeedsUpdate=true;
      throw Error("Outdated Chrome native bridge. Update Bridge to continue.");
    }
    const requiredCapabilities=["multi-slot-clipping","weighted-clipping","spine-atlas-region-assets"];
    const platform=ping.platform;
    if(platform!=="Linux"&&platform!=="Windows")requiredCapabilities.push("originating-editor-open");
    const availableCapabilities=Array.isArray(ping.capabilities)?ping.capabilities:[];
    const missingCapabilities=requiredCapabilities.filter(capability=>!availableCapabilities.includes(capability));
    if(missingCapabilities.length){
      bridgeNeedsUpdate=true;
      throw Error("Bridge update required: "+missingCapabilities.join(", ")+".");
    }
    bridgeNeedsUpdate=false;
    bridgeInstalled=true;
    reflectBridgeInstall();
    const opened=await requestBridge(choose?"choose_project":"open_project",{},210000);
    if(!opened?.open){
      bridgeStatus("Chrome bridge connected · no unambiguous open Spine project ("+
        (opened?.reason||"not detected")+")");
      return;
    }
    const selected=opened.files||[];
    if(!Array.isArray(selected)||!selected.length||selected.length>80)
      throw Error("Invalid project file manifest from native Spine bridge.");
    // Always import skeleton first; images follow. No project bytes are sent
    // to a server, and Native Messaging never allows arbitrary disk paths.
    const ordered=[...selected].sort((a,b)=>(a.key==="skeleton.json"?-1:0)-(b.key==="skeleton.json"?-1:0));
    const files=[],unreadableBridgeImages=[];
    for(const item of ordered){
      try{files.push(await readBridgeFile(opened.session,item));}
      catch(error){
        if(/\.(png|jpe?g|webp)$/i.test(item.name||"")){
          unreadableBridgeImages.push((item.name||item.key)+": "+String(error?.message||error));
          continue;
        }
        throw error;
      }
    }
    $("reset").click();
    state.bridge={session:opened.session,source:opened.source,importedAt:Date.now()};
    bridgeStatus("Linked to "+opened.source+" · loading project and tracing mask…");
    await addFiles(files,true);
    const skippedBridgeNotice=unreadableBridgeImages.length
      ? " · skipped " + unreadableBridgeImages.length + " unreadable texture transfer(s): " + unreadableBridgeImages.slice(0,3).join("; ")
      : "";
    if(hasVisibleScenePreview()){
      const fallback=state.scene?.previewFallback===true;
      bridgeStatus((fallback
        ? "Project loaded · imported texture preview is visible. Check the attachment path if you need the fully assembled scene."
        : "Project scene loaded · choose layers or sample colors, then press Make Mask to apply the result in Spine.") + skippedBridgeNotice);
    }else{
      bridgeStatus("Project loaded, but no previewable textures were imported. Check the active skin and exported image files." + skippedBridgeNotice,true);
    }
  }catch(error){
    const message=String(error?.message||error);
    if(/outdated|update required|missing bridge capability/i.test(message))bridgeNeedsUpdate=true;
    else if(/bridge|native messaging|extension|disconnected|unavailable|timeout/i.test(message))bridgeNeedsUpdate=false;
    if(/bridge|native messaging|extension|disconnected|unavailable|timeout|outdated|update required/i.test(message)){
      bridgeInstalled=false;
      reflectBridgeInstall();
    }
    if(!auto){bridgeStatus("Bridge unavailable: "+error.message+" · Install or update Bridge, or open exported JSON + images.",true);$("bridge-setup").open=true;}
    else bridgeStatus("Chrome Native Messaging bridge not connected. Upload files normally.");
  }finally{
    connectEditor.busy=false;
    if(connectEditor.manualQueued){
      connectEditor.manualQueued=false;
      const queuedChoice=!!connectEditor.chooseQueued;
      connectEditor.chooseQueued=false;
      void connectEditor(false,queuedChoice);
    }
  }
}
async function writeBytesToHost(stage,name,bytes){
  const total=bytes.length,chunkSize=48*1024;
  for(let offset=0;offset<total;offset+=chunkSize){
    const block=bytes.subarray(offset,Math.min(offset+chunkSize,total));
    const result=await requestBridge("write_chunk",{stage,name,offset,base64:encode64(block)},25000);
    if(result?.written!==offset+block.length)
      throw Error("Spine Native Messaging write verification failed.");
  }
}
async function writeToEditor(epoch){
  if(bridgeWriterBusy||!state.bridge||!state.result||!state.json)return;
  bridgeWriterBusy=true;
  const {session}=state.bridge;
  try {
    let merged;
    if(state.result.multi) merged={json:state.result.json};
    else {
      const source=state.source,mask=state.result.mask,selection=selectedRegion();
      if(!selection)throw Error("Select a valid region before native export.");
      const sw=source.width,sh=source.height;
      const points=mask.points.map(([x,y])=>[x*sw/mask.analysisWidth,y*sh/mask.analysisHeight]);
      merged=exportLocalEditorMask(state.json,selection,points,sw,sh);
    }
    // Send only the modified Spine JSON. The original region and its PNG
    // remain untouched. One clipping attachment clips the selected target.
    const encoded=new TextEncoder().encode(JSON.stringify(merged.json));
    if(epoch!==bridgeWriteEpoch||session!==state.bridge?.session)return;
    bridgeStatus("Saving new Spine project with one native clipping mask…");
    const started=await requestBridge("begin_result",{session,
      files:[{name:"mask.json",size:encoded.length}]},25000);
    if(!started?.stage)throw Error("Native output transaction rejected.");
    await writeBytesToHost(started.stage,"mask.json",encoded);
    const saved=await requestBridge("commit_result",{session,stage:started.stage,openEditor:true},210000);
    if(saved?.imported&&saved?.opened){state.editorOpenResult=true;bridgeStatus("Mask applied · "+saved.project+" opened in local Spine Editor.");}
    else if(saved?.imported){state.editorOpenResult="saved";bridgeStatus("New .spine project saved; automatic editor opening could not be verified on this platform.",true);return false;}
    else if(saved?.saved){
      state.editorOpenResult="saved";
      bridgeStatus("New Spine JSON saved. Native editor import was unavailable." +
        (saved.editorError ? " · " + saved.editorError : ""),true);
      return false;
    }
    else throw Error("Spine editor did not confirm output.");
    return true;
  }catch(error){
    state.editorOpenResult=false;
    bridgeStatus("Local Spine export: "+error.message,true);
    return false;
  }
  finally{
    bridgeWriterBusy=false;
  }
}
$("bridge-refresh").addEventListener("click",()=>connectEditor(false));
$("bridge-choose").addEventListener("click",()=>connectEditor(false,true));
window.addEventListener("message",event=>{
  if(event.source===window&&event.origin===location.origin&&
     event.data?.channel===BRIDGE_CHANNEL&&event.data.type==="ready")
    void connectEditor(true);
});
setTimeout(()=>void connectEditor(true),500);

status("Open a Spine project ZIP, folder or JSON + images. For live .spine use Import from Spine Editor.");