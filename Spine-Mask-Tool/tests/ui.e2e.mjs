import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, extname, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { deflateSync } from 'node:zlib';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE);
const root = resolve(process.cwd());
const mime = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.json':'application/json', '.png':'image/png' };
const server = createServer(async (req,res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    let file = resolve(root, '.' + pathname);
    if (pathname.endsWith('/')) file = resolve(file, 'index.html');
    if (file !== root && !file.startsWith(root + sep)) { res.writeHead(403).end(); return; }
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': mime[extname(file)] || 'application/octet-stream' });
    res.end(data);
  } catch { res.writeHead(404).end('Not found'); }
});
await new Promise(resolve => server.listen(4173, '127.0.0.1', resolve));

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit=0; bit<8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function png(width=48,height=48) {
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y=0; y<height; y++) {
    const row = y * (1 + width * 4);
    raw[row] = 0;
    for (let x=0; x<width; x++) {
      const p = row + 1 + x * 4;
      if (x >= 8 && x < width-8 && y >= 8 && y < height-8) {
        raw[p] = 240; raw[p+1] = 180; raw[p+2] = 90; raw[p+3] = 255;
      }
    }
  }
  function chunk(type,data) {
    const name = Buffer.from(type), out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length,0); name.copy(out,4); data.copy(out,8);
    out.writeUInt32BE(crc32(Buffer.concat([name,data])),8+data.length);
    return out;
  }
  const ihdr=Buffer.alloc(13);
  ihdr.writeUInt32BE(width,0); ihdr.writeUInt32BE(height,4);
  ihdr[8]=8; ihdr[9]=6;
  return Buffer.concat([
    Buffer.from([137,80,78,71,13,10,26,10]),
    chunk('IHDR',ihdr), chunk('IDAT',deflateSync(raw)), chunk('IEND',Buffer.alloc(0))
  ]);
}

