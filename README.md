# Spine Animator — Public Website

Spine Animator converts layered PSD/PSB artwork into a Spine 4.3 source package and prepares animation instructions.

## PSD/PSB conversion

- Attach one PSD/PSB file for a secure chunked upload to the Cloud Photoshop Worker, or paste a public HTTPS PSD/PSB URL.
- Upload chunks are stored temporarily in Cloudflare KV and removed after the GitHub runner downloads the original bytes; a 24-hour TTL is the fallback for interrupted uploads.
- The runner validates the PSD/PSB signature, version, size and SHA-256. Adobe receives the source through a random, one-hour, unlisted Worker URL backed by private temporary KV chunks; the URL is revoked and chunks are deleted after rendering.
- Adobe Photoshop executes the UXP `.psjs` exporter to produce separate transparent layer PNGs and metadata.
- The package step builds a Spine 4.3.26 JSON + atlas + images ZIP and enforces a Photoshop composite parity gate of at least 95%.
- The original PSD/PSB remains in private temporary Worker storage and is exposed to Adobe only through a random one-hour URL. The completed Spine package is stored as short-lived private Worker KV chunks and downloaded through the Worker; no public release URL or GitHub App secret is required for result delivery.

The browser never parses raw PSD/PSB files. Native PSD/PSB processing uses Adobe Photoshop API v2. Existing PSD2JSON JSON+PNG packages remain supported as a separate import route.

The Worker readiness flag is enabled. Real conversion still requires the GitHub Actions secrets `ADOBE_CLIENT_ID` and `ADOBE_CLIENT_SECRET`; a live Adobe conversion has not yet been proven by a queued PSD job. Without GitHub App secret bindings on the Worker, uploads are drained by the five-minute schedule rather than immediate dispatch.

## Publication boundary

Published: website HTML/CSS/JavaScript, the PSD2JSON JSON+PNG importer, the Cloud Photoshop upload client, and the separate browser-only Spine Mask Tool.

Not published: Spine Editor license, Linux executables, 3Spine decompiler, private PSD tools, animation engine internals, CI secrets or server credentials.

Runtime converter code and packaging pipeline are maintained in this repository. `SpineAnimator/spine-web-source` is the approved static-shell source and is synchronized through a strict public allowlist.

## Documentation
- [Cloud Photoshop UXP PSD-to-Spine pipeline](https://github.com/SpineAnimator/SA-wiki/blob/main/docs/110-cloud-photoshop-uxp-psd-to-spine-converter-2026-12-25.md)
- [Public platform API wiki](https://github.com/SYMBIOTYC/CLOUD)
