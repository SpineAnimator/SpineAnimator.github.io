import json
import tempfile
import unittest
import zipfile
from pathlib import Path

from PIL import Image
from tools.package_psd2spine import package


class PackagePsdToSpineTests(unittest.TestCase):
    def make_fixture(self, root: Path) -> None:
        layers_dir = root / "layers"
        masks_dir = root / "masks"
        layers_dir.mkdir(parents=True, exist_ok=True)
        masks_dir.mkdir(parents=True, exist_ok=True)
        body = Image.new("RGBA", (5, 5), (255, 0, 0, 255))
        shine = Image.new("RGBA", (4, 4), (0, 0, 255, 160))
        body.save(layers_dir / "layer-0001.png")
        shine.save(layers_dir / "layer-0002.png")
        mask = Image.new("L", (4, 4), 128)
        mask.save(masks_dir / "layer-0002-mask.png")
        metadata = {
            "schema": "symbiotyc.psd-tools-layer-export.v2",
            "sourceName": "fixture.psd",
            "engine": "psd-tools",
            "compositing": False,
            "canvas": {"width": 8, "height": 8},
            "groups": [{
                "id": "group-0001", "name": "Character",
                "x": 0, "y": 0, "width": 8, "height": 8,
                "hierarchy": ["Character"], "hierarchyIds": ["group-0001"],
                "opacity": 1.0, "maskFile": None,
            }],
            "layers": [
                {
                    "id": "layer-0001", "name": "Body", "file": "layers/layer-0001.png",
                    "x": 1, "y": 1, "width": 5, "height": 5,
                    "hierarchy": ["Character"], "hierarchyIds": ["group-0001"],
                    "opacity": 1.0, "ownOpacity": 1.0, "visible": True,
                    "kind": "pixel", "blendMode": "normal", "clipping": False,
                    "hasEffects": False, "hasVectorMask": False, "hasMask": False,
                    "maskFile": None, "maskBounds": None,
                },
                {
                    "id": "layer-0002", "name": "Shine", "file": "layers/layer-0002.png",
                    "x": 3, "y": 3, "width": 4, "height": 4,
                    "hierarchy": ["Character"], "hierarchyIds": ["group-0001"],
                    "opacity": 0.5, "ownOpacity": 0.5, "visible": True,
                    "kind": "pixel", "blendMode": "normal", "clipping": False,
                    "hasEffects": False, "hasVectorMask": False, "hasMask": True,
                    "maskFile": "masks/layer-0002-mask.png",
                    "maskBounds": {"x": 3, "y": 3, "width": 4, "height": 4},
                },
            ],
            "skippedLayers": [],
        }
        (root / "metadata.json").write_text(json.dumps(metadata), encoding="utf-8")

    def test_builds_spine_json_atlas_pngs_and_metadata_without_composite(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.make_fixture(root)
            output = root / "result.zip"
            manifest = package(root, output, "a" * 64)
            self.assertTrue(output.is_file())
            self.assertTrue(manifest["validation"]["passed"])
            self.assertEqual(manifest["source"]["engine"], "psd-tools")
            with zipfile.ZipFile(output) as archive:
                names = set(archive.namelist())
                self.assertTrue({
                    "skeleton.json", "skeleton.atlas", "psd2json.json",
                    "layers_manifest.json", "validation.json",
                    "images/layer-0001.png", "images/layer-0002.png",
                    "masks/layer-0002-mask.png",
                }.issubset(names))
                self.assertNotIn("composite.png", names)
                skeleton = json.loads(archive.read("skeleton.json"))
                self.assertEqual(skeleton["skeleton"]["spine"], "4.3.26")
                self.assertEqual(len(skeleton["slots"]), 2)
                self.assertEqual(skeleton["bones"][1]["name"], "Character")
                self.assertEqual(skeleton["slots"][1]["color"], "ffffff80")
                layer_manifest = json.loads(archive.read("layers_manifest.json"))
                self.assertEqual(layer_manifest["layers"][0]["bounds"], {
                    "x": 1, "y": 1, "width": 5, "height": 5
                })
                self.assertEqual(layer_manifest["layers"][1]["alphaStats"]["partialAlphaPixels"], 16)
                self.assertTrue(layer_manifest["validation"]["checks"]["noCompositeOrImageMagick"])

    def test_duplicate_group_names_get_distinct_bones_by_source_group_id(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "layers").mkdir()
            for name, color in [("layer-0001.png", (255, 0, 0, 255)), ("layer-0002.png", (0, 0, 255, 255))]:
                Image.new("RGBA", (2, 2), color).save(root / "layers" / name)
            groups = [
                {"id": "group-0001", "name": "Effects", "x": 0, "y": 0, "width": 4, "height": 4},
                {"id": "group-0002", "name": "Effects", "x": 4, "y": 4, "width": 4, "height": 4},
            ]
            layers = [
                {"id": "layer-0001", "name": "First", "file": "layers/layer-0001.png",
                 "x": 0, "y": 0, "width": 2, "height": 2, "hierarchy": ["Effects"],
                 "hierarchyIds": ["group-0001"], "opacity": 1},
                {"id": "layer-0002", "name": "Second", "file": "layers/layer-0002.png",
                 "x": 4, "y": 4, "width": 2, "height": 2, "hierarchy": ["Effects"],
                 "hierarchyIds": ["group-0002"], "opacity": 1},
            ]
            metadata = {"schema": "symbiotyc.psd-tools-layer-export.v2", "engine": "psd-tools",
                        "compositing": False, "sourceName": "duplicate.psd",
                        "canvas": {"width": 8, "height": 8}, "groups": groups, "layers": layers}
            (root / "metadata.json").write_text(json.dumps(metadata), encoding="utf-8")
            output = root / "result.zip"
            package(root, output, "b" * 64)
            with zipfile.ZipFile(output) as archive:
                skeleton = json.loads(archive.read("skeleton.json"))
            self.assertEqual([bone["name"] for bone in skeleton["bones"]],
                             ["root", "Effects", "Effects_2"])
            self.assertEqual([slot["bone"] for slot in skeleton["slots"]],
                             ["Effects", "Effects_2"])

    def test_rejects_duplicate_layer_ids_before_writing_archive(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.make_fixture(root)
            metadata_path = root / "metadata.json"
            metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
            metadata["layers"][1]["id"] = metadata["layers"][0]["id"]
            metadata_path.write_text(json.dumps(metadata), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Invalid or duplicate PSD layer ID"):
                package(root, root / "rejected.zip", "c" * 64)
            self.assertFalse((root / "rejected.zip").exists())

    def test_rejects_layer_image_paths_outside_export_directory(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.make_fixture(root)
            metadata_path = root / "metadata.json"
            metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
            metadata["layers"][0]["file"] = "../outside.png"
            metadata_path.write_text(json.dumps(metadata), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Unsafe layer image path"):
                package(root, root / "rejected.zip", "d" * 64)
            self.assertFalse((root / "rejected.zip").exists())


if __name__ == "__main__":
    unittest.main()
