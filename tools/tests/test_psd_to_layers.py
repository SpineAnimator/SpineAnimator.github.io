import hashlib
import json
import os
import sys
import subprocess
import tempfile
import unittest
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from PIL import Image

from psd_to_layers import export_document
from package_psd2spine import package


class FakeLayer:
    def __init__(self, name, color, visible=True, kind="pixel"):
        self.name = name
        self.visible = visible
        self.kind = kind
        self._color = color

    def composite(self, viewport=None, force=False):
        width, height = viewport[2], viewport[3]
        return Image.new("RGBA", (width, height), self._color)


class FakeDocument(list):
    width = 2
    height = 2

    def composite(self, ignore_preview=False, force=False):
        return Image.new("RGBA", (self.width, self.height), (0, 0, 0, 0))


class NativePsdExportTests(unittest.TestCase):
    def test_exports_visible_layers_bottom_to_top_and_excludes_hidden_layers(self):
        top = FakeLayer("Top", (255, 0, 0, 128))
        hidden = FakeLayer("Hidden", (0, 255, 0, 255), visible=False)
        bottom = FakeLayer("Bottom", (0, 0, 255, 255))
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp)
            metadata = export_document(
                FakeDocument([bottom, hidden, top]), output, "sample.psd"
            )
            self.assertEqual([item["name"] for item in metadata["layers"]], ["Bottom", "Top"])
            self.assertEqual(metadata["schema"], "symbiotyc.imagemagick-psd-tools-export.v1")
            self.assertEqual(metadata["engine"], "imagemagick+psd-tools")
            self.assertTrue((output / "composite.png").is_file())
            self.assertTrue((output / "layer-0001.png").is_file())
            self.assertTrue((output / "layer-0002.png").is_file())
            stored = json.loads((output / "metadata.json").read_text("utf-8"))
            self.assertEqual(stored["canvas"], {"width": 2, "height": 2})


    @unittest.skipUnless(os.environ.get("REAL_PSD_FIXTURE"), "real PSD fixture is not configured")
    def test_converts_a_real_psd_tools_fixture_with_imagemagick(self):
        from psd_tools import PSDImage

        source = Path(os.environ["REAL_PSD_FIXTURE"])
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp)
            document = PSDImage.open(source)
            layer_diagnostics = [{
                "name": str(getattr(layer, "name", "")),
                "visible": bool(getattr(layer, "visible", True)),
                "kind": str(getattr(layer, "kind", "")),
                "blend_mode": str(getattr(layer, "blend_mode", "")),
                "opacity": getattr(layer, "opacity", None),
                "clipping": str(getattr(layer, "clipping", "")),
                "bbox": tuple(getattr(layer, "bbox", ())),
                "group": bool(layer.is_group()) if callable(getattr(layer, "is_group", None)) else False,
            } for layer in document]
            scenes = subprocess.run(
                ["identify", "-format", "%s|%m|%w|%h|%[label]\\n", str(source)],
                check=True, capture_output=True, text=True,
            ).stdout
            print("REAL_PSD_LAYER_DIAGNOSTICS", json.dumps(layer_diagnostics, default=str))
            print("REAL_PSD_IMAGEMAGICK_SCENES", scenes)
            metadata = export_document(document, output, source.name, source_path=source)
            self.assertEqual(metadata["engine"], "imagemagick+psd-tools")
            self.assertGreaterEqual(len(metadata["layers"]), 1)
            self.assertTrue((output / "composite.png").is_file())
            self.assertTrue((output / "metadata.json").is_file())
            for layer in metadata["layers"]:
                self.assertTrue((output / layer["file"]).is_file())

            source_sha256 = hashlib.sha256(source.read_bytes()).hexdigest()
            archive_path = output / "real-psd-spine.zip"
            manifest = package(output, archive_path, source_sha256)
            self.assertTrue(manifest["validation"]["passed"])
            self.assertGreaterEqual(manifest["validation"]["compositionParity"], 0.95)
            with zipfile.ZipFile(archive_path) as archive:
                self.assertIsNone(archive.testzip())
                self.assertIn("skeleton.json", archive.namelist())
                self.assertIn("skeleton.atlas", archive.namelist())
                self.assertIn("layers_manifest.json", archive.namelist())

    def test_rejects_documents_over_pixel_budget(self):
        document = FakeDocument([])
        document.width = 6000
        document.height = 5000
        with tempfile.TemporaryDirectory() as temp:
            with self.assertRaisesRegex(ValueError, "25 megapixels"):
                export_document(document, Path(temp), "large.psd")

    def test_rejects_documents_without_visible_layers(self):
        with tempfile.TemporaryDirectory() as temp:
            with self.assertRaisesRegex(ValueError, "visible layers"):
                export_document(
                    FakeDocument([FakeLayer("Hidden", (0, 0, 0, 0), visible=False)]),
                    Path(temp),
                    "empty.psd",
                )


if __name__ == "__main__":
    unittest.main()
