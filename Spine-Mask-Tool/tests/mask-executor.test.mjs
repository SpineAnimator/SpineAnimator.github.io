import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('../core.js', import.meta.url), 'utf8');
const { imageMask, availableRegions, exportJson, exportLocalEditorMask, exportLocalEditorMultiMask, normalizeSpineImagePath, getUnambiguousRegionIndex, applyColorSelection } = await import(
  'data:text/javascript;base64,' + Buffer.from(source).toString('base64')
);

test('normalizes absolute Spine texture paths for portable project ZIPs without mutating source JSON', () => {
  const original = {
    skeleton: { spine: '4.3.26', images: '/Users/imac/Data/Animation/DS/sym_crown/images/' },
    bones: [{ name: 'root' }],
    slots: [{ name: 'wild_txt', bone: 'root', attachment: 'wild_txt' }],
    skins: { default: { wild_txt: { wild_txt: { type: 'region', path: 'wild_txt' } } } }
  };
  const before = JSON.stringify(original);
  const portable = normalizeSpineImagePath(original);
  assert.equal(portable.skeleton.images, './images/');
  assert.equal(JSON.stringify(original), before, 'source skeleton was mutated');
  assert.notEqual(portable, original);
});

test('exports a single selected wild_txt slot from a legacy Spine skin dictionary', () => {
  const skeleton = {
    skeleton: { spine: '4.3.26', images: '/Users/artist/project/images/' },
    bones: [{ name: 'root' }, { name: 'sym_wild', parent: 'root', y: -4.27 }],
    slots: [{ name: 'wild_txt', bone: 'sym_wild', attachment: 'wild_txt' }],
    skins: {
      default: {
        wild_txt: {
          wild_txt: { type: 'region', path: 'wild_txt', x: 0, y: -59.331,
            width: 182, height: 66, scaleX: 1, scaleY: 1.001592 }
        }
      }
    },
    animations: { idle: {} }
  };
  const target = availableRegions(skeleton).find(item =>
    item.slot === 'wild_txt' && item.attachment === 'wild_txt');
  assert.ok(target, 'legacy skin dictionary did not expose wild_txt');
  const points = [[0, 0], [182, 0], [182, 66], [0, 66]];
  const output = exportLocalEditorMask(skeleton, target, points, 182, 66);
  assert.equal(output.json.skeleton.images, './images/');
  assert.equal(output.clippingSlot, 'auto_mask_wild_txt');
  assert.equal(output.targetSlot, 'wild_txt');
  assert.equal(output.json.slots[0].name, 'auto_mask_wild_txt');
  assert.equal(output.json.slots[0].bone, 'sym_wild');
  assert.equal(output.json.slots[0].attachment, 'clip');
  assert.equal(output.json.slots[1].name, 'wild_txt');
  assert.equal(output.json.skins.default.auto_mask_wild_txt.clip.type, 'clipping');
  assert.equal(output.json.skins.default.auto_mask_wild_txt.clip.end, 'wild_txt');
  assert.equal(output.json.skins.default.auto_mask_wild_txt.clip.vertexCount, 4);
  assert.ok(output.json.animations.idle, 'animation was not preserved');
  assert.equal(skeleton.slots.length, 1, 'source skeleton was mutated');
});

test('exports a selected wild_txt slot from a legacy Spine skin dictionary', () => {
  const skeleton = {
    skeleton: { spine: '4.3.26', images: '/Users/artist/project/images/' },
    bones: [{ name: 'root' }, { name: 'sym_wild', parent: 'root', y: -4.27 }],
    slots: [{ name: 'wild_txt', bone: 'sym_wild', attachment: 'wild_txt' }],
    skins: {
      default: {
        wild_txt: {
          wild_txt: { type: 'region', path: 'wild_txt', x: 0, y: -59.331,
            width: 182, height: 66, scaleX: 1, scaleY: 1.001592 }
        }
      }
    },
    animations: { idle: {} }
  };
  const target = availableRegions(skeleton).find(item =>
    item.slot === 'wild_txt' && item.attachment === 'wild_txt');
  assert.ok(target, 'legacy skin dictionary did not expose wild_txt');
  const points = [[-91, -92], [91, -92], [91, -26], [-91, -26]];
  const output = exportLocalEditorMultiMask(
    skeleton, ['wild_txt'], points, 'sym_wild', 'wild_txt', 'wild_txt', null
  );
  assert.equal(output.json.skeleton.images, './images/');
  assert.equal(output.clippingSlot, 'auto_mask_multi');
  assert.equal(output.json.slots[0].name, 'auto_mask_multi');
  assert.equal(output.json.slots[0].bone, 'sym_wild');
  assert.equal(output.json.slots[0].attachment, 'clip');
  assert.equal(output.json.slots[1].name, 'wild_txt');
  assert.equal(output.json.skins.default.auto_mask_multi.clip.type, 'clipping');
  assert.equal(output.json.skins.default.auto_mask_multi.clip.end, 'wild_txt');
  assert.equal(output.json.skins.default.auto_mask_multi.clip.vertexCount, 4);
  assert.ok(output.json.animations.idle, 'animation was not preserved');
  assert.equal(skeleton.slots.length, 1, 'source skeleton was mutated');
});

