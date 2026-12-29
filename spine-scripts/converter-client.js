(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.SpinePSDConverterClient = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_API = 'https://spine-psd-converter.spine-animator-f8692224.workers.dev';
  const JOB_ID = /^[a-f0-9]{32}$/;
  const DEFAULT_TIMEOUT_MS = 45 * 60 * 1000;
  const DEFAULT_REQUEST_TIMEOUT_MS = 15000;
  const UPLOAD_REQUEST_TIMEOUT_MS = 45000;

  function failure(code, message) {
    const error = new Error(message || code);
    error.code = code;
    return error;
  }

  function apiBase(value) {
    const base = String(value || DEFAULT_API).replace(/\/+$/, '');
    let url;
    try { url = new URL(base); }
    catch (_) { throw failure('API_BASE_INVALID', 'Cloud converter API URL is invalid.'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
      throw failure('API_BASE_INVALID', 'Cloud converter API must use a clean HTTPS origin.');
    return url.href.replace(/\/$/, '');
  }

  async function requestWithTimeout(fetchImpl, url, init, options, stage, timeoutMs) {
    const opts = options || {};
    const limit = Number.isFinite(timeoutMs) ? timeoutMs :
      (Number.isFinite(opts.requestTimeoutMs) ? Math.max(1, opts.requestTimeoutMs) : DEFAULT_REQUEST_TIMEOUT_MS);
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const requestInit = { ...(init || {}), ...(controller ? { signal: controller.signal } : {}) };
    let timer;
    try {
      return await Promise.race([
        fetchImpl(url, requestInit),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            controller?.abort();
            reject(failure('NETWORK_TIMEOUT', stage + ' did not respond within ' + Math.ceil(limit / 1000) + ' seconds. Check the connection and retry.'));
          }, limit);
        })
      ]);
    } catch (error) {
      if (error?.code) throw error;
      if (error?.name === 'AbortError') throw failure('NETWORK_ABORTED', stage + ' request was interrupted.');
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function responseJson(response, stage) {
    let data = {};
    try { data = await response.json(); }
    catch (_) {
      if (response.ok) throw failure(stage + '_INVALID_JSON', 'Server PSD converter returned invalid JSON.');
    }
    if (!response.ok) {
      const detail = data.error?.message || data.error?.code || data.message || '';
      throw failure(data.error?.code || stage + '_HTTP_' + response.status,
        stage + ' failed (HTTP ' + response.status + ')' + (detail ? ': ' + String(detail).slice(0, 300) : ''));
    }
    return data;
  }

  async function checkHealth(options) {
    const opts = options || {};
    const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetchImpl) throw failure('FETCH_UNAVAILABLE', 'Browser fetch is unavailable.');
    const base = apiBase(opts.apiBase);
    const response = await requestWithTimeout(fetchImpl, base + '/health', { method: 'GET', cache: 'no-store' }, opts, 'Service health check', Math.min(10000, opts.requestTimeoutMs || 10000));
    const health = await responseJson(response, 'SERVICE_HEALTH');
    if (health.service !== 'spine-psd-converter' || typeof health.enabled !== 'boolean')
      throw failure('SERVICE_HEALTH_INVALID', 'PSD extraction health response is incomplete.');
    return { service: health.service, enabled: health.enabled, engine: health.engine || null };
  }

  async function uploadFile(file, options) {
    const opts = options || {};
    const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetchImpl) throw failure('FETCH_UNAVAILABLE', 'Browser fetch is unavailable.');
    if (!file || typeof file.name !== 'string' || !/\.(?:psd|psb)$/i.test(file.name))
      throw failure('SOURCE_FILE_UNSUPPORTED', 'Choose a .psd or .psb file.');
    if (!Number.isSafeInteger(file.size) || file.size < 26 || file.size > 90 * 1024 * 1024)
      throw failure('SOURCE_FILE_SIZE_INVALID', 'PSD/PSB files must be between 26 bytes and 90 MiB.');
    const base = apiBase(opts.apiBase);
    if (typeof opts.onStage === 'function') opts.onStage('Checking the upload service…');
    const health = await checkHealth({ ...opts, fetchImpl });
    if (!health.enabled) throw failure('SERVICE_DISABLED', 'The PSD/PSB extraction service is disabled.');
    if (typeof opts.onStage === 'function') opts.onStage('Preparing secure upload…');
    const createdResponse = await requestWithTimeout(fetchImpl, base + '/api/uploads', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fileName: file.name, size: file.size }),
      cache: 'no-store'
    }, opts, 'Upload initialization');
    const upload = await responseJson(createdResponse, 'UPLOAD_CREATE');
    if (!/^[a-f0-9]{32}$/.test(String(upload.uploadId || '')) ||
        !Number.isInteger(upload.chunkSize) || upload.chunkSize < 1 ||
        !Number.isInteger(upload.partCount) || upload.partCount < 1)
      throw failure('UPLOAD_CREATE_INVALID', 'The upload service returned invalid chunk metadata.');
    const uploadedParts = [];
    for (let index = 0; index < upload.partCount; index++) {
      if (typeof opts.onStage === 'function') opts.onStage('Uploading chunk ' + (index + 1) + ' of ' + upload.partCount + '…');
      const start = index * upload.chunkSize;
      const chunk = file.slice(start, Math.min(file.size, start + upload.chunkSize));
      const response = await requestWithTimeout(fetchImpl, base + '/api/uploads/' + upload.uploadId + '/' + index, {
        method: 'PUT',
        headers: { 'content-type': 'application/octet-stream' },
        body: chunk,
        cache: 'no-store'
      }, opts, 'Uploading chunk ' + (index + 1) + ' of ' + upload.partCount, UPLOAD_REQUEST_TIMEOUT_MS);
      if (!response.ok) await responseJson(response, 'UPLOAD_PART_' + index);
      uploadedParts.push(index);
      if (typeof opts.onUploadProgress === 'function')
        opts.onUploadProgress({ uploadedBytes: Math.min(file.size, start + chunk.size), totalBytes: file.size, part: index + 1, partCount: upload.partCount });
    }
    if (typeof opts.onStage === 'function') opts.onStage('Starting automatic extraction…');
    const completedResponse = await requestWithTimeout(fetchImpl, base + '/api/uploads/' + upload.uploadId + '/complete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ uploadedParts }),
      cache: 'no-store'
    }, opts, 'Finalizing uploaded file');
    const createdJob = await responseJson(completedResponse, 'UPLOAD_COMPLETE');
    if (!JOB_ID.test(String(createdJob.jobId || '')) || createdJob.status !== 'queued')
      throw failure('UPLOAD_COMPLETE_INVALID', 'The server accepted the file but did not create a queued conversion job.');
    if (typeof opts.onProgress === 'function') opts.onProgress(createdJob);
    if (typeof opts.onStage === 'function') opts.onStage('Файл полностью загружен. Ожидается запуск GitHub runner (очередь проверяется каждые 5 минут)…');
    const completed = await pollJob(createdJob.jobId, { ...opts, fetchImpl });
    if (typeof opts.onStage === 'function') opts.onStage('Preparing ZIP download…');
    const bytes = await downloadJob(createdJob.jobId, { ...opts, fetchImpl });
    return { health, upload, job: completed, bytes };
  }

  async function pollJob(jobId, options) {
    const opts = options || {};
    if (!JOB_ID.test(String(jobId || ''))) throw failure('JOB_ID_INVALID', 'Server PSD converter job ID is invalid.');
    const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetchImpl) throw failure('FETCH_UNAVAILABLE', 'Browser fetch is unavailable.');
    const base = apiBase(opts.apiBase);
    const now = opts.now || Date.now;
    const sleep = opts.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
    const timeoutMs = Number.isFinite(opts.timeoutMs) ? Math.max(1000, opts.timeoutMs) : DEFAULT_TIMEOUT_MS;
    const deadline = now() + timeoutMs;
    while (now() < deadline) {
      const response = await requestWithTimeout(fetchImpl, base + '/api/jobs/' + encodeURIComponent(jobId), {
        method: 'GET', cache: 'no-store'
      }, opts, 'Checking conversion status');
      const job = await responseJson(response, 'JOB_STATUS');
      if (job.jobId !== jobId) throw failure('JOB_STATUS_MISMATCH', 'Server PSD converter returned a different job ID.');
      if (job.status === 'succeeded') return job;
      if (job.status === 'failed') {
        const code = job.error?.code || 'CONVERSION_FAILED';
        throw failure(code, job.error?.message || 'Server PSD converter conversion failed.');
      }
      if (!['queued', 'processing'].includes(job.status))
        throw failure('JOB_STATE_INVALID', 'Server PSD converter returned an unexpected job state.');
      if (typeof opts.onProgress === 'function') opts.onProgress(job);
      const delay = Math.max(3000, Math.min(15000, Number(job.pollAfterMs) || 5000));
      await sleep(Math.min(delay, Math.max(0, deadline - now())));
    }
    throw failure('JOB_TIMEOUT', 'GitHub runner did not finish the server-side PSD/PSB extraction within 10 minutes. The job remains queued or processing on the server.');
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
      response = await requestWithTimeout(fetchImpl, base + '/api/jobs/' + encodeURIComponent(jobId) + '/download', {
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

  return { health, job: completed, bytes };
  }

  return {
    DEFAULT_API,
    checkHealth,
    pollJob,
    downloadJob,
    uploadFile
  };
});
