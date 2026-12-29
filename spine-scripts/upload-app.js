(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const client = window.SpinePSDConverterClient;
  const state = { busy: false, downloadUrl: null };

  function status(message, kind) {
    $('status').textContent = message;
    $('status').className = 'status' + (kind ? ' ' + kind : '');
  }
  function busy(value) {
    state.busy = value;
    $('file').disabled = value;
    $('progress').hidden = !value;
    if (value) $('progress-bar').value = 0;
    $('choose').textContent = value ? 'Uploading / processing…' : 'Choose PSD / PSB';
  }
  function clearResult() {
    if (state.downloadUrl) URL.revokeObjectURL(state.downloadUrl);
    state.downloadUrl = null;
    $('download').hidden = true;
    $('result').hidden = true;
  }
  async function digest(bytes) {
    const value = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(value), b => b.toString(16).padStart(2, '0')).join('');
  }
  async function processFile(file) {
    if (state.busy) return;
    clearResult();
    if (!client?.uploadFile) {
      status('Upload module unavailable. Reload the page.', 'error');
      return;
    }
    busy(true);
    status('Файл выбран: ' + file.name + '. Подключение к серверу…');
    try {
      const result = await client.uploadFile(file, {
        onStage(message) {
          status(message);
        },
        onUploadProgress(progress) {
          const percent = Math.round(progress.uploadedBytes / progress.totalBytes * 100);
          $('progress-bar').value = percent;
          status('Uploading ' + file.name + ' · ' + percent + '%');
        },
        onProgress(job) {
          const message = job.status === 'queued'
            ? 'Файл принят. Ожидание свободного GitHub runner…'
            : 'ImageMagick и psd-tools собирают Spine-пакет на сервере…';
          status(message + ' · ' + job.jobId);
        }
      });
      const sha = await digest(result.bytes);
      const receipt = result.job.result;
      if (!receipt || receipt.engine !== 'imagemagick+psd-tools' ||
          !/^[a-f0-9]{64}$/i.test(String(receipt.sha256 || '')) ||
          String(receipt.sha256).toLowerCase() !== sha ||
          !Number.isInteger(receipt.layerCount) || receipt.layerCount < 1 ||
          !receipt.canvas || !Number.isInteger(receipt.canvas.width) || !Number.isInteger(receipt.canvas.height)) {
        throw new Error('Server result did not match the verified ImageMagick + psd-tools Spine package receipt.');
      }
      state.downloadUrl = URL.createObjectURL(new Blob([result.bytes], { type: 'application/zip' }));
      $('download').href = state.downloadUrl;
      $('download').download = file.name.replace(/\.(?:psd|psb)$/i, '') + '_spine.zip';
      $('download').hidden = false;
      $('layers').textContent = String(receipt.layerCount);
      $('canvas').textContent = receipt.canvas.width + ' × ' + receipt.canvas.height;
      $('format').textContent = file.name.toLowerCase().endsWith('.psb') ? 'PSB' : 'PSD';
      $('result').hidden = false;
      status('Done. ' + receipt.layerCount + ' Spine layers packaged. ZIP is ready to download.', 'success');
    } catch (error) {
      status((error.code ? error.code + ': ' : '') + (error.message || String(error)), 'error');
    } finally {
      busy(false);
      $('file').value = '';
    }
  }

  $('file').addEventListener('change', event => {
    const file = event.target.files?.[0];
    if (file) processFile(file);
  });
  $('choose').addEventListener('click', () => $('file').click());
  window.addEventListener('pagehide', () => {
    if (state.downloadUrl) URL.revokeObjectURL(state.downloadUrl);
  });
  if (!window.crypto?.subtle) status('This browser does not support secure result verification. Use current Safari.', 'error');
})();