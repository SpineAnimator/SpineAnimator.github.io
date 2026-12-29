# SA PSD/PSB source handoff

## Conversion boundary

Raw PSD/PSB files are converted on the server. The browser does not parse PSD pixels or layers; all source decoding and rasterization happen in the server pipeline.

1. The browser uploads the original PSD/PSB in chunks to the private converter Worker.
2. A GitHub Actions runner uses psd-tools to read layer names, hierarchy, visibility, bounds and source indices.
3. ImageMagick rasterizes the merged composite and visible layer images to transparent PNG. Hidden layers and descendants of hidden groups are excluded from animation attachments; source records remain in provenance.
4. The packager checks the reconstructed layer composition against the merged source composite. Conversion fails closed below 95% pixel parity or when unsupported content cannot be represented safely.
5. The server creates a Spine 4.3.26 JSON, atlas and images ZIP. The manifest binds the result to the original PSD/PSB SHA-256 and records the engine, canvas, layer count and composition parity.
6. The browser verifies the ZIP and receipt before importing the package or passing its source map to the SA planner.

## Source envelope

The SA handoff module accepts only a server conversion receipt with engine imagemagick+psd-tools. It verifies that the receipt's original-source SHA-256 matches the uploaded PSD/PSB bytes, that the canvas and layer count match the attachment set, and that composition parity is at least 95%.

Required fields:
- schema: symbiotyc.sa.source.v1
- source: original filename, psd|psb format, byte length, SHA-256 and canvas dimensions
- conversion: engine, original-source SHA-256, canvas, layer count and composition parity
- image: PNG data URL for the verified visible composite
- layers: visible raster attachments with unique technical IDs, original names, source indices, opacity, group path, PNG data URL and source-aligned bounds
- sourceLayers: complete source map including hidden, ignored and group records, up to 1,000 records
- compositeAudit: independent pixel-equivalence result
- createdAt: envelope creation time

Original layer names are data, not unique identifiers. Duplicate names remain unchanged; technical IDs remain separate. Hidden layers remain in sourceLayers for provenance but are never sent as animation attachments.

## Execution boundary

The server conversion service is the only raw PSD/PSB parsing path. The SA planner receives the verified JSON/PNG source package and metadata; it does not receive a browser-parsed PSD structure. The source digest is SHA-256 of the original PSD/PSB bytes, not the generated ZIP.

The server-side SA Jobs API and Agent client remain separate from the public converter. Do not describe them as deployed or live unless their deployment and end-to-end Spine Editor validation have been verified.

## Validation

Run:
- node --test spine-scripts/tests/*.test.mjs
- python -m unittest discover -s tools/tests -v
- python -m unittest discover -s tests -p 'test_package_psd2spine.py' -v

Tests cover source identity, duplicate names, hidden layers, bounds, PSD/PSB signatures, conversion receipts, unsupported features, composition parity and malformed payloads.