#!/usr/bin/env python3
"""Export visible PSD/PSB layer pixel data directly to PNG without compositing."""
from __future__ import annotations

import argparse
import json
import re
import shutil
import struct
import sys
import zlib
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image
from psd_tools.constants import ChannelID

MAX_PIXELS = 25_000_000
MAX_LAYERS = 250


def _png_chunk(kind: bytes, payload: bytes) -> bytes:
    return (
        struct.pack(">I", len(payload)) + kind + payload +
        struct.pack(">I", zlib.crc32(kind + payload) & 0xFFFFFFFF)
    )


def _save_rgba16_png(array: np.ndarray, path: Path) -> None:
    """Write full-precision RGBA16 PNG without routing deep pixels through PIL."""
    pixels = np.asarray(array, dtype=np.float32)
    if pixels.ndim != 3 or pixels.shape[2] != 4:
        raise ValueError(f"Expected an RGBA16 layer array, got shape {pixels.shape}.")
    if not np.isfinite(pixels).all():
        raise ValueError("16-bit layer contains non-finite channel values.")
    height, width, _ = pixels.shape
    if width < 1 or height < 1:
        raise ValueError("16-bit layer has empty pixel bounds.")
    encoded = np.rint(np.clip(pixels, 0.0, 1.0) * 65535.0).astype(">u2", copy=False)
    scanlines = b"".join(b"\\x00" + encoded[row].tobytes() for row in range(height))
    header = struct.pack(">IIBBBBB", width, height, 16, 6, 0, 0, 0)
    payload = (
        b"\\x89PNG\\r\\n\\x1a\\n" +
        _png_chunk(b"IHDR", header) +
        _png_chunk(b"IDAT", zlib.compress(scanlines, level=6)) +
        _png_chunk(b"IEND", b"")
    )
    path.write_bytes(payload)


def _is_visible(layer: Any) -> bool:
    return bool(getattr(layer, "visible", True))


def _is_group(layer: Any) -> bool:
    predicate = getattr(layer, "is_group", None)
    return bool(predicate()) if callable(predicate) else False


def _opacity(layer: Any) -> float:
    return max(0.0, min(1.0, float(getattr(layer, "opacity", 255)) / 255.0))


def _raw_layer_rgba(layer: Any, depth: int, color_mode: str) -> Image.Image | np.ndarray | None:
    """Read stored layer color and transparency channels without compositing masks/effects."""
    if depth == 16:
        array = layer.numpy()
        if array is None:
            return None
        pixels = np.asarray(array, dtype=np.float32)
        if pixels.ndim == 2:
            pixels = pixels[:, :, None]
        mode = color_mode.upper().split(".")[-1]
        if mode == "RGB":
            if pixels.shape[2] == 3:
                alpha = np.ones((*pixels.shape[:2], 1), dtype=np.float32)
                pixels = np.concatenate((pixels, alpha), axis=2)
            elif pixels.shape[2] != 4:
                raise ValueError(f"Unsupported 16-bit RGB channel layout: {pixels.shape[2]} channels.")
        elif mode in {"GRAYSCALE", "GREYSCALE"}:
            if pixels.shape[2] == 1:
                gray = np.repeat(pixels, 3, axis=2)
                alpha = np.ones((*pixels.shape[:2], 1), dtype=np.float32)
                pixels = np.concatenate((gray, alpha), axis=2)
            elif pixels.shape[2] == 2:
                gray = np.repeat(pixels[:, :, :1], 3, axis=2)
                pixels = np.concatenate((gray, pixels[:, :, 1:2]), axis=2)
            else:
                raise ValueError(f"Unsupported 16-bit grayscale channel layout: {pixels.shape[2]} channels.")
        else:
            raise ValueError(
                f"16-bit {mode} PSD/PSB layers are not supported yet; "
                "use RGB or Grayscale color mode."
            )
        return pixels
    image = layer.topil(apply_icc=False)
    if image is None:
        return None
    alpha_channel = layer.topil(ChannelID.TRANSPARENCY_MASK, apply_icc=False)
    rgba = image.convert("RGBA")
    if alpha_channel is not None:
        if alpha_channel.size != image.size:
            raise ValueError(f"Stored transparency channel dimensions do not match layer {layer.name!r}.")
        rgba.putalpha(alpha_channel.convert("L"))
    return rgba