test('builds one valid clipping polygon from disconnected artwork with counters', () => {
  const width = 112, height = 56;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const pixel = (x, y) => { rgba[(y * width + x) * 4 + 3] = 255; };

  for (let y = 5; y <= 49; y++) for (let x = 6; x <= 39; x++) {
    if (!((x > 14 && x < 33 && y > 11 && y < 24) ||
          (x > 14 && x < 33 && y > 30 && y < 44))) pixel(x, y);
  }
  for (let y = 7; y <= 47; y++) for (let x = 55; x <= 96; x++) {
    if (!(x > 63 && x < 89 && y > 16 && y < 39)) pixel(x, y);
  }
  for (let y = 1; y <= 3; y++) for (let x = 106; x <= 109; x++) pixel(x, y);

  const result = imageMask({ width, height, data: rgba }, { bridgeWidth: 2, minArea: 2 });
  assert.equal(result.stats.shapes, 3);
  assert.equal(result.stats.bridges, 2);
  assert.equal(result.stats.slits, 3);
  assert.equal(result.stats.mobileQualityPassed, true);
  assert.ok(result.points.length <= 240, '30-skeleton vertex budget exceeded');
  assert.ok(result.stats.totalSceneClippingVertices <= 7200, 'aggregate vertex budget exceeded');

  const skeleton = {
    skeleton: { spine: '4.3.26' },
    bones: [{ name: 'root' }],
    slots: [{ name: 'image', bone: 'root', attachment: 'image' }],
    skins: [{ name: 'default', attachments: {
      image: { image: { type: 'region', path: 'image', width, height } }
    } }],
    animations: { idle: {} }
  };
  const before = JSON.stringify(skeleton);
  const exported = exportJson(skeleton, availableRegions(skeleton)[0], result.points, width, height);
  assert.equal(JSON.stringify(skeleton), before, 'source skeleton was mutated');
  assert.equal(exported.json.slots[0].attachment, 'clip');
  assert.equal(exported.json.slots[1].name, 'image');
  assert.equal(exported.json.skins[0].attachments[exported.slot].clip.end, 'image');
  assert.equal(exported.json.skins[0].attachments[exported.slot].clip.vertexCount, result.stats.vertices);
  assert.ok(exported.json.animations.idle, 'animation was not preserved');
});

test('keeps bright faces, counters and shadow exclusions in automatic highlight mode', () => {
  const width = 118, height = 68;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const shade = (x, y, red, green, blue) => {
    const p = (y * width + x) * 4;
    rgba[p] = red; rgba[p + 1] = green; rgba[p + 2] = blue; rgba[p + 3] = 255;
  };

  for (let y = 8; y < 57; y++) for (let x = 5; x < 53; x++) shade(x, y, 86, 31, 6);
  for (let y = 12; y < 50; y++) for (let x = 9; x < 48; x++) shade(x, y, 255, 177, 18);
  for (let y = 9; y < 56; y++) for (let x = 65; x < 113; x++) shade(x, y, 93, 34, 5);
  for (let y = 14; y < 48; y++) for (let x = 69; x < 108; x++) {
    if (!(x > 81 && x < 95 && y > 23 && y < 38)) shade(x, y, 249, 190, 32);
  }

  const result = imageMask({ width, height, data: rgba }, { highlightFaces: true });
  const at = (x, y) => y * width + x;
  assert.equal(result.stats.highlightApplied, true);
  assert.equal(result.stats.mobileQualityPassed, true);
  assert.ok(result.stats.vertices <= 240);
  assert.ok(result.stats.darkLeakPercent <= 3);
  assert.ok(result.stats.missingLightPercent <= 7);
  assert.equal(result.stats.innerHolesPreserved, true);
  assert.equal(result.visibleAlpha[at(5, 9)], 0, 'dark shadow leaked into the mask');
  assert.equal(result.visibleAlpha[at(10, 15)], 255, 'bright face was removed');
  assert.equal(result.visibleAlpha[at(84, 28)], 0, 'inner counter was filled');
  assert.equal(result.visibleAlpha[at(58, 20)], 0, 'invisible routing bridge became visible');
});


