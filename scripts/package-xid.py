#!/usr/bin/env python3
"""Package and independently verify the signed xID photo Lockr."""
import argparse
import json
from pathlib import Path
import tempfile

from build import CHILD, MANIFEST, ROOT, package, stage_files


ADDRESS = "epix1da5w4e578naeam55ww0uz4mfm0qplh9khr0vdff4et43ag0rykaqaza802"
FILES = (MANIFEST, CHILD, "index.html", "style.css", "favicon.svg")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", default="epix-server")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    source = ROOT / "xid-lockr"
    sources = {name: source / name for name in FILES}
    if any(item.is_symlink() or not item.is_file() for item in sources.values()):
        raise ValueError("Missing or invalid signed asset")
    root = json.loads(sources[MANIFEST].read_text(encoding="utf-8"))
    if root["address"] != ADDRESS or set(root["files"]) != set(FILES[2:]):
        raise ValueError("Unexpected photo Lockr address or file list")
    with tempfile.TemporaryDirectory() as folder:
        work = Path(folder)
        xite = work / ADDRESS
        stage_files(xite, sources, {})
        package(args.server, xite, sources, args.output, work)


if __name__ == "__main__":
    main()
