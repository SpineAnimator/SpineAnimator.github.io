import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('../core.js', import.meta.url), 'utf8');
const { imageMask, availableRegions, exportJson, exportLocalEditorMask, exportLocalEditorMultiMask, exportLocalEditorSlotMasks, normalizeSpineImagePath, safeSlit, getUnambiguousRegionIndex, applyColorSelection, findSpineTextureIndex, parseSpineAtlas, findSpineAtlasRegion } = await import(
  'data:text/javascript;base64,' + Buffer.from(source).toString('base64')
);

test('parses Spine atlas pages and folder-qualified regions', () => {
  const atlas = `TOTAL_WIN.png
size: 1024, 1024
format: RGBA8888
filter: Linear,Linear
repeat: none

total win/editable/btn_again/fr
  rotate: false
  xy: 120, 240
  size: 64, 32
  orig: 80, 48
  offset: 8, 6
  index: -1

TOTAL_WIN_1.png
size: 512, 512
format: RGBA8888
filter: Linear,Linear
repeat: none

bgbb
  rotate: 90
  xy: 2, 4
  size: 30, 60
  orig: 60, 40
  offset: 5, 7
  index: -1
`;
  const parsed = parseSpineAtlas(atlas);
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0], {
    page: 'TOTAL_WIN.png', name: 'total win/editable/btn_again/fr',
    rotate: 0, x: 120, y: 240, width: 64, height: 32,
    originalWidth: 80, originalHeight: 48, offsetX: 8, offsetY: 6
  });
  assert.equal(parsed[1].page, 'TOTAL_WIN_1.png');
  assert.equal(parsed[1].rotate, 90);
  assert.equal(parsed[1].width, 30);
  assert.equal(parsed[1].height, 60);
});

test('matches Spine atlas regions by full path before unique leaf name', () => {
  const regions = [
    { page:'TOTAL_WIN.png', name:'total win/editable/btn_again/fr' },
    { page:'TOTAL_WIN_1.png', name:'other/fr' }
  ];
  assert.equal(findSpineAtlasRegion({path:'total win/editable/btn_again/fr',attachment:'fr'},regions), regions[0]);
  assert.equal(findSpineAtlasRegion({path:'other/fr',attachment:'fr'},regions), regions[1]);
});

test('refuses ambiguous atlas leaf names when full Spine paths do not match', () => {
  const regions = [
    { page:'TOTAL_WIN.png', name:'first/fr' },
    { page:'TOTAL_WIN_1.png', name:'second/fr' }
  ];
  assert.equal(findSpineAtlasRegion({path:'btn_again/fr',attachment:'fr'},regions), null);
});

test('resolves wildcard Spine texture paths such as fr* to one imported region image', () => {
  const files = ['body.png', 'fr_head.png', 'eyes.png'];
  assert.equal(findSpineTextureIndex({ path: 'images/fr*', attachment: 'fr*' }, files), 1);
});

test('prefers an exact texture filename over a broader wildcard match', () => {
  const files = ['fr.png', 'fr_head.png'];
  assert.equal(findSpineTextureIndex({ path: 'fr', attachment: 'fr*' }, files), 0);
});

test('rejects an ambiguous wildcard texture path instead of choosing the wrong artwork', () => {
  const files = ['fr_head.png', 'fr_hand.png'];
  assert.throws(
    () => findSpineTextureIndex({ path: 'fr*', attachment: 'fr*' }, files),
    /matches multiple imported textures/i
  );
});

test('matches texture filenames case-insensitively after normalizing folder separators', () => {
  const files = ['FR_Head.PNG'];
  assert.equal(findSpineTextureIndex({ path: 'images\\\\fr_head.png', attachment: 'fr_head' }, files), 0);
});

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

