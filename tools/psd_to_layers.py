#!/usr/bin/env python3
"""Render PSD/PSB layers on the server with psd-tools (no Photoshop service)."""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any

from PIL import Image
from psd_tools import PSDImage

MAX_PIXELS = 25_000_000
MAX_LAYERS = 250


def _is_visible(layer: Any) -> bool:
    return bool(getattr(layer, "visible", True))


def export_document(document: Any, output_dir: Path, source_name: str) -> dict[str, Any]:
    width, height = int(document.width), int(document.height)
    if width < 1 or height < 1 or width * height > MAX_PIXELS:
        raise ValueError("PSD canvas is invalid or exceeds 25 megapixels.")

    output_dir.mkdir(parents=True, exist_ok=True)
    composite = document.composite(ignore_preview=True, force=True).convert("RGBA")
    if composite.size != (width, height):
        raise ValueError("Rendered PSD composite does not match the document canvas.")
    composite.save(output_dir / "composite.png", format="PNG")

    # PSD layer collections are ordered top-to-bottom; package order is bottom-to-top.
    visible_layers = [layer for layer in reversed(list(document)) if _is_visible(layer)]
    if not visible_layers:
        raise ValueError("PSD contains no visible layers.")
    if len(visible_layers) > MAX_LAYERS:
        raise ValueError("PSD contains more than 250 visible top-level layer units.")

    metadata_layers = []
    for index, layer in enumerate(visible_layers, start=1):
        layer_id = f"layer-{index:04d}"
        filename = f"{layer_id}.png"
        rendered = layer.composite(
            viewport=(0, 0, width, height),
            force=True,
        ).convert("RGBA")
        if rendered.size != (width, height):
            raise ValueError(f"Layer {layer.name!r} did not render on the full document canvas.")
        rendered.save(output_dir / filename, format="PNG")
        metadata_layers.append({
            "id": layer_id,
            "name": str(getattr(layer, "name", "") or layer_id),
            "file": filename,
            "hierarchy": [],
            "hierarchyIds": [],
            "sourceLayerIds": [layer_id],
            "role": "group" if callable(getattr(layer, "is_group", None)) and layer.is_group()
                    else str(getattr(layer, "kind", "pixel")),
        })

    metadata = {
        "schema": "symbiotyc.psd-tools-export.v1",
        "sourceName": Path(source_name).name,
        "canvas": {"width": width, "height": height},
        "engine": "psd-tools",
        "layers": metadata_layers,
    }
    (output_dir / "metadata.json").write_text(
        json.dumps(metadata, ensure_ascii=False, indent=2) + "\\n",
        encoding="utf-8",
    )
    return metadata


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("output_dir", type=Path)
    args = parser.parse_args()
    try:
        with args.source.open("rb") as stream:
            if stream.read(4) != b"8BPS":
                raise ValueError("Input is not a PSD/PSB file (missing 8BPS signature).")
        document = PSDImage.open(args.source)
        metadata = export_document(document, args.output_dir, args.source.name)
    except Exception as error:
        print(f"PSD_TO_SPINE_RENDER_FAILED: {error}", file=sys.stderr)
        return 1
    print(json.dumps({
        "status": "rendered",
        "engine": "psd-tools",
        "layerCount": len(metadata["layers"]),
        "canvas": metadata["canvas"],
    }))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
