"""Run with EPIX_SERVER=/path/to/epix-server for the offline signing test."""

import hashlib
import io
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
from build_index import (CHILD, CHILD_TEMPLATE, FILES, MAX_BYTES, ROOT, command, create,
                         enqueue, read_community_request, read_decisions, read_entries, registry, sign, verify_root)


LEGACY = {"address": "epix1x8g58j92atv2qt8g3akakh6vufu95ps2v9vvfs", "name": "Legacy"}
HYBRID = {"address": "epix18c9p9yndy6yrnjweq98t7yv7629xvauesc08vg9uykh7eye4adzssg3m5n", "name": "Orbit"}

HYBRID_KEY = "f1a217cb826011a0f7a7cab32405eb8fd02a6ed9ceb17e7616eba3019f767c3a"
REMOVE = {"address": HYBRID["address"], "action": "remove", "reasonCode": "malware"}
BY_KEY = {"removedKey": HYBRID_KEY, "action": "remove", "reasonCode": "malware"}


def listings(*rows):
    return json.dumps({"version": 1, "lockrs": rows}).encode()


def prior(snapshot, config):
    return {"snapshot": json.loads(snapshot), "config": config}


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

    def test_private_decisions_are_bounded_and_removals_only(self):
        source = self.folder / "decisions.json"
        profile, output = self.folder / "profile", self.folder / "release"
        for row in [BY_KEY, REMOVE]:
            source.write_text(json.dumps([row]), encoding="utf-8")
            self.assertEqual(read_decisions(source, profile, output), [row])
        for data in [
            [], [REMOVE] * 1001, REMOVE, [dict(REMOVE, notes="private")],
            [dict(REMOVE, action="reinstate")], [dict(REMOVE, reasonCode="reinstated")],
            [dict(REMOVE, reasonCode="other")], [dict(REMOVE, address="invalid")],
            [dict(BY_KEY, removedKey="A" * 64)], [dict(BY_KEY, removedKey="0" * 63)],
            [dict(BY_KEY, address=HYBRID["address"])],
        ]:
            source.write_text(json.dumps(data), encoding="utf-8")
            with self.subTest(count=len(data)), self.assertRaises(ValueError):
                read_decisions(source, profile, output)
        source.write_bytes(b'[{"action":"remove","action":"remove"}]')
        with self.assertRaisesRegex(ValueError, "Cannot read"):
            read_decisions(source, profile, output)
        for name in [ROOT / "decisions.json", output / "private.json", profile / "data/notes", Path("relative")]:
            with self.assertRaisesRegex(ValueError, "outside|absolute"):
                read_decisions(name, profile, output)

    def test_registry_filters_new_removals_and_rejects_renamed_targets(self):
        owner = LEGACY["address"]
        entries = listings(LEGACY, HYBRID)
        _, empty, config = registry(owner, entries)
        self.assertEqual(config["policyId"], "epix-xite-removal-v1")
        self.assertEqual(config["snapshot"], "removals.json")
        self.assertEqual(config["checkpoint"]["sequence"], 1)
        initial = prior(empty, config)
        for decision in [REMOVE, BY_KEY]:
            active, raw, config = registry(owner, entries, initial, [decision])
            self.assertEqual(json.loads(active), json.loads(listings(LEGACY)))
            self.assertNotIn(HYBRID["address"].encode(), raw)
            snapshot = json.loads(raw)
            self.assertEqual(snapshot["records"][0]["removedKey"], HYBRID_KEY)
            self.assertEqual(snapshot["checkpoint"], config["checkpoint"])
            self.assertEqual(config["checkpoint"]["sequence"], 2)
            self.assertEqual(registry(owner, active, prior(raw, config)), (active, raw, config))
            renamed = listings(dict(HYBRID, name="Different name"))
            with self.assertRaisesRegex(ValueError, "previously removed"):
                registry(owner, renamed, prior(raw, config))
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            registry(owner, entries, initial, [REMOVE, BY_KEY])

    def test_registry_rejects_missing_history_wrong_owner_or_tampering(self):
        owner = LEGACY["address"]
        _, raw, config = registry(owner, listings(), decisions=[REMOVE])
        for variant in ["tampered", "incomplete", "policy", "checkpoint", "wrong_owner"]:
            previous = prior(raw, json.loads(json.dumps(config)))
            issuer = owner
            if variant == "tampered":
                previous["snapshot"]["records"][0]["reasonCode"] = "abuse"
            elif variant == "incomplete":
                previous["snapshot"]["records"].clear()
            elif variant == "policy":
                previous["config"]["policyId"] = "other"
            elif variant == "checkpoint":
                previous["config"]["checkpoint"]["sequence"] += 1
            else:
                issuer = HYBRID["address"]
            with self.subTest(variant=variant), self.assertRaisesRegex(ValueError, "snapshot"):
                registry(issuer, listings(), previous)

    def test_registered_but_unverified_root_is_rejected(self):
        owner = HYBRID["address"]
        report = f"[OK] {owner}: 0 file(s) verified in 0.000s"
        with patch("build_index.command", return_value=report), self.assertRaises(ValueError):
            verify_root("epix-server", self.folder, owner, {"files": {"index.html": {}, "lockrs.json": {}}})

    def test_community_input_is_exact_bounded_and_hash_only(self):
        valid = {"address": LEGACY["address"], "rootSha512": "f" * 64, "removedKeys": [HYBRID_KEY]}
        self.assertEqual(read_community_request(io.BytesIO(json.dumps(valid).encode())), valid)
        for changes in [
            {"reasonCode": "abuse"}, {"lockrs": []}, {"address": "unknown"}, {"rootSha512": "f" * 128},
            {"removedKeys": []}, {"removedKeys": "a" * 64}, {"removedKeys": [HYBRID_KEY, HYBRID_KEY]},
            {"removedKeys": [HYBRID["address"]]}, {"removedKeys": ["A" * 64]},
            {"removedKeys": [f"{i:064x}" for i in range(1001)]},
        ]:
            data = json.dumps({**valid, **changes}).encode()
            with self.subTest(fields=list(changes)), self.assertRaises(ValueError):
                read_community_request(io.BytesIO(data))
        with self.assertRaises(ValueError):
            read_community_request(io.BytesIO(json.dumps(valid).encode().ljust(MAX_BYTES + 1)))

    def test_failed_archive_neither_advances_the_signer_nor_enqueues_a_partial_zip(self):
        xite = self.folder / LEGACY["address"]
        xite.mkdir()
        root = xite / "content.json"
        root.write_bytes(b"old")
        output = self.folder / "queue" / "revision"
        with (patch("build_index.sign", side_effect=lambda *args: root.write_bytes(b"new")),
              patch("build_index.package", side_effect=RuntimeError("archive verification failed")),
              self.assertRaisesRegex(RuntimeError, "archive verification")):
            enqueue("server", self.folder, xite, {}, None, [], "a" * 64, output)
        self.assertEqual(root.read_bytes(), b"old")
        self.assertFalse(output.exists())

    def test_failed_update_preserves_previous_release(self):
        xite = self.folder / LEGACY["address"]
        for name in FILES:
            target = xite / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(b"previous")
        _, snapshot, config = registry(xite.name, listings())
        with patch("build_index.command", side_effect=RuntimeError("Signing failed")):
            with self.assertRaisesRegex(RuntimeError, "Signing failed"):
                sign("epix-server", self.folder, xite, {}, listings(), prior(snapshot, config), [REMOVE])
        for name in FILES:
            self.assertEqual((xite / name).read_bytes(), b"previous")