test('explicit color sampling takes precedence over automatic highlight segmentation', () => {
  const width = 128, height = 96;
  const data = new Uint8ClampedArray(width * height * 4);
  const paint = (x0, y0, w, h, rgba) => {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++)
      data.set(rgba, (y * width + x) * 4);
  };

  // A dark colored frame surrounds a bright face. The inner transparent
  // counter must remain excluded when the artist explicitly samples the frame.
  paint(5, 5, 118, 86, [34, 20, 12, 255]);
  paint(18, 18, 92, 60, [245, 225, 145, 255]);
  for (let y = 34; y < 62; y++) for (let x = 47; x < 81; x++)
    data.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 4);

  const result = imageMask({ width, height, data }, {
    highlightFaces: true,
    colorSelections: [{ mode: 'include', color: [34, 20, 12], tolerance: 0 }]
  });
  const at = (x, y) => result.visibleAlpha[y * width + x];

  assert.equal(result.stats.highlightRequested, true);
  assert.equal(result.stats.highlightApplied, false);
  assert.equal(result.stats.highlightReason, 'explicit_color_selection');
  assert.equal(at(10, 10), 255, 'the explicitly sampled dark frame must be included');
  assert.equal(at(30, 30), 0, 'the unsampled bright face must be excluded');
  assert.equal(at(60, 45), 0, 'the transparent counter must remain excluded');
  assert.equal(result.stats.mobileQualityPassed, true);
  assert.equal(result.stats.innerHolesPreserved, true);
});

