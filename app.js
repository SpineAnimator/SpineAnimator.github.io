// Production PSD acceptance trigger marker: [prod-psd-e2e]
/* Public, frontend-only interface. Private 2Spine animation and Linux Spine code is NOT included. */
(() => {
  'use strict';
  const $ = id => document.getElementById(({ create: 'generate', file: 'source-file', url: 'source-url', preview: 'source-preview' })[id] || id);
  const sourceUrlInput = $('url');
  const CLOUD_PSD_API = 'https://spine-psd-converter.spine-animator-f8692224.workers.dev';
  const MAX_CLOUD_PSD_BYTES = 90 * 1024 * 1024;
  const EXPORTER = 'https://spine-generator.spine-animator-f8692224.workers.dev';
  let downloadURL = null;
  let sourceDownloadURL = null;
  let imacToken = null;
  const LIMIT = 180 * 1024 * 1024;
  function message(text) { $('status').textContent = text; }
  function clearDownload() {
    if (downloadURL) URL.revokeObjectURL(downloadURL);
    if (sourceDownloadURL) URL.revokeObjectURL(sourceDownloadURL);
    downloadURL = null;
    sourceDownloadURL = null;
    $('download').hidden = true;
    const sourceDownload = $('source-download');
    if (sourceDownload) sourceDownload.hidden = true;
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
    if (!value) throw Error('Upload a PSD/PSB file or paste a public HTTPS PSD/PSB URL.');
    let u;
    try { u = new URL(value); }
    catch (_) { throw Error('The PSD link is not a valid absolute URL. Paste a complete HTTPS link.'); }
    const host = u.hostname.toLowerCase();
    if (u.protocol !== 'https:' || u.username || u.password || u.port || u.hash ||
        host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
        host === '::1' || /^127\./.test(host) || /^10\./.test(host) ||
        /^192\.168\./.test(host) || /^169\.254\./.test(host))
      throw Error('Provide a public HTTPS PSD/PSB URL; private network addresses are not allowed.');
    if (host === 'drive.google.com') {
      const fileLink = u.pathname.match(/^\/file\/d\/([A-Za-z0-9_-]{10,128})(?:\/(?:view|preview|edit))?\/?$/);
      const id = fileLink?.[1] || u.searchParams.get('id');
      if (!id || !/^[A-Za-z0-9_-]{10,128}$/.test(id))
        throw Error('Provide a public Google Drive file link, not a folder.');
      return new URL('https://drive.google.com/uc?export=download&id=' + encodeURIComponent(id));
    }
    if (host === 'storage.to') {
      if (!/^\/[A-Za-z0-9]{4,64}$/.test(u.pathname) || u.search)
        throw Error('Provide a public storage.to file-share link.');
      return u;
    }
    if (!/\.(?:psd|psb)$/i.test(u.pathname))
      throw Error('Provide a direct public .psd/.psb URL, Google Drive file link or storage.to link.');
    return u;
  }
  async function uploadCloudPSD(file) {
    if (!file || typeof file.slice !== 'function' || !/\.(?:psd|psb)$/i.test(file.name || ''))
      throw Error('Select one .psd or .psb file.');
    if (file.size < 26) throw Error('The selected PSD/PSB file is empty or truncated.');
    if (file.size > MAX_CLOUD_PSD_BYTES)
      throw Error('PSD/PSB files must be 90 MiB or smaller.');
    message('Preparing ' + file.name + ' for Cloud Photoshop…');
    const created = await fetchLimited(CLOUD_PSD_API + '/api/uploads', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fileName: file.name, size: file.size })
    }, 1024 * 1024, 'Cloud Photoshop upload session', 30000);
    let upload;
    try { upload = JSON.parse(new TextDecoder().decode(created.bytes)); }
    catch (_) { throw Error('Cloud Photoshop returned an invalid upload session.'); }
    if (!/^[a-f0-9]{32}$/.test(upload.uploadId || '') ||
        !Number.isInteger(upload.chunkSize) || upload.chunkSize < 1 ||
        !Number.isInteger(upload.partCount) || upload.partCount < 1 ||
        upload.partCount !== Math.ceil(file.size / upload.chunkSize))
      throw Error(upload.error?.message || 'Cloud Photoshop could not initialize the PSD/PSB upload.');
    const uploadedParts = [];
    for (let index = 0; index < upload.partCount; index++) {
      const start = index * upload.chunkSize;
      const chunk = file.slice(start, Math.min(file.size, start + upload.chunkSize));
      await fetchLimited(CLOUD_PSD_API + '/api/uploads/' + encodeURIComponent(upload.uploadId) + '/' + index, {
        method: 'PUT',
        headers: { 'content-type': 'application/octet-stream' },
        body: chunk
      }, 1024 * 1024, 'Cloud Photoshop file upload', 120000);
      uploadedParts.push(index);
      const percent = Math.round(Math.min(file.size, start + chunk.size) / file.size * 100);
      message('Uploading ' + file.name + ' to Cloud Photoshop (' + percent + '%)…');
    }
    const completed = await fetchLimited(CLOUD_PSD_API + '/api/uploads/' + encodeURIComponent(upload.uploadId) + '/complete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ uploadedParts })
    }, 1024 * 1024, 'Cloud Photoshop upload completion', 30000);
    try { return JSON.parse(new TextDecoder().decode(completed.bytes)); }
    catch (_) { throw Error('Cloud Photoshop returned an invalid queued-job response.'); }
  }

  async function requestCloudPSD2JSONArchive(file) {
    let job;
    if (file) {
      job = await uploadCloudPSD(file);
    } else {
      const source = sourceURL(sourceUrlInput?.value || '');
      message('Submitting PSD URL to Cloud Photoshop…');
      const created = await fetchLimited(CLOUD_PSD_API + '/api/jobs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sourceUrl: source.href })
      }, 1024 * 1024, 'Cloud Photoshop queue', 30000);
      try { job = JSON.parse(new TextDecoder().decode(created.bytes)); }
      catch (_) { throw Error('Cloud Photoshop returned an invalid job response.'); }
    }
    if (!job.jobId || !/^[a-f0-9]{32}$/.test(job.jobId))
      throw Error(job.error?.message || 'Cloud Photoshop did not create a conversion job.');
    const deadline = Date.now() + 45 * 60 * 1000;
    while (Date.now() < deadline) {
      const polled = await fetchLimited(CLOUD_PSD_API + '/api/jobs/' + encodeURIComponent(job.jobId), {
        method: 'GET', cache: 'no-store'
      }, 1024 * 1024, 'Cloud Photoshop status', 30000);
      try { job = JSON.parse(new TextDecoder().decode(polled.bytes)); }
      catch (_) { throw Error('Cloud Photoshop returned an invalid job status.'); }
      if (job.status === 'failed')
        throw Error('Cloud Photoshop conversion failed: ' + (job.error?.message || job.error?.code || 'unknown error'));
      if (job.status === 'succeeded') break;
      if (!['queued', 'processing'].includes(job.status))
        throw Error('Cloud Photoshop returned an unexpected job state: ' + String(job.status));
      message('Cloud Photoshop is rendering PSD layers (' + job.status + ')…');
      await new Promise(resolve => setTimeout(resolve, Math.max(3000, Math.min(15000, Number(job.pollAfterMs) || 5000))));
    }
    if (job.status !== 'succeeded') throw Error('Cloud Photoshop conversion exceeded the 45-minute wait limit.');
    message('Downloading validated Spine JSON + images…');
    const result = await fetchLimited(CLOUD_PSD_API + '/api/jobs/' + encodeURIComponent(job.jobId) + '/download', {
      method: 'GET', cache: 'no-store'
    }, 220 * 1024 * 1024, 'Cloud Photoshop package download', 120000);
    const signature = new Uint8Array(result.bytes, 0, 4);
    if (signature.length !== 4 || signature[0] !== 0x50 || signature[1] !== 0x4b ||
        signature[2] !== 0x03 || signature[3] !== 0x04)
      throw Error('Cloud Photoshop did not return a valid ZIP package.');
    return result.bytes;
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
      layers.push({
        id, name: String(layer.name || id), sourceName: String(layer.sourceName || layer.name || id),
        sourceIndex: Number.isInteger(layer.sourceIndex) ? layer.sourceIndex : null,
        sourceRecordId: layer.sourceRecordId || null, visible: layer.visible !== false,
        opacity: layer.opacity ?? 255, depth: layer.depth ?? 0, groupPath: layer.groupPath || [],
        blendMode: layer.blendMode || 'normal', bounds: { ...bounds }, image
      });
    }
    const composite = document.createElement('canvas');
    composite.width = width; composite.height = height;
    const context = composite.getContext('2d', { alpha: true });
    if (!context) throw Error('Browser could not create the PSD2JSON composition canvas');
    if (documentData.compositeImage) {
      const merged = await loadEmbeddedPNG(documentData.compositeImage, 'Photoshop template composite');
      if (merged.naturalWidth !== width || merged.naturalHeight !== height)
        throw Error('Photoshop template dimensions do not match the PSD/PSB canvas');
      context.drawImage(merged, 0, 0);
    } else {
      for (const layer of layers) {
        const image = await loadEmbeddedPNG(layer.image, layer.id);
        if (image.naturalWidth !== layer.bounds.width || image.naturalHeight !== layer.bounds.height)
          throw Error('PSD2JSON PNG dimensions do not match layer bounds: ' + layer.id);
        context.drawImage(image, layer.bounds.x, layer.bounds.y);
      }
    }
    return {
      width, height, composite, layers,
      sourceFormat: documentData.sourceFormat || 'PSD2JSON',
      sourceOrigin: documentData.sourceOrigin || documentData.PhotoshopToSpine?.sourceOrigin || null,
      sourceLayers: Array.isArray(documentData.sourceLayers) ? documentData.sourceLayers : null,
      compositeAudit: documentData.compositeAudit || null,
      imacConversion: documentData.imacConversion || null,
      sourceFileName: documentData.sourceFileName || null,
      compositionVerified: documentData.compositionVerified === true
    };
  }

  function parsePSDMetadata(buffer) {
    const parser = window.agPsd || window['ag-psd'] || window.agPsd?.default;
    if (!parser?.readPsd) throw Error('PSD metadata parser did not load.');
    let psd;
    try {
      psd = parser.readPsd(buffer, { skipThumbnail: true, skipLayerImageData: true, skipCompositeImageData: true });
    } catch (error) {
      throw Error('Could not read the PSD/PSB source-layer map: ' + error.message);
    }
    const width = Number(psd.width), height = Number(psd.height);
    if (!(width > 0 && height > 0 && width <= 16384 && height <= 16384 && width * height <= 25000000))
      throw Error('PSD/PSB canvas dimensions are invalid or exceed 25 megapixels.');
    const sourceLayers = [];
    let sourceIndex = 0;
    function walk(container, parentVisible = true, parentOpacity = 1, depth = 0, groupPath = []) {
      const children = Array.isArray(container.children) ? container.children.slice().reverse() : [];
      for (const layer of children) {
        const name = String(layer.name || ('Layer ' + sourceIndex));
        const isGroup = Array.isArray(layer.children);
        const visible = parentVisible && layer.hidden !== true;
        const rawOpacity = layer.opacity === undefined ? 255 : Number(layer.opacity);
        const ownOpacity = Math.max(0, Math.min(1, rawOpacity > 1 ? rawOpacity / 255 : rawOpacity));
        const opacity = Math.round(parentOpacity * ownOpacity * 255);
        const left = Number(layer.left ?? 0), top = Number(layer.top ?? 0);
        const right = Number(layer.right ?? left), bottom = Number(layer.bottom ?? top);
        const bounds = right > left && bottom > top
          ? { x: left, y: top, width: right - left, height: bottom - top } : null;
        const kind = isGroup ? 'group' : layer.text ? 'text'
          : (layer.placedLayer || layer.smartObject) ? 'smart-object'
          : layer.adjustment ? 'adjustment' : 'raster';
        const id = 'psd-layer-' + sourceIndex;
        sourceLayers.push({
          id, sourceRecordId: String(layer.id ?? id), sourceName: name, sourceIndex,
          visible, opacity, depth, groupPath: groupPath.slice(), bounds, kind,
          blendMode: String(layer.blendMode || 'normal'), clipping: !!layer.clipping,
          effects: layer.effects && typeof layer.effects === 'object' ? Object.keys(layer.effects) : [],
          masks: ['mask', 'realMask', 'vectorMask', 'userMask'].filter(key => !!layer[key])
        });
        sourceIndex++;
        if (isGroup) walk(layer, visible, parentOpacity * ownOpacity, depth + 1, [...groupPath, name]);
      }
    }
    walk(psd);
    if (!sourceLayers.length || sourceLayers.length > 1000)
      throw Error('PSD source-layer map is empty or exceeds 1000 records.');
    return { width, height, sourceLayers };
  }

  async function canvasFromPngBytes(bytes) {
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width; canvas.height = bitmap.height;
    canvas.getContext('2d').drawImage(bitmap, 0, 0);
    bitmap.close?.();
    return canvas;
  }

  function transformedAttachmentCanvas(sourceCanvas, slot, attachment, bones, meta) {
    const geometry = window.SASpineGeometry;
    const transform = geometry.attachmentTransform(slot, attachment, bones, meta);
    const rawBounds = geometry.attachmentBounds(slot, attachment, bones, meta);
    const left = Math.floor(rawBounds.x + 1e-7), top = Math.floor(rawBounds.y + 1e-7);
    const right = Math.ceil(rawBounds.x + rawBounds.width - 1e-7);
    const bottom = Math.ceil(rawBounds.y + rawBounds.height - 1e-7);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, right - left); canvas.height = Math.max(1, bottom - top);
    const context = canvas.getContext('2d');
    context.translate(transform.center.x - left, transform.center.y - top);
    context.transform(transform.matrix.a, -transform.matrix.b, -transform.matrix.c, transform.matrix.d, 0, 0);
    context.drawImage(sourceCanvas, -transform.width / 2, -transform.height / 2);
    return { canvas, bounds: { x: left, y: top, width: canvas.width, height: canvas.height } };
  }

  function auditAttachmentAlpha(attachments, template) {
    const rebuilt = document.createElement('canvas');
    rebuilt.width = template.width; rebuilt.height = template.height;
    const context = rebuilt.getContext('2d', { willReadFrequently: true });
    for (const item of attachments) context.drawImage(item.canvas, item.bounds.x, item.bounds.y);
    const a = context.getImageData(0, 0, rebuilt.width, rebuilt.height).data;
    const b = template.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, template.width, template.height).data;
    let mismatchPixels = 0, maxAlphaDelta = 0;
    for (let p = 3; p < a.length; p += 4) {
      const delta = Math.abs(a[p] - b[p]);
      if (delta > 2) mismatchPixels++;
      maxAlphaDelta = Math.max(maxAlphaDelta, delta);
    }
    const ratio = mismatchPixels / (template.width * template.height);
    return {
      status: mismatchPixels === 0 ? 'exact' : ratio <= 0.01 && maxAlphaDelta <= 8 ? 'equivalent' : 'mismatch',
      alphaMismatchPixels: mismatchPixels, alphaMismatchRatio: ratio, maxAlphaDelta,
      width: template.width, height: template.height,
      comparison: 'Photoshop template PNG vs transformed alpha coverage of all default-skin attachments',
      rgbComposite: 'Photoshop template is authoritative; Photoshop blend modes remain represented in the template.'
    };
  }

  async function pairLocalImac() {
    if (!window.SAImacBridge?.pair) throw Error('The local iMac bridge client did not load.');
    try { imacToken = await window.SAImacBridge.pair(); return imacToken; }
    catch (error) {
      imacToken = null;
      throw Error('Local iMac Photoshop is unavailable. Start the SA 2Spine LaunchAgent and allow Chrome local-network access. ' + error.message);
    }
  }

  async function convertPsdOnImac(file) {
    if (!imacToken) { message('Connecting to local iMac Photoshop…'); await pairLocalImac(); }
    let result;
    try { result = await window.SAImacBridge.convert(file, { token: imacToken }); }
    catch (error) {
      if (/unauthori[sz]ed|invalid token/i.test(String(error.message))) {
        imacToken = null; await pairLocalImac();
        result = await window.SAImacBridge.convert(file, { token: imacToken });
      } else throw error;
    }
    if (!window.fflate?.unzipSync) throw Error('ZIP decoder did not load.');
    const archive = window.fflate.unzipSync(new Uint8Array(await result.blob.arrayBuffer()));
    const readJson = name => {
      if (!archive[name]) throw Error('iMac Photoshop archive is missing ' + name);
      return JSON.parse(new TextDecoder().decode(archive[name]));
    };
    const conversion = {
      spine: readJson('source.json'), meta: readJson('bridge-meta.json'),
      manifest: readJson('conversion-manifest.json'), files: archive,
      jobId: result.jobId, sourceSha256: result.sourceSha256, sourceFileName: file.name,
      archiveBlob: result.blob
    };
    if (conversion.manifest.sourceSha256 !== conversion.sourceSha256 ||
        conversion.manifest.sourceFileName !== file.name)
      throw Error('iMac conversion provenance does not match the uploaded PSD/PSB.');
    return conversion;
  }

  async function prepareLocalImacSource(file) {
    const buffer = await file.arrayBuffer();
    const metadata = parsePSDMetadata(buffer);
    const conversion = await convertPsdOnImac(file);
    const { spine, meta, manifest, files } = conversion;
    if (meta.canvasWidth !== metadata.width || meta.canvasHeight !== metadata.height)
      throw Error('Photoshop canvas dimensions do not match the uploaded PSD/PSB.');
    const skin = spine.skins?.default;
    if (!skin || !Array.isArray(spine.slots) || !Array.isArray(spine.bones))
      throw Error('PhotoshopToSpine did not return a complete Spine skeleton.');
    const used = new Set(), allAttachments = [], layers = [];
    for (const slot of spine.slots) {
      const skinSlot = skin[slot.name];
      if (!skinSlot) continue;
      for (const [attachmentName, attachment] of Object.entries(skinSlot)) {
        const rawPath = String(attachment.path || attachmentName).replace(/\.png$/i, '');
        const archivePath = (rawPath.startsWith('images/') ? rawPath : 'images/' + rawPath) + '.png';
        const png = files[archivePath] || files['images/' + attachmentName + '.png'];
        if (!png) throw Error('iMac PNG attachment is missing: ' + archivePath);
        const rawCanvas = await canvasFromPngBytes(png);
        if (rawCanvas.width !== Number(attachment.width) || rawCanvas.height !== Number(attachment.height))
          throw Error('Photoshop PNG dimensions do not match Spine JSON for ' + slot.name + '/' + attachmentName);
        const transformed = transformedAttachmentCanvas(rawCanvas, slot, attachment, spine.bones, meta);
        const sourceRecord = window.SAImacSourceMap.resolveSourceRecord(
          slot, attachmentName, attachment, metadata.sourceLayers, used, transformed.bounds
        );
        allAttachments.push({ sourceRecord, canvas: transformed.canvas, bounds: transformed.bounds });
        used.add(sourceRecord.sourceIndex);
        if (slot.attachment === attachmentName && sourceRecord.visible) {
          layers.push({
            id: sourceRecord.id, name: sourceRecord.sourceName, sourceName: sourceRecord.sourceName,
            sourceIndex: sourceRecord.sourceIndex, sourceRecordId: sourceRecord.sourceRecordId,
            visible: true, opacity: sourceRecord.opacity, depth: sourceRecord.depth,
            groupPath: sourceRecord.groupPath, blendMode: sourceRecord.blendMode,
            bounds: transformed.bounds, image: transformed.canvas.toDataURL('image/png')
          });
        }
      }
    }
    if (!layers.length || layers.length > 250) throw Error('iMac produced an unsupported visible layer count (expected 1..250).');
    const expectedDefault = manifest.defaultAttachmentCount ?? manifest.attachmentCount;
    if (allAttachments.length !== expectedDefault)
      throw Error('Default-skin Photoshop attachments do not match the original PSD source-layer map.');
    const activeCount = manifest.activeAttachmentCount ?? spine.slots.filter(slot => !!slot.attachment).length;
    if (layers.length !== activeCount) throw Error('Active Photoshop attachments do not match visible PSD source records.');
    const templateBytes = files['images/template.png'];
    if (!templateBytes) throw Error('Photoshop merged template composite is missing.');
    const composite = await canvasFromPngBytes(templateBytes);
    const compositeAudit = auditAttachmentAlpha(allAttachments, composite);
    if (compositeAudit.status === 'mismatch')
      throw Error('Photoshop template failed the attachment alpha/geometry audit (' + compositeAudit.alphaMismatchPixels + ' pixels differ).');
    const packageData = {
      canvas: { width: meta.canvasWidth, height: meta.canvasHeight },
      layers, compositeImage: composite.toDataURL('image/png'),
      sourceLayers: metadata.sourceLayers, sourceFormat: 'PSD/PSB via local Adobe Photoshop',
      sourceOrigin: 'local-iMac-Photoshop', sourceFileName: file.name,
      compositionVerified: true, compositeAudit,
      imacConversion: {
        jobId: conversion.jobId, sourceSha256: conversion.sourceSha256,
        editor: 'Adobe Photoshop on paired iMac', attachmentCount: allAttachments.length,
        activeAttachmentCount: layers.length, canvas: { width: meta.canvasWidth, height: meta.canvasHeight }
      }
    };
    const source = await parsePSD2JSON(new TextEncoder().encode(JSON.stringify(packageData)).buffer);
    source.loadedBytes = file.size;
    source.sourceArchiveBlob = conversion.archiveBlob;
    return { source, archiveBlob: conversion.archiveBlob };
  }

  async function appendSourceProvenance(zipBytes, source) {
    if (!source.imacConversion || !window.fflate?.unzipSync || !window.fflate?.zipSync) return zipBytes;
    const files = window.fflate.unzipSync(new Uint8Array(zipBytes));
    for (const name of Object.keys(files)) if (name.endsWith('/')) delete files[name];
    const provenance = {
      schemaVersion: 1, sourceFormat: source.sourceFormat, sourceFileName: source.sourceFileName,
      sourceSha256: source.imacConversion.sourceSha256, conversion: source.imacConversion,
      canvas: { width: source.width, height: source.height },
      compositeAudit: source.compositeAudit, sourceLayers: source.sourceLayers
    };
    files['source-map.json'] = new TextEncoder().encode(JSON.stringify(provenance));
    const blob = await new Promise(resolve => source.composite.toBlob(resolve, 'image/png'));
    if (!blob) throw Error('Could not package the Photoshop source composite.');
    files['source-composite.png'] = new Uint8Array(await blob.arrayBuffer());
    const packed = window.fflate.zipSync(files, { level: 6 });
    return packed.buffer.slice(packed.byteOffset, packed.byteOffset + packed.byteLength);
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
      const psdFiles = selectedFiles.filter(file => /\.(?:psd|psb)$/i.test(file.name || ''));
      const selectedSourceFile = metadataFiles[0] || psdFiles[0] || selectedFiles[0] || null;
      let source;
      if (psdFiles.length) {
        if (psdFiles.length !== 1 || selectedFiles.length !== 1)
          throw Error('Select one PSD/PSB file at a time, without additional files.');
        stage = 'iMac Photoshop conversion';
        message('Converting ' + psdFiles[0].name + ' with Adobe Photoshop on the paired iMac…');
        const localResult = await prepareLocalImacSource(psdFiles[0]);
        source = localResult.source;
        sourceDownloadURL = URL.createObjectURL(localResult.archiveBlob);
        const sourceDownload = $('source-download');
        if (sourceDownload) {
          sourceDownload.href = sourceDownloadURL;
          sourceDownload.download = 'imac-photoshop-source.zip';
          sourceDownload.hidden = false;
        }
      } else if (metadataFiles.length && pngFiles.length) {
        stage = 'PSD2JSON parsing';
        message('Reading PSD2JSON metadata and exported PNG layers…');
        source = await parsePSD2JSONFiles(selectedFiles);
      } else if (selectedFiles.length) {
        throw Error('Select one PSD/PSB file, or a PSD2JSON JSON file together with its PNG layers.');
      } else {
        stage = 'Cloud Photoshop conversion';
        const archiveBytes = await requestCloudPSD2JSONArchive();
        stage = 'Photoshop package validation';
        if (!window.SpinePSD2JSONArchive || typeof window.SpinePSD2JSONArchive.importArchive !== 'function')
          throw Error('Photoshop UXP ZIP importer failed to load. Refresh the page.');
        source = await window.SpinePSD2JSONArchive.importArchive(archiveBytes);
        source.loadedBytes = archiveBytes.byteLength;
        sourceDownloadURL = URL.createObjectURL(new Blob([archiveBytes], { type: 'application/zip' }));
        const sourceDownload = $('source-download');
        if (sourceDownload) {
          sourceDownload.href = sourceDownloadURL;
          sourceDownload.download = 'psd2spine-source.zip';
          sourceDownload.hidden = false;
        }
      }
      if (source.imacConversion) {
        $('source-notes').textContent = 'Converted by Adobe Photoshop on the paired iMac. ' + source.layers.length +
          ' active layers; all default-skin attachment alpha bounds audited: ' + source.compositeAudit.status +
          '. The Photoshop template is the authoritative RGB/blend-mode composite.';
        $('source-notes').hidden = false;
      } else if (source.compositionVerified === true) {
        $('source-notes').textContent = 'Rendered by Adobe Photoshop API v2 / UXP. Layer styles, bitmap/vector masks and Smart Objects are baked into separate PNGs. Photoshop composite parity passed at ' + (Number(source.manifest?.validation?.compositionParity || 0) * 100).toFixed(2) + '%.';
        $('source-notes').hidden = false;
      } else if (source.sourceFormat === 'PSD2JSON') {
        $('source-notes').textContent = 'Preview reconstructed from PSD2JSON layer PNGs. The source package does not include an independent Photoshop composite, so pixel-for-pixel parity is not verified.';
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
        layers: source.layers, sourceLayers: source.sourceLayers || undefined,
        sourceFormat: source.sourceFormat, imacConversion: source.imacConversion || undefined,
        compositeAudit: source.compositeAudit || undefined, description: motion,
        instructions: 'Preserve original draw order and all source layer pixels. Keep frame-zero setup pose. This MUST be a genuinely animated Spine scene, never static keys: author real translate/rotate/scale/shear or mesh-deform timelines with at least two different numeric poses at distinct timestamps in every requested motion clip. Include anticipation, action, follow-through, settle and return where appropriate. Do not emit duplicate keys or empty animations. Verify evaluated poses differ over time while frame zero matches the source. Do not fake 360-degree depth. If returning visual analysis, analysis.subject MUST be an object with a non-empty kind string and finite confidence from 0 to 1; use kind unclassified and confidence 0 when semantics are uncertain. analysis.parts MUST be an array; every part needs id, kind, confidence, layerIds and chains arrays. Every chain must have at least two finite in-bounds points. Every part MUST include motionRole: primary|secondary|effects|ui|static. Assign every visible source layer exactly once; classify only unrelated background as static. Every non-static part layer MUST have a changing numeric track. Opacity key values MUST be normalized fractions from 0 to 1; never use percentages or 0..255 values. For WIN/reward/success/celebration, include an animated primary reveal, animated effects, and at least three distinct moving source layers. Never return subject as a plain string. The sourceLayers field is the complete Photoshop PSD map including hidden layers and groups; animate only visible layers supplied in layers. Preserve sourceName, sourceIndex, sourceRecordId, groupPath, opacity and blendMode. The Photoshop template image is the authoritative frame-zero RGB composite.' });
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
      const finalZipBytes = source.imacConversion ? await appendSourceProvenance(result.bytes, source) : result.bytes;
      const sig = new Uint8Array(finalZipBytes, 0, 4);
      if (sig.length < 4 || sig[0] !== 80 || sig[1] !== 75 || sig[2] !== 3 || sig[3] !== 4)
        throw Error('Server did not return a valid ZIP header');
      const animationAudit = await inspectSpineZip(finalZipBytes, plan.scene.clips, source);
      console.info('SPINE_ANIMATION_CONTENT_AUDIT', animationAudit);
      downloadURL = URL.createObjectURL(new Blob([finalZipBytes], { type: 'application/zip' }));
      $('download').href = downloadURL;
      $('download').hidden = false;
      if (window.__SA_TEST_MODE__ === true) {
        message('ZIP ready. Check animations in Spine Editor 4.3 before production.');
      } else {
        message('ZIP ready. Starting private Chromium/FFmpeg video render…');
        requestPrivateVideoRender(finalZipBytes, animationAudit.animationNames).then(videos => {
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
  $('file')?.addEventListener('change', () => {
    if (sourceUrlInput) sourceUrlInput.value = '';
    clearDownload();
    const files = Array.from($('file')?.files || []);
    const label = $('file-drop')?.querySelector('span:first-child');
    const psd = files.find(file => /\.(?:psd|psb)$/i.test(file.name || ''));
    if (label) label.textContent = psd ? 'PSD/PSB selected' : 'Upload PSD/PSB';
  });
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
    if (file) {
      clearChatResult();
      const files = Array.from($('file')?.files || []);
      const psd = files.find(item => /\.(?:psd|psb)$/i.test(item.name || ''));
      chatAppend(psd ? 'Attached PSD/PSB source: ' + psd.name
        : 'Attached PSD2JSON assets: ' + files.map(item => item.name).join(', '), 'attachment');
    }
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
