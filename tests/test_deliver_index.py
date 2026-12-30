"""The optional live test requires EPIX_SERVER and a loopback-only network namespace."""

from contextlib import nullcontext
import json
import os
from pathlib import Path
import socket
import stat
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
import zipfile


SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
import deliver_index as delivery


STARTER = SCRIPTS / "index-starter"
ADDRESS = json.loads((STARTER / "content.json").read_bytes())["address"]
LEGACY = "epix1x8g58j92atv2qt8g3akakh6vufu95ps2v9vvfs"


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.folder = Path(work.name).resolve()
        self.archive = self.folder / f"{ADDRESS}.zip"
        self.files = {name: (STARTER / name).read_bytes() for name in delivery.FILES}

    def write(self, *, extra=None, linked=None):
        with zipfile.ZipFile(self.archive, "w", zipfile.ZIP_DEFLATED) as bundle:
            for name, body in self.files.items():
                path = f"{ADDRESS}/{name}"
                if name == linked:
                    path = zipfile.ZipInfo(path)
                    path.create_system = 3
                    path.external_attr = (stat.S_IFLNK | 0o777) << 16
                bundle.writestr(path, body)
            if extra:
                bundle.writestr(extra, b"private")

    def test_allowlist_requires_the_exact_public_archive(self):
        self.write()
        self.assertEqual(delivery.public_files(self.folder, ADDRESS), self.files)
        for extra in ("../private/users.json", "extra", f"{ADDRESS}/data/users/x.epix/data.json"):
            self.write(extra=extra)
            with self.subTest(extra=extra), self.assertRaises(ValueError):
                delivery.public_files(self.folder, ADDRESS)
        del self.files["removals.json"]
        self.write()
        with self.assertRaises(ValueError):
            delivery.public_files(self.folder, ADDRESS)

    def test_rejects_wrong_index_and_oversized_data(self):
        self.files["content.json"] = json.dumps({"address": LEGACY, "merged_type": "EpixLockrIndex"}).encode()
        self.write()
        with self.assertRaisesRegex(ValueError, "requested"):
            delivery.public_files(self.folder, ADDRESS)
        self.files["lockrs.json"] = b"x" * (delivery.MAX_BYTES + 1)
        self.write()
        with self.assertRaisesRegex(ValueError, "member"):
            delivery.public_files(self.folder, ADDRESS)

    def test_rejects_archive_and_member_symlinks(self):
        self.write(linked="lockrs.json")
        with self.assertRaisesRegex(ValueError, "member"):
            delivery.public_files(self.folder, ADDRESS)
        original = self.archive.rename(self.folder / "elsewhere")
        self.archive.symlink_to(original)
        with self.assertRaisesRegex(ValueError, "symlinks"):
            delivery.public_files(self.folder, ADDRESS)

    def test_verifies_both_signed_manifests_and_every_payload(self):
        home = self.folder / "data" / ADDRESS
        for name, raw in self.files.items():
            path = home / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(raw)
        def verified(server, profile, cmd, address, action, request, **kwargs):
            self.assertEqual(action, "manifestGetVerified")
            return json.dumps(self.files[json.loads(request)["inner_path"]].decode())

        with patch.object(delivery, "call", side_effect=verified):
            self.assertTrue(delivery.received("server", self.folder, ADDRESS, self.files))
            for name, raw in self.files.items():
                path = home / name
                path.write_bytes(raw + b" ")
                with self.subTest(name=name):
                    self.assertFalse(delivery.received("server", self.folder, ADDRESS, self.files))
                path.write_bytes(raw)
        with patch.object(delivery, "call", return_value="null"):
            with self.assertRaisesRegex(ValueError, "accepted"):
                delivery.received("server", self.folder, ADDRESS, self.files)

    def test_missing_command_or_unverified_root_fails_closed(self):
        params = ["server", self.folder, "siteCmd", ADDRESS, "manifestGetVerified", "{}"]
        unknown = subprocess.CompletedProcess([], 1, stderr=b"siteCmd: unknown command: manifestGetVerified")
        unavailable = subprocess.CompletedProcess([], 1, stderr=b"siteCmd: Verified manifest unavailable")
        for result in [unknown, unavailable]:
            with patch.object(subprocess, "run", return_value=result), self.assertRaises(RuntimeError):
                delivery.call(*params)

    def test_installation_succeeds_even_if_publish_receipt_is_lost(self):
        node = Mock()
        node.poll.return_value = None
        publisher = Mock()
        publisher.poll.return_value = None
        with (patch.object(delivery, "relay", return_value=nullcontext(node)),
              patch.object(subprocess, "Popen", return_value=publisher),
              patch.object(delivery, "received", side_effect=[subprocess.TimeoutExpired("siteCmd", 1), True]),
              patch.object(delivery.time, "sleep")):
            delivery.publish("server", "sender", self.folder, ADDRESS, 12000, self.files)
        publisher.send_signal.assert_called_once()
        publisher.wait.assert_called_once()

    def test_incomplete_installation_is_never_success(self):
        with patch.object(delivery, "TRANSFER_TIMEOUT", 0), self.assertRaisesRegex(RuntimeError, "complete"):
            delivery.wait_delivery("server", self.folder, ADDRESS, self.files, Mock())

    def test_startup_timeout_accepts_only_a_verified_installation(self):
        self.write()
        previous = json.loads(self.files["content.json"])
        previous["modified"] -= 1
        server = Path(sys.executable).resolve()
        with (patch.object(delivery, "receiver_manifest", return_value=json.dumps(previous).encode()),
              patch.object(delivery, "peer_port", return_value=26001),
              patch.object(delivery, "import_public", return_value=self.folder),
              patch.object(delivery, "publish", side_effect=RuntimeError("relay startup timeout")),
              patch.object(delivery, "received", side_effect=[True, False])):
            delivery.deliver(server, self.folder, ADDRESS, self.folder, 26001)
            with self.assertRaisesRegex(RuntimeError, "startup timeout"):
                delivery.deliver(server, self.folder, ADDRESS, self.folder, 26001)