test('uses a bounded size-aware optimizer for complex alpha contours while preserving holes', () => {
  const width = 560, height = 560;
  const data = new Uint8ClampedArray(width * height * 4);
  const cx = width / 2, cy = height / 2;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
    const radius = Math.hypot(dx, dy);
    const angle = Math.atan2(dy, dx);
    const edge = 215 + 2.8 * Math.sin(angle * 137) + 2.1 * Math.cos(angle * 211);
    if (radius >= 25 && radius <= edge) {
      const p = (y * width + x) * 4;
      data[p] = 178; data[p + 1] = 112; data[p + 2] = 58; data[p + 3] = 255;
    }
  }

  const result = imageMask({ width, height, data }, { highlightFaces: false, simplify: 0 });

  assert.ok(result.stats.verticesBeforeOptimization > result.stats.mobileVertexBudget,
    'fixture must exercise the high-complexity simplification path');
  assert.equal(result.stats.optimizationTimeLimitMs,
    Math.min(8000, Math.max(2500, Math.ceil(result.stats.verticesBeforeOptimization * 1.5))),
    'complex contours must receive a size-aware, bounded optimization window');
  assert.ok(result.stats.optimizationElapsedMs <= result.stats.optimizationTimeLimitMs);
  assert.equal(typeof result.stats.optimizationTimedOut, 'boolean');
  assert.ok(result.stats.vertices <= 240);
  assert.equal(result.stats.mobileQualityPassed, true);
  assert.equal(result.stats.innerHolesPreserved, true);
  assert.equal(result.visibleAlpha[cy * width + cx], 0,
    'the central counter must remain excluded');
  assert.equal(result.visibleAlpha[cy * width + cx + 60], 255,
    'visible ring artwork must remain covered');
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


test('falls back to the full alpha silhouette when light-face detail exceeds the mobile vertex budget', () => {
  const cols = 10, rows = 5, shape = 13;
  const width = cols * 22 + 12, height = rows * 20 + 12;
  const data = new Uint8ClampedArray(width * height * 4);
  const paint = (x, y, rgba) => data.set(rgba, (y * width + x) * 4);
  for (let y = 5; y < height - 5; y++) for (let x = 5; x < width - 5; x++)
    paint(x, y, [54, 24, 14, 255]);
  for (let y = 8; y < height - 8; y++) for (let x = 8; x < width - 8; x++)
    if (x % 23 < 14) paint(x, y, [150, 70, 35, 255]);

  // Two transparent counters must remain open after the safe silhouette fallback.
  for (const [x0, y0] of [[93, 46], [181, 66]]) {
    for (let y = y0; y < y0 + 15; y++) for (let x = x0; x < x0 + 8; x++)
      data.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 4);
  }

  // A deterministic set of irregular bright faces creates a detailed highlight
  // contour that cannot meet the 240-vertex budget without losing face pixels.
  let seed = 7;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let row = 0; row < rows; row++) for (let column = 0; column < cols; column++) {
    const x0 = 13 + column * 22, y0 = 13 + row * 20;
    for (let y = 0; y < shape; y++) for (let x = 0; x < shape; x++) {
      const edge = x === 0 || y === 0 || x === shape - 1 || y === shape - 1;
      if (!edge || random() > .28) paint(x0 + x, y0 + y, [245, 226, 160, 255]);
    }
  }

  const result = imageMask({ width, height, data }, { highlightFaces: true });
  assert.equal(result.stats.highlightRequested, true);
  assert.equal(result.stats.highlightApplied, false);
  assert.equal(result.stats.highlightReason, 'mobile_quality_fallback');
  assert.equal(result.stats.innerHolesPreserved, true);
  assert.ok(result.stats.slits >= 2, 'both internal counters must be routed as invisible slits');
  assert.equal(result.stats.mobileQualityPassed, true);
  assert.ok(result.points.length <= 240);
  assert.equal(result.visibleAlpha[10 * width + 10], 255,
    'full silhouette fallback must retain the mid-tone artwork instead of clipping only bright faces');
  assert.equal(result.visibleAlpha[50 * width + 97], 0,
    'the first transparent counter must stay transparent');
  assert.equal(result.visibleAlpha[70 * width + 185], 0,
    'the second transparent counter must stay transparent');

  assert.throws(() => imageMask({ width, height, data }, {
    highlightFaces: true,
    colorSelections: [{ mode: 'include', color: [245, 226, 160], tolerance: 0 }]
  }), /Mobile clipping budget/,
  'explicit eyedropper selections must fail closed instead of restoring excluded artwork');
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
  assert.equal(result.stats.optimizationTimeLimitMs,
    Math.min(8000, Math.max(2500, Math.ceil(result.stats.verticesBeforeOptimization * 1.5))),
    'high-detail masks must receive a bounded contour-size-aware optimization window');
  assert.ok(result.stats.optimizationElapsedMs <= result.stats.optimizationTimeLimitMs);
  assert.equal(typeof result.stats.optimizationTimedOut, 'boolean');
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


test('keeps every Spine attachment unselected until an explicit Make Mask selection', () => {
  const app = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  const tree = app.slice(app.indexOf('function renderSelectionTree'), app.indexOf('function multiplyMatrix'));
  assert.match(tree, /state\.selectedChoiceIndexes\s*=\s*new Set\(\)/);
  assert.doesNotMatch(tree, /getUnambiguousRegionIndex|automaticIndex/,
    'one available attachment must not be silently selected during import');
  assert.doesNotMatch(app, /scheduleSelectionMask|automaticMakeClick|SELECTION_MASK_DELAY_MS|queueBridgeWrite\(\)/,
    'selection changes must never trigger delayed mask generation');
  assert.match(app, /makeMask:async\(\)=>\{\s*if\(!explicitMakeMaskAction\)/,
    'the Agent API must reject generation unless a visible button authorizes the action');
  assert.match(app, /runFullWorkflow:async\(\)=>\{\s*if\(!explicitMakeMaskAction\)/,
    'the full Agent workflow must be button-authorized');
  assert.match(app, /generate:async\(\)=>\{\s*if\(!explicitMakeMaskAction\)/,
    'the Agent generate method must reject direct unauthorized calls');
  assert.match(app, /async function invokeMakeMaskFromButton\(\)[\s\S]*?explicitMakeMaskAction=true[\s\S]*?SpineMaskAgentControl\.makeMask\(\)/,
    'only a real button click must provide one-shot authorization');
  assert.match(app, /\$\("do-all"\)\.addEventListener\("click",\s*\(\)\s*=>\s*void invokeMakeMaskFromButton\(\)\)/,
    'the Make Mask button must use the button-authorized workflow');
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

test('automatically smooths pixel-staircase mask contours without losing coverage or counters', () => {
  const width = 120, height = 72;
  const data = new Uint8ClampedArray(width * height * 4);
  const top = x => 12 + (Math.floor(x / 4) % 2);
  const bottom = x => 58 - (Math.floor(x / 5) % 2);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (y >= top(x) && y <= bottom(x)) {
      const p = (y * width + x) * 4;
      data[p] = 190; data[p + 1] = 110; data[p + 2] = 55; data[p + 3] = 255;
    }
  }
  // Preserve a transparent counter while smoothing the outer pixel staircase.
  for (let y = 28; y < 40; y++) for (let x = 48; x < 70; x++) {
    const p = (y * width + x) * 4;
    data.fill(0, p, p + 4);
  }

  const result = imageMask({ width, height, data }, { smoothContour: true });
  assert.equal(result.stats.smoothingRequested, true);
  assert.equal(result.stats.smoothingApplied, true);
  assert.ok(result.stats.smoothingDisplacementPixels > 0);
  assert.ok(result.points.length >= 3 && result.points.length <= 240);
  assert.equal(result.stats.mobileQualityPassed, true);
  assert.equal(result.stats.innerHolesPreserved, true);
  assert.equal(result.visibleAlpha[32 * width + 55], 0, 'transparent counter must remain excluded');
  assert.equal(result.visibleAlpha[20 * width + 20], 255, 'interior artwork must remain covered');

  const unchanged = imageMask({ width, height, data }, { smoothContour: false });
  assert.equal(unchanged.stats.smoothingRequested, false);
  assert.equal(unchanged.stats.smoothingApplied, false);
});

test('automatically filters tiny alpha specks when disconnected components exceed the Spine limit', () => {
  const width = 220, height = 160;
  const data = new Uint8ClampedArray(width * height * 4);
  const paint = (x0, y0, w, h) => {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++)
      data[(y * width + x) * 4 + 3] = 255;
  };

  paint(5, 5, 35, 35);
  for (let i = 0; i < 151; i++) {
    paint(62 + (i % 16) * 9, 12 + Math.floor(i / 16) * 11, 2, 2);
  }
  paint(198, 130, 5, 5); // Significant isolated artwork must survive.

  const result = imageMask({ width, height, data });

  assert.equal(result.stats.shapes, 2);
  assert.equal(result.stats.minimumAreaRequested, 3);
  assert.equal(result.stats.minimumAreaApplied, 8);
  assert.equal(result.stats.minimumAreaFiltered, 151);
  assert.equal(result.visibleAlpha[12 * width + 62], 0);
  assert.equal(result.visibleAlpha[10 * width + 10], 255);
  assert.equal(result.visibleAlpha[132 * width + 200], 255);
  assert.equal(result.stats.mobileQualityPassed, true);
});

test('fails safely when more than 150 significant alpha components remain after bounded filtering', () => {
  const width = 220, height = 160;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < 151; i++) {
    const x = 8 + (i % 16) * 13;
    const y = 8 + Math.floor(i / 16) * 14;
    for (let yy = y; yy < y + 5; yy++) for (let xx = x; xx < x + 5; xx++)
      data[(yy * width + xx) * 4 + 3] = 255;
  }

  assert.throws(
    () => imageMask({ width, height, data }),
    /safe automatic limit is 8 px/i,
    'the optimizer must not silently delete significant disconnected art'
  );
});

test('automatically raises minimum area for color-sampled speckles while preserving substantial selected artwork', () => {
  const width = 260, height = 200;
  const data = new Uint8ClampedArray(width * height * 4);
  const paint = (x0, y0, w, h, rgba) => {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
      data.set(rgba, (y * width + x) * 4);
    }
  };

  // More than 150 disconnected 2x2 sample-color flecks, plus one substantial
  // connected region. The automatic minimum-area pass should discard only
  // the speckles and retain the artist's large selected region.
  for (let row = 0; row < 12; row++) for (let column = 0; column < 15; column++) {
    paint(4 + column * 10, 4 + row * 9, 2, 2, [220, 20, 20, 255]);
  }
  paint(205, 135, 40, 40, [220, 20, 20, 255]);

  const result = imageMask({ width, height, data }, {
    colorSelections: [{ mode: 'include', color: [220, 20, 20], tolerance: 0 }]
  });

  assert.equal(result.stats.shapes, 1,
    'filtered sampled speckles must not exceed the 150-component Spine clip limit');
  assert.ok(result.stats.minimumAreaApplied > result.stats.minimumAreaRequested,
    'minimum area should be raised automatically only after fragmented color selection');
  assert.ok(result.stats.minimumAreaFiltered >= 180,
    'the small disconnected sample speckles should be reported as filtered');
  assert.equal(result.visibleAlpha[150 * width + 220], 255,
    'the substantial selected region must remain in the clipping mask');
  assert.equal(result.visibleAlpha[5 * width + 5], 0,
    'a disconnected speckle below the increased minimum area must be removed');
  assert.equal(result.stats.mobileQualityPassed, true);
});


test('exports independent masks immediately before each selected slot and preserves draw-order animation', () => {
  const skeleton = {
    skeleton: { spine: '4.3.26', images: '/artist/project/images/' },
    bones: [{ name: 'root' }, { name: 'body-bone', parent: 'root' }, { name: 'eyes-bone', parent: 'root' }],
    slots: [
      { name: 'body', bone: 'body-bone', attachment: 'body' },
      { name: 'eyes', bone: 'eyes-bone', attachment: 'eyes' },
      { name: 'foreground', bone: 'root', attachment: 'foreground' }
    ],
    skins: [{
      name: 'default',
      attachments: {
        body: { body: { type: 'region', path: 'body' } },
        eyes: { eyes: { type: 'region', path: 'eyes' } },
        foreground: { foreground: { type: 'region', path: 'foreground' } }
      }
    }],
    animations: {
      idle: { drawOrder: [{ time: 0, offsets: [{ slot: 'body', offset: 2 }] }] }
    }
  };
  const before = JSON.stringify(skeleton);
  const output = exportLocalEditorSlotMasks(skeleton, [
    { slot: 'body', skin: 'default', attachment: 'body', clipBone: 'body-bone',
      points: [[0, 0], [10, 0], [10, 10], [0, 10]] },
    { slot: 'eyes', skin: 'default', attachment: 'eyes', clipBone: 'eyes-bone',
      points: [[20, 20], [30, 20], [30, 30], [20, 30]] }
  ]);
  assert.equal(JSON.stringify(skeleton), before, 'source skeleton was mutated');
  assert.deepEqual(output.selectedSlots, ['body', 'eyes']);
  assert.equal(output.totalVertices, 8);
  assert.equal(output.json.slots.findIndex(slot => slot.name === output.clippingSlots.body) + 1,
    output.json.slots.findIndex(slot => slot.name === 'body'),
    'body clip must affect only the body slot');
  assert.equal(output.json.slots.findIndex(slot => slot.name === output.clippingSlots.eyes) + 1,
    output.json.slots.findIndex(slot => slot.name === 'eyes'),
    'eyes clip must affect only the eyes slot');
  assert.equal(output.json.skins[0].attachments[output.clippingSlots.body].clip.end, 'body');
  assert.equal(output.json.skins[0].attachments[output.clippingSlots.eyes].clip.end, 'eyes');
  assert.equal(output.json.skins[0].attachments[output.clippingSlots.body].clip.vertexCount, 4);
  assert.equal(output.json.skins[0].attachments[output.clippingSlots.eyes].clip.vertexCount, 4);

  const originalOrder = skeleton.slots.map(slot => slot.name);
  const frame = output.json.animations.idle.drawOrder[0];
  const actualOrder = output.json.slots.map(slot => slot.name);
  for (const offset of frame.offsets) {
    const from = actualOrder.indexOf(offset.slot);
    const [moved] = actualOrder.splice(from, 1);
    actualOrder.splice(from + offset.offset, 0, moved);
  }
  assert.deepEqual(actualOrder.filter(name => !name.startsWith('auto_mask_')),
    ['eyes', 'foreground', 'body'],
    'draw-order animation must preserve the original animated order after removing helper clip slots');
  assert.deepEqual(originalOrder, ['body', 'eyes', 'foreground']);
});

test('keeps color exclusions and transparent holes when exporting separate slot masks', () => {
  const width = 40, height = 24;
  const data = new Uint8ClampedArray(width * height * 4);
  const paint = (x0, y0, x1, y1, rgba) => {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++)
      data.set(rgba, (y * width + x) * 4);
  };
  paint(2, 2, 18, 22, [220, 20, 20, 255]);
  paint(22, 2, 38, 22, [20, 20, 220, 255]);
  for (let y = 8; y < 16; y++) for (let x = 7; x < 13; x++)
    data.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 4);
  const mask = imageMask({ width, height, data }, {
    colorSelections: [{ mode: 'include', color: [220, 20, 20], tolerance: 0 }]
  });
  assert.equal(mask.visibleAlpha[5 * width + 5], 255, 'included red artwork must remain');
  assert.equal(mask.visibleAlpha[5 * width + 25], 0, 'unselected blue artwork must stay excluded');
  assert.equal(mask.visibleAlpha[10 * width + 9], 0, 'transparent counter must remain open');

  const skeleton = {
    skeleton: { spine: '4.3.26' },
    bones: [{ name: 'root' }],
    slots: [{ name: 'body', bone: 'root', attachment: 'body' }],
    skins: [{ name: 'default', attachments: {
      body: { body: { type: 'region', path: 'body' } }
    } }]
  };
  const exported = exportLocalEditorSlotMasks(skeleton, [{
    slot: 'body', skin: 'default', attachment: 'body', clipBone: 'root',
    points: mask.points
  }]);
  assert.equal(exported.json.skins[0].attachments[exported.clippingSlots.body].clip.end, 'body');
});

