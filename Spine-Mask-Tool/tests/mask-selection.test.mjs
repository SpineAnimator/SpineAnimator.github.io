import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const source = fs.readFileSync(new URL("../core.js", import.meta.url), "utf8");
const { getUnambiguousRegionIndex, parseSpineAtlas, findAtlasRegion } = await import(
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


test("parses Spine atlas region metadata including page, rotation and trim", () => {
  const atlas = parseSpineAtlas(`TOTAL_WIN.png
size: 1024, 1024
format: RGBA8888
filter: Linear,Linear
repeat: none
fr
  rotate: false
  xy: 12, 34
  size: 80, 40
  orig: 84, 48
  offset: 2, 3
`);
  assert.equal(atlas.pages.length, 1);
  assert.equal(atlas.pages[0].name, "TOTAL_WIN.png");
  assert.equal(atlas.regions[0].name, "fr");
  assert.deepEqual(
    [atlas.regions[0].x, atlas.regions[0].y, atlas.regions[0].width,
      atlas.regions[0].height, atlas.regions[0].originalWidth,
      atlas.regions[0].originalHeight, atlas.regions[0].offsetX, atlas.regions[0].offsetY],
    [12, 34, 80, 40, 84, 48, 2, 3]
  );
});

test("resolves btn_again/fr to the exact atlas path before same-basename regions", () => {
  const parsed = parseSpineAtlas(`TOTAL_WIN.png
size: 1024, 1024
format: RGBA8888
filter: Linear,Linear
repeat: none
total win/editable/btn_again/fr
  xy: 12, 34
  size: 80, 40
fr
  xy: 200, 200
  size: 30, 30
`);
  const atlas = { file: { name: "total win.atlas" }, parsed };
  const match = findAtlasRegion([atlas], {
    path: "total win/editable/btn_again/fr", attachment: "fr"
  });
  assert.equal(match.region.name, "total win/editable/btn_again/fr");
  assert.equal(match.region.page.name, "TOTAL_WIN.png");
});

test("rejects ambiguous atlas basename matches rather than cropping the wrong texture", () => {
  const parsed = parseSpineAtlas(`TOTAL_WIN.png
size: 1024, 1024
format: RGBA8888
filter: Linear,Linear
repeat: none
first/fr
  xy: 1, 2
  size: 8, 9
second/fr
  xy: 20, 2
  size: 8, 9
`);
  assert.throws(() => findAtlasRegion([{ parsed }], {
    path: "total win/editable/btn_again/fr", attachment: "fr"
  }), /Ambiguous Spine atlas region/);
});

test("live Make Mask path imports and extracts atlas-backed textures with an updated Bridge capability", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.ok(app.includes("parseSpineAtlas(await file.text())"));
  assert.ok(app.includes("findAtlasRegion(state.atlases,c)"));
  assert.ok(app.includes("context.drawImage(pageImage"));
  assert.ok(app.includes("atlas-region-page-textures"));
  assert.ok(app.includes("state.images = []; state.atlases = []"));
  assert.ok(app.includes('const path="images/"+name'));
  assert.ok(html.includes("app.js?v=atlas-region-textures-20261209"));
});


test("the full scene is one canvas with eyedropper-only interaction and no layer-selection mode", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /<canvas id="scene-preview"/);
  assert.doesNotMatch(html, /id="scene-select-mode"|id="scene-color-mode"|class="selection-panel"|id="selection-tree"/);
  assert.match(html, /Full Spine scene · click colors to include[\s\S]*Option\/Alt-click to exclude/);
  assert.match(app, /sceneCanvas\.addEventListener\(["']click["'],\s*handleSceneColorPick\)/);
  assert.doesNotMatch(app, /sceneCanvas\.addEventListener\(["']click["'],\s*event\s*=>\s*\{\s*if\(state\.sceneMode/);
});

test("eyedropper samples remain bound to the exact slot and attachment where each color was picked", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(app, /target:\s*\{[^}]*choiceIndex:[^}]*slot:[^}]*attachment:[^}]*skin:/);
  assert.match(app, /colorSelectionTargetKey\(/);
  assert.match(app, /rule\.target\.slot/);
  assert.match(app, /const mode=event\.altKey\?"exclude":"include"/);
  assert.match(app, /function handleSceneColorPick\(/);
  assert.doesNotMatch(app.slice(app.indexOf("function handleSceneColorPick"), app.indexOf("function pointThroughMatrix")),
    /selectedChoiceIndexes\.add|syncTreeChecks|selectSceneObject/,
    "eyedropper selection must not activate a hidden layer-selection workflow");
});

test("colors sampled on two Spine slots produce one shared connected mask", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const make = app.slice(app.indexOf("async function generateColorSelectedObjects"), app.indexOf("async function decode"));
  assert.match(make, /composeSelectedArtwork\(entries\)/,
    "all sampled slot images must be composed together in common skeleton coordinates");
  assert.equal((make.match(/imageMask\(/g) || []).length, 1,
    "one imageMask call must trace one connected polygon over the combined composition");
  assert.match(make, /weightedMaskVertices\(composition,mask\.points\)/,
    "one contour spanning different bones must use Spine 4.3 weighted vertices");
  assert.match(make, /mask\.stats\.bridges/,
    "the exported mask must report its connector bridges between sampled objects");
  assert.match(make, /exportLocalEditorMultiMask\(/,
    "consecutive selected slots must receive one shared Spine clipping attachment");
  assert.match(make, /exportLocalEditorSlotMasks\(/,
    "non-consecutive selected slots must reuse the same single contour without clipping unrelated slots");
  assert.match(make, /state\.result\s*=\s*\{[\s\S]*?multi:\s*true/);
});

test("scene fallback never tiles project textures into a grid", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const fallback = app.slice(app.indexOf("function renderImportedImageFallback"), app.indexOf("function renderScenePreview"));
  assert.doesNotMatch(fallback, /cols\s*=|rows\s*=|cellW|cellH|imageTiles\.push/,
    "a missing texture or unsupported scene item must never switch the full project preview to a texture grid");
  assert.match(app, /function activeSceneItems\(/);
  assert.match(app, /catch\(error\)[\s\S]*?missingSceneTextures/);
});

test("Make Mask commits the one shared multi-slot Spine result and requests automatic Editor opening", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const make = app.slice(app.indexOf("async function doEverything"), app.indexOf("async function invokeMakeMaskFromButton"));
  const writer = app.slice(app.indexOf("async function writeToEditor"), app.indexOf('$("bridge-refresh")'));
  assert.match(make, /generateColorSelectedObjects\(\)/);
  assert.match(make, /writeToEditor\(\+\+bridgeWriteEpoch\)/);
  assert.match(writer, /commit_result[\s\S]*?openEditor:true/);
  assert.match(app, /sceneCanvas\.addEventListener\(["']click["'],\s*handleSceneColorPick\)/);
});
