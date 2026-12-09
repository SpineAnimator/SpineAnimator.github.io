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


test("Full Preview eyedropper samples assembled Spine artwork and supports Option/Alt exclusions", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /id="scene-preview"/,
    "the complete Spine scene must have a dedicated interactive preview");
  assert.match(html, /id="scene-color-pick"[^>]*>Pick colors on Full Preview/);
  assert.match(html, /Selected texture preview \(reference only\)/);
  assert.match(html, /color sampling is performed on Full Preview above/);
  assert.match(html, /id="color-picks"/);
  assert.match(app, /sceneCanvas\.addEventListener\("click",selectSceneObject\)/);
  assert.match(app, /if\(state\.sceneColorPickMode\)\{handleSceneColorPick\(event\);return;\}/);
  assert.match(app, /function handleSceneColorPick\(event\)/);
  assert.match(app, /pointThroughMatrix\(item\.inverse,world\)/,
    "scene coordinates must resolve to the visible source attachment pixel");
  assert.match(app, /const mode=event\.altKey\?"exclude":"include"/);
  assert.doesNotMatch(app, /canvas\.addEventListener\("click",\s*handlePreviewColorPick\)/,
    "the separate texture preview must not accept eyedropper input");
  assert.match(app, /colorSelections:\s*state\.colorSelections/);
  assert.match(app, /function imagePixelAt\(source, x, y\)/);
  assert.match(app, /getColorSelections:/);
});