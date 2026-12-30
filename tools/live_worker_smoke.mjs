#!/usr/bin/env node
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

const require = createRequire(import.meta.url);
const converter = require("../spine-scripts/converter-client.js");
const sourcePath = process.env.REAL_PSD_FIXTURE;
const zipPath = process.env.WORKER_SMOKE_ZIP;
const apiBase = process.env.PSD_WORKER_API || converter.DEFAULT_API;

assert.ok(sourcePath, "REAL_PSD_FIXTURE must point to the pinned real PSD fixture");
assert.ok(zipPath, "WORKER_SMOKE_ZIP must point to the output ZIP path");

const source = readFileSync(sourcePath);
const sha256 = value => createHash("sha256").update(Buffer.isBuffer(value) ? value : Buffer.from(value)).digest("hex");
const sourceSha256 = sha256(source);
assert.equal(source.subarray(0, 4).toString("ascii"), "8BPS", "fixture must be a real PSD");
const expectedDepth = Number(process.env.REAL_PSD_EXPECT_DEPTH || 0);
const sourceDepth = source.readUInt16BE(22);
if (expectedDepth) assert.equal(sourceDepth, expectedDepth, "source PSD bit depth must match the requested smoke-test depth");

const file = {
  name: basename(sourcePath),
  size: source.byteLength,
  slice(start, end) {
    return source.subarray(start, end);
  }
};

async function wakePsdQueueRunner(jobId) {
  const token=process.env.GITHUB_TOKEN;
  const repository=process.env.GITHUB_REPOSITORY;
  assert.ok(token,"GITHUB_TOKEN is required to wake the scheduled PSD queue runner");
  assert.ok(repository,"GITHUB_REPOSITORY is required to wake the PSD queue runner");
  const response=await fetch(
    "https://api.github.com/repos/"+repository+"/actions/workflows/psd-to-spine.yml/dispatches",
    {method:"POST",headers:{
      Authorization:"Bearer "+token,
      Accept:"application/vnd.github+json",
      "X-GitHub-Api-Version":"2022-11-28",
      "Content-Type":"application/json"
    },body:JSON.stringify({ref:"main"})}
  );
  if(response.status!==204)
    throw new Error("PSD queue runner dispatch failed (HTTP "+response.status+"): "+(await response.text()).slice(0,300));
  console.log("PSD_QUEUE_RUNNER_DISPATCH_PASS",jobId);
}

console.log("Submitting pinned real PSD fixture to the production Worker.");
const fetchWithSiteOrigin = (url, init = {}) => fetch(url, {
  ...init,
  headers: {
    ...(init.headers || {}),
    origin: "https://spineanimator.github.io"
  }
});

const result = await converter.uploadFile(file, {
  apiBase,
  fetchImpl: fetchWithSiteOrigin,
  timeoutMs: 12 * 60 * 1000,
  requestTimeoutMs: 30000,
  onStage: message => console.log("PSD_WORKER_STAGE", message),
  onJobCreated: wakePsdQueueRunner
});

assert.equal(result.job.status, "succeeded", "Worker conversion must succeed");
assert.equal(result.handoff?.status, "accepted", "SA Agent must durably accept the generated ZIP");
assert.equal(result.handoff.sha256, sha256(result.bytes), "SA Agent receipt must match the exact ZIP bytes");
assert.equal(result.handoff.bytes, result.bytes.byteLength, "SA Agent receipt must match the ZIP byte count");
assert.ok(typeof result.handoff.receiptId === "string" && result.handoff.receiptId.length > 0,
  "SA Agent must return a durable acceptance receipt");
const receipt = result.job.result;
assert.equal(receipt.engine, "psd-tools", "Worker must use direct psd-tools layer export");
assert.ok(Number.isInteger(receipt.layerCount) && receipt.layerCount > 0);
assert.ok(receipt.canvas?.width > 0 && receipt.canvas?.height > 0);
assert.equal(sha256(Buffer.from(result.bytes)), receipt.sha256, "ZIP must match the Worker SHA-256 receipt");
writeFileSync(zipPath, Buffer.from(result.bytes));

execFileSync("unzip", ["-t", zipPath], { stdio: "pipe" });
const entries = execFileSync("unzip", ["-Z1", zipPath], { encoding: "utf8" })
  .split(/\r?\n/).filter(Boolean);
for (const required of ["skeleton.json", "skeleton.atlas", "psd2json.json", "layers_manifest.json", "validation.json"])
  assert.ok(entries.includes(required), "ZIP is missing " + required);

const readZipText = name => execFileSync("unzip", ["-p", zipPath, name], { encoding: "utf8" });
const manifest = JSON.parse(readZipText("layers_manifest.json"));
const skeleton = JSON.parse(readZipText("skeleton.json"));
assert.equal(manifest.schema, "symbiotyc.psd2spine.manifest.v2");
assert.equal(manifest.source.sha256, sourceSha256, "package must retain the source PSD SHA-256");
assert.equal(manifest.source.engine, "psd-tools");
assert.equal(manifest.spine, "4.3.26");
assert.equal(skeleton.skeleton?.spine, "4.3.26");
assert.equal(manifest.validation?.passed, true);
assert.equal(manifest.layerCount, receipt.layerCount);
assert.deepEqual(manifest.source.canvas, receipt.canvas);

const imageEntries = entries.filter(name => /^images\/layer-\d{4}\.png$/.test(name));
assert.equal(imageEntries.length, manifest.layerCount, "every visible layer must have one PNG");
const layerByPath = new Map(manifest.layers.map(layer => [layer.path, layer]));
for (const entry of imageEntries) {
  const layer = layerByPath.get(entry);
  assert.ok(layer, "PNG must have a matching layer record: " + entry);
  const bytes = execFileSync("unzip", ["-p", zipPath, entry], { encoding: "buffer" });
  assert.equal(sha256(bytes), layer.sha256, "PNG bytes changed in the ZIP: " + entry);
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", "Layer payload must be a PNG: " + entry);
  if (expectedDepth) assert.equal(bytes[24], expectedDepth, "PNG bit depth must preserve the source PSD depth: " + entry);
  const dimensions = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  assert.deepEqual(dimensions, [layer.bounds.width, layer.bounds.height],
    "PNG IHDR dimensions must match original PSD layer bounds: " + entry);
}

console.log("LIVE_WORKER_REAL_PSD_TO_SPINE_PASS", JSON.stringify({
  engine: receipt.engine,
  layers: receipt.layerCount,
  canvas: receipt.canvas,
  pngIhdrVerifiedPngs: imageEntries.length,
  zipBytes: result.bytes.byteLength,
  sourceSha256,
  sourceDepth
}));
