import json
import tempfile
import unittest
import zipfile
from pathlib import Path

from PIL import Image

from tools.package_psd2spine import package


class PackagePhotoshopToSpineTests(unittest.TestCase):
    def make_fixture(self, root: Path, mismatch: bool = False) -> None:
        width, height = 8, 8
        base = Image.new("RGBA", (width, height), (0, 0, 0, 0))
        for y in range(1, 6):
            for x in range(1, 6):
                base.putpixel((x, y), (255, 0, 0, 255))
        top = Image.new("RGBA", (width, height), (0, 0, 0, 0))
        for y in range(3, 7):
            for x in range(3, 7):
                top.putpixel((x, y), (0, 0, 255, 160))
        base.save(root / "layer-0001.png")
        top.save(root / "layer-0002.png")
        composite = Image.alpha_composite(base, top)
        if mismatch:
            for y in range(0, 4):
                for x in range(0, 4):
                    composite.putpixel((x, y), (0, 255, 0, 255))
        composite.save(root / "composite.png")
        metadata = {
            "schema": "symbiotyc.photoshop-uxp-export.v1",
            "sourceName": "fixture.psd",
            "canvas": {"width": width, "height": height},
            "layers": [
                {"id": "body", "name": "Body", "file": "layer-0001.png", "hierarchy": ["Character"]},
                {"id": "shine", "name": "Shine", "file": "layer-0002.png", "hierarchy": ["Character", "Effects"]},
            ],
        }
        (root / "metadata.json").write_text(json.dumps(metadata), encoding="utf-8")

    def test_builds_spine_4_3_json_atlas_images_and_manifest(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.make_fixture(root)
            output = root / "result.zip"
            manifest = package(root, output, "a" * 64)
            self.assertTrue(output.is_file())
            self.assertGreaterEqual(manifest["validation"]["compositionParity"], 0.95)
            with zipfile.ZipFile(output) as archive:
                names = set(archive.namelist())
                self.assertTrue({
                    "skeleton.json", "skeleton.atlas", "psd2json.json",
                    "layers_manifest.json", "validation.json", "composite.png",
                    "images/body.png", "images/shine.png",
                }.issubset(names))
                skeleton = json.loads(archive.read("skeleton.json"))
                self.assertEqual(skeleton["skeleton"]["spine"], "4.3.26")
                self.assertEqual(len(skeleton["slots"]), 2)
                self.assertEqual(skeleton["bones"][1]["name"], "Character")
                layer_manifest = json.loads(archive.read("layers_manifest.json"))
                self.assertEqual(layer_manifest["layers"][0]["bounds"], {
                    "x": 1, "y": 1, "width": 5, "height": 5
                })
                self.assertGreater(layer_manifest["layers"][1]["alphaStats"]["partialAlphaPixels"], 0)
                self.assertTrue(layer_manifest["layers"][1]["overlaps"])

    def test_fails_closed_when_layers_do_not_reproduce_photoshop_composite(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.make_fixture(root, mismatch=True)
            with self.assertRaisesRegex(ValueError, "composition parity failed"):
                package(root, root / "rejected.zip", "b" * 64)
            self.assertFalse((root / "rejected.zip").exists())


    def test_duplicate_group_names_get_distinct_bones_by_source_group_id(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            width, height = 8, 8
            first = Image.new("RGBA", (width, height), (0, 0, 0, 0))
            second = Image.new("RGBA", (width, height), (0, 0, 0, 0))
            for y in range(1, 3):
                for x in range(1, 3):
                    first.putpixel((x, y), (255, 0, 0, 255))
            for y in range(4, 6):
                for x in range(4, 6):
                    second.putpixel((x, y), (0, 0, 255, 255))
            first.save(root / "layer-0001.png")
            second.save(root / "layer-0002.png")
            Image.alpha_composite(first, second).save(root / "composite.png")
            metadata = {
                "schema": "symbiotyc.photoshop-uxp-export.v1",
                "sourceName": "duplicate-groups.psd",
                "canvas": {"width": width, "height": height},
                "layers": [
                    {
                        "id": "first", "name": "First", "file": "layer-0001.png",
                        "hierarchy": ["Effects"], "hierarchyIds": ["group-101"],
                    },
                    {
                        "id": "second", "name": "Second", "file": "layer-0002.png",
                        "hierarchy": ["Effects"], "hierarchyIds": ["group-202"],
                    },
                ],
            }
            (root / "metadata.json").write_text(json.dumps(metadata), encoding="utf-8")
            output = root / "result.zip"
            package(root, output, "c" * 64)
            with zipfile.ZipFile(output) as archive:
                skeleton = json.loads(archive.read("skeleton.json"))
            self.assertEqual(
                [bone["name"] for bone in skeleton["bones"]],
                ["root", "Effects", "Effects_2"],
            )
            self.assertEqual(
                [slot["bone"] for slot in skeleton["slots"]],
                ["Effects", "Effects_2"],
            )


if __name__ == "__main__":
    unittest.main()
