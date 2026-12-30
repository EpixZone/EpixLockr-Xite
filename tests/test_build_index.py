"""Exercise signed policy releases and upgrades in disposable offline profiles."""

import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
import zipfile


SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
import build_index as index


TARGET = "epix1x8g58j92atv2qt8g3akakh6vufu95ps2v9vvfs"
KEY = "c8a0a46cce146ea7105b0e42dfb9f5d6429335c8316e9464c36fc159b08daba0"
MANAGER = json.loads((SCRIPTS / "starter/content.json").read_bytes())


class PolicyTest(unittest.TestCase):
    def test_manager_is_bound_and_only_canonical_keys_can_migrate(self):
        self.assertEqual(index.policy([KEY]), {
            "version": 1, "minimum": 10, "percent": 75, "submissions": "xid",
            "manager": MANAGER["address"], "blocked": [KEY],
        })
        for bad in ([KEY, KEY], [TARGET], [KEY.upper()], ["a" * 63], [False], {}, "a" * 64):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                index.policy(bad)

    def test_unverified_root_without_files_cannot_reset_history(self):
        report = f"[OK] {TARGET}: 0 file(s) verified"
        with patch("build_index.command", return_value=report), self.assertRaises(ValueError):
            index.verify_root("server", None, TARGET, {"files": {"index.html": {}}})

    def test_duplicate_setting_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            index.parse(b'{"communityIndex": {}, "communityIndex": {}}')

    @unittest.skipUnless(hasattr(socket, "AF_UNIX"), "Requires Unix sockets")
    def test_live_profile_is_blocked_even_with_an_admin_socket_redirect(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            direct = root / "admin.sock"
            if len(os.fsencode(direct)) >= 104:
                self.skipTest("Temporary path too long for a Unix socket")
            redirected = root / "long-profile"
            redirected.mkdir()
            (redirected / "admin.sock.path").write_text(str(direct))
            with socket.socket(socket.AF_UNIX) as server:
                server.bind(str(direct))
                server.listen(2)
                for profile in [root, redirected]:
                    with self.assertRaisesRegex(ValueError, "Stop the signing profile"):
                        index.require_offline(profile)
            index.require_offline(root)
            index.require_offline(redirected)

    def test_failed_upgrade_restores_the_entire_previous_directory(self):
        with tempfile.TemporaryDirectory() as folder:
            profile = Path(folder).resolve()
            (profile / "private").mkdir()
            xite = profile / "data" / TARGET
            original = xite / "data/users/someone.epix/data.json"
            original.parent.mkdir(parents=True)
            original.write_bytes(b"old data")

            def fail_signing():
                with index.clean_tree(profile, xite, True):
                    self.assertEqual(list(xite.iterdir()), [])
                    (xite / "content.json").write_bytes(b"new")
                    raise RuntimeError("Signing failed")

            with self.assertRaisesRegex(RuntimeError, "Signing failed"):
                fail_signing()
            self.assertEqual(original.read_bytes(), b"old data")
            self.assertFalse((xite / "content.json").exists())


@unittest.skipUnless(os.getenv("EPIX_SERVER"), "Set EPIX_SERVER to run native signing and import tests")
class SignedPolicyTest(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.folder = Path(work.name).resolve()
        self.server = os.environ["EPIX_SERVER"]
        self.profile = self.folder / "author"

    def release(self, name, *args, success=True, blocked=()):
        output = self.folder / name
        result = subprocess.run([sys.executable, SCRIPTS / "build_index.py", "--server", self.server,
                                 "--output-dir", output, *args],
                                capture_output=True, text=True, check=False)
        if not success:
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse(output.exists())
            return
        self.assertEqual(result.returncode, 0, result.stderr)
        if "--address" in args:
            self.assertIn("old raw addresses", result.stderr)
        archive = next(output.glob("*.zip"))
        address = archive.stem
        with zipfile.ZipFile(archive) as bundle:
            self.assertEqual(bundle.namelist(), [f"{address}/content.json", f"{address}/index.html"])
            for filename in index.FILES:
                data = bundle.read(f"{address}/{filename}")
                self.assertEqual(data, (output / address / filename).read_bytes())
                for token in [TARGET.encode(), b"Legacy gallery", b"lockrs.json", b"removals.json",
                              b"data/users", b"secret participant"]:
                    self.assertNotIn(token, data)
        public = output / address
        self.assertEqual({item.name for item in public.iterdir()}, set(index.FILES))
        root = index.read_root(public)
        self.assertEqual(root["merged_type"], "EpixLockrIndex")
        self.assertFalse(root.get("includes"))
        self.assertEqual(set(root["files"]), {"index.html"})
        self.assertEqual(root["settings"], {"communityIndex": index.policy(list(blocked))})
        self.assertEqual((public / "index.html").read_bytes(), index.PAGE.encode())
        return address

    def test_starter(self):
        address = self.release("starter", "--starter")
        self.assertEqual(address, MANAGER["lockr_directory"])
        for name in index.FILES:
            self.assertEqual((self.folder / "starter" / address / name).read_bytes(),
                             (SCRIPTS / "index-starter" / name).read_bytes())

    def test_new_profile_needs_no_listing_or_ballot_files(self):
        address = self.release("fresh", "--data-dir", self.profile)
        xite = self.profile / "data" / address
        self.assertEqual({f.name for f in xite.iterdir() if not f.name.startswith(".")}, set(index.FILES))

    def test_legacy_input_flags_do_not_create_a_profile(self):
        for flag in ["--entries", "--decisions", "--community-stdin"]:
            self.release("rejected", "--data-dir", self.profile, flag, "private", success=False)
            self.assertFalse(self.profile.exists())

    def legacy(self, with_registry=False):
        address = index.create(self.server, self.profile)
        xite = self.profile / "data" / address
        root = index.read_root(xite)
        root.update(merged_type=index.INDEX, description="Legacy gallery " + TARGET)
        listings = index.encode({"version": 1, "lockrs": [{"address": TARGET, "name": "Legacy gallery"}]})
        (xite / "lockrs.json").write_bytes(listings)
        if with_registry:
            snapshot = self.registry(address)
            (xite / "removals.json").write_bytes(index.encode(snapshot))
            root["settings"] = {"lockrsSha512": index.digest(listings), "removals": {
                "checkpoint": snapshot["checkpoint"], "policyId": "epix-xite-removal-v1", "snapshot": "removals.json",
            }}
            root["includes"] = {index.CHILD: {"hybrid_owner": True, "signers_required": 1}}
            child = json.loads((index.ROOT / "data-default/users/content.json-default").read_bytes())
            child.update(address=address, inner_path=index.CHILD, modified=int(time.time()))
            (xite / index.CHILD).parent.mkdir(parents=True)
            (xite / index.CHILD).write_bytes(index.encode(child))
        (xite / "content.json").write_bytes(index.encode(root))
        index.command(self.server, self.profile, "siteSign", address, "--full")
        if with_registry:
            index.command(self.server, self.profile, "siteSign", address, "stored", index.CHILD)
        return address, xite

    def registry(self, address):
        script = """
        const Registry = require("./vendor/RemovalRegistry.js");
        const [authority, removedKey] = process.argv.slice(1);
        const policyId = "epix-xite-removal-v1";
        const records = [{authority, policyId, removedKey, action: "remove", subjectKind: "address",
          reasonCode: "policy", decisionId: "R-test", revision: 1}];
        const snapshot = Registry.buildSnapshot({authority, policyId, sequence: 2, records,
          issuedAt: Math.floor(Date.now() / 1000), expiresAt: 0});
        process.stdout.write(JSON.stringify(snapshot));
        """
        return json.loads(subprocess.check_output(["node", "-e", script, address, KEY], cwd=index.ROOT))

    def test_three_file_upgrade_preserves_address_and_private_source(self):
        address, xite = self.legacy()
        args = ["--data-dir", self.profile, "--address", address]
        self.assertEqual(self.release("upgrade", *args), address)
        self.assertFalse((xite / "lockrs.json").exists())
        backup = next((self.profile / "private").glob("lockr-index-backup-*"))
        self.assertIn(TARGET.encode(), (backup / address / "lockrs.json").read_bytes())

    def test_five_file_upgrade_keeps_only_verified_hashes_on_subsequent_signs(self):
        address, xite = self.legacy(with_registry=True)
        vote = Path("data/users/alice.epix/data.json")
        (xite / vote).parent.mkdir()
        (xite / vote).write_bytes(b"secret participant")
        args = ["--data-dir", self.profile, "--address", address]
        self.assertEqual(self.release("upgrade", *args, blocked=[KEY]), address)
        self.assertFalse((xite / "data").exists())
        backup = next((self.profile / "private").glob("lockr-index-backup-*"))
        self.assertEqual((backup / address / vote).read_bytes(), b"secret participant")
        self.assertEqual(self.release("again", *args, blocked=[KEY]), address)

    def test_tampered_or_missing_registry_never_resets_the_blocklist(self):
        address, xite = self.legacy(with_registry=True)
        root = (xite / "content.json").read_bytes()
        args = ["--data-dir", self.profile, "--address", address]
        snapshot = xite / "removals.json"
        snapshot.write_bytes(snapshot.read_bytes().replace(KEY.encode(), b"a" * 64))
        self.release("tampered", *args, success=False)
        snapshot.unlink()
        self.release("missing", *args, success=False)
        self.assertEqual((xite / "content.json").read_bytes(), root)

    def test_a_signed_registry_must_match_its_pinned_checkpoint(self):
        address, xite = self.legacy(with_registry=True)
        snapshot = xite / "removals.json"
        snapshot.write_bytes(snapshot.read_bytes().replace(KEY.encode(), b"a" * 64))
        index.command(self.server, self.profile, "siteSign", address, "--full")
        self.release("inconsistent", "--data-dir", self.profile, "--address", address, success=False)
        self.assertTrue((xite / "lockrs.json").is_file())


if __name__ == "__main__":
    unittest.main()
