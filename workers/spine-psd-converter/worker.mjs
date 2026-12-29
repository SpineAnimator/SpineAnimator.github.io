const JOB_TTL_SECONDS = 24 * 60 * 60;
const RATE_WINDOW_SECONDS = 60 * 60;
const MAX_JOBS_PER_IP = 5;
const MAX_UPLOAD_BYTES = 90 * 1024 * 1024;
const UPLOAD_CHUNK_BYTES = 2 * 1024 * 1024;
const RESULT_CHUNK_BYTES = 20 * 1024 * 1024;
const MAX_RESULT_BYTES = 250 * 1024 * 1024;
let jwksCache = { expiresAt: 0, keys: [] };

function responseJson(data, status, origin) {
  const headers = {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET,POST,PUT,OPTIONS",
    "access-control-allow-headers": "content-type,authorization",
    "vary": "Origin"
  };
  return new Response(JSON.stringify(data), { status, headers });
}

function requestOrigin(request, env) {
  const origin = request.headers.get("origin");
  return origin === env.ALLOWED_ORIGIN ? origin : env.ALLOWED_ORIGIN;
}

function isPrivateHost(host) {
  const value = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (value === "localhost" || value.endsWith(".localhost") || value.endsWith(".local") ||
      value === "::1" || value.includes(":") || value === "0.0.0.0")
    return true;
  const parts = value.split(".");
  if (parts.length === 4 && parts.every(part => /^\d+$/.test(part))) {
    const [a, b] = parts.map(Number);
    return a === 10 || a === 127 || a === 0 || a === 169 && b === 254 ||
      a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168;
  }
  return false;
}

function normalizeSourceUrl(raw) {
  let url;
  try { url = new URL(String(raw || "").trim()); }
  catch { throw new Error("SOURCE_URL_INVALID"); }
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash ||
      isPrivateHost(url.hostname))
    throw new Error("SOURCE_URL_INVALID");
  const host = url.hostname.toLowerCase();
  if (host === "drive.google.com") {
    const file = url.pathname.match(/^\/file\/d\/([A-Za-z0-9_-]{10,128})(?:\/(?:view|preview|edit))?\/?$/);
    const id = file?.[1] || url.searchParams.get("id");
    if (!id || !/^[A-Za-z0-9_-]{10,128}$/.test(id)) throw new Error("SOURCE_URL_UNSUPPORTED");
    return "https://drive.google.com/uc?export=download&id=" + encodeURIComponent(id);
  }
  if (host === "storage.to") {
    if (!/^\/[A-Za-z0-9]{4,64}$/.test(url.pathname) || url.search) throw new Error("SOURCE_URL_UNSUPPORTED");
    return url.href;
  }
  if (!/\.(?:psd|psb)$/i.test(url.pathname)) throw new Error("SOURCE_URL_UNSUPPORTED");
  return url.href;
}

function base64UrlToBytes(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function decodePart(value) {
  return JSON.parse(new TextDecoder().decode(base64UrlToBytes(value)));
}

async function getGithubJwks() {
  if (jwksCache.expiresAt > Date.now() && jwksCache.keys.length) return jwksCache.keys;
  const response = await fetch("https://token.actions.githubusercontent.com/.well-known/jwks", {
    headers: { accept: "application/json" }
  });
  if (!response.ok) throw new Error("OIDC_JWKS_UNAVAILABLE");
  const body = await response.json();
  if (!Array.isArray(body.keys) || !body.keys.length) throw new Error("OIDC_JWKS_INVALID");
  jwksCache = { keys: body.keys, expiresAt: Date.now() + 10 * 60 * 1000 };
  return jwksCache.keys;
}

async function verifyGithubOidc(request, env) {
  const authorization = request.headers.get("authorization") || "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("OIDC_TOKEN_MISSING");
  const header = decodePart(parts[0]);
  const claims = decodePart(parts[1]);
  if (header.alg !== "RS256" || !header.kid ||
      claims.iss !== "https://token.actions.githubusercontent.com" ||
      claims.aud !== env.OIDC_AUDIENCE ||
      claims.repository !== env.ALLOWED_REPOSITORY ||
      claims.ref !== "refs/heads/main" ||
      claims.workflow_ref !== env.ALLOWED_WORKFLOW_REF ||
      claims.sub !== "repo:SpineAnimator@299748313/SpineAnimator.github.io@1454731973:ref:refs/heads/main" ||
      !["schedule", "workflow_dispatch", "push"].includes(claims.event_name) ||
      Number(claims.exp) < Math.floor(Date.now() / 1000) ||
      Number(claims.nbf || 0) > Math.floor(Date.now() / 1000) + 30) {
    throw new Error("OIDC_CLAIMS_REJECTED");
  }
  const keys = await getGithubJwks();
  const jwk = keys.find(key => key.kid === header.kid);
  if (!jwk) throw new Error("OIDC_SIGNING_KEY_UNKNOWN");
  const key = await crypto.subtle.importKey(
    "jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]
  );
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    base64UrlToBytes(parts[2]),
    new TextEncoder().encode(parts[0] + "." + parts[1])
  );
  if (!valid) throw new Error("OIDC_SIGNATURE_INVALID");
  return claims;
}

