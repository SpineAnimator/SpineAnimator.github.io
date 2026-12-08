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

// Independent Photoshop-derived ag-psd fixture with one enabled normal-blend group Drop Shadow.
const referencePsdUrl = 'https://raw.githubusercontent.com/Agamnentzar/ag-psd/b6c0a36d7792c1a87cf32573f52cabd1fa0dbf63/test/read/group-drop-shadows/src.psd';
const referenceResponse = await fetch(referencePsdUrl, { signal: AbortSignal.timeout(30000) });
assert.equal(referenceResponse.status, 200, 'pinned independent Drop Shadow PSD reference must be reachable');
const referencePsd = Buffer.from(await referenceResponse.arrayBuffer());
assert.equal(referencePsd.length, 386078, 'independent Drop Shadow PSD fixture byte length changed');
assert.equal(createHash('sha1').update(Buffer.concat([Buffer.from('blob 386078'), Buffer.from([0]), referencePsd])).digest('hex'),
  '417debbcd6e4a4ca9d57de95af0bae4f570c29b6', 'independent Drop Shadow PSD fixture Git blob SHA changed');
const referenceAssets = {};
for (const [name, size, blobSha] of [
  ['canvas.png', 50702, '0c173740c18636e95e94e149ef7f997ce00e4c2e'],
  ['layer-0.png', 6228, '2732288522c3d77d112e5fa911c0a364a9ed46cd'],
  ['layer-1.png', 1120, '0e56b2b90506b8c4f0d311081ac775997b16eaab'],
  ['layer-2.png', 5700, '98fe5cca31ac25eb58cc3cc5e1f7c0d1f5abcf33']
]) {
  const assetResponse = await fetch(referencePsdUrl.replace('/src.psd', '/' + name), { signal: AbortSignal.timeout(30000) });
  assert.equal(assetResponse.status, 200, 'pinned independent reference asset must be reachable: ' + name);
  const asset = Buffer.from(await assetResponse.arrayBuffer());
  assert.equal(asset.length, size, 'independent reference asset byte length changed: ' + name);
  const gitBlobSha = createHash('sha1').update(Buffer.concat([Buffer.from('blob ' + size), Buffer.from([0]), asset])).digest('hex');
  assert.equal(gitBlobSha, blobSha, 'independent reference asset Git blob SHA changed: ' + name);
  referenceAssets[name] = asset.toString('base64');
}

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
      const manualAlpha = new Uint8ClampedArray(psd.width * psd.height);
      const compositeAlphaLayers = layers => {
        for (const layer of layers || []) {
          if (Array.isArray(layer.children) && layer.children.length) {
            compositeAlphaLayers(layer.children);
            continue;
          }
          if (layer.hidden === true) continue;
          const image = layer.imageData || null;
          const pixels = image?.data || null;
          if (!pixels || !Number.isInteger(image.width) || !Number.isInteger(image.height)) continue;
          const left = Number.isFinite(layer.left) ? layer.left : 0;
          const top = Number.isFinite(layer.top) ? layer.top : 0;
          const opacity = Number.isFinite(layer.opacity) ? Math.max(0, Math.min(1, layer.opacity)) : 1;
          for (let sy = 0; sy < image.height; sy++) {
            const y = top + sy;
            if (y < 0 || y >= psd.height) continue;
            for (let sx = 0; sx < image.width; sx++) {
              const x = left + sx;
              if (x < 0 || x >= psd.width) continue;
              const sourceAlpha = pixels[(sy * image.width + sx) * 4 + 3] * opacity;
              const index = y * psd.width + x;
              const destinationAlpha = manualAlpha[index];
              manualAlpha[index] = Math.round(sourceAlpha + destinationAlpha * (1 - sourceAlpha / 255));
            }
          }
        }
      };
      compositeAlphaLayers(psd.children);
      let manualAlphaMismatchPixels = 0, manualAlphaMismatchOver1Pixels = 0;
      let manualAlphaPixels = 0, mergedAlphaPixels = 0;
      let mergedAlphaExceedsLayerStackPixels = 0, layerStackAlphaExceedsMergedPixels = 0;
      let alphaDeltaSum = 0, alphaDeltaMax = 0;
      const mergedAlpha = psd.imageData?.data || null;
      if (mergedAlpha) for (let p = 0, index = 0; p < mergedAlpha.length; p += 4, index++) {
        if (manualAlpha[index] > 0) manualAlphaPixels++;
        if (mergedAlpha[p + 3] > 0) mergedAlphaPixels++;
        const signedDelta = mergedAlpha[p + 3] - manualAlpha[index];
        const delta = Math.abs(signedDelta);
        if (signedDelta > 0) mergedAlphaExceedsLayerStackPixels++;
        if (signedDelta < 0) layerStackAlphaExceedsMergedPixels++;
        alphaDeltaSum += delta;
        if (delta > alphaDeltaMax) alphaDeltaMax = delta;
        if (delta > 0) manualAlphaMismatchPixels++;
        if (delta > 1) manualAlphaMismatchOver1Pixels++;
      }
      const canvasModePsd = readPsd(args[0], { skipThumbnail: true });
      const bufferView = args[0] instanceof ArrayBuffer
        ? new DataView(args[0])
        : ArrayBuffer.isView(args[0]) ? new DataView(args[0].buffer, args[0].byteOffset, args[0].byteLength) : null;
      let psdHeader = { version: null, signedLayerCount: null, globalAlphaFlag: null };
      if (bufferView && bufferView.byteLength >= 34 && bufferView.getUint32(0) === 0x38425053) {
        const version = bufferView.getUint16(4);
        if (version === 1) {
          let offset = 26;
          const colorModeLength = bufferView.getUint32(offset); offset += 4 + colorModeLength;
          const imageResourcesLength = bufferView.getUint32(offset); offset += 4 + imageResourcesLength;
          const layerMaskLength = bufferView.getUint32(offset); offset += 4;
          if (layerMaskLength >= 4 && offset + 6 <= bufferView.byteLength) {
            const layerInfoLength = bufferView.getUint32(offset); offset += 4;
            if (layerInfoLength >= 2 && offset + 2 <= bufferView.byteLength) {
              const signedLayerCount = bufferView.getInt16(offset);
              psdHeader = { version, signedLayerCount, globalAlphaFlag: signedLayerCount < 0 };
            }
          }
        } else psdHeader.version = version;
      }
      const imageDataPixels = psd.imageData?.data || null;
      const canvasModePixels = canvasModePsd.canvas?.getContext('2d', { willReadFrequently: true })
        .getImageData(0, 0, psd.width, psd.height).data;
      let compositeDecodeMismatchPixels = 0, compositeDecodeAlphaMismatchPixels = 0, compositeDecodeMaxChannelDelta = 0;
      let transparentRgbMismatchPixels = 0, partialAlphaRgbMismatchPixels = 0, opaqueRgbMismatchPixels = 0;
      if (imageDataPixels && imageDataPixels.length === canvasModePixels.length) {
        for (let p = 0; p < imageDataPixels.length; p += 4) {
          let rgbDelta = 0, pixelDelta = 0;
          for (let channel = 0; channel < 4; channel++) {
            const delta = Math.abs(imageDataPixels[p + channel] - canvasModePixels[p + channel]);
            if (delta > pixelDelta) pixelDelta = delta;
            if (channel < 3 && delta > rgbDelta) rgbDelta = delta;
            if (delta > compositeDecodeMaxChannelDelta) compositeDecodeMaxChannelDelta = delta;
          }
          if (pixelDelta > 0) compositeDecodeMismatchPixels++;
          if (imageDataPixels[p + 3] !== canvasModePixels[p + 3]) compositeDecodeAlphaMismatchPixels++;
          if (rgbDelta > 0) {
            if (imageDataPixels[p + 3] === 0) transparentRgbMismatchPixels++;
            else if (imageDataPixels[p + 3] === 255) opaqueRgbMismatchPixels++;
            else partialAlphaRgbMismatchPixels++;
          }
        }
      } else {
        compositeDecodeMismatchPixels = -1;
        compositeDecodeAlphaMismatchPixels = -1;
        compositeDecodeMaxChannelDelta = -1;
        transparentRgbMismatchPixels = -1;
        partialAlphaRgbMismatchPixels = -1;
        opaqueRgbMismatchPixels = -1;
      }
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
      const summary = { layerCount: 0, groupCount: 0, smartObjectCount: 0, smartObjectRasterCount: 0, maskedLayerCount: 0, vectorMaskedLayerCount: 0, clippingLayerCount: 0, nonDefaultOpacityLayerCount: 0, nonDefaultFillOpacityLayerCount: 0, nonPassThroughGroupCount: 0, groupOpacityCount: 0, disabledEffectLayerCount: 0, blendModeCounts: {}, enabledEffectCounts: {} };
      const layerInventory = [];
      let layerIndex = 0;
      const walk = container => {
        for (const layer of container.children || []) {
          summary.layerCount++;
          const isGroup = Array.isArray(layer.children);
          if (isGroup) summary.groupCount++;
          if (layer.mask || layer.userMask || layer.realMask || layer.layerMask) summary.maskedLayerCount++;
          if (layer.vectorMask || layer.vectorFill || layer.shape) summary.vectorMaskedLayerCount++;
          if (layer.clipping) summary.clippingLayerCount++;
          if (layer.opacity !== undefined && Number(layer.opacity) !== 255 && Number(layer.opacity) !== 1) summary.nonDefaultOpacityLayerCount++;
          if (layer.fillOpacity !== undefined && Number(layer.fillOpacity) !== 255 && Number(layer.fillOpacity) !== 1) summary.nonDefaultFillOpacityLayerCount++;
          const blendMode = String(layer.blendMode || 'normal').toLowerCase();
          summary.blendModeCounts[blendMode] = (summary.blendModeCounts[blendMode] || 0) + 1;
          if (isGroup && !['pass through', 'passthrough'].includes(blendMode)) summary.nonPassThroughGroupCount++;
          if (isGroup && layer.opacity !== undefined && Number(layer.opacity) !== 255 && Number(layer.opacity) !== 1) summary.groupOpacityCount++;
          if (layer.effects?.disabled === true) summary.disabledEffectLayerCount++;
          for (const [effectName, effectValue] of Object.entries(layer.effects || {})) {
            if (effectName === 'scale' || effectName === 'disabled') continue;
            const effectItems = Array.isArray(effectValue) ? effectValue : [effectValue];
            const enabledCount = effectItems.filter(effect => effect && typeof effect === 'object' && effect.enabled === true).length;
            if (enabledCount) summary.enabledEffectCounts[effectName] = (summary.enabledEffectCounts[effectName] || 0) + enabledCount;
          }
          const image = layer.imageData || layer.canvas || null;
          const index = layerIndex++;
          const pixels = image?.data || (image instanceof HTMLCanvasElement
            ? image.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, image.width, image.height).data
            : null);
          let alphaPixels = 0, opaquePixels = 0, partialAlphaPixels = 0;
          if (pixels && pixels.length % 4 === 0) for (let p = 3; p < pixels.length; p += 4) {
            if (pixels[p] > 0) alphaPixels++;
            if (pixels[p] === 255) opaquePixels++;
            else if (pixels[p] > 0) partialAlphaPixels++;
          }
          layerInventory.push({
            index, left: Number.isFinite(layer.left) ? layer.left : null,
            top: Number.isFinite(layer.top) ? layer.top : null,
            right: Number.isFinite(layer.right) ? layer.right : null,
            bottom: Number.isFinite(layer.bottom) ? layer.bottom : null,
            width: Number.isFinite(image?.width) ? image.width : null,
            height: Number.isFinite(image?.height) ? image.height : null,
            alphaPixels, opaquePixels, partialAlphaPixels,
            pixelBufferLength: pixels?.length ?? null,
            hidden: layer.hidden === true,
            opacity: Number.isFinite(layer.opacity) ? layer.opacity : null,
            fillOpacity: Number.isFinite(layer.fillOpacity) ? layer.fillOpacity : null,
            blendMode: typeof layer.blendMode === 'string' ? layer.blendMode : 'normal',
            clipping: layer.clipping === true,
            hasMask: !!(layer.mask || layer.userMask || layer.realMask || layer.layerMask),
            hasFilterMask: !!layer.filterMask,
            blendClippendElements: layer.blendClippendElements === true,
            blendInteriorElements: layer.blendInteriorElements === true,
            transparencyShapesLayer: layer.transparencyShapesLayer === true,
            transparencyProtected: layer.transparencyProtected === true,
            protectedComposite: layer.protected?.composite === true,
            protectedPosition: layer.protected?.position === true,
            layerMaskAsGlobalMask: layer.layerMaskAsGlobalMask === true,
            vectorMaskAsGlobalMask: layer.vectorMaskAsGlobalMask === true,
            channelBlendingRestrictionCount: Array.isArray(layer.channelBlendingRestrictions) ? layer.channelBlendingRestrictions.length : 0,
            hasBlendingRanges: !!layer.blendingRanges,
            blendingRangeCount: Array.isArray(layer.blendingRanges?.ranges) ? layer.blendingRanges.ranges.length : 0,
            hasAnimationFrames: Array.isArray(layer.animationFrames) && layer.animationFrames.length > 0,
            filterEffectsMaskCount: Array.isArray(layer.filterEffectsMasks) ? layer.filterEffectsMasks.length : 0,
            smartObject: !!(layer.smartObject || layer.placedLayer || layer.linkedLayer)
          });
          const smart = !!(layer.smartObject || layer.placedLayer || layer.linkedLayer);
          if (smart) {
            summary.smartObjectCount++;
            if (image) summary.smartObjectRasterCount++;
          }
          const raw = layer.effects?.dropShadow;
          const shadows = Array.isArray(raw) ? raw : raw ? [raw] : [];
          if (shadows.length) rows.push({
            rasterAvailable: !!image,
            smartObjectMetadataAvailable: smart,
            bounds: {
              left: Number.isFinite(layer.left) ? layer.left : null,
              top: Number.isFinite(layer.top) ? layer.top : null,
              right: Number.isFinite(layer.right) ? layer.right : null,
              bottom: Number.isFinite(layer.bottom) ? layer.bottom : null,
              width: Number.isFinite(image?.width) ? image.width : null,
              height: Number.isFinite(image?.height) ? image.height : null
            },
            scale: Number.isFinite(layer.effects?.scale) ? layer.effects.scale : null,
            effectsDisabled: layer.effects?.disabled === true,
            dropShadow: shadows.map(effect => ({
              enabled: typeof effect?.enabled === 'boolean' ? effect.enabled : null,
              present: typeof effect?.present === 'boolean' ? effect.present : null,
              showInDialog: typeof effect?.showInDialog === 'boolean' ? effect.showInDialog : null,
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
      window.__saDropShadowSafeDiag = {
        schema: 'symbiotyc.sa.psd-drop-shadow-diagnostic.v2',
        document: {
          width: Number.isFinite(psd.width) ? psd.width : null,
          height: Number.isFinite(psd.height) ? psd.height : null,
          globalLayerMaskInfo: psd.globalLayerMaskInfo ? {
            present: true,
            opacity: Number.isFinite(psd.globalLayerMaskInfo.opacity) ? psd.globalLayerMaskInfo.opacity : null,
            kind: Number.isFinite(psd.globalLayerMaskInfo.kind) ? psd.globalLayerMaskInfo.kind : null,
            overlayColorSpace: Number.isFinite(psd.globalLayerMaskInfo.overlayColorSpace) ? psd.globalLayerMaskInfo.overlayColorSpace : null
          } : { present: false },
          layerComps: {
            count: Array.isArray(psd.imageResources?.layerComps?.list) ? psd.imageResources.layerComps.list.length : 0,
            lastApplied: Number.isFinite(psd.imageResources?.layerComps?.lastApplied) ? psd.imageResources.layerComps.lastApplied : null
          },
          manualAlphaAudit: {
            mismatchPixels: manualAlphaMismatchPixels,
            mismatchOver1Pixels: manualAlphaMismatchOver1Pixels,
            layerStackAlphaPixels: manualAlphaPixels,
            mergedCompositeAlphaPixels: mergedAlphaPixels,
            mergedAlphaExceedsLayerStackPixels,
            layerStackAlphaExceedsMergedPixels,
            meanAbsoluteAlphaDelta: mergedAlpha?.length ? alphaDeltaSum / (mergedAlpha.length / 4) : null,
            maxAlphaDelta: alphaDeltaMax
          },
          compositeChannels: {
            count: Number.isFinite(psd.channels) ? psd.channels : null,
            alphaChannelNameCount: Array.isArray(psd.imageResources?.alphaChannelNames) ? psd.imageResources.alphaChannelNames.length : 0,
            firstAlphaChannelIsTransparency: psd.imageResources?.alphaChannelNames?.[0] === 'Transparency',
            headerGlobalAlphaFlag: psdHeader.globalAlphaFlag,
            signedLayerCount: psdHeader.signedLayerCount,
            headerVersion: psdHeader.version
          },
          compositeDecodeParity: {
            mismatchPixels: compositeDecodeMismatchPixels,
            alphaMismatchPixels: compositeDecodeAlphaMismatchPixels,
            transparentRgbMismatchPixels,
            partialAlphaRgbMismatchPixels,
            opaqueRgbMismatchPixels,
            maxChannelDelta: compositeDecodeMaxChannelDelta
          }
        },
        summary,
        layerInventory,
        layers: rows
      };
      if (new URL(location.href).searchParams.get('sa-disable-drop-shadows') === '1') {
        let disabledShadowCount = 0;
        const disableDropShadows = layers => {
          for (const layer of layers || []) {
            const raw = layer.effects?.dropShadow;
            const shadows = Array.isArray(raw) ? raw : raw ? [raw] : [];
            for (const effect of shadows) if (effect?.enabled === true) {
              effect.enabled = false;
              disabledShadowCount++;
            }
            if (Array.isArray(layer.children)) disableDropShadows(layer.children);
          }
        };
        disableDropShadows(psd.children);
        window.__saShadowAblationCount = disabledShadowCount;
      }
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
    const unsupportedReasonCounts = {};
  for (const item of state.unsupported) {
    const value = String(item);
    for (const reason of ['unsupported Photoshop effects:', 'layer masks are not supported', 'vector layers or vector masks are not supported', 'clipping masks are not supported', 'adjustment layers are not supported', 'blend mode ', 'fill opacity other than 100% is not supported', 'effective group/layer opacity is outside 0..1']) {
      if (value.includes(reason)) { unsupportedReasonCounts[reason] = (unsupportedReasonCounts[reason] || 0) + 1; break; }
    }
  }
  console.log('PSD_COMPOSITE_RAW_DIAGNOSTIC', JSON.stringify({
    unsupportedReasonCounts, status:state.compositeAudit?.status,
    alphaStats: Object.fromEntries(['forward','reverse'].map(direction => [direction, {
      originalAlphaPixels: state.compositeAudit?.candidates?.[direction]?.originalAlphaPixels ?? null,
      rebuiltAlphaPixels: state.compositeAudit?.candidates?.[direction]?.rebuiltAlphaPixels ?? null,
      alphaMismatchPixels: state.compositeAudit?.candidates?.[direction]?.alphaMismatchPixels ?? null,
      channelMismatchPixels: state.compositeAudit?.candidates?.[direction]?.channelMismatchPixels ?? null
    }])),
    rawCandidates:state.compositeAudit?.rawCandidates,
    forwardRegions:state.compositeAudit?.candidates?.forward?.regions ?? null,
    forwardMismatchBounds:state.compositeAudit?.candidates?.forward?.mismatchBounds ?? null,
    visualMismatchOver2Ratio:state.compositeAudit?.visualMismatchOver2Ratio,
    warning:state.warning
  }));
  await page.evaluate(() => history.replaceState({}, '', '/spine-scripts/?sa-disable-drop-shadows=1'));
  assert.equal(new URL(page.url()).searchParams.get('sa-disable-drop-shadows'), '1',
    'drop-shadow ablation must retain the installed parser instrumentation without reloading the page');
  await page.locator('#sourceFile').setInputFiles({ name: 'clgb71.psd', mimeType: 'image/vnd.adobe.photoshop', buffer: psd });
  await page.locator('#prepare').click();
  await page.waitForFunction(() => !document.getElementById('processingOverlay')?.classList.contains('show'), null, { timeout: 90000 });
  const shadowAblation = await page.evaluate(() => ({
    disabledShadowCount: window.__saShadowAblationCount ?? 0,
    audit: window.__saPsdAudit || null,
    warning: document.getElementById('layerWarning')?.textContent || ''
  }));
  console.log('PSD_DROP_SHADOW_ABLATION_DIAGNOSTIC', JSON.stringify({
    disabledShadowCount: shadowAblation.disabledShadowCount,
    status: shadowAblation.audit?.status ?? null,
    mismatchRatio: shadowAblation.audit?.mismatchRatio ?? null,
    visualMismatchOver2Ratio: shadowAblation.audit?.visualMismatchOver2Ratio ?? null,
    warning: shadowAblation.warning
  }));
  assert.equal(shadowAblation.disabledShadowCount, 4, 'counterfactual must disable exactly four active drop shadows');
  assert.ok(Number.isFinite(shadowAblation.audit?.visualMismatchOver2Ratio),
    'drop-shadow ablation must report aggregate visual composition parity');
  await page.goto('http://127.0.0.1:4173/spine-scripts/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => !!window.agPsd?.readPsd && !!window.SpineLayerEffects?.rasterizeLayerEffects,
    null, { timeout: 30000 });
  const referenceShadowParity = await page.evaluate(async ({ base64, assets }) => {
    const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
    const parser = window.agPsd || window['ag-psd'];
    const reference = parser.readPsd(bytes.buffer, { skipThumbnail: true, useImageData: true });
    const group = (reference.children || []).find(layer => layer.name === 'Group 1');
    const background = (reference.children || []).find(layer => layer.name === 'Background');
    if (!group || !Array.isArray(group.children) || !background?.imageData || !reference.imageData)
      throw new Error('Independent Drop Shadow PSD fixture is missing its group, background, or merged composite');
    const toCanvas = image => {
      const canvas = document.createElement('canvas');
      canvas.width = image.width; canvas.height = image.height;
      const context = canvas.getContext('2d');
      const pixels = image.data || image.getContext?.('2d')?.getImageData(0, 0, image.width, image.height).data;
      if (!pixels) throw new Error('Independent Drop Shadow PSD fixture layer pixels are unavailable');
      context.putImageData(new ImageData(new Uint8ClampedArray(pixels), image.width, image.height), 0, 0);
      return canvas;
    };
    const pngCanvas = async base64 => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + base64;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
      canvas.getContext('2d').drawImage(image, 0, 0);
      return canvas;
    };
    const [referenceCanvas, backgroundCanvas, childCanvas1, childCanvas2] = await Promise.all([
      pngCanvas(assets['canvas.png']), pngCanvas(assets['layer-0.png']),
      pngCanvas(assets['layer-1.png']), pngCanvas(assets['layer-2.png'])
    ]);
    if (group.children.length !== 2) throw new Error('Independent Drop Shadow group must contain exactly two source layers');
    const visibleChildren = group.children.filter(child => child.hidden !== true);
    const groupLeft = Math.min(...visibleChildren.map(child => child.left || 0));
    const groupTop = Math.min(...visibleChildren.map(child => child.top || 0));
    const groupRight = Math.max(...visibleChildren.map(child => child.right));
    const groupBottom = Math.max(...visibleChildren.map(child => child.bottom));
    const groupCanvas = document.createElement('canvas');
    groupCanvas.width = groupRight - groupLeft; groupCanvas.height = groupBottom - groupTop;
    const groupContext = groupCanvas.getContext('2d');
    const childCanvases = [childCanvas1, childCanvas2];
    for (let index = 0; index < group.children.length; index++) {
      const child = group.children[index];
      if (child.hidden === true) continue;
      const childCanvas = childCanvases[index];
      if (childCanvas.width !== child.right - child.left || childCanvas.height !== child.bottom - child.top)
        throw new Error('Pinned layer PNG dimensions do not match the parsed PSD layer bounds');
      groupContext.globalAlpha = Number.isFinite(child.opacity) ? child.opacity : 1;
      groupContext.drawImage(childCanvas, (child.left || 0) - groupLeft, (child.top || 0) - groupTop);
    }
    groupContext.globalAlpha = 1;
    const resolutionInfo = reference.imageResources?.resolutionInfo;
    const resolutionValue = Number.isFinite(resolutionInfo?.horizontalResolution) && resolutionInfo.horizontalResolution > 0
      ? resolutionInfo.horizontalResolution : null;
    const resolutionDpi = resolutionInfo?.horizontalResolutionUnit === 'PPI'
      ? resolutionValue
      : resolutionInfo?.horizontalResolutionUnit === 'PPCM' && resolutionValue !== null ? resolutionValue * 2.54 : null;
    const resolutionScale = resolutionDpi !== null ? resolutionDpi / 72 : 1;
    const effect = window.SpineLayerEffects.rasterizeLayerEffects({
      width: groupCanvas.width, height: groupCanvas.height,
      data: groupContext.getImageData(0, 0, groupCanvas.width, groupCanvas.height).data,
      effects: group.effects, resolutionScale, globalAngle: reference.imageResources?.globalAngle
    });
    const effectCanvas = document.createElement('canvas');
    effectCanvas.width = effect.width; effectCanvas.height = effect.height;
    effectCanvas.getContext('2d').putImageData(new ImageData(effect.data, effect.width, effect.height), 0, 0);
    const compare = (drawBackgroundFirst, foregroundCanvas, foregroundX, foregroundY) => {
      const output = document.createElement('canvas');
      output.width = reference.width; output.height = reference.height;
      const context = output.getContext('2d');
      if (drawBackgroundFirst) {
        context.drawImage(backgroundCanvas, background.left || 0, background.top || 0);
        context.drawImage(foregroundCanvas, foregroundX, foregroundY);
      } else {
        context.drawImage(foregroundCanvas, foregroundX, foregroundY);
        context.drawImage(backgroundCanvas, background.left || 0, background.top || 0);
      }
      const actual = context.getImageData(0, 0, output.width, output.height).data;
      const expected = referenceCanvas.getContext('2d').getImageData(0, 0, output.width, output.height).data;
      let mismatchPixels = 0, maxChannelDelta = 0, absoluteDeltaSum = 0;
      for (let p = 0; p < actual.length; p += 4) {
        let pixelDelta = 0;
        for (let channel = 0; channel < 3; channel++) {
          const delta = Math.abs(actual[p + channel] - expected[p + channel]);
          if (delta > pixelDelta) pixelDelta = delta;
          if (delta > maxChannelDelta) maxChannelDelta = delta;
          absoluteDeltaSum += delta;
        }
        if (pixelDelta > 2) mismatchPixels++;
      }
      const totalPixels = output.width * output.height;
      return {
        mismatchPixels, mismatchRatio: mismatchPixels / totalPixels,
        matchRatio: 1 - mismatchPixels / totalPixels,
        meanAbsoluteChannelDelta: absoluteDeltaSum / (totalPixels * 3),
        maxChannelDelta
      };
    };
    const emptyCanvas = document.createElement('canvas');
    emptyCanvas.width = reference.width; emptyCanvas.height = reference.height;
    const backgroundOnly = compare(true, emptyCanvas, 0, 0);
    const layerSourceParity = group.children.map((child, index) => {
      const image = child.imageData || child.canvas || null;
      if (!image) return { name: child.name, parsedPixelsAvailable: false };
      const parsedCanvas = toCanvas(image);
      const assetCanvas = childCanvases[index];
      if (parsedCanvas.width !== assetCanvas.width || parsedCanvas.height !== assetCanvas.height)
        return { name: child.name, parsedPixelsAvailable: true, parsedSize: [parsedCanvas.width, parsedCanvas.height], assetSize: [assetCanvas.width, assetCanvas.height], dimensionsMatch: false };
      const parsed = parsedCanvas.getContext('2d').getImageData(0, 0, parsedCanvas.width, parsedCanvas.height).data;
      const asset = assetCanvas.getContext('2d').getImageData(0, 0, assetCanvas.width, assetCanvas.height).data;
      let mismatchPixels = 0, maxChannelDelta = 0;
      for (let p = 0; p < parsed.length; p += 4) {
        let delta = 0;
        for (let channel = 0; channel < 4; channel++) {
          const value = Math.abs(parsed[p + channel] - asset[p + channel]);
          delta = Math.max(delta, value); maxChannelDelta = Math.max(maxChannelDelta, value);
        }
        if (delta > 2) mismatchPixels++;
      }
      return { name: child.name, parsedPixelsAvailable: true, dimensionsMatch: true, mismatchPixels, maxChannelDelta };
    });
    const parsedBackground = background.imageData ? toCanvas(background.imageData) : null;
    let backgroundSourceParity = null;
    if (parsedBackground && parsedBackground.width === backgroundCanvas.width && parsedBackground.height === backgroundCanvas.height) {
      const parsed = parsedBackground.getContext('2d').getImageData(0, 0, parsedBackground.width, parsedBackground.height).data;
      const asset = backgroundCanvas.getContext('2d').getImageData(0, 0, backgroundCanvas.width, backgroundCanvas.height).data;
      let mismatchPixels = 0, maxChannelDelta = 0;
      for (let p = 0; p < parsed.length; p += 4) {
        let delta = 0;
        for (let channel = 0; channel < 4; channel++) {
          const value = Math.abs(parsed[p + channel] - asset[p + channel]);
          delta = Math.max(delta, value); maxChannelDelta = Math.max(maxChannelDelta, value);
        }
        if (delta > 2) mismatchPixels++;
      }
      backgroundSourceParity = { mismatchPixels, maxChannelDelta };
    }
    const baselineOrders = {
      backgroundThenGroup: compare(true, groupCanvas, groupLeft, groupTop),
      groupThenBackground: compare(false, groupCanvas, groupLeft, groupTop)
    };
    const baselineBest = baselineOrders.backgroundThenGroup.mismatchRatio <= baselineOrders.groupThenBackground.mismatchRatio
      ? baselineOrders.backgroundThenGroup : baselineOrders.groupThenBackground;
    const orders = {
      backgroundThenGroup: compare(true, effectCanvas, groupLeft + effect.offset.x, groupTop + effect.offset.y),
      groupThenBackground: compare(false, effectCanvas, groupLeft + effect.offset.x, groupTop + effect.offset.y)
    };
    const best = orders.backgroundThenGroup.mismatchRatio <= orders.groupThenBackground.mismatchRatio
      ? orders.backgroundThenGroup : orders.groupThenBackground;
    const variants = [];
    const variantMaskCandidates = [];
    const globalAngle = Number.isFinite(reference.imageResources?.globalAngle) ? reference.imageResources.globalAngle : 90;
    const negativeChokeEffects = {
      ...group.effects,
      dropShadow: group.effects.dropShadow.map(item => ({
        ...item, choke: item.choke && typeof item.choke === 'object'
          ? { ...item.choke, value: -Math.abs(item.choke.value) }
          : -Math.abs(Number(item.choke) || 0)
      }))
    };
    const negativeChokeEffect = window.SpineLayerEffects.rasterizeLayerEffects({
      width: groupCanvas.width, height: groupCanvas.height,
      data: groupContext.getImageData(0, 0, groupCanvas.width, groupCanvas.height).data,
      effects: negativeChokeEffects, resolutionScale, globalAngle
    });
    const negativeChokeCanvas = document.createElement('canvas');
    negativeChokeCanvas.width = negativeChokeEffect.width; negativeChokeCanvas.height = negativeChokeEffect.height;
    negativeChokeCanvas.getContext('2d').putImageData(
      new ImageData(negativeChokeEffect.data, negativeChokeEffect.width, negativeChokeEffect.height), 0, 0);
    const negativeChokeOrders = {
      backgroundThenGroup: compare(true, negativeChokeCanvas, groupLeft + negativeChokeEffect.offset.x, groupTop + negativeChokeEffect.offset.y),
      groupThenBackground: compare(false, negativeChokeCanvas, groupLeft + negativeChokeEffect.offset.x, groupTop + negativeChokeEffect.offset.y)
    };
    const negativeChokeBest = negativeChokeOrders.backgroundThenGroup.mismatchRatio <= negativeChokeOrders.groupThenBackground.mismatchRatio
      ? negativeChokeOrders.backgroundThenGroup : negativeChokeOrders.groupThenBackground;
    variants.push({
      variant: 'negative-choke', globalAngle, offset: negativeChokeEffect.offset,
      unsupported: negativeChokeEffect.unsupported, orders: negativeChokeOrders, best: negativeChokeBest
    });
    for (const candidateAngle of [(180 - globalAngle + 360) % 360, (360 - globalAngle) % 360, (globalAngle + 180) % 360]) {
      const candidateEffect = window.SpineLayerEffects.rasterizeLayerEffects({
        width: groupCanvas.width, height: groupCanvas.height,
        data: groupContext.getImageData(0, 0, groupCanvas.width, groupCanvas.height).data,
        effects: { ...negativeChokeEffects, dropShadow: negativeChokeEffects.dropShadow.map(item => ({ ...item, angle: candidateAngle, useGlobalLight: false })) },
        resolutionScale, globalAngle: candidateAngle
      });
      const candidateCanvas = document.createElement('canvas');
      candidateCanvas.width = candidateEffect.width; candidateCanvas.height = candidateEffect.height;
      candidateCanvas.getContext('2d').putImageData(new ImageData(candidateEffect.data, candidateEffect.width, candidateEffect.height), 0, 0);
      const candidateOrders = {
        backgroundThenGroup: compare(true, candidateCanvas, groupLeft + candidateEffect.offset.x, groupTop + candidateEffect.offset.y),
        groupThenBackground: compare(false, candidateCanvas, groupLeft + candidateEffect.offset.x, groupTop + candidateEffect.offset.y)
      };
      const candidateBest = candidateOrders.backgroundThenGroup.mismatchRatio <= candidateOrders.groupThenBackground.mismatchRatio
        ? candidateOrders.backgroundThenGroup : candidateOrders.groupThenBackground;
      const candidateName = 'negative-choke-angle-' + candidateAngle;
      variants.push({
        variant: candidateName, globalAngle: candidateAngle, offset: candidateEffect.offset,
        unsupported: candidateEffect.unsupported, orders: candidateOrders, best: candidateBest
      });
      variantMaskCandidates.push({
        variant: candidateName, canvas: candidateCanvas,
        x: groupLeft + candidateEffect.offset.x, y: groupTop + candidateEffect.offset.y
      });
    }
    for (const chokeValue of [-48, -56, 0]) {
      const chokeVariantEffects = {
        ...group.effects,
        dropShadow: group.effects.dropShadow.map(item => ({
          ...item,
          choke: item.choke && typeof item.choke === 'object'
            ? { ...item.choke, value: chokeValue }
            : chokeValue,
          angle: 47, useGlobalLight: false
        }))
      };
      const chokeVariantEffect = window.SpineLayerEffects.rasterizeLayerEffects({
        width: groupCanvas.width, height: groupCanvas.height,
        data: groupContext.getImageData(0, 0, groupCanvas.width, groupCanvas.height).data,
        effects: chokeVariantEffects, resolutionScale, globalAngle: 47
      });
      const chokeVariantCanvas = document.createElement('canvas');
      chokeVariantCanvas.width = chokeVariantEffect.width; chokeVariantCanvas.height = chokeVariantEffect.height;
      chokeVariantCanvas.getContext('2d').putImageData(
        new ImageData(chokeVariantEffect.data, chokeVariantEffect.width, chokeVariantEffect.height), 0, 0);
      const chokeVariantOrders = {
        backgroundThenGroup: compare(true, chokeVariantCanvas, groupLeft + chokeVariantEffect.offset.x, groupTop + chokeVariantEffect.offset.y),
        groupThenBackground: compare(false, chokeVariantCanvas, groupLeft + chokeVariantEffect.offset.x, groupTop + chokeVariantEffect.offset.y)
      };
      const chokeVariantBest = chokeVariantOrders.backgroundThenGroup.mismatchRatio <= chokeVariantOrders.groupThenBackground.mismatchRatio
        ? chokeVariantOrders.backgroundThenGroup : chokeVariantOrders.groupThenBackground;
      const candidateName = 'choke-' + chokeValue + '-angle-47';
      variants.push({
        variant: candidateName, choke: chokeValue, globalAngle: 47, offset: chokeVariantEffect.offset,
        unsupported: chokeVariantEffect.unsupported, orders: chokeVariantOrders, best: chokeVariantBest
      });
      variantMaskCandidates.push({
        variant: candidateName, canvas: chokeVariantCanvas,
        x: groupLeft + chokeVariantEffect.offset.x, y: groupTop + chokeVariantEffect.offset.y
      });
    }
    for (const [sizeValue, chokeValue] of [[65 / 3, -16], [65 / 3, -32], [65 / 2, -48]]) {
      const blurVariantEffects = {
        ...group.effects,
        dropShadow: group.effects.dropShadow.map(item => ({
          ...item,
          size: item.size && typeof item.size === 'object' ? { ...item.size, value: sizeValue } : sizeValue,
          choke: item.choke && typeof item.choke === 'object' ? { ...item.choke, value: chokeValue } : chokeValue,
          angle: 47, useGlobalLight: false
        }))
      };
      const blurVariantEffect = window.SpineLayerEffects.rasterizeLayerEffects({
        width: groupCanvas.width, height: groupCanvas.height,
        data: groupContext.getImageData(0, 0, groupCanvas.width, groupCanvas.height).data,
        effects: blurVariantEffects, resolutionScale, globalAngle: 47
      });
      const blurVariantCanvas = document.createElement('canvas');
      blurVariantCanvas.width = blurVariantEffect.width; blurVariantCanvas.height = blurVariantEffect.height;
      blurVariantCanvas.getContext('2d').putImageData(
        new ImageData(blurVariantEffect.data, blurVariantEffect.width, blurVariantEffect.height), 0, 0);
      const blurVariantOrders = {
        backgroundThenGroup: compare(true, blurVariantCanvas, groupLeft + blurVariantEffect.offset.x, groupTop + blurVariantEffect.offset.y),
        groupThenBackground: compare(false, blurVariantCanvas, groupLeft + blurVariantEffect.offset.x, groupTop + blurVariantEffect.offset.y)
      };
      const blurVariantBest = blurVariantOrders.backgroundThenGroup.mismatchRatio <= blurVariantOrders.groupThenBackground.mismatchRatio
        ? blurVariantOrders.backgroundThenGroup : blurVariantOrders.groupThenBackground;
      const candidateName = 'blur-' + sizeValue.toFixed(2) + '-choke-' + chokeValue + '-angle-47';
      variants.push({
        variant: candidateName, size: sizeValue, choke: chokeValue, globalAngle: 47,
        offset: blurVariantEffect.offset, unsupported: blurVariantEffect.unsupported,
        orders: blurVariantOrders, best: blurVariantBest
      });
      variantMaskCandidates.push({
        variant: candidateName, canvas: blurVariantCanvas,
        x: groupLeft + blurVariantEffect.offset.x, y: groupTop + blurVariantEffect.offset.y
      });
    }
    for (const [sizeValue, chokeValue] of [[65 / 3, 16], [65 / 3, 32], [65 / 2, 16], [65 / 2, 32]]) {
      const spreadVariantEffects = {
        ...group.effects,
        dropShadow: group.effects.dropShadow.map(item => ({
          ...item,
          size: item.size && typeof item.size === 'object' ? { ...item.size, value: sizeValue } : sizeValue,
          choke: item.choke && typeof item.choke === 'object' ? { ...item.choke, value: chokeValue } : chokeValue,
          angle: 47, useGlobalLight: false
        }))
      };
      const spreadVariantEffect = window.SpineLayerEffects.rasterizeLayerEffects({
        width: groupCanvas.width, height: groupCanvas.height,
        data: groupContext.getImageData(0, 0, groupCanvas.width, groupCanvas.height).data,
        effects: spreadVariantEffects, resolutionScale, globalAngle: 47
      });
      const spreadVariantCanvas = document.createElement('canvas');
      spreadVariantCanvas.width = spreadVariantEffect.width; spreadVariantCanvas.height = spreadVariantEffect.height;
      spreadVariantCanvas.getContext('2d').putImageData(
        new ImageData(spreadVariantEffect.data, spreadVariantEffect.width, spreadVariantEffect.height), 0, 0);
      const spreadVariantOrders = {
        backgroundThenGroup: compare(true, spreadVariantCanvas, groupLeft + spreadVariantEffect.offset.x, groupTop + spreadVariantEffect.offset.y),
        groupThenBackground: compare(false, spreadVariantCanvas, groupLeft + spreadVariantEffect.offset.x, groupTop + spreadVariantEffect.offset.y)
      };
      const spreadVariantBest = spreadVariantOrders.backgroundThenGroup.mismatchRatio <= spreadVariantOrders.groupThenBackground.mismatchRatio
        ? spreadVariantOrders.backgroundThenGroup : spreadVariantOrders.groupThenBackground;
      const candidateName = 'blur-' + sizeValue.toFixed(2) + '-choke-' + chokeValue + '-angle-47';
      variants.push({
        variant: candidateName, size: sizeValue, choke: chokeValue, globalAngle: 47,
        offset: spreadVariantEffect.offset, unsupported: spreadVariantEffect.unsupported,
        orders: spreadVariantOrders, best: spreadVariantBest
      });
      variantMaskCandidates.push({
        variant: candidateName, canvas: spreadVariantCanvas,
        x: groupLeft + spreadVariantEffect.offset.x, y: groupTop + spreadVariantEffect.offset.y
      });
    }
    {
      const calibratedEffects = {
        ...group.effects,
        dropShadow: group.effects.dropShadow.map(item => ({
          ...item, size: { ...item.size, value: 65 / 3 },
          choke: { ...item.choke, value: 24 },
          opacity: 0.7, angle: 47, useGlobalLight: false
        }))
      };
      const calibratedEffect = window.SpineLayerEffects.rasterizeLayerEffects({
        width: groupCanvas.width, height: groupCanvas.height,
        data: groupContext.getImageData(0, 0, groupCanvas.width, groupCanvas.height).data,
        effects: calibratedEffects, resolutionScale, globalAngle: 47
      });
      const calibratedCanvas = document.createElement('canvas');
      calibratedCanvas.width = calibratedEffect.width; calibratedCanvas.height = calibratedEffect.height;
      calibratedCanvas.getContext('2d').putImageData(
        new ImageData(calibratedEffect.data, calibratedEffect.width, calibratedEffect.height), 0, 0);
      const calibratedOrders = {
        backgroundThenGroup: compare(true, calibratedCanvas, groupLeft + calibratedEffect.offset.x, groupTop + calibratedEffect.offset.y),
        groupThenBackground: compare(false, calibratedCanvas, groupLeft + calibratedEffect.offset.x, groupTop + calibratedEffect.offset.y)
      };
      const calibratedBest = calibratedOrders.backgroundThenGroup.mismatchRatio <= calibratedOrders.groupThenBackground.mismatchRatio
        ? calibratedOrders.backgroundThenGroup : calibratedOrders.groupThenBackground;
      variants.push({
        variant: 'calibrated-size-21.67-choke-24-opacity-0.70-angle-47',
        size: 65 / 3, choke: 24, opacity: 0.7, globalAngle: 47,
        offset: calibratedEffect.offset, unsupported: calibratedEffect.unsupported,
        orders: calibratedOrders, best: calibratedBest
      });
      variantMaskCandidates.push({
        variant: 'calibrated-size-21.67-choke-24-opacity-0.70-angle-47',
        canvas: calibratedCanvas, x: groupLeft + calibratedEffect.offset.x, y: groupTop + calibratedEffect.offset.y
      });
    }
    {
      const parsedChokeEffects = {
        ...group.effects,
        dropShadow: group.effects.dropShadow.map(item => ({
          ...item, size: { ...item.size, value: 65 / 3 },
          angle: 47, useGlobalLight: false
        }))
      };
      const parsedChokeEffect = window.SpineLayerEffects.rasterizeLayerEffects({
        width: groupCanvas.width, height: groupCanvas.height,
        data: groupContext.getImageData(0, 0, groupCanvas.width, groupCanvas.height).data,
        effects: parsedChokeEffects, resolutionScale, globalAngle: 47
      });
      const parsedChokeCanvas = document.createElement('canvas');
      parsedChokeCanvas.width = parsedChokeEffect.width; parsedChokeCanvas.height = parsedChokeEffect.height;
      parsedChokeCanvas.getContext('2d').putImageData(
        new ImageData(parsedChokeEffect.data, parsedChokeEffect.width, parsedChokeEffect.height), 0, 0);
      const parsedChokeOrders = {
        backgroundThenGroup: compare(true, parsedChokeCanvas, groupLeft + parsedChokeEffect.offset.x, groupTop + parsedChokeEffect.offset.y),
        groupThenBackground: compare(false, parsedChokeCanvas, groupLeft + parsedChokeEffect.offset.x, groupTop + parsedChokeEffect.offset.y)
      };
      const parsedChokeBest = parsedChokeOrders.backgroundThenGroup.mismatchRatio <= parsedChokeOrders.groupThenBackground.mismatchRatio
        ? parsedChokeOrders.backgroundThenGroup : parsedChokeOrders.groupThenBackground;
      variants.push({
        variant: 'blur-21.67-parsed-choke-64-angle-47',
        size: 65 / 3, choke: group.effects.dropShadow[0].choke, globalAngle: 47,
        offset: parsedChokeEffect.offset, unsupported: parsedChokeEffect.unsupported,
        orders: parsedChokeOrders, best: parsedChokeBest
      });
      variantMaskCandidates.push({
        variant: 'blur-21.67-parsed-choke-64-angle-47',
        canvas: parsedChokeCanvas, x: groupLeft + parsedChokeEffect.offset.x, y: groupTop + parsedChokeEffect.offset.y
      });
    }
    for (const opacityValue of [0.9, 1]) {
      const opacityVariantEffects = {
        ...group.effects,
        dropShadow: group.effects.dropShadow.map(item => ({
          ...item, size: { ...item.size, value: 65 / 3 },
          choke: { ...item.choke, value: 16 }, opacity: opacityValue,
          angle: 47, useGlobalLight: false
        }))
      };
      const opacityVariantEffect = window.SpineLayerEffects.rasterizeLayerEffects({
        width: groupCanvas.width, height: groupCanvas.height,
        data: groupContext.getImageData(0, 0, groupCanvas.width, groupCanvas.height).data,
        effects: opacityVariantEffects, resolutionScale, globalAngle: 47
      });
      const opacityVariantCanvas = document.createElement('canvas');
      opacityVariantCanvas.width = opacityVariantEffect.width; opacityVariantCanvas.height = opacityVariantEffect.height;
      opacityVariantCanvas.getContext('2d').putImageData(
        new ImageData(opacityVariantEffect.data, opacityVariantEffect.width, opacityVariantEffect.height), 0, 0);
      const opacityVariantOrders = {
        backgroundThenGroup: compare(true, opacityVariantCanvas, groupLeft + opacityVariantEffect.offset.x, groupTop + opacityVariantEffect.offset.y),
        groupThenBackground: compare(false, opacityVariantCanvas, groupLeft + opacityVariantEffect.offset.x, groupTop + opacityVariantEffect.offset.y)
      };
      const opacityVariantBest = opacityVariantOrders.backgroundThenGroup.mismatchRatio <= opacityVariantOrders.groupThenBackground.mismatchRatio
        ? opacityVariantOrders.backgroundThenGroup : opacityVariantOrders.groupThenBackground;
      const candidateName = 'blur-21.67-choke-16-opacity-' + opacityValue + '-angle-47';
      variants.push({
        variant: candidateName, size: 65 / 3, choke: 16, opacity: opacityValue, globalAngle: 47,
        offset: opacityVariantEffect.offset, unsupported: opacityVariantEffect.unsupported,
        orders: opacityVariantOrders, best: opacityVariantBest
      });
      variantMaskCandidates.push({
        variant: candidateName, canvas: opacityVariantCanvas,
        x: groupLeft + opacityVariantEffect.offset.x, y: groupTop + opacityVariantEffect.offset.y
      });
    }
    {
      const fineBlurEffects = {
        ...group.effects,
        dropShadow: group.effects.dropShadow.map(item => ({
          ...item, size: { ...item.size, value: 65 / 4 },
          choke: { ...item.choke, value: 12 }, opacity: 1,
          angle: 47, useGlobalLight: false
        }))
      };
      const fineBlurEffect = window.SpineLayerEffects.rasterizeLayerEffects({
        width: groupCanvas.width, height: groupCanvas.height,
        data: groupContext.getImageData(0, 0, groupCanvas.width, groupCanvas.height).data,
        effects: fineBlurEffects, resolutionScale, globalAngle: 47
      });
      const fineBlurCanvas = document.createElement('canvas');
      fineBlurCanvas.width = fineBlurEffect.width; fineBlurCanvas.height = fineBlurEffect.height;
      fineBlurCanvas.getContext('2d').putImageData(
        new ImageData(fineBlurEffect.data, fineBlurEffect.width, fineBlurEffect.height), 0, 0);
      const fineBlurOrders = {
        backgroundThenGroup: compare(true, fineBlurCanvas, groupLeft + fineBlurEffect.offset.x, groupTop + fineBlurEffect.offset.y),
        groupThenBackground: compare(false, fineBlurCanvas, groupLeft + fineBlurEffect.offset.x, groupTop + fineBlurEffect.offset.y)
      };
      const fineBlurBest = fineBlurOrders.backgroundThenGroup.mismatchRatio <= fineBlurOrders.groupThenBackground.mismatchRatio
        ? fineBlurOrders.backgroundThenGroup : fineBlurOrders.groupThenBackground;
      variants.push({
        variant: 'blur-16.25-choke-12-opacity-1-angle-47',
        size: 65 / 4, choke: 12, opacity: 1, globalAngle: 47,
        offset: fineBlurEffect.offset, unsupported: fineBlurEffect.unsupported,
        orders: fineBlurOrders, best: fineBlurBest
      });
      variantMaskCandidates.push({
        variant: 'blur-16.25-choke-12-opacity-1-angle-47',
        canvas: fineBlurCanvas, x: groupLeft + fineBlurEffect.offset.x, y: groupTop + fineBlurEffect.offset.y
      });
    }
    {
      const compactBlurEffects = {
        ...group.effects,
        dropShadow: group.effects.dropShadow.map(item => ({
          ...item, size: { ...item.size, value: 65 / 4 },
          choke: { ...item.choke, value: 20 }, opacity: 1,
          angle: 47, useGlobalLight: false
        }))
      };
      const compactBlurEffect = window.SpineLayerEffects.rasterizeLayerEffects({
        width: groupCanvas.width, height: groupCanvas.height,
        data: groupContext.getImageData(0, 0, groupCanvas.width, groupCanvas.height).data,
        effects: compactBlurEffects, resolutionScale, globalAngle: 47
      });
      const compactBlurCanvas = document.createElement('canvas');
      compactBlurCanvas.width = compactBlurEffect.width; compactBlurCanvas.height = compactBlurEffect.height;
      compactBlurCanvas.getContext('2d').putImageData(
        new ImageData(compactBlurEffect.data, compactBlurEffect.width, compactBlurEffect.height), 0, 0);
      const compactBlurOrders = {
        backgroundThenGroup: compare(true, compactBlurCanvas, groupLeft + compactBlurEffect.offset.x, groupTop + compactBlurEffect.offset.y),
        groupThenBackground: compare(false, compactBlurCanvas, groupLeft + compactBlurEffect.offset.x, groupTop + compactBlurEffect.offset.y)
      };
      const compactBlurBest = compactBlurOrders.backgroundThenGroup.mismatchRatio <= compactBlurOrders.groupThenBackground.mismatchRatio
        ? compactBlurOrders.backgroundThenGroup : compactBlurOrders.groupThenBackground;
      variants.push({
        variant: 'blur-16.25-choke-20-opacity-1-angle-47',
        size: 65 / 4, choke: 20, opacity: 1, globalAngle: 47,
        offset: compactBlurEffect.offset, unsupported: compactBlurEffect.unsupported,
        orders: compactBlurOrders, best: compactBlurBest
      });
      variantMaskCandidates.push({
        variant: 'blur-16.25-choke-20-opacity-1-angle-47',
        canvas: compactBlurCanvas, x: groupLeft + compactBlurEffect.offset.x, y: groupTop + compactBlurEffect.offset.y
      });
    }
    {
      const tunedEffects = {
        ...group.effects,
        dropShadow: group.effects.dropShadow.map(item => ({
          ...item, size: { ...item.size, value: 18 },
          choke: { ...item.choke, value: 18 }, opacity: 1,
          angle: 47, useGlobalLight: false
        }))
      };
      const tunedEffect = window.SpineLayerEffects.rasterizeLayerEffects({
        width: groupCanvas.width, height: groupCanvas.height,
        data: groupContext.getImageData(0, 0, groupCanvas.width, groupCanvas.height).data,
        effects: tunedEffects, resolutionScale, globalAngle: 47
      });
      const tunedCanvas = document.createElement('canvas');
      tunedCanvas.width = tunedEffect.width; tunedCanvas.height = tunedEffect.height;
      tunedCanvas.getContext('2d').putImageData(
        new ImageData(tunedEffect.data, tunedEffect.width, tunedEffect.height), 0, 0);
      const tunedOrders = {
        backgroundThenGroup: compare(true, tunedCanvas, groupLeft + tunedEffect.offset.x, groupTop + tunedEffect.offset.y),
        groupThenBackground: compare(false, tunedCanvas, groupLeft + tunedEffect.offset.x, groupTop + tunedEffect.offset.y)
      };
      const tunedBest = tunedOrders.backgroundThenGroup.mismatchRatio <= tunedOrders.groupThenBackground.mismatchRatio
        ? tunedOrders.backgroundThenGroup : tunedOrders.groupThenBackground;
      variants.push({
        variant: 'blur-18-choke-18-opacity-1-angle-47',
        size: 18, choke: 18, opacity: 1, globalAngle: 47,
        offset: tunedEffect.offset, unsupported: tunedEffect.unsupported,
        orders: tunedOrders, best: tunedBest
      });
      variantMaskCandidates.push({
        variant: 'blur-18-choke-18-opacity-1-angle-47',
        canvas: tunedCanvas, x: groupLeft + tunedEffect.offset.x, y: groupTop + tunedEffect.offset.y
      });
    }
    const bestOverall = variants.reduce((bestVariant, variant) =>
      !bestVariant || variant.best.mismatchRatio < bestVariant.best.mismatchRatio ? variant : bestVariant, null);
    const makeComposite = (foregroundCanvas, x, y) => {
      const output = document.createElement('canvas');
      output.width = reference.width; output.height = reference.height;
      const context = output.getContext('2d');
      context.drawImage(backgroundCanvas, background.left || 0, background.top || 0);
      context.drawImage(foregroundCanvas, x, y);
      return context.getImageData(0, 0, output.width, output.height).data;
    };
    const baselineData = makeComposite(groupCanvas, groupLeft, groupTop);
    const referenceData = referenceCanvas.getContext('2d').getImageData(0, 0, reference.width, reference.height).data;
    const sourceRects = group.children.filter(child => child.hidden !== true).map(child => ({
      left: child.left || 0, top: child.top || 0, right: child.right, bottom: child.bottom
    }));
    const outsideSource = (x, y) => !sourceRects.some(rect => x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom);
    let expectedShadowPixels = 0, expectedLeft = reference.width, expectedTop = reference.height, expectedRight = -1, expectedBottom = -1;
    const expectedMask = new Uint8Array(reference.width * reference.height);
    for (let y = 0; y < reference.height; y++) for (let x = 0; x < reference.width; x++) {
      if (!outsideSource(x, y)) continue;
      const p = (y * reference.width + x) * 4;
      const delta = Math.max(Math.abs(referenceData[p] - baselineData[p]),
        Math.abs(referenceData[p + 1] - baselineData[p + 1]),
        Math.abs(referenceData[p + 2] - baselineData[p + 2]));
      if (delta > 2) {
        expectedMask[y * reference.width + x] = 1;
        expectedShadowPixels++;
        expectedLeft = Math.min(expectedLeft, x); expectedTop = Math.min(expectedTop, y);
        expectedRight = Math.max(expectedRight, x); expectedBottom = Math.max(expectedBottom, y);
      }
    }
    const shadowMaskMetrics = (foregroundCanvas, x, y) => {
      const actualData = makeComposite(foregroundCanvas, x, y);
      let actualPixels = 0, intersection = 0, actualLeft = reference.width, actualTop = reference.height, actualRight = -1, actualBottom = -1;
      for (let py = 0; py < reference.height; py++) for (let px = 0; px < reference.width; px++) {
        if (!outsideSource(px, py)) continue;
        const index = py * reference.width + px, p = index * 4;
        const delta = Math.max(Math.abs(actualData[p] - baselineData[p]),
          Math.abs(actualData[p + 1] - baselineData[p + 1]),
          Math.abs(actualData[p + 2] - baselineData[p + 2]));
        if (delta > 2) {
          actualPixels++;
          if (expectedMask[index]) intersection++;
          actualLeft = Math.min(actualLeft, px); actualTop = Math.min(actualTop, py);
          actualRight = Math.max(actualRight, px); actualBottom = Math.max(actualBottom, py);
        }
      }
      const union = expectedShadowPixels + actualPixels - intersection;
      return {
        expectedPixels: expectedShadowPixels, actualPixels, intersection, union,
        intersectionOverUnion: union ? intersection / union : 1,
        expectedBounds: expectedShadowPixels ? { left: expectedLeft, top: expectedTop, right: expectedRight, bottom: expectedBottom } : null,
        actualBounds: actualPixels ? { left: actualLeft, top: actualTop, right: actualRight, bottom: actualBottom } : null
      };
    };
    const variantShadowMasks = variantMaskCandidates.map(candidate => ({
      variant: candidate.variant, ...shadowMaskMetrics(candidate.canvas, candidate.x, candidate.y)
    }));
    const variantColorMetrics = variantMaskCandidates.map(candidate => {
      const actual = makeComposite(candidate.canvas, candidate.x, candidate.y);
      let expectedMaskPixels = 0, mismatchPixels = 0, absoluteDelta = 0;
      let expectedAlphaSum = 0, actualAlphaSum = 0;
      const effectColor = group.effects.dropShadow[0].color;
      const channelDelta = [0, 0, 0], signedChannelDelta = [0, 0, 0];
      for (let index = 0; index < expectedMask.length; index++) {
        if (!expectedMask[index]) continue;
        expectedMaskPixels++;
        const p = index * 4;
        let pixelDelta = 0, expectedAlpha = 0, actualAlpha = 0;
        for (let channel = 0; channel < 3; channel++) {
          const delta = actual[p + channel] - referenceData[p + channel];
          channelDelta[channel] += Math.abs(delta);
          signedChannelDelta[channel] += delta;
          pixelDelta = Math.max(pixelDelta, Math.abs(delta));
          absoluteDelta += Math.abs(delta);
          const denominator = 255 - effectColor[['r', 'g', 'b'][channel]];
          if (denominator > 0) {
            expectedAlpha += (255 - referenceData[p + channel]) / denominator;
            actualAlpha += (255 - actual[p + channel]) / denominator;
          }
        }
        expectedAlphaSum += expectedAlpha / 3;
        actualAlphaSum += actualAlpha / 3;
        if (pixelDelta > 2) mismatchPixels++;
      }
      return {
        variant: candidate.variant, expectedMaskPixels, mismatchPixels,
        mismatchRatio: expectedMaskPixels ? mismatchPixels / expectedMaskPixels : 0,
        meanAbsoluteChannelDelta: expectedMaskPixels ? absoluteDelta / (expectedMaskPixels * 3) : 0,
        meanAbsoluteRgbDelta: channelDelta.map(value => expectedMaskPixels ? value / expectedMaskPixels : 0),
        meanSignedRgbDelta: signedChannelDelta.map(value => expectedMaskPixels ? value / expectedMaskPixels : 0),
        meanExpectedShadowAlpha: expectedMaskPixels ? expectedAlphaSum / expectedMaskPixels : 0,
        meanActualShadowAlpha: expectedMaskPixels ? actualAlphaSum / expectedMaskPixels : 0
      };
    });
    const activeShadowCount = (Array.isArray(group.effects?.dropShadow) ? group.effects.dropShadow : [group.effects?.dropShadow])
      .filter(item => item?.enabled === true).length;
    return {
      width: reference.width, height: reference.height, childCount: group.children.length,
      activeShadowCount, effectScale: group.effects?.scale ?? null, resolutionInfo, resolutionScale,
      globalAngle: reference.imageResources?.globalAngle, globalAltitude: reference.imageResources?.globalAltitude,
      effectParameters: (Array.isArray(group.effects?.dropShadow) ? group.effects.dropShadow : [group.effects?.dropShadow]).filter(Boolean).map(item => ({
        size: item.size, distance: item.distance, choke: item.choke, angle: item.angle,
        opacity: item.opacity, blendMode: item.blendMode, color: item.color,
        choke: item.choke, useGlobalLight: item.useGlobalLight
      })),
      applied: effect.applied, unsupported: effect.unsupported, offset: effect.offset,
      baselineOnly: backgroundOnly, backgroundSourceParity, layerSourceParity,
      baselineOrders, baselineBest, orders, best, variants, bestOverall, variantShadowMasks, variantColorMetrics,
      negativeChokeShadowMask: shadowMaskMetrics(negativeChokeCanvas, groupLeft + negativeChokeEffect.offset.x, groupTop + negativeChokeEffect.offset.y),
      expectedShadowMask: { pixels: expectedShadowPixels, bounds: expectedShadowPixels ? { left: expectedLeft, top: expectedTop, right: expectedRight, bottom: expectedBottom } : null },
      actualShadowMask: shadowMaskMetrics(effectCanvas, groupLeft + effect.offset.x, groupTop + effect.offset.y)
    };
  }, { base64: referencePsd.toString('base64'), assets: referenceAssets });
  console.log('INDEPENDENT_REAL_PSD_DROP_SHADOW_PARITY', JSON.stringify(referenceShadowParity));
  assert.equal(referenceShadowParity.activeShadowCount, 1, 'independent PSD fixture must contain one enabled Drop Shadow');
  assert.ok(referenceShadowParity.applied.includes('dropShadow'), 'Drop Shadow rasterizer must apply the independent PSD effect');
  assert.deepEqual(referenceShadowParity.unsupported, [], 'independent PSD Drop Shadow parameters must be supported');
  assert.ok(referenceShadowParity.best.matchRatio >= 0.95,
    'real PSD Drop Shadow render must reach at least 95 percent composite parity; observed ' + referenceShadowParity.best.matchRatio);
  assert.equal(state.previewVisible, true, 'real PSD composite preview must be visible');
  assert.match(state.layers, /38 raster/, 'pinned PSD must retain all 38 source raster layers; observed count: ' + (state.dropShadowDiagnostic?.summary?.layerCount ?? 'unknown'));
  assert.equal(state.dropShadowDiagnostic?.summary?.layerCount, 38, 'diagnostic must preserve all source layers');
  assert.equal(state.dropShadowDiagnostic?.layerInventory?.length, 38, 'numeric layer inventory must cover every source layer');
  assert.ok(state.dropShadowDiagnostic.layerInventory.every(layer => Number.isInteger(layer.alphaPixels) &&
    Number.isInteger(layer.opaquePixels) && Number.isInteger(layer.partialAlphaPixels) &&
    Number.isInteger(layer.pixelBufferLength) && typeof layer.transparencyShapesLayer === 'boolean' &&
    typeof layer.blendClippendElements === 'boolean' && typeof layer.blendInteriorElements === 'boolean' &&
    typeof layer.hasBlendingRanges === 'boolean' && Number.isInteger(layer.blendingRangeCount) &&
    typeof layer.hasAnimationFrames === 'boolean' && Number.isInteger(layer.filterEffectsMaskCount)),
    'layer inventory must contain numeric alpha aggregates and safe compositing flags only');
  assert.equal(state.dropShadowDiagnostic?.summary?.smartObjectCount, 4, 'four Smart Object layers must be identified');
  assert.equal(typeof state.dropShadowDiagnostic?.document?.globalLayerMaskInfo?.present, 'boolean',
    'safe document diagnostic must report global layer mask presence');
  assert.ok(Number.isInteger(state.dropShadowDiagnostic?.document?.layerComps?.count),
    'safe document diagnostic must report layer-composition count');
  assert.ok(Number.isInteger(state.dropShadowDiagnostic?.document?.manualAlphaAudit?.mismatchPixels) &&
    Number.isInteger(state.dropShadowDiagnostic?.document?.manualAlphaAudit?.mismatchOver1Pixels),
    'independent layer alpha compositing audit must report aggregate-only parity');
  assert.ok(Number.isInteger(state.dropShadowDiagnostic?.document?.compositeChannels?.count) &&
    Number.isInteger(state.dropShadowDiagnostic?.document?.compositeChannels?.alphaChannelNameCount) &&
    typeof state.dropShadowDiagnostic?.document?.compositeChannels?.firstAlphaChannelIsTransparency === 'boolean' &&
    typeof state.dropShadowDiagnostic?.document?.compositeChannels?.headerGlobalAlphaFlag === 'boolean' &&
    Number.isInteger(state.dropShadowDiagnostic.document.compositeChannels.signedLayerCount),
    'safe document diagnostic must describe PSD composite alpha-channel semantics from the layer-info header');
  assert.equal(state.dropShadowDiagnostic?.document?.compositeDecodeParity?.alphaMismatchPixels, 0,
    'ag-psd ImageData and Canvas composite decode paths must preserve alpha identically');
  assert.ok(Number.isInteger(state.dropShadowDiagnostic?.document?.compositeDecodeParity?.transparentRgbMismatchPixels) &&
    Number.isInteger(state.dropShadowDiagnostic?.document?.compositeDecodeParity?.partialAlphaRgbMismatchPixels) &&
    Number.isInteger(state.dropShadowDiagnostic?.document?.compositeDecodeParity?.opaqueRgbMismatchPixels),
    'composite decode diagnostics must classify RGB differences by alpha without exposing pixels');
  assert.equal(state.dropShadowDiagnostic?.layers?.length, 4, 'all four drop-shadow records must be discovered');
  assert.ok(state.dropShadowDiagnostic.layers.every(layer => typeof layer.effectsDisabled === 'boolean' &&
    layer.dropShadow.every(effect => typeof effect.enabled === 'boolean')),
    'safe diagnostic must capture effect-level enabled flags and layer-level disabled state');
  const forwardAudit = state.compositeAudit?.candidates?.forward;
  assert.ok(Array.isArray(forwardAudit?.regions) && forwardAudit.regions.length === 9,
    'composition audit must report a 3×3 numeric mismatch map');
  assert.ok(forwardAudit?.mismatchBounds && ['left','top','right','bottom'].every(key =>
    Number.isInteger(forwardAudit.mismatchBounds[key])),
    'composition audit must report numeric mismatch bounds without pixel samples');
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
  console.log('REAL_PSD_BROWSER_FAIL_CLOSED_REGRESSION_PASS', JSON.stringify({
    status: state.compositeAudit?.status || 'missing',
    layerCount: state.dropShadowDiagnostic?.summary?.layerCount ?? null,
    smartObjectCount: state.dropShadowDiagnostic?.summary?.smartObjectCount ?? null,
    smartObjectRasterCount: state.dropShadowDiagnostic?.summary?.smartObjectRasterCount ?? null,
    shadowLayerCount: state.dropShadowDiagnostic?.layers?.length ?? null,
    mismatchRatio: state.compositeAudit?.mismatchRatio ?? null,
    visualMismatchOver2Ratio: state.compositeAudit?.visualMismatchOver2Ratio ?? null,
    warningVisible: state.warningVisible,
    animateDisabled: state.animateDisabled
  }));
  }
} finally {
  await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
