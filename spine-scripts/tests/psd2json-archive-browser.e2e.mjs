import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { once } from 'node:events';
import { deflateRawSync, deflateSync } from 'node:zlib';
import { chromium } from 'playwright';

const root = new URL('../../', import.meta.url).pathname;
const PORT = 8765;

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const name = Buffer.from(type);
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  name.copy(chunk, 4); data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(Buffer.concat([name, data])), 8 + data.length);
  return chunk;
}
function makePng(r, g, b, a = 255) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.from([0, r, g, b, a]);
  return Buffer.concat([
    Buffer.from([137,80,78,71,13,10,26,10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}
function makeZip(entries) {
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, rawValue] of entries) {
    const nameBytes = Buffer.from(name);
    const raw = Buffer.from(rawValue);
    const packed = deflateRawSync(raw);
    const crc = crc32(raw);
    const local = Buffer.alloc(30 + nameBytes.length + packed.length);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26); nameBytes.copy(local, 30);
    packed.copy(local, 30 + nameBytes.length);
    const central = Buffer.alloc(46 + nameBytes.length);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(raw.length, 24); central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42); nameBytes.copy(central, 46);
    locals.push(local); centrals.push(central); offset += local.length;
  }
  const central = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

const metadata = {
  name: 'synthetic.psd',
  size: [1, 1],
  options: { flattenOpacity: true },
  layers: [{
    name: 'Group A', index: 0, set: true, blendMode: 'pass through',
    layers: [
      { name: 'Glow', index: 1, set: false, empty: false, bounds: [0,0,1,1], blendMode: 'normal', path: 'layers/glow-a.png' },
      { name: 'Glow', index: 2, set: false, empty: false, bounds: [0,0,1,1], blendMode: 'normal', path: 'layers/glow-b.png' }
    ]
  }]
};
const archive = makeZip([
  ['metadata.json', JSON.stringify(metadata)],
  ['layers_manifest.json', JSON.stringify({ source: 'synthetic.psd', format: 'PSD2JSON', compositionVerified: false, canvas: { width: 1, height: 1 }, layerCount: 2, layers: [{ name: 'Glow', index: 1, bounds: { x: 0, y: 0, width: 1, height: 1 } }, { name: 'Glow', index: 2, bounds: { x: 0, y: 0, width: 1, height: 1 } }] })],
  ['layers/glow-a.png', makePng(255, 20, 10)],
  ['layers/glow-b.png', makePng(10, 20, 255)]
]);

const scenarios = [{
  label: 'synthetic',
  archive,
  expectedLayers: 2,
  expectedDimensions: /1 × 1 px/,
  expectedNames: ['Glow', 'Glow']
}];
if (process.env.PSD2JSON_FIXTURE_ZIP) {
  scenarios.unshift({
    label: 'psd-tools-built public PSD',
    archive: readFileSync(process.env.PSD2JSON_FIXTURE_ZIP),
    expectedLayers: 3,
    expectedDimensions: /640 × 480 px/,
    expectedNames: ['Background', 'Navy Circle', 'Pine Bar']
  });
}

const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], {
  cwd: root, stdio: 'ignore'
});
let browser;
try {
  let ready = false;
  for (let i = 0; i < 50; i++) {
    try { const response = await fetch('http://127.0.0.1:' + PORT + '/spine-scripts/'); if (response.ok) { ready = true; break; } }
    catch (_) {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(ready, 'local Pages server must start');
  browser = await chromium.launch({headless: true});
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('http://127.0.0.1:' + PORT + '/spine-scripts/', {waitUntil: 'networkidle'});
  for (const scenario of scenarios) {
    await page.locator('#sourceFile').setInputFiles({
      name: scenario.label === 'synthetic' ? 'psd2json-export.zip' : 'psd-tools-built.zip',
      mimeType: 'application/zip',
      buffer: scenario.archive
    });
    await page.waitForFunction(
      expected => document.getElementById('leftStatus')?.textContent.includes('Imported ' + expected + ' raster layers'),
      scenario.expectedLayers,
      {timeout: 15000}
    );
    assert.match(await page.locator('#layerCount').textContent(), new RegExp(scenario.expectedLayers + ' raster'));
    assert.equal(await page.locator('#layerList .layer-item').count(), scenario.expectedLayers);
    assert.match(await page.locator('#previewDimensions').textContent(), scenario.expectedDimensions);
    assert.equal(await page.locator('#animate').isDisabled(), false);
    const names = await page.locator('#layerList .layer-name').allTextContents();
    assert.deepEqual(names, scenario.expectedNames, scenario.label + ': source layer names and order must be preserved');
    assert.deepEqual(pageErrors, [], scenario.label + ': browser page must not throw during ZIP import');
    await page.locator('#reset').click();
  }

  await page.locator('#reset').click();
  await page.locator('#sourceFile').setInputFiles({
    name: 'legacy-source.psd', mimeType: 'image/vnd.adobe.photoshop', buffer: Buffer.from('not a PSD')
  });
  await page.waitForFunction(() => document.getElementById('leftStatus')?.textContent.includes('Direct PSD/PSB input is disabled'));
  console.log(JSON.stringify({ok:true,scenarios:scenarios.map(item=>item.label),manifestSidecarAccepted:true,realConverterArchive:scenarios.some(item=>item.label!=='synthetic'),directPsdRejected:true}));
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
  await once(server, 'exit').catch(() => {});
}
