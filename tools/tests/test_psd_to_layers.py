import hashlib
import json
import os
import struct
import sys
import subprocess
import shutil
import tempfile
import zlib

import numpy as np
import unittest
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from PIL import Image
from psd_to_layers import export_document
from package_psd2spine import package


class FakeMask:
    bbox = (0, 0, 2, 2)
    def __init__(self, image):
        self.image = image
    def topil(self):
        return self.image.copy()


class FakeLayer:
    def __init__(self, name, color, visible=True, kind="pixel", bbox=(0, 0, 2, 2), opacity=255, mask=None):
        self.name = name
        self.visible = visible
        self.kind = kind
        self.bbox = bbox
        self.opacity = opacity
        self.blend_mode = "normal"
        self.clipping = False
        self.mask = FakeMask(mask) if mask else None
        self._image = Image.new("RGBA", (bbox[2] - bbox[0], bbox[3] - bbox[1]), color)
    def is_group(self):
        return False
    def topil(self, channel=None, apply_icc=True):
        return self._image.copy() if channel is None else None
    def has_effects(self):
        return False
    def has_vector_mask(self):
        return False


class FakeGroup(list):
    def __init__(self, name, children, bbox=(0, 0, 2, 2), opacity=255):
        super().__init__(children)
        self.name = name
        self.visible = True
        self.kind = "group"
        self.bbox = bbox
        self.opacity = opacity
        self.blend_mode = "pass through"
        self.clipping = False
        self.mask = None
    def is_group(self):
        return True
    def has_effects(self):
        return False
    def has_vector_mask(self):
        return False


class FakeDocument(list):
    width = 2
    height = 2
    color_mode = "RGB"


class FakeDeepLayer(FakeLayer):
    def numpy(self, channel=None, real_mask=True):
        return np.array([
            [[1.0, 0.5, 0.0, 0.25], [0.0, 0.25, 0.5, 1.0]],
            [[0.125, 0.25, 0.375, 0.5], [0.75, 0.875, 1.0, 0.0]],
        ], dtype=np.float32)

    def topil(self, channel=None, apply_icc=True):
        raise AssertionError("16-bit layers must use psd-tools NumPy data, not 8-bit PIL conversion")


