#!/usr/bin/env python3
"""Create or update a signed, offline Epix Lockr directory Xite."""

import argparse
from contextlib import contextmanager, redirect_stdout
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time

from build import CHILD, MANIFEST, ROOT, command, package


INDEX = "EpixLockrIndex"
ENTRIES_FILE = "lockrs.json"
SNAPSHOT = "removals.json"
LEGACY = (MANIFEST, "index.html", ENTRIES_FILE)
FILES = (*LEGACY, SNAPSHOT, CHILD)
CHILD_TEMPLATE = ROOT / "data-default/users/content.json-default"
REGISTRY = ROOT / "scripts/index_registry.cjs"
REASONS = ("malware", "abuse", "scam", "policy")
MAX_SNAPSHOT = 2 * 1024 * 1024
MAX_BYTES = 256 * 1024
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


def valid_name(name):
    # Access.validLabel counts UTF-16 code units in the browser.
    if not isinstance(name, str) or not re.search(r"[^\s\ufeff]", name):
        return False
    return len(name.encode("utf-16-le")) <= 120 and not re.search(
        r"[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]", name)


def read_limited(path, limit):
    if not path.is_file():
        raise ValueError("Expected a regular JSON file")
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


def read_entries(path):
    raw = read_limited(path, MAX_BYTES)
    data = parse(raw)
    if not isinstance(data, dict) or set(data) != {"version", "lockrs"}:
        raise ValueError("Expected a directory with version and lockrs")
    if type(data["version"]) is not int or data["version"] != 1:
        raise ValueError("Expected directory version 1")
    if not isinstance(data["lockrs"], list) or len(data["lockrs"]) > 1000:
        raise ValueError("Expected a list of up to 1,000 Lockrs")
    validate_entries(data["lockrs"])
    return raw


def validate_entries(entries):
    seen = set()
    for number, item in enumerate(entries, 1):
        if not isinstance(item, dict) or set(item) != {"address", "name"}:
            raise ValueError(f"Entry {number} must contain only address and name")
        if not valid_address(item["address"]) or item["address"] in seen:
            raise ValueError(f"Invalid or duplicate address in entry {number}")
        if not valid_name(item["name"]):
            raise ValueError(f"Entry {number} needs a name of up to 60 characters")
        seen.add(item["address"])


def create(server, profile):
    profile.mkdir(mode=0o700, parents=True, exist_ok=False)
    created = command(server, profile, "siteCreate")
    match = re.search(r"^Xite address:\s+(epix1[a-z0-9]+)$", created, re.MULTILINE)
    if not match or not valid_address(match.group(1)):
        raise RuntimeError("Could not read the new Xite address")
    return match.group(1)


def read_decisions(path, profile, output):
    if not path.is_absolute():
        raise ValueError("Pass an absolute path for private decisions")
    for candidate in (path, path.parent.resolve(), path.resolve()):
        if any(candidate.is_relative_to(base) for base in (ROOT, output, profile / "data")):
            raise ValueError("Keep decisions outside the repository, Xites and public output")
    try:
        rows = parse(read_limited(path, 1024 * 1024))
    except (ValueError, OSError, RecursionError):
        raise ValueError("Cannot read private decisions") from None
    if not isinstance(rows, list) or not 1 <= len(rows) <= 1000:
        raise ValueError("Expected 1 to 1,000 private decisions")
    for row in rows:
        if not isinstance(row, dict) or row.get("action") != "remove" or row.get("reasonCode") not in REASONS:
            raise ValueError("Expected a removal with a supported reason code")
        if set(row) == {"address", "action", "reasonCode"} and valid_address(row["address"]):
            continue
        if set(row) != {"removedKey", "action", "reasonCode"} or not valid_hash(row["removedKey"]):
            raise ValueError("Expected exactly one valid address or removal key")
    return rows


