import test from "node:test";
import assert from "node:assert/strict";
import { exportLocalEditorMultiMask } from "../core.js";

test("multi-mask export replaces all previous tool-generated clipping masks", () => {
  const original = {
    bones: [{ name: "root" }],
    slots: [
      { name: "auto_mask_old_1", bone: "root", attachment: "clip" },
      { name: "selectedA", bone: "root", attachment: "artA" },
      { name: "auto_mask_old_2", bone: "root", attachment: "clip" },
      { name: "selectedB", bone: "root", attachment: "artB" }
    ],
    skins: [{
      name: "default",
      attachments: {
        auto_mask_old_1: { clip: { type: "clipping", end: "selectedA", vertexCount: 3, vertices: [0,0,10,0,0,10] } },
        selectedA: { artA: { type: "region", path: "a" } },
        auto_mask_old_2: { clip: { type: "clipping", end: "selectedB", vertexCount: 3, vertices: [0,0,10,0,0,10] } },
        selectedB: { artB: { type: "region", path: "b" } }
      }
    }]
  };

  const result = exportLocalEditorMultiMask(
    original, ["selectedA", "selectedB"],
    [[0,0], [10,0], [0,10]], "root", "selectedA", "selectedB"
  );

  const generated = result.json.slots.filter(slot => slot.name.startsWith("auto_mask_"));
  assert.equal(generated.length, 1);
  assert.equal(generated[0].name, result.clippingSlot);
  assert.deepEqual(result.json.slots.map(slot => slot.name), [
    result.clippingSlot, "selectedA", "selectedB"
  ]);
  const attachments = result.json.skins[0].attachments;
  assert.equal(attachments.auto_mask_old_1, undefined);
  assert.equal(attachments.auto_mask_old_2, undefined);
  assert.equal(attachments[result.clippingSlot].clip.type, "clipping");
  assert.ok(attachments.selectedA.artA);
  assert.ok(attachments.selectedB.artB);
});