class RawPsdExportTests(unittest.TestCase):
    def test_exports_visible_layers_as_raw_rgba_without_compositing(self):
        bottom = FakeLayer("Bottom", (0, 0, 255, 255))
        hidden = FakeLayer("Hidden", (0, 255, 0, 255), visible=False)
        top = FakeLayer("Top", (255, 0, 0, 128))
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp)
            metadata = export_document(FakeDocument([bottom, hidden, top]), output, "sample.psd")
            self.assertEqual([item["name"] for item in metadata["layers"]], ["Bottom", "Top"])
            self.assertEqual(metadata["schema"], "symbiotyc.psd-tools-layer-export.v2")
            self.assertEqual(metadata["engine"], "psd-tools")
            self.assertFalse((output / "composite.png").exists())
            self.assertTrue((output / "layers/layer-0001.png").is_file())
            self.assertTrue((output / "layers/layer-0002.png").is_file())
            raw = Image.open(output / "layers/layer-0002.png").convert("RGBA")
            self.assertEqual(raw.getpixel((0, 0)), (255, 0, 0, 128))
            stored = json.loads((output / "metadata.json").read_text("utf-8"))
            self.assertEqual(stored["canvas"], {"width": 2, "height": 2})
            self.assertFalse(stored["compositing"])

    def test_exports_pixel_masks_separately_and_keeps_layer_png_untouched(self):
        mask = Image.new("L", (2, 2), 128)
        layer = FakeLayer("Masked", (10, 20, 30, 255), mask=mask)
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp)
            metadata = export_document(FakeDocument([layer]), output, "mask.psd")
            self.assertEqual(metadata["layers"][0]["maskFile"], "masks/layer-0001-mask.png")
            self.assertEqual(Image.open(output / "layers/layer-0001.png").getpixel((0, 0)), (10, 20, 30, 255))
            self.assertEqual(Image.open(output / "masks/layer-0001-mask.png").convert("L").getpixel((0, 0)), 128)

    def test_group_hierarchy_and_opacity_are_preserved(self):
        child = FakeLayer("Head", (30, 40, 50, 255))
        group = FakeGroup("Character", [child], opacity=128)
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp)
            metadata = export_document(FakeDocument([group]), output, "group.psd")
            self.assertEqual(metadata["groups"][0]["id"], "group-0001")
            self.assertEqual(metadata["layers"][0]["hierarchyIds"], ["group-0001"])
            self.assertAlmostEqual(metadata["layers"][0]["opacity"], 128 / 255, places=5)

    @unittest.skipUnless(os.environ.get("REAL_PSD_FIXTURE"), "real PSD fixture is not configured")
    def test_extracts_real_psd_without_image_magick_or_composite(self):
        from psd_tools import PSDImage
        source = Path(os.environ["REAL_PSD_FIXTURE"])
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp)
            document = PSDImage.open(source)
            metadata = export_document(document, output, source.name)
            self.assertEqual(metadata["engine"], "psd-tools")
            self.assertGreaterEqual(metadata["layerCount"], 1)
            self.assertFalse((output / "composite.png").exists())
            self.assertTrue((output / "metadata.json").is_file())
            for layer in metadata["layers"]:
                image_path = output / layer["file"]
                self.assertTrue(image_path.is_file())
                with Image.open(image_path) as image:
                    self.assertEqual(image.size, (layer["width"], layer["height"]))
            source_hash = hashlib.sha256(source.read_bytes()).hexdigest()
            archive_path = output / "real-psd-spine.zip"
            manifest = package(output, archive_path, source_hash)
            self.assertTrue(manifest["validation"]["passed"])
            with zipfile.ZipFile(archive_path) as archive:
                self.assertIsNone(archive.testzip())
                self.assertIn("skeleton.json", archive.namelist())
                self.assertIn("skeleton.atlas", archive.namelist())
                self.assertIn("layers_manifest.json", archive.namelist())
                self.assertNotIn("composite.png", archive.namelist())

    @unittest.skipUnless(os.environ.get("REAL_PSD_16_FIXTURE"), "real 16-bit PSD fixture is not configured")
    def test_exports_real_16_bit_psd_to_lossless_png16_spine_zip(self):
        from psd_tools import PSDImage
        source = Path(os.environ["REAL_PSD_16_FIXTURE"])
        document = PSDImage.open(source)
        self.assertEqual(document.depth, 16)
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp)
            metadata = export_document(document, output, source.name)
            self.assertEqual(metadata["sourceDepth"], 16)
            self.assertEqual(metadata["pngBitDepth"], 16)
            self.assertGreaterEqual(metadata["layerCount"], 1)
            for layer in metadata["layers"]:
                image_path = output / layer["file"]
                self.assertTrue(image_path.is_file())
                with Image.open(image_path) as image:
                    self.assertEqual(image.size, (layer["width"], layer["height"]))
                if shutil.which("identify"):
                    image_depth = subprocess.check_output(
                        ["identify", "-format", "%z", str(image_path)], text=True
                    )
                    self.assertEqual(int(image_depth), 16)
            source_hash = hashlib.sha256(source.read_bytes()).hexdigest()
            archive_path = output / "real-16bit-psd-spine.zip"
            manifest = package(output, archive_path, source_hash)
            self.assertTrue(manifest["validation"]["passed"])
            with zipfile.ZipFile(archive_path) as archive:
                self.assertIsNone(archive.testzip())
                names = archive.namelist()
                self.assertIn("skeleton.json", names)
                self.assertIn("skeleton.atlas", names)
                self.assertIn("layers_manifest.json", names)
                self.assertEqual(
                    len([name for name in names if name.startswith("images/") and name.endswith(".png")]),
                    metadata["layerCount"],
                )

    def test_exports_16_bit_layer_pixels_to_lossless_rgba16_png(self):
        document = FakeDocument([FakeDeepLayer("Deep layer", (0, 0, 0, 255))])
        document.depth = 16
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp)
            metadata = export_document(document, output, "sixteen-bit.psd")
            encoded = (output / metadata["layers"][0]["file"]).read_bytes()
            self.assertEqual(encoded[:8], b"\x89PNG\r\n\x1a\n")
            offset = 8
            idat = bytearray()
            bit_depth = color_type = None
            while offset < len(encoded):
                length = struct.unpack(">I", encoded[offset:offset + 4])[0]
                kind = encoded[offset + 4:offset + 8]
                payload = encoded[offset + 8:offset + 8 + length]
                if kind == b"IHDR":
                    bit_depth, color_type = payload[8], payload[9]
                elif kind == b"IDAT":
                    idat.extend(payload)
                offset += 12 + length
            self.assertEqual(bit_depth, 16)
            self.assertEqual(color_type, 6)
            scanlines = zlib.decompress(bytes(idat))
            row_bytes = 2 * 4 * 2
            rows = []
            for row in range(2):
                start = row * (row_bytes + 1)
                self.assertEqual(scanlines[start], 0)
                rows.append(scanlines[start + 1:start + 1 + row_bytes])
            pixels = np.frombuffer(b"".join(rows), dtype=">u2").reshape((2, 2, 4))
            self.assertEqual(pixels[0, 0].tolist(), [65535, 32768, 0, 16384])
            self.assertEqual(metadata["sourceDepth"], 16)
            self.assertEqual(metadata["pngBitDepth"], 16)
            self.assertEqual(metadata["layers"][0]["width"], 2)
            self.assertEqual(metadata["layers"][0]["height"], 2)
            with Image.open(output / metadata["layers"][0]["file"]) as png:
                self.assertEqual(png.format, "PNG")
                self.assertEqual(png.size, (2, 2))
            if shutil.which("identify"):
                image_depth = subprocess.check_output(
                    ["identify", "-format", "%z", str(output / metadata["layers"][0]["file"])],
                    text=True,
                )
                self.assertEqual(int(image_depth), 16)
            self.assertFalse(metadata["compositing"])

    def test_rejects_32_bit_document_instead_of_clipping_hdr_values(self):
        document = FakeDocument([FakeLayer("Layer", (0, 0, 0, 255))])
        document.depth = 32
        with tempfile.TemporaryDirectory() as temp:
            with self.assertRaisesRegex(ValueError, "32-bit PSD/PSB"):
                export_document(document, Path(temp), "thirty-two-bit.psd")

    def test_rejects_documents_over_pixel_budget(self):
        document = FakeDocument([])
        document.width = 6000
        document.height = 5000
        with tempfile.TemporaryDirectory() as temp:
            with self.assertRaisesRegex(ValueError, "25 megapixels"):
                export_document(document, Path(temp), "large.psd")

    def test_rejects_documents_without_visible_layers(self):
        with tempfile.TemporaryDirectory() as temp:
            with self.assertRaisesRegex(ValueError, "no visible layers"):
                export_document(
                    FakeDocument([FakeLayer("Hidden", (0, 0, 0, 0), visible=False)]),
                    Path(temp), "empty.psd"
                )


if __name__ == "__main__":
    unittest.main()
