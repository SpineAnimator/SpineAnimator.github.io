// Production PSD acceptance trigger marker: [prod-psd-e2e]
/* Public, frontend-only interface. Private 2Spine animation and Linux Spine code is NOT included. */
(() => {
  'use strict';
  const $ = id => document.getElementById(({ create: 'generate', file: 'source-file', url: 'source-url', preview: 'source-preview' })[id] || id);
  const sourceUrlInput = $('url');
  const STUDIO = 'https://spine-studio.spine-animator-f8692224.workers.dev';
  const EXPORTER = 'https://spine-generator.spine-animator-f8692224.workers.dev';
  let downloadURL = null;
  const LIMIT = 180 * 1024 * 1024;
  function message(text) { $('status').textContent = text; }
  function clearDownload() {
    if (downloadURL) URL.revokeObjectURL(downloadURL);
    downloadURL = null;
    $('download').hidden = true;
  }
  async function fetchLimited(url, init, limit = LIMIT, stage = 'Remote request', timeoutMs = 15000) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { ...init, credentials: 'omit', mode: 'cors',
        redirect: 'error', signal: controller.signal });
      if (!response.ok) {
        let reason = '', remoteCode = '';
        if (/json/i.test(response.headers.get('content-type') || '')) {
          try {
            const detail = await response.json();
            reason = detail?.error?.message || (typeof detail?.error === 'string' ? detail.error : '') || detail?.message || '';
            remoteCode = detail?.error?.code || detail?.code || detail?.errorCode || '';
          } catch (_) {}
        }
        const error = new Error(stage + ': HTTP ' + response.status +
          (reason ? ' — ' + String(reason).slice(0, 240) : ''));
        error.status = response.status;
        error.remoteCode = String(remoteCode || '');
        error.cfRay = response.headers.get('cf-ray') || '';
        const retryAfter = Number(response.headers.get('retry-after'));
        error.retryAfterMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 0;
        throw error;
      }
      const expected = Number(response.headers.get('content-length'));
      if (expected > limit) throw Error(stage + ': response is too large');
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength > limit) throw Error(stage + ': response is too large');
      return { response, bytes };
    } catch (error) {
      if (error?.name === 'AbortError') {
        const timeout = Error(stage + ': ' + Math.round(timeoutMs / 1000) + '-second network timeout');
        timeout.code = 'NETWORK_TIMEOUT';
        timeout.cause = error;
        throw timeout;
      }
      if (error?.name === 'TypeError' || /failed to fetch|networkerror|load failed|fetch failed/i.test(String(error?.message || ''))) {
        const network = Error(stage + ': network/CORS/DNS/TLS connection failed (' + String(error?.message || 'fetch failed').slice(0, 160) + ')');
        network.code = 'NETWORK_ERROR';
        network.cause = error;
        throw network;
      }
      throw error;
    } finally { clearTimeout(timeout); }
  }
  const PLAN_API = 'https://spine-plan-api.spine-animator-f8692224.workers.dev';
  async function fetchPlannerWithRetry(body) {
    const client = globalThis.SpinePlannerClient;
    if (!client || typeof client.fetchPlannerWithRetry !== 'function')
      throw Error('Asynchronous AI planner client is unavailable.');
    return client.fetchPlannerWithRetry(body, { baseUrl: PLAN_API, fetchLimited, message });
  }
  async function inspectSpineZip(bytes, plannedClips, source) {
    if (!(bytes instanceof ArrayBuffer) || bytes.byteLength < 22)
      throw Error('ZIP archive is truncated.');
    const view = new DataView(bytes);
    const minEocd = Math.max(0, bytes.byteLength - 22 - 65535);
    let eocd = -1;
    for (let p = bytes.byteLength - 22; p >= minEocd; p--) {
      if (view.getUint32(p, true) === 0x06054b50) { eocd = p; break; }
    }
    if (eocd < 0) throw Error('ZIP end-of-central-directory record is missing.');
    const disk = view.getUint16(eocd + 4, true);
    const centralDisk = view.getUint16(eocd + 6, true);
    const diskEntries = view.getUint16(eocd + 8, true);
    const entries = view.getUint16(eocd + 10, true);
    const centralSize = view.getUint32(eocd + 12, true);
    const centralOffset = view.getUint32(eocd + 16, true);
    const commentLength = view.getUint16(eocd + 20, true);
    if (disk !== 0 || centralDisk !== 0 || diskEntries !== entries || !entries || entries > 1024 ||
        entries === 0xffff || centralOffset === 0xffffffff || centralSize === 0xffffffff ||
        centralOffset + centralSize !== eocd || eocd + 22 + commentLength !== bytes.byteLength)
      throw Error('ZIP directory metadata is inconsistent or unsupported.');
    const decoder = new TextDecoder();
    const files = new Map();
    const localOffsets = new Set();
    const ranges = [];
    const crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
      crcTable[n] = c >>> 0;
    }
    function crc32(data) {
      let c = 0xffffffff;
      for (let i = 0; i < data.length; i++) c = (c >>> 8) ^ crcTable[(c ^ data[i]) & 255];
      return (c ^ 0xffffffff) >>> 0;
    }
    async function unpack(method, packed) {
      if (method === 0) return packed;
      if (method === 8 && typeof DecompressionStream === 'function') {
        const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        return new Uint8Array(await new Response(stream).arrayBuffer());
      }
      throw Error('Unsupported ZIP compression method: ' + method);
    }
    let cursor = centralOffset;
    for (let i = 0; i < entries; i++) {
      if (cursor + 46 > eocd || view.getUint32(cursor, true) !== 0x02014b50)
        throw Error('ZIP central directory entry is corrupt.');
      const flags = view.getUint16(cursor + 8, true);
      const method = view.getUint16(cursor + 10, true);
      const expectedCrc = view.getUint32(cursor + 16, true);
      const compressedSize = view.getUint32(cursor + 20, true);
      const uncompressedSize = view.getUint32(cursor + 24, true);
      const nameLength = view.getUint16(cursor + 28, true);
      const extraLength = view.getUint16(cursor + 30, true);
      const entryCommentLength = view.getUint16(cursor + 32, true);
      const startDisk = view.getUint16(cursor + 34, true);
      const localOffset = view.getUint32(cursor + 42, true);
      if ((flags & 1) || startDisk !== 0 || compressedSize === 0xffffffff ||
          uncompressedSize === 0xffffffff || localOffset === 0xffffffff ||
          cursor + 46 + nameLength + extraLength + entryCommentLength > eocd)
        throw Error('Encrypted, multi-disk or ZIP64 entries are not supported.');
      const name = decoder.decode(new Uint8Array(bytes, cursor + 46, nameLength));
      if (!name || name.startsWith('/') || name.includes('\\') ||
          name.split('/').some(part => part === '..' || part === '') ||
          files.has(name) || localOffsets.has(localOffset))
        throw Error('ZIP contains an unsafe or duplicate path.');
      if (localOffset + 30 > centralOffset || view.getUint32(localOffset, true) !== 0x04034b50)
        throw Error('ZIP local file header is corrupt: ' + name);
      const localFlags = view.getUint16(localOffset + 6, true);
      const localMethod = view.getUint16(localOffset + 8, true);
      const localCrc = view.getUint32(localOffset + 14, true);
      const localCompressed = view.getUint32(localOffset + 18, true);
      const localUncompressed = view.getUint32(localOffset + 22, true);
      const localNameLength = view.getUint16(localOffset + 26, true);
      const localExtraLength = view.getUint16(localOffset + 28, true);
      const localName = decoder.decode(new Uint8Array(bytes, localOffset + 30, localNameLength));
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      const dataEnd = dataStart + compressedSize;
      if (localName !== name || localFlags !== flags || localMethod !== method ||
          dataEnd > centralOffset || dataEnd > bytes.byteLength ||
          (!(flags & 8) && (localCrc !== expectedCrc ||
            localCompressed !== compressedSize || localUncompressed !== uncompressedSize)))
        throw Error('ZIP local and central records disagree: ' + name);
      const packed = new Uint8Array(bytes, dataStart, compressedSize);
      const raw = await unpack(method, packed);
      if (raw.byteLength !== uncompressedSize || crc32(raw) !== expectedCrc)
        throw Error('ZIP entry size or CRC32 check failed: ' + name);
      files.set(name, raw);
      localOffsets.add(localOffset);
      ranges.push([localOffset, dataEnd, name]);
      cursor += 46 + nameLength + extraLength + entryCommentLength;
    }
    if (cursor !== centralOffset + centralSize)
      throw Error('ZIP central directory size does not match its entries.');
    ranges.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < ranges.length; i++)
      if (ranges[i][0] < ranges[i - 1][1])
        throw Error('ZIP local entries overlap: ' + ranges[i][2]);
    for (const name of ['skeleton.json', 'skeleton.atlas', 'manifest.json'])
      if (!files.has(name)) throw Error('ZIP is missing required file: ' + name);
    if (!source || !Array.isArray(source.layers) || !Array.isArray(plannedClips) || !plannedClips.length)
      throw Error('Source layer inventory or planned clip list is missing.');
    const skeleton = JSON.parse(decoder.decode(files.get('skeleton.json')));
    const manifest = JSON.parse(decoder.decode(files.get('manifest.json')));
    if (!skeleton.skeleton || !/^4\.3(?:\.|$)/.test(String(skeleton.skeleton.spine || '')) ||
        !Array.isArray(skeleton.bones) || !skeleton.bones.length ||
        !Array.isArray(skeleton.slots) || !skeleton.slots.length ||
        !skeleton.animations || typeof skeleton.animations !== 'object')
      throw Error('ZIP does not contain a valid Spine 4.3 skeleton.');
    if (manifest.backend !== '2spine-cloud-executor' || manifest.spine !== '4.3.26' ||
        manifest.layerCount !== source.layers.length || manifest.clipCount !== plannedClips.length ||
        manifest.validation?.setupPreserved !== true ||
        manifest.validation?.drawOrderPreserved !== true ||
        manifest.validation?.frameZeroPreserved !== true ||
        manifest.renderEvidence?.status !== 'not-rendered' || manifest.renderEvidence?.frameCount !== 0 ||
        manifest.artisticApproval !== 'pending' || manifest.releaseReady !== false ||
        manifest.nativeSpineEditorFile !== false)
      throw Error('ZIP manifest does not certify the expected source-preserving pending export.');
    const expectedAnimations = plannedClips.map(clip => clip.id).sort();
    const animationEntries = Object.entries(skeleton.animations);
    const actualAnimations = animationEntries.map(entry => entry[0]).sort();
    if (expectedAnimations.length !== actualAnimations.length ||
        expectedAnimations.some((name, index) => name !== actualAnimations[index]))
      throw Error('ZIP animation names do not match the AI-authored clips.');
    const atlasText = decoder.decode(files.get('skeleton.atlas'));
    const textureNames = Array.from(files.keys()).filter(name => /^images\/.+\.png$/i.test(name)).sort();
    const expectedTextures = source.layers.map(layer => 'images/' + layer.id + '.png').sort();
    if (textureNames.length !== expectedTextures.length ||
        expectedTextures.some((name, index) => name !== textureNames[index]))
      throw Error('ZIP texture inventory does not match the original PSD layers.');
    for (const layer of source.layers) {
      const name = 'images/' + layer.id + '.png';
      const png = files.get(name);
      if (!png || png.length < 24 ||
          [137, 80, 78, 71, 13, 10, 26, 10].some((value, index) => png[index] !== value))
        throw Error('ZIP contains an invalid source texture: ' + layer.id);
      const pngView = new DataView(png.buffer, png.byteOffset, png.byteLength);
      const pngWidth = pngView.getUint32(16, false);
      const pngHeight = pngView.getUint32(20, false);
      if (String.fromCharCode(...png.slice(12, 16)) !== 'IHDR' ||
          pngWidth !== layer.bounds.width || pngHeight !== layer.bounds.height)
        throw Error('ZIP texture dimensions changed for source layer: ' + layer.id);
      if (!atlasText.includes(name) || !atlasText.includes('\n' + layer.id + '\n'))
        throw Error('Spine atlas is missing source layer region: ' + layer.id);
    }
    function scan(value, path, depth, found) {
      if (!value || typeof value !== 'object' || depth > 16) return;
      if (Array.isArray(value)) {
        if (/\.bones\.[^.]+\.(translate|rotate|scale|shear)$/.test(path) ||
            /\.slots\.[^.]+\.(rgba|rgb|alpha|attachment)$/.test(path) ||
            /\.drawOrder$/.test(path)) {
          const frames = value.map((frame, index) => frame && typeof frame === 'object' &&
            !Array.isArray(frame) && (Number.isFinite(frame.time) || index === 0)
            ? { ...frame, time: Number.isFinite(frame.time) ? frame.time : 0 } : null).filter(Boolean);
          const poses = new Set(frames.map(frame => JSON.stringify(Object.fromEntries(
            Object.entries(frame).filter(([key]) => !['time', 'curve', 'c2', 'c3'].includes(key))
          ))));
          if (frames.length >= 2 && new Set(frames.map(frame => frame.time)).size >= 2 && poses.size >= 2)
            found.push({ path, keys: frames.length, distinctTimes: new Set(frames.map(frame => frame.time)).size });
        }
        for (let i = 0; i < value.length; i++) scan(value[i], path + '[' + i + ']', depth + 1, found);
        return;
      }
      for (const [key, child] of Object.entries(value))
        scan(child, path ? path + '.' + key : key, depth + 1, found);
    }
    const moving = [];
    for (const [name, animation] of animationEntries) {
      const before = moving.length;
      scan(animation, name, 0, moving);
      if (moving.length === before)
        throw Error('Static Spine animation rejected: "' + name + '" has no changing visual timelines.');
    }
    return { animationNames: actualAnimations, movingTimelines: moving,
      zipEntries: files.size, textureFiles: textureNames, manifest };
  }

  function aiSchemaError(message) {
    const error = Error(message);
    error.code = 'AI_SCHEMA_INVALID';
    throw error;
  }
  function validateVisualAnalysis(analysis, source) {
    if (!analysis || typeof analysis !== 'object' || !analysis.subject ||
        typeof analysis.subject.kind !== 'string' || !analysis.subject.kind.trim() ||
        !Number.isFinite(analysis.subject.confidence) || analysis.subject.confidence < 0 ||
        analysis.subject.confidence > 1 || !Array.isArray(analysis.parts) || analysis.parts.length > 10000 ||
        !Array.isArray(analysis.warnings))
      aiSchemaError('AI visual analysis schema is invalid: subject.kind, subject.confidence and parts[] are required');
    const partIds = new Set();
    for (const part of analysis.parts) {
      if (!part || typeof part.id !== 'string' || !part.id.trim() || partIds.has(part.id) ||
          typeof part.kind !== 'string' || !part.kind.trim() ||
          !Number.isFinite(part.confidence) || part.confidence < 0 || part.confidence > 1 ||
          !['primary', 'secondary', 'effects', 'ui', 'static'].includes(part.motionRole) ||
          !Array.isArray(part.layerIds) || !Array.isArray(part.chains) ||
          part.chains.length > 10000)
        aiSchemaError('AI visual analysis contains an invalid part record');
      partIds.add(part.id);
      if (part.layerIds.some(id => !source.layers.some(layer => layer.id === id)))
        aiSchemaError('AI visual analysis references an unknown PSD layer');
      for (const chain of part.chains) {
        if (!chain || !Array.isArray(chain.points) || chain.points.length < 2 || chain.points.length > 10000 ||
            chain.points.some(point => !point || !Number.isFinite(point.x) || !Number.isFinite(point.y) ||
              point.x < 0 || point.y < 0 || point.x > source.width || point.y > source.height))
          aiSchemaError('AI visual analysis contains an invalid or out-of-bounds chain');
      }
    }
  }
  function validateAIPlan(plan, source, description = '') {
    if (!plan || typeof plan !== 'object' || !plan.scene ||
        !Array.isArray(plan.scene.nodes) || !plan.scene.nodes.length ||
        !Array.isArray(plan.scene.clips) || !plan.scene.clips.length)
      aiSchemaError('AI returned no complete scene with non-empty animation clips');
    const scene = plan.scene;
    const nodes = new Map(scene.nodes.map(node => [node?.id, node]));
    if (nodes.size !== scene.nodes.length || scene.nodes.some(node => !node ||
        typeof node.id !== 'string' || !node.id.trim()))
      aiSchemaError('AI scene contains missing or duplicate node IDs');
    const order = Array.isArray(scene.drawOrder) ? scene.drawOrder : scene.nodes.map(node => node.id);
    if (order.length !== scene.nodes.length || new Set(order).size !== scene.nodes.length ||
        order.some(id => !nodes.has(id)))
      aiSchemaError('AI scene draw order is incomplete or contains unknown nodes');
    const assets = order.map(id => nodes.get(id)).filter(node => node.asset).map(node => node.asset);
    if (assets.length !== source.layers.length ||
        assets.some((id, index) => id !== source.layers[index].id))
      aiSchemaError('AI scene changed the exact source layer inventory or draw order');
    const validation = plan.validation;
    if (!validation || validation.initialPosePreserved !== true ||
        validation.drawOrderPreserved !== true || validation.sourceLayers !== source.layers.length)
      aiSchemaError('AI scene did not certify the original frame-zero pose, draw order and source layer count');
    const clipIds = new Set();
    for (const clip of scene.clips) {
      if (!clip || typeof clip.id !== 'string' || !clip.id.trim() || clipIds.has(clip.id) ||
          clip.id === 'technical_bounce_unapproved' ||
          !Number.isFinite(clip.duration) || clip.duration <= 0 || clip.duration > 86400 ||
          !Array.isArray(clip.tracks) || !clip.tracks.length)
        aiSchemaError('AI clip is missing a unique ID, valid duration or authored node tracks');
      clipIds.add(clip.id);
      let moving = false;
      for (const track of clip.tracks) {
        if (!track || !nodes.has(track.target) ||
            !['x', 'y', 'z', 'rotation', 'scaleX', 'scaleY', 'opacity', 'depth'].includes(track.property) ||
            !Array.isArray(track.keys) || track.keys.length < 2 || track.keys.length > 10000)
          aiSchemaError('AI clip contains an invalid track or fewer than two keyframes');
        let previous = -1;
        const values = new Set();
        for (const key of track.keys) {
          if (!key || !Number.isFinite(key.time) || key.time < 0 || key.time > clip.duration ||
              key.time <= previous || !Number.isFinite(key.value) ||
              (key.interpolation !== undefined && !['linear', 'stepped'].includes(key.interpolation)) ||
              key.curve !== undefined)
            aiSchemaError('AI clip contains invalid, unordered or unsupported keyframe data');
          previous = key.time;
          values.add(key.value);
        }
        if (values.size > 1) moving = true;
      }
      if (!moving) aiSchemaError('AI clip "' + clip.id + '" is static and has no changing numeric node pose');
    }
    if (!plan.analysis) aiSchemaError('AI visual analysis is required for source-layer motion coverage');
    validateVisualAnalysis(plan.analysis, source);
    const coverage = globalThis.SpineAnimationCoverage;
    if (!coverage || typeof coverage.validateAnimationCoverage !== 'function')
      aiSchemaError('AI animation coverage validator is unavailable');
    try {
      coverage.validateAnimationCoverage(plan, source, description);
    } catch (error) {
      aiSchemaError('AI animation coverage failed: ' + String(error?.message || error).slice(0, 500));
    }
    return true;
  }
  async function requestAIPlan(body, source) {
    let current = body;
    for (let repair = 0; repair < 2; repair++) {
      try {
        const result = await fetchPlannerWithRetry(current);
        let plan;
        try { plan = JSON.parse(new TextDecoder().decode(result.bytes)); }
        catch (_) { aiSchemaError('AI planner returned malformed JSON'); }
        validateAIPlan(plan, source, JSON.parse(current).description || '');
        return plan;
      } catch (error) {
        const schemaFailure = error?.code === 'AI_SCHEMA_INVALID' ||
          error?.remoteCode === 'ANALYSIS_SCHEMA' ||
          /ANALYSIS_SCHEMA|Invalid visual subject|visual analysis schema/i.test(String(error?.message || ''));
        if (!schemaFailure || repair >= 1) throw error;
        const corrected = JSON.parse(current);
        corrected.instructions = String(corrected.instructions || '') +
          ' REPAIR THE PREVIOUS AI RESPONSE. Return a complete valid scene and visual analysis. ' +
          'analysis.subject must be an object {kind: non-empty string, confidence: finite 0..1}; ' +
          'use kind unclassified and confidence 0 when uncertain, never a string subject. ' +
          'analysis.parts must be an array; every part has id, kind, confidence, motionRole, layerIds and chains arrays. ' +
          'motionRole must be primary, secondary, effects, ui or static. Assign every visible source layer exactly once. ' +
          'Every non-static part layer must have a changing numeric animation track. ' +
          'For WIN, victory, reward, success or celebration, animate at least three source layers, including a primary reveal and effects layer when source effects exist. ' +
          'All opacity key values MUST be normalized fractions from 0 to 1; never use percentages or 0..255 values. ' +
          'Preserve exact source layers, frame zero and draw order. Do not emit a technical fallback.';
        corrected.description = String(corrected.description || '') +
          '\n\nCorrective validation request: ' + String(error.message || error).slice(0, 500) +
          '. Return a corrected AI-authored scene; do not relax source-preservation or animation checks.';
        current = JSON.stringify(corrected);
        if (current.length > 19 * 1024 * 1024)
          throw Error('AI repair request exceeds the 19 MB planning limit');
        message('AI response did not match the strict scene schema; requesting one corrected AI plan…');
      }
    }
    throw Error('AI planner could not produce a valid scene after one schema repair');
  }

  function sourceURL(text) {
    const value = typeof text === 'string' ? text.trim() : '';
    if (!value) throw Error('No PSD file selected. Attach a .psd file or paste a public HTTPS link.');
    let u;
    try { u = new URL(value); }
    catch (_) { throw Error('The PSD link is not a valid absolute URL. Paste a complete HTTPS link or attach the PSD file.'); }
    if (u.protocol !== 'https:' || u.username || u.password || u.port || u.hash)
      throw Error('Provide a public HTTPS PSD or supported file-share link');
    if (['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
      throw Error('Private network URLs are not supported');
    if (['drive.google.com', 'drive.usercontent.google.com'].includes(u.hostname)) {
      const fileLink = u.hostname === 'drive.google.com' &&
        /^\/file\/d\/[A-Za-z0-9_-]{10,128}(?:\/(?:view|preview|edit))?\/?$/.test(u.pathname);
      const directLink = ['/uc', '/open', '/download'].includes(u.pathname) &&
        /^[A-Za-z0-9_-]{10,128}$/.test(u.searchParams.get('id') || '');
      if (!fileLink && !directLink) throw Error('Provide a Google Drive file link, not a folder');
      return u;
    }
    if (u.hostname === 'storage.to') {
      if (!/^\/[A-Za-z0-9]{4,64}$/.test(u.pathname) || u.search)
        throw Error('Provide a public storage.to file-share link');
      return u;
    }
    if (!/\.(psd|psb)$/i.test(u.pathname)) throw Error('Provide a direct PSD/PSB, Google Drive or storage.to link');
    return u;
  }
  const PUBLIC_MIRROR_SHA256 = 'b5f50a5dc500ee2c45d1c817213995ab092a33b754febc903aa5e861b20757d4';
  async function checkMirror(bytes) {
    if (bytes.byteLength !== 40062699) throw Error('Mirror size does not match archived original');
    if (!crypto.subtle?.digest) throw Error('Browser cannot verify mirror SHA-256');
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
      b => b.toString(16).padStart(2, '0')).join('');
    if (hash !== PUBLIC_MIRROR_SHA256) throw Error('Mirror content is not the verified original');
    return bytes;
  }
  async function getBytes() {
    const selectedFiles = Array.from($('file')?.files || []);
    const file = selectedFiles.find(item => /\.(?:psd|psb|json)$/i.test(item.name || '')) || selectedFiles[0] || null;
    if (file) {
      if (typeof file.arrayBuffer !== 'function') throw Error('The selected PSD file cannot be read by this browser');
      if (!Number.isFinite(file.size) || file.size > LIMIT) throw Error('PSD is larger than 180 MB or has an invalid size');
      if (file.size < (/\.json$/i.test(file.name || '') ? 2 : 26)) throw Error('Selected source file is empty or truncated');
      const bytes = await file.arrayBuffer();
      if (!(bytes instanceof ArrayBuffer) || bytes.byteLength !== file.size)
        throw Error('The selected PSD could not be read completely');
      return bytes;
    }
    const link = sourceUrlInput?.value?.trim() || '';
    if (!link) throw Error('Attach a PSD file or paste a public HTTPS link before creating animation.');
    const u = sourceURL(link);
    const suffix = '/api/psd-source?url=' + encodeURIComponent(u.href);
    const routes = [];
    if (['files.catbox.moe', 'litter.catbox.moe'].includes(u.hostname)) {
      routes.push(['PSD cache', 'https://spine-psd-cache.spine-animator-f8692224.workers.dev' + suffix]);
      routes.push(['PSD generator', EXPORTER + suffix]);
      // A local browser may reach Catbox even when Cloudflare cannot.
      routes.push(['Direct Catbox', u.href]);
      if (u.hostname === 'files.catbox.moe')
        routes.push(['Alternate Catbox', 'https://litter.catbox.moe' + u.pathname]);
    } else if (['drive.google.com', 'drive.usercontent.google.com'].includes(u.hostname)) {
      routes.push(['Google Drive', 'https://spine-drive-source.spine-animator-f8692224.workers.dev' + suffix]);
    } else if (u.hostname === 'storage.to') {
      routes.push(['Public storage.to', STUDIO + '/api/source?url=' + encodeURIComponent(u.href)]);
    } else {
      routes.push(['PSD download', u.href]);
    }
    const failures = [];
    for (const [name, endpoint] of routes) {
      message('Loading PSD via ' + name + '…');
      try {
        const bytes = (await fetchLimited(endpoint, { method: 'GET' }, LIMIT, name, 45000)).bytes;
        const head = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 6));
        const version = head.length === 6 ? (head[4] << 8) | head[5] : 0;
        if (head.length !== 6 || String.fromCharCode(...head.slice(0, 4)) !== '8BPS' ||
            ![1, 2].includes(version))
          throw Error(name + ': server returned an empty or invalid PSD/PSB');
        return bytes;
      } catch (error) { failures.push(error.message); }
    }
    // These mirrors were previously recorded for Cherry. Never substitute them
    // for nf4g80 unless the ENTIRE 40 MB file matches the archived digest.
    if (u.hostname === 'files.catbox.moe' && u.pathname === '/nf4g80.psd') {
      for (const mirror of ['https://storage.to/CVheHAUuY', 'https://storage.to/GzLxDhgMT']) {
        try {
          message('Checking original Cherry backup…');
          const endpoint = STUDIO + '/api/source?url=' + encodeURIComponent(mirror);
          const bytes = (await fetchLimited(endpoint, { method: 'GET' }, LIMIT, 'Cherry backup', 45000)).bytes;
          return await checkMirror(bytes);
        } catch (error) { failures.push(error.message); }
      }
    }
    throw Error('Source unavailable or empty. Choose the original PSD using File, or paste a working public Drive/storage.to link. Routes: ' +
      failures.slice(0, 5).join(' | ').slice(0, 600));
  }
  function canvasOf(img) {
    if (!img) return null;
    if (img instanceof HTMLCanvasElement) return img;
    const width = Number(img.width), height = Number(img.height);
    if (!(width > 0 && height > 0)) return null;
    const c = document.createElement('canvas');
    c.width = width; c.height = height;
    if (img.data && img.data.length === width * height * 4)
      c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(img.data), width, height), 0, 0);
    else if (img.canvas instanceof HTMLCanvasElement) c.getContext('2d').drawImage(img.canvas, 0, 0);
    else return null;
    return c;
  }
  function loadEmbeddedPNG(dataURL, layerId) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(Error('PSD2JSON layer PNG could not be decoded: ' + layerId));
      image.src = dataURL;
    });
  }
  async function parsePSD2JSONFiles(files) {
    const importer = window.SpinePSD2JSON;
    if (!importer || typeof importer.importFiles !== 'function')
      throw Error('PSD2JSON importer failed to load. Refresh the page and select the JSON metadata plus all exported PNG layers.');
    return importer.importFiles(files);
  }
  async function parsePSD2JSON(buffer) {
    let documentData;
    try {
      documentData = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer));
    } catch (_) {
      throw Error('File is neither a valid PSD nor a valid PSD2JSON package (.json with embedded PNG layers)');
    }
    if (!documentData || typeof documentData !== 'object' ||
        !documentData.canvas || !Array.isArray(documentData.layers)) {
      if (documentData?.PhotoshopToSpine || documentData?.skeleton || documentData?.bones)
        throw Error('This is a Spine skeleton JSON, not a PSD2JSON source package. Export the layer images as PNG and package them as canvas + layers[].image data URLs.');
      throw Error('PSD2JSON package must contain canvas {width,height} and layers[] with embedded PNG images');
    }
    const width = Number(documentData.canvas.width);
    const height = Number(documentData.canvas.height);
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
        width > 16384 || height > 16384 || width * height > 25000000)
      throw Error('PSD2JSON canvas dimensions are invalid or exceed 25 megapixels');
    if (documentData.layers.length < 1 || documentData.layers.length > 250)
      throw Error('PSD2JSON package must contain 1..250 raster layers');
    const ids = new Set();
    let encodedBytes = 0;
    const layers = [];
    for (let index = 0; index < documentData.layers.length; index++) {
      const layer = documentData.layers[index];
      const bounds = layer?.bounds;
      const id = String(layer?.id || '');
      if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(id) || ids.has(id))
        throw Error('PSD2JSON layer ' + (index + 1) + ' has an invalid or duplicate ID');
      ids.add(id);
      if (!bounds || !Number.isInteger(bounds.x) || !Number.isInteger(bounds.y) ||
          !Number.isInteger(bounds.width) || !Number.isInteger(bounds.height) ||
          bounds.width < 1 || bounds.height < 1 || bounds.width > 16384 || bounds.height > 16384 ||
          Math.abs(bounds.x) > 50000 || Math.abs(bounds.y) > 50000)
        throw Error('PSD2JSON layer has invalid pixel bounds: ' + id);
      const image = String(layer.image || '');
      const match = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/i.exec(image);
      if (!match) throw Error('PSD2JSON layer must contain an embedded PNG data URL: ' + id);
      encodedBytes += match[1].length;
      if (encodedBytes > 220 * 1024 * 1024)
        throw Error('PSD2JSON embedded PNG data exceeds the 220 MB safety limit');
      layers.push({ id, name: String(layer.name || id), bounds: { ...bounds }, image });
    }
    const composite = document.createElement('canvas');
    composite.width = width; composite.height = height;
    const context = composite.getContext('2d', { alpha: true });
    if (!context) throw Error('Browser could not create the PSD2JSON composition canvas');
    for (const layer of layers) {
      const image = await loadEmbeddedPNG(layer.image, layer.id);
      if (image.naturalWidth !== layer.bounds.width || image.naturalHeight !== layer.bounds.height)
        throw Error('PSD2JSON PNG dimensions do not match layer bounds: ' + layer.id);
      context.drawImage(image, layer.bounds.x, layer.bounds.y);
    }
    return { width, height, composite, layers, sourceFormat: 'PSD2JSON',
      sourceOrigin: documentData.sourceOrigin || documentData.PhotoshopToSpine?.sourceOrigin || null };
  }
  async function parseSource(buffer, filename = '') {
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 2)
      throw Error('Source file is empty or unreadable');
    const signature = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 4));
    if (signature.length === 4 && String.fromCharCode(...signature) === '8BPS')
      return parsePSD(buffer);
    if (/\.json$/i.test(filename) || [0x7b, 0x5b, 0xef].includes(signature[0]))
      return await parsePSD2JSON(buffer);
    if (/\.(?:psd|psb)$/i.test(filename)) return parsePSD(buffer);
    throw Error('Unsupported source format. Attach a layered .psd or PSD2JSON .json package.');
  }
  function parsePSD(buffer) {
    const signature = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 4));
    if (signature.length !== 4 || String.fromCharCode(...signature) !== '8BPS')
      throw Error('Invalid PSD header');
    const parser = window.agPsd || window['ag-psd'];
    if (!parser?.readPsd) throw Error('PSD parser failed to load');
    const psd = parser.readPsd(buffer, { useImageData: true, skipThumbnail: true });
    if (!(psd.width > 0 && psd.height > 0) || psd.width * psd.height > 25000000)
      throw Error('Unsupported PSD dimensions');
    const composite = canvasOf(psd.imageData || psd.canvas || psd);
    if (!composite) throw Error('PSD composite is unavailable');
    const layers = [], renderLayers = [], names = new Set();
    const sourceFeatureAudit = [];
    const effectRasterizer = window.SpineLayerEffects;
    if (!effectRasterizer?.rasterizeLayerEffects || !effectRasterizer?.rasterizeLayerMask ||
        !effectRasterizer?.mergeClippingStack)
      throw Error('PSD layer mask/effect/clipping rasterizer failed to load');
    function uniqueLayerId(name) {
      let id = String(name || 'layer').replace(/[^\w.-]/g, '_').slice(0,70) || 'layer';
      const base = id; let suffix = 1;
      while (names.has(id)) id = base + '_' + suffix++;
      names.add(id);
      return id;
    }
    function applyEffects(record) {
      const effectResult = effectRasterizer.rasterizeLayerEffects({
        width: record.width, height: record.height, data: record.data,
        effects: record.layerEffects, resolutionScale: record.resolutionScale,
        globalAngle: record.globalAngle
      });
      const effectWidth = Number(effectResult.width) || record.width;
      const effectHeight = Number(effectResult.height) || record.height;
      const effectOffset = effectResult.offset || { x: 0, y: 0 };
      record.diagnostic.effectRaster = { inputWidth: record.width, inputHeight: record.height, outputWidth: effectWidth, outputHeight: effectHeight, offset: effectOffset, applied: effectResult.applied || [], unsupported: effectResult.unsupported || [] };
      record.data = new Uint8ClampedArray(effectResult.data);
      record.width = effectWidth;
      record.height = effectHeight;
      record.bounds = {
        x: record.bounds.x + Number(effectOffset.x || 0),
        y: record.bounds.y + Number(effectOffset.y || 0),
        width: effectWidth, height: effectHeight
      };
      record.diagnostic.effects = effectResult.unsupported || [];
      record.diagnostic.appliedEffects = effectResult.applied || [];
      return record;
    }
    function summarizeEffect(effect) {
      if (!effect || typeof effect !== 'object') return effect;
      const summary = {};
      for (const key of ['enabled','size','distance','angle','opacity','useGlobalLight','spread','choke','noise','blendMode','color','antiAlias','contour']) {
        if (effect[key] !== undefined) summary[key] = effect[key];
      }
      return summary;
    }
    function auditLayerFeatures(layer, group = false) {
      const effects = [];
      if (layer.effects && typeof layer.effects === 'object') {
        for (const [key, raw] of Object.entries(layer.effects)) {
          if (key === 'disabled' || key === 'scale') continue;
          const items = Array.isArray(raw) ? raw : [raw];
          if (items.some(effect => effect?.enabled === true)) effects.push(key);
        }
      }
      const masks = ['mask','realMask','vectorMask','userMask','filterMask','filterEffectsMasks']
        .filter(key => !!layer[key]);
      const raster = layer.imageData || layer.canvas || layer;
      const effectDetails = {};
      if (layer.effects && typeof layer.effects === 'object') {
        for (const [key, raw] of Object.entries(layer.effects)) {
          if (key === 'disabled' || key === 'scale') continue;
          effectDetails[key] = Array.isArray(raw) ? raw.map(summarizeEffect) : summarizeEffect(raw);
        }
      }
      sourceFeatureAudit.push({
        name: String(layer.name || 'Layer'), group,
        clipping: layer.clipping === true,
        blendMode: String(layer.blendMode || 'normal'),
        opacity: Number(layer.opacity ?? 1),
        adjustment: !!layer.adjustment,
        text: !!layer.text,
        smartObject: !!(layer.smartObject || layer.placedLayer || layer.linkedLayer),
        imageData: { width: Number(raster.width || 0), height: Number(raster.height || 0) },
        placedLayer: layer.placedLayer ? {
          type: layer.placedLayer.type || null,
          width: Number(layer.placedLayer.width || 0),
          height: Number(layer.placedLayer.height || 0),
          transform: Array.isArray(layer.placedLayer.transform) ? layer.placedLayer.transform.slice(0,8) : null,
          nonAffineTransform: !!layer.placedLayer.nonAffineTransform,
          warp: !!layer.placedLayer.warp
        } : null,
        masks, effects, effectDetails,
        bounds: {
          left: Number(layer.left || 0), top: Number(layer.top || 0),
          right: Number(layer.right || 0), bottom: Number(layer.bottom || 0)
        },
        children: Array.isArray(layer.children) ? layer.children.length : 0
      });
    }
    function prepareLayer(layer, alpha) {
      auditLayerFeatures(layer, false);
      const original = canvasOf(layer.imageData || layer.canvas || layer);
      if (!original) return null;
      const canvas = document.createElement('canvas');
      canvas.width = original.width; canvas.height = original.height;
      const context = canvas.getContext('2d');
      if (!context) throw Error('PSD layer raster canvas is unavailable');
      context.globalAlpha = alpha;
      context.drawImage(original, 0, 0);
      let sourceData = context.getImageData(0, 0, canvas.width, canvas.height).data;
      const maskResult = { applied: [], unsupported: [] };
      for (const key of ['mask', 'realMask']) {
        if (!layer[key]) continue;
        const result = effectRasterizer.rasterizeLayerMask({
          data: sourceData, width: canvas.width, height: canvas.height,
          mask: layer[key], layerLeft: Number(layer.left || 0), layerTop: Number(layer.top || 0)
        });
        sourceData = result.data;
        if (result.applied) maskResult.applied.push(key);
        for (const reason of result.unsupported) maskResult.unsupported.push(key + ': ' + reason);
      }
      for (const key of ['vectorMask', 'userMask', 'filterMask', 'filterEffectsMasks']) {
        if (layer[key]) maskResult.unsupported.push(key + ': mask type is not rasterized by the bitmap-mask renderer');
      }
      const name = String(layer.name || 'Layer');
      const id = uniqueLayerId(name);
      return {
        id, name, clipping: layer.clipping === true,
        width: canvas.width, height: canvas.height,
        data: new Uint8ClampedArray(sourceData),
        bounds: { x: Number(layer.left || 0), y: Number(layer.top || 0), width: canvas.width, height: canvas.height },
        layerEffects: layer.effects,
        resolutionScale: (Number(psd.imageResources?.resolutionInfo?.horizontalResolution) || 72) / 72,
        globalAngle: psd.imageResources?.globalAngle,
        diagnostic: {
          id, name, effects: [], appliedEffects: [],
          masks: maskResult.unsupported, appliedMasks: maskResult.applied,
          renderingBaked: false
        }
      };
    }
    function finalizeSegment(records) {
      if (!records.length) return;
      // PhotoshopToSpine v7.54 merges clipped layers into their base first.
      // Clip-layer effects are baked before the merge; base effects are baked after it.
      const prepared = records.map(record => record.clipping ? applyEffects(record) : record);
      const merged = effectRasterizer.mergeClippingStack(prepared);
      for (let record of merged) {
        record = applyEffects(record);
        const clippedDiagnostics = record.mergedClippingLayers || [];
        record.diagnostic.mergedClippingLayers = clippedDiagnostics;
        for (const clipped of clippedDiagnostics) {
          record.diagnostic.effects.push(...(clipped.effects || []));
          record.diagnostic.masks.push(...(clipped.masks || []));
          record.diagnostic.appliedEffects.push(...(clipped.appliedEffects || []));
          record.diagnostic.appliedMasks.push(...(clipped.appliedMasks || []));
        }
        record.diagnostic.renderingBaked =
          record.diagnostic.effects.length === 0 && record.diagnostic.masks.length === 0;
        const canvas = document.createElement('canvas');
        canvas.width = record.width; canvas.height = record.height;
        const context = canvas.getContext('2d');
        if (!context) throw Error('PSD merged layer canvas is unavailable');
        context.putImageData(new ImageData(new Uint8ClampedArray(record.data), record.width, record.height), 0, 0);
        layers.push({ id: record.id, image: canvas.toDataURL('image/png'), bounds: { ...record.bounds } });
        renderLayers.push({ canvas, bounds: { ...record.bounds }, diagnostic: record.diagnostic });
      }
    }
    function walk(container, visible = true, opacity = 1) {
      const segment = [];
      const flush = () => { finalizeSegment(segment); segment.length = 0; };
      for (const layer of (container.children || []).slice().reverse()) {
        const enabled = visible && layer.hidden !== true;
        if (!enabled) { flush(); continue; }
        if (layer.blendMode && !['normal', 'pass through'].includes(layer.blendMode))
          throw Error('Rasterize unsupported blend mode: ' + layer.blendMode);
        let alpha = layer.opacity === undefined ? 1 : Number(layer.opacity);
        if (alpha > 1) alpha /= 255;
        alpha = Math.max(0, Math.min(1, alpha * opacity));
        if (layer.children && layer.children.length) {
          auditLayerFeatures(layer, true);
          flush();
          if (layer.clipping) throw Error('PSD clipping groups require Photoshop-compatible group rasterization');
          if (layer.effects && Object.values(layer.effects).some(value =>
            Array.isArray(value) ? value.some(effect => effect?.enabled === true) : value?.enabled === true))
            throw Error('PSD group layer effects require Photoshop-compatible group rasterization');
          walk(layer, enabled, alpha);
          continue;
        }
        if (layer.adjustment) {
          flush();
          throw Error('PSD adjustment layers require Photoshop-compatible rasterization before animation');
        }
        const record = prepareLayer(layer, alpha);
        if (!record) {
          if (layer.clipping) throw Error('PSD clipping layer has no rasterized pixel content: ' + String(layer.name || 'unnamed'));
          flush();
          continue;
        }
        segment.push(record);
      }
      flush();
    }
    walk(psd);
    if (!layers.length || layers.length > 250) throw Error('PSD needs 1..250 visible raster layers');
    const sourcePixels = composite.getContext('2d').getImageData(0, 0, psd.width, psd.height).data;
    function renderLayerOrder(items) {
      const canvas = document.createElement('canvas');
      canvas.width = psd.width; canvas.height = psd.height;
      const context = canvas.getContext('2d');
      for (const item of items) context.drawImage(item.canvas, item.bounds.x, item.bounds.y);
      return context.getImageData(0, 0, psd.width, psd.height).data;
    }
    const composition = window.SpineSourceComposition;
    if (!composition?.compareRGBA) throw Error('PSD composition validator failed to load');
    const renderingReadiness = composition.inspectLayerRendering?.(renderLayers.map(item => item.diagnostic));
    if (!renderingReadiness) throw Error('PSD rendering-readiness validator failed to load');
    if (!renderingReadiness.ready)
      throw Error('PSD_RENDERING_PENDING: Photoshop effects and masks are not rasterized into source-layer PNGs: ' + renderingReadiness.blockedLayers.join('; ') + '. Export is blocked until the layer renderer bakes these features and composition parity passes.');
    const forward = composition.compareRGBA(sourcePixels, renderLayerOrder(renderLayers));
    const reverse = composition.compareRGBA(sourcePixels, renderLayerOrder(renderLayers.slice().reverse()));
    const best = forward.meanAbsoluteError <= reverse.meanAbsoluteError ? forward : reverse;
    if (!best.equivalent) {
      console.info('PSD_SOURCE_FEATURE_AUDIT', JSON.stringify(sourceFeatureAudit));
      const styledLayers = composition.describeLayerEffects(renderLayers.map(item => item.diagnostic));
      const detail = styledLayers.length ? ' Styled source layers: ' + styledLayers.join('; ') + '.' : ' Check adjustment layers, blend modes and masks.';
      const clippingLayers = renderLayers.flatMap(item => item.diagnostic.mergedClippingLayers || []);
      throw Error('PSD_LAYER_COMPOSITION_MISMATCH: extracted layer pixels do not reproduce the merged PSD (mean error ' + (best.meanAbsoluteError * 100).toFixed(2) + '%, changed pixels ' + (best.changedPixelRatio * 100).toFixed(2) + '%).' + detail + (clippingLayers.length ? ' Merged clipping layers: ' + clippingLayers.map(layer => layer.name || layer.id).join(', ') + '.' : '') + ' Photoshop layer styles/effects must be rasterized before animation; no visually degraded ZIP was created.');
    }
    return { width: psd.width, height: psd.height, composite, layers };
  }
  // Submit the exported Spine ZIP to the private renderer. Credentials remain
  // short-lived session tokens; the browser never receives a GitHub credential.
  async function requestPrivateVideoRender(zipBytes, animationNames) {
    const archive = 'https://spine-archive.vladyslavchaplygin.workers.dev';
    const healthResponse = await fetch(archive + '/api/health', { cache: 'no-store' });
    if (!healthResponse.ok) throw Error('Private video service health check failed (HTTP ' + healthResponse.status + ')');
    const health = await healthResponse.json();
    if (health.privateVideoRenderConfigured !== true)
      throw Error('Private video previews are not enabled on the server yet. Your Spine ZIP is ready to download.');
    const sessionResponse = await fetch(archive + '/api/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    if (!sessionResponse.ok) throw Error('Private render session could not be created (HTTP ' + sessionResponse.status + ')');
    const session = await sessionResponse.json();
    if (typeof session.token !== 'string' || session.token.length < 20) throw Error('Private render session response is invalid');
    const file = new File([zipBytes], 'spine-project.zip', { type: 'application/zip' });
    if (file.size > 64 * 1024 * 1024) throw Error('Spine ZIP exceeds the 64 MiB private render limit');
    const form = new FormData(); form.set('file', file, file.name); form.set('purpose', 'private-render-source');
    const upload = await fetch(archive + '/api/assets/catbox', { method: 'POST', headers: { authorization: 'Bearer ' + session.token }, body: form });
    if (!upload.ok) throw Error('Private Spine ZIP upload failed (HTTP ' + upload.status + ')');
    const source = await upload.json();
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', zipBytes)), b => b.toString(16).padStart(2, '0')).join('');
    if (source.visibility !== 'private' || source.verified !== true || source.sha256 !== digest || typeof source.url !== 'string')
      throw Error('Private ZIP upload did not pass SHA-256 read-back verification');
    const created = await fetch(archive + '/api/private-render-jobs', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + session.token },
      body: JSON.stringify({ sourceUrl: source.url, sourceSha256: digest, animations: animationNames })
    });
    if (!created.ok) throw Error('Private video render could not be queued (HTTP ' + created.status + ')');
    let job = await created.json();
    const deadline = Date.now() + 45 * 60 * 1000;
    while (Date.now() < deadline) {
      if (job.status === 'ready' && Array.isArray(job.videos) && job.videos.length) return job.videos;
      if (job.status === 'failed') throw Error(job.error || 'Private video render failed');
      message('Spine ZIP ready. Rendering video previews (' + String(job.status || 'queued') + ')…');
      await new Promise(resolve => setTimeout(resolve, Math.max(5000, Math.min(15000, Number(job.pollAfterMs) || 7000))));
      const poll = await fetch(archive + '/api/private-render-jobs/' + encodeURIComponent(job.jobId), {
        headers: { authorization: 'Bearer ' + session.token }, cache: 'no-store'
      });
      if (!poll.ok) throw Error('Private video render status failed (HTTP ' + poll.status + ')');
      job = await poll.json();
    }
    throw Error('Private video render exceeded the 45-minute wait limit');
  }

  // The AI model may time out on complex PSDs. This explicitly labelled
  // technical motion preserves every original source layer at frame zero.
  // It is not an artistic animation or a substitute for the user's prompt.
  async function create() {
    clearDownload();
    $('create').disabled = true;
    let stage = 'input validation';
    try {
      const motion = $('prompt').value.trim();
      if (!motion || motion.length > 20000) throw Error('Enter a motion description (up to 20,000 characters)');
      const selectedFiles = Array.from($('file')?.files || []);
      const metadataFiles = selectedFiles.filter(file => /\.json$/i.test(file.name || ''));
      const pngFiles = selectedFiles.filter(file => /\.png$/i.test(file.name || ''));
      const selectedSourceFile = metadataFiles[0] || selectedFiles.find(file => /\.(?:psd|psb)$/i.test(file.name || '')) || selectedFiles[0] || null;
      let source;
      if (metadataFiles.length && pngFiles.length) {
        stage = 'PSD2JSON parsing';
        message('Reading PSD2JSON metadata and exported PNG layers…');
        source = await parsePSD2JSONFiles(selectedFiles);
      } else {
        stage = 'PSD input';
        message('Loading source artwork…');
        const rawPSD = await getBytes();
        stage = /\.json$/i.test(selectedSourceFile?.name || '') ? 'PSD2JSON parsing' : 'PSD parsing';
        source = await parseSource(rawPSD, selectedSourceFile?.name || '');
        source.loadedBytes = rawPSD.byteLength;
      }
      if (source.sourceFormat === 'PSD2JSON') {
        $('source-notes').textContent = 'Preview reconstructed from PSD2JSON layer PNGs. The export does not contain an independent merged Photoshop composite, so pixel-for-pixel composite parity is not verified.';
        $('source-notes').hidden = false;
      } else {
        $('source-notes').hidden = true;
      }
      $('layer-count').textContent = String(source.layers.length);
      $('source-size').textContent = source.width + ' × ' + source.height;
      $('source-mode').textContent = source.sourceFormat || 'PSD';
      $('source-name').textContent = source.sourceName || selectedSourceFile?.name || sourceUrlInput?.value?.trim().split('/').pop().split('?')[0] || 'PSD';
      $('source-bytes').textContent = (source.loadedBytes || 0).toLocaleString('en-US');
      const preview = $('preview');
      preview.width = source.width; preview.height = source.height;
      preview.getContext('2d').drawImage(source.composite, 0, 0);
      preview.hidden = false;
      const request = JSON.stringify({ canvas: { width: source.width, height: source.height },
        image: source.composite.toDataURL('image/png'),
        layers: source.layers, description: motion,
        instructions: 'Preserve original draw order and all source layer pixels. Keep frame-zero setup pose. This MUST be a genuinely animated Spine scene, never static keys: author real translate/rotate/scale/shear or mesh-deform timelines with at least two different numeric poses at distinct timestamps in every requested motion clip. Include anticipation, action, follow-through, settle and return where appropriate. Do not emit duplicate keys or empty animations. Verify evaluated poses differ over time while frame zero matches the source. Do not fake 360-degree depth. If returning visual analysis, analysis.subject MUST be an object with a non-empty kind string and finite confidence from 0 to 1; use kind unclassified and confidence 0 when semantics are uncertain. analysis.parts MUST be an array; every part needs id, kind, confidence, layerIds and chains arrays. Every chain must have at least two finite in-bounds points. Every part MUST include motionRole: primary|secondary|effects|ui|static. Assign every visible source layer exactly once; classify only unrelated background as static. Every non-static part layer MUST have a changing numeric track. Opacity key values MUST be normalized fractions from 0 to 1; never use percentages or 0..255 values. For WIN/reward/success/celebration, include an animated primary reveal, animated effects, and at least three distinct moving source layers. Never return subject as a plain string.' });
      if (request.length > 19 * 1024 * 1024) throw Error('PSD exceeds cloud planning limit');
      stage = 'AI planning';
      message('Cloud animation in progress…');
      let plan;
      try {
        plan = await requestAIPlan(request, source);
      } catch (error) {
        // Network failures, invalid AI schemas and source-preservation failures
        // all fail closed. A schema mismatch gets one explicit AI repair request;
        // no technical or template ZIP is ever created.
        throw Error('AI planning failed closed: ' + (error?.message || String(error)) +
          '. No technical fallback ZIP was created.');
      }
      const exportBody = JSON.stringify({ canvas: { width: source.width, height: source.height },
        scene: plan.scene, layers: source.layers });
      if (exportBody.length > 19 * 1024 * 1024) throw Error('Export payload is too large');
      stage = 'Spine ZIP export';
      message('Exporting Spine ZIP…');
      const result = await fetchLimited(EXPORTER + '/api/build', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: exportBody
      }, 200 * 1024 * 1024, 'Spine ZIP exporter', 45000);
      const sig = new Uint8Array(result.bytes, 0, 4);
      if (sig.length < 4 || sig[0] !== 80 || sig[1] !== 75 || sig[2] !== 3 || sig[3] !== 4)
        throw Error('Server did not return a valid ZIP header');
      const animationAudit = await inspectSpineZip(result.bytes, plan.scene.clips, source);
      console.info('SPINE_ANIMATION_CONTENT_AUDIT', animationAudit);
      downloadURL = URL.createObjectURL(new Blob([result.bytes], { type: 'application/zip' }));
      $('download').href = downloadURL;
      $('download').hidden = false;
      if (window.__SA_TEST_MODE__ === true) {
        message('ZIP ready. Check animations in Spine Editor 4.3 before production.');
      } else {
        message('ZIP ready. Starting private Chromium/FFmpeg video render…');
        requestPrivateVideoRender(result.bytes, animationAudit.animationNames).then(videos => {
          showChatVideoPreviews(videos);
          message('MP4/WebM previews are ready. Check the result in Spine Editor 4.3 before production.');
        }).catch(error => {
          console.warn('PRIVATE_SPINE_VIDEO_RENDER_FAILED', error);
          message('ZIP ready. Video preview unavailable: ' + (error?.message || String(error)));
        });
      }
    } catch (error) {
      const detail = error?.name === 'AbortError' ? '15-second network timeout' :
        (error?.message || String(error));
      message('Generation failed [' + stage + ']: ' + detail);
    } finally {
      $('create').disabled = false;
    }
  }
  $('create').addEventListener('click', create);
  $('prompt').addEventListener('keydown', event => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); create(); } });
  $('file')?.addEventListener('change', () => { if (sourceUrlInput) sourceUrlInput.value = ''; clearDownload(); });
  sourceUrlInput?.addEventListener('change', () => { const fileInput = $('file'); if (fileInput) fileInput.value = ''; clearDownload(); });
  $('prompt').addEventListener('input', clearDownload);

  // Conversation layer: preserves the existing PSD/Spine execution path.
  const chatHistory = $('chat-history');
  const chatWelcome = $('chat-welcome');
  let chatStatusBubble = null;
  let chatResultBubble = null;
  let chatVideoBubble = null;
  const chatVideoObjectUrls = new Set();
  function chatAppend(text, kind) {
    const value = String(text || '').trim();
    if (!value || !chatHistory) return null;
    // Attaching a source must not collapse the welcome block before the
    // user's next pointer gesture; that layout shift can move Animate mid-click.
    if (kind !== 'attachment') {
      document.body.classList.add('has-chat-content');
      if (chatWelcome) chatWelcome.hidden = true;
    }
    const node = document.createElement('div');
    node.className = kind === 'attachment' ? 'chat-attachment-message' :
      kind === 'assistant' ? 'chat-assistant-message' : 'chat-user-message';
    node.textContent = value;
    chatHistory.appendChild(node);
    // Appending a source attachment must not smooth-scroll the viewport: that moves
    // the composer under an in-flight pointer gesture and can drop the Animate click.
    if (kind !== 'attachment') node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    return node;
  }
  const chatPrompt = $('prompt');
  const chatCreate = $('create');
  const chatFile = $('file');
  const chatUrl = $('url');
  const chatStatus = $('status');
  const chatDownload = $('download');
  let lastChatPrompt = '';
  let lastChatSubmittedAt = 0;
  function clearChatResult() {
    if (chatResultBubble) { chatResultBubble.remove(); chatResultBubble = null; }
    if (chatVideoBubble) { chatVideoBubble.remove(); chatVideoBubble = null; }
    for (const url of chatVideoObjectUrls) URL.revokeObjectURL(url);
    chatVideoObjectUrls.clear();
    const sourcePreview = $('preview');
    if (sourcePreview) sourcePreview.hidden = false;
    if (chatStatusBubble) { chatStatusBubble.remove(); chatStatusBubble = null; }
  }
  function safeVideoSource(item) {
    if (!item || typeof item !== 'object') return null;
    const format = String(item.format || '').toLowerCase();
    const mime = format === 'webm' ? 'video/webm' : format === 'mp4' ? 'video/mp4' : '';
    if (!mime) return null;
    let src = typeof item.url === 'string' ? item.url : typeof item.src === 'string' ? item.src : '';
    if (!src && item.blob instanceof Blob) {
      src = URL.createObjectURL(item.blob); chatVideoObjectUrls.add(src);
    }
    if (!src && (item.bytes instanceof ArrayBuffer || ArrayBuffer.isView(item.bytes))) {
      const blob = new Blob([item.bytes], { type: mime });
      src = URL.createObjectURL(blob); chatVideoObjectUrls.add(src);
    }
    if (!src || !(src.startsWith('blob:') || /^https:\/\//i.test(src))) return null;
    return { animation: String(item.animation || 'animation').slice(0, 120), format, mime, src };
  }
  function showChatVideoPreviews(detail) {
    const values = Array.isArray(detail) ? detail : Array.isArray(detail?.videos) ? detail.videos : [];
    const groups = new Map();
    for (const raw of values) {
      const item = safeVideoSource(raw); if (!item) continue;
      if (!groups.has(item.animation)) groups.set(item.animation, []);
      groups.get(item.animation).push(item);
    }
    if (!groups.size || !chatHistory) return false;
    if (chatVideoBubble) chatVideoBubble.remove();
    chatVideoBubble = document.createElement('div');
    chatVideoBubble.className = 'chat-assistant-message chat-video-message';
    const heading = document.createElement('strong'); heading.textContent = 'Animation previews';
    chatVideoBubble.appendChild(heading);
    for (const [animation, sources] of groups) {
      const card = document.createElement('section'); card.className = 'chat-video-clip';
      const label = document.createElement('div'); label.className = 'chat-video-label'; label.textContent = animation;
      const video = document.createElement('video');
      video.className = 'chat-video-player'; video.controls = true; video.playsInline = true;
      video.loop = true; video.muted = true; video.preload = 'metadata';
      const ordered = sources.slice().sort((a, b) => (a.format === 'webm' ? 0 : 1) - (b.format === 'webm' ? 0 : 1));
      for (const source of ordered) {
        const tag = document.createElement('source'); tag.src = source.src; tag.type = source.mime; video.appendChild(tag);
      }
      card.append(label, video); chatVideoBubble.appendChild(card);
    }
    chatHistory.appendChild(chatVideoBubble);
    document.body.classList.add('has-chat-content');
    if (chatWelcome) chatWelcome.hidden = true;
    const sourcePreview = $('preview');
    if (sourcePreview) sourcePreview.hidden = true;
    chatVideoBubble.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    return true;
  }
  // Private video-render integration posts ready URLs here after CI artifacts
  // have been moved to the authenticated result store. Static posters are not accepted.
  window.addEventListener('sa:video-preview-ready', event => { showChatVideoPreviews(event.detail); });
  window.SpineAnimatorVideoPreview = Object.freeze({ show: showChatVideoPreviews });
  function submitChatPrompt() {
    const value = chatPrompt?.value?.trim();
    const now = Date.now();
    if (!value || (value === lastChatPrompt && now - lastChatSubmittedAt < 1200)) return;
    lastChatPrompt = value;
    lastChatSubmittedAt = now;
    clearChatResult();
    chatAppend(value, 'user');
  }
  if (chatCreate) chatCreate.addEventListener('click', submitChatPrompt, true);
  if (chatPrompt) chatPrompt.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') submitChatPrompt();
  }, true);
  if (chatFile) chatFile.addEventListener('change', () => {
    const file = chatFile.files && chatFile.files[0];
    if (file) { clearChatResult(); chatAppend((/\.json$/i.test(file.name || '') ? 'Attached PSD2JSON package: ' : 'Attached PSD: ') + file.name, 'attachment'); }
  });
  if (chatUrl) chatUrl.addEventListener('change', () => {
    const value = chatUrl.value.trim();
    if (value) { clearChatResult(); chatAppend('Source link: ' + value, 'attachment'); }
  });
  if (chatStatus && typeof MutationObserver === 'function') {
    const observer = new MutationObserver(() => {
      const value = chatStatus.textContent.trim();
      if (!value) return;
      document.body.classList.add('has-chat-content');
      if (!chatStatusBubble) {
        chatStatusBubble = document.createElement('div');
        chatStatusBubble.className = 'chat-assistant-message chat-progress-message';
        chatHistory.appendChild(chatStatusBubble);
      }
      chatStatusBubble.textContent = value;
    });
    observer.observe(chatStatus, { childList: true, characterData: true, subtree: true });
  }
  if (chatDownload && typeof MutationObserver === 'function') {
    const observer = new MutationObserver(() => {
      if (chatDownload.hidden || !chatDownload.href || chatResultBubble) return;
      chatResultBubble = document.createElement('div');
      chatResultBubble.className = 'chat-assistant-message chat-result-message';
      const label = document.createElement('strong');
      label.textContent = 'Spine project package ready';
      const link = document.createElement('a');
      link.href = chatDownload.href;
      link.textContent = 'Download Spine project';
      link.className = 'chat-result-link';
      link.setAttribute('download', chatDownload.getAttribute('download') || 'spine-project.zip');
      chatResultBubble.append(label, document.createTextNode(' '), link);
      chatHistory.appendChild(chatResultBubble);
    });
    observer.observe(chatDownload, { attributes: true, attributeFilter: ['href', 'hidden', 'download'] });
  }
})();
