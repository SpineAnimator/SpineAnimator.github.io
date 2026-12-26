import assert from 'node:assert/strict';
const playwrightModule = process.env.PLAYWRIGHT_MODULE || 'playwright';
const { chromium } = await import(playwrightModule);

const baseURL = process.env.SPINE_SITE_TEST_URL || 'http://127.0.0.1:8765/';
const workerBase = 'https://spine-psd-converter.spine-animator-f8692224.workers.dev';
const localOrigin = new URL(baseURL).origin;
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
const seen = { create: false, chunks: 0, complete: false, bytes: 0 };
await page.route(workerBase + '/**', async route => {
  const request = route.request();
  const url = new URL(request.url());
  const headers = {
    'access-control-allow-origin': localOrigin,
    'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
    'access-control-allow-headers': 'content-type,authorization',
    'cache-control': 'no-store'
  };
  if (request.method() === 'OPTIONS') {
    await route.fulfill({ status: 204, headers });
    return;
  }
  if (url.pathname === '/api/uploads' && request.method() === 'POST') {
    const body = request.postDataJSON();
    assert.equal(body.fileName, 'fixture.psd');
    assert.equal(body.size, 26);
    seen.create = true;
    await route.fulfill({
      status: 201, headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ uploadId: 'a'.repeat(32), chunkSize: 1024, partCount: 1 })
    });
    return;
  }
  if (url.pathname === '/api/uploads/' + 'a'.repeat(32) + '/0' && request.method() === 'PUT') {
    const bytes = request.postDataBuffer();
    seen.chunks++;
    seen.bytes = bytes?.length || 0;
    assert.equal(seen.bytes, 26);
    assert.equal(bytes.subarray(0, 4).toString('ascii'), '8BPS');
    await route.fulfill({ status: 204, headers });
    return;
  }
  if (url.pathname === '/api/uploads/' + 'a'.repeat(32) + '/complete' && request.method() === 'POST') {
    assert.deepEqual(request.postDataJSON().uploadedParts, [0]);
    seen.complete = true;
    await route.fulfill({
      status: 202, headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ jobId: 'b'.repeat(32), status: 'queued', pollAfterMs: 1000 })
    });
    return;
  }
  if (url.pathname === '/api/jobs/' + 'b'.repeat(32) && request.method() === 'GET') {
    await route.fulfill({
      status: 200, headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({
        jobId: 'b'.repeat(32), status: 'failed',
        error: { code: 'E2E_STOP', message: 'Direct file upload path verified.' }
      })
    });
    return;
  }
  await route.fulfill({
    status: 500, headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ error: { code: 'UNEXPECTED_E2E_REQUEST', message: url.pathname } })
  });
});

try {
  await page.goto(baseURL, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() =>
    typeof window.SpinePSD2JSONArchive?.importArchive === 'function',
    null,
    { timeout: 5000 }
  );
  await page.locator('#generate').waitFor({ state: 'visible' });
  const file = Buffer.concat([Buffer.from([0x38, 0x42, 0x50, 0x53, 0, 1]), Buffer.alloc(20)]);
  await page.locator('#source-file').setInputFiles({
    name: 'fixture.psd', mimeType: 'application/octet-stream', buffer: file
  });
  await page.locator('#prompt').fill('Create a gentle idle animation.');
  await page.locator('#generate').click();
  await page.waitForFunction(() =>
    document.querySelector('#status')?.textContent.includes('Direct file upload path verified.'),
    null,
    { timeout: 15000 }
  );
  assert.equal(seen.create, true, 'browser did not create a binary upload session');
  assert.equal(seen.chunks, 1, 'browser did not PUT the PSD bytes');
  assert.equal(seen.complete, true, 'browser did not complete the chunked upload');
  assert.equal(seen.bytes, 26, 'browser uploaded an incorrect PSD payload length');
  const statusText = await page.locator('#status').textContent();
  assert.ok(!statusText.includes('Paste a public HTTPS PSD/PSB URL'));
  console.log('CLOUD_PHOTOSHOP_DIRECT_PSD_UPLOAD_UI_PASS', seen);
} finally {
  await browser.close();
}