async function getJob(env, jobId) {
  return env.JOBS.get("job:" + jobId, "json");
}

async function saveJob(env, job) {
  job.updatedAt = new Date().toISOString();
  await env.JOBS.put("job:" + job.jobId, JSON.stringify(job), { expirationTtl: JOB_TTL_SECONDS });
  return job;
}

function safeJobView(job) {
  return {
    jobId: job.jobId,
    status: job.status,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    pollAfterMs: job.status === "queued" ? 5000 : 4000,
    ...(job.status === "succeeded" ? {
      result: {
        fileName: "psd2spine-source.zip",
        engine: job.engine || "adobe-photoshop-uxp",
        layerCount: job.layerCount,
        canvas: job.canvas,
        ...(Number.isFinite(job.compositionParity) ? { compositionParity: job.compositionParity } : {}),
        sha256: job.resultSha256
      }
    } : {}),
    ...(job.status === "failed" ? { error: job.error } : {})
  };
}

async function rateLimit(request, env) {
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const key = "rate:" + ip;
  const current = Number(await env.JOBS.get(key)) || 0;
  if (current >= MAX_JOBS_PER_IP) return false;
  await env.JOBS.put(key, String(current + 1), { expirationTtl: RATE_WINDOW_SECONDS });
  return true;
}


function uploadKey(uploadId) {
  return "upload:" + uploadId;
}

function resultPartKey(jobId, index) {
  return "result:" + jobId + ":part:" + index;
}

function uploadPartKey(uploadId, index) {
  return "upload:" + uploadId + ":part:" + index;
}

async function getUpload(env, uploadId) {
  return env.JOBS.get(uploadKey(uploadId), "json");
}

async function saveUpload(env, upload) {
  await env.JOBS.put(uploadKey(upload.uploadId), JSON.stringify(upload), {
    expirationTtl: JOB_TTL_SECONDS
  });
  return upload;
}

function responseEmpty(status, origin) {
  return new Response(null, {
    status,
    headers: {
      "cache-control": "no-store",
      "access-control-allow-origin": origin,
      "access-control-allow-methods": "GET,POST,PUT,OPTIONS",
      "access-control-allow-headers": "content-type,authorization",
      "vary": "Origin"
    }
  });
}

function base64UrlEncode(value) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function derLength(length) {
  if (length < 0x80) return Uint8Array.of(length);
  const bytes = [];
  for (let value = length; value > 0; value >>>= 8) bytes.unshift(value & 0xff);
  return Uint8Array.of(0x80 | bytes.length, ...bytes);
}

function privateKeyPkcs8(pem) {
  const normalized = String(pem || "").replace(/\\n/g, "\n").trim();
  const match = normalized.match(/-----BEGIN (RSA )?PRIVATE KEY-----([\s\S]+?)-----END (RSA )?PRIVATE KEY-----/);
  if (!match) throw new Error("GITHUB_APP_PRIVATE_KEY_INVALID");
  const raw = Uint8Array.from(atob(match[2].replace(/\s/g, "")), char => char.charCodeAt(0));
  if (!match[1]) return raw.buffer;
  const version = Uint8Array.of(0x02, 0x01, 0x00);
  const algorithm = Uint8Array.of(0x30,0x0d,0x06,0x09,0x2a,0x86,0x48,0x86,0xf7,0x0d,0x01,0x01,0x01,0x05,0x00);
  const octetHeader = Uint8Array.of(0x04, ...derLength(raw.length));
  const innerLength = version.length + algorithm.length + octetHeader.length + raw.length;
  const sequenceHeader = Uint8Array.of(0x30, ...derLength(innerLength));
  const output = new Uint8Array(sequenceHeader.length + innerLength);
  output.set(sequenceHeader, 0);
  output.set(version, sequenceHeader.length);
  output.set(algorithm, sequenceHeader.length + version.length);
  output.set(octetHeader, sequenceHeader.length + version.length + algorithm.length);
  output.set(raw, sequenceHeader.length + version.length + algorithm.length + octetHeader.length);
  return output.buffer;
}

async function createGithubAppJwt(env) {
  const appId = String(env.GITHUB_APP_ID || "");
  if (!/^\d+$/.test(appId) || !env.GITHUB_APP_PRIVATE_KEY)
    throw new Error("GITHUB_APP_NOT_CONFIGURED");
  const now = Math.floor(Date.now() / 1000);
  const unsigned = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" })) + "." +
    base64UrlEncode(JSON.stringify({ iat: now - 60, exp: now + 540, iss: appId }));
  const key = await crypto.subtle.importKey(
    "pkcs8", privateKeyPkcs8(env.GITHUB_APP_PRIVATE_KEY),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]
  );
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned)
  );
  return unsigned + "." + base64UrlEncode(signature);
}

