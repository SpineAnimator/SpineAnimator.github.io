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

test("mask creation and Spine opening require an explicit Make Mask or Agent API action", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(app, /function renderSelectionTree\s*\(\)[\s\S]*?state\.selectedChoiceIndexes\s*=\s*new Set\(\)/);
  const tree = app.slice(app.indexOf("function renderSelectionTree"), app.indexOf("function multiplyMatrix"));
  assert.doesNotMatch(tree, /getUnambiguousRegionIndex|automaticIndex/,
    "importing a single attachment must not silently select it");
  assert.doesNotMatch(app, /scheduleSelectionMask|automaticMakeClick|SELECTION_MASK_DELAY_MS/,
    "selection must never schedule mask generation");
  assert.doesNotMatch(app, /queueBridgeWrite\(\)/,
    "preview generation and option changes must not open a project in Spine");
  assert.match(app, /makeMask:async\(\)=>doEverything\(\)/,
    "the Agent API must expose the same explicit Make Mask action");
  assert.match(app, /\$\("do-all"\)\.addEventListener\("click",\s*\(\)\s*=>\s*void window\.SpineMaskAgentControl\.makeMask\(\)\)/,
    "the Make Mask button must delegate through the Agent API");
  assert.match(app, /\$\("generate"\)\.addEventListener\("click",\s*\(\)\s*=>\s*void window\.SpineMaskAgentControl\.makeMask\(\)\)/,
    "the Agent Generate mask button must use the same explicit workflow");
  assert.match(app, /const button = document\.body\.classList\.contains\("agent-mode"\) \? \$\("generate"\) : \$\("do-all"\)/,
    "the shared workflow must report progress on the active mode's button");
  assert.match(app, /generate:\(\)=>doEverything\(\)/,
    "Agent generate must not bypass the explicit Make Mask workflow");
  assert.match(app, /if\(!state\.result\)throw Error\("Press Make Mask before verifying the Spine project\."\)/,
    "Linux verification must not generate a missing mask implicitly");
  assert.match(app, /verifyLinuxZip\(zip,\{download:false\}\)/,
    "background Linux verification must keep the verified ZIP in the UI and never trigger a second automatic download");
  assert.match(html, /id="do-all"[^>]*>Make Mask</,
    "the explicit action must remain visible");
});

test("quick Spine bridge health checks fail fast so browser file fallback is reachable", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(app, /requestBridge\("ping",\{\},auto\?1200:2500\)/);
  assert.match(app, /\$\("quick-choose-project"\)\.addEventListener\("click",\s*\(\)\s*=>\s*\{[\s\S]*?\$\("project-files"\)\.click\(\)/,
    "the visible project chooser must open the multi-file picker directly after the explicit user click");
});


test("Full Preview eyedropper samples the assembled Spine scene", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /id="scene-preview"/,
    "the complete Spine scene must remain available as the Full Preview");
  assert.match(html, /id="scene-color-pick"[^>]*>Pick colors on Full Preview/);
  assert.match(html, /Selected texture preview \(reference only\)/);
  assert.match(html, /\.image-preview-stage \{[^}]*pointer-events:none/);
  assert.match(html, /#preview \{[^}]*pointer-events:none/,
    "the reference texture canvas must not intercept Make Mask or scene clicks");
  assert.match(app, /sceneCanvas\.addEventListener\("click",selectSceneObject\)/);
  assert.match(app, /if\(state\.sceneColorPickMode\)\{handleSceneColorPick\(event\);return;\}/);
  assert.match(app, /function handleSceneColorPick\(event\)/);
  assert.match(app, /function nearestVisibleImagePixel\(source,localX,localY,radius=2\)/,
    "Full Preview sampling must resolve sub-pixel edge clicks to the nearest visible texel");
  assert.match(app, /if\(alpha<24\)continue/,
    "transparent texels remain excluded from color sampling");
  assert.match(app, /function applyColorSample\(sample,event\)/);
  assert.match(app, /setSceneColorPickMode:/,
    "the Full Preview color picker must be controllable through the Agent API");
  assert.match(app, /const mode=event\.altKey\?"exclude":"include"/);
  assert.doesNotMatch(app, /canvas\.addEventListener\("click",\s*handlePreviewColorPick\)/,
    "the selected-texture reference canvas must not perform color sampling");
  const agent = app.slice(app.indexOf('Object.defineProperty(window,"SpineMaskAgentControl"'));
  assert.match(agent, /runFullWorkflow:async\(\)=>/);
  assert.match(agent, /writeToEditor\(\+\+bridgeWriteEpoch\)/,
    "the explicit Agent workflow must send the result to the connected Spine Editor");
  assert.match(agent, /verifyLinuxZip\(prepared,\{download:false\}\)/,
    "the explicit Agent workflow must verify the resulting Spine project through the API");
});