test('enforces one aggregate 240-vertex budget across all selected slots', () => {
  const skeleton = {
    skeleton: { spine: '4.3.26' },
    bones: [{ name: 'root' }],
    slots: [
      { name: 'a', bone: 'root', attachment: 'a' },
      { name: 'b', bone: 'root', attachment: 'b' }
    ],
    skins: [{ name: 'default', attachments: {
      a: { a: { type: 'region', path: 'a' } },
      b: { b: { type: 'region', path: 'b' } }
    } }]
  };
  const polygon = Array.from({ length: 121 }, (_, index) => [
    Math.cos(index * Math.PI * 2 / 121) * 10,
    Math.sin(index * Math.PI * 2 / 121) * 10
  ]);
  assert.throws(() => exportLocalEditorSlotMasks(skeleton, [
    { slot: 'a', skin: 'default', attachment: 'a', clipBone: 'root', points: polygon },
    { slot: 'b', skin: 'default', attachment: 'b', clipBone: 'root', points: polygon }
  ]), /Combined mobile clipping budget/);
});

test('allows per-slot contour optimization to use its allocated share of the mobile budget', () => {
  const width = 80, height = 50;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 5; y < 45; y++) for (let x = 5; x < 75; x++)
    data[(y * width + x) * 4 + 3] = 255;
  const result = imageMask({ width, height, data }, { vertexBudget: 80 });
  assert.ok(result.points.length <= 80);
  assert.equal(result.stats.mobileVertexBudget, 80);
  assert.equal(result.stats.mobileQualityPassed, true);
});


