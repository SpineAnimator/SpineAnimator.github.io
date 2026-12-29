import { mkdir, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ADOBE_TOKEN_URL = 'https://ims-na1.adobelogin.com/ims/token/v3';
const ADOBE_API = 'https://photoshop-api.adobe.io';
const MAX_POLL_MS = 30 * 60 * 1000;

export function validateSourceUrl(value) {
  let url;
  try { url = new URL(String(value || '').trim()); }
  catch { throw new Error('SOURCE_URL_INVALID: enter a public HTTPS PSD/PSB URL.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash)
    throw new Error('SOURCE_URL_INVALID: only public HTTPS PSD/PSB URLs are accepted.');
  const host = url.hostname.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  const octets = host.split('.');
  const ipv4 = octets.length === 4 && octets.every(part => /^\d{1,3}$/.test(part))
    ? octets.map(Number) : null;
  const invalidIpv4 = ipv4 && ipv4.some(part => part > 255);
  const privateIpv4 = ipv4 && !invalidIpv4 && (
    ipv4[0] === 0 || ipv4[0] === 10 || ipv4[0] === 127 || ipv4[0] >= 224 ||
    (ipv4[0] === 169 && ipv4[1] === 254) ||
    (ipv4[0] === 172 && ipv4[1] >= 16 && ipv4[1] <= 31) ||
    (ipv4[0] === 192 && ipv4[1] === 168) ||
    (ipv4[0] === 100 && ipv4[1] >= 64 && ipv4[1] <= 127) ||
    (ipv4[0] === 198 && (ipv4[1] === 18 || ipv4[1] === 19))
  );
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
      host.includes(':') || invalidIpv4 || privateIpv4)
    throw new Error('SOURCE_URL_PRIVATE_HOST: private network addresses are not allowed.');
  const directPsd = /\.(?:psd|psb)$/i.test(url.pathname);
  const workerSource = host === 'spine-psd-converter.spine-animator-f8692224.workers.dev' &&
    /^\/internal\/adobe-source\/[A-Za-z0-9_-]{43}$/.test(url.pathname) &&
    url.search === '';
  const googleDrive = host === 'drive.google.com' &&
    (/^\/file\/d\/[A-Za-z0-9_-]{10,128}(?:\/(?:view|preview|edit))?\/?$/.test(url.pathname) ||
     ['/uc', '/open', '/download'].includes(url.pathname));
  const storageTo = host === 'storage.to' && /^\/[A-Za-z0-9]{4,64}$/.test(url.pathname);
  if (!directPsd && !workerSource && !googleDrive && !storageTo)
    throw new Error('SOURCE_URL_UNSUPPORTED: use a direct .psd/.psb, signed private Worker URL, Google Drive file or storage.to file link.');
  return url.href;
}

export function validateStatusUrl(value) {
  let url;
  try { url = new URL(value); }
  catch { throw new Error('ADOBE_STATUS_URL_INVALID'); }
  if (url.protocol !== 'https:' || url.hostname !== 'photoshop-api.adobe.io' ||
      !/^\/v2\/status\/[A-Za-z0-9-]+$/.test(url.pathname))
    throw new Error('ADOBE_STATUS_URL_UNTRUSTED');
  return url.href;
}

export function buildExecuteRequest(sourceUrl, uxpScript) {
  return {
    image: { source: { url: sourceUrl } },
    options: {
      uxp: {
        source: {
          content: uxpScript,
          contentType: 'application/javascript'
        }
      }
    },
    outputs: [
      { mediaType: 'application/json', destination: { validityPeriod: 3600 }, scriptOutputPattern: 'metadata.json' },
      { mediaType: 'image/png', destination: { validityPeriod: 3600 }, scriptOutputPattern: 'composite.png' },
      { mediaType: 'image/png', destination: { validityPeriod: 3600 }, scriptOutputPattern: 'layer-*.png' }
    ]
  };
}

function outputFilename(output, response) {
  const direct = output.fileName || output.filename || output.name ||
    output.destination?.fileName || output.destination?.filename;
  if (direct) return basename(String(direct));
  const disposition = response.headers.get('content-disposition') || '';
  const match = /filename\*?=(?:UTF-8''|")?([^";]+)/i.exec(disposition);
  if (match) {
    try { return basename(decodeURIComponent(match[1].replace(/^"|"$/g, ''))); }
    catch { return basename(match[1].replace(/^"|"$/g, '')); }
  }
  const href = output.destination?.url || output.url;
  if (href) {
    const name = basename(new URL(href).pathname);
    if (/^(?:metadata\.json|composite\.png|layer-\d{4}\.png)$/i.test(name)) return name;
  }
  throw new Error('ADOBE_OUTPUT_FILENAME_MISSING: Adobe status did not identify a UXP output filename.');
}

async function requestJson(url, init, fetchImpl, stage) {
  const response = await fetchImpl(url, init);
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { /* preserve safe HTTP status below */ }
  if (!response.ok) {
    const errors = Array.isArray(data.errors) ? data.errors.map(item => item.message || item.code).join('; ') : '';
    const detail = [data.error_code, data.code, data.message, data.detail, data.title, data.error]
      .filter(value => typeof value === 'string' && value.trim())
      .join('; ');
    const safeDetail = (errors || detail).replace(/[\\r\\n\\t]/g, ' ').slice(0, 400);
    throw new Error(stage + '_HTTP_' + response.status + (safeDetail ? ': ' + safeDetail : ''));
  }
  return data;
}

async function getAccessToken(clientId, clientSecret, fetchImpl) {
  const form = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: clientSecret,
    scope: 'openid,AdobeID,read_organizations'
  });
  const token = await requestJson(ADOBE_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form
  }, fetchImpl, 'ADOBE_OAUTH');
  if (typeof token.access_token !== 'string' || token.access_token.length < 20)
    throw new Error('ADOBE_OAUTH_TOKEN_MISSING');
  return token.access_token;
}