async function getGithubInstallationToken(env) {
  const installationId = String(env.GITHUB_APP_INSTALLATION_ID || "");
  if (!/^\d+$/.test(installationId))
    throw new Error("GITHUB_APP_INSTALLATION_NOT_CONFIGURED");
  const jwt = await createGithubAppJwt(env);
  const headers = {
    accept: "application/vnd.github+json",
    "content-type": "application/json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "SpineAnimator-PSD-Runner"
  };
  const response = await fetch(
    "https://api.github.com/app/installations/" + installationId + "/access_tokens",
    { method: "POST", headers: { ...headers, authorization: "Bearer " + jwt }, body: "{}", signal: AbortSignal.timeout(5000) }
  );
  if (!response.ok) throw new Error("GITHUB_APP_TOKEN_HTTP_" + response.status);
  const body = await response.json();
  if (typeof body.token !== "string" || !body.token)
    throw new Error("GITHUB_APP_TOKEN_INVALID");
  return body.token;
}

async function dispatchRunnerWorkflow(env) {
  if (!env.GITHUB_APP_INSTALLATION_ID || !env.GITHUB_APP_ID || !env.GITHUB_APP_PRIVATE_KEY)
    return { dispatched: false, reason: "github_app_not_configured" };
  try {
    const token = await getGithubInstallationToken(env);
    const repository = String(env.ALLOWED_REPOSITORY || "");
    if (repository !== "SpineAnimator/SpineAnimator.github.io")
      return { dispatched: false, reason: "github_repository_not_allowed" };
    const dispatchResponse = await fetch(
      "https://api.github.com/repos/" + repository + "/actions/workflows/psd-to-spine.yml/dispatches",
      {
        method: "POST",
        headers: {
          accept: "application/vnd.github+json",
          "content-type": "application/json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "SpineAnimator-PSD-Runner",
          authorization: "Bearer " + token
        },
        body: JSON.stringify({ ref: "main" }),
        signal: AbortSignal.timeout(5000)
      }
    );
    if (!dispatchResponse.ok)
      return { dispatched: false, reason: "github_workflow_dispatch_http_" + dispatchResponse.status };
    return { dispatched: true };
  } catch (error) {
    const message = String(error?.message || error);
    return { dispatched: false, reason: message.startsWith("GITHUB_APP_") ? message.toLowerCase() : "github_dispatch_request_failed" };
  }
}

async function createUpload(request, env, origin) {
  if (request.headers.get("origin") !== env.ALLOWED_ORIGIN)
    return responseJson({ error: { code: "ORIGIN_REJECTED", message: "Use the official Spine Animator site." } }, 403, origin);
  let body;
  try { body = await request.json(); }
  catch { return responseJson({ error: { code: "INVALID_JSON", message: "Upload metadata must be JSON." } }, 400, origin); }
  const name = String(body.fileName || "").replace(/\\/g, "/").split("/").pop();
  const extension = name.toLowerCase().match(/\.(psd|psb)$/)?.[1];
  const size = Number(body.size);
  if (!extension || !Number.isSafeInteger(size) || size < 26)
    return responseJson({ error: { code: "UPLOAD_METADATA_INVALID", message: "Select a valid PSD or PSB file." } }, 400, origin);
  if (size > MAX_UPLOAD_BYTES)
    return responseJson({ error: { code: "UPLOAD_TOO_LARGE", message: "PSD/PSB files must be 90 MiB or smaller." } }, 413, origin);
  if (env.ADOBE_API_ENABLED !== "true")
    return responseJson({ error: { code: "ADOBE_API_NOT_CONFIGURED", message: "Cloud Photoshop conversion is not enabled yet." } }, 503, origin);
  if (!(await rateLimit(request, env)))
    return responseJson({ error: { code: "RATE_LIMITED", message: "Maximum 5 conversion jobs per hour from this IP." } }, 429, origin);
  const uploadId = crypto.randomUUID().replace(/-/g, "");
  const now = new Date().toISOString();
  const upload = {
    uploadId,
    fileName: extension === "psb" ? "source.psb" : "source.psd",
    size,
    chunkSize: UPLOAD_CHUNK_BYTES,
    partCount: Math.ceil(size / UPLOAD_CHUNK_BYTES),
    status: "uploading",
    ip: request.headers.get("cf-connecting-ip") || "unknown",
    createdAt: now
  };
  await saveUpload(env, upload);
  return responseJson({
    uploadId,
    chunkSize: upload.chunkSize,
    partCount: upload.partCount,
    expiresInSeconds: JOB_TTL_SECONDS
  }, 201, origin);
}

