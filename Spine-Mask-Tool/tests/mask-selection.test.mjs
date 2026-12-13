import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const source = fs.readFileSync(new URL("../core.js", import.meta.url), "utf8");
const { getUnambiguousRegionIndex, validateBoneHierarchy, parseSpineAtlas, findAtlasRegion } = await import(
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
  assert.match(app, /parseSpineAtlas,\s*findAtlasRegion\s*\}\s*from\s*["']\.\/core\.js\?v=bone-hierarchy-validation-20261213/);
  assert.match(app, /parseSpineAtlas\(await file\.text\(\)\)/);
  assert.match(app, /findAtlasRegion\(state\.atlases,\s*c\)/);
  assert.match(app, /context\.rotate\(rotation === 90 \? -Math\.PI \/ 2/);
  assert.match(app, /Atlas region .* page texture .* is not imported/);
  assert.match(app, /sourceForChoice\(selected\)/);
});


test("rejects an empty or missing bone hierarchy", () => {
  assert.deepEqual(validateBoneHierarchy({ bones: [] }).valid, false);
  assert.match(validateBoneHierarchy({ bones: [] }).errors.join(" "), /no bones/i);
  assert.equal(validateBoneHierarchy({}).valid, false);
});

test("accepts a valid hierarchy with one or multiple roots", () => {
  const result = validateBoneHierarchy({ bones: [
    { name: "root" },
    { name: "body", parent: "root" },
    { name: "weapon" }
  ] });
  assert.equal(result.valid, true);
  assert.deepEqual(result.roots, ["root", "weapon"]);
  assert.deepEqual(result.errors, []);
});

test("rejects duplicate names and references to missing parents", () => {
  const duplicate = validateBoneHierarchy({ bones: [
    { name: "root" }, { name: "root" }
  ] });
  assert.equal(duplicate.valid, false);
  assert.match(duplicate.errors.join(" "), /duplicate/i);

  const orphan = validateBoneHierarchy({ bones: [
    { name: "arm", parent: "missing" }
  ] });
  assert.equal(orphan.valid, false);
  assert.match(orphan.errors.join(" "), /missing parent/i);
});

test("rejects self-parenting and multi-bone parent cycles", () => {
  const self = validateBoneHierarchy({ bones: [
    { name: "root", parent: "root" }
  ] });
  assert.equal(self.valid, false);
  assert.match(self.errors.join(" "), /cycle|itself/i);

  const cycle = validateBoneHierarchy({ bones: [
    { name: "a", parent: "b" },
    { name: "b", parent: "a" }
  ] });
  assert.equal(cycle.valid, false);
  assert.match(cycle.errors.join(" "), /cycle/i);
});

test("the UI explains invalid hierarchy and disables mask generation", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(app, /validateBoneHierarchy\(state\.json\)/);
  assert.match(app, /Invalid bone hierarchy/);
  assert.match(app, /state\.json[\s\S]{0,80}!hierarchy\.valid/);
});
