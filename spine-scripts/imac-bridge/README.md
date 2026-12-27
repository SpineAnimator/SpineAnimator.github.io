# SA 2Spine local iMac Photoshop bridge

This bridge connects the PSD/PSB upload chat at https://spineanimator.github.io/ to Adobe Photoshop running on the paired iMac.

## Runtime route

1. The browser page pairs with http://127.0.0.1:8765 and receives a short-lived token held only in page memory.
2. Uploaded PSD/PSB files in the root SA 2Spine chat are posted directly to the loopback service. The service accepts only the exact https://spineanimator.github.io origin and binds to 127.0.0.1; no public tunnel is created.
3. Photoshop opens an isolated job copy and runs a per-job copy of psd2json.jsx. The user's original JSX and PSD are not modified.
4. The bridge exports Spine JSON, transparent PNG attachments and a Photoshop template composite. It returns a ZIP plus source SHA-256 and job ID headers.
5. The browser unpacks the ZIP, maps every default-skin attachment to a stable source record, derives pixel bounds from Spine bone/attachment transforms, and audits the combined attachment alpha against the Photoshop template.
6. The AI animation planner receives the Photoshop-rendered PNGs, the authoritative Photoshop composite and the source map of all default-skin attachments emitted by PhotoshopToSpine, including inactive variants and bone hierarchy. Missing attachment data or a failed alpha audit blocks the animation handoff.

The Photoshop template is authoritative for RGB and blend-mode appearance. The attachment audit verifies alpha coverage and geometry; it does not claim to reproduce Photoshop blend modes in the browser.

## Install / verify

On the iMac, run:

    ./imac-bridge/install-launch-agent.sh

This installs a per-user LaunchAgent with KeepAlive, logs under ~/Library/Logs/SA2Spine/, and starts the loopback service at port 8765.

Verify:

    curl -fsS -H 'Origin: https://spineanimator.github.io' http://127.0.0.1:8765/v1/health
    launchctl print gui/$(id -u)/com.symbiotyc.sa-imac-bridge

To remove the LaunchAgent:

    ./imac-bridge/uninstall-launch-agent.sh

When Chrome asks for local-network access to the site, allow it. The page automatically pairs on load; the Convert through iMac button retries pairing if needed.

## Safety and implementation notes

- Loopback only (127.0.0.1); exact-origin CORS; private-network preflight; in-memory pairing token; one conversion at a time.
- No Cloudflare Tunnel, external worker, paid runner or public PSD upload.
- Upload size is capped; Photoshop conversion is bounded by a five-minute process timeout.
- Every job has its own directory under ~/Library/Application Support/SA2Spine/jobs/.
- Photoshop's Document.duplicate() and saveAs(PNGSaveOptions) failed on the installed Photoshop 2025 build during the bridge smoke test. The bridge therefore uses the already-isolated uploaded job copy, closes it without saving, and exports transparent PNGs with ExportOptionsSaveForWeb.
- The original /Users/imac/Data/2Spine/psd2json.jsx remains unchanged. The bridge applies compatibility patches only to its per-job copy.
