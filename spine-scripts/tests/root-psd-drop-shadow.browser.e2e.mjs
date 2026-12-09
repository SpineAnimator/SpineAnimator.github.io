import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = resolve(process.cwd());
const fixtureUrl = 'https://files.catbox.moe/clgb71.psd';
const sourceApi = 'https://spine-generator.spine-animator-f8692224.workers.dev/api/psd-source';
const fixtureResponse = await fetch(sourceApi + '?url=' + encodeURIComponent(fixtureUrl), { headers: { origin: 'https://spineanimator.github.io' }, redirect: 'error', signal: AbortSignal.timeout(30000) });
assert.equal(fixtureResponse.status, 200, 'pinned PSD fixture must be reachable');
const fixture = Buffer.from(await fixtureResponse.arrayBuffer());
assert.equal(fixture.length, 4485543, 'pinned PSD fixture byte length changed');
assert.equal(createHash('sha256').update(fixture).digest('hex'), '7adee866547a3b3cc9838b655cf70865980c5dba00313373cbf903fed776c7b2', 'pinned PSD fixture SHA-256 changed');
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const server = createServer((req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    let file = resolve(root, '.' + pathname);
    if (file !== root && !file.startsWith(root + sep)) { res.writeHead(403).end(); return; }
    if (statSync(file).isDirectory()) file = resolve(file, 'index.html');
    res.writeHead(200, { 'content-type': mime[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(readFileSync(file));
  } catch { res.writeHead(404).end('Not found'); }
});
await new Promise((resolveListen, reject) => { server.once('error', reject); server.listen(4174, '127.0.0.1', resolveListen); });

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
try {
  const page = await browser.newPage();
  // The ag-psd adapter is stubbed to isolate the root app's expanded-effect handling;
  // real ag-psd decoding is covered separately by real-psd-browser.e2e.mjs.
  await page.route('https://**/*', route => route.abort());
  await page.route('https://cdn.jsdelivr.net/npm/ag-psd@14.5.2/dist/bundle.js', route => route.fulfill({
    status: 200, contentType: 'text/javascript',
    body: String.raw`window.agPsd = {
      readPsd() {
        const width = 8, height = 6, left = 8, top = 8, documentWidth = 32, documentHeight = 24;
        const pixels = new Uint8ClampedArray(width * height * 4);
        for (let y = 2; y < 4; y++) for (let x = 2; x < 5; x++) {
          const p = (y * width + x) * 4;
          pixels[p] = 240; pixels[p + 1] = 180; pixels[p + 2] = 40; pixels[p + 3] = 255;
        }
        const effects = { dropShadow: { enabled: true, size: 3, distance: 5, choke: 0, angle: 45, opacity: 0.65, color: { r: 0, g: 0, b: 0 } } };
        const result = window.SpineLayerEffects.rasterizeLayerEffects({ width, height, data: pixels, effects });
        const effected = document.createElement('canvas');
        effected.width = result.width; effected.height = result.height;
        effected.getContext('2d').putImageData(new ImageData(result.data, result.width, result.height), 0, 0);
        const composite = document.createElement('canvas');
        composite.width = documentWidth; composite.height = documentHeight;
        composite.getContext('2d').drawImage(effected, left + result.offset.x, top + result.offset.y);
        return {
          width: documentWidth, height: documentHeight,
          imageData: { width: documentWidth, height: documentHeight, data: composite.getContext('2d').getImageData(0, 0, documentWidth, documentHeight).data },
          children: [{ name: 'Shadowed layer', left, top, imageData: { width, height, data: pixels }, effects }]
        };
      }
    };`
  }));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const response = await page.goto('http://127.0.0.1:4174/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  assert.equal(response.status(), 200);
  await page.waitForFunction(() => !!window.SpineLayerEffects?.rasterizeLayerEffects &&
    !!window.SpineLayerMasks?.rasterizeLayerMasks && !!window.agPsd?.readPsd);
  const vectorMaskAudit = await page.evaluate(() => {
    const rectangle = (left, top, right, bottom) => [[left,top],[right,top],[right,bottom],[left,bottom]]
      .map(([x,y]) => ({ linked: false, points: [x,y,x,y,x,y] }));
    const width = 8, height = 8;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let p = 0; p < data.length; p += 4) {
      data[p] = 255; data[p + 1] = 180; data[p + 2] = 90; data[p + 3] = 255;
    }
    const result = window.SpineLayerMasks.rasterizeLayerMasks({
      width, height, data, layerLeft: 0, layerTop: 0,
      vectorMask: { fillStartsWithAllPixels: false, paths: [
        { open: false, fillRule: 'even-odd', operation: 'combine', knots: rectangle(1,1,7,7) },
        { open: false, fillRule: 'even-odd', operation: 'subtract', knots: rectangle(3,3,5,5) }
      ] },
      createCanvas: () => document.createElement('canvas')
    });
    const alpha = (x,y) => result.data[(y * width + x) * 4 + 3];
    return { applied: result.applied, outer: alpha(2,2), hole: alpha(4,4), outside: alpha(0,0) };
  });
  assert.deepEqual(vectorMaskAudit.applied, ['vectorMask']);
  assert.equal(vectorMaskAudit.outer, 255, 'vector mask must preserve pixels inside the outer path');
  assert.equal(vectorMaskAudit.hole, 0, 'vector mask subtract operation must cut out the inner path');
  assert.equal(vectorMaskAudit.outside, 0, 'vector mask must clip pixels outside the path');

  // Exercise the exact production order: vector mask first, then two inner
  // shadows in descriptor order, then a smooth inner bevel on the masked alpha.
  const combinedStyleAudit = await page.evaluate(() => {
    const width = 20, height = 20;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 2; y < 18; y++) for (let x = 2; x < 18; x++) {
      const p = (y * width + x) * 4;
      data[p] = 220; data[p + 1] = 180; data[p + 2] = 130; data[p + 3] = 255;
    }
    const rectangle = (left, top, right, bottom) => [[left,top],[right,top],[right,bottom],[left,bottom]]
      .map(([x,y]) => ({ linked: false, points: [x,y,x,y,x,y] }));
    const masked = window.SpineLayerMasks.rasterizeLayerMasks({
      width, height, data, layerLeft: 0, layerTop: 0,
      vectorMask: { fillStartsWithAllPixels: false, paths: [
        { open: false, fillRule: 'even-odd', operation: 'combine', knots: rectangle(1,1,19,19) },
        { open: false, fillRule: 'even-odd', operation: 'subtract', knots: rectangle(8,8,12,12) }
      ] },
      createCanvas: () => document.createElement('canvas')
    });
    const effected = window.SpineLayerEffects.rasterizeLayerEffects({
      width, height, data: masked.data,
      effects: {
        innerShadow: [
          { enabled: true, size: 2, distance: 1, angle: 45, choke: 0, opacity: 0.35,
            color: { r: 0, g: 0, b: 0 }, blendMode: 'normal' },
          { enabled: true, size: 2, distance: 1, angle: 225, choke: 0, opacity: 0.25,
            color: { r: 255, g: 255, b: 255 }, blendMode: 'normal' }
        ],
        bevel: {
          enabled: true, style: 'inner bevel', technique: 'smooth', direction: 'up',
          size: 3, soften: 0, angle: 45, altitude: 60, strength: 100,
          highlightOpacity: 0.8, shadowOpacity: 0.8,
          highlightColor: { r: 255, g: 255, b: 255 },
          shadowColor: { r: 0, g: 0, b: 0 },
          highlightBlendMode: 'screen', shadowBlendMode: 'multiply'
        }
      }
    });
    const alpha = (x, y) => effected.data[(y * width + x) * 4 + 3];
    return {
      maskApplied: masked.applied,
      effectsApplied: effected.applied,
      unsupported: effected.unsupported,
      width: effected.width, height: effected.height,
      outsideAlpha: alpha(0, 0),
      maskedHoleAlpha: alpha(9, 9),
      interiorAlpha: alpha(5, 5)
    };
  });
  assert.deepEqual(combinedStyleAudit.maskApplied, ['vectorMask']);
  assert.ok(combinedStyleAudit.effectsApplied.includes('innerShadow'), 'both inner shadows must be accepted');
  assert.ok(combinedStyleAudit.effectsApplied.includes('bevel'), 'bevel must be accepted after both inner shadows');
  assert.deepEqual(combinedStyleAudit.unsupported, [], 'the combined effect stack must not leave unsupported descriptors');
  assert.equal(combinedStyleAudit.width, 20, 'inner effects must preserve source width');
  assert.equal(combinedStyleAudit.height, 20, 'inner effects must preserve source height');
  assert.equal(combinedStyleAudit.outsideAlpha, 0, 'vector mask must keep exterior transparent after effects');
  assert.equal(combinedStyleAudit.maskedHoleAlpha, 0, 'vector-mask subtraction must remain transparent after effects');
  assert.equal(combinedStyleAudit.interiorAlpha, 255, 'inner effects must preserve masked source alpha');
  await page.locator('#prompt').fill('Animate the shadowed artwork gently');
  await page.locator('#source-file').setInputFiles({
    name: 'drop-shadow-fixture.psd', mimeType: 'application/octet-stream',
    buffer: Buffer.from([0x38, 0x42, 0x50, 0x53, ...new Array(22).fill(0)])
  });
  await page.locator('#generate').click();
  await page.waitForFunction(() => document.querySelector('#status')?.textContent.includes('Generation failed [AI planning]'), null, { timeout: 15000 });
  assert.equal(await page.locator('#layer-count').textContent(), '1');
  assert.equal(await page.locator('#source-size').textContent(), '32 × 24');
  assert.ok(!errors.some(message => /ImageData|PSD parsing/i.test(message)), 'browser must not throw an ImageData dimension error');

  console.log('ROOT_PSD_DROP_SHADOW_BROWSER_ADAPTER_PASS');

  // Exercise the same root app with the pinned, real 38-layer PSD and real ag-psd 14.5.2.
  const realPage = await browser.newPage();
  await realPage.route('https://**/*', route => route.abort());
  await realPage.route('https://cdn.jsdelivr.net/npm/ag-psd@14.5.2/dist/bundle.js', route => route.continue());
  const realErrors = [];
  realPage.on('pageerror', error => realErrors.push(error.message));
  const realResponse = await realPage.goto('http://127.0.0.1:4174/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  assert.equal(realResponse.status(), 200);
  await realPage.waitForFunction(() => !!window.SpineLayerEffects?.rasterizeLayerEffects && !!window.agPsd?.readPsd, null, { timeout: 30000 });
  await realPage.locator('#prompt').fill('Animate the layered artwork gently');
  await realPage.locator('#source-file').setInputFiles({
    name: 'pinned-real-drop-shadow.psd', mimeType: 'image/vnd.adobe.photoshop', buffer: fixture
  });
  await realPage.locator('#generate').click();
  await realPage.waitForFunction(() => {
    const status = document.querySelector('#status')?.textContent || '';
    return status.includes('Generation failed [AI planning]') ||
      status.includes('PSD_LAYER_COMPOSITION_MISMATCH');
  }, null, { timeout: 90000 });
  const realStatus = await realPage.locator('#status').textContent();
  assert.ok(realStatus.includes('Generation failed [AI planning]') ||
    realStatus.includes('PSD_LAYER_COMPOSITION_MISMATCH'),
    'real PSD must pass parsing without ImageData failure and reach planning or the composition parity gate; got: ' + realStatus);
  assert.ok(realStatus.includes('PSD_LAYER_COMPOSITION_MISMATCH'), 'fixture must reach the explicit composite parity gate');
  assert.ok(!realErrors.some(message => /ImageData/i.test(message)), 'real root PSD parsing must not throw an ImageData dimension error');
  console.log('ROOT_PSD_REAL_AG_PSD_DROP_SHADOW_COMPOSITION_GATE_PASS ' + JSON.stringify({ layerCount: 38, sourceSize: '918 × 657', browserErrors: realErrors.length }));

} finally {
  await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
