# Reuse the installed Epix Lockr PDF viewer

The signed starter at `epix18ketw9pqv0lyu9qfclfqf3qmsvge8d9655a8lkhzqxckc0hjvd2qfnkx2a`
shares three scripts. The viewer, PDF.js library and PDF worker stay in
one installed Xite. The consumer can render a PDF without granting access
to other files in the starter. The document itself still needs a separate
permission from its source Xite.

Use `python3 scripts/build.py --starter --server /path/to/epix-server`
from the unmodified release checkout to recreate the pinned public
starter ZIP. The build imports and verifies it in a fresh profile. The
two public manifests in `scripts/starter/` contain the release signatures.
Repackaging requires matching assets. After editing the app, build a new
address or have the original owner sign the updated release.

## Consume the viewer

Declare Epix Lockr in the consuming Xite's signed `prerequisites` list.
Use `required: false` if only PDF previews need the library. The optional
EpixFiles client in [EpixFrame](https://github.com/EpixZone/epixframe)
takes a `pdfViewer` configuration with this release's `address` and a
`pins` map. Copy the `sha512` value for each path in the signed starter's
`shared_assets` array from its `files` declarations into that map.

When a reader requests a PDF, the consumer checks for the installed viewer.
The wrapper asks before adding a missing prerequisite. The consumer loads
only its pinned scripts. The viewer reads the document in ranges from the
consumer, without sending the document to the viewer's publisher.

Only pin scripts you have reviewed. They execute in the consuming page.
Never take viewer code, addresses or library digests from user posts.
An update to the provider cannot change the code that an existing
consumer accepts. Review a new release and update the pins together.

## File links and downloads

Use `epix://<Lockr address>/?file=<file ID>` for a public file. A current
EpixFrame viewer resolves its signed listing and reads ranges from named
files, opaque public objects and older numbered chunks. The file ID is
stable across moves. Resolve the current listing each time a viewer opens.
Keep password links private and open encrypted files in the source Lockr.

Lockr ships a local copy of EpixFrame's `dist/epix-save.js` as
`vendor/epix-save.js`. It works with the matching download handler in
`preview-worker.js`. Keep the helper and worker in sync when updating.
The three shared PDF assets remain the only scripts a consuming Xite
needs from Lockr for PDF rendering.
