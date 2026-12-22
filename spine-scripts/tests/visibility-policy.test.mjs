import test from 'node:test';
import assert from 'node:assert/strict';
import visibility from '../visibility-policy.js';

const { isLayerVisible, getLayerExclusionReason, shouldIncludeAttachment } = visibility;

test('a hidden raster layer cannot become an attachment, even when selected', () => {
  const layer = { hidden: true, visible: false, selected: true };
  assert.equal(isLayerVisible(layer, true), false);
  assert.equal(getLayerExclusionReason(layer, true), 'hidden-layer');
  assert.equal(shouldIncludeAttachment(layer, true), false);
});

test('a hidden folder excludes every descendant, including individually selected children', () => {
  const folderVisible = isLayerVisible({ hidden: true }, true);
  const childVisible = isLayerVisible({ hidden: false }, folderVisible);
  const nestedFolderVisible = isLayerVisible({ hidden: false }, folderVisible);
  const nestedChildVisible = isLayerVisible({ hidden: false }, nestedFolderVisible);

  assert.equal(folderVisible, false);
  assert.equal(childVisible, false);
  assert.equal(nestedChildVisible, false);
  assert.equal(getLayerExclusionReason({ hidden: false }, folderVisible, 'hidden-layer'), 'hidden-layer');
  assert.equal(shouldIncludeAttachment({ visible: false, selected: true }, true), false);
});

test('visible layers in visible folders remain eligible for animation', () => {
  const folderVisible = isLayerVisible({ hidden: false }, true);
  const childVisible = isLayerVisible({ hidden: false }, folderVisible);
  assert.equal(childVisible, true);
  assert.equal(shouldIncludeAttachment({ visible: true, selected: true }, true), true);
  assert.equal(shouldIncludeAttachment({ visible: true, selected: false }, false), true);
  assert.equal(shouldIncludeAttachment({ visible: true, selected: false }, true), false);
});

test('an inherited ignore/background exclusion is retained throughout the subtree', () => {
  assert.equal(
    getLayerExclusionReason({ hidden: false }, true, 'ignore-tag'),
    'ignore-tag'
  );
});