async function uploadPart(request, env, uploadId, partIndex, origin) {
  if (request.headers.get("origin") !== env.ALLOWED_ORIGIN)
    return responseJson({ error: { code: "ORIGIN_REJECTED" } }, 403, origin);
  if (!/^[a-f0-9]{32}$/.test(uploadId) || !/^\d{1,3}$/.test(String(partIndex)))
    return responseJson({ error: { code: "UPLOAD_ID_INVALID" } }, 400, origin);
  const upload = await getUpload(env, uploadId);
  if (!upload || upload.status !== "uploading")
    return responseJson({ error: { code: "UPLOAD_NOT_ACTIVE" } }, 404, origin);
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  if (upload.ip !== ip)
    return responseJson({ error: { code: "UPLOAD_OWNER_MISMATCH" } }, 403, origin);
  const index = Number(partIndex);
  if (!Number.isInteger(index) || index < 0 || index >= upload.partCount)
    return responseJson({ error: { code: "UPLOAD_PART_INVALID" } }, 400, origin);
  const expectedBytes = Math.min(upload.chunkSize, upload.size - index * upload.chunkSize);
  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > upload.chunkSize)
    return responseJson({ error: { code: "UPLOAD_PART_TOO_LARGE" } }, 413, origin);
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength !== expectedBytes)
    return responseJson({ error: { code: "UPLOAD_PART_SIZE_MISMATCH" } }, 400, origin);
  if (index === 0) {
    const signature = new Uint8Array(bytes, 0, 4);
    if (String.fromCharCode(...signature) !== "8BPS")
      return responseJson({ error: { code: "PSD_SIGNATURE_INVALID", message: "The selected file is not a valid PSD/PSB stream." } }, 415, origin);
  }
  await env.JOBS.put(uploadPartKey(uploadId, index), bytes, { expirationTtl: JOB_TTL_SECONDS });
  return responseEmpty(204, origin);
}

async function completeUpload(request, env, uploadId, origin) {
  if (request.headers.get("origin") !== env.ALLOWED_ORIGIN)
    return responseJson({ error: { code: "ORIGIN_REJECTED" } }, 403, origin);
  if (!/^[a-f0-9]{32}$/.test(uploadId))
    return responseJson({ error: { code: "UPLOAD_ID_INVALID" } }, 400, origin);
  const upload = await getUpload(env, uploadId);
  if (!upload)
    return responseJson({ error: { code: "UPLOAD_NOT_FOUND" } }, 404, origin);
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  if (upload.ip !== ip)
    return responseJson({ error: { code: "UPLOAD_OWNER_MISMATCH" } }, 403, origin);
  if (upload.status === "queued" && upload.jobId)
    return responseJson({ jobId: upload.jobId, status: "queued", pollAfterMs: 5000 }, 202, origin);
  if (upload.status !== "uploading")
    return responseJson({ error: { code: "UPLOAD_NOT_ACTIVE" } }, 409, origin);
  let body;
  try { body = await request.json(); }
  catch { return responseJson({ error: { code: "INVALID_JSON" } }, 400, origin); }
  const parts = body.uploadedParts;
  if (!Array.isArray(parts) || parts.length !== upload.partCount ||
      new Set(parts).size !== upload.partCount ||
      parts.some((part, index) => part !== index))
    return responseJson({ error: { code: "UPLOAD_INCOMPLETE", message: "Not all PSD/PSB chunks were uploaded." } }, 409, origin);
  const jobId = crypto.randomUUID().replace(/-/g, "");
  const now = new Date().toISOString();
  const job = {
    jobId,
    sourceUploadId: uploadId,
    sourceFileName: upload.fileName,
    sourceSize: upload.size,
    status: "queued",
    createdAt: now,
    updatedAt: now,
    availableAt: new Date().toISOString(),
    requestOrigin: env.ALLOWED_ORIGIN
  };
  await saveJob(env, job);
  upload.status = "queued";
  upload.jobId = jobId;
  await saveUpload(env, upload);
  const dispatch = await dispatchRunnerWorkflow(env);
  job.runnerDispatch = dispatch.dispatched ? "started" : "scheduled_fallback";
  if (!dispatch.dispatched) job.runnerDispatchReason = dispatch.reason;
  await saveJob(env, job);
  return responseJson({
    jobId,
    status: "queued",
    pollAfterMs: 5000,
    runnerDispatch: job.runnerDispatch
  }, 202, origin);
}

async function deleteUploadData(env, uploadId) {
  if (!uploadId) return;
  const upload = await getUpload(env, uploadId);
  const count = Number(upload?.partCount) || 0;
  for (let index = 0; index < count; index++)
    await env.JOBS.delete(uploadPartKey(uploadId, index));
  await env.JOBS.delete(uploadKey(uploadId));
}

