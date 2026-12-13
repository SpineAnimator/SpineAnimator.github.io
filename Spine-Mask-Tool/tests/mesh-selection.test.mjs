import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const source = fs.readFileSync(new URL("../core.js", import.meta.url), "utf8");
const { availableRegions, resolveMeshGeometry, getUnambiguousRegionIndex, exportLocalEditorMultiMask } = await import(
  "data:text/javascript;base64," + Buffer.from(source).toString("base64")
);

const project = {
  bones: [{ name: "root" }, { name: "left", parent: "root" }, { name: "right", parent: "root" }],
  slots: [{ name: "body", bone: "left", attachment: "body" }],
  skins: [
    { name: "default", attachments: { body: {
      region: { type: "region", path: "region.png", width: 10, height: 10 },
      mesh: {
        type: "mesh", path: "mesh.png",
        uvs: [0, 0, 1, 0, 1, 1, 0, 1],
        triangles: [0, 1, 2, 2, 3, 0],
        vertices: [-5, -5, 5, -5, 5, 5, -5, 5]
      },
      linked: { type: "linkedmesh", parent: "mesh", path: "linked.png" }
    } } }
  ]
};

test("attachment picker exposes Region, Mesh and Linked Mesh without hiding layers", () => {
  const choices = availableRegions(project);
  assert.deepEqual(choices.map(choice => choice.type), ["region", "mesh", "linkedmesh"]);
  assert.deepEqual(choices.map(choice => choice.attachment), ["region", "mesh", "linked"]);
  assert.equal(getUnambiguousRegionIndex(choices.filter(choice => choice.type === "mesh")), -1, "Mesh must never be silently auto-selected as a Region");
});

test("mesh geometry resolves UVs, triangles and unweighted vertices", () => {
  const choice = availableRegions(project).find(item => item.attachment === "mesh");
  const mesh = resolveMeshGeometry(project, choice);
  assert.equal(mesh.path, "mesh.png");
  assert.deepEqual(mesh.uvs, [0, 0, 1, 0, 1, 1, 0, 1]);
  assert.deepEqual(mesh.triangles, [0, 1, 2, 2, 3, 0]);
  assert.deepEqual(mesh.vertices, [
    { influences: [{ boneIndex: 1, x: -5, y: -5, weight: 1 }] },
    { influences: [{ boneIndex: 1, x: 5, y: -5, weight: 1 }] },
    { influences: [{ boneIndex: 1, x: 5, y: 5, weight: 1 }] },
    { influences: [{ boneIndex: 1, x: -5, y: 5, weight: 1 }] }
  ]);
});

test("linked mesh resolves parent geometry but keeps its own texture path", () => {
  const choice = availableRegions(project).find(item => item.attachment === "linked");
  const mesh = resolveMeshGeometry(project, choice);
  assert.equal(mesh.path, "linked.png");
  assert.deepEqual(mesh.triangles, [0, 1, 2, 2, 3, 0]);
});

test("weighted mesh vertices preserve each vertex influence list", () => {
  const weightedProject = structuredClone(project);
  const attachment = weightedProject.skins[0].attachments.body.mesh;
  attachment.vertices = [
    1, 1, -5, -5, 1,
    2, 1, 5, -5, 0.25, 2, 5, -5, 0.75,
    1, 2, 5, 5, 1,
    1, 2, -5, 5, 1
  ];
  const choice = availableRegions(weightedProject).find(item => item.attachment === "mesh");
  const mesh = resolveMeshGeometry(weightedProject, choice);
  assert.equal(mesh.vertices.length, 4);
  assert.deepEqual(mesh.vertices[1].influences, [
    { boneIndex: 1, x: 5, y: -5, weight: 0.25 },
    { boneIndex: 2, x: 5, y: -5, weight: 0.75 }
  ]);
});

test("malformed mesh geometry fails closed instead of producing a rectangular mask", () => {
  const malformed = structuredClone(project);
  malformed.skins[0].attachments.body.mesh.triangles = [0, 1, 99];
  const choice = availableRegions(malformed).find(item => item.attachment === "mesh");
  assert.throws(() => resolveMeshGeometry(malformed, choice), /triangle.*index|mesh.*index/i);
});

