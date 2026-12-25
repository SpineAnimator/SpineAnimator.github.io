import { createHash, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { isIP } from 'node:net';
import { request as httpsRequest } from 'node:https';
import { dirname, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';

import { validateSourceUrl } from './run-adobe-photoshop.mjs';

const DEFAULT_MAX_BYTES = 512 * 1024 * 1024;
const DEFAULT_MAX_REDIRECTS = 5;
const DEFAULT_TIMEOUT_MS = 30_000;
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);

function ipv4IsPublic(address) {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some(value => !Number.isInteger(value) || value < 0 || value > 255))
    return false;
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 0) ||
      (a === 192 && b === 88 && c === 99) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113))
    return false;
  return true;
}

function ipv6Words(address) {
  let value = String(address).toLowerCase().split('%')[0];
  if (value.includes('.')) {
    const lastColon = value.lastIndexOf(':');
    const octets = value.slice(lastColon + 1).split('.').map(Number);
    if (octets.length !== 4 || octets.some(part => !Number.isInteger(part) || part < 0 || part > 255))
      return null;
    const high = ((octets[0] << 8) | octets[1]).toString(16);
    const low = ((octets[2] << 8) | octets[3]).toString(16);
    value = value.slice(0, lastColon + 1) + high + ':' + low;
  }
  const halves = value.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;
  const words = [...left, ...Array(missing).fill('0'), ...right].map(part => {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return NaN;
    return Number.parseInt(part, 16);
  });
  return words.length === 8 && words.every(Number.isFinite) ? words : null;
}

export function isPublicIpAddress(address) {
  const family = isIP(String(address || '').split('%')[0]);
  if (family === 4) return ipv4IsPublic(String(address).split('%')[0]);
  if (family !== 6) return false;
  const words = ipv6Words(address);
  if (!words) return false;
  if (words.every(value => value === 0) ||
      (words.slice(0, 7).every(value => value === 0) && words[7] === 1))
    return false;
  if ((words[0] & 0xfe00) === 0xfc00 || // Unique-local fc00::/7
      (words[0] & 0xffc0) === 0xfe80 || // Link-local fe80::/10
      (words[0] & 0xff00) === 0xff00 || // Multicast ff00::/8
      (words[0] === 0x2001 && words[1] === 0x0db8) || // Documentation 2001:db8::/32
      (words[0] === 0x2001 && words[1] === 0x0000) || // Teredo
      words[0] === 0x2002) // 6to4 can encode a non-public IPv4 target
    return false;
  if (words.slice(0, 5).every(value => value === 0) && words[5] === 0xffff) {
    const mapped = [
      words[6] >> 8, words[6] & 255, words[7] >> 8, words[7] & 255
    ].join('.');
    return ipv4IsPublic(mapped);
  }
  return true;
}

function normalizedHostname(hostname) {
  return String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

export function validateRedirectUrl(value) {
  let url;
  try { url = new URL(String(value || '')); }
  catch { throw new Error('SOURCE_REDIRECT_URL_INVALID'); }
  const host = normalizedHostname(url.hostname);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash ||
      !host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
      (isIP(host) && !isPublicIpAddress(host)))
    throw new Error('SOURCE_REDIRECT_URL_UNTRUSTED: only public HTTPS redirect targets are allowed.');
  return url.href;
}

async function resolvePinnedAddress(hostname, lookupImpl) {
  const host = normalizedHostname(hostname);
  const family = isIP(host);
  if (family) {
    if (!isPublicIpAddress(host))
      throw new Error('SOURCE_HOST_NOT_PUBLIC: private or reserved IP destinations are blocked.');
    return { address: host, family };
  }
  let records;
  try { records = await lookupImpl(host, { all: true, verbatim: true }); }
  catch { throw new Error('SOURCE_DNS_LOOKUP_FAILED: could not resolve the source host.'); }
  if (!Array.isArray(records) || !records.length ||
      records.some(record => !isPublicIpAddress(record.address)))
    throw new Error('SOURCE_HOST_NOT_PUBLIC: every DNS answer must be a public IP address.');
  return records.find(record => record.family === 4) || records[0];
}