@unittest.skipUnless(os.getenv("EPIX_SERVER") and hasattr(socket, "if_nameindex")
                     and {name for _, name in socket.if_nameindex()} == {"lo"},
                     "Set EPIX_SERVER inside a loopback-only network namespace")
class RelayTest(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.folder = Path(work.name).resolve()
        self.server = os.environ["EPIX_SERVER"]

    def releases(self):
        entries = self.folder / "entries.json"
        entries.write_text(json.dumps({"version": 1, "lockrs": [{"address": LEGACY, "name": "A"}]}))
        build = [sys.executable, SCRIPTS / "build_index.py", "--server", self.server,
                 "--data-dir", self.folder / "owner", "--entries", entries]
        old = self.folder / "old"
        new = self.folder / "new"
        subprocess.run([*build, "--output-dir", old], check=True, stdout=subprocess.DEVNULL)
        address = next(old.glob("*.zip")).stem
        decisions = self.folder / "decisions.json"
        decisions.write_text(json.dumps([{"address": LEGACY, "action": "remove", "reasonCode": "policy"}]))
        subprocess.run([*build, "--output-dir", new, "--address", address, "--decisions", decisions],
                       check=True, stdout=subprocess.DEVNULL)
        return old, new, address

    def test_live_loopback_delivery_without_the_signing_profile(self):
        old, new, address = self.releases()
        (self.folder / "owner").rename(self.folder / "offline-owner")
        receiver = self.folder / "receiver"
        delivery.call(self.server, receiver, "importBundle", old / f"{address}.zip")
        ui, port = delivery.relay_ports()
        config = {"fileserver_port": port, "tor": "disable", "i2p": "disable"}
        (receiver / "private/config.json").write_text(json.dumps(config))
        env = dict(os.environ, EPIX_HEADLESS="1", EPIX_TOR="disable", EPIX_UI_ADDR=f"127.0.0.1:{ui}")
        node = subprocess.Popen([self.server, "--data-dir", receiver], env=env, stdin=subprocess.DEVNULL,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.addCleanup(delivery.stop, node)
        delivery.wait_ready(self.server, receiver, address, port, node)
        cmd = [sys.executable, SCRIPTS / "deliver_index.py", "--server", self.server, "--node-dir", receiver,
               "--address", address, "--peer-port", str(port), "--release-dir", new]
        # The receiver already owns its socket. Require the temporary relay
        # to work even when both normal paths exceed the Unix socket limit.
        long_dir = self.folder / ("relay-" + "x" * 110)
        long_dir.mkdir(mode=0o700)
        env.update(TMPDIR=str(long_dir), XDG_RUNTIME_DIR=str(long_dir))
        for _ in range(2):
            # A retry after delivery must be safe and require no new signature.
            result = subprocess.run(cmd, capture_output=True, text=True, timeout=120, check=False, env=env)
            self.assertEqual(result.returncode, 0, result.stderr)
        received = receiver / "data" / address
        for name in delivery.FILES:
            self.assertEqual((received / name).read_bytes(), (new / address / name).read_bytes())
        with self.assertRaisesRegex(ValueError, "stale"):
            delivery.deliver(self.server, old, address, receiver, port)


if __name__ == "__main__":
    unittest.main()
