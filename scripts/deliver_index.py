#!/usr/bin/env python3
"""Deliver one public Lockr index ZIP to a running local peer without its author profile."""

import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import stat
import subprocess
import tempfile
import time
import zipfile

from build_index import (CHILD, ENTRIES_FILE, FILES, INDEX, MANIFEST, MAX_BYTES, MAX_SNAPSHOT,
                         SNAPSHOT, current_registry, parse, read_limited, registry, valid_address)


LOCAL = "127.0.0.1"
LIMITS = {MANIFEST: 8 * 1024 * 1024, CHILD: MAX_BYTES, SNAPSHOT: MAX_SNAPSHOT,
          ENTRIES_FILE: MAX_BYTES, "index.html": MAX_BYTES}
START_TIMEOUT = 20
TRANSFER_TIMEOUT = 45


def checked(path):
    """Never follow a symlink in the release or the receiving profile."""
    path = path.absolute()
    if path.resolve(strict=True) != path:
        raise ValueError("Expected a direct path without symlinks or parent traversal")
    return path


def public_files(directory, address):
    if not valid_address(address):
        raise ValueError("Invalid directory address")
    path = checked(directory / f"{address}.zip")
    if not path.is_file() or path.stat().st_size > 16 * 1024 * 1024:
        raise ValueError("Expected a public index archive of at most 16 MiB")
    names = {f"{address}/{name}": name for name in FILES}
    with zipfile.ZipFile(path) as archive:
        if len(archive.infolist()) != len(names) or set(archive.namelist()) != set(names):
            raise ValueError("Expected exactly the five public index files")
        output = {}
        for info in archive.infolist():
            name = names[info.filename]
            mode = stat.S_IFMT(info.external_attr >> 16)
            if (info.orig_filename != info.filename or mode not in (0, stat.S_IFREG)
                    or info.file_size > LIMITS[name] or info.flag_bits & 1
                    or info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)):
                raise ValueError("Invalid public index archive member")
            output[name] = archive.read(info)
    root = parse(output[MANIFEST])
    if root.get("address") != address or root.get("merged_type") != INDEX:
        raise ValueError("Archive is not the requested Lockr directory")
    return output


def call(server, profile, *args, timeout=15):
    """Do not include node output in failures. It may contain local user data."""
    result = subprocess.run([server, "--data-dir", profile, *args], capture_output=True,
                            cwd=profile if args[0] == "siteCmd" else None,
                            stdin=subprocess.DEVNULL, timeout=timeout, check=False)
    if result.returncode:
        raise RuntimeError(f"Node command {args[0]} failed")
    return result.stdout.decode("utf-8").strip()


def import_public(server, folder, address, files):
    # Repackage only the checked bytes. Never import a second read of a
    # user-supplied ZIP or pass its paths, links or metadata to the node.
    path = folder / "index.zip"
    with zipfile.ZipFile(path, "x") as bundle:
        for name in FILES:
            bundle.writestr(f"{address}/{name}", files[name])
    sender = folder / "relay"
    receipt = call(server, sender, "importBundle", path)
    if f"Imported {address}" not in receipt.splitlines():
        raise ValueError("The node rejected the signed release")
    call(server, sender, "siteVerify", address)
    source = sender / "data" / address
    root = parse(files[MANIFEST])
    history = current_registry(source, root)
    registry(address, files[ENTRIES_FILE], history)
    return sender


def peer_port(server, profile, address):
    info = call(server, profile, "siteCmd", address, "serverInfo", "{}", timeout=5)
    return json.loads(info)["fileserver_port"]


def receiver_manifest(server, profile, address, name):
    path = checked(profile / "data" / address / name)
    raw = read_limited(path, LIMITS[name])
    request = json.dumps({"inner_path": name, "max_bytes": LIMITS[name]})
    accepted = call(server, profile, "siteCmd", address, "manifestGetVerified", request, timeout=5)
    if json.loads(accepted) != raw.decode("utf-8"):
        raise ValueError("The receiving node has not accepted this manifest")
    return raw


def received(server, profile, address, files):
    directory = profile / "data" / address
    for name, expected in files.items():
        path = checked(directory / name)
        if read_limited(path, LIMITS[name]) != expected:
            return False
    return all(receiver_manifest(server, profile, address, name) == files[name]
               for name in (CHILD, MANIFEST))


def relay_ports():
    with socket.socket() as ui, socket.socket() as files:
        ui.bind((LOCAL, 0))
        files.bind((LOCAL, 0))
        return ui.getsockname()[1], files.getsockname()[1]


def stop(node):
    if node.poll() is not None:
        return
    try:
        node.send_signal(signal.SIGINT if os.name == "posix" else signal.SIGTERM)
        node.wait(timeout=8)
    except subprocess.TimeoutExpired:
        node.kill()
        node.wait()


