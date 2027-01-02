#!/usr/bin/env python3
"""Build and verify a fresh, offline Epix Lockr xite with stock epix-server."""

import argparse
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import zipfile


ROOT = Path(__file__).resolve().parents[1]
MANIFEST = "content.json"
CLONE_TEMPLATE = "content.json-default"
CHILD = "data/users/content.json"


def public_assets(base):
    if base.is_symlink():
        raise ValueError(f"Refusing symlink {base}")
    for src in sorted(base.rglob("*")):
        if src.is_symlink() or src.name.startswith("."):
            raise ValueError(f"Unexpected public asset {src}")
        if not src.is_dir():
            yield src


def default_destination(relative, sources):
    """Check the destination before Path can normalize empty or relative segments."""
    parts = [part.removesuffix("-default") for part in relative.parts]
    name = "/".join(parts)
    if name in sources or any(part in ("", ".", "..") for part in parts):
        raise ValueError(f"Invalid default destination {name}")
    return name


def validate_vendor_assets(sources):
    for asset in ("crypto.js", "pdf.js", "pdf-worker.js", "pdf-LICENSE.txt",
                  "RemovalRegistry.js", "RemovalRegistry-LICENSE.txt"):
        if "vendor/" + asset not in sources:
            raise ValueError(f"Missing vendor/{asset}. Run npm ci and npm run build first.")
    if "vendor/epix-save.js" not in sources:
        raise ValueError("Missing vendor/epix-save.js. Restore the matching EpixFrame download helper.")
    for asset in ("epix-playback.js", "epix-files.css"):
        if "vendor/" + asset not in sources:
            raise ValueError(f"Restore vendor/{asset} from the matching EpixFrame build.")


def validate_sources(sources):
    validate_vendor_assets(sources)
    if CHILD not in sources:
        raise ValueError("Missing data-default/users/content.json-default")
    for src in sources.values():
        if src.is_symlink() or not src.is_file():
            raise ValueError(f"Missing or invalid public asset {src}")
    manager = json.loads(sources[MANIFEST].read_bytes())
    clone = json.loads(sources[CLONE_TEMPLATE].read_bytes())
    if manager.get("lockr_manager") is not True or "merged_type" in manager:
        raise ValueError("The main Lockr must manage spaces without joining them")
    if clone.get("merged_type") != "EpixLockr" or clone.get("lockr_manager"):
        raise ValueError("The clone template must create an EpixLockr space")
    if clone.get("autodownloadoptional_default") is not False:
        raise ValueError("Personal Lockrs must default to on-demand file downloads")


def public_sources():
    """Map public output names to sources. Only public asset trees recurse."""
    root_files = (
        "index.html", "favicon.svg", "app.js", "access.js", "identity.js", "sales.js", "library.js", "frame.js", "style.css",
        "attachment-picker.js", "spaces.js", "index-policy.js", "public-catalog.js", "recipient-picker.js", "public-folders.js", "object-store.js", "collection.js",
        "thumbnails.js", "thumbnail-store.js", "playback.js", "bulk-zip.js", "bulk.js", "upload-queue.js",
        "folder-shares.js", "catalog-tree.js", "folder-store.js", "preview.js", "preview-worker.js", "pdf-viewer.js", MANIFEST, CLONE_TEMPLATE,
    )
    sources = {name: ROOT / name for name in root_files}
    for folder in ("vendor", "data-default", "evx"):
        for src in public_assets(ROOT / folder):
            relative = src.relative_to(ROOT)
            sources[relative.as_posix()] = src
            if folder == "data-default" and "purchases" not in relative.parts:
                sources[default_destination(relative, sources)] = src
    validate_sources(sources)
    return sources


def command(server, profile, action, *args):
    result = subprocess.run(
        [server, "--data-dir", profile, action, *args], stdin=subprocess.DEVNULL,
        capture_output=True, text=True, check=False,
    )
    # siteCreate prints the private key on stdout. Never forward that output.
    if result.returncode:
        raise RuntimeError(f"{action} failed ({result.returncode})\n{result.stderr.strip()}")
    return result.stdout.strip()


def manager_page(source, address):
    """Keep the home link pointed at this manager across generations of clones."""
    html = source.read_text(encoding="utf-8")
    page, count = re.subn(r'(<a id="home"[^>]* href="/)epix1[a-z0-9]+(/")',
                          rf'\g<1>{address}\g<2>', html)
    if count != 1:
        raise ValueError("Expected one Epix Lockr home link")
    return page


def stage_files(xite, sources, manifests):
    """Rewrite the home link only for a new manager. Copy signed pages unchanged."""
    for name, src in sources.items():
        dest = xite / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        if name in manifests:
            dest.write_text(json.dumps(manifests[name], indent=1) + "\n", encoding="utf-8")
        elif name == "index.html" and manifests.get(MANIFEST, {}).get("lockr_manager") is True:
            dest.write_text(manager_page(src, xite.name), encoding="utf-8")
        else:
            shutil.copyfile(src, dest)