def read_community_request(stream):
    """The trusted local vote verifier supplies keys and its exact signed directory revision."""
    raw = stream.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise ValueError("Community request exceeds 256 KiB")
    request = parse(raw)
    if not isinstance(request, dict) or set(request) != {"address", "rootSha512", "removedKeys"}:
        raise ValueError("Expected only address, rootSha512 and removedKeys")
    if not valid_address(request["address"]) or not valid_hash(request["rootSha512"]):
        raise ValueError("Invalid community directory or signed root hash")
    keys = request["removedKeys"]
    if not isinstance(keys, list) or not 1 <= len(keys) <= 1000 or not all(map(valid_hash, keys)):
        raise ValueError("Expected 1 to 1,000 removal keys")
    if len(set(keys)) != len(keys):
        raise ValueError("Duplicate community removal key")
    return request


def registry(address, entries, prior=None, decisions=(), *, listed_only=False):
    rows = parse(entries)["lockrs"]
    request = {"authority": address, "addresses": [row["address"] for row in rows],
               "prior": prior, "decisions": decisions}
    result = subprocess.run(["node", REGISTRY], input=encode(request), capture_output=True, check=False)
    if result.returncode:
        raise ValueError(result.stderr.decode("utf-8", errors="replace") or "Removal registry failed")
    response = parse(result.stdout)
    active = [row for row, keep in zip(rows, response["active"], strict=True) if keep]
    if listed_only and len(rows) - len(active) != len(decisions):
        raise ValueError("Every community removal must match a current listing")
    if len(active) != len(rows):
        entries = encode({"version": 1, "lockrs": active}) + b"\n"
    snapshot = encode(response["snapshot"])
    if len(snapshot) > MAX_SNAPSHOT or len(entries) > MAX_BYTES:
        raise ValueError("Directory or removal registry exceeds its signed size limit")
    return entries, snapshot, response["config"]


def grant(manifest):
    rules = {"signers_required": 1}
    if manifest.get("epix_publisher"):
        rules["hybrid_owner"] = True
    return {CHILD: rules}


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
    if count < 2 or not any(line.startswith(f"[OK] {address}: {count} file(s) verified")
                            for line in report.splitlines()):
        raise ValueError("The node did not verify the signed directory root")


def check_policy(xite, manifest):
    if manifest.get("includes") != grant(manifest):
        raise ValueError("Unexpected user directory permissions")
    child = parse(read_limited(xite / CHILD, MAX_BYTES))
    template = parse(CHILD_TEMPLATE.read_bytes())
    owner = manifest["address"]
    fields = {"address", "inner_path", "files", "modified", "signs", "user_contents"}
    if manifest.get("epix_publisher"):
        fields.add("epix_publisher")
    if (set(child) != fields or child["address"] != owner or child["inner_path"] != CHILD
            or child["files"] != {} or child["user_contents"] != template["user_contents"]
            or set(child["signs"]) != {owner} or child.get("epix_publisher") != manifest.get("epix_publisher")):
        raise ValueError("Expected the signed xID voting policy")


def current_registry(xite, manifest):
    check_files(xite, manifest, ("index.html", ENTRIES_FILE, SNAPSHOT))
    check_policy(xite, manifest)
    entries = read_entries(xite / ENTRIES_FILE)
    settings = manifest["settings"]
    if settings.get("lockrsSha512") != digest(entries):
        raise ValueError("Lockr listing does not match its signed pin")
    return {"config": settings["removals"], "snapshot": parse(read_limited(xite / SNAPSHOT, MAX_SNAPSHOT))}


def check_tree(xite):
    if xite.resolve() != xite:
        raise ValueError("Refusing a symlink in the directory Xite")
    for path in xite.iterdir():
        if path.is_symlink():
            raise ValueError("Refusing a symlink in the directory Xite")
        if path.name == "data" and path.is_dir():
            continue
        if not path.is_file() or path.name not in (*FILES, ".sign-cache.json"):
            raise ValueError("Unexpected file in the directory Xite")
    data = xite / "data"
    if not data.exists():
        return
    users = data / "users"
    if list(data.iterdir()) != [users] or users.is_symlink() or not users.is_dir():
        raise ValueError("Unexpected directory data")
    # Voters own their subdirectories. Never stage, re-sign or export them.
    for item in users.iterdir():
        if item.is_symlink() or (item.name != MANIFEST and not item.is_dir()):
            raise ValueError("Unexpected file in the voter directory")


