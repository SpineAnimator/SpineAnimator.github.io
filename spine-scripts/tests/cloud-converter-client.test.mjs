import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const client = require("../converter-client.js");

const API = "https://spine-psd-converter.spine-animator-f8692224.workers.dev";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

test("normalizes direct PSD, PSB, Google Drive and storage.to URLs", () => {
  assert.equal(client.normalizeSourceUrl("https://cdn.example.test/art.psd"), "https://cdn.example.test/art.psd");
  assert.equal(client.normalizeSourceUrl("https://cdn.example.test/art.PSB?download=1"), "https://cdn.example.test/art.PSB?download=1");
  assert.equal(
    client.normalizeSourceUrl("https://drive.google.com/file/d/abcdefghijk123456/view"),
    "https://drive.google.com/uc?export=download&id=abcdefghijk123456"
  );
  assert.equal(client.normalizeSourceUrl("https://storage.to/Abcdef1234"), "https://storage.to/Abcdef1234");
});

test("rejects insecure, private, credentialed and unsupported source URLs", () => {
  for (const value of [
    "http://cdn.example.test/art.psd",
    "https://user:pass@cdn.example.test/art.psd",
    "https://cdn.example.test:8443/art.psd",
    "https://127.0.0.1/art.psd",
    "https://192.168.1.10/art.psd",
    "https://localhost/art.psd",
    "https://localhost./art.psd",
    "https://172.16.0.1/art.psd",
    "https://[fd00::1]/art.psd",
    "https://cdn.example.test/art.png",
    "https://cdn.example.test/art.psd#fragment"
  ]) assert.throws(() => client.normalizeSourceUrl(value), error => /^SOURCE_URL_/.test(error.code));
});

test("health reports an installed but disabled Adobe API without pretending conversion is ready", async () => {
  const health = await client.checkHealth({
    apiBase: API,
    fetchImpl: async url => {
      assert.equal(url, API + "/health");
      return jsonResponse({ service: "spine-psd-converter", enabled: false });
    }
  });
  assert.deepEqual(health, { service: "spine-psd-converter", enabled: false });
});

test("creates a queued job with the normalized public source URL", async () => {
  let request;
  const job = await client.createJob("https://drive.google.com/file/d/abcdefghijk123456/view", {
    apiBase: API,
    fetchImpl: async (url, init) => {
      request = { url, init };
      return jsonResponse({ jobId: "a".repeat(32), status: "queued", pollAfterMs: 5000 }, 202);
    }
  });
  assert.equal(request.url, API + "/api/jobs");
  assert.equal(request.init.method, "POST");
  assert.deepEqual(JSON.parse(request.init.body), {
    sourceUrl: "https://drive.google.com/uc?export=download&id=abcdefghijk123456"
  });
  assert.equal(job.jobId, "a".repeat(32));
  assert.equal(job.status, "queued");
});

test("polls queued jobs until the worker reports success", async () => {
  let time = 0;
  let calls = 0;
  const progress = [];
  const job = await client.pollJob("b".repeat(32), {
    apiBase: API,
    timeoutMs: 10000,
    now: () => time,
    sleep: async ms => { time += ms; },
    onProgress: value => progress.push(value.status),
    fetchImpl: async url => {
      assert.equal(url, API + "/api/jobs/" + "b".repeat(32));
      calls++;
      return calls === 1
        ? jsonResponse({ jobId: "b".repeat(32), status: "queued", pollAfterMs: 1000 })
        : jsonResponse({ jobId: "b".repeat(32), status: "succeeded", result: { layerCount: 4 } });
    }
  });
  assert.equal(job.status, "succeeded");
  assert.equal(calls, 2);
  assert.deepEqual(progress, ["queued"]);
});

test("surfaces a failed conversion as a structured error", async () => {
  await assert.rejects(
    client.pollJob("c".repeat(32), {
      apiBase: API,
      fetchImpl: async () => jsonResponse({
        jobId: "c".repeat(32), status: "failed",
        error: { code: "CONVERSION_FAILED", message: "Adobe API rejected the job." }
      })
    }),
    error => error.code === "CONVERSION_FAILED" && /Adobe API rejected/.test(error.message)
  );
});

test("downloads only a ZIP response with a valid local-file signature", async () => {
  const validZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]).buffer;
  const result = await client.downloadJob("d".repeat(32), {
    apiBase: API,
    fetchImpl: async url => {
      assert.equal(url, API + "/api/jobs/" + "d".repeat(32) + "/download");
      return new Response(validZip, { status: 200 });
    }
  });
  assert.deepEqual(Array.from(new Uint8Array(result)), Array.from(new Uint8Array(validZip)));

  await assert.rejects(
    client.downloadJob("d".repeat(32), {
      apiBase: API,
      fetchImpl: async () => new Response("<html>not a ZIP</html>", { status: 200 })
    }),
    /valid ZIP/
  );
});

