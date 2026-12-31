#!/usr/bin/env python3
"""Opt in to a 100,000-file disk and signing test against an offline EpixNet checkout."""

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile


HERE = Path(__file__).resolve().parent


def compile_test(repo, binary, uploads=False):
    # Use Cargo's actual artifacts. Matching filenames by glob can silently link
    # against another checkout or older build with different features.
    build = subprocess.run(
        ["cargo", "build", "--locked", "--offline", "-p", "epix-ui",
         "--no-default-features", "--features", "test-support", "--message-format=json-render-diagnostics"],
        cwd=repo, env=dict(os.environ, CARGO_PROFILE_DEV_DEBUG="0"),
        check=True, stdout=subprocess.PIPE,
    )
    libraries = {}
    dependencies = set()
    for line in build.stdout.splitlines():
        message = json.loads(line)
        if message["reason"] == "compiler-artifact":
            for path in message["filenames"]:
                # Cargo may put each library in a separate artifact directory.
                dependencies.add(Path(path).parent)
                if path.endswith(".rlib"):
                    libraries[message["target"]["name"]] = Path(path)
    unit = "upload" if uploads else "scale"
    command = [
        "rustc", "--edition=2021", "--crate-name", unit + "_native", HERE / (unit + ".native.rs"),
        "-o", binary,
    ]
    for path in sorted(dependencies):
        command.extend(["-L", f"dependency={path}"])
    for name in ("epix_ui", "epix_core", "epix_xite", "serde_json", "tokio"):
        command.extend(["--extern", f"{name}={libraries[name]}"])
    subprocess.run(command, cwd=repo, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--epixnet", type=Path, default=HERE.parents[1] / "EpixNet")
    parser.add_argument("--workspace", type=Path, required=True,
                        help="Scratch directory with space for at least 100,000 small files")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--bulk", action="store_true", help="Test the Lockr UI against the offline node in Chromium")
    mode.add_argument("--uploads", action="store_true", help="Exercise fresh and resumed public and encrypted uploads")
    mode.add_argument("--private", action="store_true", help="Sign and reopen 100,000 encrypted files")
    args = parser.parse_args()
    if not (args.epixnet / "crates/epix-ui").is_dir():
        parser.error("Pass --epixnet /path/to/EpixNet")
    if not args.workspace.is_dir():
        parser.error("Pass an existing directory as --workspace")
    with tempfile.TemporaryDirectory(prefix="lockr-scale-build-") as build:
        uploads = args.uploads or args.bulk or args.private
        name = "upload_native" if uploads else "scale_native"
        binary = Path(build).resolve() / (name + (".exe" if os.name == "nt" else ""))
        compile_test(args.epixnet.resolve(), binary, uploads)
        with tempfile.TemporaryDirectory(prefix="lockr-scale-", dir=args.workspace) as profile:
            if uploads:
                # Run the local driver beside its freshly compiled test binary.
                driver = "bulk.native.cjs" if args.bulk else "upload.native.cjs"
                if args.private:
                    driver = "private.native.cjs"
                subprocess.run(["node", HERE / driver], cwd=binary.parent,
                               env=dict(os.environ, LOCKR_TEST_PROFILE=str(Path(profile).resolve()),
                                        EPIX_TEST_PYTHON=sys.executable),
                               check=True)
            else:
                subprocess.run([binary], cwd=profile, check=True)


if __name__ == "__main__":
    main()
