"""Run with EPIX_SERVER=/path/to/epix-server for the offline signing test."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile


SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
from build_index import FILES, MAX_BYTES, read_entries, sign


LEGACY = {"address": "epix1x8g58j92atv2qt8g3akakh6vufu95ps2v9vvfs", "name": "Legacy"}
HYBRID = {"address": "epix18c9p9yndy6yrnjweq98t7yv7629xvauesc08vg9uykh7eye4adzssg3m5n", "name": "Orbit"}


class DirectoryTest(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.folder = Path(work.name)
        self.entries = self.folder / "entries.json"

    def test_valid_addresses_and_size_limit(self):
        raw = json.dumps({"version": 1, "lockrs": [LEGACY, HYBRID]}).encode().ljust(MAX_BYTES)
        self.entries.write_bytes(raw)
        self.assertEqual(read_entries(self.entries), raw)
        self.entries.write_bytes(raw + b" ")
        with self.assertRaises(ValueError):
            read_entries(self.entries)

    def test_reject_invalid_directories(self):
        cases = [
            {"version": True, "lockrs": []},
            {"version": 1, "lockrs": [], "notes": "private"},
            {"version": 1, "lockrs": [LEGACY] * 1001},
            {"version": 1, "lockrs": [LEGACY, dict(LEGACY, name="Duplicate")]},
            {"version": 1, "lockrs": [dict(HYBRID, key="private")]},
            {"version": 1, "lockrs": [dict(HYBRID, address=HYBRID["address"][:-1] + "p")]},
            {"version": 1, "lockrs": [dict(HYBRID, name="Test\u202e")]},
        ]
        for index, data in enumerate(cases):
            self.entries.write_text(json.dumps(data), encoding="utf-8")
            with self.subTest(index=index), self.assertRaises(ValueError):
                read_entries(self.entries)
        self.entries.write_bytes(b'{"version":1,"lockrs":[],"lockrs":[]}')
        with self.assertRaises(ValueError):
            read_entries(self.entries)

    def test_failed_update_preserves_previous_release(self):
        for name in FILES:
            (self.folder / name).write_bytes(b"previous")
        with patch("build_index.command", side_effect=RuntimeError("Signing failed")):
            with self.assertRaises(RuntimeError):
                sign("epix-server", self.folder, self.folder, {}, b"replacement")
        for name in FILES:
            self.assertEqual((self.folder / name).read_bytes(), b"previous")

    @unittest.skipUnless(os.getenv("EPIX_SERVER"), "Set EPIX_SERVER to test offline signing")
    def test_create_and_update(self):
        command = [sys.executable, SCRIPTS / "build_index.py", "--server", os.environ["EPIX_SERVER"],
                   "--entries", self.entries, "--data-dir", self.folder / "author"]
        for version, lockrs in enumerate(([HYBRID], [])):
            output = self.folder / f"release-{version}"
            data = {"version": 1, "lockrs": lockrs}
            self.entries.write_text(json.dumps(data), encoding="utf-8")
            subprocess.run(command + ["--output-dir", output], check=True, stdout=subprocess.DEVNULL)
            if version == 0:
                address = next(output.glob("*.zip")).stem
                command += ["--address", address]
            with zipfile.ZipFile(output / f"{address}.zip") as archive:
                names = ("content.json", "index.html", "lockrs.json")
                self.assertEqual(archive.namelist(), [f"{address}/{name}" for name in names])
                manifest = json.loads(archive.read(f"{address}/content.json"))
                self.assertEqual(manifest["merged_type"], "EpixLockrIndex")
                self.assertIs(manifest["autodownloadoptional_default"], False)
                self.assertEqual(json.loads(archive.read(f"{address}/lockrs.json")), data)


if __name__ == "__main__":
    unittest.main()
