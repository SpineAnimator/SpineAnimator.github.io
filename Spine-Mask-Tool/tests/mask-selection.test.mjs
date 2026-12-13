import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const source = fs.readFileSync(new URL("../core.js", import.meta.url), "utf8");
const { getUnambiguousRegionIndex, parseSpineAtlas, findAtlasRegion, remapSelectedAtlasAttachmentPaths } = await import(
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
  assert.match(app, /import\s*\{[^}]*getUnambiguousRegionIndex[^}]*\}\s*from\s*["']\.\/core\.js(?:\?v=[^"']+)?["']/);
  assert.match(app, /function renderSelectionTree\s*\(\)[\s\S]*?state\.selectedChoiceIndexes\s*=\s*new Set\(\)/);
  assert.match(app, /const automaticIndex\s*=\s*getUnambiguousRegionIndex\(state\.treeChoices\)/);
  assert.match(app, /if\s*\(automaticIndex\s*>=\s*0\)\s*state\.selectedChoiceIndexes\.add\(state\.treeChoices\[automaticIndex\]\.choiceIndex\)/);
  assert.match(app, /if\s*\(automaticIndex\s*>=\s*0\)[\s\S]*?syncTreeChecks\(\);\s*updateMakeButton\(\)/);
  assert.match(app, /if\s*\(state\.json\s*&&\s*!state\.selectedChoiceIndexes\.size\)[\s\S]*?Select an object/);
});

