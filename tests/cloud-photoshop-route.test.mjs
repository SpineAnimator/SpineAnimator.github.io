import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('primary Spine Scripts page uses a mobile file picker and no browser PSD parser', () => {
  const html = read('spine-scripts/index.html');
  const app = read('spine-scripts/upload-app.js');
  const client = read('spine-scripts/converter-client.js');
  assert.match(html, /accept="\.psd,\.psb,application\/octet-stream"/);
  assert.match(html, /iPhone/);
  assert.match(html, /upload-app\.js/);
  assert.match(app, /addEventListener\('change'/);
  assert.match(app, /client\.uploadFile\(file/);
  assert.match(app, /Файл выбран/);
  assert.match(app, /Uploading \/ processing/);
  assert.match(client, /async function uploadFile\(file, options\)/);
  assert.doesNotMatch(html + app, /ag-psd|agPsd|readPsd|photopea\.com/i);
});

test('Adobe Photoshop worker accepts direct PSD and PSB uploads through the secure queue', () => {
  const client = read('spine-scripts/converter-client.js');
  const worker = read('workers/spine-psd-converter/worker.mjs');
  const upload = worker.slice(worker.indexOf('async function createUpload'), worker.indexOf('async function uploadPart'));
  assert.ok(upload.includes('(psd|psb'));
  assert.match(upload, /ADOBE_API_ENABLED !== "true"/);
  assert.match(worker, /engine: "Adobe Photoshop UXP"/);
  assert.match(worker, /formats: \["psd", "psb"\]/);
  assert.match(worker, /const UPLOAD_CHUNK_BYTES = 2 \* 1024 \* 1024/);
  assert.match(worker, /availableAt: new Date\(\)\.toISOString\(\)/);
  assert.match(client, /const DEFAULT_TIMEOUT_MS = 45 \* 60 \* 1000/);
  assert.match(worker, /async function completeJob/);
  assert.match(worker, /body\.engine !== "adobe-photoshop-uxp"/);
});

test('free Ubuntu workflow claims jobs, runs native Photoshop UXP and stores private Spine package artifacts', () => {
  const workflow = read('.github/workflows/psd-to-spine.yml');
  assert.match(workflow, /runs-on: ubuntu-24\.04/);
  assert.match(workflow, /scripts\/run-adobe-photoshop\.mjs/);
  assert.match(workflow, /timeout-minutes: 2/);
  assert.match(workflow, /timeout-minutes: 5/);
  const worker = read('workers/spine-psd-converter/worker.mjs');
  assert.match(worker, /const staleBefore = Date\.now\(\) - 50 \* 60 \* 1000/);
  assert.match(workflow, /event_name == 'push'/);
  assert.match(workflow, /tools\/package_psd2spine\.py/);
  assert.doesNotMatch(workflow, /unittest discover -s tests/);
  assert.match(workflow, /id-token: write/);
  assert.match(workflow, /\/internal\/claim/);
  assert.match(workflow, /\/internal\/source\/\$JOB_ID/);
  assert.match(workflow, /\/internal\/cleanup/);
  assert.match(workflow, /\/internal\/complete/);
  assert.match(workflow, /engine:'adobe-photoshop-uxp'/);
  assert.match(workflow, /internal\/result\//);
  assert.doesNotMatch(workflow, /artifactId:/);
  assert.doesNotMatch(workflow, /gh release create/);
  assert.match(worker, /async function storeResultPart/);
  assert.match(worker, /resultPartCount/);
  assert.match(worker, /function resultPartKey/);
  assert.doesNotMatch(worker, /job\.resultUrl/);
  assert.match(workflow, /ADOBE_CLIENT_ID/);
  assert.match(workflow, /ADOBE_CLIENT_SECRET/);
});

test('extractor supports both PSD and PSB and records layer alpha statistics', () => {
  const extractor = read('tools/imagemagick_psd_extractor.py');
  assert.match(extractor, /version not in \(1, 2\)/);
  assert.match(extractor, /layers_manifest\.json/);
  assert.match(extractor, /transparent_pixels/);
  assert.match(extractor, /opaque_pixels/);
  assert.match(extractor, /composite_preview\.png/);
});

test('temporary source chunks are deleted after worker download or failure', () => {
  const worker = read('workers/spine-psd-converter/worker.mjs');
  assert.match(worker, /async function deleteUploadData/);
  assert.match(worker, /async function cleanupUploadedSource/);
  assert.match(worker, /await deleteUploadData\(env, job\.sourceUploadId\)/);
});

test('Worker requests an immediate workflow_dispatch using a GitHub App installation token', () => {
  const worker = read('workers/spine-psd-converter/worker.mjs');
  assert.match(worker, /async function dispatchRunnerWorkflow\(env\)/);
  assert.match(worker, /app\/installations\/.*installationId.*access_tokens/);
  assert.match(worker, /actions\/workflows\/psd-to-spine\.yml\/dispatches/);
  assert.match(worker, /GITHUB_APP_PRIVATE_KEY/);
  assert.match(worker, /job\.runnerDispatch = dispatch\.dispatched \? "started" : "scheduled_fallback"/);
});
