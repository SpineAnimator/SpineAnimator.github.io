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
        engine: job.engine || "psd-tools",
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


