#!/usr/bin/env python3
"""Package server-rendered PSD/PSB layer images as a validated Spine 4.3 ZIP."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import zipfile
from pathlib import Path
from typing import Any

from PIL import Image, ImageChops, ImageStat

MAX_PIXELS = 25_000_000
MAX_LAYERS = 250
ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$")


def fail(message: str) -> None:
    raise ValueError(message)


def alpha_stats(image: Image.Image) -> dict[str, int]:
    alpha = image.getchannel("A")
    histogram = alpha.histogram()
    total = image.width * image.height
    transparent = histogram[0]
    opaque = histogram[255]
    return {
        "totalPixels": total,
        "nonTransparentPixels": total - transparent,
        "opaquePixels": opaque,
        "partialAlphaPixels": total - transparent - opaque,
    }


def alpha_bounds(image: Image.Image) -> tuple[int, int, int, int] | None:
    return image.getchannel("A").getbbox()


def compose_layers(canvas_size: tuple[int, int], layers: list[dict[str, Any]]) -> Image.Image:
    output = Image.new("RGBA", canvas_size, (0, 0, 0, 0))
    for item in layers:
        layer = Image.open(item["file"]).convert("RGBA")
        bounds = item["bounds"]
        output.alpha_composite(layer, (bounds["x"], bounds["y"]))
    return output


def compare_composition(actual: Image.Image, expected: Image.Image) -> dict[str, float]:
    if actual.size != expected.size:
        fail("ImageMagick composite dimensions do not match the PSD canvas.")
    difference = ImageChops.difference(actual, expected)
    mean_error = sum(ImageStat.Stat(difference).mean) / (4 * 255)
    channels = difference.split()
    maximum = ImageChops.lighter(ImageChops.lighter(channels[0], channels[1]),
                                 ImageChops.lighter(channels[2], channels[3]))
    changed = maximum.point(lambda value: 255 if value > 2 else 0)
    changed_ratio = ImageStat.Stat(changed).mean[0] / 255
    return {
        "meanAbsoluteError": round(mean_error, 8),
        "changedPixelRatio": round(changed_ratio, 8),
        "compositionParity": round(1 - changed_ratio, 8),
    }


def unique_bone_name(name: str, used: set[str]) -> str:
    base = re.sub(r"[^A-Za-z0-9_.-]+", "_", str(name or "group")).strip("_")[:60] or "group"
    candidate = base
    suffix = 2
    while candidate in used:
        candidate = f"{base}_{suffix}"
        suffix += 1
    used.add(candidate)
    return candidate


def build_spine_files(width: int, height: int, layers: list[dict[str, Any]]) -> tuple[dict[str, Any], str]:
    bones: list[dict[str, Any]] = [{"name": "root"}]
    slots: list[dict[str, Any]] = []
    attachments: dict[str, dict[str, Any]] = {}
    bone_by_path: dict[tuple[str, ...], str] = {(): "root"}
    used_bones = {"root"}

    for item in layers:
        path = tuple(item.get("hierarchy") or [])
        identity_path = tuple(item.get("hierarchyIds") or path)
        if len(identity_path) != len(path):
            fail(f"Layer {item.get('name', item['id'])!r} has mismatched group identity metadata.")
        parent = "root"
        for depth in range(1, len(path) + 1):
            prefix = identity_path[:depth]
            if prefix not in bone_by_path:
                bone_name = unique_bone_name(path[depth - 1], used_bones)
                bones.append({"name": bone_name, "parent": parent})
                bone_by_path[prefix] = bone_name
            parent = bone_by_path[prefix]

        layer_id = item["id"]
        bounds = item["bounds"]
        x = bounds["x"] + bounds["width"] / 2 - width / 2
        y = height / 2 - (bounds["y"] + bounds["height"] / 2)
        slots.append({"name": layer_id, "bone": parent, "attachment": layer_id})
        attachments[layer_id] = {
            layer_id: {
                "type": "region",
                "path": layer_id,
                "x": round(x, 4),
                "y": round(y, 4),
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
        bounds = item["bounds"]
        layer_id = item["id"]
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


def package(input_dir: Path, output_zip: Path, source_sha256: str = "",
            minimum_parity: float = 0.95) -> dict[str, Any]:
    metadata_path = input_dir / "metadata.json"
    composite_path = input_dir / "composite.png"
    if not metadata_path.is_file() or not composite_path.is_file():
        fail("Native PSD renderer output must include metadata.json and composite.png.")
    metadata = json.loads(metadata_path.read_text("utf-8"))
    if metadata.get("schema") != "symbiotyc.imagemagick-psd-tools-export.v1":
        fail("Unexpected native PSD renderer metadata schema.")
    canvas = metadata.get("canvas") or {}
    width, height = int(canvas.get("width", 0)), int(canvas.get("height", 0))
    if width < 1 or height < 1 or width * height > MAX_PIXELS:
        fail("PSD canvas is invalid or exceeds 25 megapixels.")
    raw_layers = metadata.get("layers")
    if not isinstance(raw_layers, list) or not 1 <= len(raw_layers) <= MAX_LAYERS:
        fail("Native PSD export must contain 1..250 visible layer units.")

    composite = Image.open(composite_path).convert("RGBA")
    if composite.size != (width, height):
        fail("PSD composite dimensions do not match metadata canvas.")

    images_dir = input_dir / "images"
    images_dir.mkdir(parents=True, exist_ok=True)
    prepared: list[dict[str, Any]] = []
    manifest_layers: list[dict[str, Any]] = []
    duplicate_hashes: dict[str, str] = {}
    bounds_by_id: list[tuple[str, dict[str, int]]] = []
    seen_layer_ids: set[str] = set()
    seen_source_files: set[str] = set()
    resolved_input_dir = input_dir.resolve()

    for index, raw in enumerate(raw_layers):
        layer_id = str(raw.get("id", ""))
        if not ID_RE.fullmatch(layer_id):
            fail(f"Invalid layer ID at index {index}: {layer_id!r}")
        if layer_id in seen_layer_ids:
            fail(f"Duplicate PSD layer ID: {layer_id!r}")
        seen_layer_ids.add(layer_id)

        name = str(raw.get("name") or layer_id)
        source_filename = str(raw.get("file") or f"layer-{index + 1:04d}.png")
        if not re.fullmatch(r"layer-\d{4}\.png", source_filename):
            fail(f"Unsafe PSD layer image filename: {source_filename!r}")
        if source_filename in seen_source_files:
            fail(f"Duplicate PSD layer image filename: {source_filename!r}")
        seen_source_files.add(source_filename)
        source_file = input_dir / source_filename
        if source_file.is_symlink() or source_file.resolve().parent != resolved_input_dir:
            fail(f"Unsafe PSD layer image path: {source_filename!r}")
        if not source_file.is_file():
            fail(f"Native PSD renderer output is missing {source_file.name}.")
        image = Image.open(source_file).convert("RGBA")
        if image.size != (width, height):
            fail(f"Layer {name!r} is not exported on the full PSD canvas.")
        crop = alpha_bounds(image)
        if crop is None:
            manifest_layers.append({
                "index": index, "id": layer_id, "name": name, "empty": True,
                "bounds": None, "alphaStats": alpha_stats(image), "role": "empty",
                "links": list(raw.get("sourceLayerIds") or [layer_id]),
                "hierarchy": list(raw.get("hierarchy") or []),
                "hierarchyIds": list(raw.get("hierarchyIds") or raw.get("hierarchy") or []),
                "overlaps": [],
            })
            continue

        left, top, right, bottom = crop
        cropped = image.crop(crop)
        bounds = {"x": left, "y": top, "width": right - left, "height": bottom - top}
        image_path = images_dir / f"{layer_id}.png"
        cropped.save(image_path, format="PNG", optimize=False)
        digest = hashlib.sha256(image_path.read_bytes()).hexdigest()
        duplicate_of = duplicate_hashes.get(digest)
        duplicate_hashes.setdefault(digest, layer_id)

        overlaps = []
        for other_id, other_bounds in bounds_by_id:
            overlap_left = max(bounds["x"], other_bounds["x"])
            overlap_top = max(bounds["y"], other_bounds["y"])
            overlap_right = min(bounds["x"] + bounds["width"], other_bounds["x"] + other_bounds["width"])
            overlap_bottom = min(bounds["y"] + bounds["height"], other_bounds["y"] + other_bounds["height"])
            if overlap_right > overlap_left and overlap_bottom > overlap_top:
                overlaps.append({
                    "layerId": other_id,
                    "boundingBoxOverlapPixels": (overlap_right - overlap_left) * (overlap_bottom - overlap_top),
                })
        bounds_by_id.append((layer_id, bounds))

        item = {
            "index": len(prepared),
            "id": layer_id,
            "name": name,
            "path": f"images/{layer_id}.png",
            "bounds": bounds,
            "hierarchy": list(raw.get("hierarchy") or []),
            "hierarchyIds": list(raw.get("hierarchyIds") or raw.get("hierarchy") or []),
            "sourceLayerIds": list(raw.get("sourceLayerIds") or [layer_id]),
            "role": str(raw.get("role") or "unclassified"),
            "links": list(raw.get("links") or raw.get("sourceLayerIds") or [layer_id]),
            "alphaStats": alpha_stats(cropped),
            "sha256": digest,
            "duplicateOf": duplicate_of,
            "overlaps": overlaps,
            "rasterizedBy": "ImageMagick",
        }
        prepared.append({"file": image_path, "bounds": bounds, **item})
        manifest_layers.append(item)

    if not prepared:
        fail("No non-empty visible PSD layer pixels were exported.")
    recomposed = compose_layers((width, height), prepared)
    parity = compare_composition(recomposed, composite)
    if parity["compositionParity"] < minimum_parity or parity["meanAbsoluteError"] > 0.02:
        fail(
            "PSD layer composition parity failed: "
            f"pixel parity={parity['compositionParity']:.4f}, "
            f"mean absolute error={parity['meanAbsoluteError']:.4f}; "
            f"required pixel parity >= {minimum_parity:.2f} and mean error <= 0.02."
        )

    spine, atlas = build_spine_files(width, height, prepared)
    psd2json = {
        "schema": "symbiotyc.psd2spine.v1",
        "sourceName": str(metadata.get("sourceName") or "source.psd"),
        "canvas": {"width": width, "height": height},
        "layers": [
            {
                "id": item["id"], "name": item["name"], "path": item["path"],
                "bounds": item["bounds"], "hierarchy": item["hierarchy"],
                "hierarchyIds": item["hierarchyIds"],
                "sourceLayerIds": item["sourceLayerIds"],
            } for item in prepared
        ],
    }
    manifest = {
        "schema": "symbiotyc.psd2spine.manifest.v1",
        "source": {
            "name": str(metadata.get("sourceName") or "source.psd"),
            "sha256": source_sha256 or None,
            "engine": "imagemagick+psd-tools",
            "canvas": {"width": width, "height": height},
        },
        "spine": "4.3.26",
        "layerCount": len(prepared),
        "emptyLayerCount": sum(1 for item in manifest_layers if item.get("empty")),
        "layers": manifest_layers,
        "validation": {
            **parity,
            "minimumRequiredParity": minimum_parity,
            "passed": True,
            "sourceCompositeCompared": True,
            "layerStylesAndMasks": "parsed by psd-tools and rasterized by ImageMagick; unsupported effects are rejected by composition parity",
        },
    }
    validation = {
        "status": "passed",
        "composition": parity,
        "checks": {
            "sourceHashPresent": bool(source_sha256),
            "allImagesReferenced": True,
            "uniqueLayerIds": True,
            "noUnsafePaths": True,
            "spineVersion": "4.3.26",
        },
    }

    output_zip.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output_zip, "w", compression=zipfile.ZIP_STORED) as archive:
        archive.writestr("skeleton.json", json.dumps(spine, ensure_ascii=False, separators=(",", ":")))
        archive.writestr("skeleton.atlas", atlas)
        archive.writestr("psd2json.json", json.dumps(psd2json, ensure_ascii=False, separators=(",", ":")))
        archive.writestr("layers_manifest.json", json.dumps(manifest, ensure_ascii=False, separators=(",", ":")))
        archive.writestr("validation.json", json.dumps(validation, ensure_ascii=False, separators=(",", ":")))
        archive.write(composite_path, "composite.png")
        for item in prepared:
            archive.write(item["file"], item["path"])
    return manifest


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("input_dir", type=Path)
    parser.add_argument("output_zip", type=Path)
    parser.add_argument("--source-sha256", default="")
    parser.add_argument("--minimum-parity", type=float, default=0.95)
    args = parser.parse_args()
    try:
        manifest = package(args.input_dir, args.output_zip, args.source_sha256, args.minimum_parity)
    except Exception as error:
        print(f"PSD2SPINE_PACKAGE_FAILED: {error}", file=sys.stderr)
        return 1
    print(json.dumps({
        "status": "passed",
        "output": str(args.output_zip),
        "layerCount": manifest["layerCount"],
        "compositionParity": manifest["validation"]["compositionParity"],
        "sha256": hashlib.sha256(args.output_zip.read_bytes()).hexdigest(),
    }))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
