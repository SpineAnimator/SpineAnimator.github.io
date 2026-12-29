import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('cloud PSD/PSB runner uses native Photoshop UXP and emits a complete Spine package', () => {
  const workflow = read('.github/workflows/psd-to-spine.yml');
  assert.match(workflow, /ADOBE_CLIENT_ID: \$\{\{ secrets\.ADOBE_CLIENT_ID \}\}/);
  assert.match(workflow, /ADOBE_CLIENT_SECRET: \$\{\{ secrets\.ADOBE_CLIENT_SECRET \}\}/);
  assert.match(workflow, /internal\/adobe-source-url/);
  assert.doesNotMatch(workflow, /psd2spine-source-/);
  assert.match(workflow, /scripts\/run-adobe-photoshop\.mjs/);
  assert.match(workflow, /photoshop\/psd-to-spine-exporter\.psjs/);
  assert.match(workflow, /tools\/package_psd2spine\.py/);
  assert.match(workflow, /compositionParity/);
  assert.match(workflow, /engine:'adobe-photoshop-uxp'/);
  assert.match(workflow, /internal\/cleanup/);
  assert.doesNotMatch(workflow, /imagemagick_psd_extractor\.py/);
});

test('browser upload accepts only verified native Photoshop Spine packages', () => {
  const app = read('spine-scripts/upload-app.js');
  assert.match(app, /receipt\.engine !== 'adobe-photoshop-uxp'/);
  assert.match(app, /Spine package/);
  assert.match(app, /_spine\.zip/);
  assert.doesNotMatch(app, /imagemagick-psd/);
});

test('worker advertises the Adobe Photoshop UXP engine and requires composition parity', () => {
  const worker = read('workers/spine-psd-converter/worker.mjs');
  assert.match(worker, /engine: "Adobe Photoshop UXP"/);
  assert.match(worker, /body\.engine !== "adobe-photoshop-uxp"/);
  assert.match(worker, /resultPartKey\(jobId, index\)/);
  assert.match(worker, /async function storeResultPart/);
  assert.match(worker, /resultPartCount/);
  assert.doesNotMatch(worker, /resultArtifactId|job\.resultUrl/);
  assert.match(worker, /body\.compositionParity < 0\.95/);
  assert.match(worker, /async function createAdobeSourceUrl/);
  assert.match(worker, /internal\/adobe-source\//);
  assert.match(worker, /adobe-source:/);
});


test('Pages deployment rejects stale ImageMagick UI and verifies the native Photoshop Spine package route', () => {
  const workflow = read('.github/workflows/pages.yml');
  assert.match(workflow, /grep -Fq 'Adobe Photoshop UXP'/);
  assert.match(workflow, /grep -Fq 'Spine 4\.3\.26 JSON, atlas/);
  assert.match(workflow, /receipt\.engine !== 'adobe-photoshop-uxp'/);
  assert.match(workflow, /_spine\\.zip|_spine\.zip/);
  assert.match(workflow, /ImageMagick/);
});