async function downloadUploadedSource(request, env, jobId) {
  await verifyGithubOidc(request, env);
  if (!/^[a-f0-9]{32}$/.test(jobId))
    return Response.json({ error: "JOB_ID_INVALID" }, { status: 400 });
  const job = await getJob(env, jobId);
  if (!job || job.status !== "processing" || !job.sourceUploadId)
    return Response.json({ error: "SOURCE_NOT_AVAILABLE" }, { status: 404 });
  const upload = await getUpload(env, job.sourceUploadId);
  if (!upload || upload.status !== "queued")
    return Response.json({ error: "UPLOAD_NOT_AVAILABLE" }, { status: 404 });
  let index = 0;
  const stream = new ReadableStream({
    async pull(controller) {
      if (index >= upload.partCount) {
        controller.close();
        return;
      }
      try {
        const bytes = await env.JOBS.get(uploadPartKey(upload.uploadId, index), "arrayBuffer");
        if (!bytes) throw new Error("UPLOAD_PART_MISSING_" + index);
        controller.enqueue(new Uint8Array(bytes));
        index++;
      } catch (error) {
        controller.error(error);
      }
    }
  });
  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": 'attachment; filename="' + upload.fileName + '"',
      "content-length": String(upload.size),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    }
  });
}

async function createAdobeSourceUrl(request, env, jobId) {
  await verifyGithubOidc(request, env);
  if (!/^[a-f0-9]{32}$/.test(jobId))
    return Response.json({ error: "JOB_ID_INVALID" }, { status: 400 });
  const job = await getJob(env, jobId);
  if (!job || job.status !== "processing" || !job.sourceUploadId)
    return Response.json({ error: "SOURCE_NOT_AVAILABLE" }, { status: 404 });
  const upload = await getUpload(env, job.sourceUploadId);
  if (!upload || upload.status !== "queued")
    return Response.json({ error: "UPLOAD_NOT_AVAILABLE" }, { status: 404 });
  const token = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
  job.adobeSourceToken = token;
  await env.JOBS.put("adobe-source:" + token, JSON.stringify({ jobId }), { expirationTtl: 60 * 60 });
  await saveJob(env, job);
  return Response.json({
    url: new URL("/internal/adobe-source/" + token, request.url).href,
    expiresInSeconds: 3600
  }, { status: 200, headers: { "cache-control": "no-store" } });
}

async function downloadAdobeSource(env, token) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token))
    return new Response("Not found", { status: 404 });
  const grant = await env.JOBS.get("adobe-source:" + token, "json");
  if (!grant?.jobId) return new Response("Not found", { status: 404 });
  const job = await getJob(env, grant.jobId);
  if (!job || job.status !== "processing" || job.adobeSourceToken !== token || !job.sourceUploadId)
    return new Response("Not found", { status: 404 });
  const upload = await getUpload(env, job.sourceUploadId);
  if (!upload || upload.status !== "queued")
    return new Response("Not found", { status: 404 });
  let index = 0;
  const stream = new ReadableStream({
    async pull(controller) {
      if (index >= upload.partCount) {
        controller.close();
        return;
      }
      try {
        const bytes = await env.JOBS.get(uploadPartKey(upload.uploadId, index), "arrayBuffer");
        if (!bytes) throw new Error("UPLOAD_PART_MISSING_" + index);
        controller.enqueue(new Uint8Array(bytes));
        index++;
      } catch (error) {
        controller.error(error);
      }
    }
  });
  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "application/octet-stream",
      "content-length": String(upload.size),
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff"
    }
  });
}

async function cleanupUploadedSource(request, env) {
  await verifyGithubOidc(request, env);
  const body = await request.json();
  const jobId = String(body.jobId || "");
  if (!/^[a-f0-9]{32}$/.test(jobId))
    return Response.json({ error: "JOB_ID_INVALID" }, { status: 400 });
  const job = await getJob(env, jobId);
  if (!job) return Response.json({ error: "JOB_NOT_FOUND" }, { status: 404 });
  const uploadId = job.sourceUploadId;
  if (job.adobeSourceToken) await env.JOBS.delete("adobe-source:" + job.adobeSourceToken);
  await deleteResultData(env, jobId);
  delete job.adobeSourceToken;
  await deleteUploadData(env, uploadId);
  delete job.sourceUploadId;
  delete job.sourceFileName;
  delete job.sourceSize;
  await saveJob(env, job);
  return Response.json({ jobId, cleaned: Boolean(uploadId) }, { status: 200 });
}

async function createJob(request, env, origin) {
  if (request.headers.get("origin") !== env.ALLOWED_ORIGIN)
    return responseJson({ error: { code: "ORIGIN_REJECTED", message: "Use the official Spine Animator site." } }, 403, origin);
  if (env.ADOBE_API_ENABLED !== "true")
    return responseJson({ error: { code: "ADOBE_API_NOT_CONFIGURED", message: "Cloud Photoshop conversion is not enabled yet." } }, 503, origin);
  if (!(await rateLimit(request, env)))
    return responseJson({ error: { code: "RATE_LIMITED", message: "Maximum 5 conversion jobs per hour from this IP." } }, 429, origin);
  let body;
  try { body = await request.json(); }
  catch { return responseJson({ error: { code: "INVALID_JSON", message: "Request body must be JSON." } }, 400, origin); }
  let sourceUrl;
  try { sourceUrl = normalizeSourceUrl(body.sourceUrl); }
  catch (error) {
    return responseJson({ error: { code: error.message, message: "Provide a public HTTPS PSD/PSB file URL." } }, 400, origin);
  }
  const jobId = crypto.randomUUID().replace(/-/g, "");
  const now = new Date().toISOString();
  const job = {
    jobId, sourceUrl, status: "queued", createdAt: now, updatedAt: now,
    requestOrigin: env.ALLOWED_ORIGIN
  };
  await saveJob(env, job);
  return responseJson({ jobId, status: job.status, pollAfterMs: 5000 }, 202, origin);
}