test('traces a compact text-like layer with many counters and fragmented highlights', () => {
  const width = 182, height = 66;
  const data = new Uint8ClampedArray(width * height * 4);
  const paint = (x0, y0, w, h, rgba) => {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
      data.set(rgba, (y * width + x) * 4);
    }
  };

  // A connected dark text backing with transparent counters, like a compact
  // lettering attachment. The bright flecks deliberately fragment the
  // optional highlight-only pass; the alpha silhouette must remain usable.
  paint(2, 2, 178, 62, [18, 16, 14, 255]);
  for (let row = 0; row < 7; row++) for (let column = 0; column < 7; column++) {
    paint(18 + column * 24, 8 + row * 8, 3, 3, [0, 0, 0, 0]);
  }
  let flecks = 0;
  for (let row = 0; row < 7 && flecks < 151; row++) {
    for (let column = 0; column < 22 && flecks < 151; column++) {
      paint(5 + column * 8, 5 + row * 8, 2, 2, [255, 240, 190, 255]);
      flecks++;
    }
  }

  const result = imageMask({ width, height, data }, { highlightFaces: true });
  assert.ok(result.points.length >= 3, 'text layer produced no polygon');
  assert.ok(result.points.length <= 240, '30-skeleton vertex budget exceeded');
  assert.equal(result.stats.mobileQualityPassed, true);
  assert.equal(result.stats.innerHolesPreserved, true);
  assert.equal(result.visibleAlpha[9 * width + 19], 0, 'transparent counter was filled');
  assert.equal(result.visibleAlpha[3 * width + 3], 255, 'outer text silhouette was lost');
});

test('falls back to the full alpha silhouette when light-edge geometry fragments beyond the clip limit', () => {
  const width = 220, height = 160;
  const data = new Uint8ClampedArray(width * height * 4);
  const paint = (x0, y0, w, h, rgba) => {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
      data.set(rgba, (y * width + x) * 4);
    }
  };

  // The source silhouette is one opaque rectangle. The light-edge pass sees
  // 151 isolated highlights plus a separate mid-tone patch (>150 components).
  paint(10, 10, 200, 140, [30, 25, 20, 255]);
  paint(15, 15, 30, 30, [120, 100, 70, 255]);
  let dots = 0;
  for (let row = 0; row < 14 && dots < 151; row++) {
    for (let column = 0; column < 11 && dots < 151; column++) {
      paint(70 + column * 12, 30 + row * 8, 5, 5, [255, 255, 255, 255]);
      dots++;
    }
  }

  const result = imageMask({ width, height, data }, { highlightFaces: true });
  assert.equal(result.stats.highlightRequested, true);
  assert.equal(result.stats.highlightApplied, false);
  assert.equal(result.stats.highlightReason, 'geometry_fallback');
  assert.equal(result.stats.shapes, 1);
  assert.ok(result.points.length >= 3 && result.points.length <= 240);
});



test('does not discard explicit eyedropper colors when light-edge geometry fragments', () => {
  const width = 220, height = 160;
  const data = new Uint8ClampedArray(width * height * 4);
  const paint = (x0, y0, w, h, rgba) => {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
      data.set(rgba, (y * width + x) * 4);
    }
  };
  paint(10, 10, 200, 140, [30, 25, 20, 255]);
  paint(15, 15, 30, 30, [120, 100, 70, 255]);
  for (let row = 0, dots = 0; row < 14 && dots < 151; row++) {
    for (let column = 0; column < 11 && dots < 151; column++, dots++) {
      paint(70 + column * 12, 30 + row * 8, 5, 5, [255, 255, 255, 255]);
    }
  }
  assert.throws(
    () => imageMask({ width, height, data }, {
      highlightFaces: true,
      colorSelections: [{ mode: 'include', color: [255, 255, 255], tolerance: 0 }]
    }),
    /Too many disconnected shapes/,
    'the optimizer must fail closed instead of restoring colors excluded by the eyedropper'
  );
});

test('auto-selects a region only when the imported Spine project has exactly one unambiguous attachment', () => {
  assert.equal(getUnambiguousRegionIndex([]), -1);
  assert.equal(getUnambiguousRegionIndex([{ slot: 'body', attachment: 'body', path: 'body' }]), 0);
  assert.equal(getUnambiguousRegionIndex([
    { slot: 'body', attachment: 'body', path: 'body' },
    { slot: 'eyes', attachment: 'eyes', path: 'eyes' }
  ]), -1);
});


