'use strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {spawn} = require('node:child_process');

const ORIGIN = 'https://spineanimator.github.io';
const HOST = '127.0.0.1';
const PORT = Number(process.env.SA_IMAC_BRIDGE_PORT || 8765);
const MAX_BYTES = 512 * 1024 * 1024;
const JOB_ROOT = path.join(os.homedir(), 'Library', 'Application Support', 'SA2Spine', 'jobs');
const JSX_SOURCE = '/Users/imac/Data/2Spine/psd2json.jsx';
const token = crypto.randomBytes(32).toString('hex');
let active = false;

function send(res, status, value, headers = {}) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, {'content-type':'application/json; charset=utf-8','content-length':body.length,
    'cache-control':'no-store',...headers});
  res.end(body);
}
function cors(req, res) {
  if (req.headers.origin !== ORIGIN) return false;
  res.setHeader('access-control-allow-origin', ORIGIN);
  res.setHeader('vary', 'Origin');
  res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
  res.setHeader('access-control-allow-headers', 'authorization, content-type, x-file-name');
  res.setHeader('access-control-expose-headers', 'x-sa-job-id, x-sa-source-sha256, content-disposition');
  res.setHeader('access-control-max-age', '300');
  if (req.headers['access-control-request-private-network'] === 'true') {
    res.setHeader('access-control-allow-private-network', 'true');
  }
  return true;
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BYTES) {
        reject(Object.assign(new Error('PSD/PSB exceeds 512 MiB.'), {status:413}));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {stdio:['ignore','pipe','pipe'],...options});
    let stdout = '', stderr = '', settled = false;
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 2000).unref();
      finish(new Error('Photoshop conversion exceeded the 5-minute safety limit.'));
    }, 5 * 60 * 1000);
    function finish(error, result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      error ? reject(error) : resolve(result);
    }
    child.stdout.on('data', b => { stdout = (stdout + b.toString()).slice(-8192); });
    child.stderr.on('data', b => { stderr = (stderr + b.toString()).slice(-8192); });
    child.on('error', error => finish(error));
    child.on('close', code => code === 0 ? finish(null,{stdout,stderr}) :
      finish(new Error('Photoshop bridge process failed ('+code+'): '+stderr.slice(-1200))));
  });
}
function validName(name) {
  return typeof name === 'string' && name.length <= 180 &&
    /^[\p{L}\p{N}._ -]+\.(psd|psb)$/iu.test(name) && !name.includes('..');
}
function writeRunner(jobDir, sourcePath) {
  const q = value => value.split('\\').join('\\\\').split("'").join("\\'");
  const jsxPath = path.join(jobDir,'psd2json-bridge.jsx');
  let jsxSource = fs.readFileSync(JSX_SOURCE,'utf8');
  if (!jsxSource.includes('originalDoc.duplicate();')) {
    throw new Error('The configured PhotoshopToSpine JSX no longer matches the tested bridge patch point.');
  }
  // The uploaded PSD is already an isolated job copy; avoid Photoshop's failing Duplicate command.
  jsxSource = jsxSource.replace('originalDoc.duplicate();',
    '// SA iMac bridge: uploaded source is an isolated job copy; do not duplicate.');
  const saveStart=jsxSource.indexOf('function savePNG (file) {');
  const saveEnd=jsxSource.indexOf(String.fromCharCode(10)+'}',saveStart);
  if (saveStart < 0 || saveEnd < 0) throw new Error('PhotoshopToSpine savePNG function was not found.');
  const savePngSource = [
    'function savePNG (file) {',
    '  if (!file.parent.exists && !file.parent.create()) throw new Error("Unable to create PNG folder: " + file.parent.fsName);',
    '  if (file.exists && !file.remove()) throw new Error("Unable to replace existing PNG: " + file.fsName);',
    '  var options = new ExportOptionsSaveForWeb();',
    '  options.format = SaveDocumentType.PNG;',
    '  options.PNG8 = false;',
    '  options.transparency = true;',
    '  options.interlaced = false;',
    '  options.includeProfile = true;',
    '  options.convertToSRGB = false;',
    '  activeDocument.exportDocument(file, ExportType.SAVEFORWEB, options);',
    '  if (!file.exists || file.length <= 0) throw new Error("PNG export did not create a file: " + file.fsName);',
    '}'
  ].join(String.fromCharCode(10));
  jsxSource = jsxSource.slice(0,saveStart)+savePngSource+jsxSource.slice(saveEnd+2);
  jsxSource = jsxSource.replace('if (exportDocument.width.as("px") != outputWidth || exportDocument.height.as("px") != outputHeight)', 'if (Math.round(exportDocument.width.as("px")) != outputWidth || Math.round(exportDocument.height.as("px")) != outputHeight)');
  fs.writeFileSync(jsxPath,jsxSource,{mode:0o600});
  const logPath = path.join(jobDir,'photoshop-bridge.log');
  const jsx = [
    "var bridgeLog = new File('" + q(logPath) + "');",
    "function bridgeLogWrite(s){bridgeLog.open('a');bridgeLog.writeln(String(s));bridgeLog.close();}",
    "alert = function(s){bridgeLogWrite('PHOTOSHOP_ALERT: '+s);};",
    "var d = new ActionDescriptor();",
    "d.putBoolean(stringIDToTypeID('ignoreHiddenLayers'), true);",
    "d.putBoolean(stringIDToTypeID('ignoreBackground'), false);",
    "d.putBoolean(stringIDToTypeID('writeTemplate'), true);",
    "d.putBoolean(stringIDToTypeID('writeJson'), true);",
    "d.putBoolean(stringIDToTypeID('trimWhitespace'), true);",
    "d.putBoolean(stringIDToTypeID('selectionOnly'), false);",
    "d.putDouble(stringIDToTypeID('scale'), 1);",
    "d.putDouble(stringIDToTypeID('padding'), 2);",
    "d.putString(stringIDToTypeID('imagesDir'), './images/');",
    "d.putString(stringIDToTypeID('jsonPath'), './');",
    "d.putBoolean(stringIDToTypeID('trimPadding2pxMigrated'), true);",
    "app.putCustomOptions('PhotoshopToSpine', d, true);",
    "var source = new File('" + q(sourcePath) + "');",
    "if (!source.exists) throw new Error('PSD source file not found');",
    "app.open(source);",
    "bridgeLogWrite('Opened isolated source: '+activeDocument.name);",
    "try { $.evalFile(new File('" + q(jsxPath) + "')); }",
    "catch(e){bridgeLogWrite('JSX_ERROR: '+e.message+' line '+e.line);throw e;}",
    "var metaFile = new File('" + q(path.join(jobDir,'bridge-meta.json')) + "');",
    "metaFile.open('w'); metaFile.write('{\\\"canvasWidth\\\":'+docWidth+',\\\"canvasHeight\\\":'+docHeight+',\\\"layoutCenterX\\\":'+layoutCenterX+',\\\"layoutCenterY\\\":'+layoutCenterY+',\\\"scale\\\":'+settings.scale+',\\\"padding\\\":'+settings.padding+',\\\"trimWhitespace\\\":'+settings.trimWhitespace+'}'); metaFile.close();",
    "try { if (activeDocument && activeDocument.fullName.fsName === source.fsName) activeDocument.close(SaveOptions.DONOTSAVECHANGES); } catch(e){bridgeLogWrite('CLOSE_ERROR: '+e.message);}"
  ].join(String.fromCharCode(10));
  const runnerPath = path.join(jobDir,'run-photoshop.jsx');
  fs.writeFileSync(runnerPath,jsx,{mode:0o600});
  return runnerPath;
}
async function convert(req, res) {
  if (active) return send(res,409,{error:{code:'BUSY',message:'Another Photoshop conversion is already running.'}});
  let fileName='';
  try { fileName=decodeURIComponent(req.headers['x-file-name'] || ''); }
  catch { return send(res,400,{error:{code:'INVALID_FILENAME',message:'The filename header is malformed.'}}); }
  if (!validName(fileName)) return send(res,400,{error:{code:'INVALID_FILENAME',message:'A plain PSD/PSB filename is required.'}});
  active = true;
  let jobDir;
  try {
    const bytes = await readBody(req);
    if (bytes.length < 8 || bytes.toString('ascii',0,4) !== '8BPS' ||
        bytes[4] !== 0 || ![1,2].includes(bytes[5])) {
      return send(res,422,{error:{code:'INVALID_PSD',message:'The uploaded file is not a valid PSD/PSB document.'}});
    }
    const id = crypto.randomUUID();
    jobDir = path.join(JOB_ROOT,id);
    fs.mkdirSync(path.join(jobDir,'images'),{recursive:true,mode:0o700});
    const sourcePath = path.join(jobDir,'source.'+path.extname(fileName).slice(1).toLowerCase());
    fs.writeFileSync(sourcePath,bytes,{mode:0o600,flag:'wx'});
    const runner = writeRunner(jobDir,sourcePath);
    await run('/usr/bin/osascript',['-e',
      'tell application "Adobe Photoshop 2025" to do javascript file (POSIX file "'+runner.replace(/"/g,'\\"')+'")']);
    const base = path.basename(sourcePath,path.extname(sourcePath));
    const jsonPath = path.join(jobDir,base+'.json');
    const templatePath = path.join(jobDir,'images','template.png');
    const metaPath = path.join(jobDir,'bridge-meta.json');
    if (!fs.existsSync(jsonPath) || !fs.existsSync(templatePath) || !fs.existsSync(metaPath)) {
      const logPath=path.join(jobDir,'photoshop-bridge.log');
      const detail=fs.existsSync(logPath)?fs.readFileSync(logPath,'utf8').slice(-1800):'';
      throw new Error('Photoshop finished without producing the expected Spine JSON and template PNG. '+detail);
    }
    const spineData=JSON.parse(fs.readFileSync(jsonPath,'utf8'));
    const bridgeMeta=JSON.parse(fs.readFileSync(metaPath,'utf8'));
    if (![bridgeMeta.canvasWidth,bridgeMeta.canvasHeight,bridgeMeta.layoutCenterX,bridgeMeta.layoutCenterY].every(Number.isFinite) || bridgeMeta.canvasWidth<1 || bridgeMeta.canvasHeight<1) throw new Error('Photoshop bridge did not return valid canvas/layout metadata.');
    if (!spineData || !Array.isArray(spineData.bones) || !Array.isArray(spineData.slots) || !spineData.skins) {
      throw new Error('PhotoshopToSpine output failed the Spine JSON structure check.');
    }
    if (spineData.skeleton) { spineData.skeleton.images='images/'; spineData.skeleton.width=bridgeMeta.canvasWidth; spineData.skeleton.height=bridgeMeta.canvasHeight; }
    spineData.PhotoshopToSpine={...(spineData.PhotoshopToSpine||{}),...bridgeMeta};
    fs.writeFileSync(jsonPath,JSON.stringify(spineData,null,2),{mode:0o600});
    const report = {
      schema:'symbiotyc.sa.imac-conversion.v1',jobId:id,sourceFileName:fileName,
      sourceSha256:crypto.createHash('sha256').update(bytes).digest('hex'),
      converter:'PhotoshopToSpine JSX on local iMac',jsonFile:path.basename(jsonPath),
      attachmentCount:fs.readdirSync(path.join(jobDir,'images')).filter(n=>n.toLowerCase().endsWith('.png')&&n.toLowerCase()!=='template.png').length,
      activeAttachmentCount:spineData.slots.filter(slot=>!!slot.attachment).length,
      defaultAttachmentCount:Object.values(spineData.skins?.default||{}).reduce((count,attachments)=>count+Object.keys(attachments||{}).length,0),
      templateIncluded:fs.existsSync(templatePath),canvas:{width:bridgeMeta.canvasWidth,height:bridgeMeta.canvasHeight},layoutCenter:{x:bridgeMeta.layoutCenterX,y:bridgeMeta.layoutCenterY},
      createdAt:new Date().toISOString()
    };
    fs.writeFileSync(path.join(jobDir,'conversion-manifest.json'),JSON.stringify(report,null,2),{mode:0o600});
    const zipPath = path.join(jobDir,'result.zip');
    await run('/usr/bin/zip',['-qr',zipPath,'source.'+path.extname(sourcePath).slice(1).toLowerCase(),path.basename(jsonPath),'bridge-meta.json','images','conversion-manifest.json'],{cwd:jobDir});
    const stat=fs.statSync(zipPath);
    res.writeHead(200,{'content-type':'application/zip','content-length':stat.size,
      'content-disposition':'attachment; filename="imac-photoshop-conversion.zip"',
      'x-sa-job-id':id,'x-sa-source-sha256':report.sourceSha256,
      'access-control-allow-origin':ORIGIN,'vary':'Origin','cache-control':'no-store'});
    fs.createReadStream(zipPath).pipe(res);
  } catch (error) {
    send(res,error.status||500,{error:{code:'IMAC_CONVERSION_FAILED',
      message:String(error.message||error).slice(0,1000)}});
  } finally {
    active=false;
  }
}
const server=http.createServer(async(req,res)=>{
  if (!cors(req,res)) return send(res,403,{error:{code:'ORIGIN_DENIED',message:'Origin is not allowed.'}});
  if (req.method==='OPTIONS') {res.writeHead(204);return res.end();}
  if (req.method==='GET'&&req.url==='/v1/health') return send(res,200,{status:'ready',converter:'PhotoshopToSpine JSX',editor:'Adobe Photoshop 2025'});
  if (req.method==='GET'&&req.url==='/v1/pair') return send(res,200,{token});
  if (req.method==='POST'&&req.url==='/v1/convert') {
    if (req.headers.authorization!=='Bearer '+token) return send(res,401,{error:{code:'UNAUTHORIZED',message:'Pair this browser session first.'}});
    return convert(req,res);
  }
  return send(res,404,{error:{code:'NOT_FOUND',message:'Route not found.'}});
});
server.listen(PORT,HOST,()=>process.stdout.write('SA iMac Photoshop bridge listening on '+HOST+':'+PORT+'\n'));
