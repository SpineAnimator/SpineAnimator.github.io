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

test("mask creation and Spine opening require a button-authorized Agent API action", () => {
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
    "the Agent API must reject generation unless the button has authorized it");
  assert.match(app, /\$\("do-all"\)\.addEventListener\("click",\s*\(\)\s*=>\s*void invokeMakeMaskFromButton\(\)\)/,
    "the Make Mask button must authorize and delegate through the Agent API");
  assert.match(app, /\$\("generate"\)\.addEventListener\("click",\s*\(\)\s*=>\s*void invokeMakeMaskFromButton\(\)\)/,
    "the Agent Generate mask button must use the same authorized workflow");
  assert.match(app, /async function invokeMakeMaskFromButton\(\)[\s\S]*?explicitMakeMaskAction=true[\s\S]*?SpineMaskAgentControl\.makeMask\(\)/,
    "only the explicit user button may create the one-shot Agent API authorization");
  assert.match(app, /const button = document\.body\.classList\.contains\("agent-mode"\) \? \$\("generate"\) : \$\("do-all"\)/,
    "the shared workflow must report progress on the active mode's button");
  assert.match(app, /generate:async\(\)=>\{\s*if\(!explicitMakeMaskAction\)/,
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