def wait_ready(server, sender, address, port, process):
    deadline = time.monotonic() + START_TIMEOUT
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError("Temporary relay failed to start")
        try:
            # The file socket binds before the EDX store has opened.
            # Complete an actual protocol handshake before publishing.
            if peer_port(server, sender, address) == port:
                call(server, sender, "peerPing", LOCAL, str(port), timeout=5)
                return
        except (OSError, RuntimeError, subprocess.TimeoutExpired):
            pass
        time.sleep(0.25)
    raise RuntimeError("Temporary relay did not become ready")


@contextmanager
def relay(server, sender, address, destination_port):
    ui, port = relay_ports()
    endpoint = f"{LOCAL}:{destination_port}"
    # Direct-mode EpixNet builds may listen on all peer interfaces. The
    # disposable sender has only public bytes and no directory signing key.
    config = {"fileserver_port": port, "fileserver_ip": LOCAL, "tor": "disable", "i2p": "disable",
              "local_discovery": False, "mesh": "disable", "tracker": "disable",
              "trackers": f"tcp://{endpoint}", "bt_trackers": []}
    private = sender / "private"
    (private / "config.json").write_text(json.dumps(config), encoding="utf-8")
    peers = {address: [endpoint]}
    (private / "peers.json").write_text(json.dumps(peers), encoding="utf-8")
    # The Unix admin socket path is limited to about 100 bytes. Keep the
    # relay's fallback path relative to its private working directory. Both
    # siteCmd and sitePublish follow its redirect from this same directory.
    env = dict(os.environ, EPIX_HEADLESS="1", EPIX_UI_ADDR=f"{LOCAL}:{ui}", EPIX_TOR="disable",
               XDG_RUNTIME_DIR=".")
    node = subprocess.Popen([server, "--data-dir", sender], cwd=sender, env=env, stdin=subprocess.DEVNULL,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        wait_ready(server, sender, address, port, node)
        yield node
    finally:
        stop(node)


def wait_delivery(server, profile, address, files, node):
    deadline = time.monotonic() + TRANSFER_TIMEOUT
    while time.monotonic() < deadline:
        try:
            if received(server, profile, address, files):
                return
        except (FileNotFoundError, ValueError, RuntimeError, subprocess.TimeoutExpired):
            # Files and the accepted manifest can change in separate steps.
            pass
        if node.poll() is not None:
            raise RuntimeError("Temporary relay stopped before delivery")
        time.sleep(0.25)
    raise RuntimeError("Receiver did not install the complete signed release")


def publish(server, sender, profile, address, port, files):
    with relay(server, sender, address, port) as node:
        # The publish acknowledgement can arrive before or after installation,
        # or time out entirely. Only the receiver can confirm success.
        publisher = subprocess.Popen([server, "--data-dir", sender, "sitePublish", address], cwd=sender,
                                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            wait_delivery(server, profile, address, files, node)
        finally:
            stop(publisher)


def deliver(server, directory, address, profile, port):
    binary = shutil.which(str(server))
    if binary is None:
        raise ValueError("Cannot find the server executable")
    server = checked(Path(binary))
    profile = checked(profile)
    if not server.is_file() or not profile.is_dir() or not 1 <= port <= 65535:
        raise ValueError("Expected a local server binary, running profile and valid peer port")
    files = public_files(directory, address)
    if peer_port(server, profile, address) != port:
        raise ValueError("The running node has a different peer port")
    current = receiver_manifest(server, profile, address, MANIFEST)
    for name in FILES:
        path = profile / "data" / address / name
        if path.resolve() != path:
            raise ValueError("Refusing a linked path in the receiving directory")
    old, new = parse(current), parse(files[MANIFEST])
    if old.get("address") != address or old.get("merged_type") != INDEX:
        raise ValueError("The receiving node must already serve this directory")
    if current != files[MANIFEST] and old["modified"] >= new["modified"]:
        raise ValueError("Refusing a stale or conflicting release")
    with tempfile.TemporaryDirectory(prefix="lockr-relay-") as work:
        sender = import_public(server, Path(work), address, files)
        if current == files[MANIFEST]:
            if not received(server, profile, address, files):
                raise ValueError("The installed directory has changed files")
            return
        try:
            publish(server, sender, profile, address, port, files)
        except (RuntimeError, subprocess.TimeoutExpired):
            # A peer can fetch the release automatically while the relay's
            # admin socket is starting. Confirm that exact install on timeout.
            if not received(server, profile, address, files):
                raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", required=True)
    parser.add_argument("--release-dir", type=Path, required=True)
    parser.add_argument("--address", required=True)
    parser.add_argument("--node-dir", type=Path, required=True)
    parser.add_argument("--peer-port", type=int, required=True)
    args = parser.parse_args()
    try:
        deliver(args.server, args.release_dir, args.address, args.node_dir, args.peer_port)
    except (OSError, ValueError, RuntimeError, KeyError, TypeError, AttributeError,
            subprocess.TimeoutExpired, zipfile.BadZipFile) as error:
        parser.error(str(error))
    print("Verified delivery of the signed directory and all five public files.")


if __name__ == "__main__":
    main()
