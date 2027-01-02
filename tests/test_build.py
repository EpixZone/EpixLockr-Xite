"""Check which pages the Lockr packager may rewrite."""

import json
from pathlib import Path
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import build


class StagingTest(unittest.TestCase):
    def test_signed_photo_lockr_keeps_every_byte(self):
        source = ROOT / "xid-lockr"
        manifest = json.loads((source / build.MANIFEST).read_bytes())
        sources = {name: source / name for name in (build.MANIFEST, build.CHILD, *manifest["files"])}
        with tempfile.TemporaryDirectory() as folder:
            xite = Path(folder) / manifest["address"]
            build.stage_files(xite, sources, {})
            for name, original in sources.items():
                self.assertEqual((xite / name).read_bytes(), original.read_bytes(), name)

    def test_new_manager_uses_its_own_home_link(self):
        manifest = json.loads((ROOT / build.MANIFEST).read_bytes())
        sources = {build.MANIFEST: ROOT / build.MANIFEST, "index.html": ROOT / "index.html"}
        with tempfile.TemporaryDirectory() as folder:
            xite = Path(folder) / ("epix1" + "q" * 58)
            build.stage_files(xite, sources, {build.MANIFEST: manifest})
            self.assertIn(f'href="/{xite.name}/"', (xite / "index.html").read_text(encoding="utf-8"))