test('routes a letter counter around enclosed cavities when no straight slit is safe', () => {
  const width = 21, height = 21, mask = new Uint8Array(width * height);
  const outside = new Uint8Array(width * height);
  for (let y = 3; y <= 17; y++) for (let x = 3; x <= 17; x++) {
    if (!(x >= 7 && x <= 13 && y >= 7 && y <= 13)) mask[y * width + x] = 1;
  }
  mask[5 * width + 10] = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (x < 3 || x > 17 || y < 3 || y > 17) outside[y * width + x] = 1;
  }
  const hole = { border: [7 * width + 10] };
  const cut = safeSlit(hole, mask, outside, width, height);
  assert.ok(cut, 'a connected curved slit should be found');
  assert.ok(Array.isArray(cut.path), 'fallback must return the validated foreground route');
  assert.ok(cut.path.length > 1);
  const opened = new Uint8Array(mask);
  for (const pixel of cut.path) opened[pixel] = 0;
  const seen = new Uint8Array(opened.length), queue = [];
  for (let i = 0; i < opened.length; i++) {
    if (opened[i] && !seen[i]) {
      queue.push(i); seen[i] = 1;
      for (let k = 0; k < queue.length; k++) {
        const p = queue[k], x = p % width, y = (p / width) | 0;
        for (const n of [x ? p - 1 : -1, x < width - 1 ? p + 1 : -1,
          y ? p - width : -1, y < height - 1 ? p + width : -1]) {
          if (n >= 0 && opened[n] && !seen[n]) { seen[n] = 1; queue.push(n); }
        }
      }
      break;
    }
  }
  assert.equal(queue.length, opened.reduce((sum, value) => sum + value, 0),
    'opening the counter must not disconnect the foreground ring');
});