async function claimJob(request, env) {
  await verifyGithubOidc(request, env);
  const requestedJobId = new URL(request.url).searchParams.get("jobId");
  if (requestedJobId) {
    if (!/^[a-f0-9]{32}$/.test(requestedJobId))
      return Response.json({ error: "JOB_ID_INVALID" }, { status: 400 });
    const requested = await getJob(env, requestedJobId);
    if (!requested || requested.status !== "queued")
      return Response.json({ error: "JOB_NOT_QUEUED" }, { status: 409 });
    if (requested.availableAt && Date.parse(requested.availableAt) > Date.now())
      return Response.json({ error: "JOB_NOT_AVAILABLE_YET" }, { status: 409 });
    requested.status = "processing";
    requested.processingAt = new Date().toISOString();
    await saveJob(env, requested);
    return Response.json({ job: {
      jobId: requested.jobId,
      ...(requested.sourceUrl ? { sourceUrl: requested.sourceUrl } : {}),
      ...(requested.sourceUploadId ? { sourceUploadId: requested.sourceUploadId, sourceFileName: requested.sourceFileName, sourceSize: requested.sourceSize } : {})
    } }, { status: 200, headers: { "cache-control": "no-store" } });
  }
  const listed = await env.JOBS.list({ prefix: "job:", limit: 100 });
  const queued = [];
  const staleBefore = Date.now() - 50 * 60 * 1000;
  for (const item of listed.keys || []) {
    const job = await getJob(env, item.name.slice(4));
    if (job?.status === "processing" && Date.parse(job.processingAt || job.updatedAt || 0) < staleBefore) {
      job.status = "queued";
      delete job.processingAt;
      await saveJob(env, job);
    }
    if (job?.status === "queued" && (!job.availableAt || Date.parse(job.availableAt) <= Date.now())) queued.push(job);
  }
  queued.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  const job = queued[0];
  if (!job) return Response.json({ job: null }, { status: 200, headers: { "cache-control": "no-store" } });
  job.status = "processing";
  job.processingAt = new Date().toISOString();
  await saveJob(env, job);
  return Response.json({ job: { jobId: job.jobId, ...(job.sourceUrl ? { sourceUrl: job.sourceUrl } : {}), ...(job.sourceUploadId ? { sourceUploadId: job.sourceUploadId, sourceFileName: job.sourceFileName, sourceSize: job.sourceSize } : {}) } }, {
    status: 200, headers: { "cache-control": "no-store" }
  });
}

async function storeResultPart(request, env, jobId, partIndex) {
  await verifyGithubOidc(request, env);
  if (!/^[a-f0-9]{32}$/.test(jobId) || !/^\d{1,3}$/.test(String(partIndex)))
    return Response.json({ error: "RESULT_PART_ID_INVALID" }, { status: 400 });
  const job = await getJob(env, jobId);
  if (!job || job.status !== "processing")
    return Response.json({ error: "JOB_NOT_PROCESSING" }, { status: 409 });
  const index = Number(partIndex);
  if (!Number.isInteger(index) || index < 0 || index >= Math.ceil(MAX_RESULT_BYTES / RESULT_CHUNK_BYTES))
    return Response.json({ error: "RESULT_PART_INDEX_INVALID" }, { status: 400 });
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength < 1 || bytes.byteLength > RESULT_CHUNK_BYTES)
    return Response.json({ error: "RESULT_PART_SIZE_INVALID" }, { status: 413 });
  await env.JOBS.put(resultPartKey(jobId, index), bytes, { expirationTtl: JOB_TTL_SECONDS });
  return Response.json({ jobId, index, size: bytes.byteLength }, { status: 200 });
}

async function deleteResultData(env, jobId) {
  if (!jobId) return;
  const prefix = "result:" + jobId + ":part:";
  const listed = await env.JOBS.list({ prefix, limit: 200 });
  for (const item of listed.keys || []) await env.JOBS.delete(item.name);
}

