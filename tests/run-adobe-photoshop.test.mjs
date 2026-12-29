import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';

import { downloadPsdSource, isPublicIpAddress, validateRedirectUrl } from '../scripts/download-psd-source.mjs';

import {
  buildExecuteRequest,
  runAdobePhotoshop,
  validateSourceUrl,
  validateStatusUrl
} from '../scripts/run-adobe-photoshop.mjs';

test('accepts only public HTTPS PSD source URLs', () => {
  assert.equal(validateSourceUrl('https://files.catbox.moe/example.psd'), 'https://files.catbox.moe/example.psd');
  assert.equal(validateSourceUrl('https://drive.google.com/file/d/abcdefghijk123456789/view'), 'https://drive.google.com/file/d/abcdefghijk123456789/view');
  assert.throws(() => validateSourceUrl('http://files.catbox.moe/example.psd'), /public HTTPS/i);
  assert.throws(() => validateSourceUrl('https://127.0.0.1/private.psd'), /private network/i);
  assert.throws(() => validateSourceUrl('https://172.16.0.1/private.psd'), /private network/i);
  assert.throws(() => validateSourceUrl('https://169.254.169.254/latest/meta-data.psd'), /private network/i);
  assert.throws(() => validateSourceUrl('https://100.64.0.1/private.psd'), /private network/i);
  assert.throws(() => validateSourceUrl('https://[fd00::1]/private.psd'), /private network/i);
  assert.throws(() => validateSourceUrl('https://localhost./private.psd'), /private network/i);
  assert.throws(() => validateSourceUrl('https://example.com/not-a-psd.png'), /unsupported/i);
});

