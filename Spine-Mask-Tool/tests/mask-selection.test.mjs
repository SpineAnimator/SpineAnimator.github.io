import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const source = fs.readFileSync(new URL("../core.js", import.meta.url), "utf8");
const { getUnambiguousRegionIndex } = await import(
  "data:text/javascript;base64," + Buffer.from(source).toString("base64")
);

test("auto-selects only one well-formed region attachment", () => {
  assert.equal(getUnambiguousRegionIndex([]), -1);
  assert.equal(getUnambiguousRegionIndex([{ slot: "body", attachment: "body", path: "body" }]), 0);
  assert.equal(getUnambiguousRegionIndex([
    { slot: "body", attachment: "body", path: "body" },
    { slot: "eyes", attachment: "eyes", path: "eyes" }
  ]), -1);
  assert.equal(getUnambiguousRegionIndex([{ slot: "body", attachment: "body", path: " " }]), -1);
  assert.equal(getUnambiguousRegionIndex([{
    choiceIndex: 0,
    choice: { slot: "body", attachment: "body", path: "body" }
  }]), 0);
});

test("the Make Mask UI wires the safe default and explains empty selection", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(app, /import\s*\{[^}]*getUnambiguousRegionIndex[^}]*\}\s*from\s*["']\.\/core\.js\?v=scene-selection-debounce-20261209/);
  assert.match(app, /function renderSelectionTree\s*\(\)[\s\S]*?state\.selectedChoiceIndexes\s*=\s*new Set\(\)/);
  assert.match(app, /const automaticIndex\s*=\s*getUnambiguousRegionIndex\(state\.treeChoices\)/);
  assert.match(app, /if\s*\(automaticIndex\s*>=\s*0\)\s*state\.selectedChoiceIndexes\.add\(state\.treeChoices\[automaticIndex\]\.choiceIndex\)/);
  assert.match(app, /if\s*\(automaticIndex\s*>=\s*0\)[\s\S]*?syncTreeChecks\(\);\s*updateMakeButton\(\)/);
  assert.match(app, /if\s*\(state\.json\s*&&\s*!state\.selectedChoiceIndexes\.size\)[\s\S]*?Select an object/);
});

test("quick Spine bridge health checks fail fast so browser file fallback is reachable", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(app, /requestBridge\("ping",\{\},auto\?1200:2500\)/);
  assert.match(app, /quickPickerArmed\s*=\s*true;\s*\$\("project-files"\)\.click\(\)/);
});


test("canvas eyedropper adds colors normally and subtracts them with Option/Alt", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /<canvas id="preview"/);
  assert.match(html, /id="color-picks"/);
  assert.match(html, /title="Click a color to include it\. Hold Option\/Alt and click to exclude it\."/);
  assert.match(html, /aria-label="Selected texture preview and color selection/);
  assert.match(html, /id="scene-preview"/,
    "the complete Spine scene must have a dedicated, interactive preview");
  assert.match(app, /canvas\.addEventListener\("click",\s*handlePreviewColorPick\)/);
  assert.match(app, /const mode = event\.altKey \? "exclude" : "include"/);
  assert.match(app, /colorSelections:\s*state\.colorSelections/);
  assert.match(app, /function imagePixelAt\(source, x, y\)/);
  assert.match(app, /getColorSelections:/);
});

test("Full Preview samples the assembled Spine scene and the reference canvas cannot intercept Make Mask", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /<button id="scene-color-pick"[^>]*>Pick colors on Full Preview/);
  assert.match(html, /Selected texture preview \(reference only\)/);
  assert.match(html, /\.image-preview-stage[^}]*pointer-events:\\s*none|\.image-preview-stage[^}]*pointer-events:none/);
  assert.match(app, /sceneCanvas\.addEventListener\("click",\s*selectSceneObject\)/);
  assert.match(app, /if\(state\.sceneColorPickMode\)\s*\{\s*handleSceneColorPick\(event\);\s*return;\s*\}/);
  assert.match(app, /function handleSceneColorPick\(event\)/);
  assert.match(app, /function applyColorSample\(sample,event\)/);
  assert.doesNotMatch(app, /canvas\.addEventListener\("click",\s*handlePreviewColorPick\)/,
    "the texture reference canvas must not intercept color selection or other UI clicks");
  assert.match(app, /makeMask:async\(\)=>doEverything\(\)/,
    "the explicit Make Mask action must remain exposed through the Agent API");
});
