# Spine Animator — Public Website

Spine Animator converts layered PSD/PSB artwork into a Spine 4.3 source package and prepares animation instructions.

## PSD/PSB conversion

- Attach one PSD/PSB file for a secure chunked upload to the Cloud Photoshop Worker, or paste a public HTTPS PSD/PSB URL.
- Upload chunks are stored temporarily in Cloudflare KV and removed after the GitHub runner downloads the original bytes; a 24-hour TTL is the fallback for interrupted uploads.
- The runner validates the PSD/PSB signature, version, size and SHA-256, then temporarily stages the exact source as a public GitHub Release asset for Adobe Photoshop API v2.
- Adobe Photoshop executes the UXP `.psjs` exporter to produce separate transparent layer PNGs and metadata.
- The package step builds a Spine 4.3 JSON + images ZIP and enforces a Photoshop composite parity gate.
- The temporary public source asset is deleted after rendering; the final ZIP is public.

The browser never parses raw PSD/PSB files. Native PSD/PSB processing uses Adobe Photoshop API v2. Existing PSD2JSON JSON+PNG packages remain supported as a separate import route.

The Cloud Photoshop service remains fail-closed until Adobe credentials and readiness flags are configured. A deployed page does not imply that real conversion is active.

## Publication boundary

Published: website HTML/CSS/JavaScript, the PSD2JSON JSON+PNG importer, the Cloud Photoshop upload client, and the separate browser-only Spine Mask Tool.

Not published: Spine Editor license, Linux executables, 3Spine decompiler, private PSD tools, animation engine internals, CI secrets or server credentials.

Runtime converter code and packaging pipeline are maintained in this repository. `SpineAnimator/spine-web-source` is the approved static-shell source and is synchronized through a strict public allowlist.

## Documentation
- [Cloud Photoshop UXP PSD-to-Spine pipeline](https://github.com/SpineAnimator/SA-wiki/blob/main/docs/110-cloud-photoshop-uxp-psd-to-spine-converter-2026-12-25.md)
- [Public platform API wiki](https://github.com/SYMBIOTYC/CLOUD)


## Spine 3.8 browser converter

- The primary `/spine-scripts/` route converts PSD files to Spine 3.8 JSON and separate transparent PNGs using the Photopea browser editor and ag-psd metadata.
- It preserves layer positions, trims transparent bounds with a 1 px pad, and shares same-name layer images when similarity is at least 98%.
- Layer effects, masks, clipping masks, text and text effects are rasterized into affected layer outputs. Additive-capable blend modes map to Spine `additive`; unsupported modes are warned about rather than silently misrepresented.
- The former Cloud Photoshop UXP Spine 4.3 converter remains at `/cloud-psd-to-spine43/`.
- CI includes a Chromium E2E test that generates a PSD fixture, sends it through Photopea, and validates the Spine 3.8 ZIP output.
