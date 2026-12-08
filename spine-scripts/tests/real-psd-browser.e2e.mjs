import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = resolve(process.cwd());
const fixtureUrl = 'https://files.catbox.moe/clgb71.psd';
const sourceApi = 'https://spine-generator.spine-animator-f8692224.workers.dev/api/psd-source';
const expected = { bytes: 4485543, sha256: '7adee866547a3b3cc9838b655cf70865980c5dba00313373cbf903fed776c7b2' };
const response = await fetch(sourceApi + '?url=' + encodeURIComponent(fixtureUrl), { headers: { origin: 'https://spineanimator.github.io' }, redirect: 'error', signal: AbortSignal.timeout(30000) });
assert.equal(response.status, 200, 'pinned real PSD fixture must be reachable');
const psd = Buffer.from(await response.arrayBuffer());
assert.equal(psd.length, expected.bytes, 'real PSD fixture byte length changed');
assert.equal(createHash('sha256').update(psd).digest('hex'), expected.sha256, 'real PSD fixture SHA-256 changed');
assert.deepEqual([...psd.subarray(0, 6)], [0x38, 0x42, 0x50, 0x53, 0, 1], 'real PSD header is invalid');

const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.xml': 'application/xml' };
const server = createServer((req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    let file = resolve(root, '.' + pathname);
    if (file !== root && !file.startsWith(root + sep)) { res.writeHead(403).end(); return; }
    if (statSync(file).isDirectory()) file = resolve(file, 'index.html');
    const body = readFileSync(file);
    res.writeHead(200, { 'content-type': mime[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(body);
  } catch { res.writeHead(404).end('Not found'); }
});
await new Promise((resolveListen, reject) => { server.once('error', reject); server.listen(4173, '127.0.0.1', resolveListen); });

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.addInitScript(() => { window.__SA_DEBUG_PSD__ = true; });
  const errors = [], failedRequests = [];
  page.on('pageerror', error => errors.push(String(error.message || error)));
  page.on('requestfailed', request => failedRequests.push({ url: request.url(), error: request.failure()?.errorText || 'failed' }));
  const responsePage = await page.goto('http://127.0.0.1:4173/spine-scripts/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  assert.equal(responsePage.status(), 200, 'priority browser PSD route must load');
  await page.waitForFunction(() => !!window.agPsd?.readPsd && !!window.SpineLayerEffects?.rasterizeLayerEffects, null, { timeout: 30000 });
  await page.evaluate(() => {
    const parser = window.agPsd || window['ag-psd'];
    if (!parser?.readPsd) throw new Error('ag-psd readPsd unavailable for safe drop-shadow diagnostics');
    const readPsd = parser.readPsd.bind(parser);
    parser.readPsd = (...args) => {
      const psd = readPsd(...args), rows = [];
      const unit = value => value && typeof value === 'object'
        ? { value: Number.isFinite(value.value) ? value.value : null, units: typeof value.units === 'string' ? value.units : null }
        : { value: Number.isFinite(value) ? value : null, units: 'implicit' };
      const color = value => {
        if (!value || typeof value !== 'object') return null;
        const out = {};
        for (const key of ['r','g','b','a','red','green','blue','alpha','fr','fg','fb','h','s','l','c','m','y','k','gray'])
          if (Number.isFinite(value[key])) out[key] = value[key];
        return out;
      };
      const summary = { layerCount: 0, groupCount: 0, smartObjectCount: 0, smartObjectRasterCount: 0, maskCount: 0, opacityHistogram: {}, fillOpacityHistogram: {}, blendModes: {} };
      const inventory = [];
      const samplePoints = [{x:270,y:0},{x:500,y:300},{x:850,y:400},{x:100,y:500}];
      const pointLayers = [];
      const bump = (map, key) => { const label = String(key); map[label] = (map[label] || 0) + 1; };
      const walk = container => {
        for (const layer of container.children || []) {
          summary.layerCount++;
          const isGroup = Array.isArray(layer.children) && layer.children.length > 0;
          if (isGroup) summary.groupCount++;
          const image = layer.imageData || layer.canvas || null;
          const smart = !!(layer.smartObject || layer.placedLayer || layer.linkedLayer);
          if (smart) { summary.smartObjectCount++; if (layer.imageData || layer.canvas) summary.smartObjectRasterCount++; }
          if (layer.mask || layer.userMask || layer.realMask || layer.layerMask || layer.vectorMask) summary.maskCount++;
          bump(summary.opacityHistogram, Number.isFinite(layer.opacity) ? layer.opacity : 255);
          bump(summary.fillOpacityHistogram, Number.isFinite(layer.fillOpacity) ? layer.fillOpacity : 255);
          bump(summary.blendModes, layer.blendMode || 'normal');
          const pixelData = image?.data;
          let alphaPixels = null;
          if (pixelData && Number.isFinite(image?.width) && Number.isFinite(image?.height) && pixelData.length === image.width * image.height * 4) {
            alphaPixels = 0;
            for (let p = 3; p < pixelData.length; p += 4) if (pixelData[p] > 0) alphaPixels++;
          }
          const pointSamples = [];
          for (const point of samplePoints) {
            const localX = point.x - (Number.isFinite(layer.left) ? layer.left : 0);
            const localY = point.y - (Number.isFinite(layer.top) ? layer.top : 0);
            if (image && localX >= 0 && localY >= 0 && localX < image.width && localY < image.height) {
              let rgba = null;
              if (image.data && image.data.length === image.width * image.height * 4) {
                const offset = (localY * image.width + localX) * 4;
                rgba = Array.from(image.data.slice(offset, offset + 4));
              } else if (image.getContext) {
                rgba = Array.from(image.getContext('2d').getImageData(localX, localY, 1, 1).data);
              }
              if (rgba && rgba[3] > 0) pointSamples.push({point, rgba});
            }
          }
          if (pointSamples.length) pointLayers.push({index: summary.layerCount - 1, pointSamples});
          inventory.push({
            index: summary.layerCount - 1,
            left: Number.isFinite(layer.left) ? layer.left : null,
            top: Number.isFinite(layer.top) ? layer.top : null,
            right: Number.isFinite(layer.right) ? layer.right : null,
            bottom: Number.isFinite(layer.bottom) ? layer.bottom : null,
            width: Number.isFinite(image?.width) ? image.width : null,
            height: Number.isFinite(image?.height) ? image.height : null,
            hasCanvas: !!layer.canvas,
            hasImageData: !!layer.imageData,
            dataType: pixelData?.constructor?.name || null,
            alphaPixels,
            hidden: layer.hidden === true,
            opacity: Number.isFinite(layer.opacity) ? layer.opacity : null,
            smartObject: smart,
            effectKeys: Object.keys(layer.effects || {}),
            effectEnabled: Object.fromEntries(Object.entries(layer.effects || {}).filter(([key]) => key !== 'scale' && key !== 'disabled').map(([key, value]) => [key, Array.isArray(value) ? value.map(item => item?.enabled === true) : value?.enabled === true])),
            clipping: layer.clipping === true,
            propertyKeys: Object.keys(layer),
            blendRangeKeys: Object.keys(layer.blendRange || layer.blendRanges || {}),
            blendOptions: layer.blendOptions ? Object.fromEntries(Object.entries(layer.blendOptions).filter(([key,value]) => typeof value !== 'object' && typeof value !== 'function')) : null,
            knockout: layer.knockout || null,
            transparencyProtected: layer.transparencyProtected === true
          });
          const raw = layer.effects?.dropShadow, shadows = Array.isArray(raw) ? raw : raw ? [raw] : [];
          if (shadows.length) rows.push({
            rasterAvailable: !!image,
            smartObjectMetadataAvailable: !!(layer.smartObject || layer.placedLayer || layer.linkedLayer),
            bounds: {
              left: Number.isFinite(layer.left) ? layer.left : null,
              top: Number.isFinite(layer.top) ? layer.top : null,
              right: Number.isFinite(layer.right) ? layer.right : null,
              bottom: Number.isFinite(layer.bottom) ? layer.bottom : null,
              width: Number.isFinite(image?.width) ? image.width : null,
              height: Number.isFinite(image?.height) ? image.height : null
            },
            scale: Number.isFinite(layer.effects?.scale) ? layer.effects.scale : null,
            dropShadow: shadows.map(effect => ({
              size: unit(effect?.size), distance: unit(effect?.distance),
              choke: unit(effect?.choke), angle: Number.isFinite(effect?.angle) ? effect.angle : null,
              opacity: Number.isFinite(effect?.opacity) ? effect.opacity : null,
              color: color(effect?.color),
              blendMode: typeof effect?.blendMode === 'string' ? effect.blendMode : null
            }))
          });
          if (layer.children?.length) walk(layer);
        }
      };
      walk(psd);
      const compositeSource = psd.canvas || (psd.imageData ? null : null);
      const compositePoints = samplePoints.map(point => {
        const rgba = compositeSource?.getContext ? Array.from(compositeSource.getContext('2d').getImageData(point.x, point.y, 1, 1).data) : null;
        return {point, rgba};
      });
      window.__saDropShadowSafeDiag = {
        schema: 'symbiotyc.sa.psd-drop-shadow-diagnostic.v1',
        document: { width: Number.isFinite(psd.width) ? psd.width : null, height: Number.isFinite(psd.height) ? psd.height : null, bitsPerChannel: Number.isFinite(psd.bitsPerChannel) ? psd.bitsPerChannel : null, colorMode: Number.isFinite(psd.colorMode) ? psd.colorMode : null, channels: Number.isFinite(psd.channels) ? psd.channels : null, compositeDataType: psd.imageData?.data?.constructor?.name || null, imageResourceKeys: Object.keys(psd.imageResources || {}), colorProfileKeys: Object.keys(psd.imageResources || {}).filter(key => /profile|color/i.test(key)), layerState: psd.imageResources?.layerState ?? null, layerGroupsEnabledId: psd.imageResources?.layerGroupsEnabledId ?? null, layerSelectionIds: Array.isArray(psd.imageResources?.layerSelectionIds) ? psd.imageResources.layerSelectionIds.length : null, layerCompCount: Array.isArray(psd.layerComps) ? psd.layerComps.length : null, activeLayerComp: psd.activeLayerComp ?? null, hasRealMergedData: psd.hasRealMergedData ?? null, versionInfo: psd.imageResources?.versionInfo ?? null },
        summary,
        inventory,
        pointLayers,
        compositePoints,
        layers: rows
      };
      return psd;
    };
  });
  await page.locator('#sourceFile').setInputFiles({ name: 'clgb71.psd', mimeType: 'image/vnd.adobe.photoshop', buffer: psd });
  await page.locator('#prepare').click();
  await page.waitForFunction(() => !document.getElementById('processingOverlay')?.classList.contains('show'), null, { timeout: 90000 });
  const state = await page.evaluate(() => ({
    status: document.getElementById('leftStatus')?.textContent || '',
    layers: document.getElementById('layerCount')?.textContent || '',
    warning: document.getElementById('layerWarning')?.textContent || '',
    warningVisible: document.getElementById('layerWarning')?.classList.contains('show') || false,
    animateDisabled: !!document.getElementById('animate')?.disabled,
    previewVisible: !document.getElementById('previewCanvas')?.hidden,
    dropShadowDiagnostic: window.__saDropShadowSafeDiag || null,
    compositeAudit: window.__saPsdAudit || null,
    unsupported: window.__saPsdUnsupported || []
  }));
  if (process.env.PSD_DIAGNOSTIC_ONLY === '1') {
    assert.ok(state.dropShadowDiagnostic, 'sanitized PSD drop-shadow diagnostic must be captured');
    assert.ok(Array.isArray(state.dropShadowDiagnostic.layers), 'diagnostic layer inventory must be an array');
    assert.ok(state.dropShadowDiagnostic.layers.length > 0, 'pinned PSD fixture must contain drop-shadow metadata');
    console.log('PSD_DROP_SHADOW_SAFE_DIAGNOSTIC', JSON.stringify(state.dropShadowDiagnostic));
    console.log('PSD_DROP_SHADOW_DIAGNOSTIC_ONLY_PASS');
  } else {
    console.log('PSD_LAYER_SAFE_DIAGNOSTIC', JSON.stringify(state.dropShadowDiagnostic));
    assert.equal(state.previewVisible, true, 'real PSD composite preview must be visible');
  assert.match(state.layers, /38 raster/, 'pinned PSD must retain all 38 source raster layers: ' + JSON.stringify(state));
  assert.equal(state.dropShadowDiagnostic?.summary?.layerCount, 38, 'diagnostic must preserve all source layers');
  assert.equal(state.dropShadowDiagnostic?.summary?.smartObjectCount, 4, 'four Smart Object layers must be identified');
  assert.equal(state.dropShadowDiagnostic?.layers?.length, 4, 'all four enabled drop shadows must be discovered');
  if (state.compositeAudit?.status === 'exact' || state.compositeAudit?.status === 'equivalent') {
    assert.equal(state.warningVisible, false, 'a source that passes visual parity must have no export warning: ' + state.warning);
    assert.equal(state.animateDisabled, false, 'a source that passes visual parity must enable animation handoff');
  } else {
    assert.equal(state.warningVisible, true, 'a source below 95 percent parity must remain visibly blocked');
    assert.equal(state.animateDisabled, true, 'a source below 95 percent parity must not enable animation handoff');
    assert.match(state.warning, /PSD composite/, 'fail-closed warning must identify the composition audit');
  }
  assert.deepEqual(errors, [], 'browser runtime errors must remain empty');
  assert.deepEqual(failedRequests, [], 'browser requests must not fail');
  console.log('REAL_PSD_BROWSER_FAIL_CLOSED_REGRESSION_PASS', JSON.stringify(state));
  }
} finally {
  await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
