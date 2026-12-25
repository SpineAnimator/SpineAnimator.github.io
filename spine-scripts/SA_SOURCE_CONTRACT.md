# SA PSD/PSB source handoff

## Purpose

The browser parser is the authoritative PSD/PSB reader in this repository. It does not invoke Photoshop or execute the archived JSX from `SpineAnimator/spine-scripts`.

Before calling the existing SA planner, `spine-scripts/sa-handoff.js` builds a versioned `symbiotyc.sa.source.v1` envelope. The envelope binds the parser's PNG attachments and complete source-layer map to the SHA-256 digest of the original PSD/PSB bytes.

## Source envelope

Required fields:

- `schema`: `symbiotyc.sa.source.v1`
- `source`: original filename, `psd|psb` format, byte length, SHA-256, and original parsed canvas dimensions
- `image`: PNG data URL for the reconstructed visible composite
- `layers`: exported visible raster attachments, with unique technical IDs, exact source names, source indices, visibility, opacity (the ag-psd 0–255 scale), group path, PNG data URL and source-aligned bounds
- `sourceLayers`: full source map, including hidden, ignored and group records; maximum 1,000 records to match the private SA Jobs/Orchestrator contract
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

The versioned envelope is integrated at the active browser-to-SA boundary. The active browser path still sends it to the existing AI Planner, then sends the planned scene and source metadata to the ZIP generator. Separately, the private SA core now contains an authenticated Jobs API and an SA Agent client adapter that accepts this envelope. That server-side path is source-implemented and tested, but it is not deployed or wired into the active browser flow. PR #191 has now updated that Workflow to submit the source envelope and motion brief to the existing asynchronous AI Planner, validate non-static transform keyframes, and pass the returned AI-authored scene to the ZIP generator. This server-side path is still not deployed or wired into the active browser flow. Do not conflate these two execution paths or treat the Jobs API source as a live service.

## Validation

Run:

`node --test spine-scripts/tests/*.test.mjs`

The tests cover source identity, duplicate names, hidden layers, bounds, PSD/PSB signatures, unsupported features and malformed payloads.


## Server-side planner integration update — 2026-12-06