@unittest.skipUnless(os.getenv("EPIX_SERVER"), "Set EPIX_SERVER to test offline signing")
class SignedDirectoryTest(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.folder = Path(work.name)
        self.server = os.environ["EPIX_SERVER"]
        self.profile = self.folder / "author"
        self.cli = [sys.executable, SCRIPTS / "build_index.py", "--server", self.server]

    def run_cli(self, name, *args, success=True, stdin=None):
        output = self.folder / name
        result = subprocess.run([*self.cli, "--output-dir", output, *args],
                                capture_output=True, text=True, check=False, input=stdin)
        if not success:
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse(output.exists())
            return result.stderr
        self.assertEqual(result.returncode, 0, result.stderr)
        archive = next(output.glob("*.zip"))
        address = archive.stem
        with zipfile.ZipFile(archive) as bundle:
            self.assertEqual(bundle.namelist(), [f"{address}/{path}" for path in sorted(FILES)])
            bodies = {name: bundle.read(f"{address}/{name}") for name in FILES}
        for path, raw in bodies.items():
            self.assertEqual((output / address / path).read_bytes(), raw)
        root = json.loads(bodies["content.json"])
        self.assertEqual(root["merged_type"], "EpixLockrIndex")
        self.assertIs(root["autodownloadoptional_default"], False)
        self.assertEqual(set(root["files"]), {"index.html", "lockrs.json", "removals.json"})
        self.assertEqual(root["includes"], {CHILD: {"hybrid_owner": True, "signers_required": 1}})
        self.assertNotIn(b"lockrs.json", bodies["index.html"])
        self.assertIn(b"Explore Lockrs", bodies["index.html"])
        child = json.loads(bodies[CHILD])
        self.assertEqual(child["user_contents"], json.loads(CHILD_TEMPLATE.read_bytes())["user_contents"])
        self.assertEqual(child["files"], {})
        self.assertEqual(set(child["signs"]), {address})
        self.assertEqual(child["epix_publisher"], root["epix_publisher"])
        settings = root["settings"]
        self.assertEqual(settings["lockrsSha512"], hashlib.sha512(bodies["lockrs.json"]).hexdigest()[:64])
        checkpoint = json.loads(bodies["removals.json"])["checkpoint"]
        self.assertEqual(settings["removals"]["checkpoint"], checkpoint)
        self.assertEqual(checkpoint["authority"], address)
        return address, bodies

    def test_starter(self):
        address, files = self.run_cli("starter", "--starter")
        manager = json.loads((SCRIPTS / "starter/content.json").read_bytes())
        self.assertEqual(address, manager["lockr_directory"])
        for name in FILES:
            self.assertEqual(files[name], (SCRIPTS / "index-starter" / name).read_bytes())

    def test_upgrade_legacy_directory_at_same_address(self):
        address = create(self.server, self.profile)
        xite = self.profile / "data" / address
        root = json.loads((xite / "content.json").read_bytes())
        root.update(merged_type="EpixLockrIndex", autodownloadoptional_default=False)
        (xite / "content.json").write_text(json.dumps(root), encoding="utf-8")
        (xite / "lockrs.json").write_bytes(listings(LEGACY))
        command(self.server, self.profile, "siteSign", address, "--full")
        updated, files = self.run_cli("upgrade", "--data-dir", self.profile, "--address", address,
                                      "--entries", xite / "lockrs.json")
        self.assertEqual(updated, address)
        self.assertEqual(files["lockrs.json"], listings(LEGACY))
        self.assertEqual(json.loads(files["removals.json"])["records"], [])

    def test_update_keeps_votes_private_and_preserves_the_checkpoint(self):
        entries = self.folder / "entries.json"
        decisions = self.folder / "decisions.json"
        entries.write_bytes(listings(LEGACY, HYBRID))
        decisions.write_text(json.dumps([REMOVE]), encoding="utf-8")
        args = ["--data-dir", self.profile, "--entries", entries]
        address, initial = self.run_cli("initial", *args)
        xite = self.profile / "data" / address
        vote = xite / "data/users/alice.epix/data.json"
        vote.parent.mkdir()
        vote.write_bytes(b'{"votes":"private-participant"}')
        args.extend(["--address", address])
        _, released = self.run_cli("filtered", *args, "--decisions", decisions)
        self.assertEqual(json.loads(released["lockrs.json"]), json.loads(listings(LEGACY)))
        self.assertEqual(released[CHILD], initial[CHILD])
        for raw in released.values():
            self.assertNotIn(HYBRID["address"].encode(), raw)
            self.assertNotIn(HYBRID["name"].encode(), raw)
            self.assertNotIn(b"private-participant", raw)
        self.assertEqual(vote.read_bytes(), b'{"votes":"private-participant"}')
        entries.write_bytes(listings())
        _, latest = self.run_cli("latest", *args)
        self.assertEqual(latest["removals.json"], released["removals.json"])
        entries.write_bytes(listings(dict(HYBRID, name="Renamed")))
        error = self.run_cli("blocked", *args, success=False)
        self.assertIn("previously removed", error)
        self.assertNotIn(HYBRID["address"], error)
        self.assertEqual((xite / "content.json").read_bytes(), latest["content.json"])
        (xite / "removals.json").unlink()
        entries.write_bytes(listings())
        self.run_cli("missing", *args, success=False)

    def test_community_signing_uses_only_the_exact_signed_active_list(self):
        entries = self.folder / "entries.json"
        entries.write_bytes(listings(LEGACY, HYBRID))
        address, initial = self.run_cli("initial", "--data-dir", self.profile, "--entries", entries)
        request = {
            "address": address,
            "rootSha512": hashlib.sha512(initial["content.json"]).hexdigest()[:64],
            "removedKeys": [HYBRID_KEY],
        }
        args = ["--data-dir", self.profile, "--community-stdin"]
        approved = json.dumps(request)
        xite = self.profile / "data" / address
        for flag in ["--entries", "--decisions", "--address"]:
            self.run_cli("conflict", *args, flag, entries, success=False, stdin=approved)
        unknown = dict(request, removedKeys=[HYBRID_KEY, "0" * 64])
        error = self.run_cli("unknown", *args, success=False, stdin=json.dumps(unknown))
        self.assertIn("current listing", error)
        self.assertNotIn(HYBRID_KEY, error)
        for name in ["content.json", "lockrs.json", "removals.json"]:
            with self.subTest(tamper=name):
                changed = initial[name] + b"\n"
                (xite / name).write_bytes(changed)
                self.run_cli("tampered", *args, success=False, stdin=approved)
                self.assertEqual((xite / name).read_bytes(), changed)
                (xite / name).write_bytes(initial[name])
        self.assertEqual((xite / "content.json").read_bytes(), initial["content.json"])
        updated, release = self.run_cli("approved", *args, stdin=approved)
        self.assertEqual(updated, address)
        self.assertEqual(json.loads(release["lockrs.json"]), json.loads(listings(LEGACY)))
        snapshot = json.loads(release["removals.json"])
        self.assertEqual(snapshot["checkpoint"]["sequence"], 2)
        self.assertEqual(snapshot["records"][0]["removedKey"], HYBRID_KEY)
        self.assertEqual(snapshot["records"][0]["reasonCode"], "policy")
        self.assertEqual(release[CHILD], initial[CHILD])
        error = self.run_cli("replay", *args, success=False, stdin=approved)
        self.assertIn("changed after voting", error)
        self.assertEqual((xite / "content.json").read_bytes(), release["content.json"])


if __name__ == "__main__":
    unittest.main()
