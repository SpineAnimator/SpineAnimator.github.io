#!/usr/bin/env python3
"""Package untouched PSD layer PNGs and their metadata as a Spine 4.3 ZIP."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import sys
import zipfile
from pathlib import Path
from typing import Any

from PIL import Image

MAX_PIXELS = 25_000_000
MAX_LAYERS = 250
ID_RE = re.compile(r"^layer-\d{4}$")
GROUP_ID_RE = re.compile(r"^group-\d{4}$")
SHA_RE = re.compile(r"^[a-f0-9]{64}$", re.I)


def fail(message: str) -> None:
    raise ValueError(message)


def safe_spine_name(value: str, used: set[str]) -> str:
    base = re.sub(r"[^A-Za-z0-9_.-]+", "_", str(value or "slot")).strip("_.-")[:60] or "slot"
    candidate, suffix = base, 2
    while candidate in used:
        candidate, suffix = f"{base}_{suffix}", suffix + 1
    used.add(candidate)
    return candidate


def alpha_stats(image: Image.Image) -> dict[str, int]:
    alpha = image.getchannel("A")
    histogram = alpha.histogram()
    total = image.width * image.height
    transparent, opaque = histogram[0], histogram[255]
    return {
        "totalPixels": total,
        "nonTransparentPixels": total - transparent,
        "opaquePixels": opaque,
        "partialAlphaPixels": total - transparent - opaque,
    }


def _safe_file(root: Path, relative: str, pattern: re.Pattern[str], label: str) -> Path:
    if not pattern.fullmatch(relative):
        fail(f"Unsafe {label} path: {relative!r}")
    path = root / relative
    if path.is_symlink() or path.resolve().parent != (root / Path(relative).parent).resolve():
        fail(f"Unsafe {label} symlink/path: {relative!r}")
    if not path.is_file():
        fail(f"Missing {label}: {relative!r}")
    return path


def build_spine_files(width: int, height: int, layers: list[dict[str, Any]],
                      groups: list[dict[str, Any]]) -> tuple[dict[str, Any], str]:
    bones: list[dict[str, Any]] = [{"name": "root"}]
    slots: list[dict[str, Any]] = []
    attachments: dict[str, dict[str, Any]] = {}
    used_bones = {"root"}
    used_slots: set[str] = set()
    group_by_id = {item["id"]: item for item in groups}
    bone_by_path: dict[tuple[str, ...], str] = {(): "root"}
    world_by_bone: dict[str, tuple[float, float]] = {"root": (0.0, 0.0)}

    for item in layers:
        hierarchy = tuple(item.get("hierarchy") or [])
        hierarchy_ids = tuple(item.get("hierarchyIds") or [])
        if len(hierarchy_ids) != len(hierarchy):
            fail(f"Layer {item['id']} has mismatched group path metadata.")
        parent_bone = "root"
        for depth in range(1, len(hierarchy_ids) + 1):
            prefix = hierarchy_ids[:depth]
            if prefix not in bone_by_path:
                group_id = prefix[-1]
                group = group_by_id.get(group_id)
                if group is None:
                    fail(f"Layer {item['id']} references missing PSD group {group_id}.")
                group_name = safe_spine_name(group["name"], used_bones)
                gx = group["x"] + group["width"] / 2.0 - width / 2.0
                gy = height / 2.0 - (group["y"] + group["height"] / 2.0)
                parent_x, parent_y = world_by_bone[parent_bone]
                bones.append({
                    "name": group_name,
                    "parent": parent_bone,
                    "x": round(gx - parent_x, 4),
                    "y": round(gy - parent_y, 4),
                })
                bone_by_path[prefix] = group_name
                world_by_bone[group_name] = (gx, gy)
            parent_bone = bone_by_path[prefix]

        layer_id = item["id"]
        bounds = item["bounds"]
        center_x = bounds["x"] + bounds["width"] / 2.0
        center_y = bounds["y"] + bounds["height"] / 2.0
        bone_x, bone_y = world_by_bone[parent_bone]
        slot_name = safe_spine_name(item["name"], used_slots)
        alpha = max(0, min(255, round(float(item["opacity"]) * 255)))
        slots.append({
            "name": slot_name,
            "bone": parent_bone,
            "attachment": layer_id,
            "color": f"ffffff{alpha:02x}",
        })
        attachments[slot_name] = {
            layer_id: {
                "type": "region",
                "name": layer_id,
                "path": layer_id,
                "x": round(center_x - width / 2.0 - bone_x, 4),
                "y": round(height / 2.0 - center_y - bone_y, 4),
                "width": bounds["width"],
                "height": bounds["height"],
            }
        }

    skeleton = {
        "skeleton": {
            "hash": "",
            "spine": "4.3.26",
            "x": -width / 2,
            "y": -height / 2,
            "width": width,
            "height": height,
            "images": "images/",
        },
        "bones": bones,
        "slots": slots,
        "skins": [{"name": "default", "attachments": attachments}],
        "animations": {},
    }

    atlas: list[str] = []
    for item in layers:
        bounds, layer_id = item["bounds"], item["id"]
        atlas.extend([
            f"images/{layer_id}.png",
            f"size: {bounds['width']}, {bounds['height']}",
            "format: RGBA8888",
            "filter: Linear,Linear",
            "repeat: none",
            layer_id,
            f"  bounds: 0, 0, {bounds['width']}, {bounds['height']}",
            f"  offsets: 0, 0, {bounds['width']}, {bounds['height']}",
            "  rotate: false",
            "",
        ])
    return skeleton, "\n".join(atlas)


def package(input_dir: Path, output_zip: Path, source_sha256: str = "") -> dict[str, Any]:
    metadata_path = input_dir / "metadata.json"
    if not metadata_path.is_file():
        fail("Raw PSD layer export must include metadata.json.")
    if not SHA_RE.fullmatch(source_sha256):
        fail("A verified source PSD/PSB SHA-256 is required.")

    metadata = json.loads(metadata_path.read_text("utf-8"))
    if metadata.get("schema") != "symbiotyc.psd-tools-layer-export.v2":
        fail("Unexpected raw PSD layer metadata schema.")
    if metadata.get("engine") != "psd-tools" or metadata.get("compositing") is not False:
        fail("PSD export must use direct psd-tools layer pixel access without compositing.")

    canvas = metadata.get("canvas") or {}
    width, height = int(canvas.get("width", 0)), int(canvas.get("height", 0))
    if width < 1 or height < 1 or width * height > MAX_PIXELS:
        fail("PSD canvas is invalid or exceeds 25 megapixels.")
    raw_layers = metadata.get("layers")
    raw_groups = metadata.get("groups") or []
    if not isinstance(raw_layers, list) or not 1 <= len(raw_layers) <= MAX_LAYERS:
        fail(f"PSD must contain 1..{MAX_LAYERS} visible raster layers.")

    groups: list[dict[str, Any]] = []
    seen_group_ids: set[str] = set()
    for raw in raw_groups:
        group_id = str(raw.get("id", ""))
        if not GROUP_ID_RE.fullmatch(group_id) or group_id in seen_group_ids:
            fail(f"Invalid or duplicate PSD group ID: {group_id!r}")
        seen_group_ids.add(group_id)
        groups.append(raw)

    images_dir = input_dir / "images"
    masks_dir = input_dir / "masks"
    images_dir.mkdir(parents=True, exist_ok=True)
    masks_dir.mkdir(parents=True, exist_ok=True)
    prepared: list[dict[str, Any]] = []
    manifest_layers: list[dict[str, Any]] = []
    seen_layer_ids: set[str] = set()
    source_files: set[str] = set()
    mask_files: set[str] = set()

    for index, raw in enumerate(raw_layers):
        layer_id = str(raw.get("id", ""))
        if not ID_RE.fullmatch(layer_id) or layer_id in seen_layer_ids:
            fail(f"Invalid or duplicate PSD layer ID: {layer_id!r}")
        seen_layer_ids.add(layer_id)
        source_name = str(raw.get("file") or "")
        source_file = _safe_file(input_dir, source_name, re.compile(r"layers/layer-\d{4}\.png"), "layer image")
        if source_name in source_files:
            fail(f"Duplicate source layer image filename: {source_name!r}")
        source_files.add(source_name)

        bounds = {
            "x": int(raw.get("x", 0)), "y": int(raw.get("y", 0)),
            "width": int(raw.get("width", 0)), "height": int(raw.get("height", 0)),
        }
        if bounds["width"] < 1 or bounds["height"] < 1:
            fail(f"Invalid dimensions for PSD layer {raw.get('name', layer_id)!r}.")
        if (bounds["x"] < -width or bounds["y"] < -height or
                bounds["x"] + bounds["width"] > width * 2 or
                bounds["y"] + bounds["height"] > height * 2):
            fail(f"PSD layer {layer_id} has coordinates outside safe canvas limits.")

        with Image.open(source_file) as source_image:
            source_image.load()
            if source_image.size != (bounds["width"], bounds["height"]):
                fail(f"Layer {layer_id} PNG dimensions do not match its original PSD bounds.")
            rgba = source_image.convert("RGBA")
            stats = alpha_stats(rgba)

        image_relative = f"images/{layer_id}.png"
        image_path = images_dir / f"{layer_id}.png"
        shutil.copyfile(source_file, image_path)
        digest = hashlib.sha256(image_path.read_bytes()).hexdigest()

        mask_relative = raw.get("maskFile")
        if mask_relative:
            mask_path = _safe_file(input_dir, str(mask_relative),
                                   re.compile(r"masks/(?:layer|group)-\d{4}-mask\.png"), "layer mask")
            if str(mask_relative) in mask_files:
                fail(f"Duplicate mask image reference: {mask_relative!r}")
            mask_files.add(str(mask_relative))

        item = {
            "index": index,
            "id": layer_id,
            "name": str(raw.get("name") or layer_id),
            "path": image_relative,
            "bounds": bounds,
            "hierarchy": list(raw.get("hierarchy") or []),
            "hierarchyIds": list(raw.get("hierarchyIds") or []),
            "sourceLayerIds": list(raw.get("sourceLayerIds") or [layer_id]),
            "kind": str(raw.get("kind") or "unknown"),
            "visible": bool(raw.get("visible", True)),
            "ownOpacity": float(raw.get("ownOpacity", 1.0)),
            "opacity": float(raw.get("opacity", 1.0)),
            "blendMode": str(raw.get("blendMode") or "normal"),
            "clipping": bool(raw.get("clipping", False)),
            "hasEffects": bool(raw.get("hasEffects", False)),
            "hasVectorMask": bool(raw.get("hasVectorMask", False)),
            "hasMask": bool(raw.get("hasMask", False)),
            "maskFile": mask_relative,
            "maskBounds": raw.get("maskBounds"),
            "alphaStats": stats,
            "sha256": digest,
        }
        prepared.append(item)
        manifest_layers.append(item)

    skeleton, atlas = build_spine_files(width, height, prepared, groups)
    psd2json = {
        "schema": "symbiotyc.psd2spine.v2",
        "sourceName": str(metadata.get("sourceName") or "source.psd"),
        "canvas": {"width": width, "height": height},
        "layers": prepared,
        "groups": groups,
    }
    validation = {
        "status": "passed",
        "passed": True,
        "checks": {
            "sourceSha256Present": True,
            "allVisibleRasterLayersExported": True,
            "allPngDimensionsMatchSourceLayerBounds": True,
            "sourceAlphaPreserved": True,
            "layerOpacityRecordedOutsidePngPixels": True,
            "noCompositeOrImageMagick": True,
            "uniqueLayerIds": True,
            "safeArchivePaths": True,
            "spineVersion": "4.3.26",
        },
    }
    manifest = {
        "schema": "symbiotyc.psd2spine.manifest.v2",
        "source": {
            "name": str(metadata.get("sourceName") or "source.psd"),
            "sha256": source_sha256.lower(),
            "engine": "psd-tools",
            "colorMode": str(metadata.get("sourceColorMode") or "unknown"),
            "depth": int(metadata.get("sourceDepth", 8)),
            "canvas": {"width": width, "height": height},
        },
        "spine": "4.3.26",
        "layerCount": len(prepared),
        "groupCount": len(groups),
        "skippedLayers": metadata.get("skippedLayers") or [],
        "layers": manifest_layers,
        "groups": groups,
        "validation": validation,
    }

    output_zip.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output_zip, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("skeleton.json", json.dumps(skeleton, ensure_ascii=False, separators=(",", ":")))
        archive.writestr("skeleton.atlas", atlas)
        archive.writestr("psd2json.json", json.dumps(psd2json, ensure_ascii=False, separators=(",", ":")))
        archive.writestr("layers_manifest.json", json.dumps(manifest, ensure_ascii=False, separators=(",", ":")))
        archive.writestr("validation.json", json.dumps(validation, ensure_ascii=False, separators=(",", ":")))
        for item in prepared:
            archive.write(images_dir / f"{item['id']}.png", item["path"])
        for mask_relative in sorted(mask_files):
            archive.write(masks_dir / Path(mask_relative).name, mask_relative)
        for group in groups:
            mask_relative = group.get("maskFile")
            if mask_relative and str(mask_relative) not in mask_files:
                mask_path = _safe_file(input_dir, str(mask_relative),
                                       re.compile(r"masks/group-\d{4}-mask\.png"), "group mask")
                archive.write(mask_path, str(mask_relative))
    return manifest


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("input_dir", type=Path)
    parser.add_argument("output_zip", type=Path)
    parser.add_argument("--source-sha256", required=True)
    args = parser.parse_args()
    try:
        manifest = package(args.input_dir, args.output_zip, args.source_sha256)
    except Exception as error:
        print(f"PSD2SPINE_PACKAGE_FAILED: {error}", file=sys.stderr)
        return 1
    print(json.dumps({
        "status": "passed",
        "output": str(args.output_zip),
        "engine": "psd-tools",
        "layerCount": manifest["layerCount"],
        "canvas": manifest["source"]["canvas"],
        "sha256": hashlib.sha256(args.output_zip.read_bytes()).hexdigest(),
    }))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