def sign(server, profile, sources):
    def run(action, *args):
        return command(server, profile, action, *args)

    created = run("siteCreate")
    match = re.search(r"^Xite address:\s+(epix1[a-z0-9]+)$", created, re.MULTILINE)
    if not match:
        raise RuntimeError("Could not read the new xite address from siteCreate")
    address = match.group(1)
    xite = profile / "data" / address
    generated = json.loads((xite / MANIFEST).read_bytes())
    if generated["address"] != address or len(address) not in (43, 63):
        raise RuntimeError("Unexpected address in generated manifest")
    hybrid = len(address) == 63

    child = json.loads(sources[CHILD].read_bytes())
    child.pop("sign", None)
    child.pop("signs", None)
    child.update(address=address, inner_path=CHILD, modified=int(time.time()), files={})
    if not hybrid:
        # Legacy offline nodes cannot use a stored key for a child siteSign.
        payload = json.dumps(child, sort_keys=True)
        signature = run("siteSignMessage", address, payload)
        if run("cryptVerify", payload, signature, address) != "true":
            raise RuntimeError("Invalid user directory signature")
        child["signs"] = {address: signature}

    manifest = json.loads(sources[MANIFEST].read_bytes())
    manifest.pop("sign", None)
    manifest.update(address=address, address_index=generated["address_index"],
                    inner_path=MANIFEST, files={}, signs={})
    if hybrid:
        manifest["epix_publisher"] = generated["epix_publisher"]
        manifest["includes"][CHILD]["hybrid_owner"] = True
    stage_files(xite, sources, {MANIFEST: manifest, CHILD: child})
    run("siteSign", address, "--full")
    if hybrid:
        # The signed parent authorizes this include. Let EpixNet sign the
        # child with both stored owner keys, as it does during siteClone.
        run("siteSign", address, "stored", CHILD)
    run("siteVerify", address)
    signed = json.loads((xite / MANIFEST).read_bytes())
    declared = set(signed["files"]) | set(signed.get("files_optional", {}))
    expected = set(sources) - {MANIFEST, CHILD}
    if declared != expected or CHILD not in signed.get("includes", {}):
        raise RuntimeError(f"Check manifest includes and signed files: {sorted(declared ^ expected)}")
    return xite


def package(server, xite, sources, output, work):
    address = xite.name
    archive = work / f"{address}.zip"
    with zipfile.ZipFile(archive, "x", zipfile.ZIP_DEFLATED) as bundle:
        for name in sorted(sources):
            bundle.write(xite / name, f"{address}/{name}")

    # Importing to a second profile checks the public archive without the
    # author's private state. importBundle can exit successfully on zero imports.
    fresh = work / "verify"
    imported = command(server, fresh, "importBundle", archive)
    if f"Imported {address}" not in imported.splitlines():
        raise RuntimeError("The node did not import the signed bundle")
    command(server, fresh, "siteVerify", address)
    output.mkdir(parents=True, exist_ok=True)
    public = output / address
    public.mkdir()
    with (output / archive.name).open("xb") as target, archive.open("rb") as src:
        shutil.copyfileobj(src, target)
    for name in sources:
        dest = public / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(xite / name, dest)
    print(public)
    print(output / archive.name)


def starter(work, sources):
    """Reconstruct the signed shared viewer release without the signing key."""
    official = ROOT / "scripts" / "starter"
    address = json.loads((official / MANIFEST).read_bytes())["address"]
    if not re.fullmatch(r"epix1[a-z0-9]{58}", address):
        raise ValueError("Unexpected starter address")
    xite = work / address
    for name, path in sources.items():
        dest = xite / name
        dest.parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(official / name if name in (MANIFEST, CHILD) else path, dest)
    return xite


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", default="epix-server", help="Path to the epix-server binary")
    parser.add_argument("--starter", action="store_true", help="Repackage the signed shared viewer release")
    parser.add_argument("--data-dir", type=Path, help="New private authoring directory to retain the signing key. By default the key is discarded.")
    parser.add_argument("--output-dir", type=Path, default=ROOT / "dist", help="Public output (default dist/)")
    args = parser.parse_args()
    if args.starter and args.data_dir:
        parser.error("The existing starter needs no private profile")
    server = shutil.which(args.server)
    if not server:
        parser.error("Cannot find epix-server. Supply --server /path/to/epix-server")
    output = args.output_dir.resolve()
    try:
        sources = public_sources()
        with tempfile.TemporaryDirectory(prefix="epix-lockr-") as scratch:
            work = Path(scratch)
            if args.starter:
                package(server, starter(work, sources), sources, output, work)
                return
            profile = args.data_dir.resolve() if args.data_dir else work / "author"
            if profile == output or output in profile.parents or profile in output.parents:
                raise ValueError("Keep the private authoring directory separate from public output")
            if profile.is_relative_to(ROOT):
                raise ValueError("Choose a private authoring directory outside the source tree")
            profile.mkdir(mode=0o700, parents=True, exist_ok=False)
            xite = sign(server, profile, sources)
            package(server, xite, sources, output, work)
    except (OSError, ValueError, RuntimeError, KeyError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
