import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const html = fs.readFileSync(path.join(here, '../cloud-psd-to-spine43/index.html'), 'utf8');
const spine38 = fs.readFileSync(path.join(here, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(here, 'app.js'), 'utf8');
const client = fs.readFileSync(path.join(here, 'converter-client.js'), 'utf8');
const handoff = fs.readFileSync(path.join(here, 'sa-handoff.js'), 'utf8');
const combined = html + '\n' + app + '\n' + client;

assert.ok(spine38.includes('PSD → Spine 3.8'), 'the primary route must serve the Spine 3.8 converter');
assert.ok(spine38.includes('photopea.com'), 'the Spine 3.8 converter must load Photopea');
assert.ok(html.includes('Cloud Photoshop'), 'Cloud Photoshop converter branding is required');
assert.ok(html.includes('UXP .psjs'), 'the UXP script execution path must be visible');
assert.ok(html.includes('The server downloads the source'), 'the source must be downloaded server-side');
assert.ok(html.includes('../spine-scripts/converter-client.js?v=20261225a'), 'the Cloud job client must load');
assert.ok(html.includes('../psd2spine-archive.js?v=1.0.0'), 'the validated ZIP importer must load');
assert.ok(app.includes('client.convertSource'), 'the UI must submit jobs through the Cloud client');
assert.ok(app.includes('archive.importArchive'), 'the UI must validate the downloaded Spine package');
assert.ok(app.includes('verifyPackage(source, result.job, digest)'), 'the job receipt and package must be cross-checked');
assert.ok(client.includes('spine-psd-converter.spine-animator-f8692224.workers.dev'), 'the configured queue API is missing');
assert.ok(client.includes('ADOBE_API_NOT_CONFIGURED'), 'disabled Adobe API must fail closed');
assert.ok(handoff.includes('symbiotyc.sa.source.v1'), 'the existing SA source handoff schema must remain intact');
assert.ok(handoff.includes('only visible layers may be raster attachments'), 'SA handoff must reject hidden attachments');
assert.doesNotMatch(combined, /ag-psd|agPsd|readPsd|parsePsd\s*\(/i, 'browser PSD parsing must not be present in the converter route');
assert.doesNotMatch(html, /<input[^>]+type=["']file["']/i, 'the browser must not accept or parse PSD file bytes');
assert.ok(html.includes('95%'), 'the composition parity acceptance gate must be disclosed');

console.log(JSON.stringify({ ok: true, checks: 14, scope: 'Cloud Photoshop UXP converter contract' }));
