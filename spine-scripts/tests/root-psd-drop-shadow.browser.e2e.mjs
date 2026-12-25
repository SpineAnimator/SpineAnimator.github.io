import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = resolve(process.cwd());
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
  await page.waitForFunction(() => !!window.SpineLayerEffects?.rasterizeLayerEffects && !!window.agPsd?.readPsd);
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


} finally {
  await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
