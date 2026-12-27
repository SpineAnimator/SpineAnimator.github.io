import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('production page never loads or invokes a browser PSD parser', () => {
  const app = read('app.js');
  const html = read('index.html');
  assert.doesNotMatch(app, /ag-psd|agPsd|readPsd|parsePSD\s*\(/i);
  assert.doesNotMatch(app, /PSD_RENDERING_PENDING/);
  assert.doesNotMatch(html, /ag-psd/i);
  assert.match(app, /spine-psd-converter\.spine-animator-f8692224\.workers\.dev/);
  assert.match(app, /SpinePSD2JSONArchive\.importArchive/);
});

test('the public UI routes uploaded PSD/PSB files through local iMac Photoshop and retains PSD2JSON plus URL import', () => {
  const app = read('app.js');
  const html = read('index.html');
  assert.match(app, /POST.*\/api\/jobs|\/api\/jobs/);
  assert.match(app, /async function requestCloudPSD2JSONArchive\(file\)/);
  assert.match(app, /async function uploadCloudPSD\(file\)/);
  assert.match(app, /\/api\/uploads/);
  assert.match(app, /file\.slice\(/);
  assert.match(app, /method:\s*'PUT'/);
  assert.match(app, /async function prepareLocalImacSource\(file\)/);
  assert.match(app, /SAImacBridge\.convert\(file, \{ token: imacToken \}\)/);
  assert.match(app, /prepareLocalImacSource\(psdFiles\[0\]\)/);
  assert.doesNotMatch(app, /requestCloudPSD2JSONArchive\(psdFiles\[0\]\)/);
  assert.match(app, /requestCloudPSD2JSONArchive\(\)/);
  assert.match(app, /appendSourceProvenance\(result\.bytes, source\)/);
  assert.match(app, /async function parsePSD2JSONFiles\(files\)/);
  assert.match(app, /source = await parsePSD2JSONFiles\(selectedFiles\)/);
  assert.match(html, /accept="[^"]*\.psd[^"]*\.psb[^"]*\.json[^"]*\.png/i);
  assert.ok(html.includes('id="source-download"'), 'source ZIP download link is missing from chat actions');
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
  const html = read('cloud-psd-to-spine43/index.html');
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


test('Ubuntu CI downloads uploaded PSD/PSB bytes with GitHub OIDC and cleans temporary chunks', () => {
  const workflow = read('.github/workflows/psd-to-spine.yml');
  assert.ok(workflow.includes('source_upload_id'));
  assert.ok(workflow.includes('/internal/source/$JOB_ID'));
  assert.ok(workflow.includes('/internal/cleanup'));
  assert.ok(workflow.includes('UPLOADED_PSD_SOURCE_INVALID'));
  assert.ok(workflow.includes('id-token: write'));
});


test('public shell loads the UXP ZIP importer before the direct-upload application and uses one cache version', () => {
  const html = read('index.html');
  const fflateIndex = html.indexOf('fflate@0.8.2/umd/index.js');
  const archiveIndex = html.indexOf('psd2spine-archive.js?v=1.0.0');
  const appIndex = html.indexOf('app.js?v=1.5.1');
  assert.ok(fflateIndex >= 0, 'fflate ZIP decoder script is missing');
  assert.ok(archiveIndex > fflateIndex, 'fflate must load before the ZIP importer');
  assert.ok(appIndex > archiveIndex, 'ZIP importer must load before app.js');
  const geometryIndex = html.indexOf('spine-scripts/imac-bridge/spine-geometry.js');
  const bridgeIndex = html.indexOf('spine-scripts/imac-bridge/client.js');
  assert.ok(geometryIndex > archiveIndex, 'Spine geometry must load after the ZIP decoder');
  assert.ok(bridgeIndex > geometryIndex, 'iMac bridge must load before app.js');
  assert.ok(appIndex > bridgeIndex, 'main app must load after the iMac bridge');
  assert.ok(html.includes('<span class="version">v.1.5.1</span>'));
  assert.equal(html.includes('app.js?v=1.5.0'), false);
  assert.equal(html.includes('layer-effects.js'), false);
});
