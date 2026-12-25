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
    "https://localhost/art.psd",\n    "https://localhost./art.psd",\n    "https://172.16.0.1/art.psd",\n    "https://[fd00::1]/art.psd",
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
