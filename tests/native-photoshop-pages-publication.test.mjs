import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../spine-scripts/index.html', import.meta.url), 'utf8');
const workflow = readFileSync(new URL('../.github/workflows/pages.yml', import.meta.url), 'utf8');

test('PSD page identifies native Photoshop and the Spine 4.3 package output', () => {
  assert.match(html, /Adobe Photoshop UXP/);
  assert.match(html, /Spine 4\.3\.26 JSON, atlas/);
  assert.match(html, /skeleton\.json/);
  assert.match(html, /skeleton\.atlas/);
  assert.doesNotMatch(html, /EngineImageMagick|ImageMagick PSD extractor/i);
});

test('Pages deploy checks native package markers and rejects stale ImageMagick HTML', () => {
  assert.match(workflow, /grep -Fq 'Adobe Photoshop UXP'/);
  assert.match(workflow, /grep -Fq 'skeleton\.json'/);
  assert.match(workflow, /grep -Fq 'skeleton\.atlas'/);
  assert.match(workflow, /EngineImageMagick/);
});
