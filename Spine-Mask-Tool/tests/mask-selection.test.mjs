import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const coreSource = fs.readFileSync(new URL("../core.js", import.meta.url), "utf8");
const {
  applyColorSelection, imageMask, parseSpineAtlas, findAtlasRegion,
  exportLocalEditorMultiMask, exportLocalEditorSlotMasks
} = await import("data:text/javascript;base64," + Buffer.from(coreSource).toString("base64"));

const app = () => fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
const html = () => fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");

test("packed atlas path resolves to the exact page region", () => {
  const parsed = parseSpineAtlas(`TOTAL_WIN.png
size: 128, 128
format: RGBA8888
filter: Linear,Linear
repeat: none
total win/editable/btn_again/fr
  rotate: false
  xy: 12, 14
  size: 40, 24
  orig: 44, 30
  offset: 2, 3
`);
  const atlas = { file: { name: "total win.atlas" }, parsed };
  const match = findAtlasRegion([atlas], {
    path: "total win/editable/btn_again/fr", attachment: "fr"
  });
  assert.equal(match.region.name, "total win/editable/btn_again/fr");
  assert.equal(match.region.page.name, "TOTAL_WIN.png");
  assert.deepEqual(
    [match.region.x, match.region.y, match.region.width, match.region.height,
      match.region.originalWidth, match.region.originalHeight],
    [12, 14, 40, 24, 44, 30]
  );
});

test("eyedropper color rules isolate a selected target color without changing other pixels", () => {
  const width = 4, height = 2;
  const data = new Uint8ClampedArray(width * height * 4);
  const colors = [[220,20,20],[220,20,20],[20,20,220],[20,20,220],
                  [220,20,20],[220,20,20],[20,20,220],[20,20,220]];
  colors.forEach((color,index) => {
    data.set([...color,255],index*4);
  });
  const base = new Uint8Array(width*height).fill(1);
  const selected = applyColorSelection(base,{width,height,data},[
    {mode:"include",color:[220,20,20],tolerance:24}
  ]);
  assert.deepEqual([...selected],[1,1,0,0,1,1,0,0]);
  const excluded = applyColorSelection(base,{width,height,data},[
    {mode:"exclude",color:[20,20,220],tolerance:24}
  ]);
  assert.deepEqual([...excluded],[1,1,0,0,1,1,0,0]);
});

test("two separated slot images form one connected polygon with invisible bridges", () => {
  const width=112,height=56;
  const rgba=new Uint8ClampedArray(width*height*4);
  const paint=(x0,y0,x1,y1,color)=>{
    for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
      const p=(y*width+x)*4;
      rgba[p]=color[0];rgba[p+1]=color[1];rgba[p+2]=color[2];rgba[p+3]=255;
    }
  };
  paint(6,7,34,48,[220,20,20]);
  paint(72,8,101,47,[20,20,220]);
  const result=imageMask({width,height,data:rgba},{bridgeWidth:2,vertexBudget:240,minArea:2});
  assert.equal(result.stats.shapes,2);
  assert.ok(result.stats.bridges>=1,"separate slot silhouettes need a connector");
  assert.ok(result.points.length>=3&&result.points.length<=240);
  assert.equal(result.stats.mobileQualityPassed,true);
});

