import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFileSync,statSync} from 'node:fs';
import {extname,resolve,sep} from 'node:path';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const root=resolve(process.cwd());
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8'};
const server=createServer((req,res)=>{
 try{
  const pathname=decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname);
  let file=resolve(root,'.'+pathname);
  if(file!==root&&!file.startsWith(root+sep)){res.writeHead(403).end();return;}
  if(statSync(file).isDirectory())file=resolve(file,'index.html');
  res.writeHead(200,{'content-type':mime[extname(file)]||'application/octet-stream','cache-control':'no-store'});
  res.end(readFileSync(file));
 }catch{res.writeHead(404).end('Not found');}
});
await new Promise((resolveListen,reject)=>{server.once('error',reject);server.listen(4175,'127.0.0.1',resolveListen);});
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
try{
 const page=await browser.newPage();
 const errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 await page.route('https://**/*',route=>route.abort());
 const response=await page.goto('http://127.0.0.1:4175/',{waitUntil:'domcontentloaded',timeout:30000});
 assert.equal(response.status(),200);
 try {
  await page.waitForFunction(()=>typeof window.SpinePSD2JSON?.importFiles==='function'&&typeof window.SpinePSD2JSON?.importPsdFile==='function',null,{timeout:10000});
 } catch(error) {
  console.error('PSD_PARSER_BOOT_DIAGNOSTIC '+JSON.stringify(await page.evaluate(()=>({
   scripts:Array.from(document.scripts).map(script=>({src:script.src,loaded:!!script.sheet||!!script.dataset.loaded})),
   agPsd:typeof window.agPsd,
   importer:typeof window.SpinePSD2JSON,
   importPsdFile:typeof window.SpinePSD2JSON?.importPsdFile
  })))+' '+JSON.stringify({parserResponses,failedRequests,errors}));
  throw error;
 }
 const metadata={
  name:'total.psd',size:[100,80],resolution:72,
  options:{flattenOpacity:true,outsideBounds:false},
  layers:[{name:'body',index:0,namePath:['body'],indexPath:[0],blendMode:'normal',
   set:false,empty:false,path:'body.png',bounds:[10,20,11,21]}]
 };
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO/Vdr0AAAAASUVORK5CYII=','base64');
 await page.locator('#prompt').fill('Animate the source layer gently and preserve its original setup pose.');
 await page.locator('#source-file').setInputFiles([
  {name:'total.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(metadata))},
  {name:'body.png',mimeType:'image/png',buffer:png}
 ]);
 await page.locator('#generate').click();
 await page.waitForFunction(()=>{
  const text=id=>document.querySelector(id)?.textContent?.trim();
  return text('#layer-count')==='1'&&text('#source-size')==='100 × 80'&&
   text('#source-mode')==='PSD2JSON'&&text('#source-name')==='total.psd';
 },null,{timeout:15000});
 assert.equal(await page.locator('#source-preview').evaluate(el=>el.hidden),false);
 assert.ok(Number((await page.locator('#source-bytes').textContent()).replace(/[^0-9]/g,''))>0);
 assert.deepEqual(errors,[],'PSD2JSON JSON+PNG import must not throw browser exceptions');
 console.log('ROOT_PSD2JSON_JSON_PNG_IMPORT_PASS '+JSON.stringify({source:'total.psd',layers:1,canvas:'100x80',format:'PSD2JSON'}));

 const psdFixture=await page.evaluate(async()=>{
  window.agPsd=await import('https://cdn.jsdelivr.net/npm/ag-psd@34.2.8/+esm');
  const layer=document.createElement('canvas');layer.width=4;layer.height=3;
  const lctx=layer.getContext('2d');lctx.fillStyle='#ff6600';lctx.fillRect(0,0,4,3);
  const composite=document.createElement('canvas');composite.width=20;composite.height=16;
  composite.getContext('2d').drawImage(layer,5,6);
  const bytes=window.agPsd.writePsd({width:20,height:16,bitsPerChannel:8,colorMode:3,canvas:composite,children:[
   {name:'body',left:5,top:6,right:9,bottom:9,opacity:1,blendMode:'normal',canvas:layer}
  ]});
  return Array.from(new Uint8Array(bytes));
 });
 const parsedPsd=await page.evaluate(async bytes=>{
  const file=new File([new Uint8Array(bytes)],'local-fixture.psd',{type:'application/octet-stream'});
  const source=await window.SpinePSD2JSON.importPsdFile(file);
  return {sourceName:source.sourceName,sourceFormat:source.sourceFormat,width:source.width,height:source.height,layers:source.layers.length};
 },psdFixture);
 assert.deepEqual(parsedPsd,{sourceName:'local-fixture.psd',sourceFormat:'PSD',width:20,height:16,layers:1});
 console.log('ROOT_LOCAL_PSD_UPLOAD_PARSE_PASS '+JSON.stringify(parsedPsd));

 const psbFixture=await page.evaluate(async()=>{
  window.agPsd=await import('https://cdn.jsdelivr.net/npm/ag-psd@34.2.8/+esm');
  const layer=document.createElement('canvas');layer.width=3;layer.height=2;
  layer.getContext('2d').fillRect(0,0,3,2);
  const composite=document.createElement('canvas');composite.width=18;composite.height=14;
  composite.getContext('2d').drawImage(layer,4,5);
  const bytes=window.agPsd.writePsd({width:18,height:14,bitsPerChannel:8,colorMode:3,canvas:composite,children:[
   {name:'spark',left:4,top:5,right:7,bottom:7,opacity:1,blendMode:'normal',canvas:layer}
  ]},{psb:true});
  return Array.from(new Uint8Array(bytes));
 });
 const parsedPsb=await page.evaluate(async bytes=>{
  const file=new File([new Uint8Array(bytes)],'local-fixture.psb',{type:'application/octet-stream'});
  const source=await window.SpinePSD2JSON.importPsdFile(file);
  return {sourceName:source.sourceName,sourceFormat:source.sourceFormat,width:source.width,height:source.height,layers:source.layers.length};
 },psbFixture);
 assert.deepEqual(parsedPsb,{sourceName:'local-fixture.psb',sourceFormat:'PSB',width:18,height:14,layers:1});
 console.log('ROOT_LOCAL_PSB_UPLOAD_PARSE_PASS '+JSON.stringify(parsedPsb));


}finally{
 await browser.close();
 await new Promise(resolveClose=>server.close(resolveClose));
}
