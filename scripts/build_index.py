#!/usr/bin/env python3
"""Sign the Epix Lockr directory policy. Native EpixNet peers manage its listings and votes."""

import argparse
from contextlib import contextmanager
import hashlib
import json
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import tempfile

from build import CHILD, MANIFEST, ROOT, command, package


INDEX = "EpixLockrIndex"
PAGE_FILE = "index.html"
FILES = (MANIFEST, PAGE_FILE)
SNAPSHOT = "removals.json"
LEGACY = "lockrs.json"
REGISTRY = ROOT / "scripts/index_registry.cjs"
MAX_SNAPSHOT = 2 * 1024 * 1024
PAGE = """<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Epix Lockr directory</title>
<h1>Epix Lockr directory</h1>
<p>Open <strong>Explore Lockrs</strong> in Epix Lockr to browse the moderated directory
and report a listing. Adding this directory does not download files from listed Lockrs.</p>
</html>
"""


def valid_address(address):
    """Match Lockr's 20-byte Bech32 and 32-byte Bech32m addresses."""
    if not isinstance(address, str) or len(address) not in (43, 63) or not address.startswith("epix1"):
        return False
    alphabet = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"
    words = [alphabet.find(char) for char in address[5:]]
    if -1 in words or (len(address) == 63 and words[-7] & 15):
        return False
    generators = (0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3)
    prefix = [ord(c) >> 5 for c in "epix"] + [0] + [ord(c) & 31 for c in "epix"]
    check = 1
    for word in prefix + words:
        high = check >> 25
        check = ((check & 0x1FFFFFF) << 5) ^ word
        for bit, generator in enumerate(generators):
            if high & (1 << bit):
                check ^= generator
    return check == (1 if len(address) == 43 else 0x2BC830A3)


