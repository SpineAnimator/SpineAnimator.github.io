import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('production page loads a pinned browser PSD parser and exposes PSD/PSB selection', () => {
  const app = read('app.js');
  const html = read('index.html');
  const importer = read('psd2json-import.js');
  assert.match(importer, /ag-psd@34\.2\.8\/\+esm/);
  assert.match(html, /accept="[^"]*\.psd[^"]*\.psb/i);
  assert.match(app, /SpinePSD2JSON\.importPsdFile/);
  assert.match(importer, /parser\.readPsd\(bytes/);
  assert.match(importer, /useRawData:\s*true/);
  assert.match(importer, /totalMemoryLimit:\s*512/);
  assert.match(importer, /throwForMissingFeatures:\s*true/);
});

test('local PSD/PSB parsing coexists with PSD2JSON JSON+PNG and public URL fallback', () => {
  const app = read('app.js');
  const html = read('index.html');
  const importer = read('psd2json-import.js');
  assert.match(app, /importPsdFile\(psdFiles\[0\]\)/);
  assert.match(app, /parsePSD2JSONFiles\(selectedFiles\)/);
  assert.match(app, /requestCloudPSD2JSONArchive\(\)/);
  assert.match(importer, /file\.arrayBuffer\(\)/);
  assert.match(html, /accept="[^"]*\.json[^"]*\.png/i);
  assert.match(html, /No PSD file is uploaded to the converter server/i);
});

test('UXP exporter uses Photoshop DOM and writes named plugin-temp outputs', () => {
  const script = read('photoshop/psd-to-spine-exporter.psjs');
  assert.match(script, /require\(['"]photoshop['"]\)/);
  assert.match(script, /getTemporaryFolder/);
  assert.match(script, /saveAs\.png/);
  assert.match(script, /plugin-temp:\/metadata\.json/);
  assert.doesNotMatch(script, /#target\s+photoshop|$.evalFile|new\s+ActiveXObject/);
});

test('Ubuntu CI calls Photoshop API v2 and produces a validated Spine source ZIP', () => {
  const workflow = read('.github/workflows/psd-to-spine.yml');
  const runner = read('scripts/run-adobe-photoshop.mjs');
  const downloader = read('scripts/download-psd-source.mjs');
  assert.match(workflow, /runs-on:\s*ubuntu-24\.04/);
  assert.match(workflow, /ADOBE_CLIENT_ID/);
  assert.match(workflow, /ADOBE_CLIENT_SECRET/);
  assert.ok(runner.includes("const ADOBE_API = 'https://photoshop-api.adobe.io';"));
  assert.ok(runner.includes("ADOBE_API + '/v2/execute-actions'"));
  assert.match(workflow, /package_psd2spine\.py/);
  assert.match(workflow, /psd2spine-source\.zip/);
  assert.match(workflow, /id-token:\s*write/);
  assert.match(workflow, /node scripts\/download-psd-source\.mjs/);
  assert.match(workflow, /gh release create "\$TAG" "\$SOURCE_PATH"/);
  assert.match(workflow, /PSD_SOURCE_URL: \$\{\{ steps\.source-release\.outputs\.source_url \}\}/);
  assert.match(workflow, /gh release delete-asset "\$TAG" "\$SOURCE_FILENAME"/);
  assert.match(workflow, /gh release upload "\$TAG" "\$RUNNER_TEMP\/psd2spine-source\.zip"/);
  assert.doesNotMatch(workflow, /curl --fail --location/);
  assert.match(downloader, /validateRedirectUrl/);
  assert.match(downloader, /pinned\.address/);
});

test('the package contract preserves source bounds, alpha statistics and composition proof', () => {
  const packager = read('tools/package_psd2spine.py');
  assert.match(packager, /alphaStats/);
  assert.match(packager, /layers_manifest\.json/);
  assert.match(packager, /meanAbsoluteError/);
  assert.match(packager, /0\.95/);
});


test('converter discloses temporary public source staging and deletion', () => {
  const html = read('spine-scripts/index.html');
  assert.match(html, /temporary public GitHub Release asset during processing/i);
  assert.match(html, /deleted after Photoshop finishes/i);
  assert.match(html, /only files you are authorized to publish/i);
  assert.match(html, /final ZIP remains public/i);
  assert.match(html, /interrupted jobs trigger an automatic cleanup when GitHub marks the run complete/i);
  assert.match(html, /60-minute retention sweep is the fallback/i);
});


test('workflow-run cleanup removes temporary source assets after interrupted conversions', () => {
  const cleanup = read('.github/workflows/cleanup-psd-source-assets.yml');
  assert.match(cleanup, /workflow_run:/);
  assert.match(cleanup, /Cloud Photoshop PSD to Spine package/);
  assert.match(cleanup, /types:\s*\[completed\]/);
  assert.match(cleanup, /source\.psd/);
  assert.match(cleanup, /source\.psb/);
  assert.match(cleanup, /60\s*\*\s*60\s*\*\s*1000/);
  assert.match(cleanup, /delete-asset/);
  assert.match(cleanup, /WORKFLOW_COMPLETED_AT/);
});


test('UXP exporter preserves transparent pixels while merging isolated layers', () => {
  const script = read('photoshop/psd-to-spine-exporter.psjs');
  assert.equal((script.match(/await (?:copy|composite)\.mergeVisibleLayers\(\)/g) || []).length, 2);
  assert.doesNotMatch(script, /\.flatten\s*\(/);
});


test('UXP exporter fails closed for unreadable and newer adjustment layer kinds', () => {
  const script = read('photoshop/psd-to-spine-exporter.psjs');
  const kinds = script.slice(script.indexOf('const ADJUSTMENT_KINDS'), script.indexOf('function isGroup'));
  for (const kind of ['colorlookup', 'clarity', 'grain']) {
    assert.ok(kinds.includes('"' + kind + '"'), 'Missing adjustment kind: ' + kind);
  }
  const detector = script.slice(script.indexOf('function isAdjustment'), script.indexOf('function boundsOf'));
  assert.match(detector, /try\s*\{/);
  assert.match(detector, /PSD_LAYER_KIND_UNREADABLE/);
});


test('UXP group detection does not read layer.kind before the adjustment guard', () => {
  const script = read('photoshop/psd-to-spine-exporter.psjs');
  const groupDetector = script.slice(script.indexOf('function isGroup'), script.indexOf('function normalizeBlend'));
  assert.equal(groupDetector.includes('layer.kind'), false);
});


test('UXP metadata carries stable source identities for each group hierarchy', () => {
  const script = read('photoshop/psd-to-spine-exporter.psjs');
  assert.ok(script.includes('collectUnitsTopToBottom(container, path, hierarchy, hierarchyIds'));
  assert.ok(script.includes('hierarchyIds: hierarchyIds.concat(groupIdentity)'));
  assert.ok(script.includes('hierarchyIds: hierarchyIds.slice()'));
  assert.ok(script.includes('hierarchyIds: unit.hierarchyIds'));
});


test('UXP exporter rejects non-normal base blend modes even when clipping layers are present', () => {
  const script = read('photoshop/psd-to-spine-exporter.psjs');
  assert.ok(script.includes('if (blend !== "normal")'));
  assert.ok(script.includes('PSD_NON_NORMAL_BASE_BLEND_UNSUPPORTED'));
  assert.equal(script.includes('sourceLayers.length === 1'), false);
});
