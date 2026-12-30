import { createHash } from "node:crypto";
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

test("health reports the active server conversion engine", async () => {
  const health = await client.checkHealth({
    apiBase: API,
    fetchImpl: async url => {
      assert.equal(url, API + "/health");
      return jsonResponse({
        service: "spine-psd-converter",
        enabled: true,
        engine: "psd-tools", compositing: false, imageMagick: false
      });
    }
  });
  assert.deepEqual(health, {
    service: "spine-psd-converter",
    enabled: true,
    engine: "psd-tools"
  });
});

test("rejects unsupported files before uploading", async () => {
  await assert.rejects(
    client.uploadFile({ name: "picture.png", size: 100 }, {
      apiBase: API,
      fetchImpl: async () => { throw new Error("network must not be called"); }
    }),
    error => error.code === "SOURCE_FILE_UNSUPPORTED"
  );
});

test("uploads PSD in chunks, queues server conversion and downloads the ZIP", async () => {
  const fileBytes = new Uint8Array(64);
  fileBytes.set([0x38, 0x42, 0x50, 0x53]);
  const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]).buffer;
  const zipSha = createHash("sha256").update(new Uint8Array(zipBytes)).digest("hex");
  const calls = [];
  const stages = [];
  const createdJobs = [];
  let pollCount = 0;
  const file = {
    name: "large-art.psd",
    size: fileBytes.byteLength,
    slice(start, end) { return fileBytes.slice(start, end); }
  };
  const result = await client.uploadFile(file, {
    apiBase: API,
    onStage: message => stages.push(message),
    onJobCreated: async jobId => {
      assert.equal(pollCount, 0, "queue runner must be woken before polling starts");
      createdJobs.push(jobId);
    },
    fetchImpl: async (url, init = {}) => {
      calls.push({ url, method: init.method || "GET", headers: new Headers(init.headers || {}) });
      if (url === API + "/health")
        return jsonResponse({ service: "spine-psd-converter", enabled: true, engine: "psd-tools", compositing: false, imageMagick: false });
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
          jobId: "9".repeat(32),
          status: "succeeded",
          result: {
            engine: "psd-tools",
            layerCount: 2,
            canvas: { width: 918, height: 657 },
            sha256: zipSha
          }
        });
      }
      if (url === API + "/api/jobs/" + "9".repeat(32) + "/download")
        return new Response(zipBytes, { status: 200 });
      if (url === API + "/api/jobs/" + "9".repeat(32) + "/handoff")
        return jsonResponse({ schema:"symbiotyc.sa.zip-handoff.v1", status:"accepted",
          receiptId:"receipt-1", sourceJobId:"9".repeat(32), fileName:"large-art_spine.zip",
          bytes:zipBytes.byteLength, sha256:zipSha });

      throw new Error("Unexpected request " + url);
    }
  });
  assert.equal(result.job.status, "succeeded");
  assert.equal(result.job.result.engine, "psd-tools");
  assert.equal(result.bytes.byteLength, zipBytes.byteLength);
  assert.equal(result.handoff.status, "accepted");
  assert.equal(result.handoff.sha256, zipSha);
  assert.equal(pollCount, 1);
  assert.deepEqual(createdJobs, ["9".repeat(32)]);
  assert.ok(stages.some(message => /Checking the upload service/.test(message)));
  assert.ok(stages.some(message => /Uploading chunk 1 of 2/.test(message)));
  assert.equal(calls.filter(call => call.method === "PUT").length, 2);
  assert.equal(calls.at(-2).url, API + "/api/jobs/" + "9".repeat(32) + "/download");
  assert.equal(calls.at(-1).url, API + "/api/jobs/" + "9".repeat(32) + "/handoff");
  assert.equal(calls.at(-1).method, "POST");
  assert.equal(calls.at(-1).headers.has("authorization"), false, "browser handoff must not carry a SA Agent token");
});

test("polls queued jobs until the server reports success", async () => {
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

test("surfaces native server conversion errors as structured failures", async () => {
  await assert.rejects(
    client.pollJob("c".repeat(32), {
      apiBase: API,
      fetchImpl: async () => jsonResponse({
        jobId: "c".repeat(32), status: "failed",
        error: { code: "PSD_LAYER_READ_FAILED", message: "psd-tools could not read this layer's raw pixels." }
      })
    }),
    error => error.code === "PSD_LAYER_READ_FAILED" && /psd-tools/.test(error.message)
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

test("retries a transient 409 while the completed ZIP is being published", async () => {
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

test("fails fast when the health endpoint does not respond", async () => {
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

test("browser-delivered converter client contains no private SA Agent credential", async () => {
  const fs = await import("node:fs/promises");
  const clientSource = await fs.readFile(new URL("../converter-client.js", import.meta.url), "utf8");
  const pageSource = await fs.readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.doesNotMatch(clientSource, /SA_AGENT_ORCHESTRATOR_TOKEN|SA_ORCHESTRATOR_ZIP_INGRESS_TOKEN|SA_AGENT_HOST_TOKEN/);
  assert.doesNotMatch(pageSource, /SA_AGENT_ORCHESTRATOR_TOKEN|SA_ORCHESTRATOR_ZIP_INGRESS_TOKEN|SA_AGENT_HOST_TOKEN/);
});