function staleGeneratedProject() {
  return {
    skeleton: { spine: '4.3.26' },
    bones: [{ name: 'root' }],
    slots: [
      { name: 'auto_mask_body_1', bone: 'root', attachment: 'clip' },
      { name: 'body', bone: 'root', attachment: 'body' },
      { name: 'auto_mask_eyes_1', bone: 'root', attachment: 'clip' },
      { name: 'eyes', bone: 'root', attachment: 'eyes' }
    ],
    skins: [{ name: 'default', attachments: {
      auto_mask_body_1: { clip: { type: 'clipping', end: 'body', vertexCount: 3, vertices: [0,0,1,0,0,1] } },
      body: { body: { type: 'region', path: 'body', width: 20, height: 10 } },
      auto_mask_eyes_1: { clip: { type: 'clipping', end: 'eyes', vertexCount: 3, vertices: [0,0,1,0,0,1] } },
      eyes: { eyes: { type: 'region', path: 'eyes', width: 20, height: 10 } }
    }}],
    animations: { idle: { drawOrder: [{ time: 0, offsets: [
      { slot: 'body', offset: 1 }, { slot: 'eyes', offset: -1 }
    ] }] } }
  };
}

test('re-exporting one selected slot replaces multiple stale generated clips and remaps animation offsets', () => {
  const skeleton = staleGeneratedProject();
  const before = JSON.stringify(skeleton);
  const target = availableRegions(skeleton).find(item => item.slot === 'body');
  const output = exportLocalEditorMask(skeleton, target, [[0,0],[20,0],[20,10],[0,10]], 20, 10);
  const names = output.json.slots.map(slot => slot.name);
  assert.equal(names.filter(name => name.startsWith('auto_mask_')).length, 1);
  assert.ok(!names.includes('auto_mask_body_1') && !names.includes('auto_mask_eyes_1'));
  assert.ok(names.includes('body') && names.includes('eyes'));
  const attachments = output.json.skins[0].attachments;
  assert.equal(attachments.auto_mask_body_1, undefined);
  assert.equal(attachments.auto_mask_eyes_1, undefined);
  assert.equal(attachments[output.clippingSlot].clip.end, 'body');
  const offsets = output.json.animations.idle.drawOrder[0].offsets;
  assert.ok(offsets.every(offset => names.includes(offset.slot)));
  assert.equal(JSON.stringify(skeleton), before, 'source Spine JSON must remain unchanged');
});