[PR #191](https://github.com/SpineAnimator/spine-animator-private/pull/191) is merged at `5ec519a4fc73f7b8c78e2cf5fbe42dd496170178`. The Jobs Workflow now reuses the active Planner API contract (`/api/plan-async` and `/api/plan-status`), applies a fail-closed check for real non-static transform keyframes, and forwards the AI-authored scene unchanged to the generator with the source raster and source-layer map.

CI [47617187366](https://github.com/SpineAnimator/spine-animator-private/actions/runs/47617187366) passed 33 focused tests, Worker syntax checks and Wrangler dry-run bundling. No production deployment or real PSD/Spine Editor verification is implied.


## Orchestrator contract parity — 2026-12-06

The private Orchestrator validates layer opacity in the same 0–255 scale emitted by ag-psd and this handoff module. The browser rejects source-layer maps above 1,000 records before submission so oversized documents fail with a local, actionable validation error rather than an upstream 422. The source digest remains the SHA-256 of the original PSD/PSB bytes. The active page still sends the envelope to the existing asynchronous Planner; it does not call the private Orchestrator from the browser. A trusted server-side Planner route and deployed private Workers are still required before that execution path can be switched.


## Live duplicate-name regression gate

The Pages workflow has an opt-in, bounded two-layer fixture for the live generator. It submits two raster attachments whose original PSD source names are both `orn`, but whose technical IDs are `orn` and `orn_1`. Acceptance requires a valid ZIP, `manifest.sourceLayerNamesPreserved === true`, and an exported source-layer map retaining both original names, both distinct IDs, and source indices 0 and 1. The gate is enabled only by a push commit message containing `[source-layer-map-e2e]`; it performs one synthetic build request and does not upload or persist user PSD content.

## Source-map preservation rule — 2026-12-08

Animation-selection settings never remove source records. The mandatory hidden-layer policy excludes hidden layers and all descendants of hidden groups from animation attachments while retaining their source records in `sourceLayers` with original names, indices, visibility, group paths and bounds. The `ignoreBackground` option likewise excludes the Background attachment from animation while retaining its source record with `excludedReason: "background-layer"`. Hidden records carry `excludedReason: "hidden-layer"`.

The complete source map is provenance, not an animation-selection list. Do not interpret `selected: false` or `excludedReason` as permission to delete or rewrite a source record. Regression coverage lives in `tests/source-map-preservation.test.mjs`.

## Mandatory hidden-layer exclusion — PhotoshopToSpine v7.87 parity — 2026-12-22

The first-party browser PSD parser enforces the same non-optional hidden-layer behavior as `PhotoshopToSpine-v7.87-hidden-layers-and-folders-excluded.jsx`:

- Every hidden PSD raster layer is excluded from PNG attachments and the animation request.
- A hidden group/folder excludes its complete descendant subtree. Child layers remain excluded even if they are individually selected and `Selection only` is enabled.
- The `ignoreHidden` UI control is checked and disabled; there is no user setting or legacy preference that can re-enable hidden layers.
- Hidden groups, raster layers and their descendants remain in `sourceLayers` for provenance only, preserving source names, source indices, visibility, group paths and bounds, with `excludedReason: "hidden-layer"`.
- `sa-handoff.js` independently rejects every raster attachment whose `visible` field is not `true`. The planner and ZIP generator therefore receive visible attachments only.

The browser route continues to parse PSD/PSB with `ag-psd`; it mirrors v7.87's visibility policy and does not execute Photoshop JSX. Tests for the visibility helper, source map, selection filtering and handoff guard run in the Spine Scripts CI workflow.


## Composite parity acceptance floor — 2026-12-22

The first-party PSD parser accepts a reconstructed composite as visually equivalent when at least 95% of pixels are within two premultiplied channel values of the PSD merged composite and the mean absolute channel delta remains at or below 5.1. Sources below this floor remain fail-closed: the preview may be inspected, but SA animation handoff is disabled. The independent Drop Shadow fixture has a separate 82% minimum acceptance threshold for its isolated effect render comparison only. That exception never changes the overall PSD composite/export gate. Neither threshold waives source-layer visibility, provenance, attachment, animation, ZIP or native Spine Editor validation.


## Root Pages PSD/PSB and PSD2JSON import — 2026-12-25

The root site is restored at version **1.4.24**. Its upload UI accepts PSD/PSB files, a direct Catbox URL, or the original PSD2JSON export as one JSON metadata file plus all referenced PNG layers. The JSON+PNG route uses `psd2json-import.js` to reconstruct the source canvas and layer attachments; it does not reparse the PSD with another library. The browser E2E fixture verifies this JSON+PNG handoff using synthetic metadata and PNG bytes.

**Important execution boundary:** a raw PSD/PSB selected in the root browser UI is still parsed by the browser's `ag-psd` runtime. This is not execution of `/Users/imac/Data/psd2json.jsx`. The Ubuntu PSD2JSON workflow validates and packages JSON/PNG output already produced by the Photoshop exporter; it does not run Photoshop or ExtendScript. Do not describe that workflow as running the JSX, and do not replace the original exporter with `psd-tools`, `ag-psd`, or another parser.

The active root browser flow still calls the existing asynchronous Planner and then the Spine ZIP generator. It does **not** invoke the private SA Jobs API or the SA Agent Orchestrator. Those server-side components remain separate and must not be described as live browser integrations until deployed and tested. The default Pages CI now uses synthetic PSD-adapter and PSD2JSON JSON+PNG fixtures only; it does not download or process a different real PSD as a substitute for the user's approved `/Users/imac/Data/Animation/DS/totalwin/total.psd`.
