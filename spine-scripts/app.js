(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const client = window.SpinePSDConverterClient;
  const archive = window.SpinePSD2JSONArchive;
  const state = { busy: false, enabled: false, downloadUrl: null };

  function setStatus(message, kind) {
    const node = $('status');
    node.textContent = message;
    node.className = 'status' + (kind ? ' ' + kind : '');
  }

  function setService(kind, message) {
    const node = $('service-state');
    node.className = 'service-state ' + kind;
    $('service-label').textContent = message;
    state.enabled = kind === 'ready';
    $('convert').disabled = state.busy || !state.enabled;
  }

  function setBusy(busy) {
    state.busy = busy;
    $('progress').classList.toggle('active', busy);
    $('convert').disabled = busy || !state.enabled;
    $('reset').disabled = busy;
    $('convert').textContent = busy ? 'Converting…' : 'Convert to Spine package';
  }

  function clearDownload() {
    if (state.downloadUrl) URL.revokeObjectURL(state.downloadUrl);
    state.downloadUrl = null;
    $('download').removeAttribute('href');
    $('result-details').hidden = true;
    $('result-empty').hidden = false;
    $('result-state').textContent = 'WAITING';
  }

  function hex(bytes) {
    return Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, '0')).join('');
  }

  async function sha256(bytes) {
    if (!window.crypto?.subtle) throw new Error('Secure SHA-256 verification is unavailable in this browser.');
    return hex(await window.crypto.subtle.digest('SHA-256', bytes));
  }

  function verifyPackage(source, job, digest) {
    const parity = Number(source.manifest?.validation?.compositionParity);
    if (source.compositionVerified !== true || !Number.isFinite(parity) || parity < 0.95)
      throw new Error('The downloaded package did not pass the 95% Photoshop composition gate.');
    if (!Array.isArray(source.layers) || source.layers.length < 1 || source.layers.length > 250)
      throw new Error('The package contains an invalid visible-layer count.');
    if (!job.result || !/^[a-f0-9]{64}$/i.test(String(job.result.sha256 || '')) ||
        String(job.result.sha256).toLowerCase() !== digest)
      throw new Error('The ZIP SHA-256 does not match the Cloud Photoshop job receipt.');
    if (!Number.isInteger(job.result.layerCount) || job.result.layerCount !== source.layers.length)
      throw new Error('The ZIP layer count does not match the Cloud Photoshop job receipt.');
    if (!job.result.canvas || job.result.canvas.width !== source.width || job.result.canvas.height !== source.height)
      throw new Error('The ZIP canvas dimensions do not match the Cloud Photoshop job receipt.');
    if (!Number.isFinite(job.result.compositionParity) || job.result.compositionParity < 0.95)
      throw new Error('The Cloud Photoshop job receipt is below the 95% composition threshold.');
    if (!/^[a-f0-9]{64}$/i.test(String(source.manifest?.source?.sha256 || '')))
      throw new Error('The package manifest does not include the verified source PSD SHA-256.');
    return parity;
  }

  function showPackage(source, job, digest, parity, bytes) {
    clearDownload();
    state.downloadUrl = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
    $('download').href = state.downloadUrl;
    $('layer-count').textContent = String(source.layers.length);
    $('canvas-size').textContent = source.width + ' × ' + source.height;
    $('parity').textContent = (parity * 100).toFixed(2) + '%';
    $('source-name').textContent = source.sourceName || 'Photoshop PSD/PSB';
    $('package-sha').textContent = digest;
    $('job-id').textContent = job.jobId;
    $('result-empty').hidden = true;
    $('result-details').hidden = false;
    $('result-state').textContent = 'VERIFIED';
  }

  async function refreshService() {
    if (!client) {
      setService('offline', 'Converter client failed to load. Refresh the page.');
      return;
    }
    try {
      const health = await client.checkHealth();
      if (health.enabled) {
        setService('ready', 'Cloud Photoshop queue online · Adobe API enabled');
        setStatus('Service is ready. Enter a public PSD/PSB URL.', '');
      } else {
        setService('disabled', 'Cloud queue online · Adobe Photoshop API disabled');
        setStatus('The queue is deployed, but Adobe Photoshop API is disabled. The converter will unlock after Adobe API credentials are configured and the service is enabled.', 'error');
      }
    } catch (error) {
      setService('offline', 'Cloud Photoshop service is unavailable');
      setStatus(error.message || String(error), 'error');
    }
  }

  async function convert(event) {
    event.preventDefault();
    if (state.busy) return;
    if (!client || !archive?.importArchive) {
      setStatus('A required converter module failed to load. Refresh the page.', 'error');
      return;
    }
    clearDownload();
    let sourceUrl;
    try {
      sourceUrl = client.normalizeSourceUrl($('source-url').value);
      $('source-url').value = sourceUrl;
    } catch (error) {
      setStatus(error.message || String(error), 'error');
      return;
    }

    setBusy(true);
    $('result-state').textContent = 'PROCESSING';
    setStatus('Submitting the source URL to Cloud Photoshop…', '');
    try {
      const result = await client.convertSource(sourceUrl, {
        onProgress(job) {
          const phase = job.status === 'processing' ? 'Photoshop is rendering the PSD layers' : 'Waiting for an Ubuntu CI worker';
          setStatus(phase + ' · job ' + job.jobId, '');
        }
      });
      setStatus('Downloading and validating the Photoshop-rendered JSON + PNG package…', '');
      const source = await archive.importArchive(result.bytes);
      const digest = await sha256(result.bytes);
      const parity = verifyPackage(source, result.job, digest);
      showPackage(source, result.job, digest, parity, result.bytes);
      setStatus('Verified: ' + source.layers.length + ' visible layers · ' +
        (parity * 100).toFixed(2) + '% Photoshop composite parity. ZIP is ready.', 'success');
    } catch (error) {
      if (error.code === 'ADOBE_API_NOT_CONFIGURED') {
        setService('disabled', 'Cloud queue online · Adobe Photoshop API disabled');
      }
      setStatus((error.code ? error.code + ': ' : '') + (error.message || String(error)), 'error');
      $('result-state').textContent = 'FAILED';
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    if (state.busy) return;
    $('source-url').value = '';
    clearDownload();
    setStatus(state.enabled ? 'Enter a public PSD/PSB URL to begin.' :
      'The conversion service is not enabled yet.', state.enabled ? '' : 'error');
  }

  $('convert-form').addEventListener('submit', convert);
  $('reset').addEventListener('click', reset);
  window.addEventListener('pagehide', () => {
    if (state.downloadUrl) URL.revokeObjectURL(state.downloadUrl);
  });
  refreshService();
})();
