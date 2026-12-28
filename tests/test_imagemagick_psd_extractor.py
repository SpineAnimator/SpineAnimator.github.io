import json
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
from imagemagick_psd_extractor import extract, parse_identify_records, safe_name, validate_header


class ExtractorContractTests(unittest.TestCase):
    def test_parses_composite_and_layer_geometry(self):
        rows = parse_identify_records('0\t918\t657\t+0\t+0\n1\t948\t750\t-8\t-43\n')
        self.assertEqual(rows[1], {'scene': 1, 'width': 948, 'height': 750, 'x': -8, 'y': -43})

    def test_rejects_missing_composite_scene(self):
        with self.assertRaisesRegex(ValueError, 'PSD_COMPOSITE_SCENE_MISSING'):
            parse_identify_records('1\t10\t10\t+0\t+0\n')

    def test_sanitizes_layer_filename_without_losing_fallback(self):
        self.assertEqual(safe_name('../bad:name', 'layer_1'), 'bad_name')
        self.assertEqual(safe_name('///', 'layer_1'), 'layer_1')

    def test_accepts_psb_version_two_header(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'large.psb'
            header = bytearray(26)
            header[0:4] = b'8BPS'
            header[4:6] = (2).to_bytes(2, 'big')
            header[12:14] = (4).to_bytes(2, 'big')
            header[14:18] = (657).to_bytes(4, 'big')
            header[18:22] = (918).to_bytes(4, 'big')
            header[22:24] = (8).to_bytes(2, 'big')
            header[24:26] = (3).to_bytes(2, 'big')
            path.write_bytes(header)
            self.assertEqual(validate_header(path), (918, 657))


    @unittest.skipUnless(shutil.which('convert') and shutil.which('identify'), 'ImageMagick CLI is unavailable')
    def test_extracts_a_real_multilayer_psd_and_builds_a_valid_zip(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            red = root / 'red.png'
            blue = root / 'blue.png'
            source = root / 'fixture.psd'
            output = root / 'fixture_layers.zip'
            from PIL import Image, ImageDraw
            for path, color, box in [
                (red, (255, 0, 0, 255), (0, 0, 3, 3)),
                (blue, (0, 0, 255, 255), (4, 4, 7, 7)),
            ]:
                image = Image.new('RGBA', (8, 8), (0, 0, 0, 0))
                ImageDraw.Draw(image).rectangle(box, fill=color)
                image.save(path)
            subprocess.run(['convert', str(red), str(blue), str(source)], check=True)
            manifest = extract(source, output)
            self.assertGreaterEqual(manifest['layer_count'], 2)
            self.assertEqual(manifest['source']['canvas'], {'width': 8, 'height': 8})
            with zipfile.ZipFile(output) as archive:
                self.assertIsNone(archive.testzip())
                self.assertIn('layers_manifest.json', archive.namelist())
                self.assertIn('composite_preview.png', archive.namelist())
                stored = json.loads(archive.read('layers_manifest.json'))
                self.assertEqual(stored['layer_count'], manifest['layer_count'])

    def test_rejects_non_psd_signature(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'bad.psd'
            path.write_bytes(b'not-a-psd-file-that-is-long-enough')
            with self.assertRaisesRegex(ValueError, 'PSD_SIGNATURE_INVALID'):
                validate_header(path)


if __name__ == '__main__':
    unittest.main()