test('accepts only one-hour tokenized private Worker URLs as a PSD source', () => {
  const url = 'https://spine-psd-converter.spine-animator-f8692224.workers.dev/internal/adobe-source/' + 'A'.repeat(43);
  assert.equal(validateSourceUrl(url), url);
  assert.throws(() => validateSourceUrl('https://spine-psd-converter.spine-animator-f8692224.workers.dev/internal/adobe-source/not-a-token'), /unsupported/i);
  assert.throws(() => validateSourceUrl('https://evil.example/internal/adobe-source/' + 'A'.repeat(43)), /unsupported/i);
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


test('rejects private and reserved IPv4/IPv6 destinations after DNS resolution', () => {
  for (const address of [
    '0.0.0.1', '10.0.0.1', '100.64.0.1', '127.0.0.1', '169.254.169.254',
    '172.16.0.1', '192.0.2.1', '192.168.1.1', '198.18.0.1', '198.51.100.1',
    '203.0.113.1', '224.0.0.1', '::', '::1', 'fc00::1', 'fe80::1',
    'ff02::1', '2001:db8::1', '::ffff:127.0.0.1'
  ]) assert.equal(isPublicIpAddress(address), false, address);
  assert.equal(isPublicIpAddress('8.8.8.8'), true);
  assert.equal(isPublicIpAddress('2606:4700:4700::1111'), true);
});

test('validates each HTTPS redirect and rejects private targets before connecting', () => {
  assert.equal(
    validateRedirectUrl('https://drive.usercontent.google.com/download?id=abcdefghijk'),
    'https://drive.usercontent.google.com/download?id=abcdefghijk'
  );
  assert.throws(() => validateRedirectUrl('http://cdn.example.test/source.psd'), /HTTPS/i);
  assert.throws(() => validateRedirectUrl('https://169.254.169.254/latest/meta-data'), /private|public/i);
  assert.throws(() => validateRedirectUrl('https://user:pass@cdn.example.test/source.psd'), /URL/i);
});

test('downloads a PSD through a validated public redirect and reports the immutable source hash', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'safe-psd-download-'));
  const outputPath = join(directory, 'source.bin');
  const psd = Buffer.alloc(26);
  psd.write('8BPS', 0, 'ascii');
  psd.writeUInt16BE(1, 4);
  const calls = [];
  const lookupImpl = async (hostname) => {
    calls.push({ lookup: hostname });
    return [{ address: '142.250.72.14', family: 4 }];
  };
  const requestImpl = (options, onResponse) => {
    const request = new EventEmitter();
    request.setTimeout = () => request;
    request.end = () => {
      calls.push({ request: options.hostname, pinnedLookup: options.lookup });
      queueMicrotask(() => {
        const index = calls.filter(item => item.request).length;
        const response = index === 1
          ? { status: 302, headers: { location: 'https://drive.usercontent.google.com/download?id=abcdefghijk' }, body: Buffer.alloc(0) }
          : { status: 200, headers: { 'content-length': String(psd.length) }, body: psd };
        const stream = Readable.from([response.body]);
        stream.statusCode = response.status;
        stream.headers = response.headers;
        onResponse(stream);
      });
    };
    request.destroy = error => { if (error) queueMicrotask(() => request.emit('error', error)); };
    return request;
  };
  try {
    const result = await downloadPsdSource({
      sourceUrl: 'https://drive.google.com/file/d/abcdefghijk/view',
      outputPath,
      lookupImpl,
      requestImpl
    });
    assert.equal(result.size, 26);
    assert.equal(result.fileName, 'source.psd');
    assert.match(result.sha256, /^[a-f0-9]{64}$/);
    assert.equal((await readFile(outputPath)).subarray(0, 4).toString('ascii'), '8BPS');
    assert.ok(calls.some(item => item.lookup === 'drive.google.com'));
    assert.ok(calls.some(item => item.lookup === 'drive.usercontent.google.com'));
    assert.equal(calls.filter(item => item.request).length, 2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('rejects a redirect to a link-local metadata address without making the second request', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'safe-psd-redirect-'));
  const calls = [];
  const requestImpl = (options, onResponse) => {
    const request = new EventEmitter();
    request.setTimeout = () => request;
    request.end = () => {
      calls.push(options.hostname);
      queueMicrotask(() => {
        const response = Readable.from([Buffer.alloc(0)]);
        response.statusCode = 302;
        response.headers = { location: 'https://169.254.169.254/latest/meta-data' };
        onResponse(response);
      });
    };
    request.destroy = error => { if (error) queueMicrotask(() => request.emit('error', error)); };
    return request;
  };
  try {
    await assert.rejects(downloadPsdSource({
      sourceUrl: 'https://files.example.test/source.psd',
      outputPath: join(directory, 'source.psd'),
      lookupImpl: async () => [{ address: '8.8.8.8', family: 4 }],
      requestImpl
    }), /private|public/i);
    assert.equal(calls.length, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('rejects a response that does not contain a PSD or PSB signature', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'safe-psd-invalid-'));
  const requestImpl = (options, onResponse) => {
    const request = new EventEmitter();
    request.setTimeout = () => request;
    request.end = () => {
      queueMicrotask(() => {
        const response = Readable.from([Buffer.from('not a PSD')]);
        response.statusCode = 200;
        response.headers = {};
        onResponse(response);
      });
    };
    request.destroy = error => { if (error) queueMicrotask(() => request.emit('error', error)); };
    return request;
  };
  try {
    await assert.rejects(downloadPsdSource({
      sourceUrl: 'https://files.example.test/source.psd',
      outputPath: join(directory, 'source.psd'),
      lookupImpl: async () => [{ address: '8.8.8.8', family: 4 }],
      requestImpl
    }), /PSD_SOURCE_INVALID/i);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('surfaces safe structured Adobe API errors for permission diagnostics', async () => {
  const fetchImpl = async (url) => {
    if (String(url).includes('/ims/token/v3'))
      return new Response(JSON.stringify({ access_token: 'a'.repeat(32) }), { status: 200 });
    return new Response(JSON.stringify({
      error_code: '403003',
      message: 'The application is not authorized for this API.'
    }), { status: 403 });
  };
  await assert.rejects(runAdobePhotoshop({
    sourceUrl: 'https://files.catbox.moe/example.psd',
    clientId: 'client-id',
    clientSecret: 'client-secret',
    uxpScript: 'symbiotyc.photoshop-uxp-export',
    outputDir: tmpdir(),
    fetchImpl
  }), /ADOBE_EXECUTE_HTTP_403: 403003/);
});
