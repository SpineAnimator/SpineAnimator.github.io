# SA Agent ZIP handoff v1

The PSD converter produces the Spine ZIP. The browser never receives or stores an SA Agent credential.

## Flow

1. The browser uploads PSD/PSB through the public converter and downloads the finished ZIP.
2. The browser calls `POST /api/jobs/{jobId}/handoff` on the same converter Worker. It sends no bearer token and no archive body.
3. The converter verifies the completed job, caller IP, ZIP signature, size and SHA-256 against the conversion receipt.
4. The converter sends the ZIP server-to-server through the `SA_AGENT_ORCHESTRATOR` Service Binding.
5. Orchestrator forwards it to the private Host. The Host independently checks ZIP structure and SHA-256 and returns a receipt.
6. The browser shows successful handoff only after the receipt matches the downloaded ZIP.

## Private contract

`POST /v3/import-zip`

Headers:
- `Authorization: Bearer <server-only ingress token>`
- `Content-Type: application/zip`
- `X-Archive-Filename: <safe .zip basename>`
- `X-Archive-SHA256: <64 lowercase hex characters>`
- `X-Source-Job-Id: <32 lowercase hex characters>`

Body: raw ZIP bytes. Maximum size: 24 MiB.

Successful response:

```json
{
  "schema": "symbiotyc.sa.zip-handoff.v1",
  "status": "accepted",
  "receiptId": "…",
  "sourceJobId": "…",
  "fileName": "source_spine.zip",
  "bytes": 12345,
  "sha256": "…",
  "receivedAt": "…"
}
```

The Host returns `ARCHIVE_SHA256_MISMATCH` or rejects malformed metadata/ZIPs before acknowledging receipt. The converter returns a handoff failure separately from ZIP download readiness; it never reports successful transfer without a matching receipt.

## Deployment requirements

- Bind public Worker `spine-psd-converter` to service `sa-agent-orchestrator` using binding name `SA_AGENT_ORCHESTRATOR`.
- Set `SA_AGENT_ORCHESTRATOR_TOKEN` as a secret on the public converter Worker.
- Set the same secret value as `SA_ORCHESTRATOR_ZIP_INGRESS_TOKEN` on the private Orchestrator Worker. The existing `SA_ORCHESTRATOR_INGRESS_TOKEN` remains reserved for the PSD/PSB conversion API.
- Keep `SA_AGENT_HOST_TOKEN` configured only between Orchestrator and Host.
- Never put any of these values in HTML, JavaScript delivered to browsers, or Git.

The public Worker Wrangler configuration declares the Service Binding and existing KV namespace. A deployed binding/secret configuration must be verified separately from repository tests.
