import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  buildExecuteRequest,
  runAdobePhotoshop,
  validateSourceUrl,
  validateStatusUrl
} from '../scripts/run-adobe-photoshop.mjs';

test('accepts only public HTTPS PSD source URLs', () => {
  assert.equal(validateSourceUrl('https://files.catbox.moe/example.psd'), 'https://files.catbox.moe/example.psd');
  assert.throws(() => validateSourceUrl('http://files.catbox.moe/example.psd'), /public HTTPS/i);
  assert.throws(() => validateSourceUrl('https://127.0.0.1/private.psd'), /private network/i);
  assert.throws(() => validateSourceUrl('https://172.16.0.1/private.psd'), /private network/i);
  assert.throws(() => validateSourceUrl('https://169.254.169.254/latest/meta-data.psd'), /private network/i);
  assert.throws(() => validateSourceUrl('https://100.64.0.1/private.psd'), /private network/i);
  assert.throws(() => validateSourceUrl('https://[fd00::1]/private.psd'), /private network/i);
  assert.throws(() => validateSourceUrl('https://localhost./private.psd'), /private network/i);
  assert.throws(() => validateSourceUrl('https://example.com/not-a-psd.png'), /unsupported/i);
});

test('only polls the official Photoshop API v2 job status endpoint', () => {
  assert.equal(validateStatusUrl('https://photoshop-api.adobe.io/v2/status/job-123'),
    'https://photoshop-api.adobe.io/v2/status/job-123');
  assert.throws(() => validateStatusUrl('https://evil.example/v2/status/job-123'), /untrusted/i);
});

test('builds the UXP execute-actions request with separate metadata and PNG outputs', () => {
  const request = buildExecuteRequest('https://files.catbox.moe/a.psd', 'const app = require("photoshop").app;');
  assert.equal(request.image.source.url, 'https://files.catbox.moe/a.psd');
  assert.equal(request.options.uxp.source.contentType, 'application/javascript');
  assert.equal(request.outputs.length, 3);
  assert.equal(request.outputs[2].scriptOutputPattern, 'layer-*.png');
});

test('runs OAuth, submits UXP, polls and downloads every Photoshop output', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'adobe-photoshop-'));
  const outputNames = ['metadata.json', 'composite.png', 'layer-0001.png'];
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET' });
    if (String(url).includes('/ims/token/v3')) {
      return new Response(JSON.stringify({ access_token: 'a'.repeat(32), expires_in: 3600 }), { status: 200 });
    }
    if (String(url).endsWith('/v2/execute-actions')) {
      return new Response(JSON.stringify({
        jobId: 'job-123',
        statusUrl: 'https://photoshop-api.adobe.io/v2/status/job-123'
      }), { status: 202 });
    }
    if (String(url).endsWith('/v2/status/job-123')) {
      return new Response(JSON.stringify({
        status: 'succeeded',
        outputs: outputNames.map((fileName) => ({
          status: 'succeeded',
          fileName,
          destination: { url: 'https://cdn.adobe.test/' + fileName }
        }))
      }), { status: 200 });
    }
    const fileName = new URL(String(url)).pathname.split('/').pop();
    return new Response(Buffer.from('output:' + fileName), { status: 200 });
  };

  try {
    const result = await runAdobePhotoshop({
      sourceUrl: 'https://files.catbox.moe/example.psd',
      clientId: 'client-id',
      clientSecret: 'client-secret',
      uxpScript: 'symbiotyc.photoshop-uxp-export',
      outputDir: directory,
      fetchImpl,
      pollIntervalMs: 0,
      maxPollMs: 1000
    });
    assert.equal(result.jobId, 'job-123');
    assert.equal(result.files.length, 3);
    assert.deepEqual((await readdir(directory)).sort(), outputNames.sort());
    assert.equal(String(await readFile(join(directory, 'metadata.json'))), 'output:metadata.json');
    assert.ok(calls.some(call => call.url.endsWith('/v2/execute-actions')));
    assert.ok(calls.some(call => call.url.endsWith('/v2/status/job-123')));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
