# Spine Animator — Public Website

Spine Animator converts layered PSD/PSB artwork into a Spine 4.3 source package.

## PSD/PSB conversion

- The browser uploads PSD/PSB bytes in chunks to the private Worker queue. No browser PSD parser or public source URL is used.
- GitHub Actions downloads the original file from temporary private Worker storage and verifies its PSD/PSB signature and SHA-256.
- psd-tools reads layer structure, visibility and group hierarchy. Hidden layers and hidden groups are excluded.
- ImageMagick rasterizes the merged composite and each extracted layer to transparent PNG.
- The packager verifies that the extracted layers reproduce the ImageMagick composite (minimum 95% pixel parity and bounded mean error), then creates a Spine 4.3.26 JSON + atlas + images ZIP.
- The Worker stores the result temporarily and returns it to the browser. Source and result chunks expire automatically; the runner removes source chunks after processing.
- The queue is drained by GitHub Actions on a five-minute schedule. GitHub App dispatch is an optional fast path, not a conversion dependency.

The conversion service uses ImageMagick and psd-tools only. It does not use ag-psd, Adobe APIs, Photoshop UXP, or an iMac. Unsupported blend modes, effects or masks are rejected by the composition-parity gate rather than silently producing an incorrect package.

## Publication boundary

Published: website HTML/CSS/JavaScript, the PSD2JSON JSON+PNG importer, the server-side PSD/PSB upload client, and the separate browser-only Spine Mask Tool.

Not published: Spine Editor license, Linux executables, 3Spine decompiler, private PSD tools, animation engine internals, CI secrets or server credentials.

Runtime converter code and packaging pipeline are maintained in this repository. SpineAnimator/spine-web-source is the approved static-shell source and is synchronized through a strict public allowlist.

## Documentation
- PSD/PSB server conversion: https://github.com/SpineAnimator/SA-wiki
- Public platform API wiki: https://github.com/SYMBIOTYC/CLOUD