async function completeJob(request, env) {
  await verifyGithubOidc(request, env);
  const body = await request.json();
  const jobId = String(body.jobId || "");
  if (!/^[a-f0-9]{32}$/.test(jobId)) return Response.json({ error: "JOB_ID_INVALID" }, { status: 400 });
  const job = await getJob(env, jobId);
  if (!job || job.status !== "processing") return Response.json({ error: "JOB_NOT_PROCESSING" }, { status: 409 });
  const resultSize = Number(body.resultSize);
  const resultPartCount = Number(body.resultPartCount);
  if (body.engine !== "adobe-photoshop-uxp" ||
      !Number.isSafeInteger(resultSize) || resultSize < 1 || resultSize > MAX_RESULT_BYTES ||
      !Number.isInteger(resultPartCount) || resultPartCount < 1 ||
      resultPartCount !== Math.ceil(resultSize / RESULT_CHUNK_BYTES) ||
      !/^[a-f0-9]{64}$/i.test(String(body.sourceSha256 || "")) ||
      !/^[a-f0-9]{64}$/i.test(String(body.resultSha256 || "")) ||
      !Number.isInteger(body.layerCount) || body.layerCount < 1 || body.layerCount > 250 ||
      !body.canvas || !Number.isInteger(body.canvas.width) || !Number.isInteger(body.canvas.height) ||
      !Number.isFinite(body.compositionParity) || body.compositionParity < 0.95) {
    return Response.json({ error: "JOB_RESULT_VALIDATION_FAILED" }, { status: 400 });
  }
  for (let index = 0; index < resultPartCount; index++) {
    const bytes = await env.JOBS.get(resultPartKey(jobId, index), "arrayBuffer");
    const expectedSize = index === resultPartCount - 1 ? resultSize - index * RESULT_CHUNK_BYTES : RESULT_CHUNK_BYTES;
    if (!bytes || bytes.byteLength !== expectedSize)
      return Response.json({ error: "JOB_RESULT_PART_MISSING", index }, { status: 409 });
  }
  Object.assign(job, {
    status: "succeeded",
    engine: "adobe-photoshop-uxp",
    resultPartCount,
    resultSize,
    sourceSha256: body.sourceSha256,
    resultSha256: body.resultSha256,
    layerCount: body.layerCount,
    canvas: body.canvas,
    compositionParity: body.compositionParity
  });
  await saveJob(env, job);
  return Response.json({ jobId, status: job.status }, { status: 200 });
}

async function failJob(request, env) {
  await verifyGithubOidc(request, env);
  const body = await request.json();
  const jobId = String(body.jobId || "");
  if (!/^[a-f0-9]{32}$/.test(jobId)) return Response.json({ error: "JOB_ID_INVALID" }, { status: 400 });
  const job = await getJob(env, jobId);
  if (!job || !["queued", "processing"].includes(job.status)) return Response.json({ error: "JOB_NOT_ACTIVE" }, { status: 409 });
  const code = String(body.error?.code || "CONVERSION_FAILED").replace(/[^A-Z0-9_]/gi, "_").slice(0, 80);
  const message = String(body.error?.message || "Photoshop conversion failed.").replace(/[\r\n\t]/g, " ").slice(0, 300);
  job.status = "failed";
  job.error = { code, message };
  if (job.adobeSourceToken) await env.JOBS.delete("adobe-source:" + job.adobeSourceToken);
  delete job.adobeSourceToken;
  await deleteUploadData(env, job.sourceUploadId);
  delete job.sourceUploadId;
  delete job.sourceFileName;
  delete job.sourceSize;
  await saveJob(env, job);
  return Response.json({ jobId, status: job.status }, { status: 200 });
}

async function jobStatus(request, env, jobId, origin) {
  if (!/^[a-f0-9]{32}$/.test(jobId)) return responseJson({ error: { code: "JOB_ID_INVALID" } }, 400, origin);
  const job = await getJob(env, jobId);
  if (!job) return responseJson({ error: { code: "JOB_NOT_FOUND" } }, 404, origin);
  return responseJson(safeJobView(job), 200, origin);
}

async function downloadJob(request, env, jobId, origin) {
  if (!/^[a-f0-9]{32}$/.test(jobId)) return responseJson({ error: { code: "JOB_ID_INVALID" } }, 400, origin);
  const job = await getJob(env, jobId);
  if (!job) return responseJson({ error: { code: "JOB_NOT_FOUND" } }, 404, origin);
  if (job.status !== "succeeded" || !Number.isInteger(job.resultPartCount) || !Number.isSafeInteger(job.resultSize))
    return responseJson({ error: { code: "RESULT_NOT_READY" } }, 409, origin);
  let index = 0;
  const stream = new ReadableStream({
    async pull(controller) {
      if (index >= job.resultPartCount) {
        controller.close();
        return;
      }
      try {
        const bytes = await env.JOBS.get(resultPartKey(jobId, index), "arrayBuffer");
        if (!bytes) throw new Error("RESULT_PART_MISSING_" + index);
        controller.enqueue(new Uint8Array(bytes));
        index++;
      } catch (error) {
        controller.error(error);
      }
    }
  });
  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "application/zip",
      "content-disposition": 'attachment; filename="psd2spine-source.zip"',
      "content-length": String(job.resultSize),
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "access-control-allow-origin": origin,
      "access-control-allow-methods": "GET,POST,PUT,OPTIONS",
      "access-control-allow-headers": "content-type,authorization",
      "vary": "Origin"
    }
  });
}

