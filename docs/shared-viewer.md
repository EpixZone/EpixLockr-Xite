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

## Play media in the source Lockr

Lockr vendors EpixFrame’s `dist/epix-playback.js` and `extras/epix-files.css`
under `vendor/`. Update them together. The standalone player uses the same
transport and transfer panel as embedded EpixFiles cards. Lockr supplies
the reader, so encrypted records still unlock locally and playback stays
range-based. Closing playback aborts the reader and all source monitors.

## View a public thumbnail on request

For a Lockr file card, **…** then **Show thumbnail** requests only the
signed indexes and separate optional JPEG. Custom interfaces can call
`await files.thumbnail(href, signal)` from an explicit user action.
The result contains a JPEG Blob and its signed hash. Revoke any object
URL when the preview closes. A missing preview leaves the file link
usable. Keep encrypted previews in Lockr after the recipient unlocks
the file.

## Let editors attach files from Lockr

Use an EpixNet release with the wrapper's Xite picker and matching
EpixFrame and EpixFiles clients. The main manager hosts the picker.
Keep its address in your signed app configuration. The attachment code
runs inside the installed manager. Your editor needs no merger grant,
signing privileges or access to the user's Lockr key.

```js
const files = EpixFiles.create({frame});
const disconnect = files.installAttachments(form, "textarea", {
  address: "epix18ketw9pqv0lyu9qfclfqf3qmsvge8d9655a8lkhzqxckc0hjvd2qfnkx2a"
});
```

Custom send actions should check `files.attachmentsPending(form)`. Call
`files.cancelAttachments(form)` when replacing a draft and `disconnect()`
when unmounting the editor. Give each new draft a fresh session.

The wrapper opens `?pick=1` from a user action and supplies the caller
address and a single message port. Lockr verifies its manager role first.
After `ready`, each `request` carries only an array of up to 100 nonempty
browser Files. An empty array opens the picker for manual selection.
The caller cannot specify an upload path, access grants or automatic
approval. The manager checks ownership, current identity and signed
catalog before returning links. The result contains only ordinary file
links and a `keepOpen` flag. Progress reports carry numeric counts.
Neither password links nor decrypted names, keys or group lists cross
the port. Files pasted into the calling editor are already visible to it.
Choose sensitive files directly in Lockr when the editor should only
receive a link.