def read_root(xite, expected=None):
    raw = read_limited(xite / MANIFEST, 8 * 1024 * 1024)
    if expected is not None and digest(raw) != expected:
        raise ValueError("The signed directory changed after voting")
    return parse(raw)


def prepare(server, profile, address, output, update, expected=None):
    if (output / address).exists() or (output / f"{address}.zip").exists():
        raise ValueError("Use a new output directory for each release")
    xite = profile / "data" / address
    check_tree(xite)
    manifest = read_root(xite, expected)
    if manifest["address"] != address or (update and manifest.get("merged_type") != INDEX):
        raise ValueError("Expected an existing Epix Lockr directory at this address")
    if not update:
        return xite, manifest, None
    verify_root(server, profile, address, manifest)
    if "removals" in manifest.get("settings", {}):
        return xite, manifest, current_registry(xite, manifest)
    if expected is not None:
        raise ValueError("Community updates require a signed removal registry")
    # Only the old three-file directory may initialize a missing history.
    if (manifest.get("includes") or (xite / SNAPSHOT).exists() or (xite / "data").exists()
            or "lockrsSha512" in manifest.get("settings", {})):
        raise ValueError("Missing signed removal history")
    check_files(xite, manifest, LEGACY[1:])
    return xite, manifest, None


def stage_policy(server, profile, address, xite, hybrid):
    child = parse(CHILD_TEMPLATE.read_bytes())
    child.update(address=address, inner_path=CHILD, modified=int(time.time()))
    if not hybrid:
        payload = json.dumps(child, sort_keys=True)
        signature = command(server, profile, "siteSignMessage", address, payload)
        if command(server, profile, "cryptVerify", payload, signature, address) != "true":
            raise RuntimeError("Invalid user directory signature")
        child["signs"] = {address: signature}
    path = xite / CHILD
    path.parent.mkdir(parents=True)
    path.write_bytes(encode(child))


@contextmanager
def preserve(xite):
    names = (*FILES, ".sign-cache.json")
    previous = {name: (xite / name).read_bytes() for name in names if (xite / name).is_file()}
    try:
        yield
    except BaseException:
        for name in names:
            path = xite / name
            if name not in previous:
                path.unlink(missing_ok=True)
            elif not path.exists() or path.read_bytes() != previous[name]:
                path.write_bytes(previous[name])
        if CHILD not in previous:
            for directory in ((xite / CHILD).parent, xite / "data"):
                if directory.is_dir() and not any(directory.iterdir()):
                    directory.rmdir()
        raise


def sign(server, profile, xite, manifest, entries, prior=None, decisions=(), expected=None):
    address = xite.name
    community = expected is not None
    if community:
        entries = read_entries(xite / ENTRIES_FILE)
        if prior is None or digest(entries) != manifest["settings"]["lockrsSha512"]:
            raise ValueError("Community updates require the exact signed listings")
    entries, snapshot, config = registry(address, entries, prior, decisions, listed_only=community)
    # Recheck after the separate registry process, before authoring any files.
    if community and current_registry(xite, read_root(xite, expected)) != prior:
        raise ValueError("Removal history changed after voting")
    manifest.update(title="Epix Lockr directory", merged_type=INDEX, autodownloadoptional_default=False,
                    includes=grant(manifest))
    manifest.setdefault("settings", {}).update(removals=config, lockrsSha512=digest(entries))
    hybrid = bool(manifest.get("epix_publisher"))
    with preserve(xite):
        if prior is None:
            stage_policy(server, profile, address, xite, hybrid)
        (xite / "index.html").write_text(PAGE, encoding="utf-8")
        (xite / ENTRIES_FILE).write_bytes(entries)
        (xite / SNAPSHOT).write_bytes(snapshot)
        (xite / MANIFEST).write_bytes(encode(manifest))
        command(server, profile, "siteSign", address, "--full")
        if hybrid and prior is None:
            command(server, profile, "siteSign", address, "stored", CHILD)
        signed = parse((xite / MANIFEST).read_bytes())
        verify_root(server, profile, address, signed)
        current = current_registry(xite, signed)
        if current["config"] != config or current["snapshot"] != parse(snapshot):
            raise RuntimeError("Signed removal history changed during publication")