test("saved .spine import uses the licensed server and skips automatic Bridge probing", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(app, /submitSpineProject\(zip,[^,]+,"native-roundtrip"\)/);
  assert.match(app, /\$\("quick-from-spine"\)\.addEventListener\("click",\s*\(\)\s*=>\s*\{\s*\$\("project-folder"\)\.click\(\)/);
  assert.match(app, /no Bridge required/i);
  assert.doesNotMatch(app, /setTimeout\(\(\)=>void connectEditor\(true\),500\)/);
});


test("parses a packed atlas page and its untrimmed region metadata", () => {
  const atlas = parseSpineAtlas(`TOTAL_WIN.png
size: 1024, 1024
format: RGBA8888
filter: Linear,Linear
repeat: none
fr
  rotate: false
  xy: 12, 34
  size: 80, 40
  orig: 80, 40
  offset: 0, 0
  index: -1
`);
  assert.equal(atlas.pages.length, 1);
  assert.equal(atlas.regions.length, 1);
  assert.equal(atlas.regions[0].name, "fr");
  assert.deepEqual([atlas.regions[0].x, atlas.regions[0].y, atlas.regions[0].width, atlas.regions[0].height], [12, 34, 80, 40]);
  assert.equal(atlas.regions[0].originalWidth, 80);
});

test("matches the nested btn_again/fr Spine path to a unique atlas region", () => {
  const parsed = parseSpineAtlas(`TOTAL_WIN.png
size: 1024, 1024
format: RGBA8888
filter: Linear,Linear
repeat: none
fr
  xy: 1, 2
  size: 8, 9
`);
  const atlas = { file: { name: "total win.atlas" }, parsed };
  const match = findAtlasRegion([atlas], {
    path: "total win/editable/btn_again/fr", attachment: "fr"
  });
  assert.equal(match.region.name, "fr");
  assert.equal(match.atlas, atlas);
});

test("prefers an exact nested path and rejects ambiguous basename-only matches", () => {
  const exact = parseSpineAtlas(`sheet.png
size: 256, 256
format: RGBA8888
filter: Linear,Linear
repeat: none
total win/editable/btn_again/fr
  xy: 1, 2
  size: 8, 9
other/fr
  xy: 20, 2
  size: 8, 9
fr
  xy: 30, 2
  size: 8, 9
`);
  assert.equal(
    findAtlasRegion([{ parsed: exact }], {
      path: "total win/editable/btn_again/fr", attachment: "fr"
    }).region.name,
    "total win/editable/btn_again/fr"
  );
  const ambiguous = parseSpineAtlas(`sheet.png
size: 256, 256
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
  assert.throws(() => findAtlasRegion([{ parsed: ambiguous }], {
    path: "total win/editable/btn_again/fr"
  }), /Ambiguous Spine atlas region/);
});

test("parses rotated and trimmed regions and legacy bounds/offsets", () => {
  const atlas = parseSpineAtlas(`sheet.png
size: 256, 256
format: RGBA8888
filter: Linear,Linear
repeat: none
rotated
  rotate: 90
  xy: 40, 50
  size: 20, 30
  orig: 34, 24
  offset: 2, 3
legacy
  bounds: 4, 5, 6, 7
  offsets: 1, 2, 10, 11
`);
  const rotated = atlas.regions[0], legacy = atlas.regions[1];
  assert.deepEqual([rotated.rotate, rotated.x, rotated.y, rotated.width, rotated.height,
    rotated.originalWidth, rotated.originalHeight, rotated.offsetX, rotated.offsetY],
    [90, 40, 50, 20, 30, 34, 24, 2, 3]);
  assert.deepEqual([legacy.x, legacy.y, legacy.width, legacy.height,
    legacy.offsetX, legacy.offsetY, legacy.originalWidth, legacy.originalHeight],
    [4, 5, 6, 7, 1, 2, 10, 11]);
});

test("Make Mask resolves selected region attachments through the imported atlas page", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(app, /parseSpineAtlas,\s*findAtlasRegion,\s*remapSelectedAtlasAttachmentPaths\s*\}\s*from\s*["']\.\/core\.js\?v=spine-mesh-hierarchy-weighted-20261213/);
  assert.match(app, /parseSpineAtlas\(await file\.text\(\)\)/);
  assert.match(app, /findAtlasRegion\(state\.atlases,\s*c\)/);
  assert.match(app, /context\.rotate\(rotation === 90 \? -Math\.PI \/ 2/);
  assert.match(app, /Atlas region .* page texture .* is not imported/);
  assert.match(app, /sourceForChoice\(selected\)/);
  assert.match(app, /remapSelectedAtlasAttachmentPaths\(state\.json,entries\.map\(entry=>entry\.choice\),state\.atlases\)/);
});

test("rewrites selected nested Spine attachment paths to the exact matched atlas region name", () => {
  const parsed = parseSpineAtlas(`TOTAL_WIN.png
size: 48, 48
format: RGBA8888
filter: Linear,Linear
repeat: none
fr
  rotate: false
  xy: 0, 0
  size: 48, 48
`);
  const atlases = [{ file: { name: "total win.atlas" }, parsed }];
  const original = {
    skeleton: { spine: "4.3.26" },
    slots: [{ name: "btn_again", bone: "root", attachment: "fr" }],
    skins: [{ name: "default", attachments: {
      btn_again: { fr: { type: "region", path: "total win/editable/btn_again/fr" } }
    } }]
  };
  const result = remapSelectedAtlasAttachmentPaths(original, [{
    skin: "default", slot: "btn_again", attachment: "fr",
    path: "total win/editable/btn_again/fr"
  }], atlases);
  assert.equal(result.skins[0].attachments.btn_again.fr.path, "fr");
  assert.equal(original.skins[0].attachments.btn_again.fr.path, "total win/editable/btn_again/fr",
    "source JSON must remain unchanged");
});

test("preserves imported atlas metadata in the exported Spine ZIP", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(app, /for\s*\(const atlas of state\.atlases\)[\s\S]*?safeImagePath\(atlas\.file\)[\s\S]*?atlas\.file\.arrayBuffer\(\)[\s\S]*?output\.push\(\[path,buffer\]\)/);
});

test("published page references the current hierarchy-driven app bundle", () => {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /app\.js\?v=spine-mesh-hierarchy-weighted-20261213/);
  assert.match(html, /id="selection-tree"/);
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
