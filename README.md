# Spine Animator — Public Website Source

This repository contains the approved public website shell for Spine Animator. It is a frontend-only publication source, not a mirror of the private 3Spine or 2Spine animation runtime.

## PSD to Spine route

Native PSD/PSB conversion uses the Cloud Photoshop API v2 route:
1. The browser submits a public HTTPS PSD/PSB source URL to the Cloudflare queue.
2. An Ubuntu GitHub Actions runner validates and hashes the source bytes.
3. The runner temporarily stages the exact validated source as a public GitHub Release asset for Adobe's remote Photoshop API, then removes it after rendering. A cleanup workflow handles interrupted runs.
4. Adobe Photoshop executes the UXP `.psjs` exporter, which writes separate transparent layer PNGs and metadata.
5. The packaging step builds a Spine 4.3 JSON + images ZIP and enforces a Photoshop-composite parity gate.

The browser does **not** parse raw PSD/PSB files. Do not add or load `ag-psd`, `agPsd`, or another browser PSD parser. Existing PSD2JSON JSON+PNG packages remain supported as a separate import route.

The live Cloud Photoshop service is fail-closed until its Adobe credentials and readiness flags are configured. Do not describe conversion as available merely because the public page is deployed.

## Publication boundary

Published: website HTML, CSS and user-facing JavaScript, the PSD2JSON JSON+PNG importer, and the separate browser-only Spine Mask Tool.

Not published: Spine Editor license, Linux executables, 3Spine decompiler, private PSD tools, animation engine internals, CI secrets, or server credentials.

GitHub Pages deploys from the separately generated public `SpineAnimator/SpineAnimator.github.io` repository. The publishing workflow copies only the approved static-shell allowlist from this repository; runtime converter code remains repository-owned in the Pages repository.

## SYMBIOTYC Cloud — Documentation & Integration

### Canonical Documentation
- [Public API Wiki](https://github.com/SYMBIOTYC/CLOUD)
- [Public Site](https://symbiotyc.github.io/CLOUD/)

### Component Documentation
- Public component-specific SA / frontend sector Wiki page: **UNMAPPED** — no public-safe sector page was verified.
- Remediation owner: SpineAnimator product documentation.

### Ownership
- Public frontend shell and browser Mask Tool: this repository
- Cloud Photoshop runtime and packaging pipeline: `SpineAnimator/SpineAnimator.github.io`
- Platform contracts: SYMBIOTYC/CLOUD
- Cross-project inventory: SYMBIOTYC/Ecosystem-Registry