test("the full scene is one viewport and every click is eyedropper sampling", () => {
  const source=app(),page=html();
  assert.match(page,/<canvas id="scene-preview"/);
  assert.doesNotMatch(page,/id="scene-select-mode"|id="scene-color-mode"|class="selection-panel"|id="selection-tree"/);
  assert.match(page,/Full Spine scene · click colors to include them; Option\/Alt-click to exclude them/);
  assert.match(source,/sceneCanvas\.addEventListener\(["']click["'],\s*handleSceneColorPick\)/);
  assert.doesNotMatch(source,/function selectSceneObject\s*\(/);
  assert.doesNotMatch(source,/function setSceneMode\s*\(/);
});

test("each sampled color rule records its exact Spine slot, attachment, skin and path", () => {
  const source=app();
  const add=source.slice(source.indexOf("function addSceneColorSample"),source.indexOf("function handleSceneColorPick"));
  assert.match(add,/choice\.slot/);
  assert.match(add,/choice\.attachment/);
  assert.match(add,/choice\.skin/);
  assert.match(add,/choice\.path/);
  assert.match(add,/state\.colorSelections\.push\(\{mode,color:sample\.color,tolerance:COLOR_SAMPLE_TOLERANCE,target\}\)/);
  assert.match(source,/function colorSelectionTargetKey\(/);
  assert.match(source,/colorSelectionTargetKey\(rule\.target\)/);
  assert.match(add,/mode=event\.altKey\?"exclude":"include"/);
  const pick=source.slice(source.indexOf("function handleSceneColorPick"),source.indexOf("function pointThroughMatrix"));
  assert.doesNotMatch(pick,/selectedChoiceIndexes\.add|syncTreeChecks|selectSceneObject/);
});

test("scene overlays are scoped to the sampled slot instead of every same-colored image", () => {
  const source=app();
  const overlay=source.slice(source.indexOf("function drawSceneColorSelectionOverlay"),source.indexOf("function renderImportedImageFallback"));
  assert.match(overlay,/colorRulesForChoice\(item\.choice\)/);
  assert.match(source,/function colorRulesForChoice\(/);
  assert.match(source,/function colorFilteredArtwork\(/);
  assert.match(source,/applyColorSelection\(base/);
});

test("multiple selected slots are composed once and traced by one imageMask call", () => {
  const source=app();
  const generator=source.slice(source.indexOf("async function generateColorSelectedObjects"),source.indexOf("async function generateSelectedObjects"));
  assert.match(generator,/const entries=selectedColorEntries\(\)/);
  assert.match(generator,/composeSelectedArtwork\(entries\)/);
  assert.match(source,/const orderedEntries=\[\.\.\.entries\]\.sort\([\s\S]*?slot\.name===a\.choice\.slot/);
  assert.equal((generator.match(/imageMask\(/g)||[]).length,1);
  assert.match(generator,/weightedMaskVertices\(composition,mask\.points\)/);
  assert.match(generator,/exportLocalEditorMultiMask\(/);
  assert.match(generator,/exportLocalEditorSlotMasks\(/);
  assert.match(generator,/connectedBridgeCount/);
  assert.match(generator,/multi:true/);
});

test("one shared contour is reused for non-consecutive slots without clipping intermediate objects", () => {
  const source=app();
  const generator=source.slice(source.indexOf("async function generateColorSelectedObjects"),source.indexOf("async function generateSelectedObjects"));
  assert.match(generator,/const continuous=slots\.slice\(firstIndex,lastIndex\+1\)\.every/);
  assert.match(generator,/if\(continuous\)[\s\S]*?exportLocalEditorMultiMask/);
  assert.match(generator,/else\{[\s\S]*?weightedVertices:weighted[\s\S]*?exportLocalEditorSlotMasks/);
  assert.match(coreSource,/export function exportLocalEditorSlotMasks\(original, masks\)/);
});

test("the scene fallback shows a single image or diagnostic, never a texture grid", () => {
  const source=app();
  const fallback=source.slice(source.indexOf("function renderImportedImageFallback"),source.indexOf("function scenePointFromEvent"));
  assert.doesNotMatch(fallback,/cols\s*=|rows\s*=|cellW|cellH|imageTiles\.push/);
  assert.match(source,/state\.missingSceneTextures\.push/);
  assert.match(source,/catch\(error\)\{[\s\S]*?state\.missingSceneTextures\.push/);
});

test("Make Mask generates the color-target contour and requests native Editor opening", () => {
  const source=app();
  const make=source.slice(source.indexOf("async function doEverything"),source.indexOf("async function invokeMakeMaskFromButton"));
  const writer=source.slice(source.indexOf("async function writeToEditor"),source.indexOf('$("bridge-refresh")'));
  assert.match(make,/generateColorSelectedObjects\(\)/);
  assert.match(make,/writeToEditor\(\+\+bridgeWriteEpoch\)/);
  assert.match(writer,/commit_result[\s\S]*?openEditor:true/);
  assert.match(source,/if\(state\.result\.multi\)\s*merged=\{json:state\.result\.json\}/);
});

test("the full project ZIP and original animations remain protected by the existing exporters", () => {
  const source=app();
  assert.match(source,/async function buildPreservedSpineProjectZip\(/);
  assert.match(source,/normalizeWildcardTexturePaths\(output\.json,entries\)/);
  assert.match(coreSource,/removeGeneratedMasks\(json\)/);
  assert.match(coreSource,/Combined mobile clipping budget exceeded/);
});

test("app and page use one fresh browser module cache key", () => {
  assert.match(html(),/app\.js\?v=one-connected-eyedropper-mask-20261209/);
});


test("new pull-request mask commits supersede stale validation runs without cancelling production deploys", () => {
  const workflow = fs.readFileSync(new URL("../../.github/workflows/pages.yml", import.meta.url), "utf8");
  assert.match(workflow, /group:\s*\$\{\{\s*github\.event_name\s*===?\s*'pull_request'\s*&&\s*format\('public-pages-pr-/);
  assert.match(workflow, /cancel-in-progress:\s*\$\{\{\s*github\.event_name\s*===?\s*'pull_request'\s*\}\}/);
});


test("Pages HTTPS verification accepts the current versioned Mask Tool app URL", () => {
  const workflow = fs.readFileSync(new URL("../../.github/workflows/pages.yml", import.meta.url), "utf8");
  assert.ok(workflow.includes('src="[.]/app[.]js[?]v=[A-Za-z0-9._-]+"'));
  assert.doesNotMatch(workflow, /app\.js\?v=repeated-make-mask-e2e-20261209/);
});


test("compact artist layout hides advanced controls without implicit grid rows", () => {
  const page = html();
  const ruleStart = page.indexOf("body:not(.agent-mode) .chips");
  const ruleEnd = page.indexOf("}", ruleStart);
  assert.ok(ruleStart >= 0 && ruleEnd > ruleStart, "compact-only hidden-controls rule must exist");
  const hiddenRule = page.slice(ruleStart, ruleEnd);
  for (const selector of [".chips", ".fields", ".control-panel", ".file-zone", ".preview-head", ".actions"]) {
    assert.ok(hiddenRule.includes("body:not(.agent-mode) " + selector), selector + " must stay hidden in compact mode");
  }
  assert.ok(hiddenRule.includes("display:none!important"), "compact controls must be hidden with CSS");
  assert.ok(page.includes('grid-template-areas:"header" "panels" "quick" "status"'), "compact grid must contain only its visible rows");
});

test("exported Spine JSON points packed attachments at their resolved atlas region", () => {
  const source = app();
  const start = source.indexOf("function normalizeWildcardTexturePaths");
  const end = source.indexOf("function colorRulesForChoice", start);
  const normalizer = source.slice(start, end);
  assert.ok(normalizer.includes("findAtlasRegion(state.atlases,choice)"));
  assert.ok(normalizer.includes("region.path=asset.region?.name||basename(asset.file.name)"));
  assert.ok(normalizer.includes("if(!hasWildcard&&!atlasMatch)continue"));
});

test("production PNG/native smoke does not rely on the retired selection-tree UI", () => {
  const workflow = fs.readFileSync(new URL("../../.github/workflows/pages.yml", import.meta.url), "utf8");
  const start = workflow.indexOf("console.log('MASK_TOOL_NATIVE_BROWSER_HANDOFF_PASS');");
  const end = workflow.indexOf("console.log('MASK_TOOL_BROWSER_E2E_PASS'", start);
  assert.ok(start >= 0 && end > start, "native handoff smoke boundaries must exist");
  const tail = workflow.slice(start, end);
  assert.doesNotMatch(tail, /#selection-tree|data-tree-type|ONE SLOT MASKS/,
    "production smoke must not require the removed manual hierarchy/per-slot interface");
  assert.ok(workflow.includes("console.log('MASK_TOOL_BROWSER_E2E_PASS'"),
    "production smoke must retain a success marker after PNG/native handoff checks");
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
  assert.match(app, /event\.data\.type===["']ready["'][\s\S]*?connectEditor\(true\)/,
    "the installed extension must reconnect and import without a second manual connection step");
  assert.match(html, /id=["']bridge-install-instructions["']/);
});
