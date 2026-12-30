(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SpinePSDConverterClient = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_API = 'https://spine-psd-converter.spine-animator-f8692224.workers.dev';
  const JOB_ID = /^[a-f0-9]{32}$/;
  const MAX_UPLOAD_BYTES = 90 * 1024 * 1024;

  function failure(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
  }

  function apiBase(value) {
    const raw = String(value || DEFAULT_API).trim();
    let url;
    try { url = new URL(raw); } catch { throw failure('API_URL_INVALID', 'Server PSD converter URL is invalid.'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
      throw failure('API_URL_INVALID', 'Server PSD converter must use a clean HTTPS URL.');
    return url.href.replace(/\/+$/, '');
  }

  async function requestWithTimeout(fetchImpl, url, init, options, label) {
    const opts = options || {};
    const timeoutMs = Number.isFinite(opts.requestTimeoutMs)
      ? Math.max(100, Math.min(120000, opts.requestTimeoutMs)) : 20000;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    let timer;
    const request = Promise.resolve().then(() => fetchImpl(url, {
      ...(init || {}),
      ...(controller ? { signal: controller.signal } : {})
    }));
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        if (controller) controller.abort();
        reject(failure('NETWORK_TIMEOUT', (label || 'Request') + ' timed out.'));
      }, timeoutMs);
    });
    try { return await Promise.race([request, timeout]); }
    finally { clearTimeout(timer); }
  }

  async function readJson(response, label) {
    let data;
    try { data = await response.json(); }
    catch { throw failure('INVALID_SERVER_RESPONSE', (label || 'Server') + ' returned invalid JSON.'); }
    return data;
  }

  async function checkHealth(options) {
    const opts = options || {};
    const base = apiBase(opts.apiBase);
    const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetchImpl) throw failure('FETCH_UNAVAILABLE', 'Browser fetch is unavailable.');
    const response = await requestWithTimeout(fetchImpl, base + '/health', {
      method: 'GET', cache: 'no-store'
    }, opts, 'PSD converter health check');
    if (!response.ok) throw failure('HEALTH_HTTP_' + response.status,
      'Server PSD converter health check failed (HTTP ' + response.status + ').');
    const health = await readJson(response, 'PSD converter health endpoint');
    if (health.service !== 'spine-psd-converter' || health.enabled !== true ||
        health.engine !== 'psd-tools' || health.compositing !== false || health.imageMagick !== false)
      throw failure('CONVERTER_NOT_READY',
        'Server is not running the direct psd-tools layer exporter.');
    return { service: health.service, enabled: health.enabled, engine: health.engine };
  }

  async function toArrayBuffer(value) {
    if (value && typeof value.arrayBuffer === 'function') return value.arrayBuffer();
    if (value instanceof ArrayBuffer) return value;
    if (ArrayBuffer.isView(value))
      return value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
    throw failure('UPLOAD_CHUNK_INVALID', 'Browser could not read the selected PSD/PSB chunk.');
  }

  async function handoffJob(jobId, bytes, options) {
    const opts = options || {};
    if (!JOB_ID.test(String(jobId || ""))) throw failure("JOB_ID_INVALID", "SA Agent handoff job ID is invalid.");
    const fetchImpl = opts.fetchImpl || (typeof fetch === "function" ? fetch : null);
    if (!fetchImpl) throw failure("FETCH_UNAVAILABLE", "Browser fetch is unavailable.");
    const base = apiBase(opts.apiBase);
    const data = bytes instanceof ArrayBuffer ? bytes : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
    const sha256 = Array.from(digest, value => value.toString(16).padStart(2, "0")).join("");
    const response = await requestWithTimeout(fetchImpl, base + "/api/jobs/" + encodeURIComponent(jobId) + "/handoff", {
      method: "POST", cache: "no-store"
    }, opts, "SA Agent ZIP handoff");
    if (!response.ok) {
      let detail = "";
      try { const body = await response.json(); detail = body.error?.message || body.error?.code || ""; } catch {}
      throw failure("SA_AGENT_HANDOFF_HTTP_" + response.status,
        "SA Agent did not accept the ZIP (HTTP " + response.status + ")" + (detail ? ": " + detail : "."));
    }
    const receipt = await readJson(response, "SA Agent handoff");
    if (!receipt || receipt.schema !== "symbiotyc.sa.zip-handoff.v1" || receipt.status !== "accepted" ||
        receipt.sourceJobId !== jobId || receipt.sha256 !== sha256 || receipt.bytes !== data.byteLength ||
        typeof receipt.receiptId !== "string" || !receipt.receiptId)
      throw failure("SA_AGENT_RECEIPT_INVALID", "SA Agent receipt does not match the downloaded ZIP.");
    return receipt;
  }

  async function uploadFile(file, options) {
    const opts = options || {};
    if (!file || typeof file.name !== 'string' || !Number.isSafeInteger(file.size))
      throw failure('SOURCE_FILE_INVALID', 'Select a PSD or PSB file.');
    if (!/\.(?:psd|psb)$/i.test(file.name))
      throw failure('SOURCE_FILE_UNSUPPORTED', 'Only PSD and PSB files can be converted.');
    if (file.size < 26) throw failure('SOURCE_FILE_INVALID', 'The selected PSD/PSB file is too small.');
    if (file.size > MAX_UPLOAD_BYTES)
      throw failure('UPLOAD_TOO_LARGE', 'PSD/PSB files must be 90 MiB or smaller.');

    const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetchImpl) throw failure('FETCH_UNAVAILABLE', 'Browser fetch is unavailable.');
    const base = apiBase(opts.apiBase);
    const health = await checkHealth({ ...opts, apiBase: base, fetchImpl });
    if (typeof opts.onStage === 'function') opts.onStage('Checking the upload service…');

    const created = await requestWithTimeout(fetchImpl, base + '/api/uploads', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fileName: file.name, size: file.size })
    }, opts, 'Creating PSD upload');
    if (created.status !== 201 && created.status !== 202)
      throw failure('UPLOAD_CREATE_HTTP_' + created.status,
        'Could not start the server-side PSD upload (HTTP ' + created.status + ').');
    const upload = await readJson(created, 'PSD upload endpoint');
    if (!/^[a-f0-9]{32}$/.test(String(upload.uploadId || '')) ||
        !Number.isSafeInteger(upload.chunkSize) || upload.chunkSize < 1 ||
        !Number.isSafeInteger(upload.partCount) || upload.partCount < 1)
      throw failure('UPLOAD_RESPONSE_INVALID', 'Server returned invalid PSD upload parameters.');

    const uploadedParts = [];
    for (let index = 0; index < upload.partCount; index++) {
      const start = index * upload.chunkSize;
      const end = Math.min(file.size, start + upload.chunkSize);
      const bytes = new Uint8Array(await toArrayBuffer(file.slice(start, end)));
      if (index === 0 && String.fromCharCode(...bytes.subarray(0, 4)) !== '8BPS')
        throw failure('PSD_SIGNATURE_INVALID', 'Selected file is not a valid PSD/PSB file.');
      if (typeof opts.onStage === 'function')
        opts.onStage('Uploading chunk ' + (index + 1) + ' of ' + upload.partCount + '…');
      if (typeof opts.onUploadProgress === 'function')
        opts.onUploadProgress({ uploadedBytes: end, totalBytes: file.size, part: index + 1, parts: upload.partCount });
      const part = await requestWithTimeout(fetchImpl,
        base + '/api/uploads/' + encodeURIComponent(upload.uploadId) + '/' + index, {
          method: 'PUT',
          headers: { 'content-type': 'application/octet-stream' },
          body: bytes
        }, opts, 'Uploading PSD chunk ' + (index + 1));
      if (!part.ok) throw failure('UPLOAD_PART_HTTP_' + part.status,
        'PSD upload chunk ' + (index + 1) + ' failed (HTTP ' + part.status + ').');
      uploadedParts.push(index);
    }

    if (typeof opts.onStage === 'function') opts.onStage('Queueing server conversion…');
    const completed = await requestWithTimeout(fetchImpl,
      base + '/api/uploads/' + encodeURIComponent(upload.uploadId) + '/complete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ uploadedParts })
      }, opts, 'Completing PSD upload');
    if (completed.status !== 202 && completed.status !== 200)
      throw failure('UPLOAD_COMPLETE_HTTP_' + completed.status,
        'Server could not queue the PSD conversion (HTTP ' + completed.status + ').');
    const queued = await readJson(completed, 'PSD queue endpoint');
    if (!JOB_ID.test(String(queued.jobId || '')))
      throw failure('JOB_ID_INVALID', 'Server returned an invalid PSD conversion job ID.');

    if (typeof opts.onJobCreated === 'function')
      await opts.onJobCreated(queued.jobId, queued);
    if (typeof opts.onStage === 'function') opts.onStage('Converting PSD/PSB on the server…');
    const job = await pollJob(queued.jobId, { ...opts, apiBase: base, fetchImpl });
    if (typeof opts.onStage === 'function') opts.onStage('Downloading Spine package…');
    const resultUrl = base + '/api/jobs/' + encodeURIComponent(queued.jobId) + '/download';
    const bytes = await downloadJob(queued.jobId, { ...opts, apiBase: base, fetchImpl });
    let handoff;
    if (typeof opts.onStage === "function") opts.onStage("Sending verified ZIP to SA Agent…");
    try {
      handoff = await handoffJob(queued.jobId, bytes, { ...opts, apiBase: base, fetchImpl });
    } catch (error) {
      handoff = { status: "failed", code: error.code || "SA_AGENT_HANDOFF_FAILED", error: error.message || String(error) };
    }
    return { health, job, bytes, resultUrl, handoff };
  }

  async function pollJob(jobId, options) {
    const opts = options || {};
    if (!JOB_ID.test(String(jobId || ''))) throw failure('JOB_ID_INVALID', 'Server PSD converter job ID is invalid.');
    const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetchImpl) throw failure('FETCH_UNAVAILABLE', 'Browser fetch is unavailable.');
    const base = apiBase(opts.apiBase);
    const now = opts.now || Date.now;
    const sleep = opts.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
    const timeoutMs = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : 10 * 60 * 1000;
    const deadline = now() + timeoutMs;
    while (now() < deadline) {
      const response = await requestWithTimeout(fetchImpl,
        base + '/api/jobs/' + encodeURIComponent(jobId), {
          method: 'GET', cache: 'no-store'
        }, opts, 'Checking PSD conversion status');
      if (!response.ok) throw failure('JOB_STATUS_HTTP_' + response.status,
        'Could not read server PSD conversion status (HTTP ' + response.status + ').');
      const job = await readJson(response, 'PSD job status endpoint');
      if (job.status === 'succeeded') return job;
      if (job.status === 'failed') {
        const detail = job.error || {};
        throw failure(detail.code || 'PSD_CONVERSION_FAILED',
          detail.message || 'Server-side PSD conversion failed.');
      }
      if (!['queued', 'processing'].includes(job.status))
        throw failure('JOB_STATE_INVALID', 'Server PSD converter returned an unexpected job state.');
      if (typeof opts.onProgress === 'function') opts.onProgress(job);
      const delay = Math.max(3000, Math.min(15000, Number(job.pollAfterMs) || 5000));
      await sleep(Math.min(delay, Math.max(0, deadline - now())));
    }
    throw failure('JOB_TIMEOUT', 'Server did not finish PSD/PSB conversion within 10 minutes.');
  }

  async function downloadJob(jobId, options) {
    const opts = options || {};
    if (!JOB_ID.test(String(jobId || ''))) throw failure('JOB_ID_INVALID', 'Server PSD converter job ID is invalid.');
    const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetchImpl) throw failure('FETCH_UNAVAILABLE', 'Browser fetch is unavailable.');
    const base = apiBase(opts.apiBase);
    const now = opts.now || Date.now;
    const sleep = opts.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
    const retryWindowMs = Number.isFinite(opts.downloadRetryMs)
      ? Math.max(0, Math.min(30000, opts.downloadRetryMs)) : 30000;
    const retryDeadline = now() + retryWindowMs;
    let response;
    while (true) {
      response = await requestWithTimeout(fetchImpl,
        base + '/api/jobs/' + encodeURIComponent(jobId) + '/download', {
          method: 'GET', cache: 'no-store'
        }, opts, 'Downloading processed ZIP');
      if (response.status !== 409 || now() >= retryDeadline) break;
      await sleep(Math.min(1000, Math.max(1, retryDeadline - now())));
    }
    if (!response.ok) throw failure('PACKAGE_DOWNLOAD_HTTP_' + response.status,
      'Could not download the PSD-to-Spine package (HTTP ' + response.status + ').');
    const bytes = await response.arrayBuffer();
    const signature = new Uint8Array(bytes, 0, Math.min(4, bytes.byteLength));
    if (signature.length !== 4 || signature[0] !== 0x50 || signature[1] !== 0x4b ||
        signature[2] !== 0x03 || signature[3] !== 0x04)
      throw failure('PACKAGE_NOT_ZIP', 'Server PSD converter returned an invalid ZIP package.');
    return bytes;
  }

  return { DEFAULT_API, checkHealth, uploadFile, pollJob, downloadJob, handoffJob };
});