function colorFixturePng() {
  const width=48,height=48;
  const raw=Buffer.alloc(height*(1+width*4));
  for(let y=0;y<height;y++){
    const row=y*(1+width*4);
    raw[row]=0;
    for(let x=0;x<width;x++){
      const p=row+1+x*4;
      if(x>=8&&x<width-8&&y>=8&&y<height-8){
        const color=x<width/2?[220,20,20]:[20,20,220];
        raw[p]=color[0];raw[p+1]=color[1];raw[p+2]=color[2];raw[p+3]=255;
      }
    }
  }
  function chunk(type,data) {
    const name=Buffer.from(type),out=Buffer.alloc(12+data.length);
    out.writeUInt32BE(data.length,0);name.copy(out,4);data.copy(out,8);
    out.writeUInt32BE(crc32(Buffer.concat([name,data])),8+data.length);
    return out;
  }
  const ihdr=Buffer.alloc(13);
  ihdr.writeUInt32BE(width,0);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=6;
  return Buffer.concat([
    Buffer.from([137,80,78,71,13,10,26,10]),
    chunk('IHDR',ihdr),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))
  ]);
}
function skeleton(names) {
  return {
    skeleton:{spine:'4.3.26',images:'./images/'},
    bones:[{name:'root'}],
    slots:names.map(name=>({name,bone:'root',attachment:name})),
    skins:[{name:'default',attachments:Object.fromEntries(names.map((name,index)=>[name,{
      [name]:{type:'region',path:name,width:48,height:48,x:index===0?-30:30,y:0}
    }]))}],
    animations:{idle:{bones:{root:{translate:[{time:0,x:0,y:0},{time:1,x:0,y:0}]}}}}
  };
}
async function importFixture(page,names,texture=png) {
  const files=[
    {name:'fixture.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(skeleton(names)))},
    ...names.map(name=>({name:name+'.png',mimeType:'image/png',buffer:texture()}))
  ];
  await page.locator('#project-files').setInputFiles(files);
  await page.waitForFunction(n => document.querySelectorAll('#selection-tree input[type="checkbox"]').length === 1 + 2*n,
    names.length);
  await page.waitForFunction(() => {
    const source=document.querySelector('#source-name')?.textContent||'';
    if(source!=='No image supplied')return true;
    const scene=document.querySelector('#scene-preview');
    if(!scene||!scene.width||!scene.height)return false;
    const pixels=scene.getContext('2d').getImageData(0,0,scene.width,scene.height).data;
    for(let i=3;i<pixels.length;i+=4)if(pixels[i])return true;
    return false;
  });
}
async function importWildcardTextureFixture(page) {
  const project=skeleton(['fr*']);
  project.skins[0].attachments['fr*']['fr*'].path='images/fr*';
  const files=[
    {name:'wildcard.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(project))},
    {name:'fr_head.png',mimeType:'image/png',buffer:png()}
  ];
  await page.locator('#project-files').setInputFiles(files);
  await page.waitForFunction(()=>
    document.querySelectorAll('#selection-tree input[type="checkbox"]').length===3);
  await page.waitForFunction(()=>{
    const canvas=document.querySelector('#scene-preview');
    if(!canvas)return false;
    const data=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
    for(let i=3;i<data.length;i+=4)if(data[i])return true;
    return false;
  });
}
async function importPackedAtlasRegionFixture(page) {
  const project=skeleton(['fr-slot']);
  project.skins[0].attachments['fr-slot']['fr-slot'].path='total win/editable/btn_again/fr';
  project.skins[0].attachments['fr-slot']['fr-slot'].width=48;
  project.skins[0].attachments['fr-slot']['fr-slot'].height=48;
  const atlas=`TOTAL_WIN.png
size: 48, 48
format: RGBA8888
filter: Linear,Linear
repeat: none

total win/editable/btn_again/fr
  rotate: false
  xy: 0, 0
  size: 48, 48
  orig: 48, 48
  offset: 0, 0
  index: -1
`;
  await page.locator('#project-files').setInputFiles([
    {name:'editor-export.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(project))},
    {name:'total win.atlas',mimeType:'text/plain',buffer:Buffer.from(atlas)},
    {name:'TOTAL_WIN.png',mimeType:'image/png',buffer:png()}
  ]);
  await page.waitForFunction(()=>{
    const canvas=document.querySelector('#scene-preview');
    if(!canvas)return false;
    const data=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
    for(let i=3;i<data.length;i+=4)if(data[i])return true;
    return false;
  });
}
async function importUnmatchedTextureFallbackFixture(page) {
  const project=skeleton(['body-slot']);
  project.skins[0].attachments['body-slot']['body-slot'].path='atlas/body-region';
  const files=[
    {name:'editor-export.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(project))},
    {name:'unreadable.png',mimeType:'image/png',buffer:Buffer.from('not a PNG')},
    {name:'body.png',mimeType:'image/png',buffer:png()}
  ];
  await page.locator('#project-files').setInputFiles(files);
  await page.waitForFunction(()=>document.querySelectorAll('#selection-tree input[type="checkbox"]').length===3);
  await page.waitForFunction(()=>{
    const canvas=document.querySelector('#scene-preview');
    if(!canvas)return false;
    const data=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
    for(let i=3;i<data.length;i+=4)if(data[i])return true;
    return false;
  });
}
async function verifyZip(download,outDir) {
  const path=resolve(outDir,download.suggestedFilename());
  await download.saveAs(path);
  const entries=execFileSync('unzip',['-Z1',path],{encoding:'utf8'}).trim().split(/\r?\n/);
  const jsonName=entries.find(name=>name.endsWith('-mask.json'));
  assert.ok(jsonName,'export ZIP must contain the masked Spine JSON');
  assert.ok(entries.some(name=>/^images\/.*\.(png|webp|jpe?g)$/i.test(name)),
    'export ZIP must preserve at least one imported region texture');
  const exported=JSON.parse(execFileSync('unzip',['-p',path,jsonName],{encoding:'utf8'}));
  const clipSlot=exported.slots.find(slot=>slot.attachment==='clip');
  assert.ok(clipSlot,'exported skeleton must contain a clipping slot');
  const skin=exported.skins.find(item=>item.name==='default');
  assert.ok(skin?.attachments?.[clipSlot.name]?.clip,'exported skin must contain the clipping attachment');
  assert.equal(skin.attachments[clipSlot.name].clip.type,'clipping');
  assert.ok(exported.animations?.idle,'original animation must survive export');
  return {path,entries,exported};
}
async function makeZip(page,outDir,buttonSelector='#do-all') {
  const action=page.locator(buttonSelector);
  const downloadPromise = page.waitForEvent('download',{timeout:30000}).catch(async error => {
    const status = await page.locator('#status').textContent();
    const button = await action.textContent();
    const agent = await page.evaluate(() => window.SpineMaskAgentControl.getStatus());
    throw new Error('Make Mask produced no download: '+String(status)+'; button='+String(button)+'; agent='+JSON.stringify(agent)+'; '+error.message);
  });
  const [download] = await Promise.all([downloadPromise,action.click()]);
  return verifyZip(download,outDir);
}

const browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
try {
  const page=await browser.newPage({acceptDownloads:true,viewport:{width:1280,height:720}});
  const errors=[];
  let downloadCount=0;
  page.on('download',()=>downloadCount++);
  page.on('pageerror',error=>errors.push(String(error)));
  await page.goto('http://127.0.0.1:4173/Spine-Mask-Tool/',{waitUntil:'domcontentloaded'});
  await page.locator('#do-all').waitFor({state:'visible'});
  const combinedInstructions = 'Full Spine scene · click visible artwork to select/deselect its layer, or choose layers in the hierarchy. Selected objects combine into one mask. Color sampling · click a color to include it; hold Option/Alt and click to exclude it.';
  assert.equal(await page.locator('#scene-instructions').textContent(), combinedInstructions,
    'the layer and color-sampling instructions must be combined above the Full Spine scene');
  assert.equal(await page.locator('.scene-caption').count(), 1,
    'the full-scene and color-sampling instructions must occupy one caption');
  assert.equal(await page.locator('#color-pick-help').textContent(), 'No color samples selected.',
    'the idle color helper must not repeat the combined instructions');

  // The quick workflow must not remove the advanced Agents interface or its
  // stable automation contract. Exercise both mode transitions in Chromium.
  const agentApiReady=await page.evaluate(()=>{
    const api=window.SpineMaskAgentControl;
    return !!api && [
      'getHighlightEdges','setHighlightEdges','loadFiles','getSelectableObjects',
      'setSelectedObjects','makeMask','runFullWorkflow','generate','verifyLinuxCI',
      'getLinuxStatus','getStatus'
    ].every(name=>typeof api[name]==='function');
  });
  assert.equal(agentApiReady,true,'SpineMaskAgentControl public API must remain available');
  const modeToggle=page.locator('#agent-toggle');
  assert.equal(await modeToggle.textContent(),'Agents');
  assert.equal(await modeToggle.getAttribute('aria-expanded'),'false');
  assert.equal(await page.locator('#agent-controls').isVisible(),false);
  await modeToggle.click();
  assert.equal(await modeToggle.textContent(),'Simple');
  assert.equal(await modeToggle.getAttribute('aria-expanded'),'true');
  assert.equal(await page.locator('#agent-controls').isVisible(),true,
    'Agents mode must expose the full advanced controls');
  for(const selector of ['#bridge-refresh','#bridge-choose','#bridge-install','#native-preview','#linux-verify']){
    assert.equal(await page.locator(selector).isVisible(),true,
      'Agents mode must preserve '+selector);
  }
  assert.equal(await page.locator('#quick-from-spine').isVisible(),false,
    'quick controls must not overlap the advanced Agents interface');
  await modeToggle.click();
  assert.equal(await modeToggle.textContent(),'Agents');
  assert.equal(await page.locator('#agent-controls').isVisible(),false);
  assert.equal(await page.locator('#quick-from-spine').isVisible(),true);

  await page.evaluate(() => window.SpineMaskAgentControl.setHighlightEdges(false));

  // If an Editor export contains a texture filename that does not resolve
  // against its attachment path, the imported PNG must still be visible in
  // the fallback scene and must not be classified as a preview error.
  await importPackedAtlasRegionFixture(page);
  const atlasPreview=await page.evaluate(()=>window.SpineMaskAgentControl.getStatus().preview);
  assert.equal(atlasPreview.visible,true,
    'a folder-qualified Spine atlas region must render from its packed page texture');
  await page.reload({waitUntil:'domcontentloaded'});
  await page.evaluate(() => window.SpineMaskAgentControl.setHighlightEdges(false));

  await importUnmatchedTextureFallbackFixture(page);
  const fallbackPreview=await page.evaluate(()=>window.SpineMaskAgentControl.getStatus().preview);
  assert.deepEqual(fallbackPreview,{visible:true,mode:'texture-fallback',imageCount:1},
    'an imported texture fallback is a valid visible preview, not an empty/error scene');
  await page.reload({waitUntil:'domcontentloaded'});
  await page.evaluate(() => window.SpineMaskAgentControl.setHighlightEdges(false));

  // Importing a one-region Spine project must not select, generate, download,
  // or open a mask. Color-only selection is a valid explicit target workflow.
  await importFixture(page,['body'],colorFixturePng);
  const earlyAgentGenerate = await page.evaluate(async()=>{
    try{await window.SpineMaskAgentControl.generate();return {blocked:false};}
    catch(error){return {blocked:true,message:String(error.message)};}
  });
  assert.equal(earlyAgentGenerate.blocked,true,
    'Agent generate without a Make Mask button click must be rejected: '+JSON.stringify(earlyAgentGenerate));
  assert.match(earlyAgentGenerate.message,/Press Make Mask/);
  assert.equal((await page.evaluate(()=>window.SpineMaskAgentControl.getStatus())).ready,false,
    'Agent generate must not make a mask before an explicit button action');
  assert.equal(downloadCount,0,'Agent generate without a selection must not export');
  await page.evaluate(()=>window.SpineMaskAgentControl.verifyLinuxCI());
  assert.equal((await page.evaluate(()=>window.SpineMaskAgentControl.getStatus())).ready,false,
    'Linux verification must not create a missing mask implicitly');
  assert.equal(downloadCount,0,'Linux verification without Make Mask must not export');
  const singleTree=page.locator('#selection-tree input[type="checkbox"]');
  assert.equal(await singleTree.count(),3);
  assert.equal(await singleTree.evaluateAll(boxes=>boxes.filter(box=>box.checked).length),0,
    'Spine import must leave all layers unselected until the artist chooses one');
  assert.match(await page.locator('#source-name').textContent(),/body\.png/,
    'a single texture may be previewed for explicit color-only masking');
  assert.equal(await page.locator('#do-all').isDisabled(),true,
    'Make Mask remains disabled until a layer or color selection exists');
  await page.waitForTimeout(1500);
  assert.equal((await page.evaluate(()=>window.SpineMaskAgentControl.getStatus())).ready,false,
    'waiting after import must not automatically generate a mask');
  assert.equal(downloadCount,0,'import must not produce an automatic project ZIP');

  // The advanced preview must stay inside its panel and never overlay Generate.
  await page.locator('#agent-toggle').click();
  const generateHitTest=await page.locator('#generate').evaluate(button=>{
    const r=button.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;
    const hit=document.elementFromPoint(x,y);
    return {visible:r.width>0&&r.height>0,
      receivesPointer:hit===button||button.contains(hit),
      hit:hit?.id||hit?.tagName||null,
      previewOverflow:getComputedStyle(document.querySelector('.preview-panel')).overflowY};
  });
  assert.equal(generateHitTest.receivesPointer,true,
    'preview canvas must not intercept Generate mask clicks at 1280x720: '+JSON.stringify(generateHitTest));
  await page.locator('#agent-toggle').click();

  // The full Spine scene is the only visible, interactive preview.
  const unifiedScene=page.locator('#scene-preview');
  assert.equal(await unifiedScene.isVisible(),true,'the full Spine scene is the single visible preview');
  assert.equal(await page.locator('#preview').isVisible(),false,
    'the legacy source-only color canvas must not be shown as a second preview');
  assert.equal(await page.locator('.image-preview-stage').isVisible(),false,
    'the separate color-preview block must be removed from the visible layout');
  assert.equal(await page.locator('#preview-image-picker').isVisible(),false,
    'color sampling must not require switching to a separate texture thumbnail');
  await unifiedScene.scrollIntoViewIfNeeded();
  await page.locator('#scene-color-mode').click();
  assert.equal(await page.locator('#scene-color-mode').getAttribute('aria-pressed'),'true');
  const sceneSamples=await unifiedScene.evaluate(el=>{
    const context=el.getContext('2d',{willReadFrequently:true});
    const pixels=context.getImageData(0,0,el.width,el.height).data;
    const pointFor=wanted=>{
      const matches=[];
      for(let y=0;y<el.height;y++)for(let x=0;x<el.width;x++){
        const p=(y*el.width+x)*4;
        if(pixels[p+3]>200&&Math.abs(pixels[p]-wanted[0])<5&&
          Math.abs(pixels[p+1]-wanted[1])<5&&Math.abs(pixels[p+2]-wanted[2])<5)
          matches.push({x,y,color:Array.from(pixels.subarray(p,p+4))});
      }
      // Select the middle of each color region, not its first boundary pixel.
      return matches.length?matches[Math.floor(matches.length/2)]:null;
    };
    return {red:pointFor([220,20,20]),blue:pointFor([20,20,220])};
  });
  assert.ok(sceneSamples.red&&sceneSamples.blue,
    'the full-scene canvas must contain both sampleable source colors: '+JSON.stringify(sceneSamples));
  await unifiedScene.evaluate(el => {
    window.__fullSceneClickEvents=[];
    el.addEventListener('click',event=>{
      window.__fullSceneClickEvents.push({altKey:event.altKey,clientX:event.clientX,clientY:event.clientY});
    },true);
  });
  const clickScenePixel = async(point,label,altKey=false) => {
    // Re-read the rendered canvas rectangle for every click: adding a color
    // chip can move the preview vertically after each sample rerender.
    const client = await unifiedScene.evaluate((el,pixel) => {
      const rect=el.getBoundingClientRect();
      const fit=Math.min(rect.width/el.width,rect.height/el.height);
      const drawWidth=el.width*fit,drawHeight=el.height*fit;
      const x=rect.left+(rect.width-drawWidth)/2+(pixel.x+.5)*fit;
      const y=rect.top+(rect.height-drawHeight)/2+(pixel.y+.5)*fit;
      const target=document.elementFromPoint(x,y);
      return {x,y,rect:{left:rect.left,top:rect.top,width:rect.width,height:rect.height},
        fit,targetId:target?.id||null,targetTag:target?.tagName||null,
        isCanvas:target===el||el.contains(target)};
    },point);
    assert.equal(client.isCanvas,true,label+' click must hit Full Spine canvas: '+JSON.stringify(client));
    if(altKey){
      await page.keyboard.down('Alt');
      try{await page.mouse.click(client.x,client.y);}
      finally{await page.keyboard.up('Alt');}
    }else await page.mouse.click(client.x,client.y);
    await page.waitForTimeout(40);
    const details=await page.evaluate(()=>({
      modes:window.SpineMaskAgentControl.getColorSelections().map(rule=>rule.mode+':'+rule.color.join(',')),
      click:window.__fullSceneClickEvents.at(-1)||null
    }));
    console.log('FULL_SCENE_SAMPLE_STEP',label,JSON.stringify({client,...details}));
  };
  await clickScenePixel(sceneSamples.red,'red include');
  await clickScenePixel(sceneSamples.blue,'blue include');
  await clickScenePixel(sceneSamples.red,'red exclude',true);
  const colors=await page.evaluate(()=>window.SpineMaskAgentControl.getColorSelections());
  assert.equal((await page.evaluate(()=>window.SpineMaskAgentControl.getStatus())).ready,false,
    'sampling include/exclude colors must not generate or open a mask');
  assert.equal(downloadCount,0,'color sampling must not trigger project export');
  assert.deepEqual(colors.map(rule=>rule.mode),['include','include','exclude']);
  assert.deepEqual(colors[0].color,[220,20,20]);
  assert.deepEqual(colors[1].color,[20,20,220]);
  assert.deepEqual(colors[2].color,[220,20,20]);
  assert.deepEqual(await page.evaluate(()=>window.SpineMaskAgentControl.getSelectableObjects()
    .filter(item=>item.selected).map(item=>item.slot)),['body'],
    'sampling a color from the full scene must select the source attachment');
  assert.equal(await page.locator('#do-all').isEnabled(),true,
    'sampling colors directly from the full scene must enable explicit Make Mask');
  assert.equal(await page.locator('#color-picks button').count(),3,
    'each picked color should remain removable');
  const previewColors=await unifiedScene.evaluate((el,points)=>{
    const context=el.getContext('2d');
    return {
      excluded:Array.from(context.getImageData(points.red.x,points.red.y,1,1).data),
      included:Array.from(context.getImageData(points.blue.x,points.blue.y,1,1).data)
    };
  },sceneSamples);
  assert.ok(previewColors.excluded[0]>previewColors.excluded[1]&&previewColors.excluded[0]>previewColors.excluded[2],
    'Alt/Option-excluded colors must be visibly red on the unified scene');
  assert.ok(previewColors.included[1]>previewColors.included[0]&&previewColors.included[1]>previewColors.included[2],
    'included colors must be visibly green on the unified scene');
  await page.locator('#scene-select-mode').click();
  assert.equal(await page.locator('#scene-select-mode').getAttribute('aria-pressed'),'true',
    'layer selection mode must be recoverable without switching previews');
  const outDir=await mkdtemp(resolve(tmpdir(),'spine-mask-e2e-'));
  const single=await makeZip(page,outDir);
  assert.equal(single.exported.skeleton.spine,'4.3.26');
  assert.equal(downloadCount,1,'the explicit single-region Make Mask action must produce exactly one ZIP');
  // Exercise a Spine path wildcard ("fr*") resolving to one imported region PNG.
  await page.reload({waitUntil:'domcontentloaded'});
  await importWildcardTextureFixture(page);
  await page.locator('#selection-tree input[type="checkbox"]').nth(2).check();
  const wildcard=await makeZip(page,outDir);
  assert.ok(wildcard.entries.includes('images/fr_head.png'),
    'wildcard region matching must preserve the exact resolved texture in the ZIP');
  assert.equal(wildcard.exported.skeleton.spine,'4.3.26');
  const wildcardSkin=wildcard.exported.skins.find(item=>item.name==='default');
  assert.equal(wildcardSkin.attachments['fr*']['fr*'].path,'fr_head',
    'the output project must use the concrete texture filename so Spine Editor can reopen it');
  downloadCount=0;

  // Start a fresh counter scope for the next import/selection-only scenario.
  downloadCount=0;

  // Two possible attachments must never be guessed. Explicitly selecting one
  // attachment must then allow the same Make Mask -> ZIP workflow.
  await page.reload({waitUntil:'domcontentloaded'});
  await page.evaluate(() => window.SpineMaskAgentControl.setHighlightEdges(false));
  await importFixture(page,['body','eyes']);
  const scene=page.locator('#scene-preview');
  assert.equal(await scene.isVisible(),true,
    'a loaded Spine project must show the full assembled scene');
  await scene.scrollIntoViewIfNeeded();
  const sceneLayout=await page.evaluate(()=>{
    const scene=document.querySelector('#scene-preview').getBoundingClientRect();
    const stage=document.querySelector('.scene-stage').getBoundingClientRect();
    const color=document.querySelector('#preview');
    return {stage:{width:stage.width,height:stage.height,aspect:stage.width/stage.height},
      legacyColorVisible:!!color&&getComputedStyle(color).display!=='none'&&color.getBoundingClientRect().width>0,
      imageStageVisible:getComputedStyle(document.querySelector('.image-preview-stage')).display!=='none',
      imagePickerVisible:getComputedStyle(document.querySelector('#preview-image-picker')).display!=='none',
      sceneVisible:scene.width>0&&scene.height>0};
  });
  assert.equal(sceneLayout.legacyColorVisible,false,
    'there must not be a second visible color-sampling canvas: '+JSON.stringify(sceneLayout));
  assert.equal(sceneLayout.imageStageVisible,false,
    'the duplicate color preview stage must be hidden: '+JSON.stringify(sceneLayout));
  assert.equal(sceneLayout.imagePickerVisible,false,
    'the separate texture image picker must not be part of the viewport');
  assert.equal(sceneLayout.sceneVisible,true,'the unified Spine scene must remain visible');
  assert.ok(Math.abs(sceneLayout.stage.aspect-5/3)<0.05,
    'the full assembled Spine scene must retain its 5:3 viewport: '+JSON.stringify(sceneLayout));
  assert.ok(Math.abs(sceneLayout.stage.aspect-5/3)<0.05,
    'the full assembled Spine scene must retain a 5:3 viewport: '+JSON.stringify(sceneLayout));
  // Pick a point from the first rendered texture run (the body fixture), not
  // from an assumed fraction of the blank canvas surrounding the scene.
  const sceneTarget=await scene.evaluate(el=>{
    const rect=el.getBoundingClientRect();
    const fit=Math.min(rect.width/el.width,rect.height/el.height);
    const drawWidth=el.width*fit,drawHeight=el.height*fit;
    const left=rect.left+(rect.width-drawWidth)/2;
    const top=rect.top+(rect.height-drawHeight)/2;
    const y=Math.floor(el.height/2);
    const row=el.getContext('2d',{willReadFrequently:true}).getImageData(0,y,el.width,1).data;
    let first=-1,last=-1;
    for(let x=0;x<el.width;x++){
      const p=x*4;
      const texturePixel=row[p]>200&&row[p+1]>120&&row[p+1]<220&&row[p+2]>50&&row[p+2]<120&&row[p+3]>0;
      if(texturePixel){if(first<0)first=x;last=x;}
      else if(first>=0)break;
    }
    if(first<0)return {first,last,rgba:null};
    const x=Math.floor((first+last)/2);
    const rgba=Array.from(row.subarray(x*4,x*4+4));
    const clientX=left+(x+.5)*fit,clientY=top+(y+.5)*fit;
    const hit=document.elementFromPoint(clientX,clientY);
    return {first,last,x,y,rgba,clientX,clientY,
      canvasRect:{left:rect.left,top:rect.top,width:rect.width,height:rect.height},
      hit:hit?.id||hit?.tagName||null,
      hitIsScene:hit===el||el.contains(hit),
      inViewport:clientX>=0&&clientY>=0&&clientX<innerWidth&&clientY<innerHeight};
  });
  assert.ok(sceneTarget.first>=0&&sceneTarget.last>sceneTarget.first,
    'the body texture must be visibly rendered in the assembled scene: '+JSON.stringify(sceneTarget));
  assert.equal(sceneTarget.hitIsScene,true,
    'visible body artwork must receive clicks on #scene-preview, not an overlapping canvas: '+JSON.stringify(sceneTarget));
  assert.equal(await page.evaluate(()=>window.SpineMaskAgentControl.getSelectableObjects()
    .filter(x=>x.selected).length),0,
    'multi-region import must not guess which Spine attachment to mask');
  await page.mouse.click(sceneTarget.clientX,sceneTarget.clientY);
  const pickDiagnostic=await page.evaluate(()=>({
    selection:window.SpineMaskAgentControl.getSelectableObjects()
      .filter(x=>x.selected).map(x=>({slot:x.slot,attachment:x.attachment})),
    pick:window.SpineMaskAgentControl.getScenePickDiagnostic()
  }));
  console.log('MASK_SCENE_PICK_DIAGNOSTIC',JSON.stringify(pickDiagnostic));

  assert.deepEqual(await page.evaluate(()=>window.SpineMaskAgentControl.getSelectableObjects()
    .filter(x=>x.selected).map(x=>x.slot)),['body'],
    'clicking artwork in the assembled scene must select its Spine layer: '+JSON.stringify(sceneTarget));
  let manualStatus=await page.evaluate(()=>window.SpineMaskAgentControl.getStatus());
  assert.equal(manualStatus.ready,false);
  assert.equal(manualStatus.selectionPending,false,
    'scene selection must not schedule delayed mask generation');
  await page.waitForTimeout(1500);
  manualStatus=await page.evaluate(()=>window.SpineMaskAgentControl.getStatus());
  assert.equal(manualStatus.ready,false,
    'waiting after scene selection must not generate or open the mask');
  assert.equal(downloadCount,0);
  await page.locator('#selection-tree input[type="checkbox"]').nth(4).check();
  assert.deepEqual(await page.evaluate(()=>window.SpineMaskAgentControl.getSelectableObjects()
    .filter(x=>x.selected).map(x=>x.slot)),['body','eyes'],
    'the side layer tree must add a second object to the scene selection');
  await page.waitForTimeout(1500);
  manualStatus=await page.evaluate(()=>window.SpineMaskAgentControl.getStatus());
  assert.equal(manualStatus.ready,false,
    'adding another layer still requires the explicit Make Mask action');
  assert.equal(manualStatus.selectionPending,false);
  assert.equal(downloadCount,0,'selecting multiple layers must not trigger export');
  const imageChoices=page.locator('#preview-image-choices button');
  assert.equal(await imageChoices.count(),2,
    'texture metadata remains available internally for Agent workflows');
  assert.equal(await page.locator('#preview-image-picker').isVisible(),false,
    'Simple mode must use the assembled scene rather than a separate image picker');
  assert.equal(await page.locator('#selection-tree input[type="checkbox"]:checked').count(),5,
    'both attachments and slots plus their parent bone must be checked in the layer tree');
  assert.match(await page.locator('#source-name').textContent(),/body\.png/,
    'selecting a Spine attachment must retain its source texture metadata');
  assert.equal(await page.locator('#scene-preview').isVisible(),true,
    'the complete scene remains the only visible sampling and layer-selection surface');
  const treeChecks=page.locator('#selection-tree input[type="checkbox"]');
  const parentBone=treeChecks.nth(0), secondAttachment=treeChecks.nth(4);
  assert.equal(await parentBone.isChecked(),true,
    'a parent bone with all child attachments selected must be fully checked');
  assert.equal(await parentBone.evaluate(el=>el.indeterminate),false);
  await secondAttachment.uncheck();
  assert.equal(await parentBone.evaluate(el=>el.indeterminate),true,
    'a parent bone must show partial selection when only one child attachment remains selected');
  await secondAttachment.check();
  assert.equal(await parentBone.isChecked(),true,
    'restoring the second attachment must restore the fully selected parent bone');
  assert.equal((await page.evaluate(()=>window.SpineMaskAgentControl.getStatus())).ready,false,
    'restoring hierarchy selection must not generate a mask');
  assert.equal(downloadCount,0);
  const unauthorizedAgentCalls = await page.evaluate(async () => {
    const methods = ['makeMask', 'runFullWorkflow', 'generate'];
    const outcomes = [];
    for (const method of methods) {
      try {
        await window.SpineMaskAgentControl[method]();
        outcomes.push({method, blocked:false});
      } catch (error) {
        outcomes.push({method, blocked:true, message:String(error.message)});
      }
    }
    return outcomes;
  });
  assert.ok(unauthorizedAgentCalls.every(item => item.blocked),
    'direct Agent API calls must not generate or open Spine without the explicit button: '+JSON.stringify(unauthorizedAgentCalls));
  await page.waitForTimeout(500);
  assert.equal((await page.evaluate(()=>window.SpineMaskAgentControl.getStatus())).ready, false);
  assert.equal(downloadCount, 0, 'unauthorized Agent calls must not export a project ZIP');
  await page.locator('#agent-toggle').click();
  const multi=await makeZip(page,outDir,'#generate');
  assert.equal(multi.exported.skeleton.spine,'4.3.26');
  const multiClips=multi.exported.slots.filter(slot=>slot.attachment==='clip');
  assert.equal(multiClips.length,2,
    'selecting body and eyes must export two independent clipping slots, not one range mask');
  const multiSkin=multi.exported.skins.find(item=>item.name==='default');
  for(const target of ['body','eyes']){
    const targetIndex=multi.exported.slots.findIndex(slot=>slot.name===target);
    const clip=multi.exported.slots[targetIndex-1];
    assert.equal(clip?.attachment,'clip',target+' must have its own clipping slot immediately before it');
    assert.equal(multiSkin.attachments[clip.name].clip.end,target,
      target+' clip must end at its own slot and must not intersect the next selected layer');
  }

  assert.match(await page.locator('#generate').textContent(),/^Generate mask · 2$/,
    'Agent Generate must return to idle while preserving the two selected layer targets');
  assert.equal(await page.locator('#generate').isEnabled(),true,
    'Agent Generate must be ready for another explicit mask operation');
  assert.equal(downloadCount,1,'the explicit two-layer Agent action must produce exactly one ZIP');
  downloadCount=0;
  await page.locator('#agent-toggle').click();

  // The Spine picker imports the project only. It must not generate or export
  // until the artist selects a layer and explicitly presses Make Mask.
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator('#quick-from-spine').waitFor({state:'visible'});
  await page.locator('#quick-from-spine').click();
  const chooseFiles=page.locator('#quick-choose-project');
  await chooseFiles.waitFor({state:'visible',timeout:15000});
  assert.equal(await chooseFiles.textContent(),'Choose project files',
    'unavailable Native Messaging bridge must expose a user-gesture file-picker fallback');
  const chooserPromise=page.waitForEvent('filechooser',{timeout:15000});
  await chooseFiles.click();
  const chooser=await chooserPromise;
  assert.equal(chooser.isMultiple(),true,'one-button fallback must accept a full Spine project bundle');
  await chooser.setFiles([
    {name:'fixture.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(skeleton(['body'])))},
    {name:'body.png',mimeType:'image/png',buffer:png()}
  ]);
  await page.waitForFunction(()=>document.querySelectorAll('#selection-tree input[type="checkbox"]').length===3);
  await page.waitForTimeout(1500);
  assert.equal((await page.evaluate(()=>window.SpineMaskAgentControl.getStatus())).ready,false,
    'choosing fallback project files must not automatically make a mask');
  assert.equal(downloadCount,0,'project-picker completion must not auto-export a ZIP');
  const fallbackTree=page.locator('#selection-tree input[type="checkbox"]');
  assert.equal(await fallbackTree.evaluateAll(boxes=>boxes.filter(box=>box.checked).length),0);
  await fallbackTree.nth(2).check();
  await page.waitForTimeout(1500);
  assert.equal((await page.evaluate(()=>window.SpineMaskAgentControl.getStatus())).ready,false);
  const fallback=await makeZip(page,outDir);
  assert.equal(fallback.exported.skeleton.spine,'4.3.26');
  assert.equal(fallback.exported.slots.find(slot=>slot.attachment==='clip').attachment,'clip');
  assert.ok(!errors.length,'browser runtime errors: '+errors.join('; '));
  console.log('SPINE_MASK_TOOL_CHROMIUM_E2E_PASS',JSON.stringify({
    single:{selected:1,zipEntries:single.entries.length},
    multiple:{selected:1,zipEntries:multi.entries.length},
    oneButtonFallback:{selected:1,zipEntries:fallback.entries.length},
    browserErrors:errors.length
  }));
} finally {
  await browser.close();
  await new Promise(resolve=>server.close(resolve));
}