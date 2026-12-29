#!/usr/bin/env python3
"""Exercise siteClone twice on a public build using an offline EpixNet checkout."""

import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile


HERE = Path(__file__).resolve().parent


def compile_test(repo, binary):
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
    command = [
        "rustc", "--edition=2021", "--crate-name", "clone_native", HERE / "clone.native.rs",
        "-o", binary,
    ]
    for path in sorted(dependencies):
        command.extend(["-L", f"dependency={path}"])
    for name in ("epix_ui", "epix_core", "epix_content", "epix_xite", "base64", "serde_json", "tokio"):
        command.extend(["--extern", f"{name}={libraries[name]}"])
    subprocess.run(command, cwd=repo, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bundle", type=Path, help="Public dist/epix1....zip from scripts/build.py")
    parser.add_argument("--epixnet", type=Path, default=HERE.parents[1] / "EpixNet",
                        help="Stock EpixNet checkout (default ../EpixNet)")
    args = parser.parse_args()
    if not args.bundle.is_file() or args.bundle.suffix != ".zip":
        parser.error("Supply one signed public xite ZIP")
    if not (args.epixnet / "crates/epix-ui").is_dir():
        parser.error("Pass --epixnet /path/to/EpixNet")
    with tempfile.TemporaryDirectory(prefix="epix-lockr-clone-") as directory:
        work = Path(directory)
        binary = work / "clone_native"
        compile_test(args.epixnet.resolve(), binary)
        subprocess.run([binary, args.bundle.resolve()], cwd=work, check=True)


if __name__ == "__main__":
    main()
