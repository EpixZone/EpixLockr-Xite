#!/usr/bin/env python3
"""Create or update a signed, offline Epix Lockr directory Xite."""

import argparse
import json
from pathlib import Path
import re
import shutil
import tempfile

from build import MANIFEST, ROOT, command, package


INDEX = "EpixLockrIndex"
ENTRIES_FILE = "lockrs.json"
FILES = (MANIFEST, "index.html", ENTRIES_FILE)
MAX_BYTES = 256 * 1024
PAGE = f"""<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Epix Lockr directory</title>
<h1>Epix Lockr directory</h1>
<p>This optional directory lists public Lockr names and addresses.
Open it in Epix Lockr to choose a space. Adding the directory downloads no listed files.</p>
<a href="{ENTRIES_FILE}">View the directory</a></html>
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


def read_entries(path):
    with path.open("rb") as source:
        raw = source.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise ValueError("Directory exceeds 256 KiB")
    data = json.loads(raw.decode("utf-8"), object_pairs_hook=unique_fields)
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


def prepare(server, profile, address, output):
    update = address is not None
    if update and not valid_address(address):
        raise ValueError("Invalid directory address")
    if not update:
        address = create(server, profile)
    if (output / address).exists() or (output / f"{address}.zip").exists():
        raise ValueError("Use a new output directory for each release")
    xite = profile / "data" / address
    if xite.resolve() != xite:
        raise ValueError("Refusing a symlink in the directory Xite")
    for path in xite.iterdir():
        if path.is_symlink() or not path.is_file() or path.name not in (*FILES, ".sign-cache.json"):
            raise ValueError(f"Unexpected file in the directory Xite: {path.name}")
    root = xite / MANIFEST
    manifest = json.loads(root.read_bytes())
    if manifest["address"] != address or (update and manifest.get("merged_type") != INDEX):
        raise ValueError("Expected an existing Epix Lockr directory at this address")
    if update:
        command(server, profile, "siteVerify", address)
    return xite, manifest


def sign(server, profile, xite, manifest, entries):
    manifest.update(title="Epix Lockr directory", merged_type=INDEX, autodownloadoptional_default=False)
    previous = {xite / name: (xite / name).read_bytes() for name in FILES if (xite / name).exists()}
    try:
        root = xite / MANIFEST
        root.write_text(json.dumps(manifest) + "\n", encoding="utf-8")
        (xite / "index.html").write_text(PAGE, encoding="utf-8")
        (xite / ENTRIES_FILE).write_bytes(entries)
        command(server, profile, "siteSign", xite.name, "--full")
        command(server, profile, "siteVerify", xite.name)
        signed = json.loads(root.read_bytes())
        if set(signed["files"]) != set(FILES[1:]) or signed.get("files_optional") or signed.get("includes"):
            raise RuntimeError("Unexpected files in the signed directory")
    except (OSError, ValueError, RuntimeError, KeyError):
        for path, content in previous.items():
            path.write_bytes(content)
        raise


def starter(server, output):
    source = ROOT / "scripts" / "index-starter"
    index = json.loads((source / MANIFEST).read_bytes())
    manager = json.loads((ROOT / "scripts" / "starter" / MANIFEST).read_bytes())
    address = index["address"]
    if not valid_address(address) or address != manager["lockr_directory"] or index["merged_type"] != INDEX:
        raise ValueError("The index does not match the signed manager")
    read_entries(source / ENTRIES_FILE)
    with tempfile.TemporaryDirectory(prefix="lockr-index-") as folder:
        work = Path(folder)
        xite = work / address
        xite.mkdir()
        for name in FILES:
            shutil.copyfile(source / name, xite / name)
        package(server, xite, FILES, output, work)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", default="epix-server")
    parser.add_argument("--starter", action="store_true", help="Repackage the optional signed index")
    parser.add_argument("--data-dir", type=Path, help="Private signing profile outside the repository")
    parser.add_argument("--output-dir", type=Path, required=True, help="Fresh public release directory")
    parser.add_argument("--entries", type=Path, help=f"Public {ENTRIES_FILE}")
    parser.add_argument("--address", help="Update this directory with the existing signing profile")
    args = parser.parse_args()
    output = args.output_dir.resolve()
    try:
        if args.starter:
            if args.data_dir or args.entries or args.address:
                parser.error("The existing index needs no new entries, address or signing profile")
            return starter(args.server, output)
        if not args.data_dir or not args.entries:
            parser.error("Supply --entries and --data-dir to sign a directory")
        profile = args.data_dir.resolve()
        if profile.is_relative_to(ROOT) or profile.is_relative_to(output) or output.is_relative_to(profile):
            raise ValueError("Keep the private profile outside the source tree and separate from the output")
        entries = read_entries(args.entries)
        xite, manifest = prepare(args.server, profile, args.address, output)
        sign(args.server, profile, xite, manifest, entries)
        with tempfile.TemporaryDirectory(prefix="lockr-index-", dir=profile) as work:
            package(args.server, xite, FILES, output, Path(work))
    except (OSError, ValueError, RuntimeError, KeyError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
