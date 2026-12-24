import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const handoff = readFileSync(new URL('../sa-handoff.js', import.meta.url), 'utf8');

test('spine-scripts loads ZIP reader and PSD2JSON importer without ag-psd', () => {
  assert.match(html, /\.\.\/psd2json-import\.js/);
  assert.match(html, /\.\/zip-reader\.js/);
  assert.doesNotMatch(html + app + handoff, /ag-psd|agPsd|readPsd/);
});

test('spine-scripts accepts PSD2JSON ZIP archives and rejects direct PSD/PSB input', () => {
  assert.match(html, /accept="\.zip,\.png,application\/zip,image\/png"/);
  assert.match(app, /!\['zip','png'\]\.includes\(ext\)/);
  assert.match(app, /Direct PSD\/PSB input is disabled/);
  assert.doesNotMatch(html, /accept="[^"]*\.psd|accept="[^"]*\.psb/);
});

test('ZIP import preserves original PSD name and marks the archive digest as PSD2JSON v2 provenance', () => {
  assert.match(app, /SAZipReader\.readZipEntries/);
  assert.match(app, /SpinePSD2JSON\.importFiles/);
  assert.match(app, /originalFileName/);
  assert.match(app, /compositeAudit:\{status:'not-checked'/);
  assert.match(handoff, /schema:isPsd2Json\?'symbiotyc\.sa\.source\.v2'/);
  assert.match(handoff, /archiveSha256,archiveBytes:bytes\.byteLength,originalFileName:input\.originalFileName/);
});
