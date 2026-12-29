# SA Agent PSD/PSB Conversion API v1

Public tool: https://spineanimator.github.io/spine-scripts/

The page is the human-facing drag-and-drop client. The same converter Worker exposes a server-to-server API for SA 2Spine. The Agent must call it from its trusted runtime; never place the service token in browser JavaScript, page HTML, or a user-visible prompt.

## Base URL

`https://spine-psd-converter.spine-animator-f8692224.workers.dev`

## Authentication

Configure the Cloudflare Worker secret `SA_AGENT_API_TOKEN` with a random secret of at least 32 characters. Send it only from the SA Agent server as:

`Authorization: Bearer <SA_AGENT_API_TOKEN>`

The website's browser flow continues to authenticate by the official site Origin. The service token is exclusively for trusted server-side Agent calls.

## Endpoints

1. `GET /health` — converter capabilities.
2. `POST /api/uploads` — JSON `{ "fileName": "hero.psd", "size": 123456 }`; returns `uploadId`, `chunkSize`, and `partCount`.
3. `PUT /api/uploads/{uploadId}/{partIndex}` — raw `application/octet-stream` bytes for each chunk.
4. `POST /api/uploads/{uploadId}/complete` — JSON `{ "uploadedParts": [0, 1, ...] }`; returns a queued `jobId`.
5. `GET /api/jobs/{jobId}` — poll until `status = succeeded` or `failed`.
6. `GET /api/jobs/{jobId}/download` — ZIP containing Spine JSON, atlas, and layer PNG files.

All requests except public health should carry the bearer token when called by the Agent. The result URL is an unguessable job-scoped capability URL; keep it inside the SA Agent job context and do not publish it in public logs.

## Node.js SDK

Use `sa-agent-client.js` from the trusted SA Agent runtime:

```js
const { createAgentPsdClient } = require('./sa-agent-client.js');

const converter = createAgentPsdClient({
  token: process.env.SA_AGENT_API_TOKEN
});

const result = await converter.convert({
  fileName: source.fileName,
  bytes: source.bytes,
  onProgress: ({ stage, job }) => reportProgress(stage, job)
});

// Hand result.bytes or result.resultUrl to the SA 2Spine source-package stage.
return {
  jobId: result.job.jobId,
  resultUrl: result.resultUrl,
  zipBytes: result.bytes
};
```

The SDK validates the PSD/PSB signature, uploads in bounded chunks, polls the conversion job, verifies the ZIP signature, and returns both ZIP bytes and a stable Worker download URL. The server-side token is required before any network request.

## Result semantics

The ZIP is the source package for animation, not an animation by itself. It contains the Spine 4.3 source skeleton JSON, atlas, and PNG layers with source positions, dimensions, opacity, visibility, hierarchy, and layer identity as emitted by the converter. SA 2Spine must consume this package as its source input, run its animation planner, and then return the animated Spine project/video as a separate stage.

Current converter limits are 90 MiB per PSD/PSB upload, 2 MiB upload chunks, and the limits reported by `GET /health`. Jobs and result artifacts expire after 24 hours.

## Deployment gate

This source branch adds the bearer-token path and SDK. Production Agent access is active only after setting the Worker secret `SA_AGENT_API_TOKEN` and deploying the updated Worker. Do not treat a successful GitHub CI run as proof that the production secret or deployed API is configured.
