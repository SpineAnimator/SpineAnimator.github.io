# SA PSD/PSB Job API v1

## Purpose and boundary

This is the server-side API contract for the second PhotoshopToSpine stage. The active browser parser remains in `spine-scripts/`; the archived `SpineAnimator/spine-scripts` JSX is not executed. SA Agent is the trusted server-side caller. Browser code must never receive the service bearer token.

The API supports two source modes:

1. `multipart/form-data` with an original PSD/PSB file. The service validates the signature, computes the source SHA-256, parses the document in an isolated worker, and produces a Spine 4.3 import package.
2. `application/json` with a `symbiotyc.sa.source.v1` envelope created by the active browser parser. The service validates the envelope and its source digest, then continues through the same planner/exporter pipeline. This mode does not pretend that the server independently parsed the original PSD/PSB bytes.

Both modes produce the same ZIP contract and provenance response. The API must not execute Photoshop or ExtendScript.

## Authentication and retry safety

All routes require `Authorization: Bearer <service-token>` over HTTPS. The token is held only by the SA server runtime.

Job creation requires `Idempotency-Key` (1–128 printable ASCII characters). The service atomically claims the key and stores a canonical request hash. Reusing the key with the same request replays the original job response; reusing it with a different request returns HTTP 409. An in-flight duplicate returns the existing job ID and current state.

Base path: `/v1/photoshop-to-spine`. The SA Agent adapter is configured with this exact HTTPS base URL and appends the fixed route paths below.\n\nEvery `POST /jobs` request requires an `Idempotency-Key`. For browser-envelope requests, use `source.sha256`; the service must bind the key to a canonical request hash and reject key reuse with a different payload using HTTP 409.\n\n## Routes

### POST /jobs

Accepts either multipart PSD/PSB or the JSON `symbiotyc.sa.source.v1` envelope from `spine-scripts/sa-handoff.js`. The request must include the Spine target `4.3`. The JSON mode carries the original file digest and parsed layer/PNG data; it does not claim independent server-side PSD parsing. Enforce a configurable request-size limit, filename allowlist, attachment count limit, PNG data URL/decoded byte limits, canvas pixel limit, and strict JSON schema validation.

Accepted response: HTTP 202.

```json
{
  "jobId": "ps2sp_0123456789abcdef0123456789abcdef",
  "status": "queued",
  "sourceSha256": "64 lowercase hexadecimal characters",
  "spineTarget": "4.3"
}
```

### GET /jobs/{jobId}

Returns the state for the same job ID. Valid states are `queued`, `validating`, `processing`, `packaging`, `succeeded`, `failed`, `cancelled`, and `expired`.

A succeeded response includes `sourceSha256`, `spineTarget`, exporter identity/version, structural validation summary, and result size/hash. It must not include a caller-controlled result URL.

### GET /jobs/{jobId}/result

Returns the completed ZIP as `application/zip`. The ZIP must contain a Spine 4.3 JSON skeleton, atlas and all referenced textures, plus a source-layer map and provenance manifest. Return 409 until the job succeeds, 404 for unknown jobs, and 410 for expired artifacts.

## Error envelope

Every error response uses:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "The source envelope is invalid"
  }
}
```

Use 400 for malformed requests, 401 for missing/invalid authentication, 409 for idempotency conflicts or not-yet-ready results, 413 for size limits, 422 for semantic source validation, 404 for unknown jobs, 410 for expired artifacts, and 500 for internal errors. Never return stack traces, filesystem paths, tokens, or upstream credentials.

## Job lifecycle

```
queued -> validating -> processing -> packaging -> succeeded
                         |              |
                         +-> failed <---+
queued/validating/processing/packaging -> cancelled | expired
```

The worker must persist state and artifacts outside process memory. Job execution is retryable and idempotent; a retry must not create duplicate planner/exporter work. Result storage is private and expires according to an explicit retention policy.

## Acceptance gates

- PSD and PSB header/version validation; no Photoshop process or JSX execution.
- Source SHA-256 computed server-side for multipart uploads and checked against the supplied digest for envelope mode.
- Duplicate layer names preserved; technical IDs remain distinct.
- Unsupported PSD features and composite mismatches fail closed.
- ZIP manifest references resolve to actual JSON, atlas and PNG entries.
- Spine Editor 4.3.26 import and playback are independently verified before production status is granted.

## Implementation status

The private source implementation now exists in [SpineAnimator/spine-animator-private](https://github.com/SpineAnimator/spine-animator-private/tree/main/workers/photoshop-to-spine-jobs): authenticated JSON-envelope Jobs API, KV-backed job/idempotency records, Workflow orchestration, result ZIP route, and an SA Agent client adapter that accepts `context.source.envelope`. PRs [#189](https://github.com/SpineAnimator/spine-animator-private/pull/189) and [#190](https://github.com/SpineAnimator/spine-animator-private/pull/190) are merged. Targeted CI, the full `npm ci && npm test`, the SA vision benchmark, Python/Worker syntax checks and Wrangler dry-run bundling passed. The source-layer map is limited to 1,000 records to match the generator; safe Unicode PSD/PSB basenames are supported.

This is source implementation and CI evidence, not a deployment claim. The Jobs Worker/Workflow, server-only `API_TOKEN`, active SA host binding and live job execution remain unverified. Raw PSD/PSB multipart requests still return `501 PSD_PARSER_UNAVAILABLE` because no isolated server-side parser is enabled. The current Jobs workflow creates a neutral source-setup scene and sends it to the generator; it does not run the AI animation planner or create artistic motion.

The active browser path remains separate: `spine-scripts/sa-handoff.js` builds the same versioned envelope and `app.js` currently sends it directly to the existing AI Planner, then sends the resulting scene to the ZIP generator. The new authenticated Jobs API is a trusted server-side SA Agent path; its Workflow now uses the same AI Planner contract and sends the returned animated scene to the generator. It remains separate from the active browser flow and is not yet wired into that browser flow.


## Update — server-side AI Planner integration (2026-12-06)

Merged implementation: [spine-animator-private PR #191](https://github.com/SpineAnimator/spine-animator-private/pull/191), merge commit `5ec519a4fc73f7b8c78e2cf5fbe42dd496170178`.

The Jobs Workflow now performs a durable asynchronous AI planning stage before ZIP generation:
- submits the original versioned envelope plus motion description and source-preservation instructions to the existing Planner endpoint;
- polls its existing asynchronous job status route for up to 20 minutes;
- rejects absent clips and scenes without changing numeric transform keyframes;
- sends the exact AI-authored `plan.scene` with source raster attachments, complete `sourceLayers`, original filename, canvas and composite audit to the existing generator;
- records the planner job ID in the completed job record and fails closed on Planner errors.

Focused CI run [47617187366](https://github.com/SpineAnimator/spine-animator-private/actions/runs/47617187366) passed all 33 tests, Python syntax checks, Worker module syntax checks and Wrangler 4 dry-run bundling. The dry-run is not a deployment.

Still unverified: deployment of the Jobs Worker and Workflow, `API_TOKEN` secret configuration, a live PSD envelope job, and import/playback in licensed Spine Editor 4.3.26. The current source contract is implemented and CI-verified, not production-activated.