def unique_fields(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("Duplicate JSON field")
    return result


def read_limited(path, limit):
    if not path.is_file() or path.resolve() != path:
        raise ValueError("Expected a regular file without symlinks")
    with path.open("rb") as source:
        raw = source.read(limit + 1)
    if len(raw) > limit:
        raise ValueError(f"JSON exceeds {limit // 1024} KiB")
    return raw


def parse(raw):
    return json.loads(raw.decode("utf-8"), object_pairs_hook=unique_fields)


def encode(data):
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")


def digest(raw):
    return hashlib.sha512(raw).hexdigest()[:64]


def valid_hash(value):
    return isinstance(value, str) and re.fullmatch(r"[a-f0-9]{64}", value) is not None


def create(server, profile):
    profile.mkdir(mode=0o700, parents=True, exist_ok=False)
    created = command(server, profile, "siteCreate")
    match = re.search(r"^Xite address:\s+(epix1[a-z0-9]+)$", created, re.MULTILINE)
    if not match or not valid_address(match.group(1)):
        raise RuntimeError("Could not read the new Xite address")
    return match.group(1)


def check_files(xite, manifest, names):
    files = manifest.get("files", {})
    if set(files) != set(names) or manifest.get("files_optional") or manifest.get("files_merged"):
        raise ValueError("Unexpected files in signed directory")
    for name in names:
        raw = read_limited(xite / name, MAX_SNAPSHOT)
        if files[name]["sha512"] != digest(raw) or files[name]["size"] != len(raw):
            raise ValueError("Signed directory file has changed")


def verify_root(server, profile, address, manifest):
    # An invalid root can still be registered for repair. In that state
    # siteVerify succeeds with zero files and there is no trusted checkpoint.
    report = command(server, profile, "siteVerify", address)
    count = len(manifest["files"])
    if count < 1 or not any(line.startswith(f"[OK] {address}: {count} file(s) verified")
                            for line in report.splitlines()):
        raise ValueError("The node did not verify the signed directory root")


def policy(blocked):
    manager = parse(read_limited(ROOT / "scripts/starter/content.json", 8 * 1024 * 1024))["address"]
    if not valid_address(manager):
        raise ValueError("Invalid manager address")
    if (not isinstance(blocked, list) or len(blocked) > 10000 or not all(map(valid_hash, blocked))
            or len(set(blocked)) != len(blocked)):
        raise ValueError("Invalid blocked keys")
    return {"version": 1, "minimum": 10, "percent": 75, "submissions": "xid",
            "manager": manager, "blocked": sorted(blocked)}


def check_current(xite, manifest):
    check_files(xite, manifest, [PAGE_FILE])
    settings = manifest["settings"]
    config = settings["communityIndex"]
    if (manifest.get("includes") or manifest.get("merged_type") != INDEX
            or settings != {"communityIndex": policy(config["blocked"])}
            or (xite / PAGE_FILE).read_bytes() != PAGE.encode()):
        raise ValueError("Invalid native directory policy or landing page")
    return config["blocked"]


def migration(xite, manifest):
    settings = manifest.get("settings", {})
    if "communityIndex" in settings:
        return check_current(xite, manifest)
    if "removals" not in settings:
        # Only a verified, pre-moderation index may start with no history.
        if (manifest.get("includes") or "lockrsSha512" in settings
                or (xite / SNAPSHOT).exists() or (xite / "data").exists()):
            raise ValueError("Missing signed removal registry")
        check_files(xite, manifest, [PAGE_FILE, LEGACY])
        return []
    check_files(xite, manifest, [PAGE_FILE, LEGACY, SNAPSHOT])
    if (set(manifest.get("includes", {})) != {CHILD}
            or settings["lockrsSha512"] != manifest["files"][LEGACY]["sha512"]):
        raise ValueError("Invalid legacy directory")
    snapshot = parse(read_limited(xite / SNAPSHOT, MAX_SNAPSHOT))
    request = {"authority": manifest["address"], "config": settings["removals"], "snapshot": snapshot}
    response = subprocess.run(["node", REGISTRY], input=encode(request), capture_output=True, check=False)
    if response.returncode:
        raise ValueError("Invalid legacy removal registry")
    return parse(response.stdout)


def read_root(xite):
    return parse(read_limited(xite / MANIFEST, 8 * 1024 * 1024))


def sign(server, profile, xite, source, blocked):
    # Rebuild from a whitelist. Never carry custom metadata, stale bundle
    # references, includes or old listings into the new signed directory.
    address = xite.name
    root = {name: source[name] for name in ("address", "address_index", "epix_publisher") if name in source}
    root.update(inner_path=MANIFEST, title="Epix Lockr directory", merged_type=INDEX,
                autodownloadoptional_default=False, files={}, signs={}, signs_required=1,
                settings={"communityIndex": policy(blocked)})
    (xite / PAGE_FILE).write_bytes(PAGE.encode())
    (xite / MANIFEST).write_bytes(encode(root))
    command(server, profile, "siteSign", address, "--full")
    signed = read_root(xite)
    verify_root(server, profile, address, signed)
    if signed["address"] != address or check_current(xite, signed) != sorted(blocked):
        raise ValueError("The signed directory policy changed")


@contextmanager
def clean_tree(profile, xite, upgrading):
    # Keep the old directory, including any user files, out of the public
    # tree. A signing or archive failure restores the previous tree in full.
    private = profile / "private"
    if private.resolve() != private or not private.is_dir():
        raise ValueError("Missing private profile")
    backup = Path(tempfile.mkdtemp(prefix="lockr-index-backup-", dir=private))
    previous = backup / xite.name
    xite.rename(previous)
    complete = False
    try:
        xite.mkdir(mode=0o700)
        yield
        complete = True
    finally:
        if not complete:
            if xite.exists():
                xite.rename(backup / "unfinished")
            previous.rename(xite)
        elif upgrading:
            print(f"Private backup at {backup} may contain old raw addresses. Keep it offline.", file=sys.stderr)
        else:
            # This is the blank Xite just generated by siteCreate.
            shutil.rmtree(backup)


def sign_profile(server, profile, address, output, upgrading):
    if (output / address).exists() or (output / f"{address}.zip").exists():
        raise ValueError("Use a new output directory for each release")
    xite = profile / "data" / address
    source = read_root(xite)
    if (source["address"] != address or source.get("signs_required", 1) != 1
            or source.get("signers") or (upgrading and source.get("merged_type") != INDEX)):
        raise ValueError("Expected a single-owner Lockr directory at this address")
    verify_root(server, profile, address, source)
    blocked = migration(xite, source) if upgrading else []
    with clean_tree(profile, xite, upgrading):
        sign(server, profile, xite, source, blocked)
        with tempfile.TemporaryDirectory(prefix="lockr-index-", dir=profile) as work:
            package(server, xite, FILES, output, Path(work))


def require_offline(profile):
    # Long paths and network filesystems use a redirected admin socket.
    # Either socket can remain on disk after a clean shutdown.
    paths = [profile / "admin.sock"]
    pointer = profile / "admin.sock.path"
    if pointer.exists():
        redirected = Path(read_limited(pointer, 4096).decode("utf-8").strip())
        if not redirected.is_absolute() or redirected.name != "admin.sock":
            raise ValueError("Invalid admin socket path")
        paths.append(redirected)
    for path in paths:
        if not path.is_socket():
            continue
        with socket.socket(socket.AF_UNIX) as probe:
            probe.settimeout(1)
            try:
                probe.connect(str(path))
            except (ConnectionRefusedError, FileNotFoundError):
                continue
        raise ValueError("Stop the signing profile before updating it")


def publish(args, output):
    profile = args.data_dir.resolve()
    if profile.is_relative_to(ROOT) or profile.is_relative_to(output) or output.is_relative_to(profile):
        raise ValueError("Keep the private profile outside the source tree and separate from the output")
    require_offline(profile)
    upgrading = args.address is not None
    address = args.address if upgrading else create(args.server, profile)
    if not valid_address(address):
        raise ValueError("Invalid directory address")
    lock = profile / ".lockr-index-publish"
    lock.touch(mode=0o600, exist_ok=False)
    try:
        sign_profile(args.server, profile, address, output, upgrading)
    finally:
        lock.unlink()


def starter(server, output):
    source = ROOT / "scripts/index-starter"
    manifest = read_root(source)
    address = manifest["address"]
    if not valid_address(address) or address != read_root(ROOT / "scripts/starter")["lockr_directory"]:
        raise ValueError("The index does not match the signed manager")
    check_current(source, manifest)
    with tempfile.TemporaryDirectory(prefix="lockr-index-") as folder:
        work = Path(folder)
        xite = work / address
        xite.mkdir()
        for name in FILES:
            shutil.copyfile(source / name, xite / name)
        package(server, xite, FILES, output, work)


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--server", default="epix-server")
    parser.add_argument("--starter", action="store_true", help="Repackage the signed starter")
    parser.add_argument("--data-dir", type=Path, help="Private offline signing profile")
    parser.add_argument("--output-dir", type=Path, required=True, help="Fresh public release directory")
    parser.add_argument("--address", help="Upgrade an existing signed index and keep a private backup")
    args = parser.parse_args()
    output = args.output_dir.resolve()
    try:
        if args.starter:
            if args.data_dir or args.address:
                parser.error("The signed starter accepts no changes")
            return starter(args.server, output)
        if not args.data_dir:
            parser.error("Supply --data-dir to sign a directory")
        publish(args, output)
    except (OSError, ValueError, RuntimeError, KeyError, TypeError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
