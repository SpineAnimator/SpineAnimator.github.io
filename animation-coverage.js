(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SpineAnimationCoverage = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
'use strict';

const MOTION_ROLES = new Set(['primary', 'secondary', 'effects', 'ui', 'static']);
const CELEBRATION_INTENT = /\b(win|winning|victory|reward|success|celebrat(?:e|ion|ory)|congratulat(?:e|ions))\b|побед|выигрыш|награда|успех|празднич/iu;

function movingTargets(scene) {
  const targets = new Set();
  for (const clip of scene?.clips || []) {
    for (const track of clip?.tracks || []) {
      if (!track || !Array.isArray(track.keys) || track.keys.length < 2) continue;
      const values = new Set(track.keys.map(key => key?.value).filter(Number.isFinite));
      if (values.size > 1) targets.add(track.target);
    }
  }
  return targets;
}

function validateAnimationCoverage(plan, source, description = '') {
  const analysis = plan?.analysis;
  const scene = plan?.scene;
  if (!analysis || !Array.isArray(analysis.parts) || !Array.isArray(analysis.warnings))
    throw new Error('AI visual analysis must include parts[] and warnings[].');
  if (!source || !Array.isArray(source.layers) || !scene || !Array.isArray(scene.nodes))
    throw new Error('Animation coverage requires the complete source and scene node inventory.');

  const sourceIds = source.layers.map(layer => layer?.id);
  if (sourceIds.some(id => typeof id !== 'string' || !id.trim()) || new Set(sourceIds).size !== sourceIds.length)
    throw new Error('Source layer inventory contains missing or duplicate IDs.');

  const nodeByAsset = new Map();
  for (const node of scene.nodes) {
    if (typeof node?.asset === 'string' && node.asset) nodeByAsset.set(node.asset, node.id);
  }
  for (const clip of scene.clips || []) for (const track of clip?.tracks || []) {
    if (track?.property === 'opacity' && (!Array.isArray(track.keys) || track.keys.some(key => !Number.isFinite(key?.value) || key.value < 0 || key.value > 1)))
      throw new Error('opacity keys must be 0..1');
  }

  const moving = movingTargets(scene);
  const assigned = new Set();
  const animatedLayerIds = [];
  const staticLayerIds = [];
  const animatedRoles = new Set();

  for (const part of analysis.parts) {
    if (!part || typeof part.id !== 'string' || !part.id.trim() ||
        !MOTION_ROLES.has(part.motionRole) || !Array.isArray(part.layerIds) || !part.layerIds.length)
      throw new Error('Every visual part must include motionRole and non-empty layerIds[].');
    for (const layerId of part.layerIds) {
      if (!sourceIds.includes(layerId))
        throw new Error('Visual analysis references unknown source layer "' + layerId + '".');
      if (assigned.has(layerId))
        throw new Error('Source layer "' + layerId + '" is assigned to more than one visual part.');
      assigned.add(layerId);
      const nodeId = nodeByAsset.get(layerId);
      const isMoving = typeof nodeId === 'string' && moving.has(nodeId);
      if (part.motionRole === 'static') {
        if (isMoving) throw new Error('Static source layer "' + layerId + '" has changing animation tracks.');
        staticLayerIds.push(layerId);
      } else {
        if (!isMoving)
          throw new Error(part.motionRole + ' part "' + part.id + '" has no changing track for source layer "' + layerId + '".');
        animatedLayerIds.push(layerId);
        animatedRoles.add(part.motionRole);
      }
    }
  }

  if (assigned.size !== sourceIds.length || sourceIds.some(id => !assigned.has(id)))
    throw new Error('Visual analysis must account for every source layer exactly once.');

  if (CELEBRATION_INTENT.test(String(description))) {
    if (animatedLayerIds.length < 3)
      throw new Error('Celebration animation requires at least three independently animated source layers.');
    if (!animatedRoles.has('primary'))
      throw new Error('Celebration animation requires an animated primary reveal layer.');
    if (!animatedRoles.has('effects'))
      throw new Error('Celebration animation requires an animated effects role when source effects are present.');
  }

  return { ok: true, animatedLayerIds, staticLayerIds, animatedRoles: [...animatedRoles] };
}

return { validateAnimationCoverage, MOTION_ROLES, CELEBRATION_INTENT };
});
