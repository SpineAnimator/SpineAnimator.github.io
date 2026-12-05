# SA PSD/PSB source handoff

## Purpose

The browser parser is the authoritative PSD/PSB reader in this repository. It does not invoke Photoshop or execute the archived JSX from `SpineAnimator/spine-scripts`.

Before calling the existing SA planner, `spine-scripts/sa-handoff.js` builds a versioned `symbiotyc.sa.source.v1` envelope. The envelope binds the parser's PNG attachments and complete source-layer map to the SHA-256 digest of the original PSD/PSB bytes.

## Source envelope

Required fields:

- `schema`: `symbiotyc.sa.source.v1`
- `source`: original filename, `psd|psb` format, byte length, SHA-256, and original parsed canvas dimensions
- `image`: PNG data URL for the reconstructed visible composite
- `layers`: exported visible raster attachments, with unique technical IDs, exact source names, source indices, visibility, opacity, group path, PNG data URL and source-aligned bounds
- `sourceLayers`: full source map, including hidden, ignored and group records
- `compositeAudit`: parser's pixel-equivalence result
- `createdAt`: envelope creation time

Original layer names are data and are never used as unique identifiers. Duplicate names remain duplicate names; the technical `id` is separate. Hidden layers remain in `sourceLayers` even when they are not included in the animation request.

## Current SA flow

1. Browser parses PSD/PSB with ag-psd and reconstructs the composite and raster attachments.
2. The handoff module validates the original PSD/PSB signature, filename, byte limit, canvas, unique attachment IDs, PNG data URLs and bounds. Unsupported features and an explicit composite mismatch fail closed.
3. The envelope is sent to the existing asynchronous SA planner endpoint.
4. The returned non-static animation plan is sent to the existing Spine ZIP generator. The source digest is included in the export request for provenance.
5. The browser validates the ZIP signature and downloads the result. Spine Editor 4.3.26 import/render validation remains a separate release gate.

The raw PSD/PSB bytes are hashed in the browser and are not uploaded by this handoff module. The AI planner receives only the parsed attachment PNGs and source metadata. No service bearer token is embedded in browser code.

## Server API status

This change defines and integrates the versioned source envelope at the active browser-to-SA boundary. It does **not** claim that a dedicated PSD/PSB job API, durable job store, worker queue, R2 result store, or server-side PSD parser has been deployed. The existing planner and ZIP generator remain the processing services. A future asynchronous job API must accept this envelope or an equivalent authenticated source package, enforce idempotency, persist job state and results, and return the same source digest in its completion response.

## Validation

Run:

`node --test spine-scripts/tests/*.test.mjs`

The tests cover source identity, duplicate names, hidden layers, bounds, PSD/PSB signatures, unsupported features and malformed payloads.