export default {
  async fetch(request, env) {
    const origin = requestOrigin(request, env);
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, {
      status: 204,
      headers: {
        "access-control-allow-origin": origin,
        "access-control-allow-methods": "GET,POST,PUT,OPTIONS",
        "access-control-allow-headers": "content-type,authorization",
        "access-control-max-age": "86400",
        "vary": "Origin"
      }
    });
    if (request.method === "GET" && url.pathname === "/health") {
      return responseJson({ service: "spine-psd-converter", enabled: env.ADOBE_API_ENABLED === "true", engine: "Adobe Photoshop UXP", formats: ["psd", "psb"], uploadMode: "chunked-kv", maxUploadBytes: MAX_UPLOAD_BYTES }, 200, origin);
    }
    if (request.method === "POST" && url.pathname === "/api/uploads")
      return createUpload(request, env, origin);
    const uploadPartMatch = url.pathname.match(/^\/api\/uploads\/([a-f0-9]{32})\/(\d+)$/);
    if (request.method === "PUT" && uploadPartMatch)
      return uploadPart(request, env, uploadPartMatch[1], uploadPartMatch[2], origin);
    const uploadCompleteMatch = url.pathname.match(/^\/api\/uploads\/([a-f0-9]{32})\/complete$/);
    if (request.method === "POST" && uploadCompleteMatch)
      return completeUpload(request, env, uploadCompleteMatch[1], origin);
    if (request.method === "POST" && url.pathname === "/api/jobs")
      return createJob(request, env, origin);
    const statusMatch = url.pathname.match(/^\/api\/jobs\/([a-f0-9]{32})$/);
    if (request.method === "GET" && statusMatch)
      return jobStatus(request, env, statusMatch[1], origin);
    const downloadMatch = url.pathname.match(/^\/api\/jobs\/([a-f0-9]{32})\/download$/);
    if (request.method === "GET" && downloadMatch)
      return downloadJob(request, env, downloadMatch[1], origin);
    const adobeSourceUrlMatch = url.pathname.match(/^\/internal\/adobe-source-url\/([a-f0-9]{32})$/);
    if (request.method === "POST" && adobeSourceUrlMatch) {
      try { return await createAdobeSourceUrl(request, env, adobeSourceUrlMatch[1]); }
      catch (error) { return Response.json({ error: String(error.message || error) }, { status: 401 }); }
    }
    const adobeSourceMatch = url.pathname.match(/^\/internal\/adobe-source\/([A-Za-z0-9_-]{43})$/);
    if (request.method === "GET" && adobeSourceMatch)
      return await downloadAdobeSource(env, adobeSourceMatch[1]);
    const internalSourceMatch = url.pathname.match(/^\/internal\/source\/([a-f0-9]{32})$/);
    if (request.method === "GET" && internalSourceMatch) {
      try { return await downloadUploadedSource(request, env, internalSourceMatch[1]); }
      catch (error) { return Response.json({ error: String(error.message || error) }, { status: 401 }); }
    }
    if (request.method === "POST" && url.pathname === "/internal/cleanup") {
      try { return await cleanupUploadedSource(request, env); }
      catch (error) { return Response.json({ error: String(error.message || error) }, { status: 401 }); }
    }
    if (request.method === "POST" && url.pathname === "/internal/claim") {
      try { return await claimJob(request, env); }
      catch (error) { return Response.json({ error: String(error.message || error) }, { status: 401 }); }
    }
    const resultPartMatch = url.pathname.match(/^\/internal\/result\/([a-f0-9]{32})\/(\d{1,3})$/);
    if (request.method === "POST" && resultPartMatch) {
      try { return await storeResultPart(request, env, resultPartMatch[1], resultPartMatch[2]); }
      catch (error) { return Response.json({ error: String(error.message || error) }, { status: 401 }); }
    }
    if (request.method === "POST" && url.pathname === "/internal/complete") {
      try { return await completeJob(request, env); }
      catch (error) { return Response.json({ error: String(error.message || error) }, { status: 401 }); }
    }
    if (request.method === "POST" && url.pathname === "/internal/fail") {
      try { return await failJob(request, env); }
      catch (error) { return Response.json({ error: String(error.message || error) }, { status: 401 }); }
    }
    return responseJson({ error: { code: "NOT_FOUND" } }, 404, origin);
  }
};

export {
  normalizeSourceUrl,
  isPrivateHost,
  verifyGithubOidc,
  safeJobView,
  MAX_UPLOAD_BYTES,
  UPLOAD_CHUNK_BYTES,
  dispatchRunnerWorkflow,
  createGithubAppJwt
};