test("the picker rasterizes Mesh by UV triangles and preserves deform weights", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.ok(app.includes("resolveMeshGeometry"));
  assert.ok(app.includes("drawTexturedMeshTriangle"));
  assert.ok(app.includes("interpolateMeshInfluences"));
  assert.ok(app.includes("meshTriangles"));
  assert.ok(app.includes('entry.choice.type==="region"?"":" ["+entry.choice.type+"]"'));
  assert.ok(app.includes('attachment.name+kind+" ("+(entry.choice.skin||"default")+")"'));
});
test("same-named attachments in separate skins remain separate selectable choices", () => {
  const multiSkin = structuredClone(project);
  multiSkin.skins.push({
    name: "alternate",
    attachments: { body: {
      region: { type: "region", path: "alternate-region.png", width: 10, height: 10 }
    } }
  });
  const choices = availableRegions(multiSkin);
  assert.equal(choices.filter(choice => choice.attachment === "region").length, 2);
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.ok(app.includes('k=c.skin+"|"+c.slot+"|"+c.attachment+"|"+c.path'));
});

test("linked mesh resolves a parent attachment from its declared skin", () => {
  const crossSkin = structuredClone(project);
  crossSkin.skins.push({
    name: "base-mesh",
    attachments: { body: {
      source: {
        type: "mesh", path: "source.png",
        uvs: [0, 0, 1, 0, 1, 1],
        triangles: [0, 1, 2],
        vertices: [0, 0, 5, 0, 0, 5]
      }
    } }
  });
  crossSkin.skins[0].attachments.body.linked.skin = "base-mesh";
  crossSkin.skins[0].attachments.body.linked.parent = "source";
  const choice = availableRegions(crossSkin).find(item => item.attachment === "linked");
  const mesh = resolveMeshGeometry(crossSkin, choice);
  assert.equal(mesh.path, "linked.png");
  assert.deepEqual(mesh.triangles, [0, 1, 2]);
});

test("weighted mesh rejects non-normalized bone weights", () => {
  const malformed = structuredClone(project);
  malformed.skins[0].attachments.body.mesh.vertices = [
    1, 1, -5, -5, 0.5,
    1, 1, 5, -5, 1,
    1, 1, 5, 5, 1,
    1, 1, -5, 5, 1
  ];
  const choice = availableRegions(malformed).find(item => item.attachment === "mesh");
  assert.throws(() => resolveMeshGeometry(malformed, choice), /weights must sum to 1/i);
});

test("weighted clipping export serializes each vertex influence list in stable bone-index order", () => {
  const skeleton = {
    skeleton: { spine: "4.3.26" },
    bones: [{ name: "root" }, { name: "left", parent: "root" }, { name: "right", parent: "root" }],
    slots: [{ name: "body", bone: "root", attachment: "body" }],
    skins: [{ name: "default", attachments: { body: { body: { type: "region", path: "body" } } } }]
  };
  const weighted = [
    { influences: [
      { boneIndex: 2, x: 20, y: 0, weight: 0.6 },
      { boneIndex: 1, x: 10, y: 0, weight: 0.4 }
    ] },
    { influences: [
      { boneIndex: 1, x: 0, y: 10, weight: 0.4 },
      { boneIndex: 2, x: 0, y: 20, weight: 0.6 }
    ] },
    { influences: [
      { boneIndex: 2, x: 20, y: 20, weight: 0.8 },
      { boneIndex: 1, x: 10, y: 10, weight: 0.2 }
    ] }
  ];
  const result = exportLocalEditorMultiMask(
    skeleton, ["body"], [[0,0],[10,0],[0,10]], "root", "body", "body", weighted
  );
  const values = result.json.skins[0].attachments.auto_mask_multi.clip.vertices;
  let cursor = 0;
  for (let vertex = 0; vertex < 3; vertex++) {
    const count = values[cursor++];
    const indices = [];
    for (let influence = 0; influence < count; influence++) {
      indices.push(values[cursor]);
      cursor += 4;
    }
    assert.deepEqual(indices, [...indices].sort((a, b) => a - b),
      `vertex ${vertex} influence bone indices must be serialized in ascending order`);
  }
  assert.equal(cursor, values.length);
});

test("weighted clipping export preserves more than four valid bone influences", () => {
  const bones = [{ name: "root" }, ...Array.from({ length: 5 }, (_, i) => ({ name: "bone" + i, parent: "root" }))];
  const skeleton = {
    skeleton: { spine: "4.3.26" },
    bones,
    slots: [{ name: "body", bone: "bone0", attachment: "body" }],
    skins: [{ name: "default", attachments: { body: {
      body: { type: "region", path: "body" }
    } } }]
  };
  const influence = { influences: bones.slice(1).map((bone, i) => ({
    boneIndex: i + 1, x: i, y: i + 1, weight: 0.2
  })) };
  const result = exportLocalEditorMultiMask(
    skeleton, ["body"], [[0,0],[10,0],[0,10]], "root", "body", "body",
    [influence, influence, influence]
  );
  const clip = result.json.skins[0].attachments.auto_mask_multi.clip;
  assert.equal(clip.vertices[0], 5);
  assert.equal(clip.vertexCount, 3);
});
