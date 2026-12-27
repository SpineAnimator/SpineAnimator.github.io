import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
const playwrightModule = process.env.PLAYWRIGHT_MODULE || 'playwright';
const { chromium } = await import(playwrightModule);

const baseURL = process.env.SPINE_SITE_TEST_URL || 'http://127.0.0.1:8765/';
const bridgeBase = 'http://127.0.0.1:8766';
const planAPI = 'https://spine-plan-api.spine-animator-f8692224.workers.dev';
const localOrigin = new URL(baseURL).origin;
const token = 'a'.repeat(64);
const jobId = 'b'.repeat(32);
const psdBytes = Buffer.concat([Buffer.from('8BPS'), Buffer.alloc(22)]);
const sourceSha256 = createHash('sha256').update(psdBytes).digest('hex');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==', 'base64');

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeZip(entries) {
  const localParts = [], centralParts = [];
  let offset = 0;
  for (const [name, value] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name);
    const data = Buffer.from(value);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBytes, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

const sourceJson = {
  skeleton: { spine: '4.3.26', width: 1, height: 1 },
  bones: [{ name: 'root' }],
  slots: [{ name: 'pixel', bone: 'root', attachment: 'pixel', color: 'ffffffff' }],
  skins: { default: { pixel: { pixel: {
    type: 'region', path: 'pixel', x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, width: 1, height: 1
  } } } }
};
const bridgeMeta = {
  canvasWidth: 1, canvasHeight: 1, layoutCenterX: 0.5, layoutCenterY: 0.5
};
const conversionManifest = {
  sourceFileName: 'fixture.psd', sourceSha256,
  attachmentCount: 1, defaultAttachmentCount: 1, activeAttachmentCount: 1
};
const conversionZip = makeZip({
  'source.json': JSON.stringify(sourceJson),
  'bridge-meta.json': JSON.stringify(bridgeMeta),
  'conversion-manifest.json': JSON.stringify(conversionManifest),
  'images/pixel.png': png,
  'images/template.png': png
});

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
page.on('pageerror', error => console.error('BROWSER_PAGE_ERROR', error.stack || error.message));
page.on('console', entry => { if (entry.type() === 'error') console.error('BROWSER_CONSOLE_ERROR', entry.text()); });
page.on('requestfailed', request => console.error('BROWSER_REQUEST_FAILED', request.url(), request.failure()?.errorText || ''));
const seen = { pair: false, convert: false, bytes: 0, signature: '', sourceSha256: '' };
const corsHeaders = {
  'access-control-allow-origin': localOrigin,
  'access-control-allow-methods': 'GET,POST,OPTIONS',
  'access-control-allow-headers': 'authorization,content-type,x-file-name',
  'access-control-expose-headers': 'x-sa-job-id,x-sa-source-sha256',
  'cache-control': 'no-store'
};

try {
  await page.addInitScript(base => { window.SA_IMAC_BRIDGE_BASE = base; }, bridgeBase);
  await page.route(bridgeBase + '/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: corsHeaders });
      return;
    }
    if (url.pathname === '/v1/pair' && request.method() === 'GET') {
      seen.pair = true;
      await route.fulfill({
        status: 200, headers: { ...corsHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ token })
      });
      return;
    }
    if (url.pathname === '/v1/convert' && request.method() === 'POST') {
      const headers = request.headers();
      const bytes = request.postDataBuffer();
      seen.convert = true;
      seen.bytes = bytes?.length || 0;
      seen.signature = bytes?.subarray(0, 4).toString('ascii') || '';
      seen.sourceSha256 = sourceSha256;
      assert.equal(headers.authorization, 'Bearer ' + token);
      assert.equal(headers['x-file-name'], 'fixture.psd');
      assert.equal(seen.bytes, 26);
      assert.equal(seen.signature, '8BPS');
      await route.fulfill({
        status: 200,
        headers: {
          ...corsHeaders, 'content-type': 'application/zip',
          'x-sa-job-id': jobId, 'x-sa-source-sha256': sourceSha256
        },
        body: conversionZip
      });
      return;
    }
    await route.fulfill({
      status: 500, headers: { ...corsHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ error: { message: 'Unexpected local bridge request: ' + url.pathname } })
    });
  });
  await page.route(planAPI + '/**', route => route.fulfill({
    status: 503, headers: { 'access-control-allow-origin': localOrigin, 'content-type': 'application/json' },
    body: JSON.stringify({ error: { message: 'E2E_STOP_AFTER_LOCAL_CONVERSION' } })
  }));

  await page.goto(baseURL, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() =>
    typeof window.SpinePSD2JSONArchive?.importArchive === 'function' &&
    typeof window.SAImacBridge?.convert === 'function' &&
    window.SAImacBridge.DEFAULT_BASE === 'http://127.0.0.1:8766' &&
    typeof window.fflate?.unzipSync === 'function',
    null, { timeout: 10000 }
  );
  await page.locator('#generate').waitFor({ state: 'visible' });
  await page.locator('#source-file').setInputFiles({
    name: 'fixture.psd', mimeType: 'application/octet-stream', buffer: psdBytes
  });
  await page.locator('#prompt').fill('Create a gentle idle animation.');
  await page.locator('#generate').click();

  try {
    await page.waitForFunction(() => {
        const link = document.querySelector('#source-download');
      const count = document.querySelector('#layer-count');
      const mode = document.querySelector('#source-mode');
      return link && !link.hidden && count?.textContent === '1' &&
        mode?.textContent.includes('local Adobe Photoshop');
    }, null, { timeout: 15000 });
  } catch (error) {
    const diagnostics = {
      seen,
      status: await page.locator('#status').textContent().catch(() => ''),
      layerCount: await page.locator('#layer-count').textContent().catch(() => ''),
      sourceMode: await page.locator('#source-mode').textContent().catch(() => '')
    };
    console.error('LOCAL_IMAC_E2E_DIAGNOSTICS', diagnostics);
    throw error;
  }

  assert.equal(seen.pair, true, 'browser did not pair with the local iMac bridge');
  assert.equal(seen.convert, true, 'browser did not send the PSD to local Photoshop');
  assert.equal(seen.bytes, 26, 'browser uploaded an incorrect PSD payload length');
  assert.equal(seen.signature, '8BPS', 'browser changed the PSD signature');
  assert.equal(seen.sourceSha256, sourceSha256);
  assert.equal(await page.locator('#source-download').getAttribute('download'), 'imac-photoshop-source.zip');
  assert.match(await page.locator('#source-download').getAttribute('href') || '', /^blob:/,
    'the converted iMac source archive should be attached to the chat download link');
  console.log('LOCAL_IMAC_PHOTOSHOP_DIRECT_PSD_UPLOAD_UI_PASS', seen);
} finally {
  await browser.close();
}