test('wires safe single-region auto-selection into the actual Make Mask selection tree', () => {
  const app = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  assert.match(app, /getUnambiguousRegionIndex\s*\}\s*from\s*["']\.\/core\.js/);
  assert.match(app, /function renderSelectionTree\s*\(\)[\s\S]*?state\.selectedChoiceIndexes\s*=\s*new Set\(\)/);
  assert.match(app, /const automaticIndex\s*=\s*getUnambiguousRegionIndex\(state\.treeChoices\)/);
  assert.match(app, /if\s*\(automaticIndex\s*>=\s*0\)\s*state\.selectedChoiceIndexes\.add\(state\.treeChoices\[automaticIndex\]\.choiceIndex\)/);
  assert.match(app, /if\s*\(automaticIndex\s*>=\s*0\)[\s\S]*?syncTreeChecks\(\);\s*updateMakeButton\(\)/);
  assert.match(app, /if\s*\(state\.json\s*&&\s*!state\.selectedChoiceIndexes\.size\)[\s\S]*?Select an object/);
});


test('adds eyedropper colors to the mask selection without changing the source mask', () => {
  const base = new Uint8Array([1, 1, 1, 1]);
  const rgba = new Uint8ClampedArray([
    220, 20, 20, 255,  // red
    20, 20, 220, 255,  // blue
    220, 220, 20, 255, // yellow
    225, 22, 22, 255   // near red
  ]);
  const result = applyColorSelection(base, { width: 4, height: 1, data: rgba }, [
    { mode: 'include', color: [220, 20, 20], tolerance: 8 }
  ]);
  assert.deepEqual([...result], [1, 0, 0, 1]);
  assert.deepEqual([...base], [1, 1, 1, 1], 'selection must not mutate the base alpha mask');
});

test('Alt/Option eyedropper exclusions subtract a picked color from the active mask', () => {
  const base = new Uint8Array([1, 1, 1, 1]);
  const rgba = new Uint8ClampedArray([
    220, 20, 20, 255,
    20, 20, 220, 255,
    220, 220, 20, 255,
    225, 22, 22, 255
  ]);
  const result = applyColorSelection(base, { width: 4, height: 1, data: rgba }, [
    { mode: 'include', color: [220, 20, 20], tolerance: 8 },
    { mode: 'exclude', color: [220, 20, 20], tolerance: 8 }
  ]);
  assert.deepEqual([...result], [0, 0, 0, 0],
    'an exclusion must win over an overlapping inclusion');
});

test('Alt/Option exclusions work against the default mask even without include samples', () => {
  const base = new Uint8Array([1, 1, 1, 1]);
  const rgba = new Uint8ClampedArray([
    220, 20, 20, 255,
    20, 20, 220, 255,
    220, 220, 20, 255,
    225, 22, 22, 255
  ]);
  const result = applyColorSelection(base, { width: 4, height: 1, data: rgba }, [
    { mode: 'exclude', color: [20, 20, 220], tolerance: 8 }
  ]);
  assert.deepEqual([...result], [1, 0, 1, 1]);
});

test('multiple eyedropper inclusions union while exclusions take precedence', () => {
  const base = new Uint8Array([1, 1, 1, 1]);
  const rgba = new Uint8ClampedArray([
    220, 20, 20, 255,
    20, 20, 220, 255,
    220, 220, 20, 255,
    225, 22, 22, 255
  ]);
  const result = applyColorSelection(base, { width: 4, height: 1, data: rgba }, [
    { mode: 'include', color: [220, 20, 20], tolerance: 8 },
    { mode: 'include', color: [20, 20, 220], tolerance: 8 },
    { mode: 'exclude', color: [225, 22, 22], tolerance: 8 }
  ]);
  assert.deepEqual([...result], [0, 1, 0, 0]);
});


test('applies eyedropper color rules before tracing one clipping contour', () => {
  const width = 48, height = 24;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 4; y < 20; y++) for (let x = 4; x < 44; x++) {
    const p = (y * width + x) * 4;
    data[p] = x < 24 ? 220 : 20;
    data[p + 1] = 20;
    data[p + 2] = x < 24 ? 20 : 220;
    data[p + 3] = 255;
  }
  const result = imageMask({ width, height, data }, { colorSelections: [
    { mode: 'include', color: [220, 20, 20], tolerance: 4 },
    { mode: 'include', color: [20, 20, 220], tolerance: 4 },
    { mode: 'exclude', color: [220, 20, 20], tolerance: 4 }
  ] });
  const at = (x, y) => result.visibleAlpha[(y * width) + x];
  assert.equal(at(10, 10), 0, 'Alt/Option-picked red must be subtracted');
  assert.equal(at(34, 10), 255, 'included blue remains selected');
  assert.equal(result.stats.mobileQualityPassed, true);
});