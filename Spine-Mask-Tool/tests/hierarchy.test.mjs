import test from "node:test";
import assert from "node:assert/strict";
import { buildSpineHierarchy } from "../core.js";

test("lists every bone and slot, including slots with no attachments", () => {
  const tree = buildSpineHierarchy({
    bones: [{ name: "root" }, { name: "arm", parent: "root" }],
    slots: [{ name: "body", bone: "root" }, { name: "hand", bone: "arm" }],
    skins: [{ name: "default", attachments: { body: { torso: { type: "region" } } } }]
  });
  assert.deepEqual(tree.bones.map(b => b.name), ["root", "arm"]);
  assert.deepEqual(tree.bones[0].slots.map(s => s.name), ["body"]);
  assert.deepEqual(tree.bones[1].slots[0].attachments, []);
});

test("lists region, mesh and other real attachment types from 4.3 skin arrays", () => {
  const tree = buildSpineHierarchy({
    bones: [{ name: "root" }],
    slots: [{ name: "art", bone: "root" }],
    skins: [{ name: "default", attachments: { art: {
      portrait: { type: "region" },
      deformable: { type: "mesh", vertices: [0, 0, 1, 1] },
      hitbox: { type: "boundingbox" }
    } } }]
  });
  assert.deepEqual(tree.bones[0].slots[0].attachments.map(a => [a.name, a.type]), [
    ["portrait", "region"], ["deformable", "mesh"], ["hitbox", "boundingbox"]
  ]);
});

test("supports legacy object-form skins and reports slots with missing bones", () => {
  const tree = buildSpineHierarchy({
    bones: [{ name: "root" }],
    slots: [{ name: "orphan", bone: "deleted-bone" }],
    skins: { default: { orphan: { oldArt: {} } } }
  });
  assert.equal(tree.orphanSlots[0].name, "orphan");
  assert.equal(tree.orphanSlots[0].attachments[0].type, "region");
});