def _mask_info(layer: Any, output_dir: Path, asset_id: str) -> dict[str, Any]:
    mask = getattr(layer, "mask", None)
    if mask is None:
        return {"hasMask": False, "maskFile": None, "maskBounds": None}
    image = mask.topil()
    if image is None:
        return {"hasMask": True, "maskFile": None, "maskBounds": None}
    filename = f"{asset_id}-mask.png"
    image.save(output_dir / "masks" / filename, format="PNG", optimize=False)
    bounds = tuple(int(value) for value in getattr(mask, "bbox", (0, 0, image.width, image.height)))
    return {
        "hasMask": True,
        "maskFile": f"masks/{filename}",
        "maskBounds": {
            "x": bounds[0], "y": bounds[1],
            "width": bounds[2] - bounds[0], "height": bounds[3] - bounds[1],
        },
    }


def _layer_properties(layer: Any) -> dict[str, Any]:
    return {
        "kind": str(getattr(layer, "kind", "unknown")),
        "blendMode": str(getattr(layer, "blend_mode", "normal")),
        "clipping": bool(getattr(layer, "clipping", False)),
        "hasEffects": bool(getattr(layer, "has_effects", lambda: False)()),
        "hasVectorMask": bool(getattr(layer, "has_vector_mask", lambda: False)()),
    }


