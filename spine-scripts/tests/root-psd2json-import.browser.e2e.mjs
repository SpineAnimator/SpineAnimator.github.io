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
 await page.waitForFunction(()=>typeof window.SpinePSD2JSON?.importFiles==='function',null,{timeout:10000});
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
}finally{
 await browser.close();
 await new Promise(resolveClose=>server.close(resolveClose));
}