async function requestSource(url, {
  lookupImpl, requestImpl, timeoutMs
}) {
  const host = normalizedHostname(url.hostname);
  const pinned = await resolvePinnedAddress(host, lookupImpl);
  return new Promise((resolveResponse, reject) => {
    const options = {
      protocol: 'https:',
      hostname: host,
      port: 443,
      method: 'GET',
      path: url.pathname + url.search,
      headers: {
        accept: 'application/octet-stream',
        'user-agent': 'SpineAnimator-PSD-Converter/1.0',
        host: url.host
      },
      lookup: (_hostname, _options, callback) => callback(null, pinned.address, pinned.family),
      ...(isIP(host) ? {} : { servername: host })
    };
    const request = requestImpl(options, resolveResponse);
    request.on('error', reject);
    if (typeof request.setTimeout === 'function')
      request.setTimeout(timeoutMs, () => request.destroy(new Error('SOURCE_DOWNLOAD_TIMEOUT')));
    request.end();
  });
}

export async function downloadPsdSource({
  sourceUrl,
  outputPath,
  maxBytes = DEFAULT_MAX_BYTES,
  maxRedirects = DEFAULT_MAX_REDIRECTS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  lookupImpl = lookup,
  requestImpl = httpsRequest
}) {
  const initialUrl = validateSourceUrl(sourceUrl);
  if (!outputPath) throw new Error('SOURCE_OUTPUT_PATH_MISSING');
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 26)
    throw new Error('SOURCE_MAX_BYTES_INVALID');

  let currentUrl = initialUrl;
  let response;
  for (let redirectCount = 0; ; redirectCount++) {
    const url = new URL(currentUrl);
    response = await requestSource(url, { lookupImpl, requestImpl, timeoutMs });
    if (!REDIRECT_STATUS.has(response.statusCode)) break;
    const location = response.headers?.location;
    response.destroy?.();
    if (!location) throw new Error('SOURCE_REDIRECT_LOCATION_MISSING');
    if (redirectCount >= maxRedirects) throw new Error('SOURCE_REDIRECT_LIMIT_EXCEEDED');
    currentUrl = validateRedirectUrl(new URL(location, url).href);
  }

  if (response.statusCode !== 200) {
    response.resume?.();
    throw new Error('SOURCE_DOWNLOAD_HTTP_' + String(response.statusCode || 'UNKNOWN'));
  }
  const declaredLength = Number(response.headers?.['content-length']);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    response.destroy?.();
    throw new Error('PSD_SOURCE_TOO_LARGE: source exceeds the 512 MB limit.');
  }

  const destination = resolve(outputPath);
  await mkdir(dirname(destination), { recursive: true });
  const temporary = destination + '.' + randomUUID() + '.part';
  const hash = createHash('sha256');
  let size = 0;
  let prefix = Buffer.alloc(0);
  const meter = new Transform({
    transform(chunk, encoding, callback) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding);
      size += bytes.length;
      if (size > maxBytes) {
        callback(new Error('PSD_SOURCE_TOO_LARGE: source exceeds the 512 MB limit.'));
        return;
      }
      if (prefix.length < 6)
        prefix = Buffer.concat([prefix, bytes.subarray(0, 6 - prefix.length)]);
      hash.update(bytes);
      callback(null, bytes);
    }
  });

  try {
    await pipeline(response, meter, createWriteStream(temporary, { flags: 'wx' }));
    if (size < 26 || prefix.subarray(0, 4).toString('ascii') !== '8BPS')
      throw new Error('PSD_SOURCE_INVALID: downloaded bytes are not a valid PSD/PSB file.');
    const version = prefix.readUInt16BE(4);
    if (![1, 2].includes(version))
      throw new Error('PSD_VERSION_UNSUPPORTED: only PSD v1 and PSB v2 are supported.');
    await rename(temporary, destination);
    return {
      size,
      sha256: hash.digest('hex'),
      version,
      fileName: version === 2 ? 'source.psb' : 'source.psd'
    };
  } catch (error) {
    response.destroy?.();
    await rm(temporary, { force: true });
    throw error;
  }
}

async function main() {
  const args = process.argv.slice(2);
  const value = name => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const sourceUrl = value('--source-url') || process.env.SOURCE_URL;
  const outputPath = value('--output') || process.env.SOURCE_OUTPUT_PATH;
  if (!sourceUrl || !outputPath)
    throw new Error('Usage: download-psd-source.mjs --source-url URL --output FILE');
  const result = await downloadPsdSource({ sourceUrl, outputPath });
  console.log(JSON.stringify(result));
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch(error => {
    console.error('PSD_SOURCE_DOWNLOAD_FAILED:', String(error && error.message || error));
    process.exitCode = 1;
  });
}