test('re-exporting a range mask replaces multiple stale generated clips safely', () => {
  const skeleton = staleGeneratedProject();
  const before = JSON.stringify(skeleton);
  const output = exportLocalEditorMultiMask(
    skeleton, ['body', 'eyes'], [[-10,-5],[10,-5],[10,5],[-10,5]],
    'root', 'body', 'eyes', null
  );
  const names = output.json.slots.map(slot => slot.name);
  assert.equal(names.filter(name => name.startsWith('auto_mask_')).length, 1);
  assert.ok(!names.includes('auto_mask_body_1') && !names.includes('auto_mask_eyes_1'));
  assert.equal(output.clippingSlot, 'auto_mask_multi');
  assert.equal(output.json.skins[0].attachments.auto_mask_multi.clip.end, 'eyes');
  const offsets = output.json.animations.idle.drawOrder[0].offsets;
  assert.ok(offsets.every(offset => names.includes(offset.slot)));
  assert.equal(JSON.stringify(skeleton), before, 'source Spine JSON must remain unchanged');
});

test('independent per-slot export replaces multiple stale masks under one shared mobile budget', () => {
  const skeleton = staleGeneratedProject();
  const before = JSON.stringify(skeleton);
  const points = [[0,0],[20,0],[20,10],[0,10]];
  const output = exportLocalEditorSlotMasks(skeleton, [
    { slot:'body', skin:'default', attachment:'body', clipBone:'root', points },
    { slot:'eyes', skin:'default', attachment:'eyes', clipBone:'root', points }
  ]);
  const names = output.json.slots.map(slot => slot.name);
  assert.deepEqual(names, ['auto_mask_body','body','auto_mask_eyes','eyes']);
  assert.equal(output.totalVertices, 8);
  const attachments = output.json.skins[0].attachments;
  assert.equal(attachments.auto_mask_body_1, undefined);
  assert.equal(attachments.auto_mask_eyes_1, undefined);
  assert.equal(attachments.auto_mask_body.clip.end, 'body');
  assert.equal(attachments.auto_mask_eyes.clip.end, 'eyes');
  const offsets = output.json.animations.idle.drawOrder[0].offsets;
  assert.ok(offsets.every(offset => names.includes(offset.slot)));
  assert.equal(JSON.stringify(skeleton), before, 'source Spine JSON must remain unchanged');
});

