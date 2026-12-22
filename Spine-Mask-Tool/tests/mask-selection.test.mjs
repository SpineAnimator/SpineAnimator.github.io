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
  assert.match(app, /makeMask:async\(\)=>\{\s*if\(!explicitMakeMaskAction\)/,
    "the Agent API must reject generation until a visible button authorizes it");
  assert.match(app, /\$\("do-all"\)\.addEventListener\("click",\s*\(\)\s*=>\s*void invokeMakeMaskFromButton\(\)\)/,
    "the Make Mask button must authorize the shared Agent API workflow");
  assert.match(app, /\$\("generate"\)\.addEventListener\("click",\s*\(\)\s*=>\s*void invokeMakeMaskFromButton\(\)\)/,
    "the Agent Generate button must authorize the shared workflow");
  assert.match(app, /async function invokeMakeMaskFromButton\(\)[\s\S]*?explicitMakeMaskAction=true[\s\S]*?SpineMaskAgentControl\.makeMask\(\)/,
    "only a real Make Mask button click may provide one-shot authorization");
  assert.match(app, /generate:async\(\)=>\{\s*if\(!explicitMakeMaskAction\)/,
    "the Agent Generate API must reject unauthorized direct calls");
  assert.match(app, /runFullWorkflow:async\(\)=>\{\s*if\(!explicitMakeMaskAction\)/,
    "the full Agent workflow must reject unauthorized direct calls");
  assert.match(app, /const button = document\.body\.classList\.contains\("agent-mode"\) \? \$\("generate"\) : \$\("do-all"\)/,
    "the shared workflow must report progress on the active mode's button");
  assert.match(app, /generate:async\(\)=>\{\s*if\(!explicitMakeMaskAction\)/,
    "Agent generate must remain behind the explicit Make Mask authorization gate");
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


test("one full Spine scene viewport supports layer selection and Option/Alt color sampling", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /<canvas id="scene-preview"/,
    "the assembled Spine scene must be the primary interactive viewport");
  assert.match(html, /id="scene-select-mode"/);
  assert.match(html, /id="scene-color-mode"/);
  assert.match(html, /<div class="stage image-preview-stage" hidden><canvas id="preview"/,
    "the legacy texture-only analysis canvas must not be a second visible preview");
  assert.match(html, /id="preview-image-picker" hidden/,
    "color sampling must not require a second texture picker");
  assert.match(html, /id="color-picks"/);
  assert.match(app, /function drawSceneColorSelectionOverlay\(/,
    "include/exclude feedback must be rendered directly on the full scene");
  assert.match(app, /function sceneHitAt\(point\)/,
    "both interaction modes must resolve the clicked scene object and texture pixel");
  assert.match(app, /const drawOrder=\[\.\.\.scene\.items\]\.sort\(\(a,b\)=>a\.slotIndex-b\.slotIndex\)/,
    "scene hit-testing must use the same slotIndex order as the canvas renderer");
  assert.match(app, /for\(let index=drawOrder\.length-1;index>=0;index--\)/,
    "the topmost rendered attachment must receive the color sample before underlying layers");
  assert.match(app, /function addSceneColorSample\(hit,event\)/);
  assert.match(app, /const mode=event\.altKey\?"exclude":"include"/,
    "Alt/Option-click must exclude the sampled color");
  assert.match(app, /sceneCanvas\.addEventListener\("click",event=>/);
  assert.match(app, /state\.sceneMode==="colors"\|\|event\.altKey/,
    "the unified canvas must route normal clicks by mode and always support Alt/Option exclusion");
  assert.match(app, /\$\("scene-select-mode"\)\.addEventListener/);
  assert.match(app, /\$\("scene-color-mode"\)\.addEventListener/);
  assert.match(app, /layerButton\?\.setAttribute\("aria-pressed",String\(selecting\)\)/,
    "the active layer mode must expose its pressed state accessibly");
  assert.match(app, /colorButton\?\.setAttribute\("aria-pressed",String\(!selecting\)\)/,
    "the active color mode must expose its pressed state accessibly");
  assert.match(app, /colorSelections:\s*state\.colorSelections/);
  assert.match(app, /function imagePixelAt\(source, x, y\)/);
  assert.match(app, /getColorSelections:/);
});

test("Full Spine caption combines layer selection and color sampling instructions", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(app, /Full Spine scene · click visible artwork to select\/deselect its layer, or choose layers in the hierarchy\. Selected objects combine into one mask\. Color sampling · click a color to include it; hold Option\/Alt and click to exclude it\./);
  assert.match(html, /id="scene-instructions"/);
  assert.equal((html.match(/class="scene-caption"/g) || []).length, 1,
    "there must be exactly one caption for the combined instructions");
});


test("Full Preview color mode resolves edge clicks to the nearest visible texel", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(app, /function nearestVisibleTexel\(source,localX,localY,radius=2\)/,
    "subpixel edge clicks must resolve to a nearby non-transparent source texel");
  assert.match(app, /state\.sceneMode==="colors"\s*\?\s*nearestVisibleTexel\(/,
    "nearest-texel fallback must apply only while sampling colors");
  assert.match(app, /if\(alpha<24\)continue/,
    "transparent texels must remain excluded from color sampling");
  assert.match(app, /if\(sampled\)return\{item,x:sampled\.x,y:sampled\.y,alpha:sampled\.alpha/,
    "color sample hit-testing must return the actual visible source texel");
});

test("multi-slot selection generates independent per-skin clipping attachments under one mobile budget", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const core = fs.readFileSync(new URL("../core.js", import.meta.url), "utf8");
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(app, /const groups=new Map\(\)/,
    "selected attachments must be partitioned before mask geometry is generated");
  assert.match(app, /entry\.choice\.slot\+["']\\u0000["']\+skin/,
    "different slots and skin variants must not share one composited contour");
  assert.match(app, /vertexBudget:perMaskBudget/,
    "each mask must receive only its allocated share of the 240-vertex budget");
  assert.match(app, /exportLocalEditorSlotMasks\(state\.json/,
    "the UI must use the independent per-slot Spine exporter");
  assert.match(core, /Combined mobile clipping budget exceeded/,
    "the exporter must reject aggregate geometry above 240 vertices");
  assert.match(html, /Each selected slot receives its own <strong>clipping<\/strong> attachment/,
    "the UI must describe per-slot clipping semantics");
});


test("Bridge setup uses the matching OS installer and keeps reconnect automatic", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(app, /function bridgeInstallerForPlatform\(/,
    "the Bridge installer must be selected from the detected operating system");
  assert.match(app, /Spine-Mask-Bridge-Windows\.exe/);
  assert.match(app, /Spine-Mask-Bridge-macOS\.zip/);
  assert.match(app, /Spine-Mask-Bridge-Linux\.tar\.gz/);
  assert.match(app, /function beginBridgeInstall\(/,
    "the install action must start a guided setup instead of merely opening a generic release page");
  assert.match(app, /beginBridgeInstall\(event\)/);
  assert.match(app, /bridge-install-instructions/,
    "the current OS installation steps must be displayed in the page");
  assert.match(app, /window\.addEventListener\(["']message["']/,\n    "the Bridge must listen for extension readiness messages");\n  assert.match(app, /connectEditor\(true\)/,
    "the installed extension must reconnect and import without a second manual connection step");
  assert.match(html, /id=["']bridge-install-instructions["']/);
});
