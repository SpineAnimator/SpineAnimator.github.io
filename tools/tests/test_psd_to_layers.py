import json
import tempfile
import unittest
from pathlib import Path

from PIL import Image

from psd_to_layers import export_document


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
                FakeDocument([top, hidden, bottom]), output, "sample.psd"
            )
            self.assertEqual([item["name"] for item in metadata["layers"]], ["Bottom", "Top"])
            self.assertEqual(metadata["schema"], "symbiotyc.psd-tools-export.v1")
            self.assertTrue((output / "composite.png").is_file())
            self.assertTrue((output / "layer-0001.png").is_file())
            self.assertTrue((output / "layer-0002.png").is_file())
            stored = json.loads((output / "metadata.json").read_text("utf-8"))
            self.assertEqual(stored["canvas"], {"width": 2, "height": 2})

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
