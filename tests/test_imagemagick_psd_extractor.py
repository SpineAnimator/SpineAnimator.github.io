import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
from imagemagick_psd_extractor import parse_identify_records, safe_name, validate_header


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

    def test_rejects_non_psd_signature(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'bad.psd'
            path.write_bytes(b'not-a-psd-file-that-is-long-enough')
            with self.assertRaisesRegex(ValueError, 'PSD_SIGNATURE_INVALID'):
                validate_header(path)


if __name__ == '__main__':
    unittest.main()
