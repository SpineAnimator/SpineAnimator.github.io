import { imageMask, availableRegions, exportJson, exportLocalEditorMask, exportLocalEditorMultiMask, maskVertices, getUnambiguousRegionIndex, parseSpineAtlas, findAtlasRegion, decodeSpineMeshGeometry, triangleAffineTransform, interpolateSpineMeshInfluences, applyColorSelection } from "./core.js?v=full-scene-bridge-recovery-20261211";
import { submitSpineProject, pollSpineResult } from "./linux-api.js?v=spine-binary-server-import-20261210";

const $ = id => document.getElementById(id);
const filesInput = $("files"), targetInput = $("target"), canvas = $("preview"), sceneCanvas = $("scene-preview");
const ctx = canvas.getContext("2d", { willReadFrequently: true });
const sceneCtx = sceneCanvas.getContext("2d", { willReadFrequently: true });
const state = { images: [], atlases: [], json: null, binary: null, source: null, sourceFile: null, result: null, scene: null, missingSceneTextures: [], lastScenePickDiagnostic: null, colorSelections: [], base: "mask", fillImage: null, bridge: null, selectedChoiceIndexes: new Set(), treeChoices: [] };
let quickPickerArmed = false;
let quickFileFallbackAvailable = false;
let quickBusy = false;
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
    link.textContent = "Download one-click installer";
  }
}
configureBridgeDownload();
function reflectBridgeInstall() {
  const label = bridgeNeedsUpdate ? "Update Bridge" : "Download one-click installer";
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
  updateApplyButton();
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
const COLOR_SAMPLE_TOLERANCE = 24;
function colorSelectionTargetKey(target){
 if(!target||typeof target.slot!=="string"||typeof target.attachment!=="string")return "";
 return [target.slot,target.attachment,target.skin||"default",target.path||""].join("\u0000");
}
function selectedColorEntries(){
 const targets=new Map();
 for(const rule of state.colorSelections||[]){
  if(!rule.target)continue;
  const key=colorSelectionTargetKey(rule.target);if(!key)continue;
  const entry=state.treeChoices.find(item=>item.choice.slot===rule.target.slot&&
   item.choice.attachment===rule.target.attachment&&(item.choice.skin||"default")===(rule.target.skin||"default")&&
   (rule.target.path===undefined||(item.choice.path||"")===rule.target.path));
  if(!entry)throw Error("The sampled Spine target is no longer present: "+rule.target.slot+"/"+rule.target.attachment);
  targets.set(key,entry);
 }
 return [...targets.values()];
}
function colorRulesForChoice(choice){
 const key=colorSelectionTargetKey({slot:choice.slot,attachment:choice.attachment,skin:choice.skin||"default",path:choice.path||""});
 return(state.colorSelections||[]).filter(rule=>colorSelectionTargetKey(rule.target)===key);
}
function colorFilteredArtwork(image,rules){
 if(!rules.length)return image;
 const work=document.createElement("canvas");work.width=image.width;work.height=image.height;
 const context=work.getContext("2d",{willReadFrequently:true});context.drawImage(image,0,0);
 const pixels=context.getImageData(0,0,work.width,work.height),base=new Uint8Array(work.width*work.height);
 for(let index=0;index<base.length;index++)base[index]=pixels.data[index*4+3]>=24?1:0;
 const selected=applyColorSelection(base,{width:work.width,height:work.height,data:pixels.data},rules);
 for(let index=0;index<selected.length;index++)if(!selected[index])pixels.data[index*4+3]=0;
 context.putImageData(pixels,0,0);return work;
}
function colorHex(color){return color.map(value=>Math.max(0,Math.min(255,Math.round(value))).toString(16).padStart(2,"0")).join("").toUpperCase();}
function colorSamplesMatch(rule,color){return rule.color.every((value,i)=>Math.abs(value-color[i])<=2);}
function renderColorSelections(){
 const root=$("color-picks");if(!root)return;root.replaceChildren();
 state.colorSelections.forEach((rule,index)=>{
  const button=document.createElement("button");button.type="button";button.className="color-pick-chip "+rule.mode;
  button.dataset.colorIndex=String(index);button.style.setProperty("--sample-color","rgb("+rule.color.join(",")+")");
  const sign=rule.mode==="exclude"?"−":"+";
  button.textContent=sign+" #"+colorHex(rule.color)+(rule.target?.slot?" · "+rule.target.slot:"")+" ×";
  button.title="Remove this "+rule.mode+" color sample"+(rule.target?.slot?" on "+rule.target.slot+"/"+rule.target.attachment:"");
  root.append(button);
 });
 $("clear-color-picks").disabled=state.colorSelections.length===0;
 $("color-pick-help").textContent=state.colorSelections.length?
  state.colorSelections.length+(state.colorSelections.length===1?" color sample selected":" color samples selected"):
  "No color samples selected.";
}
function imagePixelAt(source,x,y){
 const probe=document.createElement("canvas");probe.width=1;probe.height=1;
 const probeContext=probe.getContext("2d",{willReadFrequently:true});probeContext.imageSmoothingEnabled=false;
 probeContext.drawImage(source,x,y,1,1,0,0,1,1);
 const pixel=probeContext.getImageData(0,0,1,1).data;
 return{color:[pixel[0],pixel[1],pixel[2]],alpha:pixel[3]};
}
function nearestVisibleTexel(source,localX,localY,radius=2){
 const centerX=Math.floor(localX),centerY=Math.floor(localY),left=Math.max(0,centerX-radius),top=Math.max(0,centerY-radius);
 const right=Math.min(source.width-1,centerX+radius),bottom=Math.min(source.height-1,centerY+radius);
 if(right<left||bottom<top)return null;
 const width=right-left+1,height=bottom-top+1,probe=document.createElement("canvas");probe.width=width;probe.height=height;
 const context=probe.getContext("2d",{willReadFrequently:true});context.imageSmoothingEnabled=false;
 context.drawImage(source,left,top,width,height,0,0,width,height);
 const pixels=context.getImageData(0,0,width,height).data;let best=null;
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const index=(y*width+x)*4,alpha=pixels[index+3];if(alpha<24)continue;
  const sourceX=left+x,sourceY=top+y,distance=(sourceX+.5-localX)**2+(sourceY+.5-localY)**2;
  if(!best||distance<best.distance)best={distance,x:sourceX,y:sourceY,alpha};
 }
 return best?{x:best.x,y:best.y,alpha:best.alpha}:null;
}
function basename(x) { return String(x || "").replace(/\\/g, "/").split("/").pop().replace(/\.[^.]+$/, "").toLowerCase(); }
function sourceForChoice(c) {
  const names = [basename(c.path), basename(c.attachment)];
  const pathKeys = [c.path,c.attachment].filter(Boolean).map(value=>
    String(value).replace(/\\/g,"/").replace(/^\.\//,"").replace(/\.[^/.]+$/,"").toLowerCase()
  );
  const exact = state.images.filter(x=>{
    const relative=String(x.file.webkitRelativePath||x.file.name).replace(/\\/g,"/").replace(/^images\//i,"").replace(/\.[^/.]+$/,"").toLowerCase();
    return pathKeys.some(key=>relative===key||relative.endsWith("/"+key));
  });
  if(exact.length>1)throw Error("Multiple textures match the Spine path: "+(c.path||c.attachment));
  if(exact.length===1)return exact[0];
  const direct = state.images.filter(x => names.includes(basename(x.file.name)));
  if (direct.length > 1) throw Error("Multiple textures share the same filename: " + (c.path || c.attachment));
  if (direct.length === 1) return direct[0];

  const match = findAtlasRegion(state.atlases, c);
  if (!match) return null;
  const pageName = String(match.region.page?.name || "");
  const pageKey = pageName.replace(/\\/g, "/").toLowerCase();
  let pageCandidates = state.images.filter(x => {
    const relative = String(x.file.webkitRelativePath || x.file.name).replace(/\\/g, "/").toLowerCase();
    return relative === pageKey || relative.endsWith("/" + pageKey);
  });
  if (!pageCandidates.length) {
    const pageBase = basename(pageName);
    pageCandidates = state.images.filter(x => basename(x.file.name) === pageBase);
  }
  if (pageCandidates.length !== 1) {
    if (!pageCandidates.length)
      throw Error('Atlas region "' + match.region.name + '" was found, but its page texture "' + pageName + '" is not imported.');
    throw Error('Atlas page "' + pageName + '" matches more than one imported texture.');
  }

  const region = match.region, pageImage = pageCandidates[0].image;
  if (!match.atlas.cropCache) match.atlas.cropCache = new WeakMap();
  let image = match.atlas.cropCache.get(region);
  if (!image) {
    const x = Number(region.x), y = Number(region.y);
    const packedWidth = Number(region.width), packedHeight = Number(region.height);
    const rotation = Number(region.rotate) || 0;
    const rotated = rotation === 90 || rotation === 270;
    const width = rotated ? packedHeight : packedWidth;
    const height = rotated ? packedWidth : packedHeight;
    const originalWidth = Number(region.originalWidth) || width;
    const originalHeight = Number(region.originalHeight) || height;
    const offsetX = Number(region.offsetX) || 0, offsetY = Number(region.offsetY) || 0;
    const targetX = offsetX, targetY = originalHeight - height - offsetY;
    if (![x,y,packedWidth,packedHeight,originalWidth,originalHeight].every(Number.isFinite) ||
        x < 0 || y < 0 || packedWidth <= 0 || packedHeight <= 0 ||
        x + packedWidth > pageImage.width || y + packedHeight > pageImage.height ||
        originalWidth <= 0 || originalHeight <= 0 ||
        targetX < 0 || targetY < 0 || targetX + width > originalWidth || targetY + height > originalHeight)
      throw Error('Atlas region "' + region.name + '" has invalid bounds or trim offsets.');

    image = document.createElement("canvas");
    image.width = Math.ceil(originalWidth);
    image.height = Math.ceil(originalHeight);
    const context = image.getContext("2d");
    if (rotation === 0) {
      context.drawImage(pageImage, x, y, packedWidth, packedHeight, targetX, targetY, packedWidth, packedHeight);
    } else {
      context.save();
      context.translate(targetX + width / 2, targetY + height / 2);
      context.rotate(rotation === 90 ? -Math.PI / 2 : rotation === 270 ? Math.PI / 2 : Math.PI);
      context.drawImage(pageImage, x, y, packedWidth, packedHeight, -packedWidth / 2, -packedHeight / 2, packedWidth, packedHeight);
      context.restore();
    }
    match.atlas.cropCache.set(region, image);
  }
  return { image, file: pageCandidates[0].file, atlas: match.atlas, region };
}
function setTargets() {
  const choices = state.json ? availableRegions(state.json) : [];
  const imagePicker = $("image-source");
  imagePicker.replaceChildren();
  imagePicker.add(new Option("Choose an image...", ""));
  for (let i = 0; i < state.images.length; i++) imagePicker.add(new Option(state.images[i].file.name, String(i)));
  $("image-row").hidden = state.images.length === 0;
  targetInput.replaceChildren();
  if (state.bridge && choices.length > 1)
    targetInput.add(new Option("Select exact Spine region...", ""));
  for (let i = 0; i < choices.length; i++) {
    const c = choices[i]; if (!c.maskable) continue;
    const opt = document.createElement("option");
    opt.value = String(i);
    opt.textContent = c.slot + " / " + c.attachment + " (" + c.skin + ")";
    targetInput.append(opt);
  }
  state.choices = choices;
  $("target-row").hidden = choices.length === 0;
  if (state.json && choices.length === 0)
    status("Skeleton loaded, but no attachments were found in its skins.", true);
  renderSelectionTree();
}

function boneMap(){return new Map((state.json?.bones||[]).map(b=>[b.name,b]));}
function descendantsOf(name){const map=boneMap(),out=new Set([name]);let changed=true;while(changed){changed=false;for(const b of map.values())if(b.parent&&out.has(b.parent)&&!out.has(b.name)){out.add(b.name);changed=true;}}return out;}
function updateMakeButton(){
 const button=$("do-all"),colorEntries=selectedColorEntries(),n=state.selectedChoiceIndexes?.size||0;
 const colorCount=colorEntries.length;
 button.textContent="Make Mask"+(colorCount?" · "+colorCount+" color targets":n?" · "+n:"");
 const canMake=colorCount>0||n>0||(!state.json&&!!state.images.length)||!!state.binary;
 button.disabled=quickBusy||!canMake;
 button.title=colorCount?"Sampled colors from "+colorCount+" Spine objects will form one connected clipping contour.":
  state.json&&!n?"Select an attachment or sample colors on the full scene before making a mask.":"";
}
function syncTreeChecks(){const root=$("selection-tree");if(!root)return;for(const box of root.querySelectorAll('input[type="checkbox"]')){const type=box.dataset.treeType,id=box.dataset.treeId;let keys=[];if(type==="bone"){const d=descendantsOf(id);keys=state.treeChoices.filter(e=>{const s=state.json.slots.find(x=>x.name===e.choice.slot);return e.choice.maskable&&s&&d.has(s.bone);}).map(e=>e.choiceIndex);}else if(type==="slot")keys=state.treeChoices.filter(e=>e.choice.maskable&&e.choice.slot===id).map(e=>e.choiceIndex);else keys=[Number(id)];const count=keys.filter(k=>state.selectedChoiceIndexes.has(k)).length;box.checked=keys.length>0&&count===keys.length;box.indeterminate=count>0&&count<keys.length;}}
function renderSelectionTree(){
 const root=$("selection-tree");if(!root)return;root.replaceChildren();state.selectedChoiceIndexes=new Set();state.treeChoices=[];
 if(!state.json){renderScenePreview();renderColorSelections();updateMakeButton();return;}
 const slots=state.json.slots||[],seen=new Set();
 for(let i=0;i<(state.choices||[]).length;i++){const c=state.choices[i],k=c.skin+"|"+c.slot+"|"+c.attachment+"|"+c.path+"|"+c.type;if(seen.has(k))continue;seen.add(k);state.treeChoices.push({choiceIndex:i,choice:c});}
 const automaticIndex = getUnambiguousRegionIndex(state.treeChoices);
 if (automaticIndex >= 0) state.selectedChoiceIndexes.add(state.treeChoices[automaticIndex].choiceIndex);
 const children=new Map();for(const b of state.json.bones||[]){const p=b.parent||"";if(!children.has(p))children.set(p,[]);children.get(p).push(b);}
 const renderedSlots=new Set();
 const entriesForSlot=name=>state.treeChoices.filter(e=>e.choice.slot===name);
 const makeRow=(parent,label,type,id,keys,level)=>{const row=document.createElement("label");row.className="tree-row";row.style.setProperty("--depth",level);const input=document.createElement("input");input.type="checkbox";input.disabled=!keys().length;input.dataset.treeType=type;input.dataset.treeId=id;const span=document.createElement("span");span.textContent=label;row.append(input,span);parent.append(row);input.addEventListener("change",()=>{root.removeAttribute("data-auto-selected");for(const k of keys()){if(input.checked)state.selectedChoiceIndexes.add(k);else state.selectedChoiceIndexes.delete(k);}syncTreeChecks();clearResult();state.editorOpenResult=null;state.actionErrorLabel=null;updateMakeButton();});return input;};
 const drawBone=(bone,parent,level)=>{const branch=document.createElement("div");branch.className="tree-branch";parent.append(branch);const d=descendantsOf(bone.name);const own=state.treeChoices.filter(e=>{const s=slots.find(x=>x.name===e.choice.slot);return s&&d.has(s.bone);});makeRow(branch,bone.name,"bone",bone.name,()=>own.map(e=>e.choiceIndex),level);const nested=document.createElement("div");nested.className="tree-children";branch.append(nested);
  for(const slot of slots.filter(s=>s.bone===bone.name)){renderedSlots.add(slot.name);const entries=entriesForSlot(slot.name);makeRow(nested,slot.name+(entries.length?"":" (no attachments)"),"slot",slot.name,()=>entries.filter(e=>e.choice.maskable).map(e=>e.choiceIndex),level+1).disabled=!entries.some(e=>e.choice.maskable);if(!entries.length)continue;const sub=document.createElement("div");sub.className="tree-children";nested.append(sub);for(const e of entries)makeRow(sub,e.choice.attachment+(e.choice.type&&e.choice.type!=="region"?" ["+e.choice.type+"]":""),"attachment",String(e.choiceIndex),()=>e.choice.maskable?[e.choiceIndex]:[],level+2).disabled=!e.choice.maskable;}
  for(const child of children.get(bone.name)||[])drawBone(child,nested,level+1);
 };
 const boneNames=new Set((state.json.bones||[]).map(b=>b.name));for(const b of state.json.bones||[])if(!b.parent||!boneNames.has(b.parent))drawBone(b,root,0);
 const unassigned=slots.filter(slot=>!renderedSlots.has(slot.name));
 if(unassigned.length){const branch=document.createElement("div");branch.className="tree-branch";root.append(branch);const heading=document.createElement("div");heading.className="tree-row";const headingText=document.createElement("span");headingText.textContent="Unassigned / missing bone";heading.append(headingText);branch.append(heading);const nested=document.createElement("div");nested.className="tree-children";branch.append(nested);for(const slot of unassigned){const entries=entriesForSlot(slot.name),reason=slot.bone?"unreachable bone":"missing bone";makeRow(nested,slot.name+(entries.length?"":" (no attachments)")+" ["+reason+"]","slot",slot.name,()=>[],1).disabled=true;if(!entries.length)continue;const sub=document.createElement("div");sub.className="tree-children";nested.append(sub);for(const e of entries)makeRow(sub,e.choice.attachment+(e.choice.type&&e.choice.type!=="region"?" ["+e.choice.type+"]":""),"attachment",String(e.choiceIndex),()=>[],2).disabled=true;}}
 if (automaticIndex >= 0) root.dataset.autoSelected = "true";
 else root.removeAttribute("data-auto-selected");
 syncTreeChecks();
 renderScenePreview();renderColorSelections();updateMakeButton();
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
function drawMeshTriangle(ctx,item,triangle,scale,minX,maxY,offsetX=0,offsetY=0){
 const [ia,ib,ic]=triangle,uv=item.mesh.uvs,vertices=item.mesh.vertices;
 const source=[[uv[ia*2]*item.im.width,uv[ia*2+1]*item.im.height],[uv[ib*2]*item.im.width,uv[ib*2+1]*item.im.height],[uv[ic*2]*item.im.width,uv[ic*2+1]*item.im.height]];
 const target=[vertices[ia],vertices[ib],vertices[ic]].map(([x,y])=>[offsetX+(x-minX)*scale,offsetY+(maxY-y)*scale]);
 const affine=triangleAffineTransform(source,target);if(!affine)return;
 const [a,b,c,d,e,f]=affine;
 ctx.save();ctx.setTransform(1,0,0,1,0,0);ctx.beginPath();ctx.moveTo(...target[0]);ctx.lineTo(...target[1]);ctx.lineTo(...target[2]);ctx.closePath();ctx.clip();
 ctx.setTransform(a,b,c,d,e,f);ctx.drawImage(item.maskImage||item.im,0,0);ctx.restore();
}
function composeSelectedArtwork(entries,colorSelections=state.colorSelections,options={}){
 const slots=state.json.slots||[],bones=state.json.bones||[],bd=setupBoneMatrices(),selectedSlots=[...new Set(entries.map(e=>e.choice.slot))].sort((a,b)=>slots.findIndex(s=>s.name===a)-slots.findIndex(s=>s.name===b));
 const orderedEntries=[...entries].sort((a,b)=>slots.findIndex(s=>s.name===a.choice.slot)-slots.findIndex(s=>s.name===b.choice.slot));
 const names=selectedSlots.map(n=>slots.find(s=>s.name===n).bone),common=commonBone(names,bd);
 const clipBone=common||null;if(!clipBone&&!options.sceneOnly)throw Error("No common parent bone was found.");
 for(const name of names){let bone=bd.bones.get(name);while(bone){if(bone.transform&&bone.transform!=="normal")throw Error("Multi-bone masking does not yet support the inheritance mode "+bone.transform+" on bone "+bone.name+".");bone=bone.parent?bd.bones.get(bone.parent):null;}}
 const inv=clipBone?invertMatrix(bd.cache.get(clipBone)):[1,0,0,1,0,0],items=[];
 for(const e of orderedEntries){
  const c=e.choice,slot=slots.find(s=>s.name===c.slot),asset=sourceForChoice(c);
  if(!asset)throw Error("Missing texture for "+c.attachment+" (Spine path: "+c.path+"). Import the matching .atlas file and its page PNG, or an individual region PNG.");
  const im=asset.image,d=c.data||{},slotIndex=slots.findIndex(s=>s.name===slot.name),boneIndex=bones.findIndex(b=>b.name===slot.bone);
  const targetKey=colorSelectionTargetKey({slot:c.slot,attachment:c.attachment,skin:c.skin||"default",path:c.path||""});
  const rules=colorSelections.filter(rule=>colorSelectionTargetKey(rule.target)===targetKey);
  const maskImage=colorFilteredArtwork(im,rules);
  if(boneIndex<0)throw Error("Selected attachment references a missing slot bone: "+slot.bone);
  const isMesh=["mesh","linkedmesh","weightedmesh"].includes(String(c.type||"").toLowerCase());
  if(isMesh){
   const geometry=decodeSpineMeshGeometry(c.meshData||d,{boneCount:bones.length,slotBoneIndex:boneIndex,transformBone:(index,x,y)=>{
    const name=bones[index]?.name,world=name&&bd.cache.get(name);if(!world)throw Error("Mesh references an unknown bone index: "+index);
    return pointThroughMatrix(multiplyMatrix(inv,world),[x,y]);
   }});
   items.push({entry:e,choice:c,slot,im,maskImage,file:asset.file,mesh:geometry,corners:geometry.vertices,boneName:slot.bone,slotIndex,meshAttachment:true});
  }else{
   const w=Number(d.width)||im.width,h=Number(d.height)||im.height,r=(Number(d.rotation)||0)*Math.PI/180,sx=Number(d.scaleX??1),sy=Number(d.scaleY??1),co=Math.cos(r),si=Math.sin(r);
   const a=co*w*sx/im.width,b=si*w*sx/im.width,cc=si*h*sy/im.height,dd=-co*h*sy/im.height,x=Number(d.x)||0,y=Number(d.y)||0;
   const attach=[a,b,cc,dd,x-a*im.width/2-cc*im.height/2,y-b*im.width/2-dd*im.height/2],m=multiplyMatrix(inv,multiplyMatrix(bd.cache.get(slot.bone),attach));
   const corners=[[0,0],[im.width,0],[0,im.height],[im.width,im.height]].map(([px,py])=>pointThroughMatrix(m,[px,py]));
   items.push({entry:e,choice:c,slot,im,maskImage,file:asset.file,m,corners,boneName:slot.bone,slotIndex,meshAttachment:false});
  }
 }
 const xs=items.flatMap(x=>x.corners.map(p=>p[0])),ys=items.flatMap(x=>x.corners.map(p=>p[1])),minX=Math.min(...xs),maxX=Math.max(...xs),minY=Math.min(...ys),maxY=Math.max(...ys),scale=Math.min(1,1400/Math.max(maxX-minX,maxY-minY)),width=Math.max(1,Math.ceil((maxX-minX)*scale)),height=Math.max(1,Math.ceil((maxY-minY)*scale));
 if(width*height>2400000)throw Error("Selected artwork too large.");
 const canvas=document.createElement("canvas");canvas.width=width;canvas.height=height;const ctx=canvas.getContext("2d",{willReadFrequently:true});
 for(const item of items){if(item.meshAttachment){for(let i=0;i<item.mesh.triangles.length;i+=3)drawMeshTriangle(ctx,item,item.mesh.triangles.slice(i,i+3),scale,minX,maxY);}else{const m=item.m;ctx.setTransform(m[0]*scale,-m[1]*scale,m[2]*scale,-m[3]*scale,(m[4]-minX)*scale,(maxY-m[5])*scale);ctx.drawImage(item.maskImage||item.im,0,0);}}
 ctx.setTransform(1,0,0,1,0,0);
 return{canvas,minX,maxY,scale,clipBone,selectedSlots,firstSlot:selectedSlots[0],lastSlot:selectedSlots.at(-1),items,boneData:bd};
}

function normalizeAtlasAttachmentPaths(json,choices=state.choices||[]){
 if(!json?.skins)return json;
 const skinList=Array.isArray(json.skins)?json.skins:null;
 for(const choice of choices){
  const match=findAtlasRegion(state.atlases,choice);if(!match?.region?.name)continue;
  const skinName=choice.skin||"default";
  const skin=skinList?skinList.find(item=>(item.name||"default")===skinName):json.skins[skinName];
  const attachments=skinList?skin?.attachments:(skin?.attachments||skin);
  const attachment=attachments?.[choice.slot]?.[choice.attachment];
  if(attachment&&attachment.type!=="clipping")attachment.path=match.region.name;
 }
 return json;
}
function activeSceneSkinName(){
 const skins=Array.isArray(state.json?.skins)?state.json.skins:
  Object.entries(state.json?.skins||{}).map(([name,attachments])=>({name,attachments}));
 const requested=String(state.json?.skeleton?.skin||"");
 return skins.find(skin=>skin.name===requested)?.name||skins.find(skin=>skin.name==="default")?.name||skins[0]?.name||"default";
}
function activeSceneItems(){
 if(!state.json)return[];
 const slots=state.json.slots||[],skinName=activeSceneSkinName(),items=[];
 state.missingSceneTextures=[];
 for(let slotIndex=0;slotIndex<slots.length;slotIndex++){
  const slot=slots[slotIndex];if(!slot.attachment||slot.attachment==="clip")continue;
  const candidates=state.treeChoices.filter(entry=>entry.choice.slot===slot.name&&entry.choice.attachment===slot.attachment);
  if(!candidates.length)continue;
  const entry=candidates.find(item=>(item.choice.skin||"default")===skinName)||candidates[0];
  try{
   const asset=sourceForChoice(entry.choice);
   if(!asset)throw Error("Texture is unavailable.");
   items.push({entry,choice:entry.choice,slot,slotIndex,im:asset.image,file:asset.file});
  }catch(error){
   state.missingSceneTextures.push({slot:slot.name,attachment:slot.attachment,path:entry.choice.path,error:String(error.message||error)});
  }
 }
 return items;
}
function renderImportedImageFallback(){
 sceneCanvas.width=1000;sceneCanvas.height=600;sceneCtx.setTransform(1,0,0,1,0,0);
 sceneCtx.clearRect(0,0,1000,600);sceneCtx.fillStyle="#101010";sceneCtx.fillRect(0,0,1000,600);
 if(!state.json&&state.images.length){
  const record=state.images[0],fit=Math.min(840/record.image.width,468/record.image.height);
  const width=record.image.width*fit,height=record.image.height*fit,x=(1000-width)/2,y=(600-height)/2;
  sceneCtx.drawImage(record.image,x,y,width,height);
  state.scene={items:[],imageTiles:[{record,x,y,width,height}],previewFallback:true};return;
 }
 sceneCtx.fillStyle="#888";sceneCtx.font="16px system-ui";sceneCtx.textAlign="center";
 sceneCtx.fillText(state.json?"No visible attachments in the active Spine skin":"Open a Spine project to preview its complete scene",500,300);
 state.scene={items:[],imageTiles:[],previewFallback:true};
}
function drawSceneColorSelectionOverlay(scene){
 const composition=scene.composition,scale=composition.scale*scene.fit;
 for(const item of composition.items){
  const rules=colorRulesForChoice(item.choice);if(!rules.length)continue;
  const probe=document.createElement("canvas");probe.width=item.im.width;probe.height=item.im.height;
  const context=probe.getContext("2d",{willReadFrequently:true});context.drawImage(item.im,0,0);
  const imageData=context.getImageData(0,0,probe.width,probe.height),data=imageData.data;
  const includes=rules.filter(rule=>rule.mode==="include"),excludes=rules.filter(rule=>rule.mode==="exclude");
  const matches=(offset,rule)=>{
   const r=data[offset]-rule.color[0],g=data[offset+1]-rule.color[1],b=data[offset+2]-rule.color[2];
   const tolerance=Number(rule.tolerance??COLOR_SAMPLE_TOLERANCE);
   return .299*r*r+.587*g*g+.114*b*b<=tolerance*tolerance;
  };
  for(let pixel=0;pixel<data.length;pixel+=4){
   if(data[pixel+3]<24){data[pixel+3]=0;continue;}
   if(excludes.some(rule=>matches(pixel,rule))){data[pixel]=255;data[pixel+1]=46;data[pixel+2]=46;data[pixel+3]=165;}
   else if(includes.some(rule=>matches(pixel,rule))){data[pixel]=45;data[pixel+1]=255;data[pixel+2]=154;data[pixel+3]=160;}
   else data[pixel+3]=0;
  }
  context.putImageData(imageData,0,0);
  if(item.meshAttachment){
   const overlayItem={...item,im:probe,maskImage:probe};
   for(let i=0;i<item.mesh.triangles.length;i+=3)
    drawMeshTriangle(sceneCtx,overlayItem,item.mesh.triangles.slice(i,i+3),scale,composition.minX,composition.maxY,scene.offsetX,scene.offsetY);
  }else{
   const m=item.m;
   sceneCtx.save();sceneCtx.setTransform(m[0]*scale,-m[1]*scale,m[2]*scale,-m[3]*scale,
    scene.offsetX+(m[4]-composition.minX)*scale,scene.offsetY+(composition.maxY-m[5])*scale);
   sceneCtx.drawImage(probe,0,0);sceneCtx.restore();
  }
 }
}
function renderScenePreview(){
 sceneCanvas.width=1000;sceneCanvas.height=600;sceneCtx.setTransform(1,0,0,1,0,0);
 sceneCtx.clearRect(0,0,1000,600);sceneCtx.fillStyle="#101010";sceneCtx.fillRect(0,0,1000,600);
 if(!state.json){renderImportedImageFallback();return;}
 const entries=activeSceneItems();
 if(!entries.length){renderImportedImageFallback();return;}
 try{
  const composition=composeSelectedArtwork(entries,[],{sceneOnly:true});
  const fit=Math.min(880/composition.canvas.width,492/composition.canvas.height);
  const width=composition.canvas.width*fit,height=composition.canvas.height*fit;
  const offsetX=(1000-width)/2,offsetY=(600-height)/2;
  sceneCtx.drawImage(composition.canvas,offsetX,offsetY,width,height);
  state.scene={items:composition.items,composition,fit,scale:composition.scale*fit,offsetX,offsetY,
   width,height,minX:composition.minX,maxY:composition.maxY,activeSkin:activeSceneSkinName(),
   missing:state.missingSceneTextures||[]};
  drawSceneColorSelectionOverlay(state.scene);
 }catch(error){
  sceneCtx.fillStyle="#d5a0a0";sceneCtx.font="14px system-ui";sceneCtx.textAlign="center";
  sceneCtx.fillText("Scene transform unavailable: "+String(error.message||error).slice(0,110),500,300);
  state.scene={items:[],imageTiles:[],error:String(error.message||error),missing:state.missingSceneTextures||[]};
 }
}
function scenePointFromEvent(event){
 const rect=sceneCanvas.getBoundingClientRect();if(!rect.width||!rect.height||!state.scene)return null;
 const fit=Math.min(rect.width/sceneCanvas.width,rect.height/sceneCanvas.height);
 const drawWidth=sceneCanvas.width*fit,drawHeight=sceneCanvas.height*fit;
 const left=rect.left+(rect.width-drawWidth)/2,top=rect.top+(rect.height-drawHeight)/2;
 const x=event.clientX-left,y=event.clientY-top;
 state.lastSceneEventMetrics={client:[event.clientX,event.clientY],rect:{left:rect.left,top:rect.top,width:rect.width,height:rect.height},
  fit,drawWidth,drawHeight,left,top,inside:x>=0&&y>=0&&x<drawWidth&&y<drawHeight,local:[x,y]};
 if(x<0||y<0||x>=drawWidth||y>=drawHeight)return null;
 return{x:x/drawWidth*sceneCanvas.width,y:y/drawHeight*sceneCanvas.height};
}
function sceneHitAt(point){
 const scene=state.scene;if(!scene||!point)return null;
 if(!scene.composition){
  for(let i=(scene.imageTiles||[]).length-1;i>=0;i--){
   const tile=scene.imageTiles[i];
   if(point.x<tile.x||point.y<tile.y||point.x>=tile.x+tile.width||point.y>=tile.y+tile.height)continue;
   const x=Math.floor((point.x-tile.x)/tile.width*tile.record.image.width),y=Math.floor((point.y-tile.y)/tile.height*tile.record.image.height);
   const sample=imagePixelAt(tile.record.image,x,y);if(sample.alpha>=24)return{item:{im:tile.record.image,file:tile.record.file,choice:null},x,y,alpha:sample.alpha};
  }
  return null;
 }
 const composition=scene.composition,localX=(point.x-scene.offsetX)/scene.fit,localY=(point.y-scene.offsetY)/scene.fit;
 if(localX<0||localY<0||localX>=composition.canvas.width||localY>=composition.canvas.height)return null;
 const world=[composition.minX+localX/composition.scale,composition.maxY-localY/composition.scale];
 const items=[...composition.items].sort((a,b)=>b.slotIndex-a.slotIndex);
 for(const item of items){
  if(item.meshAttachment){
   for(let i=item.mesh.triangles.length-3;i>=0;i-=3){
    const triangle=item.mesh.triangles.slice(i,i+3);
    const candidate=closestPointOnTriangle(world,...triangle.map(index=>item.mesh.vertices[index]));
    if(!candidate||candidate.distance>1e-6)continue;
    const uv=[0,0];
    for(let j=0;j<3;j++){uv[0]+=item.mesh.uvs[triangle[j]*2]*candidate.barycentric[j];uv[1]+=item.mesh.uvs[triangle[j]*2+1]*candidate.barycentric[j];}
    const x=uv[0]*item.im.width,y=uv[1]*item.im.height;
    const sample=imagePixelAt(item.im,Math.max(0,Math.min(item.im.width-1,Math.floor(x))),Math.max(0,Math.min(item.im.height-1,Math.floor(y))));
    const nearest=sample.alpha>=24?{x:Math.floor(x),y:Math.floor(y),alpha:sample.alpha}:nearestVisibleTexel(item.im,x,y,2);
    if(nearest)return{item,x:nearest.x,y:nearest.y,alpha:nearest.alpha,world};
   }
  }else{
   const local=pointThroughMatrix(invertMatrix(item.m),world);
   const x=Math.floor(local[0]),y=Math.floor(local[1]);
   if(x<0||y<0||x>=item.im.width||y>=item.im.height)continue;
   const sample=imagePixelAt(item.im,x,y),nearest=sample.alpha>=24?{x,y,alpha:sample.alpha}:nearestVisibleTexel(item.im,local[0],local[1],2);
   if(nearest)return{item,x:nearest.x,y:nearest.y,alpha:nearest.alpha,world};
  }
 }
 return null;
}
function addSceneColorSample(hit,event){
 const sample=imagePixelAt(hit.item.im,hit.x,hit.y);
 if(sample.alpha<24){status("Transparent pixel. Sample visible artwork on the scene.",true);return false;}
 const choice=hit.item.choice||null,target=choice?{choiceIndex:hit.item.entry?.choiceIndex,slot:choice.slot,
  attachment:choice.attachment,skin:choice.skin||"default",path:choice.path||""}:null;
 const targetKey=colorSelectionTargetKey(target),mode=event.altKey?"exclude":"include";
 const existing=state.colorSelections.findIndex(rule=>rule.mode===mode&&colorSelectionTargetKey(rule.target)===targetKey&&colorSamplesMatch(rule,sample.color));
 if(existing>=0){state.colorSelections.splice(existing,1);status("Removed "+mode+" color #"+colorHex(sample.color)+" on "+(target?.slot||"image")+".");}
 else{
  if(state.colorSelections.length>=24){status("The color selection is limited to 24 samples. Remove a sample before adding another.",true);return false;}
  state.colorSelections.push({mode,color:sample.color,tolerance:COLOR_SAMPLE_TOLERANCE,target});
  status((mode==="exclude"?"Excluded ":"Included ")+"color #"+colorHex(sample.color)+" on "+(target?.slot||"image")+". Sample other slots, then press Make Mask for one connected contour.");
 }
 state.source=hit.item.im;state.sourceFile=hit.item.file||null;return true;
}
function handleSceneColorPick(event){
 const point=scenePointFromEvent(event),hit=sceneHitAt(point);
 state.lastScenePickDiagnostic={received:true,canvasPoint:point||null,eventMetrics:state.lastSceneEventMetrics||null,
  canvasSize:[sceneCanvas.width,sceneCanvas.height],hit:hit?.item?{slot:hit.item.choice?.slot||null,
   attachment:hit.item.choice?.attachment||null,x:hit.x,y:hit.y,color:imagePixelAt(hit.item.im,hit.x,hit.y).color}:null};
 if(!hit?.item){status("Click visible artwork in the full scene to sample a color.",true);return;}
 if(!addSceneColorSample(hit,event))return;
 state.lastScenePickDiagnostic.colorRules=state.colorSelections.length;
 state.lastScenePickDiagnostic.targets=selectedColorEntries().map(entry=>entry.choice.slot);
 state.editorOpenResult=null;state.actionErrorLabel=null;clearResult();
 renderScenePreview();renderColorSelections();updateMakeButton();
}
sceneCanvas.addEventListener("click",handleSceneColorPick);
$("color-picks").addEventListener("click",event=>{
 const button=event.target.closest("button[data-color-index]");if(!button)return;
 const index=Number(button.dataset.colorIndex);
 if(!Number.isInteger(index)||index<0||index>=state.colorSelections.length)return;
 state.colorSelections.splice(index,1);state.editorOpenResult=null;clearResult();
 renderScenePreview();renderColorSelections();updateMakeButton();
 status("Removed color sample. Press Make Mask to update the contour.");
});
$("clear-color-picks").addEventListener("click",()=>{
 if(!state.colorSelections.length)return;
 state.colorSelections=[];state.editorOpenResult=null;clearResult();
 renderScenePreview();renderColorSelections();updateMakeButton();
 status("Cleared all eyedropper color rules. Press Make Mask to rebuild the silhouette.");
});
function pointThroughMatrix(matrix,point){
 return[
  matrix[0]*point[0]+matrix[2]*point[1]+matrix[4],
  matrix[1]*point[0]+matrix[3]*point[1]+matrix[5]
 ];
}
// Spine 4.3 supports weighted clipping vertices. Assign each outline point to
// the selected source bone whose visible texel generated the nearest contour
// point, then express that point in the source bone's setup-pose coordinates.
function closestPointOnTriangle(point,a,b,c){
 const sub=(p,q)=>[p[0]-q[0],p[1]-q[1]],dot=(p,q)=>p[0]*q[0]+p[1]*q[1];
 const v0=sub(b,a),v1=sub(c,a),v2=sub(point,a),d00=dot(v0,v0),d01=dot(v0,v1),d11=dot(v1,v1),d20=dot(v2,v0),d21=dot(v2,v1),den=d00*d11-d01*d01;
 if(Math.abs(den)>1e-10){
  const v=(d11*d20-d01*d21)/den,w=(d00*d21-d01*d20)/den,u=1-v-w;
  if(u>=0&&v>=0&&w>=0)return{barycentric:[u,v,w],distance:0};
 }
 const edges=[[0,1],[1,2],[2,0]],vertices=[a,b,c];let best=null;
 for(const [i,j] of edges){
  const p=vertices[i],q=vertices[j],edge=sub(q,p),length=dot(edge,edge);
  const t=length>0?Math.max(0,Math.min(1,dot(sub(point,p),edge)/length)):0;
  const x=p[0]+edge[0]*t,y=p[1]+edge[1]*t,dist=(x-point[0])**2+(y-point[1])**2,bary=[0,0,0];
  bary[i]=1-t;bary[j]=t;
  if(!best||dist<best.distance)best={barycentric:bary,distance:dist};
 }
 return best;
}
function weightedMaskVertices(composition,maskPoints){
 const bones=state.json.bones||[],worldFromClip=composition.boneData.cache.get(composition.clipBone);
 if(!worldFromClip)throw Error("Common clipping bone transform is unavailable.");
 const sources=composition.items.map(item=>{
  const boneIndex=bones.findIndex(b=>b.name===item.boneName);
  if(boneIndex<0)throw Error("Selected image bone is missing from the skeleton.");
  const imageCanvas=document.createElement("canvas");imageCanvas.width=item.im.width;imageCanvas.height=item.im.height;
  const imageContext=imageCanvas.getContext("2d",{willReadFrequently:true});imageContext.drawImage(item.maskImage||item.im,0,0);
  const alpha=imageContext.getImageData(0,0,imageCanvas.width,imageCanvas.height).data;
  const boneWorld=composition.boneData.cache.get(item.boneName);
  if(!boneWorld)throw Error("Selected image bone transform is unavailable.");
  return{...item,boneIndex,alpha,
   imageFromClip:item.meshAttachment?null:invertMatrix(item.m),
   boneFromClip:item.meshAttachment?null:multiplyMatrix(invertMatrix(boneWorld),worldFromClip)};
 });
 return maskPoints.map(([px,py])=>{
  const point=[composition.minX+px/composition.scale,composition.maxY-py/composition.scale];let best=null;
  for(const source of sources){
   let nearest=null;
   if(source.meshAttachment){
    const mesh=source.mesh;
    for(let i=0;i<mesh.triangles.length;i+=3){
     const triangle=mesh.triangles.slice(i,i+3),candidate=closestPointOnTriangle(point,...triangle.map(index=>mesh.vertices[index]));
     if(!candidate)continue;
     const uv=[0,0];
     for(let j=0;j<3;j++){uv[0]+=mesh.uvs[triangle[j]*2]*candidate.barycentric[j];uv[1]+=mesh.uvs[triangle[j]*2+1]*candidate.barycentric[j];}
     const x=Math.max(0,Math.min(source.im.width-1,Math.floor(uv[0]*source.im.width)));
     const y=Math.max(0,Math.min(source.im.height-1,Math.floor(uv[1]*source.im.height)));
     const visible=source.alpha[(y*source.im.width+x)*4+3]>=8;
     const option={...candidate,triangle,visible};
     if(!nearest||(visible&&!nearest.visible)||(visible===nearest.visible&&candidate.distance<nearest.distance))nearest=option;
    }
   }else{
    const imagePoint=pointThroughMatrix(source.imageFromClip,point),baseX=Math.floor(imagePoint[0]),baseY=Math.floor(imagePoint[1]);
    for(let dy=-4;dy<=4;dy++)for(let dx=-4;dx<=4;dx++){
     const x=baseX+dx,y=baseY+dy;if(x<0||y<0||x>=source.im.width||y>=source.im.height)continue;
     if(source.alpha[(y*source.im.width+x)*4+3]<8)continue;
     const candidate=pointThroughMatrix(source.m,[x+0.5,y+0.5]),distance=(candidate[0]-point[0])**2+(candidate[1]-point[1])**2;
     if(!nearest||distance<nearest.distance)nearest={distance,visible:true};
    }
    if(!nearest){
     const x=Math.max(0,Math.min(source.im.width-1,imagePoint[0])),y=Math.max(0,Math.min(source.im.height-1,imagePoint[1]));
     const candidate=pointThroughMatrix(source.m,[x+0.5,y+0.5]);
     nearest={distance:(candidate[0]-point[0])**2+(candidate[1]-point[1])**2,visible:false};
    }
   }
   if(nearest&&(!best||nearest.distance<best.distance||(nearest.distance===best.distance&&source.slotIndex>best.source.slotIndex)))best={...nearest,source};
  }
  if(!best)throw Error("Could not assign a clipping vertex to a selected image bone.");
  if(best.source.meshAttachment)
   return{influences:interpolateSpineMeshInfluences(best.source.mesh.vertexInfluences,best.triangle,best.barycentric)};
  const local=pointThroughMatrix(best.source.boneFromClip,point);
  return{influences:[{boneIndex:best.source.boneIndex,x:local[0],y:local[1],weight:1}]};
 });
}
async function generateSelectedObjects(){
 const colorEntries=selectedColorEntries();
 const entries=colorEntries.length?colorEntries:state.treeChoices.filter(e=>e.choice.maskable&&state.selectedChoiceIndexes.has(e.choiceIndex));
 if(!entries.length)throw Error("Select an object in the tree or sample colors on the full scene.");
 const c=composeSelectedArtwork(entries,colorEntries.length?state.colorSelections:[]),ctx=c.canvas.getContext("2d",{willReadFrequently:true});
 const mask=imageMask(ctx.getImageData(0,0,c.canvas.width,c.canvas.height),{highlightFaces:colorEntries.length?false:$("highlight-edges").checked,bridgeWidth:2});
 const points=mask.points.map(([x,y])=>[c.minX+x/c.scale,c.maxY-y/c.scale]);
 const distinctBones=new Set(c.items.map(item=>item.boneName));
 const requiresWeighted=distinctBones.size>1||c.items.some(item=>item.meshAttachment&&item.mesh.weighted);
 const weighted=requiresWeighted?weightedMaskVertices(c,mask.points):null;
 const out=exportLocalEditorMultiMask(state.json,c.selectedSlots,points,c.clipBone,c.firstSlot,c.lastSlot,weighted);
 normalizeAtlasAttachmentPaths(out.json);
 const connectedBridgeCount=Number(mask.stats.bridges)||0;
 const slotMaskCount=1;
 mask.stats={...mask.stats,colorTargetCount:entries.length,slotMaskCount,weightedBones:distinctBones.size,
  connectedBridgeCount,connectedContour:true};
 state.source=c.canvas;state.sourceFile=null;
 state.result={mask,json:out.json,slot:out.clippingSlot,imageOnly:false,multi:true,selectedSlots:c.selectedSlots,
  clipBone:c.clipBone,weightedBones:distinctBones.size,connectedContour:true,connectedBridgeCount,slotMaskCount};
 updateApplyButton();
 showPreview(mask);$("download-json").disabled=false;$("native-preview").disabled=false;$("download-spine-zip").disabled=false;$("download-png").hidden=true;
 $("summary").textContent="ONE CONNECTED MASK · "+mask.stats.vertices+" vertices · "+connectedBridgeCount+" bridges";
 status("One connected contour generated from "+entries.length+" sampled targets across "+c.selectedSlots.length+" Spine slots.");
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
async function unpackSpineZip(file,{prefix="",extensions=null}={}) {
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
    if(entryName.endsWith("/")||entryName.startsWith("__MACOSX/"))continue;
    if(entryName.startsWith("/")||entryName.split("/").some(part=>part===".."||part==="."))throw Error("Unsafe ZIP entry path.");
    if(prefix&&!entryName.startsWith(prefix))continue;
    const relativeName=prefix?entryName.slice(prefix.length):entryName;
    if(!relativeName||!supported.test(relativeName))continue;
    const extension="."+relativeName.split(".").at(-1).toLowerCase();
    if(extensions&&!extensions.includes(extension))continue;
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
    const name=relativeName.split("/").at(-1);
    const mime=/\.png$/i.test(name)?"image/png":/\.webp$/i.test(name)?"image/webp":/\.jpe?g$/i.test(name)?"image/jpeg":"application/octet-stream";
    const extracted=new File([decoded],name,{type:mime,lastModified:file.lastModified});
    Object.defineProperty(extracted,"webkitRelativePath",{value:prefix?prefix+relativeName:relativeName});
    files.push(extracted);
  }
  if(!files.length)throw Error("ZIP has no Spine skeleton or region images.");
  return files;
}

async function buildNativeImportSourceZip(files,spineFile){
  const paths=files.map(file=>String(file.webkitRelativePath||file.name).replace(/\\/g,"/"));
  const directories=paths.map(path=>path.split("/").slice(0,-1));
  let common=directories[0]||[];
  for(const parts of directories.slice(1)){
    let i=0;while(i<common.length&&i<parts.length&&common[i]===parts[i])i++;
    common=common.slice(0,i);
  }
  const prefix=common.length?common.join("/")+"/":"";
  if(!files.some(file=>file.webkitRelativePath)&&files.length>1)
    throw Error("Choose the saved Spine project folder or its ZIP so texture paths stay intact.");
  const entries=[],seen=new Set();let total=0,projectCount=0,imageCount=0;
  for(let i=0;i<files.length;i++){
    const file=files[i],path=paths[i].startsWith(prefix)?paths[i].slice(prefix.length):paths[i];
    const ext="."+path.split(".").at(-1).toLowerCase();
    if(![".spine",".png",".webp",".jpg",".jpeg",".atlas"].includes(ext))continue;
    if(!path||path.startsWith("/")||path.includes("\\")||path.split("/").some(part=>!part||part==="."||part==="..")||path.includes(":"))
      throw Error("Unsafe Spine project asset path.");
    const key=path.toLowerCase();if(seen.has(key))throw Error("Duplicate project asset path: "+path);
    seen.add(key);
    if(file===spineFile)projectCount++;
    if([".png",".webp",".jpg",".jpeg"].includes(ext))imageCount++;
    const data=new Uint8Array(await file.arrayBuffer());total+=data.length;
    if(total>64*1024*1024)throw Error("Spine project exceeds the 64 MiB server conversion limit.");
    entries.push([path,data]);
  }
  if(projectCount!==1||imageCount<1)throw Error("The saved .spine project and its source textures are required.");
  if(entries.length>240)throw Error("Spine project contains too many assets.");
  return zipMemory(entries);
}

async function convertSpineProjectOnServer(files,spineFile){
  const zip=await buildNativeImportSourceZip(files,spineFile);
  status("Converting saved .spine and its textures with licensed Spine Editor 4.3.26…");
  const job=await submitSpineProject(zip,basename(spineFile.name)+"-source.zip","native-roundtrip");
  state.linuxCI={id:job.id,status:"queued",mode:"native-roundtrip"};
  const native=await pollSpineResult(job,{onStatus:report=>{
    state.linuxCI={id:job.id,status:report.status,mode:"native-roundtrip"};
    if(report.status==="queued")status("Server-side Spine 4.3.26 import is running: "+job.id);
  }});
  const converted=new File([native.bytes],"converted-spine-project.zip",{type:"application/zip"});
  const skeleton=await unpackSpineZip(converted,{prefix:"export/",extensions:[".json"]});
  const images=await unpackSpineZip(converted,{prefix:"images/",extensions:[".png",".webp",".jpg",".jpeg"]});
  if(skeleton.length!==1||!images.length)throw Error("Spine Editor conversion did not return JSON and source textures.");
  return [...skeleton,...images];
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
    const spineFiles=imported.filter(file=>/\.spine$/i.test(file.name));
    let hasSkeletonJson=false;
    for(const file of imported.filter(file=>/\.json$/i.test(file.name))){
      try{const data=JSON.parse(await file.text());if(Array.isArray(data.slots)&&data.skins){hasSkeletonJson=true;break;}}
      catch{}
    }
    if(spineFiles.length&&!hasSkeletonJson){
      if(spineFiles.length!==1)throw Error("Select exactly one .spine project per import.");
      if(replace)$("reset").click();
      // A .spine file alone does not contain the referenced texture files.
      // Ask the local one-click Bridge to choose the matching saved/open project
      // and read its skeleton plus assets; never upload project bytes to a server.
      await connectEditor(false,true);
      if(bridgeNeedsUpdate)throw Error("Bridge update required. On macOS press Cmd+Q to quit the dedicated browser completely, then run the latest Bridge installer again and reopen it.");
      if(!state.json||!state.images.length||!state.bridge)
        throw Error("The local Spine Bridge did not return the selected project and its textures.");
      state.base=basename(spineFiles[0].name);
      status("Project scene loaded from local Spine Editor. Sample colors or select slots, then Make Mask.");
      return {status:"loaded",mode:"native-bridge",skeleton:true,imageCount:state.images.length};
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
        const image = await decode(file);
        const imageKey=String(file.webkitRelativePath||file.name).toLowerCase();
        state.images = state.images.filter(x => String(x.file.webkitRelativePath||x.file.name).toLowerCase() !== imageKey);
        state.images.push({ image, file });
        if (!state.json && !state.binary) state.base = basename(file.name);
      } else if (/\.(atlas|txt)$/i.test(file.name)) {
        const parsed = parseSpineAtlas(await file.text());
        if (!parsed.regions.length) throw Error("Spine atlas contains no region entries: " + file.name);
        state.atlases = state.atlases.filter(item => item.file.name !== file.name);
        state.atlases.push({ file, parsed, cropCache: new WeakMap() });
        status("Spine atlas loaded. Region textures will be extracted from their referenced page images.");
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
    if (state.binary && !state.json && convertError)
      status("Native Spine conversion: "+convertError+" · Install Bridge or choose a JSON export with images.",true);
    else if (state.binary && !state.json) status("Binary .spine / .skel needs conversion. Import from Spine Editor using the Bridge, or supply its exported JSON with region PNGs.", true);
    else if (state.json) status("Spine JSON loaded. Select a region and generate its clipping mask.");
    else if (state.images.length) status("Image loaded. A new Spine 4.3 skeleton with one clipping attachment will be created.");
    else status("No Spine JSON or region image found. Select a project ZIP, folder or exported Spine JSON with images.", true);
    // Generation is explicit: the artist chooses objects in the hierarchy first.
  } catch (e) { status(e.message, true); }
}
function selectSource(fromPicker = false) {
  const selected = targetInput.value === "" ? null : (state.choices?.[Number(targetInput.value)] || null);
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
  const imageRecord = Number.isInteger(index) && index >= 0 ? state.images[index] : null;
  const atlasRecord = selected && !fromPicker && !imageRecord ? sourceForChoice(selected) : null;
  state.source = imageRecord?.image || atlasRecord?.image || null;
  state.sourceFile = imageRecord?.file || atlasRecord?.file || null;
  if (state.source) {
    const atlasLabel = atlasRecord ? " · atlas region " + atlasRecord.region.name : "";
    $("source-name").textContent = state.sourceFile.name + atlasLabel + " · " + state.source.width + " × " + state.source.height;
    showPreview();
  } else {
    $("source-name").textContent = "No image supplied";
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
  clearResult();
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
function showPreview(mask) {
  if(!state.source)return;
  const w=state.source.width,h=state.source.height;
  const scale=Math.min(1,1100/Math.max(w,h));
  canvas.width=Math.max(1,Math.round(w*scale));
  canvas.height=Math.max(1,Math.round(h*scale));
  ctx.clearRect(0,0,canvas.width,canvas.height);
  if(!mask){ctx.drawImage(state.source,0,0,canvas.width,canvas.height);return;}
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
    const settings = { highlightFaces: $("highlight-edges").checked };
    const mask = imageMask(wc.getImageData(0,0,aw,ah), settings);
    if (mask.points.length < 3) throw Error("Clipping polygon must have at least 3 vertices.");
    const selected = selectedRegion();
    const points = mask.points.map(([x,y]) => [x / aw * originalW, y / ah * originalH]);
    const output = exportJson(state.json, selected, points, originalW, originalH);
    state.result = { mask, json: output.json, slot: output.slot, imageOnly: !state.json };
    updateApplyButton();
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
$("open-project").addEventListener("click",()=> { quickPickerArmed = false; $("project-files").click(); });
$("open-folder").addEventListener("click",()=> $("project-folder").click());
$("open-editor").addEventListener("click",()=> void connectEditor(false));
$("project-files").addEventListener("change", async e => {
  const runQuick = quickPickerArmed;
  quickPickerArmed = false;
  if (!e.target.files?.length) return;
  const result = await importProjectFiles(e.target.files, true);
  if (result.status === "loaded") {
    quickFileFallbackAvailable = false;
    $("quick-choose-project").hidden = true;
  }
  if (runQuick) await doEverything();
});
$("project-folder").addEventListener("change",e=>{void importProjectFiles(e.target.files,true);});
targetInput.addEventListener("change", () => {selectSource();if(state.source)generate();});
$("image-source").addEventListener("change", () => {selectSource(true);if(state.source)generate();});
$("generate").addEventListener("click", generate);

// Reuse the validated generator and preserved-project ZIP exporter. Never
// replace the original upload or silently choose an ambiguous Spine region.
async function doEverything() {
  if (quickBusy) return;
  if (!state.source && !state.json && !state.binary) {
    quickPickerArmed = false;
    quickFileFallbackAvailable = true;
    const choose = $("quick-choose-project");
    choose.hidden = false;
    choose.textContent = "Choose project ZIP or JSON + images";
    choose.setAttribute("aria-label", "Choose project ZIP or JSON + images");
    status("Choose the saved Spine project folder or ZIP. Server-side Spine 4.3.26 conversion works without Bridge.");
    return;
  }
  if (state.binary && !state.json) {
    setAgentMode(true);
    status("This binary Spine project needs the native Bridge or an exported JSON with images.", true);
    return;
  }
  if (state.json && !state.selectedChoiceIndexes.size && !state.colorSelections.length) {
    $("do-all").textContent = "Select an object";
    return;
  }
  if (!state.json && !state.source) {
    setAgentMode(true);
    status("Select a source image first.", true);
    return;
  }
  quickBusy = true;
  const button = $("do-all");
  button.disabled = true;
  button.textContent = "Creating…";
  try {
    let editorWriteResult = null;
    if (state.json) {
      await generateSelectedObjects();
      if (!state.result) throw Error("Mask generation failed.");
    } else if (!state.result) await generate();
    if (!state.result) throw Error($("status").textContent || "Mask validation failed.");
    const zip = await buildPreservedSpineProjectZip();
    downloadBlob(new Blob([zip], { type: "application/zip" }),
      (state.base || "mask") + "-complete-spine-mask.zip");
    const editorFailure = editorWriteResult === false
      ? ($("bridge-status").textContent || "The local Spine Editor did not confirm the save.")
      : null;
    status(editorFailure
      ? "Spine ZIP saved locally. Editor sync failed: " + editorFailure
      : "Complete Spine ZIP saved locally. Queuing licensed Linux verification…", !!editorFailure);
    // Public Ubuntu verification receives the project only after this user-triggered Make all.
    void verifyLinuxZip(zip).then(result => {
      if (editorFailure) {
        const linux = result?.status === "ready"
          ? " Licensed Ubuntu Editor verification also produced a ZIP."
          : " Linux verification: " + (result?.error || "not confirmed.");
        status("Spine ZIP saved locally. Local Editor sync failed: " + editorFailure + linux, true);
      }
    });
  } catch (error) {
    state.actionErrorLabel = /continuous selected slot range|non-consecutive group/i.test(error.message) ? "Select consecutive items" : "Mask failed";
    status("Automatic mask export failed: " + error.message, true);
  } finally {
    quickBusy = false;
    button.disabled = false;
    button.textContent = state.actionErrorLabel || (state.editorOpenResult === true ? "Opened in Spine" : state.editorOpenResult === "saved" ? "Saved" : state.editorOpenResult === false ? "Spine error" : "Make Mask");
  }
}
async function verifyLinuxZip(zip=null,{download=true}={}){
  if(linuxVerifyBusy)return {status:"busy"};
  linuxVerifyBusy=true;
  const control=$("linux-verify");
  control.disabled=true;
  try{
    if(!zip){
      if(!state.result)await generate();
      if(!state.result)throw Error("Generate the clipping mask first.");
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
$("do-all").addEventListener("click", () => void doEverything());
$("quick-from-spine").addEventListener("click", () => {
  $("project-folder").click();
});
$("quick-choose-project").addEventListener("click", () => {
  if (quickFileFallbackAvailable || !bridgeInstalled) {
    quickPickerArmed = true;
    $("project-files").click();
    return;
  }
  simpleBridgeRequested = true;
  void connectEditor(false, true);
});
$("highlight-edges").addEventListener("change", () => {
  if(state.source&&(!state.json||selectedRegion()))generate();
});
// Stable agent interface. No image data is exposed here or transmitted.
Object.defineProperty(window,"SpineMaskAgentControl",{
  value:Object.freeze({
    getHighlightEdges:()=>$("highlight-edges").checked,
    setHighlightEdges:enabled=>{
      $("highlight-edges").checked=!!enabled;
      return $("highlight-edges").checked;
    },
    loadFiles:async files=>importProjectFiles(files,true),
    getColorSelections:()=>state.colorSelections.map(rule=>({...rule,color:[...rule.color]})),
    getScenePickDiagnostic:()=>state.lastScenePickDiagnostic,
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
    runFullWorkflow:async()=>{
      if(!state.json)throw Error("A Spine JSON skeleton with region images is required for automated multi-target masking.");
      if(!state.selectedChoiceIndexes.size)throw Error("Select exact mask targets before running the workflow.");
      await generateSelectedObjects();
      if(!state.result?.json)throw Error("Mask generation did not produce a Spine JSON result.");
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
    generate:()=>generate(),
    verifyLinuxCI:()=>verifyLinuxZip(),
    getLinuxStatus:()=>state.linuxCI||{status:"idle"},
    getStatus:()=>({ready:!!state.result,mode:$("highlight-edges").checked?"light-faces":"silhouette",
      selectedTargets:state.selectedChoiceIndexes.size,selectedColorTargets:selectedColorEntries().length,selectedColorRules:state.colorSelections.length,
      result:state.result?{vertices:state.result.mask.stats.vertices,connectedContour:!!state.result.connectedContour,
        connectedBridgeCount:state.result.connectedBridgeCount||0,slotMaskCount:state.result.slotMaskCount||1,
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
  state.images = []; state.atlases = []; state.json = null; state.binary = null; state.source = null; state.colorSelections=[];state.scene=null;state.lastScenePickDiagnostic=null;
  state.bridge = null;
  state.sourceFile = null; state.choices = []; filesInput.value = "";
  $("project-files").value=""; $("project-folder").value="";
  targetInput.replaceChildren(); $("target-row").hidden = true;
  $("image-source").replaceChildren(); $("image-row").hidden = true;
  $("source-name").textContent = "No image supplied";
  state.fillImage?.close?.(); state.fillImage=null;
  $("native-fill").value="";
  ctx.clearRect(0, 0, canvas.width, canvas.height); clearResult();
  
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
    const path=safeImagePath(atlas.file),key=path.toLowerCase();
    if(seen.has(key))throw Error("Duplicate atlas path in Spine project: "+path);
    const buffer=new Uint8Array(await atlas.file.arrayBuffer());
    total+=buffer.length;
    if(total>128*1024*1024)throw Error("Project ZIP exceeds 128 MB.");
    output.push([path,buffer]);seen.add(key);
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
    const requiredCapabilities=["multi-slot-clipping","weighted-clipping"];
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
    const files=[];
    for(const item of ordered)files.push(await readBridgeFile(opened.session,item));
    $("reset").click();
    state.bridge={session:opened.session,source:opened.source,importedAt:Date.now()};
    updateApplyButton();
    bridgeStatus("Linked to "+opened.source+" · loading project and tracing mask…");
    await addFiles(files,true);
    if(!state.source||!state.result)
      bridgeStatus("Project scene loaded. Sample scene colors or select slots, then press Make Mask.");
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
function updateApplyButton(){
  const button=$("apply-to-spine");
  if(button)button.disabled=!(state.bridge&&state.result?.json&&!bridgeWriterBusy);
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
  if(bridgeWriterBusy||!state.bridge||!state.result||!state.json)return false;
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
    updateApplyButton();
  }
}
$("apply-to-spine").addEventListener("click",async()=>{
  const button=$("apply-to-spine");
  if(button.disabled)return;
  button.disabled=true;
  bridgeStatus("Applying mask to the original Spine project…");
  const ok=await writeToEditor(++bridgeWriteEpoch);
  if(!ok)bridgeStatus($("bridge-status").textContent||"Spine Editor did not confirm the updated project.",true);
});
updateApplyButton();
$("bridge-refresh").addEventListener("click",()=>connectEditor(false));
$("bridge-choose").addEventListener("click",()=>connectEditor(false,true));
status("Choose a saved .spine project folder or ZIP. Server-side Spine 4.3.26 conversion works without Bridge.");
