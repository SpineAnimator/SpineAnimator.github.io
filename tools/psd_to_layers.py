#!/usr/bin/env python3
"""Extract editable PSD layers with psd-tools and rasterize every asset with ImageMagick."""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

from PIL import Image

MAX_PIXELS = 25_000_000
MAX_LAYERS = 250


def _is_visible(layer: Any) -> bool:
    return bool(getattr(layer, "visible", True))


def _is_group(layer: Any) -> bool:
    predicate = getattr(layer, "is_group", None)
    return bool(predicate()) if callable(predicate) else False


def _magick_command(magick: str, arguments: list[str]) -> list[str]:
    if shutil.which(magick) or Path(magick).is_file():
        return [magick, *arguments]
    if magick == "magick" and shutil.which("convert"):
        return ["convert", *arguments]
    raise ValueError("IMAGEMAGICK_EXECUTABLE_NOT_FOUND")


def _rasterize_png(source: Path, target: Path, magick: str) -> None:
    command = _magick_command(
        magick,
        [str(source), "-alpha", "on", "-depth", "8", f"PNG32:{target}"],
    )
    subprocess.run(command, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)


def _walk_visible_layers(container: Any, hierarchy: list[str] | None = None,
                         hierarchy_ids: list[str] | None = None):
    hierarchy = hierarchy or []
    hierarchy_ids = hierarchy_ids or []
    children = list(container)
    for source_index in range(len(children) - 1, -1, -1):
        layer = children[source_index]
        if not _is_visible(layer):
            continue
        name = str(getattr(layer, "name", "") or f"Layer {source_index + 1}")
        if _is_group(layer) and len(layer):
            group_id = f"group-{source_index:04d}"
            yield from _walk_visible_layers(
                layer, hierarchy + [name], hierarchy_ids + [group_id]
            )
        else:
            yield layer, hierarchy, hierarchy_ids


def export_document(document: Any, output_dir: Path, source_name: str,
                    source_path: Path | None = None, magick: str = "magick") -> dict[str, Any]:
    width, height = int(document.width), int(document.height)
    if width < 1 or height < 1 or width * height > MAX_PIXELS:
        raise ValueError("PSD canvas is invalid or exceeds 25 megapixels.")

    output_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="psd-render-") as temp_dir:
        temp = Path(temp_dir)
        composite_source = temp / "composite-source.png"
        if source_path is not None:
            command = _magick_command(
                magick,
                [f"{source_path}[0]", "-alpha", "on", "-depth", "8",
                 f"PNG32:{output_dir / 'composite.png'}"],
            )
            subprocess.run(command, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        else:
            document.composite(ignore_preview=True, force=True).convert("RGBA").save(
                composite_source, format="PNG"
            )
            _rasterize_png(composite_source, output_dir / "composite.png", magick)

        with Image.open(output_dir / "composite.png") as rendered_composite:
            if rendered_composite.size != (width, height):
                raise ValueError("ImageMagick composite dimensions do not match the PSD canvas.")

        visible_layers = list(_walk_visible_layers(document))
        if not visible_layers:
            raise ValueError("PSD contains no visible layers.")
        if len(visible_layers) > MAX_LAYERS:
            raise ValueError("PSD contains more than 250 visible layer units.")

        metadata_layers = []
        for index, (layer, hierarchy, hierarchy_ids) in enumerate(visible_layers, start=1):
            layer_id = f"layer-{index:04d}"
            filename = f"{layer_id}.png"
            intermediate = temp / f"{layer_id}-psd-tools.png"
            rendered = layer.composite(
                viewport=(0, 0, width, height),
                force=True,
            ).convert("RGBA")
            if rendered.size != (width, height):
                raise ValueError(
                    f"psd-tools did not render layer {getattr(layer, 'name', layer_id)!r} "
                    "on the full document canvas."
                )
            rendered.save(intermediate, format="PNG")
            _rasterize_png(intermediate, output_dir / filename, magick)
            with Image.open(output_dir / filename) as check:
                if check.size != (width, height) or check.mode not in ("RGBA", "RGB"):
                    raise ValueError(f"ImageMagick layer output is invalid: {filename}")
            metadata_layers.append({
                "id": layer_id,
                "name": str(getattr(layer, "name", "") or layer_id),
                "file": filename,
                "hierarchy": list(hierarchy),
                "hierarchyIds": list(hierarchy_ids),
                "sourceLayerIds": [str(getattr(layer, "layer_id", None) or layer_id)],
                "role": str(getattr(layer, "kind", "pixel")),
            })

    metadata = {
        "schema": "symbiotyc.imagemagick-psd-tools-export.v1",
        "sourceName": Path(source_name).name,
        "canvas": {"width": width, "height": height},
        "engine": "imagemagick+psd-tools",
        "rasterizer": "ImageMagick",
        "layerParser": "psd-tools",
        "layers": metadata_layers,
    }
    (output_dir / "metadata.json").write_text(
        json.dumps(metadata, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    return metadata


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("output_dir", type=Path)
    parser.add_argument("--magick", default="magick")
    args = parser.parse_args()
    try:
        with args.source.open("rb") as stream:
            if stream.read(4) != b"8BPS":
                raise ValueError("Input is not a PSD/PSB file (missing 8BPS signature).")
        from psd_tools import PSDImage
        document = PSDImage.open(args.source)
        metadata = export_document(
            document, args.output_dir, args.source.name,
            source_path=args.source, magick=args.magick,
        )
    except Exception as error:
        print(f"PSD_TO_SPINE_RENDER_FAILED: {error}", file=sys.stderr)
        return 1
    print(json.dumps({
        "status": "rendered",
        "engine": metadata["engine"],
        "layerCount": len(metadata["layers"]),
        "canvas": metadata["canvas"],
    }))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
