'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('published page exposes only PSD2JSON JSON and PNG source inputs', () => {
  const html = read('index.html');
  assert.match(html, /psd2json-import\.js/);
  assert.match(html, /accept="\.json,\.png,application\/json,image\/png"/);
  assert.match(html, /Select one PSD2JSON JSON metadata file/);
  assert.doesNotMatch(html, /Attach a layered PSD or a PSD2JSON package/);
});

test('active application uses PSD2JSON importer and has no legacy PSD parser', () => {
  const app = read('app.js');
  assert.match(app, /globalThis\.SpinePSD2JSON/);
  assert.match(app, /parsePSD2JSON/);
  assert.doesNotMatch(app, /ag-psd|agPsd|PSDParser/i);
  assert.doesNotMatch(app, /\.psd["'\s,)]/i);
});


test('Pages CI no longer invokes the removed PSD parser pipeline', () => {
  const workflow = read('.github/workflows/pages.yml');
  assert.match(workflow, /index\.html/);
  assert.match(workflow, /app\.js/);
  assert.match(workflow, /psd2json-import\.js/);
  assert.doesNotMatch(workflow, /real-psd-browser\.e2e|root-psd-drop-shadow\.browser\.e2e|ag-psd route|Detect PSD pipeline changes/i);
});
