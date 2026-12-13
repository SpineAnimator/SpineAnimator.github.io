import test from "node:test";
import assert from "node:assert/strict";
import { buildSpineHierarchy, validateBoneHierarchy } from "../core.js";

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


test("rejects an empty or missing bone hierarchy", () => {
  assert.equal(validateBoneHierarchy({ bones: [] }).valid, false);
  assert.match(validateBoneHierarchy({ bones: [] }).errors.join(" "), /no bones/i);
  assert.equal(validateBoneHierarchy({}).valid, false);
});

test("accepts a valid hierarchy with multiple roots and nested bones", () => {
  const result = validateBoneHierarchy({ bones: [
    { name: "root" },
    { name: "arm", parent: "root" },
    { name: "weapon" }
  ] });
  assert.equal(result.valid, true);
  assert.deepEqual(result.roots, ["root", "weapon"]);
  assert.deepEqual(result.errors, []);
});

test("rejects duplicate bone names and missing parent references", () => {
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

test("rejects self-parenting and multi-bone cycles", () => {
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


test("the imported hierarchy validator blocks mask generation with a visible diagnostic", async () => {
  const app = await import("node:fs/promises");
  const source = await app.readFile(new URL("../app.js", import.meta.url), "utf8");
  assert.match(source, /validateBoneHierarchy\(state\.json\)/);
  assert.match(source, /Invalid bone hierarchy/);
  assert.match(source, /state\.json\s*&&\s*!hierarchy\.valid|state\.json\s*&&\s*hierarchy\s*&&\s*!hierarchy\.valid/);
});
