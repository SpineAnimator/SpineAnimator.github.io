import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const url=process.env.SPINE38_TEST_URL||'http://127.0.0.1:8765/spine-scripts/';
const launchOptions={headless:true,args:['--no-sandbox','--disable-dev-shm-usage']};
if(process.env.CHROME_PATH)launchOptions.executablePath=process.env.CHROME_PATH;
const browser=await chromium.launch(launchOptions);
try{
 const page=await browser.newPage({acceptDownloads:true});
 const errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 const response=await page.goto(url,{waitUntil:'domcontentloaded',timeout:30000});
 assert.equal(response.status(),200);
 await page.waitForFunction(()=>typeof window.agPsd?.writePsd==='function',null,{timeout:60000});
 await page.waitForFunction(()=>document.querySelector('#file')?.disabled===false&&
  document.querySelector('#log')?.textContent.includes('Готово. Выберите PSD.'),null,{timeout:150000});
 const bytes=await page.evaluate(()=>{
  const canvas=document.createElement('canvas');canvas.width=4;canvas.height=4;
  const ctx=canvas.getContext('2d');ctx.fillStyle='#e64b27';ctx.fillRect(0,0,4,4);
  const imageData=ctx.getImageData(0,0,4,4);
  const psd=window.agPsd.writePsd({width:4,height:4,children:[{name:'base',left:0,top:0,right:4,bottom:4,imageData}]});
  return Array.from(new Uint8Array(psd));
 });
 assert.ok(bytes.length>100);
 const downloadPromise=page.waitForEvent('download',{timeout:180000});
 await page.locator('#file').setInputFiles({name:'spine38-e2e.psd',mimeType:'image/vnd.adobe.photoshop',buffer:Buffer.from(bytes)});
 await page.waitForFunction(()=>{
  const log=document.querySelector('#log')?.textContent||'';
  return log.includes('Готово:')||log.includes('Ошибка:');
 },null,{timeout:180000});
 const log=await page.locator('#log').textContent();
 assert.match(log,/Готово:/,'Photopea conversion failed: '+log);
 const download=await downloadPromise;
 const path=await download.path();
 assert.ok(path);
 const zip=readFileSync(path);
 assert.equal(zip.readUInt32LE(0),0x04034b50);
 const entries=[];let offset=0;
 while(offset+30<=zip.length&&zip.readUInt32LE(offset)===0x04034b50){
  const size=zip.readUInt32LE(offset+18),nl=zip.readUInt16LE(offset+26),el=zip.readUInt16LE(offset+28);
  const name=zip.subarray(offset+30,offset+30+nl).toString('utf8');
  const begin=offset+30+nl+el;
  entries.push({name,data:zip.subarray(begin,begin+size)});
  offset=begin+size;
 }
 const json=entries.find(x=>x.name.endsWith('.json'));
 assert.ok(json,'ZIP must contain a Spine JSON skeleton');
 const skeleton=JSON.parse(json.data.toString('utf8'));
 assert.equal(skeleton.skeleton.spine,'3.8.99');
 assert.ok(skeleton.bones.some(x=>x.name==='root'));
 assert.ok(entries.some(x=>x.name.startsWith('images/')&&x.name.endsWith('.png')));
 assert.deepEqual(errors,[]);
 console.log('SPINE38_PHOTOPEA_BROWSER_E2E_PASS '+JSON.stringify({skeleton:skeleton.skeleton.spine,zipBytes:zip.length}));
}finally{await browser.close();}
