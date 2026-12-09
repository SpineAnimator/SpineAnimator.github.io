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
  await page.addInitScript(() => {
    window.__SA_DEBUG_PSD__ = true;
    window.__saImageDataConstructorAudit = [];
    const NativeImageData = window.ImageData;
    window.ImageData = new Proxy(NativeImageData, { construct(target, args) {
      const data = args[0], width = args[1], height = args[2];
      if (ArrayBuffer.isView(data) && Number.isInteger(width) && Number.isInteger(height) &&
          data.length !== width * height * 4) {
        window.__saImageDataConstructorAudit.push({
          dataType: data.constructor?.name || 'TypedArray', dataLength: data.length,
          width, height, expectedLength: width * height * 4,
          byteLength: data.byteLength, bytesPerElement: data.BYTES_PER_ELEMENT || null
        });
      }
      return Reflect.construct(target, args, target);
    }});
  });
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
      const safeColor = value => value && typeof value === 'object' ? {
        r: Number.isFinite(value.r) ? value.r : null,
        g: Number.isFinite(value.g) ? value.g : null,
        b: Number.isFinite(value.b) ? value.b : null,
        a: Number.isFinite(value.a) ? value.a : null
      } : null;
      window.__saPsdProvenance = {
        width: psd.width, height: psd.height,
        colorMode: psd.colorMode ?? null, bitsPerChannel: psd.bitsPerChannel ?? null,
        channels: psd.channels ?? null,
        artboards: psd.artboards ? {
          count: Number.isFinite(psd.artboards.count) ? psd.artboards.count : null,
          docDefaultNewArtboardBackgroundColor: safeColor(psd.artboards.docDefaultNewArtboardBackgroundColor),
          docDefaultNewArtboardBackgroundType: psd.artboards.docDefaultNewArtboardBackgroundType ?? null
        } : null,
        compositorUsed: psd.compositorUsed ? {
          engine: psd.compositorUsed.engine ?? null,
          version: psd.compositorUsed.version ?? null,
          photoshopVersion: psd.compositorUsed.photoshopVersion ?? null,
          enableCompCore: psd.compositorUsed.enableCompCore ?? null,
          enableCompCoreGPU: psd.compositorUsed.enableCompCoreGPU ?? null,
          enableCompCoreThreads: psd.compositorUsed.enableCompCoreThreads ?? null,
          compCoreSupport: psd.compositorUsed.compCoreSupport ?? null,
          compCoreGPUSupport: psd.compositorUsed.compCoreGPUSupport ?? null
        } : null,
        imageResources: psd.imageResources ? {
          keys: Object.keys(psd.imageResources).sort(),
          backgroundColor: safeColor(psd.imageResources.backgroundColor),
          versionInfo: psd.imageResources.versionInfo ? {
            writerName: psd.imageResources.versionInfo.writerName ?? null,
            readerName: psd.imageResources.versionInfo.readerName ?? null,
            fileVersion: psd.imageResources.versionInfo.fileVersion ?? null,
            hasRealMergedData: psd.imageResources.versionInfo.hasRealMergedData ?? null
          } : null,
          globalAngle: psd.imageResources.globalAngle ?? null,
          globalAltitude: psd.imageResources.globalAltitude ?? null,
          alphaChannelNames: psd.imageResources.alphaChannelNames ?? null,
          alphaIdentifiers: psd.imageResources.alphaIdentifiers ?? null,
          alphaChannelDisplayInfo: Array.isArray(psd.imageResources.alphaChannelDisplayInfo)
            ? psd.imageResources.alphaChannelDisplayInfo.map(item => ({
                kind: item.kind ?? null,
                opacity: Number.isFinite(item.opacity) ? item.opacity : null,
                color: item.color ? {
                  r: item.color.r ?? null, g: item.color.g ?? null, b: item.color.b ?? null,
                  a: item.color.a ?? null
                } : null,
                rawColor: item.rawColor ? {
                  colorSpace: item.rawColor.colorSpace ?? null,
                  values: Array.isArray(item.rawColor.values) ? item.rawColor.values : null
                } : null
              }))
            : null
        } : null
      };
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
      const effectAwareAlpha = new Uint8ClampedArray(psd.width * psd.height);
      const effectAwareAlphaStats = {
        rasterizedLayerCount: 0, effectLayerCount: 0, unsupportedEffectCount: 0,
        invalidBufferCount: 0, rasterizerErrorCount: 0
      };
      const compositeAlphaWithLayerEffects = layers => {
        for (const layer of layers || []) {
          if (layer.hidden === true) continue;
          if (Array.isArray(layer.children) && layer.children.length) {
            compositeAlphaWithLayerEffects(layer.children);
            continue;
          }
          const image = layer.imageData || null;
          if (!image?.data || !Number.isInteger(image.width) || !Number.isInteger(image.height)) continue;
          const opacityValue = Number.isFinite(layer.opacity) ? Number(layer.opacity) : 1;
          const opacity = Math.max(0, Math.min(1, opacityValue > 1 ? opacityValue / 255 : opacityValue));
          const pixels = new Uint8ClampedArray(image.data);
          if (opacity !== 1) {
            for (let p = 3; p < pixels.length; p += 4) pixels[p] = pixels[p] * opacity;
          }
          let result;
          try {
            if (!window.SpineLayerEffects?.rasterizeLayerEffects) {
              effectAwareAlphaStats.rasterizerErrorCount++;
              continue;
            }
            result = window.SpineLayerEffects.rasterizeLayerEffects({
              width: image.width, height: image.height, data: pixels, effects: layer.effects
            });
          } catch {
            effectAwareAlphaStats.rasterizerErrorCount++;
            continue;
          }
          if (!result?.data || !Number.isInteger(result.width) || !Number.isInteger(result.height) ||
              result.width < 1 || result.height < 1 || result.data.length !== result.width * result.height * 4) {
            effectAwareAlphaStats.invalidBufferCount++;
            continue;
          }
          effectAwareAlphaStats.rasterizedLayerCount++;
          if (result.applied?.length) effectAwareAlphaStats.effectLayerCount++;
          effectAwareAlphaStats.unsupportedEffectCount += result.unsupported?.length || 0;
          const offset = result.offset || { x: 0, y: 0 };
          const left = (Number.isFinite(layer.left) ? layer.left : 0) + (Number(offset.x) || 0);
          const top = (Number.isFinite(layer.top) ? layer.top : 0) + (Number(offset.y) || 0);
          for (let sy = 0; sy < result.height; sy++) {
            const y = top + sy;
            if (y < 0 || y >= psd.height) continue;
            for (let sx = 0; sx < result.width; sx++) {
              const x = left + sx;
              if (x < 0 || x >= psd.width) continue;
              const sourceAlpha = result.data[(sy * result.width + sx) * 4 + 3];
              const index = y * psd.width + x;
              const destinationAlpha = effectAwareAlpha[index];
              effectAwareAlpha[index] = Math.round(sourceAlpha + destinationAlpha * (1 - sourceAlpha / 255));
            }
          }
        }
      };
      compositeAlphaWithLayerEffects(psd.children);
      const alphaLeaves = (psd.children || []).filter(layer =>
        layer.hidden !== true && layer.imageData?.data &&
        Number.isInteger(layer.imageData.width) && Number.isInteger(layer.imageData.height));
      const alphaPixelCount = psd.width * psd.height;
      const transparencyProduct = new Float64Array(alphaPixelCount);
      transparencyProduct.fill(1);
      const zeroTransparencyFactors = new Uint8Array(alphaPixelCount);
      for (const layer of alphaLeaves) {
        const image = layer.imageData, pixels = image.data;
        const left = Number.isFinite(layer.left) ? layer.left : 0;
        const top = Number.isFinite(layer.top) ? layer.top : 0;
        const opacityValue = Number.isFinite(layer.opacity) ? layer.opacity : 1;
        const opacity = opacityValue <= 1 ? opacityValue : opacityValue / 255;
        for (let sy = 0; sy < image.height; sy++) {
          const y = top + sy;
          if (y < 0 || y >= psd.height) continue;
          for (let sx = 0; sx < image.width; sx++) {
            const x = left + sx;
            if (x < 0 || x >= psd.width) continue;
            const sourceAlpha = pixels[(sy * image.width + sx) * 4 + 3] * opacity;
            const factor = 1 - sourceAlpha / 255;
            const index = y * psd.width + x;
            if (factor === 0) zeroTransparencyFactors[index]++;
            else transparencyProduct[index] *= factor;
          }
        }
      }
      const mergedAlphaForOmission = psd.imageData?.data || null;
      const alphaOmissionMetrics = [];
      if (mergedAlphaForOmission) for (let omittedIndex = 0; omittedIndex < alphaLeaves.length; omittedIndex++) {
        const omitted = alphaLeaves[omittedIndex], image = omitted.imageData, pixels = image.data;
        const left = Number.isFinite(omitted.left) ? omitted.left : 0;
        const top = Number.isFinite(omitted.top) ? omitted.top : 0;
        const opacityValue = Number.isFinite(omitted.opacity) ? omitted.opacity : 1;
        const opacity = opacityValue <= 1 ? opacityValue : opacityValue / 255;
        let mismatchPixels = 0, mismatchOver1Pixels = 0, alphaPixels = 0;
        for (let y = 0; y < psd.height; y++) {
          const sy = y - top;
          for (let x = 0; x < psd.width; x++) {
            const sx = x - left;
            let factor = 1;
            if (sy >= 0 && sy < image.height && sx >= 0 && sx < image.width) {
              const sourceAlpha = pixels[(sy * image.width + sx) * 4 + 3] * opacity;
              factor = 1 - sourceAlpha / 255;
            }
            const index = y * psd.width + x;
            const zeroCount = zeroTransparencyFactors[index];
            const otherProduct = factor === 0
              ? (zeroCount === 1 ? transparencyProduct[index] : 0)
              : (zeroCount === 0 ? transparencyProduct[index] / factor : 0);
            const expectedAlpha = Math.round((1 - otherProduct) * 255);
            const delta = Math.abs(mergedAlphaForOmission[index * 4 + 3] - expectedAlpha);
            if (expectedAlpha > 0) alphaPixels++;
            if (delta > 0) mismatchPixels++;
            if (delta > 1) mismatchOver1Pixels++;
          }
        }
        alphaOmissionMetrics.push({ index: omittedIndex, alphaPixels, mismatchPixels, mismatchOver1Pixels });
      }
      alphaOmissionMetrics.sort((a, b) => a.mismatchPixels - b.mismatchPixels);
      const totalTransparencyMismatch = (() => {
        if (!mergedAlphaForOmission) return null;
        let mismatchPixels = 0, mismatchOver1Pixels = 0;
        for (let index = 0; index < alphaPixelCount; index++) {
          const zeroCount = zeroTransparencyFactors[index];
          const expectedAlpha = Math.round((1 - (zeroCount ? 0 : transparencyProduct[index])) * 255);
          const delta = Math.abs(mergedAlphaForOmission[index * 4 + 3] - expectedAlpha);
          if (delta > 0) mismatchPixels++;
          if (delta > 1) mismatchOver1Pixels++;
        }
        return { mismatchPixels, mismatchOver1Pixels };
      })();
      const alphaLeaveOneOut = {
        leafLayerCount: alphaLeaves.length,
        theoreticalStack: totalTransparencyMismatch,
        bestSingleLayerOmissions: alphaOmissionMetrics.slice(0, 6)
      };
      let manualAlphaMismatchPixels = 0, manualAlphaMismatchOver1Pixels = 0;
      let manualAlphaPixels = 0, mergedAlphaPixels = 0;
      let mergedAlphaExceedsLayerStackPixels = 0, layerStackAlphaExceedsMergedPixels = 0;
      let alphaDeltaSum = 0, alphaDeltaMax = 0;
      const mergedAlpha = psd.imageData?.data || null;
      const manualAlphaMismatchDetail = (() => {
        if (!mergedAlpha || mergedAlpha.length !== manualAlpha.length * 4) return null;
        const histogram = {
          zero: 0, one: 0, twoToThree: 0, fourToEight: 0,
          nineToThirtyTwo: 0, thirtyThreeToOneTwentySeven: 0, oneTwentyEightToTwoFiftyFour: 0, twoFiftyFive: 0
        };
        const samples = [];
        for (let pixel = 0; pixel < manualAlpha.length; pixel++) {
          const merged = mergedAlpha[pixel * 4 + 3];
          const stacked = manualAlpha[pixel];
          const delta = Math.abs(merged - stacked);
          if (delta === 0) histogram.zero++;
          else if (delta === 1) histogram.one++;
          else if (delta <= 3) histogram.twoToThree++;
          else if (delta <= 8) histogram.fourToEight++;
          else if (delta <= 32) histogram.nineToThirtyTwo++;
          else if (delta <= 127) histogram.thirtyThreeToOneTwentySeven++;
          else if (delta <= 254) histogram.oneTwentyEightToTwoFiftyFour++;
          else histogram.twoFiftyFive++;
          if (!delta) continue;
          const candidate = {
            pixel, x: pixel % psd.width, y: Math.floor(pixel / psd.width),
            mergedAlpha: merged, layerStackAlpha: stacked,
            effectAwareAlpha: effectAwareAlpha[pixel], delta
          };
          let insertAt = samples.findIndex(sample => candidate.delta > sample.delta);
          if (insertAt < 0) insertAt = samples.length;
          samples.splice(insertAt, 0, candidate);
          if (samples.length > 12) samples.pop();
        }
        for (const sample of samples) {
          sample.contributors = [];
          for (let index = 0; index < alphaLeaves.length; index++) {
            const layer = alphaLeaves[index], image = layer.imageData;
            const sx = sample.x - (Number.isFinite(layer.left) ? layer.left : 0);
            const sy = sample.y - (Number.isFinite(layer.top) ? layer.top : 0);
            if (sx < 0 || sy < 0 || sx >= image.width || sy >= image.height) continue;
            const alpha = image.data[(sy * image.width + sx) * 4 + 3];
            if (alpha > 0) sample.contributors.push({
              index, name: String(layer.name || ''), alpha,
              rgba: Array.from(image.data.slice((sy * image.width + sx) * 4, (sy * image.width + sx) * 4 + 4))
            });
          }
        }
        for (const sample of samples) {
          sample.mergedRGBA = Array.from(mergedAlphaForOmission.slice(sample.pixel * 4, sample.pixel * 4 + 4));
        }
        return { histogram, largestMismatchSamples: samples };
      })();
      const effectAwareAlphaAudit = (() => {
        if (!mergedAlpha || mergedAlpha.length !== effectAwareAlpha.length * 4) return null;
        let mismatchPixels = 0, mismatchOver1Pixels = 0, deltaSum = 0, maxAlphaDelta = 0;
        let effectAwareAlphaPixels = 0, mergedAlphaPixels = 0;
        for (let pixel = 0; pixel < effectAwareAlpha.length; pixel++) {
          const actual = mergedAlpha[pixel * 4 + 3];
          const expected = effectAwareAlpha[pixel];
          if (expected > 0) effectAwareAlphaPixels++;
          if (actual > 0) mergedAlphaPixels++;
          const delta = Math.abs(actual - expected);
          if (delta) mismatchPixels++;
          if (delta > 1) mismatchOver1Pixels++;
          deltaSum += delta;
          if (delta > maxAlphaDelta) maxAlphaDelta = delta;
        }
        return {
          ...effectAwareAlphaStats, mismatchPixels, mismatchOver1Pixels,
          effectAwareAlphaPixels, mergedAlphaPixels,
          meanAbsoluteAlphaDelta: deltaSum / effectAwareAlpha.length,
          maxAlphaDelta
        };
      })();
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
      // Scan for a small global placement offset between the layer-stack alpha and the merged composite.
      // Use one fixed interior crop for every candidate so edge clipping cannot make a shifted result look better.
      const alphaTranslationScan = (() => {
        if (!mergedAlpha || psd.width <= 8 || psd.height <= 8) return null;
        const radius = 4, margin = radius;
        const candidates = [];
        for (let dy = -radius; dy <= radius; dy++) {
          for (let dx = -radius; dx <= radius; dx++) {
            let mismatchPixels = 0, mismatchOver1Pixels = 0, deltaSum = 0, maxAlphaDelta = 0;
            for (let y = margin; y < psd.height - margin; y++) {
              const sourceY = y - dy;
              for (let x = margin; x < psd.width - margin; x++) {
                const sourceX = x - dx;
                const layerAlpha = manualAlpha[sourceY * psd.width + sourceX];
                const mergedValue = mergedAlpha[(y * psd.width + x) * 4 + 3];
                const delta = Math.abs(mergedValue - layerAlpha);
                if (delta > 0) mismatchPixels++;
                if (delta > 1) mismatchOver1Pixels++;
                deltaSum += delta;
                if (delta > maxAlphaDelta) maxAlphaDelta = delta;
              }
            }
            const comparedPixels = (psd.width - margin * 2) * (psd.height - margin * 2);
            candidates.push({
              dx, dy, comparedPixels, mismatchPixels, mismatchOver1Pixels,
              mismatchRatio: mismatchPixels / comparedPixels,
              meanAbsoluteAlphaDelta: deltaSum / comparedPixels,
              maxAlphaDelta
            });
          }
        }
        const baseline = candidates.find(item => item.dx === 0 && item.dy === 0);
        candidates.sort((a, b) =>
          a.mismatchPixels - b.mismatchPixels ||
          a.meanAbsoluteAlphaDelta - b.meanAbsoluteAlphaDelta
        );
        return {
          radius,
          commonCrop: { left: margin, top: margin, right: psd.width - margin, bottom: psd.height - margin },
          baseline,
          best: candidates.slice(0, 5)
        };
      })();
      const rawChannelPsd = readPsd(args[0], {
        skipThumbnail: true, useRawData: true
      });
      const rawChannelIdCounts = {}, rawCompressionCounts = {};
      let rawLayerCount = 0, rawChannelRecordCount = 0, rawChannelsWithoutData = 0;
      let layersWithTransparencyChannel = 0, layersWithUserMaskChannel = 0;
      let layersWithRealUserMaskChannel = 0, layersWithExtraChannelIds = 0;
      const inventoryRawChannels = layers => {
        for (const layer of layers || []) {
          const channels = layer.rawData?.channels || [];
          if (channels.length) {
            rawLayerCount++;
            rawChannelRecordCount += channels.length;
            const ids = channels.map(channel => Number(channel.id));
            if (ids.includes(-1)) layersWithTransparencyChannel++;
            if (ids.includes(-2)) layersWithUserMaskChannel++;
            if (ids.includes(-3)) layersWithRealUserMaskChannel++;
            if (ids.some(id => ![-3, -2, -1, 0, 1, 2].includes(id))) layersWithExtraChannelIds++;
            for (const channel of channels) {
              const id = String(channel.id);
              rawChannelIdCounts[id] = (rawChannelIdCounts[id] || 0) + 1;
              const compression = String(channel.compression);
              rawCompressionCounts[compression] = (rawCompressionCounts[compression] || 0) + 1;
              if (!channel.data) rawChannelsWithoutData++;
            }
          }
          if (Array.isArray(layer.children)) inventoryRawChannels(layer.children);
        }
      };
      inventoryRawChannels(rawChannelPsd.children);
      const rawLayerChannelInventory = {
        layerCount: rawLayerCount,
        channelRecordCount: rawChannelRecordCount,
        channelIdCounts: rawChannelIdCounts,
        compressionCounts: rawCompressionCounts,
        layersWithTransparencyChannel, layersWithUserMaskChannel,
        layersWithRealUserMaskChannel, layersWithExtraChannelIds,
        channelsWithoutData: rawChannelsWithoutData
      };
      const rawAlphaDecodeParity = {
        layersCompared: 0, alphaMismatchPixels: 0, maxAlphaDelta: 0,
        decodeErrorCount: 0, compressionCounts: {}
      };
      const sourceView = args[0] instanceof ArrayBuffer
        ? new DataView(args[0])
        : ArrayBuffer.isView(args[0])
          ? new DataView(args[0].buffer, args[0].byteOffset, args[0].byteLength)
          : null;
      const psdVersion = sourceView?.byteLength >= 6 ? sourceView.getUint16(4) : 1;
      const rowCountBytes = psdVersion === 2 ? 4 : 2;
      const decodeRawAlphaChannel = (channel, width, height) => {
        const data = channel?.data;
        if (!data) throw new Error('missing raw transparency channel data');
        if (channel.compression === 0) {
          if (data.length !== width * height) throw new Error('raw transparency channel length mismatch');
          return data;
        }
        if (channel.compression !== 1) throw new Error('unsupported transparency channel compression');
        const rowTableLength = height * rowCountBytes;
        if (data.length < rowTableLength) throw new Error('truncated transparency row-length table');
        const rowLengths = new Uint32Array(height);
        let offset = 0;
        for (let y = 0; y < height; y++) {
          if (rowCountBytes === 2) {
            rowLengths[y] = (data[offset] << 8) | data[offset + 1];
          } else {
            rowLengths[y] = ((data[offset] * 0x1000000) + (data[offset + 1] << 16) +
              (data[offset + 2] << 8) + data[offset + 3]) >>> 0;
          }
          offset += rowCountBytes;
        }
        const decoded = new Uint8Array(width * height);
        for (let y = 0; y < height; y++) {
          const rowEnd = offset + rowLengths[y];
          if (rowEnd > data.length) throw new Error('truncated transparency RLE row');
          let x = 0;
          while (offset < rowEnd) {
            const control = data[offset++];
            if (control <= 127) {
              const count = control + 1;
              if (offset + count > rowEnd || x + count > width) throw new Error('invalid transparency RLE literal run');
              decoded.set(data.subarray(offset, offset + count), y * width + x);
              offset += count;
              x += count;
            } else if (control !== 128) {
              const count = 257 - control;
              if (offset >= rowEnd || x + count > width) throw new Error('invalid transparency RLE repeat run');
              decoded.fill(data[offset++], y * width + x, y * width + x + count);
              x += count;
            }
          }
          if (x !== width) throw new Error('transparency RLE row width mismatch');
          if (offset !== rowEnd) throw new Error('transparency RLE row boundary mismatch');
        }
        if (offset !== data.length) throw new Error('trailing transparency RLE bytes');
        return decoded;
      };
      const rawLayers = rawChannelPsd.children || [], decodedLayers = psd.children || [];
      for (let index = 0; index < rawLayers.length; index++) {
        const rawLayer = rawLayers[index], decodedLayer = decodedLayers[index];
        const width = Math.max(0, (rawLayer.right || 0) - (rawLayer.left || 0));
        const height = Math.max(0, (rawLayer.bottom || 0) - (rawLayer.top || 0));
        const image = decodedLayer?.imageData;
        const alphaChannel = rawLayer.rawData?.channels?.find(channel => Number(channel.id) === -1);
        if (!width || !height || !image?.data || image.width !== width || image.height !== height || !alphaChannel) {
          rawAlphaDecodeParity.decodeErrorCount++;
          continue;
        }
        try {
          const decodedAlpha = decodeRawAlphaChannel(alphaChannel, width, height);
          rawAlphaDecodeParity.layersCompared++;
          const compression = String(alphaChannel.compression);
          rawAlphaDecodeParity.compressionCounts[compression] =
            (rawAlphaDecodeParity.compressionCounts[compression] || 0) + 1;
          for (let pixel = 0; pixel < width * height; pixel++) {
            const delta = Math.abs(decodedAlpha[pixel] - image.data[pixel * 4 + 3]);
            if (delta) rawAlphaDecodeParity.alphaMismatchPixels++;
            if (delta > rawAlphaDecodeParity.maxAlphaDelta) rawAlphaDecodeParity.maxAlphaDelta = delta;
          }
        } catch {
          rawAlphaDecodeParity.decodeErrorCount++;
        }
      }
      const rawRgbDecodeParity = {
        layersCompared: 0, channelMismatchPixels: { red: 0, green: 0, blue: 0 },
        maxChannelDelta: { red: 0, green: 0, blue: 0 }, decodeErrorCount: 0,
        compressionCounts: {}
      };
      const rawLayersForRgb = rawChannelPsd.children || [];
      const decodedLayersForRgb = psd.children || [];
      for (let index = 0; index < rawLayersForRgb.length; index++) {
        const rawLayer = rawLayersForRgb[index], decodedLayer = decodedLayersForRgb[index];
        const width = Math.max(0, (rawLayer.right || 0) - (rawLayer.left || 0));
        const height = Math.max(0, (rawLayer.bottom || 0) - (rawLayer.top || 0));
        const image = decodedLayer?.imageData;
        if (!width || !height || !image?.data || image.width !== width || image.height !== height) {
          rawRgbDecodeParity.decodeErrorCount++;
          continue;
        }
        try {
          const channels = [0, 1, 2].map(id =>
            rawLayer.rawData?.channels?.find(channel => Number(channel.id) === id));
          if (channels.some(channel => !channel)) throw new Error('missing raw RGB channel');
          const decoded = channels.map(channel => decodeRawAlphaChannel(
            channel, width, height
          ));
          rawRgbDecodeParity.layersCompared++;
          for (let channelIndex = 0; channelIndex < 3; channelIndex++) {
            const key = ['red', 'green', 'blue'][channelIndex];
            const channel = channels[channelIndex];
            const compression = String(channel.compression);
            rawRgbDecodeParity.compressionCounts[compression] =
              (rawRgbDecodeParity.compressionCounts[compression] || 0) + 1;
            for (let pixel = 0; pixel < width * height; pixel++) {
              const delta = Math.abs(decoded[channelIndex][pixel] - image.data[pixel * 4 + channelIndex]);
              if (delta) rawRgbDecodeParity.channelMismatchPixels[key]++;
              if (delta > rawRgbDecodeParity.maxChannelDelta[key]) {
                rawRgbDecodeParity.maxChannelDelta[key] = delta;
              }
            }
          }
        } catch {
          rawRgbDecodeParity.decodeErrorCount++;
        }
      }
      const rawLayerGeometryParity = {
        layersCompared: 0, coordinateMismatchCount: 0, boundsMismatchCount: 0,
        imageSizeMismatchCount: 0, nonIntegerCoordinateCount: 0,
        maxCoordinateDelta: 0, mismatchSamples: []
      };
      for (let index = 0; index < rawLayersForRgb.length; index++) {
        const rawLayer = rawLayersForRgb[index], decodedLayer = decodedLayersForRgb[index];
        if (!decodedLayer) {
          rawLayerGeometryParity.boundsMismatchCount++;
          if (rawLayerGeometryParity.mismatchSamples.length < 8)
            rawLayerGeometryParity.mismatchSamples.push({ index, reason: 'decoded layer missing' });
          continue;
        }
        rawLayerGeometryParity.layersCompared++;
        const rawBounds = {
          left: Number(rawLayer.left), top: Number(rawLayer.top),
          right: Number(rawLayer.right), bottom: Number(rawLayer.bottom)
        };
        const decodedBounds = {
          left: Number(decodedLayer.left), top: Number(decodedLayer.top),
          right: Number(decodedLayer.right), bottom: Number(decodedLayer.bottom)
        };
        let coordinateMismatch = false;
        for (const key of ['left', 'top', 'right', 'bottom']) {
          const rawValue = rawBounds[key], decodedValue = decodedBounds[key];
          if (!Number.isFinite(rawValue) || !Number.isFinite(decodedValue)) {
            coordinateMismatch = true;
            continue;
          }
          const delta = Math.abs(rawValue - decodedValue);
          if (delta > rawLayerGeometryParity.maxCoordinateDelta)
            rawLayerGeometryParity.maxCoordinateDelta = delta;
          if (!Number.isInteger(rawValue) || !Number.isInteger(decodedValue))
            rawLayerGeometryParity.nonIntegerCoordinateCount++;
          if (delta !== 0) coordinateMismatch = true;
        }
        if (coordinateMismatch) {
          rawLayerGeometryParity.coordinateMismatchCount++;
          if (rawLayerGeometryParity.mismatchSamples.length < 8)
            rawLayerGeometryParity.mismatchSamples.push({ index, rawBounds, decodedBounds });
        }
        const rawWidth = rawBounds.right - rawBounds.left;
        const rawHeight = rawBounds.bottom - rawBounds.top;
        const image = decodedLayer.imageData;
        if (decodedBounds.right - decodedBounds.left !== rawWidth ||
            decodedBounds.bottom - decodedBounds.top !== rawHeight) {
          rawLayerGeometryParity.boundsMismatchCount++;
        }
        if (!image?.data || image.width !== rawWidth || image.height !== rawHeight) {
          rawLayerGeometryParity.imageSizeMismatchCount++;
        }
      }
      const rawCompositeAlphaDecodeParity = {
        compression: null, alphaMismatchPixels: 0, maxAlphaDelta: 0, decodeErrorCount: 0
      };
      try {
        const rawComposite = rawChannelPsd.rawCompositeData;
        const channels = Number(rawChannelPsd.channels);
        const pixelCount = psd.width * psd.height;
        const compression = rawComposite?.length >= 2 ? (rawComposite[0] << 8) | rawComposite[1] : -1;
        rawCompositeAlphaDecodeParity.compression = compression;
        let decodedCompositeAlpha;
        if (!rawComposite || channels < 4 || rawChannelPsd.bitsPerChannel !== 8) {
          throw new Error('raw merged composite alpha is unavailable or has an unsupported format');
        }
        if (compression === 0) {
          const alphaOffset = 2 + pixelCount * 3;
          if (rawComposite.length < alphaOffset + pixelCount) throw new Error('truncated raw merged composite alpha plane');
          decodedCompositeAlpha = rawComposite.subarray(alphaOffset, alphaOffset + pixelCount);
        } else if (compression === 1) {
          const rowTableLength = channels * psd.height * rowCountBytes;
          const rowTableEnd = 2 + rowTableLength;
          if (rawComposite.length < rowTableEnd) throw new Error('truncated merged composite RLE row-length table');
          const rowLengths = new Uint32Array(channels * psd.height);
          let tableOffset = 2;
          for (let i = 0; i < rowLengths.length; i++) {
            if (rowCountBytes === 2) {
              rowLengths[i] = (rawComposite[tableOffset] << 8) | rawComposite[tableOffset + 1];
            } else {
              rowLengths[i] = ((rawComposite[tableOffset] * 0x1000000) +
                (rawComposite[tableOffset + 1] << 16) + (rawComposite[tableOffset + 2] << 8) +
                rawComposite[tableOffset + 3]) >>> 0;
            }
            tableOffset += rowCountBytes;
          }
          let channelDataOffset = rowTableEnd;
          for (let channelIndex = 0; channelIndex < channels; channelIndex++) {
            let channelLength = 0;
            for (let y = 0; y < psd.height; y++) channelLength += rowLengths[channelIndex * psd.height + y];
            if (channelIndex === 3) {
              const alphaRowTableStart = 2 + channelIndex * psd.height * rowCountBytes;
              const alphaRowTableEnd = alphaRowTableStart + psd.height * rowCountBytes;
              const alphaPayload = new Uint8Array(psd.height * rowCountBytes + channelLength);
              alphaPayload.set(rawComposite.subarray(alphaRowTableStart, alphaRowTableEnd), 0);
              alphaPayload.set(rawComposite.subarray(channelDataOffset, channelDataOffset + channelLength), psd.height * rowCountBytes);
              decodedCompositeAlpha = decodeRawAlphaChannel({ compression: 1, data: alphaPayload }, psd.width, psd.height);
            }
            channelDataOffset += channelLength;
          }
          if (!decodedCompositeAlpha) throw new Error('merged composite transparency channel was not decoded');
        } else {
          throw new Error('unsupported merged composite compression');
        }
        const mergedPixels = psd.imageData?.data;
        if (!mergedPixels || mergedPixels.length !== pixelCount * 4) throw new Error('decoded merged composite alpha is unavailable');
        for (let pixel = 0; pixel < pixelCount; pixel++) {
          const delta = Math.abs(decodedCompositeAlpha[pixel] - mergedPixels[pixel * 4 + 3]);
          if (delta) rawCompositeAlphaDecodeParity.alphaMismatchPixels++;
          if (delta > rawCompositeAlphaDecodeParity.maxAlphaDelta) rawCompositeAlphaDecodeParity.maxAlphaDelta = delta;
        }
      } catch {
        rawCompositeAlphaDecodeParity.decodeErrorCount++;
      }
      const rawCompositeRgbDecodeParity = {
        compression: null, channelsCompared: 0,
        channelMismatchPixels: { red: 0, green: 0, blue: 0 },
        maxChannelDelta: { red: 0, green: 0, blue: 0 },
        meanAbsoluteChannelDelta: { red: 0, green: 0, blue: 0 },
        mismatchByAlpha: {
          transparent: { red: 0, green: 0, blue: 0 },
          partial: { red: 0, green: 0, blue: 0 },
          opaque: { red: 0, green: 0, blue: 0 }
        },
        decodeErrorCount: 0
      };
      try {
        const rawComposite = rawChannelPsd.rawCompositeData;
        const channels = Number(rawChannelPsd.channels);
        const pixelCount = psd.width * psd.height;
        const compression = rawComposite?.length >= 2 ? (rawComposite[0] << 8) | rawComposite[1] : -1;
        const mergedPixels = psd.imageData?.data;
        rawCompositeRgbDecodeParity.compression = compression;
        if (!rawComposite || channels < 3 || rawChannelPsd.bitsPerChannel !== 8 ||
            !mergedPixels || mergedPixels.length !== pixelCount * 4) {
          throw new Error('raw merged composite RGB is unavailable or has an unsupported format');
        }
        const compareRawCompositeChannel = (channelIndex, decoded) => {
          const key = ['red', 'green', 'blue'][channelIndex];
          let deltaSum = 0;
          for (let pixel = 0; pixel < pixelCount; pixel++) {
            const delta = Math.abs(decoded[pixel] - mergedPixels[pixel * 4 + channelIndex]);
            deltaSum += delta;
            if (delta > rawCompositeRgbDecodeParity.maxChannelDelta[key])
              rawCompositeRgbDecodeParity.maxChannelDelta[key] = delta;
            if (delta > 0) {
              rawCompositeRgbDecodeParity.channelMismatchPixels[key]++;
              const alpha = mergedPixels[pixel * 4 + 3];
              const bucket = alpha === 0 ? 'transparent' : alpha === 255 ? 'opaque' : 'partial';
              rawCompositeRgbDecodeParity.mismatchByAlpha[bucket][key]++;
            }
          }
          rawCompositeRgbDecodeParity.meanAbsoluteChannelDelta[key] = deltaSum / pixelCount;
          rawCompositeRgbDecodeParity.channelsCompared++;
        };
        if (compression === 0) {
          for (let channelIndex = 0; channelIndex < 3; channelIndex++) {
            const offset = 2 + pixelCount * channelIndex;
            if (rawComposite.length < offset + pixelCount)
              throw new Error('truncated raw merged composite RGB plane');
            compareRawCompositeChannel(
              channelIndex, rawComposite.subarray(offset, offset + pixelCount)
            );
          }
        } else if (compression === 1) {
          const rowTableLength = channels * psd.height * rowCountBytes;
          const rowTableEnd = 2 + rowTableLength;
          if (rawComposite.length < rowTableEnd)
            throw new Error('truncated merged composite RGB row-length table');
          const rowLengths = new Uint32Array(channels * psd.height);
          let tableOffset = 2;
          for (let index = 0; index < rowLengths.length; index++) {
            if (rowCountBytes === 2) {
              rowLengths[index] = (rawComposite[tableOffset] << 8) | rawComposite[tableOffset + 1];
            } else {
              rowLengths[index] = ((rawComposite[tableOffset] * 0x1000000) +
                (rawComposite[tableOffset + 1] << 16) + (rawComposite[tableOffset + 2] << 8) +
                rawComposite[tableOffset + 3]) >>> 0;
            }
            tableOffset += rowCountBytes;
          }
          let channelDataOffset = rowTableEnd;
          for (let channelIndex = 0; channelIndex < channels; channelIndex++) {
            let channelLength = 0;
            for (let y = 0; y < psd.height; y++)
              channelLength += rowLengths[channelIndex * psd.height + y];
            if (channelIndex < 3) {
              const channelTableStart = 2 + channelIndex * psd.height * rowCountBytes;
              const channelTableEnd = channelTableStart + psd.height * rowCountBytes;
              const payload = new Uint8Array(psd.height * rowCountBytes + channelLength);
              payload.set(rawComposite.subarray(channelTableStart, channelTableEnd), 0);
              payload.set(rawComposite.subarray(channelDataOffset, channelDataOffset + channelLength),
                psd.height * rowCountBytes);
              compareRawCompositeChannel(
                channelIndex, decodeRawAlphaChannel({ compression: 1, data: payload }, psd.width, psd.height)
              );
            }
            channelDataOffset += channelLength;
          }
        } else {
          throw new Error('unsupported raw merged composite compression');
        }
      } catch {
        rawCompositeRgbDecodeParity.decodeErrorCount++;
      }
      const rawCompositeOfficialParity = {
        available: false, decodeErrorCount: 0, comparedPixels: 0,
        alphaMismatchPixels: 0,
        channelMismatchPixels: { red: 0, green: 0, blue: 0 },
        maxChannelDelta: { red: 0, green: 0, blue: 0 },
        whiteMatteReconstruction: {
          comparedPixels: 0, channelMismatchPixels: { red: 0, green: 0, blue: 0 },
          belowMatteFloorPixels: { red: 0, green: 0, blue: 0 },
          maxChannelDelta: { red: 0, green: 0, blue: 0 }
        }
      };
      try {
        const parser = window.agPsd || window['ag-psd'];
        const official = parser?.getCompositeImageData?.(rawChannelPsd);
        const mergedPixels = psd.imageData?.data;
        if (!official?.data || official.width !== psd.width || official.height !== psd.height ||
            !mergedPixels || mergedPixels.length !== official.data.length) {
          throw new Error('official ag-psd getCompositeImageData is unavailable or returned unexpected dimensions');
        }
        rawCompositeOfficialParity.available = true;
        const rawComposite = rawChannelPsd.rawCompositeData;
        const compression = rawComposite?.length >= 2 ? (rawComposite[0] << 8) | rawComposite[1] : -1;
        const pixelCount = psd.width * psd.height;
        const rawPlanes = [];
        if (compression === 0) {
          for (let channelIndex = 0; channelIndex < 3; channelIndex++) {
            const offset = 2 + pixelCount * channelIndex;
            rawPlanes.push(rawComposite.subarray(offset, offset + pixelCount));
          }
        } else if (compression === 1) {
          const channels = Number(rawChannelPsd.channels);
          const rowTableEnd = 2 + channels * psd.height * rowCountBytes;
          const rowLengths = new Uint32Array(channels * psd.height);
          let tableOffset = 2;
          for (let i = 0; i < rowLengths.length; i++) {
            rowLengths[i] = rowCountBytes === 2
              ? ((rawComposite[tableOffset] << 8) | rawComposite[tableOffset + 1])
              : ((rawComposite[tableOffset] * 0x1000000) + (rawComposite[tableOffset + 1] << 16) +
                  (rawComposite[tableOffset + 2] << 8) + rawComposite[tableOffset + 3]) >>> 0;
            tableOffset += rowCountBytes;
          }
          let payloadOffset = rowTableEnd;
          for (let channelIndex = 0; channelIndex < channels; channelIndex++) {
            let payloadLength = 0;
            for (let y = 0; y < psd.height; y++) payloadLength += rowLengths[channelIndex * psd.height + y];
            if (channelIndex < 3) {
              const tableStart = 2 + channelIndex * psd.height * rowCountBytes;
              const tableEnd = tableStart + psd.height * rowCountBytes;
              const payload = new Uint8Array(psd.height * rowCountBytes + payloadLength);
              payload.set(rawComposite.subarray(tableStart, tableEnd), 0);
              payload.set(rawComposite.subarray(payloadOffset, payloadOffset + payloadLength), psd.height * rowCountBytes);
              rawPlanes.push(decodeRawAlphaChannel({ compression: 1, data: payload }, psd.width, psd.height));
            }
            payloadOffset += payloadLength;
          }
        }
        if (rawPlanes.length !== 3) throw new Error('raw RGB channel planes could not be reconstructed');
        const names = ['red', 'green', 'blue'];
        for (let pixel = 0; pixel < pixelCount; pixel++) {
          rawCompositeOfficialParity.comparedPixels++;
          const alpha = official.data[pixel * 4 + 3];
          const a = alpha / 255;
          const officialAlphaDelta = Math.abs(alpha - mergedPixels[pixel * 4 + 3]);
          if (officialAlphaDelta) rawCompositeOfficialParity.alphaMismatchPixels++;
          for (let channelIndex = 0; channelIndex < 3; channelIndex++) {
            const key = names[channelIndex];
            const delta = Math.abs(official.data[pixel * 4 + channelIndex] -
              mergedPixels[pixel * 4 + channelIndex]);
            if (delta) rawCompositeOfficialParity.channelMismatchPixels[key]++;
            if (delta > rawCompositeOfficialParity.maxChannelDelta[key])
              rawCompositeOfficialParity.maxChannelDelta[key] = delta;
            if (alpha > 0 && alpha < 255) {
              const matteFloor = 255 * (1 - a);
              if (rawPlanes[channelIndex][pixel] < matteFloor)
                rawCompositeOfficialParity.whiteMatteReconstruction.belowMatteFloorPixels[key]++;
              const expectedMatted = Math.max(0, Math.min(255,
                Math.round(official.data[pixel * 4 + channelIndex] * a + matteFloor)));
              const matteDelta = Math.abs(rawPlanes[channelIndex][pixel] - expectedMatted);
              rawCompositeOfficialParity.whiteMatteReconstruction.comparedPixels++;
              if (matteDelta) rawCompositeOfficialParity.whiteMatteReconstruction.channelMismatchPixels[key]++;
              if (matteDelta > rawCompositeOfficialParity.whiteMatteReconstruction.maxChannelDelta[key])
                rawCompositeOfficialParity.whiteMatteReconstruction.maxChannelDelta[key] = matteDelta;
            }
          }
        }
      } catch {
        rawCompositeOfficialParity.decodeErrorCount++;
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
      const imageLayers = psd.children || [], canvasLayers = canvasModePsd.children || [];
      let comparedLayerCount = 0, layerAlphaMismatchPixels = 0, mismatchedLayerCount = 0, unmatchedLayerCount = 0;
      let layerAlphaMaxDelta = 0;
      for (let index = 0; index < imageLayers.length; index++) {
        const image = imageLayers[index]?.imageData;
        const canvas = canvasLayers[index]?.canvas;
        if (!image?.data || !canvas?.getContext ||
            image.width !== canvas.width || image.height !== canvas.height) {
          unmatchedLayerCount++;
          continue;
        }
        const canvasPixels = canvas.getContext('2d', { willReadFrequently: true })
          .getImageData(0, 0, canvas.width, canvas.height).data;
        comparedLayerCount++;
        let layerMismatchPixels = 0;
        for (let p = 3; p < image.data.length; p += 4) {
          const delta = Math.abs(image.data[p] - canvasPixels[p]);
          if (delta) {
            layerMismatchPixels++;
            layerAlphaMismatchPixels++;
            if (delta > layerAlphaMaxDelta) layerAlphaMaxDelta = delta;
          }
        }
        if (layerMismatchPixels) mismatchedLayerCount++;
      }
      const layerCompositeDecodeParity = {
        comparedLayerCount, unmatchedLayerCount, mismatchedLayerCount,
        alphaMismatchPixels: layerAlphaMismatchPixels, maxAlphaDelta: layerAlphaMaxDelta
      };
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
      const summary = { layerCount: 0, groupCount: 0, smartObjectCount: 0, smartObjectRasterCount: 0, maskedLayerCount: 0, vectorMaskedLayerCount: 0, clippingLayerCount: 0, nonDefaultOpacityLayerCount: 0, nonDefaultFillOpacityLayerCount: 0, nonPassThroughGroupCount: 0, groupOpacityCount: 0, knockoutLayerCount: 0, disabledEffectLayerCount: 0, blendModeCounts: {}, enabledEffectCounts: {} };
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
          if (layer.knockout === true) summary.knockoutLayerCount++;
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
            knockout: layer.knockout === true,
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
            smartObject: !!(layer.smartObject || layer.placedLayer || layer.linkedLayer),
            layerTypeFlags: {
              text: !!layer.text,
              adjustment: !!layer.adjustment,
              vectorFill: !!layer.vectorFill,
              shape: !!layer.shape,
              placedLayer: !!layer.placedLayer,
              linkedLayer: !!layer.linkedLayer,
              sectionDivider: layer.sectionDivider?.key || null,
              artboard: !!layer.artboard,
              background: !!layer.background
            },
            extraLayerMetadataKeys: Object.keys(layer).filter(key =>
              !['top','left','right','bottom','width','height','opacity','fillOpacity','blendMode',
                'hidden','name','id','imageData','canvas','children','effects','mask','userMask',
                'realMask','layerMask','vectorMask','filterMask','blendingRanges','channelBlendingRestrictions',
                'animationFrames','filterEffectsMasks','smartObject','placedLayer','linkedLayer',
                'text','adjustment','vectorFill','shape','sectionDivider','artboard','background',
                'transparencyProtected','protected','knockout','clipping','blendClippendElements',
                'blendInteriorElements','transparencyShapesLayer','layerMaskAsGlobalMask',
                'vectorMaskAsGlobalMask'].includes(key)).sort()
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
          topLevelKeys: Object.keys(psd).sort(),
          backgroundColor: psd.backgroundColor && typeof psd.backgroundColor === 'object' ? color(psd.backgroundColor) : null,
          artboards: Array.isArray(psd.artboards) ? psd.artboards.map(item => ({
            name: typeof item.name === 'string' ? item.name : null,
            rect: item.rect && typeof item.rect === 'object' ? {
              left: item.rect.left ?? null, top: item.rect.top ?? null,
              right: item.rect.right ?? null, bottom: item.rect.bottom ?? null
            } : null,
            background: item.background && typeof item.background === 'object' ? color(item.background) : null
          })) : null,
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
          alphaLeaveOneOut,
          manualAlphaAudit: {
            mismatchPixels: manualAlphaMismatchPixels,
            mismatchOver1Pixels: manualAlphaMismatchOver1Pixels,
            layerStackAlphaPixels: manualAlphaPixels,
            mergedCompositeAlphaPixels: mergedAlphaPixels,
            mergedAlphaExceedsLayerStackPixels,
            layerStackAlphaExceedsMergedPixels,
            meanAbsoluteAlphaDelta: mergedAlpha?.length ? alphaDeltaSum / (mergedAlpha.length / 4) : null,
            maxAlphaDelta: alphaDeltaMax,
            translationScan: alphaTranslationScan,
            mismatchDetail: manualAlphaMismatchDetail,
            withLayerEffects: effectAwareAlphaAudit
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
          },
          layerCompositeDecodeParity: layerCompositeDecodeParity,
          rawLayerChannelInventory,
          rawAlphaDecodeParity,
          rawRgbDecodeParity,
          rawLayerGeometryParity,
          rawCompositeRgbDecodeParity,
          rawCompositeOfficialParity,
          rawCompositeAlphaDecodeParity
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
      if (new URL(location.href).searchParams.get('sa-hide-smart-objects') === '1') {
        let hiddenSmartObjectCount = 0;
        const hideSmartObjects = layers => {
          for (const layer of layers || []) {
            if (layer.smartObject || layer.placedLayer || layer.linkedLayer) {
              layer.hidden = true;
              hiddenSmartObjectCount++;
            }
            if (Array.isArray(layer.children)) hideSmartObjects(layer.children);
          }
        };
        hideSmartObjects(psd.children);
        window.__saHiddenSmartObjectCount = hiddenSmartObjectCount;
      }
      if (new URL(location.href).searchParams.get('sa-hide-out-of-bounds-layer') === '1') {
        let hiddenOutOfBoundsLayerCount = 0;
        const hideOutOfBoundsLayers = layers => {
          for (const layer of layers || []) {
            const left = Number(layer.left || 0), top = Number(layer.top || 0);
            const right = Number(layer.right), bottom = Number(layer.bottom);
            if (left < 0 || top < 0 ||
                (Number.isFinite(right) && right > psd.width) ||
                (Number.isFinite(bottom) && bottom > psd.height)) {
              layer.hidden = true;
              hiddenOutOfBoundsLayerCount++;
            }
            if (Array.isArray(layer.children)) hideOutOfBoundsLayers(layer.children);
          }
        };
        hideOutOfBoundsLayers(psd.children);
        window.__saHiddenOutOfBoundsLayerCount = hiddenOutOfBoundsLayerCount;
      }
      return psd;
    };
  });
  await page.locator('#sourceFile').setInputFiles({ name: 'clgb71.psd', mimeType: 'image/vnd.adobe.photoshop', buffer: psd });
  await page.locator('#prepare').click();
  await page.waitForFunction(() => !document.getElementById('processingOverlay')?.classList.contains('show'), null, { timeout: 90000 });
  const pixelDataSemanticsTest = await page.evaluate(() => {
    const convert = window.__saPsdPixelDataTestHooks?.toRgba8;
    if (typeof convert !== 'function') throw new Error('PSD pixel conversion test hook was not installed');
    return {
      uint8: Array.from(convert(new Uint8ClampedArray([10,20,30,40]),1,1,'test uint8')),
      uint16: Array.from(convert(new Uint16Array([0,32768,65535,65535]),1,1,'test uint16')),
      float32: Array.from(convert(new Float32Array([0,0.25,1,0.5]),1,1,'test float32')),
      semantics: [
        window.__saPsdPixelDataTestHooks.semantics(new Uint8ClampedArray(4)),
        window.__saPsdPixelDataTestHooks.semantics(new Uint16Array(4)),
        window.__saPsdPixelDataTestHooks.semantics(new Float32Array(4))
      ]
    };
  });
  assert.deepEqual(pixelDataSemanticsTest.uint8, [10,20,30,40], '8-bit RGBA samples must remain unchanged');
  assert.deepEqual(pixelDataSemanticsTest.uint16, [0,128,255,255], '16-bit RGBA must map through its high byte');
  assert.deepEqual(pixelDataSemanticsTest.float32, [0,136,255,128], '32-bit linear RGB must be gamma-converted while alpha remains linear');
  console.log('PSD_PIXEL_DATA_SEMANTICS', JSON.stringify(pixelDataSemanticsTest));
  const state = await page.evaluate(() => ({
    status: document.getElementById('leftStatus')?.textContent || '',
    layers: document.getElementById('layerCount')?.textContent || '',
    warning: document.getElementById('layerWarning')?.textContent || '',
    warningVisible: document.getElementById('layerWarning')?.classList.contains('show') || false,
    animateDisabled: !!document.getElementById('animate')?.disabled,
    previewVisible: !document.getElementById('previewCanvas')?.hidden,
    dropShadowDiagnostic: window.__saDropShadowSafeDiag || null,
    provenance: window.__saPsdProvenance || null,
    compositeAudit: window.__saPsdAudit || null,
    unsupported: window.__saPsdUnsupported || [],
    imageDataFailure: window.__saPsdImageDataFailure || null,
    imageDataSourceFailure: window.__saPsdImageDataSourceFailure || null,
    imageDataConstructorAudit: window.__saImageDataConstructorAudit || [],
    parseFailure: window.__saPsdParseFailure || null,
    layerTreeDiagnostic: window.__saPsdLayerTreeDiagnostic || null
  }));
  const layerTreeMarker = 'Layer-tree diagnostic: ';
  const layerTreeStart = state.warning.indexOf(layerTreeMarker);
  let layerTreeDiagnostic = null;
  if (layerTreeStart >= 0) {
    const jsonStart = layerTreeStart + layerTreeMarker.length;
    const jsonEnd = state.warning.indexOf('. Photoshop layer styles/effects must be rasterized before animation', jsonStart);
    if (jsonEnd > jsonStart) {
      try { layerTreeDiagnostic = JSON.parse(state.warning.slice(jsonStart, jsonEnd)); }
      catch (error) { throw new Error('Layer-tree diagnostic JSON is malformed: ' + error.message); }
    }
  }
  if (process.env.PSD_DIAGNOSTIC_ONLY !== '1') {
    console.log('PSD_LAYER_TREE_DIAGNOSTIC', JSON.stringify({
      found: Array.isArray(state.layerTreeDiagnostic?.layers) && state.layerTreeDiagnostic.layers.length > 0,
      layerCount: state.layerTreeDiagnostic?.layerCount ?? 0,
      diagnosticStatus: state.layerTreeDiagnostic?.status ?? null,
      header: state.layerTreeDiagnostic?.header ?? null,
      compositePixelData: state.layerTreeDiagnostic?.compositePixelData ?? null,
      compositeAlphaSemantics: state.layerTreeDiagnostic?.compositeAlphaSemantics ?? null,
      layers: state.layerTreeDiagnostic?.layers ?? layerTreeDiagnostic,
      status: state.status,
      parseFailure: state.parseFailure,
      imageDataSourceFailure: state.imageDataSourceFailure,
      imageDataFailure: state.imageDataFailure
    }));
    assert.ok(
      (Array.isArray(state.layerTreeDiagnostic?.layers) && state.layerTreeDiagnostic.layers.length > 0) ||
      state.imageDataSourceFailure || state.imageDataFailure || state.parseFailure,
      'real PSD run must expose source layer metadata before conversion, or an exact parser/ImageData failure'
    );
  }
  if (process.env.PSD_DIAGNOSTIC_ONLY === '1') {
    assert.ok(state.dropShadowDiagnostic, 'sanitized PSD drop-shadow diagnostic must be captured');
    assert.ok(Array.isArray(state.dropShadowDiagnostic.layers), 'diagnostic layer inventory must be an array');
    assert.ok(state.dropShadowDiagnostic.layers.length > 0, 'pinned PSD fixture must contain drop-shadow metadata');
    console.log('PSD_DROP_SHADOW_SAFE_DIAGNOSTIC', JSON.stringify(state.dropShadowDiagnostic));
    console.log('PSD_DROP_SHADOW_DIAGNOSTIC_ONLY_PASS');
  } else {
    console.log('PSD_IMAGEDATA_BUFFER_DIAGNOSTIC', JSON.stringify({failure:state.imageDataFailure,sourceFailure:state.imageDataSourceFailure,constructorAudit:state.imageDataConstructorAudit}));
  if (/ImageData/.test(state.status)) {
    assert.ok(state.imageDataFailure?.invalidBuffer || state.imageDataSourceFailure || state.imageDataConstructorAudit.length > 0,
      'ImageData failures must identify the exact source buffer, dimensions, and channel count');
  }
  console.log('PSD_DOCUMENT_PROVENANCE', JSON.stringify(state.provenance));
  const alphaMetadata = state.layerTreeDiagnostic?.compositeAlphaSemantics ?? null;
  assert.equal(alphaMetadata?.signedLayerCount, -38, 'real PSD header must preserve the signed 38-layer count');
  assert.equal(alphaMetadata?.globalAlphaFlag, true, 'negative PSD layer count must identify merged transparency');
  assert.deepEqual(alphaMetadata?.alphaChannelNames, ['Прозорість'], 'localized alpha channel name must be preserved as metadata');
  console.log('PSD_REAL_FIXTURE_ALPHA_METADATA', JSON.stringify(alphaMetadata));
  console.log('PSD_REAL_FIXTURE_CHANNEL_SEMANTICS', JSON.stringify({
    header: state.layerTreeDiagnostic?.header ?? null,
    compositePixelData: state.layerTreeDiagnostic?.compositePixelData ?? null,
    compositeAlphaSemantics: alphaMetadata,
    audit: state.compositeAudit
  }));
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
  await page.evaluate(() => history.replaceState({}, '', '/spine-scripts/?sa-hide-smart-objects=1'));
  await page.locator('#reset').click();
  await page.locator('#sourceFile').setInputFiles({ name: 'clgb71.psd', mimeType: 'image/vnd.adobe.photoshop', buffer: psd });
  await page.locator('#prepare').click();
  await page.waitForFunction(() => !document.getElementById('processingOverlay')?.classList.contains('show'), null, { timeout: 90000 });
  const smartObjectAblation = await page.evaluate(() => ({
    hiddenSmartObjectCount: window.__saHiddenSmartObjectCount ?? 0,
    audit: window.__saPsdAudit || null,
    warning: document.getElementById('layerWarning')?.textContent || ''
  }));
  console.log('PSD_SMART_OBJECT_ABLATION_DIAGNOSTIC', JSON.stringify({
    hiddenSmartObjectCount: smartObjectAblation.hiddenSmartObjectCount,
    status: smartObjectAblation.audit?.status ?? null,
    mismatchRatio: smartObjectAblation.audit?.mismatchRatio ?? null,
    visualMismatchOver2Ratio: smartObjectAblation.audit?.visualMismatchOver2Ratio ?? null,
    forward: smartObjectAblation.audit?.candidates?.forward ? {
      originalAlphaPixels: smartObjectAblation.audit.candidates.forward.originalAlphaPixels,
      rebuiltAlphaPixels: smartObjectAblation.audit.candidates.forward.rebuiltAlphaPixels,
      alphaMismatchPixels: smartObjectAblation.audit.candidates.forward.alphaMismatchPixels,
      channelMismatchPixels: smartObjectAblation.audit.candidates.forward.channelMismatchPixels
    } : null,
    warning: smartObjectAblation.warning
  }));
  assert.equal(smartObjectAblation.hiddenSmartObjectCount, 4,
    'counterfactual must hide exactly four Smart Objects with raster previews');
  assert.ok(Number.isFinite(smartObjectAblation.audit?.visualMismatchOver2Ratio),
    'Smart Object ablation must report aggregate visual composition parity');
  await page.evaluate(() => history.replaceState({}, '', '/spine-scripts/?sa-hide-out-of-bounds-layer=1'));
  await page.locator('#reset').click();
  await page.locator('#sourceFile').setInputFiles({ name: 'clgb71.psd', mimeType: 'image/vnd.adobe.photoshop', buffer: psd });
  await page.locator('#prepare').click();
  await page.waitForFunction(() => !document.getElementById('processingOverlay')?.classList.contains('show'), null, { timeout: 90000 });
  const boundsAblation = await page.evaluate(() => ({
    hiddenOutOfBoundsLayerCount: window.__saHiddenOutOfBoundsLayerCount ?? 0,
    audit: window.__saPsdAudit || null,
    warning: document.getElementById('layerWarning')?.textContent || ''
  }));
  console.log('PSD_OUT_OF_BOUNDS_LAYER_ABLATION_DIAGNOSTIC', JSON.stringify({
    hiddenOutOfBoundsLayerCount: boundsAblation.hiddenOutOfBoundsLayerCount,
    status: boundsAblation.audit?.status ?? null,
    mismatchRatio: boundsAblation.audit?.mismatchRatio ?? null,
    visualMismatchOver2Ratio: boundsAblation.audit?.visualMismatchOver2Ratio ?? null,
    forward: boundsAblation.audit?.candidates?.forward ? {
      originalAlphaPixels: boundsAblation.audit.candidates.forward.originalAlphaPixels,
      rebuiltAlphaPixels: boundsAblation.audit.candidates.forward.rebuiltAlphaPixels,
      alphaMismatchPixels: boundsAblation.audit.candidates.forward.alphaMismatchPixels,
      channelMismatchPixels: boundsAblation.audit.candidates.forward.channelMismatchPixels
    } : null,
    warning: boundsAblation.warning
  }));
  assert.equal(boundsAblation.hiddenOutOfBoundsLayerCount, 1,
    'counterfactual must hide exactly the single layer extending beyond the canvas');
  assert.ok(Number.isFinite(boundsAblation.audit?.visualMismatchOver2Ratio),
    'out-of-bounds layer ablation must report aggregate visual composition parity');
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
      baselineOrders, baselineBest, orders, best,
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
  assert.equal(state.dropShadowDiagnostic?.document?.alphaLeaveOneOut?.leafLayerCount, 38,
    'alpha leave-one-out audit must evaluate every visible raster layer');
  assert.ok(Array.isArray(state.dropShadowDiagnostic?.document?.alphaLeaveOneOut?.bestSingleLayerOmissions) &&
    state.dropShadowDiagnostic.document.alphaLeaveOneOut.bestSingleLayerOmissions.length > 0 &&
    state.dropShadowDiagnostic.document.alphaLeaveOneOut.bestSingleLayerOmissions.every(item =>
      Number.isInteger(item.index) && Number.isInteger(item.mismatchPixels)),
    'alpha leave-one-out audit must report aggregate-only per-layer omission results');
  assert.ok(Number.isInteger(state.dropShadowDiagnostic?.document?.compositeChannels?.count) &&
    Number.isInteger(state.dropShadowDiagnostic?.document?.compositeChannels?.alphaChannelNameCount) &&
    typeof state.dropShadowDiagnostic?.document?.compositeChannels?.firstAlphaChannelIsTransparency === 'boolean' &&
    typeof state.dropShadowDiagnostic?.document?.compositeChannels?.headerGlobalAlphaFlag === 'boolean' &&
    Number.isInteger(state.dropShadowDiagnostic.document.compositeChannels.signedLayerCount),
    'safe document diagnostic must describe PSD composite alpha-channel semantics from the layer-info header');
  assert.equal(state.dropShadowDiagnostic?.document?.compositeDecodeParity?.alphaMismatchPixels, 0,
    'ag-psd ImageData and Canvas composite decode paths must preserve alpha identically');
  assert.equal(state.dropShadowDiagnostic?.document?.layerCompositeDecodeParity?.comparedLayerCount, 38,
    'ImageData and Canvas decode paths must cover all 38 layer bitmaps');
  assert.equal(state.dropShadowDiagnostic?.document?.layerCompositeDecodeParity?.alphaMismatchPixels, 0,
    'ImageData and Canvas decode paths must preserve every layer alpha value identically');
  assert.equal(state.dropShadowDiagnostic?.document?.rawLayerChannelInventory?.layerCount, 38,
    'raw PSD channel inventory must cover all 38 source layers');
  assert.ok(state.dropShadowDiagnostic?.document?.rawLayerChannelInventory?.channelIdCounts &&
    Object.keys(state.dropShadowDiagnostic.document.rawLayerChannelInventory.channelIdCounts).length > 0,
    'raw PSD channel inventory must report channel identifiers as aggregate counts');
  assert.equal(state.dropShadowDiagnostic?.document?.rawAlphaDecodeParity?.layersCompared, 38,
    'independent raw-channel alpha decoder must cover all 38 layer transparency channels');
  assert.equal(state.dropShadowDiagnostic?.document?.rawAlphaDecodeParity?.alphaMismatchPixels, 0,
    'independent raw-channel alpha decoding must match the ag-psd layer alpha bitmap');
  assert.equal(state.dropShadowDiagnostic?.document?.rawAlphaDecodeParity?.decodeErrorCount, 0,
    'independent raw-channel alpha decoding must consume every encoded row without errors');
  assert.equal(state.dropShadowDiagnostic?.document?.rawCompositeAlphaDecodeParity?.alphaMismatchPixels, 0,
    'independent raw merged-composite alpha decoding must match ag-psd composite alpha');
  assert.equal(state.dropShadowDiagnostic?.document?.rawCompositeAlphaDecodeParity?.decodeErrorCount, 0,
    'independent raw merged-composite alpha decoding must consume the encoded alpha plane');
  assert.ok(Number.isInteger(state.dropShadowDiagnostic?.document?.compositeDecodeParity?.transparentRgbMismatchPixels) &&
    Number.isInteger(state.dropShadowDiagnostic?.document?.compositeDecodeParity?.partialAlphaRgbMismatchPixels) &&
    Number.isInteger(state.dropShadowDiagnostic?.document?.compositeDecodeParity?.opaqueRgbMismatchPixels),
    'composite decode diagnostics must classify RGB differences by alpha without exposing pixels');
  assert.equal(state.dropShadowDiagnostic?.layers?.length, 4, 'all four drop-shadow records must be discovered');
  assert.ok(state.dropShadowDiagnostic.layers.every(layer => typeof layer.effectsDisabled === 'boolean' &&
    layer.dropShadow.every(effect => typeof effect.enabled === 'boolean')),
    'safe diagnostic must capture effect-level enabled flags and layer-level disabled state');
  assert.ok(Number.isInteger(state.compositeAudit?.alphaMismatchPixels) &&
    Number.isFinite(state.compositeAudit?.alphaMismatchRatio),
    'composition audit must expose merged-alpha mismatch metrics');
  assert.ok(state.compositeAudit.alphaMismatchRatio > 0.05,
    'the pinned inconsistent PSD must identify merged transparency outside the visible layer stack');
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
    alphaMismatchPixels: state.compositeAudit?.alphaMismatchPixels ?? null,
    alphaMismatchRatio: state.compositeAudit?.alphaMismatchRatio ?? null,
    warningVisible: state.warningVisible,
    animateDisabled: state.animateDisabled
  }));
  }
} finally {
  await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