test("retries a transient 409 when the job is complete but its result is not yet visible", async () => {
  let time = 0;
  let downloads = 0;
  const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04]).buffer;
  const result = await client.downloadJob("a".repeat(32), {
    apiBase: API,
    now: () => time,
    sleep: async ms => { time += ms; },
    timeoutMs: 5000,
    fetchImpl: async url => {
      assert.equal(url, API + "/api/jobs/" + "a".repeat(32) + "/download");
      downloads++;
      return downloads === 1
        ? jsonResponse({ error: { code: "RESULT_NOT_READY" } }, 409)
        : new Response(zip, { status: 200 });
    }
  });
  assert.equal(downloads, 2);
  assert.deepEqual(Array.from(new Uint8Array(result)), [0x50, 0x4b, 0x03, 0x04]);
  assert.equal(time, 1000);
});

test("refuses to queue a conversion while Adobe API is disabled", async () => {
  let queued = false;
  await assert.rejects(
    client.convertSource("https://cdn.example.test/art.psd", {
      apiBase: API,
      fetchImpl: async url => {
        if (url === API + "/health") return jsonResponse({ service: "spine-psd-converter", enabled: false });
        queued = true;
        return jsonResponse({ jobId: "e".repeat(32), status: "queued" }, 202);
      }
    }),
    error => error.code === "ADOBE_API_NOT_CONFIGURED"
  );
  assert.equal(queued, false);
});


test("uploads PSB in chunks, queues it automatically and downloads the server ZIP", async () => {
  const fileBytes = new Uint8Array(64);
  fileBytes.set([0x38, 0x42, 0x50, 0x53, 0, 2]);
  const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]).buffer;
  const calls = [];
  const stages = [];
  let pollCount = 0;
  const file = {
    name: "large-art.psb",
    size: fileBytes.byteLength,
    slice(start, end) { return fileBytes.slice(start, end); }
  };
  const result = await client.uploadFile(file, {
    apiBase: API,
    onStage: message => stages.push(message),
    fetchImpl: async (url, init = {}) => {
      calls.push({ url, method: init.method || "GET" });
      if (url === API + "/health")
        return jsonResponse({ service: "spine-psd-converter", enabled: true, engine: "ImageMagick" });
      if (url === API + "/api/uploads")
        return jsonResponse({ uploadId: "f".repeat(32), chunkSize: 32, partCount: 2 }, 201);
      if (url === API + "/api/uploads/" + "f".repeat(32) + "/0" ||
          url === API + "/api/uploads/" + "f".repeat(32) + "/1")
        return new Response(null, { status: 204 });
      if (url === API + "/api/uploads/" + "f".repeat(32) + "/complete")
        return jsonResponse({ jobId: "9".repeat(32), status: "queued" }, 202);
      if (url === API + "/api/jobs/" + "9".repeat(32)) {
        pollCount++;
        return jsonResponse({
          jobId: "9".repeat(32), status: "succeeded",
          result: { engine: "imagemagick-psd", layerCount: 2, canvas: { width: 918, height: 657 } }
        });
      }
      if (url === API + "/api/jobs/" + "9".repeat(32) + "/download")
        return new Response(zipBytes, { status: 200 });
      throw new Error("Unexpected request " + url);
    }
  });
  assert.equal(result.job.status, "succeeded");
  assert.equal(result.bytes.byteLength, zipBytes.byteLength);
  assert.equal(pollCount, 1);
  assert.ok(stages.some(message => /Checking the upload service/.test(message)));
  assert.ok(stages.some(message => /Uploading chunk 1 of 2/.test(message)));
  assert.ok(stages.some(message => /Ожидается запуск GitHub runner/.test(message)));
  assert.ok(!stages.some(message => /File received\. Extracting layers/.test(message)));
  assert.equal(calls.filter(call => call.method === "PUT").length, 2);
  assert.equal(calls.at(-1).url, API + "/api/jobs/" + "9".repeat(32) + "/download");
});


test("fails fast when the health endpoint does not respond instead of leaving upload stuck", async () => {
  const started = Date.now();
  await assert.rejects(
    client.checkHealth({
      apiBase: API,
      requestTimeoutMs: 20,
      fetchImpl: () => new Promise(() => {})
    }),
    error => error.code === "NETWORK_TIMEOUT" && /health/i.test(error.message)
  );
  assert.ok(Date.now() - started < 1000, "health timeout should be bounded");
});
