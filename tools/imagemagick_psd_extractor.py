#!/usr/bin/env python3
"""Extract PSD raster layers with ImageMagick; no ag-psd or Adobe runtime."""
from __future__ import annotations
import argparse, hashlib, json, os, re, shutil, struct, subprocess, sys, tempfile, zipfile
from pathlib import Path
from PIL import Image

MAX_LAYERS = 250
MAX_PIXELS = 25_000_000


def validate_header(path: Path) -> tuple[int, int]:
    with path.open('rb') as stream:
        header = stream.read(26)
    if len(header) < 26 or header[:4] != b'8BPS':
        raise ValueError('PSD_SIGNATURE_INVALID')
    version = struct.unpack('>H', header[4:6])[0]
    if version not in (1, 2):
        raise ValueError('PSD_VERSION_INVALID')
    channels = struct.unpack('>H', header[12:14])[0]
    height, width = struct.unpack('>II', header[14:22])
    depth = struct.unpack('>H', header[22:24])[0]
    color_mode = struct.unpack('>H', header[24:26])[0]
    if not channels or not width or not height or width * height > MAX_PIXELS or depth not in (8, 16, 32) or color_mode not in (0, 1, 2, 3, 4, 7, 8, 9):
        raise ValueError('PSD_HEADER_UNSUPPORTED')
    return width, height


def safe_name(value: str, fallback: str) -> str:
    value = re.sub(r'[\\/:*?"<>|\x00-\x1f\x7f]+', '_', value).strip(' ._')
    return (value[:100] or fallback)


def parse_identify_records(output: str) -> list[dict]:
    records = []
    for line in output.splitlines():
        fields = line.split('\t')
        if len(fields) != 5:
            raise ValueError('IMAGEMAGICK_IDENTIFY_OUTPUT_INVALID')
        scene, width, height, x, y = fields
        records.append({'scene': int(scene), 'width': int(width), 'height': int(height),
                        'x': int(x), 'y': int(y)})
    if not records or records[0]['scene'] != 0:
        raise ValueError('PSD_COMPOSITE_SCENE_MISSING')
    if len(records) - 1 > MAX_LAYERS:
        raise ValueError('PSD_LAYER_LIMIT_EXCEEDED')
    return records


def run_magick(args: list[str]) -> str:
    command = args
    executable = args[0]
    if executable == 'magick' and not shutil.which(executable):
        operation = args[1] if len(args) > 1 else ''
        fallback = shutil.which('identify' if operation == 'identify' else 'convert')
        if not fallback:
            raise ValueError('IMAGEMAGICK_EXECUTABLE_NOT_FOUND')
        command = [fallback, *args[2:]] if operation == 'identify' else [fallback, *args[1:]]
    result = subprocess.run(command, check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    return result.stdout


def extract(source: Path, output: Path, magick: str = 'magick') -> dict:
    canvas_width, canvas_height = validate_header(source)
    source_sha = hashlib.sha256(source.read_bytes()).hexdigest()
    identify = run_magick([magick, 'identify', '-format', '%[scene]\t%w\t%h\t%X\t%Y\n', str(source)])
    records = parse_identify_records(identify)
    if len(records) < 2:
        raise ValueError('PSD_HAS_NO_EXTRACTABLE_LAYERS')
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='psd-imagemagick-') as temp:
        root = Path(temp)
        composite = root / 'composite_preview.png'
        run_magick([magick, f'{source}[0]', '-alpha', 'on', '-depth', '8', f'PNG32:{composite}'])
        layers = []
        for index, record in enumerate(records[1:], start=1):
            scene = record['scene']
            label = run_magick([magick, 'identify', '-format', '%[label]', f'{source}[{scene}]']).strip()
            name = safe_name(label, f'layer_{index:03d}')
            filename = f'{index:03d}_{name}.png'
            target = root / filename
            run_magick([magick, f'{source}[{scene}]', '-alpha', 'on', '-depth', '8', f'PNG32:{target}'])
            with Image.open(target) as image:
                rgba = image.convert('RGBA')
                hist = rgba.getchannel('A').histogram()
                transparent, partial, opaque = hist[0], sum(hist[1:255]), hist[255]
                width, height = rgba.size
            layers.append({
                'index': index, 'name': label or name, 'file': filename,
                'width': width, 'height': height, 'x': record['x'], 'y': record['y'],
                'bounds': {'left': record['x'], 'top': record['y'],
                           'right': record['x'] + width, 'bottom': record['y'] + height},
                'alpha': {'transparent_pixels': transparent, 'partial_pixels': partial,
                          'opaque_pixels': opaque,
                          'nontransparent_ratio': round((partial + opaque) / max(1, width * height), 6),
                          'empty': partial + opaque == 0},
                'sha256': hashlib.sha256(target.read_bytes()).hexdigest()
            })
        with Image.open(composite) as image:
            if image.size != (canvas_width, canvas_height):
                raise ValueError('PSD_COMPOSITE_DIMENSIONS_MISMATCH')
        manifest = {
            'schema': 'symbiotyc.psd.layers.v1',
            'source': {'fileName': source.name, 'sha256': source_sha,
                       'canvas': {'width': canvas_width, 'height': canvas_height}},
            'method': 'ImageMagick PSD decoder; no ag-psd, Photopea or Adobe runtime',
            'composite_preview': 'composite_preview.png',
            'layer_count': len(layers), 'layers': layers,
            'validation': {'status': 'extracted', 'empty_layer_count': sum(x['alpha']['empty'] for x in layers),
                           'native_spine_editor': 'not_verified',
                           'photoshop_pixel_parity': 'not_measured'}
        }
        manifest_path = root / 'layers_manifest.json'
        manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:
            archive.write(composite, 'composite_preview.png')
            archive.write(manifest_path, 'layers_manifest.json')
            for layer in layers:
                archive.write(root / layer['file'], layer['file'])
        with zipfile.ZipFile(output) as archive:
            bad = archive.testzip()
            if bad:
                raise ValueError('ZIP_INTEGRITY_FAILED:' + bad)
    return manifest


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--magick', default=os.environ.get('MAGICK_BINARY', 'magick'))
    args = parser.parse_args()
    has_magick7 = shutil.which(args.magick) or Path(args.magick).is_file()
    has_magick6 = shutil.which('identify') and shutil.which('convert')
    if not has_magick7 and not has_magick6:
        parser.error('ImageMagick executable was not found')
    try:
        manifest = extract(args.source, args.output, args.magick)
    except (ValueError, subprocess.CalledProcessError) as error:
        print(str(error), file=sys.stderr)
        return 2
    print(json.dumps({'output': str(args.output), 'layerCount': manifest['layer_count'],
                      'canvas': manifest['source']['canvas'], 'sourceSha256': manifest['source']['sha256']}))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
