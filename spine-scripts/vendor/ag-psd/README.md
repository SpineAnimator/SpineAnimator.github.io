# ag-psd 34.2.4 ordered-effect metadata patch

This directory contains a proposed upstream source patch for the exact ag-psd
version currently pinned by the Spine Scripts page.

## What it changes

- Adds `LayerEffectsInfo.effectOrder`, a list of effect type/index references.
- Builds that list by iterating the raw effect descriptor's own keys, before
  `parseEffects()` normalizes the descriptor into fixed fields.
- Preserves the order of individual entries in multi-effect arrays.

The list is **serialized descriptor order only**. It is not evidence of
Photoshop's compositing order and must not be used to enable mixed-stack
rasterization until a neutral PSD has been compared with Photoshop.

## Integration status

This patch is not yet bundled or loaded by the website. The page still uses
the pinned upstream browser CDN bundle. The next integration step is to vendor
the exact 34.2.4 source, apply this patch, build and pin a local browser bundle,
then add parser-level synthetic descriptor tests and wire `effectOrder` to the
renderer.

Keep mixed effect stacks fail-closed, keep the 95% composition gate unchanged,
and do not deploy this work to Production before the reference comparison.
