import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const {chromium,devices}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const url=process.env.SPINE38_TEST_URL||'http://127.0.0.1:8765/spine-scripts/';
const api='https://spine-psd-converter.spine-animator-f8692224.workers.dev';
const browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
try{
 const context=await browser.newContext({...devices['iPhone 13'],acceptDownloads:true});
 const page=await context.newPage();
 const errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 const source=Buffer.alloc(64);
 source.write('8BPS',0,'ascii');
 source.writeUInt16BE(2,4); // PSB version 2
 const zip=Buffer.from([0x50,0x4b,0x03,0x04,1,2,3,4,5,6]);
 const zipSha=createHash('sha256').update(zip).digest('hex');
 const uploadId='a'.repeat(32),jobId='b'.repeat(32);
 const uploaded=[];
 const cors={'access-control-allow-origin':new URL(url).origin,'access-control-allow-methods':'GET,POST,PUT,OPTIONS','access-control-allow-headers':'content-type'};
 await page.route(api+'/**',async route=>{
  const request=route.request(),u=new URL(request.url()),method=request.method();
  if(method==='OPTIONS') return route.fulfill({status:204,headers:cors,body:''});
  if(u.pathname==='/health'&&method==='GET')
   return route.fulfill({status:200,headers:{...cors,'content-type':'application/json'},body:JSON.stringify({service:'spine-psd-converter',enabled:true,engine:'psd-tools',compositing:false,imageMagick:false})});
  if(u.pathname==='/api/uploads'&&method==='POST')
   return route.fulfill({status:201,headers:{...cors,'content-type':'application/json'},body:JSON.stringify({uploadId,chunkSize:32,partCount:2})});
  if(u.pathname.startsWith('/api/uploads/'+uploadId+'/')&&method==='PUT'){
   uploaded.push(request.postDataBuffer());
   return route.fulfill({status:204,headers:cors,body:''});
  }
  if(u.pathname==='/api/uploads/'+uploadId+'/complete'&&method==='POST')
   return route.fulfill({status:202,headers:{...cors,'content-type':'application/json'},body:JSON.stringify({jobId,status:'queued'})});
  if(u.pathname==='/api/jobs/'+jobId&&method==='GET')
   return route.fulfill({status:200,headers:{...cors,'content-type':'application/json'},body:JSON.stringify({
    jobId,status:'succeeded',result:{engine:'psd-tools',layerCount:2,canvas:{width:918,height:657},sha256:zipSha}
   })});
  if(u.pathname==='/api/jobs/'+jobId+'/download'&&method==='GET')
   return route.fulfill({status:200,headers:{...cors,'content-type':'application/zip'},body:zip});
  return route.fulfill({status:500,headers:{...cors,'content-type':'application/json'},body:JSON.stringify({error:{code:'UNEXPECTED_REQUEST',message:u.pathname}})});
 });
 const response=await page.goto(url,{waitUntil:'domcontentloaded'});
 assert.equal(response.status(),200);
 assert.equal(await page.locator('#file').getAttribute('accept'),'.psd,.psb,application/octet-stream');
 const dropState=await page.evaluate(bytes=>{
  const file=new File([new Uint8Array(bytes)],'large-art.psb',{type:'application/octet-stream'});
  const transfer={types:['Files'],files:[file],dropEffect:'none'};
  const dispatched=[];
  for(const type of ['dragenter','dragover','drop']){
   const event=new Event(type,{bubbles:true,cancelable:true});
   Object.defineProperty(event,'dataTransfer',{value:transfer});
   dispatched.push(document.dispatchEvent(event));
  }
  return {types:transfer.types,files:transfer.files.length,dispatched};
 },Array.from(source));
 await page.waitForFunction(()=>document.querySelector('#result')?.hidden===false&&
  document.querySelector('#layers')?.textContent==='2',{},{timeout:20000}).catch(async error=>{
   throw new Error(error.message+'; dropState='+JSON.stringify(dropState)+'; status='+await page.locator('#status').textContent()+'; errors='+JSON.stringify(errors));
  });
 assert.equal(uploaded.length,2);
 assert.equal(Buffer.concat(uploaded).length,64);
 assert.equal(Buffer.concat(uploaded).subarray(0,4).toString('ascii'),'8BPS');
 assert.equal(await page.locator('#format').textContent(),'PSB');
 assert.equal(await page.locator('#download').getAttribute('download'),'large-art_spine.zip');
 assert.equal(await page.locator('#download').isVisible(),true);
 assert.equal(await page.locator('#result-url').isVisible(),true);
 assert.equal(await page.locator('#result-url').getAttribute('href'),api+'/api/jobs/'+jobId+'/download');
 assert.deepEqual(errors,[]);
 console.log('IPHONE_PSB_FULL_PAGE_DROP_AUTO_UPLOAD_SPINE_PACKAGE_E2E_PASS '+JSON.stringify({chunks:uploaded.length,bytes:64,zipBytes:zip.length}));
 await context.close();
}finally{await browser.close();}