test('ambiguous auto_mask user slot is rejected without deleting project data', () => {
  const skeleton = staleGeneratedProject();
  skeleton.slots.push({ name:'auto_mask_user_note', bone:'root', attachment:'note' });
  skeleton.skins[0].attachments.auto_mask_user_note = {
    note: { type:'region', path:'note', width:4, height:4 }
  };
  const before = JSON.stringify(skeleton);
  const points = [[0,0],[20,0],[20,10],[0,10]];
  assert.throws(() => exportLocalEditorSlotMasks(skeleton, [
    { slot:'body', skin:'default', attachment:'body', clipBone:'root', points }
  ]), /not a clipping attachment|unsafe cleanup|cannot safely/i);
  assert.equal(JSON.stringify(skeleton), before, 'ambiguous project data must remain untouched');
});

test('rejects a generated slot whose skin record mixes clipping and user attachments', () => {
  const skeleton = staleGeneratedProject();
  skeleton.skins[0].attachments.auto_mask_body_1.note = {
    type:'region', path:'note', width:4, height:4
  };
  const before = JSON.stringify(skeleton);
  const points = [[0,0],[20,0],[20,10],[0,10]];
  assert.throws(() => exportLocalEditorSlotMasks(skeleton, [
    { slot:'body', skin:'default', attachment:'body', clipBone:'root', points }
  ]), /non-clipping or user attachments/i);
  assert.equal(JSON.stringify(skeleton), before);
});

test('rejects stale clips with mismatched or non-forward target slots', () => {
  const skeleton = staleGeneratedProject();
  skeleton.skins[0].attachments.auto_mask_eyes_1.clip.end = 'missing-slot';
  const before = JSON.stringify(skeleton);
  const points = [[0,0],[20,0],[20,10],[0,10]];
  assert.throws(() => exportLocalEditorSlotMasks(skeleton, [
    { slot:'body', skin:'default', attachment:'body', clipBone:'root', points }
  ]), /later target slot/i);
  assert.equal(JSON.stringify(skeleton), before);
});

test('repairs an auto-mask whose clip end was misrouted to another valid user slot', () => {
  const skeleton = staleGeneratedProject();
  const generatedName = 'auto_mask_body_1';
  skeleton.skins[0].attachments[generatedName].clip.end = 'eyes';
  const before = JSON.stringify(skeleton);
  const target = availableRegions(skeleton).find(item => item.slot === 'body');
  const output = exportLocalEditorMask(skeleton, target, [[0,0],[20,0],[20,10],[0,10]], 20, 10);
  const names = output.json.slots.map(slot => slot.name);
  assert.ok(!names.includes(generatedName), 'misrouted tool-owned clip must be removed');
  assert.ok(names.includes('body') && names.includes('eyes'), 'user slots must remain');
  assert.equal(output.json.skins[0].attachments[output.clippingSlot].clip.end, 'body',
    'repaired mask must end at the explicitly selected target');
  assert.ok(output.json.skins[0].attachments.eyes.eyes,
    'the user-owned hotspot/eyes attachment must be preserved');
  assert.equal(JSON.stringify(skeleton), before, 'source JSON must not be mutated');
});
