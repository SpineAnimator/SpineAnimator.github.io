# Spine Animator — Public Website

Spine Animator converts layered PSD/PSB artwork into a Spine 4.3.26 source package.

## PSD/PSB conversion

- The browser uploads PSD/PSB bytes in chunks to the private Worker queue. No browser PSD parser or public source URL is used.
- GitHub Actions downloads the original file from temporary private Worker storage and verifies its PSD/PSB signature and SHA-256.
- psd-tools reads the document hierarchy and extracts each visible layer's own pixel data with Layer.topil(apply_icc=False).
- Each source layer is saved as its own PNG without flattening, compositing, filtering, alpha-cropping, or applying layer opacity. Source alpha stays in the PNG; layer and ancestor opacity are stored in Spine slot alpha and the metadata manifest.
- Pixel masks are exported as separate PNG sidecars. Blend modes, clipping flags, effects, vector masks, source bounds, layer dimensions, visibility and hierarchy are recorded in metadata; they are not rendered into the layer PNGs.
- The packager creates a Spine 4.3.26 skeleton.json, skeleton.atlas, images/, masks/, psd2json.json, layers_manifest.json and validation.json ZIP.
- The Worker stores the result temporarily and returns it to the browser. Source and result chunks expire automatically; the runner removes source chunks after processing.
- The queue is drained by GitHub Actions on a five-minute schedule. GitHub App dispatch is an optional fast path, not a conversion dependency.

The active PSD conversion path uses psd-tools and Pillow only. It does not use ImageMagick, ag-psd, Adobe APIs, Photopea, GIMP, Photoshop UXP, or an iMac. It accepts 8-bit PSD/PSB documents up to 25 megapixels and 250 visible raster layers; 16/32-bit documents are rejected rather than silently downsampled. Photoshop effects and clipping appearance are not baked into PNGs.

## Publication boundary

Published: website HTML/CSS/JavaScript, the PSD2JSON JSON+PNG importer, the server-side PSD/PSB upload client, and the separate browser-only Spine Mask Tool.

Not published: Spine Editor license, Linux executables, 3Spine decompiler, private PSD tools, animation engine internals, CI secrets or server credentials.

Runtime converter code and packaging pipeline are maintained in this repository. SpineAnimator/spine-web-source is the approved static-shell source and is synchronized through a strict public allowlist.

## Validation

The Ubuntu CI workflow runs unit tests and a pinned real PSD fixture through direct layer extraction and ZIP packaging. It checks original layer PNG dimensions, alpha data, group hierarchy, masks, Spine JSON structure, safe archive paths and Worker API contract. Composition-parity validation is intentionally not used because the converter does not composite or rasterize the PSD.

## Documentation

- PSD/PSB server conversion: https://github.com/SpineAnimator/SA-wiki
- Public platform API wiki: https://github.com/SYMBIOTYC/CLOUD