export async function runAdobePhotoshop({
  sourceUrl, clientId, clientSecret, uxpScript, outputDir,
  fetchImpl = fetch, pollIntervalMs = 5000, maxPollMs = MAX_POLL_MS
}) {
  const safeSourceUrl = validateSourceUrl(sourceUrl);
  if (!clientId || !clientSecret) throw new Error('ADOBE_CREDENTIALS_MISSING');
  if (!uxpScript || !uxpScript.includes('symbiotyc.photoshop-uxp-export'))
    throw new Error('UXP_EXPORTER_SOURCE_MISSING');
  const token = await getAccessToken(clientId, clientSecret, fetchImpl);
  const headers = {
    authorization: 'Bearer ' + token,
    'x-api-key': clientId,
    'content-type': 'application/json',
    accept: 'application/json'
  };
  const submitted = await requestJson(ADOBE_API + '/v2/execute-actions', {
    method: 'POST', headers, body: JSON.stringify(buildExecuteRequest(safeSourceUrl, uxpScript))
  }, fetchImpl, 'ADOBE_EXECUTE');
  if (!submitted.jobId) throw new Error('ADOBE_JOB_ID_MISSING');
  const statusUrl = validateStatusUrl(submitted.statusUrl ||
    (ADOBE_API + '/v2/status/' + encodeURIComponent(submitted.jobId)));
  const deadline = Date.now() + maxPollMs;
  let status;
  while (Date.now() < deadline) {
    status = await requestJson(statusUrl, {
      method: 'GET', headers: { authorization: 'Bearer ' + token, 'x-api-key': clientId, accept: 'application/json' }
    }, fetchImpl, 'ADOBE_STATUS');
    if (status.status === 'succeeded') break;
    if (status.status === 'failed') {
      const detail = Array.isArray(status.errors) ? status.errors.map(item => item.message || item.code).join('; ') : '';
      throw new Error('ADOBE_JOB_FAILED' + (detail ? ': ' + detail.slice(0, 500) : ''));
    }
    if (!['pending', 'running', 'queued', undefined].includes(status.status))
      throw new Error('ADOBE_JOB_STATE_UNEXPECTED: ' + String(status.status));
    await new Promise(resolvePromise => setTimeout(resolvePromise, pollIntervalMs));
  }
  if (status?.status !== 'succeeded') throw new Error('ADOBE_JOB_TIMEOUT');

  const outputs = Array.isArray(status.outputs) ? status.outputs : [];
  if (outputs.length < 3) throw new Error('ADOBE_OUTPUTS_INCOMPLETE');
  const directory = resolve(outputDir);
  await mkdir(directory, { recursive: true });
  const written = new Set();
  for (const output of outputs) {
    if (output.status && output.status !== 'succeeded')
      throw new Error('ADOBE_OUTPUT_FAILED: ' + String(output.status));
    const href = output.destination?.url || output.url;
    if (typeof href !== 'string') throw new Error('ADOBE_OUTPUT_URL_MISSING');
    const url = new URL(href);
    if (url.protocol !== 'https:') throw new Error('ADOBE_OUTPUT_URL_UNTRUSTED');
    const response = await fetchImpl(url.href, { method: 'GET', redirect: 'follow' });
    if (!response.ok) throw new Error('ADOBE_OUTPUT_DOWNLOAD_HTTP_' + response.status);
    const filename = outputFilename(output, response);
    if (!/^(?:metadata\.json|composite\.png|layer-\d{4}\.png)$/i.test(filename))
      throw new Error('ADOBE_OUTPUT_FILENAME_UNEXPECTED: ' + filename);
    if (written.has(filename)) throw new Error('ADOBE_OUTPUT_DUPLICATE: ' + filename);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.byteLength) throw new Error('ADOBE_OUTPUT_EMPTY: ' + filename);
    await writeFile(resolve(directory, filename), bytes);
    written.add(filename);
  }
  if (!written.has('metadata.json') || !written.has('composite.png') ||
      !Array.from(written).some(name => /^layer-\d{4}\.png$/i.test(name)))
    throw new Error('ADOBE_OUTPUT_SET_INCOMPLETE');
  return { jobId: submitted.jobId, status: status.status, outputDir: directory, files: [...written] };
}

async function main() {
  const args = process.argv.slice(2);
  const value = (name) => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const sourceUrl = value('--source-url') || process.env.PSD_SOURCE_URL;
  const outputDir = value('--output-dir') || process.env.PSD_OUTPUT_DIR;
  const uxpPath = value('--uxp-script') || 'photoshop/psd-to-spine-exporter.psjs';
  if (!sourceUrl || !outputDir) throw new Error('Usage: run-adobe-photoshop.mjs --source-url URL --output-dir DIR');
  const { readFile } = await import('node:fs/promises');
  const uxpScript = await readFile(resolve(uxpPath), 'utf8');
  const result = await runAdobePhotoshop({
    sourceUrl,
    outputDir,
    uxpScript,
    clientId: process.env.ADOBE_CLIENT_ID,
    clientSecret: process.env.ADOBE_CLIENT_SECRET
  });
  console.log(JSON.stringify(result));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(error => {
    console.error('PHOTOSHOP_API_CONVERSION_FAILED:', String(error && error.message || error));
    process.exitCode = 1;
  });
}
