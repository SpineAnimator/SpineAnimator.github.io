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

test("the Make Mask UI wires the safe default and explains empty selection", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(app, /import\s*\{[^}]*getUnambiguousRegionIndex[^}]*\}\s*from\s*["']\.\/core\.js(?:\?v=[^"']+)?["']/);
  assert.match(app, /function renderSelectionTree\s*\(\)[\s\S]*?state\.selectedChoiceIndexes\s*=\s*new Set\(\)/);
  assert.match(app, /const automaticIndex\s*=\s*getUnambiguousRegionIndex\(state\.treeChoices\)/);
  assert.match(app, /if\s*\(automaticIndex\s*>=\s*0\)\s*state\.selectedChoiceIndexes\.add\(state\.treeChoices\[automaticIndex\]\.choiceIndex\)/);
  assert.match(app, /if\s*\(automaticIndex\s*>=\s*0\)[\s\S]*?syncTreeChecks\(\);\s*renderScenePreview\(\);renderColorSelections\(\);updateMakeButton\(\)/);
  assert.match(app, /if\s*\(state\.json\s*&&\s*!state\.selectedChoiceIndexes\.size(?:\s*&&\s*!state\.colorSelections\.length)?\)[\s\S]*?Select an object/);
});

test("saved .spine import uses the local Bridge to read the project and referenced textures", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(app, /await connectEditor\(false,true\)/);
  assert.match(app, /requestBridge\(choose\?"choose_project":"open_project"/);
  assert.match(app, /The local Spine Bridge did not return the selected project and its textures/);
  assert.doesNotMatch(app, /convertSpineProjectOnServer\(imported,spineFiles\[0\]\)/);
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
  assert.match(app, /parseSpineAtlas,\s*findAtlasRegion(?:,\s*[A-Za-z_$][\w$]*)*\s*\}\s*from\s*["']\.\/core\.js\?v=full-scene-local-bridge-roundtrip-20261211/);
  assert.match(app, /parseSpineAtlas\(await file\.text\(\)\)/);
  assert.match(app, /findAtlasRegion\(state\.atlases,\s*c\)/);
  assert.match(app, /context\.rotate\(rotation === 90 \? -Math\.PI \/ 2/);
  assert.match(app, /Atlas region .* page texture .* is not imported/);
  assert.match(app, /sourceForChoice\(selected\)/);
});


test("lists region, mesh, linked mesh and weighted mesh attachments across every skin", async () => {
  const core = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
  const json = {
    slots: [{name:"body"},{name:"face"}],
    skins: [
      {name:"default",attachments:{
        body:{
          body:{type:"region",path:"body"},
          armor:{type:"mesh",path:"armor",uvs:[0,0,1,0,1,1],triangles:[0,1,2],vertices:[0,0,10,0,10,10]}
        }
      }},
      {name:"alternate",attachments:{
        face:{
          face_mesh:{type:"linkedmesh",parent:"face_base"},
          face_base:{type:"mesh",path:"face_base",uvs:[0,0,1,0,1,1],triangles:[0,1,2],vertices:[0,0,10,0,10,10]},
          hitbox:{type:"boundingbox",vertexCount:4,vertices:[0,0,10,0,10,10,0,10]},
          guide:{type:"path",closed:false,constantSpeed:true,vertices:[0,0,10,10]},
          mask:{type:"clipping",end:"face"},
          weighted:{type:"weightedmesh",path:"weighted",uvs:[0,0,1,0,1,1],triangles:[0,1,2],vertices:[1,0,0,1,1,0,0,1,1,0,0,1]}
        }
      }}
    ]
  };
  const choices = core.availableRegions(json);
  assert.deepEqual(choices.map(x => [x.skin,x.slot,x.attachment,x.type]), [
    ["default","body","body","region"],
    ["default","body","armor","mesh"],
    ["alternate","face","face_mesh","linkedmesh"],
    ["alternate","face","face_base","mesh"],
    ["alternate","face","hitbox","boundingbox"],
    ["alternate","face","guide","path"],
    ["alternate","face","mask","clipping"],
    ["alternate","face","weighted","weightedmesh"]
  ]);
  assert.equal(choices.find(x=>x.attachment==="face_mesh").path,"face_base");
  assert.equal(choices.find(x=>x.attachment==="face_mesh").maskable,true);
  assert.equal(choices.find(x=>x.attachment==="weighted").maskable,true);
  assert.equal(choices.find(x=>x.attachment==="hitbox").maskable,false);
  assert.equal(choices.find(x=>x.attachment==="guide").maskable,false);
  assert.equal(choices.find(x=>x.attachment==="mask").maskable,false);
});


test("selection tree keeps slots whose bone reference is missing or unreachable", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(app, /const renderedSlots\s*=\s*new Set\(\)/);
  assert.match(app, /renderedSlots\.add\(slot\.name\)/);
  assert.match(app, /slots\.filter\(slot\s*=>\s*!renderedSlots\.has\(slot\.name\)\)/);
  assert.match(app, /Unassigned \/ missing bone/);
});

test("Spine 4.3 linked meshes resolve source, source slot, skin, and inherited mesh geometry", async () => {
  const core = await import("data:text/javascript;base64," + Buffer.from(source).toString("base64"));
  const json = {
    slots: [{name:"body"},{name:"face"}],
    skins: [
      {name:"default",attachments:{
        body:{
          face_base:{type:"mesh",path:"textures/face-base",uvs:[0,0,1,0,1,1],
            triangles:[0,1,2],vertices:[0,0,10,0,10,10]}
        }
      }},
      {name:"alternate",attachments:{
        face:{
          face_variant:{type:"linkedmesh",source:"face_base",slot:"body",skin:"default",path:"textures/face-variant"}
        }
      }}
    ]
  };
  const choice = core.availableRegions(json).find(x => x.attachment === "face_variant");
  assert.ok(choice, "linked mesh must remain selectable");
  assert.equal(choice.path, "textures/face-variant", "linked mesh may override the source texture path");
  assert.equal(choice.sourceSlot, "body");
  assert.equal(choice.sourceSkin, "default");
  assert.equal(choice.sourceAttachment, "face_base");
  assert.deepEqual(choice.meshData.uvs, [0,0,1,0,1,1]);
  assert.deepEqual(choice.meshData.triangles, [0,1,2]);
  assert.deepEqual(choice.meshData.vertices, [0,0,10,0,10,10]);
});