def starter(server, output):
    source = ROOT / "scripts" / "index-starter"
    index = parse((source / MANIFEST).read_bytes())
    manager = parse((ROOT / "scripts" / "starter" / MANIFEST).read_bytes())
    address = index["address"]
    if not valid_address(address) or address != manager["lockr_directory"] or index["merged_type"] != INDEX:
        raise ValueError("The index does not match the signed manager")
    prior = current_registry(source, index)
    registry(address, read_entries(source / ENTRIES_FILE), prior)
    with tempfile.TemporaryDirectory(prefix="lockr-index-") as folder:
        work = Path(folder)
        xite = work / address
        for name in FILES:
            dest = xite / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source / name, dest)
        package(server, xite, FILES, output, work)


def enqueue(server, profile, xite, manifest, prior, decisions, expected, output):
    # A failed archive check must leave the signer on the old revision.
    # Make the ZIP visible to the retry loop only with its verified files.
    if output.exists():
        raise ValueError("Use a new release queue directory for this revision")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".index-", dir=output.parent) as work:
        staged = Path(work) / "release"
        with preserve(xite):
            sign(server, profile, xite, manifest, None, prior, decisions, expected)
            with redirect_stdout(None):
                package(server, xite, FILES, staged, Path(work))
            staged.rename(output)
    print(output / xite.name)
    print(output / f"{xite.name}.zip")


def publish(args, output):
    profile = args.data_dir.resolve()
    if profile.is_relative_to(ROOT) or profile.is_relative_to(output) or output.is_relative_to(profile):
        raise ValueError("Keep the private profile outside the source tree and separate from the output")
    if args.community_stdin:
        request = read_community_request(sys.stdin.buffer)
        address, expected, entries = request["address"], request["rootSha512"], None
        decisions = [{"removedKey": key, "action": "remove", "reasonCode": "policy"}
                     for key in request["removedKeys"]]
    else:
        address, expected = args.address, None
        entries = read_entries(args.entries)
        decisions = read_decisions(args.decisions, profile, output) if args.decisions else ()
    update = address is not None
    if update and not valid_address(address):
        raise ValueError("Invalid directory address")
    if not update:
        address = create(args.server, profile)
    # Two simultaneous updates must never fork the signed removal history.
    lock = profile / ".lockr-index-publish"
    lock.touch(mode=0o600, exist_ok=False)
    try:
        xite, manifest, prior = prepare(args.server, profile, address, output, update, expected)
        if expected:
            return enqueue(args.server, profile, xite, manifest, prior, decisions, expected, output)
        sign(args.server, profile, xite, manifest, entries, prior, decisions)
        with tempfile.TemporaryDirectory(prefix="lockr-index-", dir=profile) as work:
            package(args.server, xite, FILES, output, Path(work))
    finally:
        lock.unlink()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", default="epix-server")
    parser.add_argument("--starter", action="store_true", help="Repackage the optional signed index")
    parser.add_argument("--data-dir", type=Path, help="Private signing profile outside the repository")
    parser.add_argument("--output-dir", type=Path, required=True, help="Fresh public release directory")
    parser.add_argument("--entries", type=Path, help=f"Public {ENTRIES_FILE}")
    parser.add_argument("--address", help="Update this directory with the existing signing profile")
    decisions = parser.add_mutually_exclusive_group()
    decisions.add_argument("--decisions", type=Path, help="Absolute path to private removal decisions outside the repository")
    decisions.add_argument("--community-stdin", action="store_true",
                           help="Apply verified removal keys to an existing signed revision via a trusted local pipe")
    args = parser.parse_args()
    output = args.output_dir.resolve()
    try:
        if args.community_stdin and (args.starter or args.address is not None or args.entries):
            parser.error("Community signing accepts only the existing profile and a fresh output directory")
        if args.starter:
            if args.data_dir or args.entries or args.address or args.decisions:
                parser.error("The signed starter accepts no changes")
            return starter(args.server, output)
        if not args.data_dir or not (args.entries or args.community_stdin):
            parser.error("Supply --data-dir with --entries or --community-stdin")
        publish(args, output)
    except (OSError, ValueError, RuntimeError, KeyError, TypeError, RecursionError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