def export_document(document: Any, output_dir: Path, source_name: str) -> dict[str, Any]:
    width, height = int(document.width), int(document.height)
    depth = int(getattr(document, "depth", 8))
    if depth == 32:
        raise ValueError("32-bit PSD/PSB layers cannot be exported losslessly to PNG.")
    if depth not in (8, 16):
        raise ValueError(f"Unsupported PSD/PSB color depth: {depth}-bit.")
    color_mode = getattr(getattr(document, "color_mode", "RGB"), "name", str(getattr(document, "color_mode", "RGB")))
    if width < 1 or height < 1 or width * height > MAX_PIXELS:
        raise ValueError("PSD canvas is invalid or exceeds 25 megapixels.")

    output_dir.mkdir(parents=True, exist_ok=True)
    (output_dir / "masks").mkdir(parents=True, exist_ok=True)
    layers_dir = output_dir / "layers"
    layers_dir.mkdir(parents=True, exist_ok=True)

    layers: list[dict[str, Any]] = []
    groups: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    sequence = 0
    group_sequence = 0

    def walk(container: Any, hierarchy: list[str], hierarchy_ids: list[str],
             inherited_opacity: float) -> None:
        nonlocal sequence, group_sequence
        # psd-tools iterates from background to foreground, matching Spine draw order.
        for index, layer in enumerate(container):
            name = str(getattr(layer, "name", "") or f"Layer {index + 1}")
            visible = _is_visible(layer)
            layer_opacity = _opacity(layer)
            effective_opacity = inherited_opacity * layer_opacity
            bounds = tuple(int(value) for value in getattr(layer, "bbox", (0, 0, 0, 0)))
            x, y, right, bottom = bounds
            properties = _layer_properties(layer)
            if not visible:
                skipped.append({"name": name, "path": hierarchy + [name], "reason": "hidden"})
                continue

            if _is_group(layer):
                group_sequence += 1
                group_id = f"group-{group_sequence:04d}"
                group = {
                    "id": group_id,
                    "name": name,
                    "hierarchy": hierarchy + [name],
                    "hierarchyIds": hierarchy_ids + [group_id],
                    "x": x, "y": y, "width": max(0, right - x), "height": max(0, bottom - y),
                    "visible": visible,
                    "ownOpacity": round(layer_opacity, 8),
                    "opacity": round(effective_opacity, 8),
                    **properties,
                }
                group.update(_mask_info(layer, output_dir, group_id))
                groups.append(group)
                walk(layer, hierarchy + [name], hierarchy_ids + [group_id], effective_opacity)
                continue

            sequence += 1
            layer_id = f"layer-{sequence:04d}"
            image = _raw_layer_rgba(layer, depth, color_mode)
            if image is None:
                skipped.append({
                    "name": name, "path": hierarchy + [name],
                    "reason": f"no independently readable pixel data ({properties['kind']})"
                })
                sequence -= 1
                continue
            actual_size = (image.shape[1], image.shape[0]) if isinstance(image, np.ndarray) else image.size
            expected_size = (right - x, bottom - y)
            if actual_size != expected_size:
                raise ValueError(
                    f"Raw pixel bounds mismatch for {name!r}: "
                    f"pixels={actual_size}, PSD bbox={expected_size}. Refusing to resize or composite."
                )

            filename = f"{layer_id}.png"
            if depth == 16:
                _save_rgba16_png(image, layers_dir / filename)
            else:
                image.save(layers_dir / filename, format="PNG", optimize=False)
            mask = _mask_info(layer, output_dir, layer_id)
            layer_item = {
                "id": layer_id,
                "name": name,
                "file": f"layers/{filename}",
                "hierarchy": list(hierarchy),
                "hierarchyIds": list(hierarchy_ids),
                "sourceLayerIds": [str(getattr(layer, "layer_id", None) or layer_id)],
                "x": x, "y": y, "width": actual_size[0], "height": actual_size[1],
                "visible": visible,
                "ownOpacity": round(layer_opacity, 8),
                "opacity": round(effective_opacity, 8),
                **properties,
                **mask,
            }
            layers.append(layer_item)

    walk(document, [], [], 1.0)
    if not layers:
        raise ValueError("PSD contains no visible layers with independently readable pixel data.")
    if len(layers) > MAX_LAYERS:
        raise ValueError(f"PSD contains more than {MAX_LAYERS} visible raster layers.")

    metadata = {
        "schema": "symbiotyc.psd-tools-layer-export.v2",
        "sourceName": Path(source_name).name,
        "canvas": {"width": width, "height": height},
        "sourceColorMode": str(getattr(document, "color_mode", "unknown")),
        "sourceDepth": depth,
        "pngBitDepth": depth,
        "engine": "psd-tools",
        "pixelAccess": "Layer.numpy()" if depth == 16 else "Layer.topil()",
        "compositing": False,
        "imageMagick": False,
        "layerCount": len(layers),
        "groupCount": len(groups),
        "layers": layers,
        "groups": groups,
        "skippedLayers": skipped,
        "exportPolicy": {
            "hiddenLayers": "excluded",
            "layerPixels": "stored per-layer RGBA pixels; no layer.composite()",
            "alpha": "source alpha preserved in PNG",
            "layerOpacity": "recorded as metadata and Spine slot alpha; not baked into PNG",
            "masks": "exported as separate PNG sidecars; not flattened into layer PNG",
            "effects": "not rendered or baked",
            "blendModes": "recorded as metadata; not composited",
            "clipping": "recorded as metadata; not composited",
            "cropping": "none; PNG dimensions equal original layer bounds",
        },
    }
    (output_dir / "metadata.json").write_text(
        json.dumps(metadata, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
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
        from psd_tools import PSDImage
        document = PSDImage.open(args.source)
        if args.output_dir.exists():
            shutil.rmtree(args.output_dir)
        metadata = export_document(document, args.output_dir, args.source.name)
    except Exception as error:
        print(f"PSD_LAYER_EXPORT_FAILED: {error}", file=sys.stderr)
        return 1
    print(json.dumps({
        "status": "exported",
        "engine": metadata["engine"],
        "layerCount": metadata["layerCount"],
        "groupCount": metadata["groupCount"],
        "canvas": metadata["canvas"],
        "skippedLayerCount": len(metadata["skippedLayers"]),
    }))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
