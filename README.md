# Epix Lockr

Epix Lockr is a standalone [EpixNet](https://github.com/EpixZone/EpixNet)
xite for storing and sharing files. Anyone can clone a Lockr to get their
own address, signing key and empty library. You control the code, uploads,
sharing, recommendations and comments in your Lockr. It keeps working
even if the original Lockr goes offline.

Epix Lockr supports both 43-character legacy Xite addresses (Bech32)
and 63-character hybrid Xite addresses (Bech32m). Use the complete address
in Lockr links. Local profile and recipient addresses stay 43 characters.

## Share viewer libraries across Xites

Other Xites can [use the installed Lockr PDF viewer](docs/shared-viewer.md)
and pin its three shared scripts. To reproduce the signed viewer release,
run `python3 scripts/build.py --starter --server /path/to/epix-server`.
Use the resulting public ZIP for offline installs.

## Use a photo across Xites

Open your name in xID and choose **Add photo**. The [xID photo Lockr](docs/xid.md)
holds one public picture per name. It is deployed separately from personal
Lockrs. You can replace your picture from the same screen.

## Create your Lockr

Open an existing Lockr in EpixNet. Choose **Clone** or **Clone to get
started**, then confirm **Create xite** in the EpixNet wrapper. To create
another Lockr from one you own, choose **Clone this Lockr**. You can also
clone from the EpixNet sidebar.

For an offline starter, import a signed ZIP from `dist/`. If you cloned
the Git repository, [build a starter](#develop-and-distribute) first.
Each build creates a new address. Use its ZIP path and address in place
of the examples below, including the local starter link.

With your node stopped, run these commands from this project using the
same data directory as your normal node.

```sh
epix-server importBundle dist/epix1pr93hfyxkxqs09y5z7w0j8wpya99vfaqgwus93.zip
epix-server siteVerify epix1pr93hfyxkxqs09y5z7w0j8wpya99vfaqgwus93
```

If your node uses a custom data directory, add `--data-dir /path/to/profile`
before each action. Restart the node, open the [local starter](http://127.0.0.1:42222/epix1pr93hfyxkxqs09y5z7w0j8wpya99vfaqgwus93/)
or select **Epix Lockr** on the dashboard. Adjust the port if needed.
Choose **Clone to get started**. The ZIP contains only public files.
The starter's signing key was discarded. Your node keeps the signing key
for your clone. Back up your private node profile securely.

## Use your Lockr

- Open **Manage Lockr** to rename **My Lockr** and choose whether to show
  approved comments. Choose **Upload** to add a public or encrypted file.
  Only the Lockr owner can upload or remove files. Anyone can browse
  public files without a profile.
- Choose **Share Lockr**, then **Copy link** to copy the Lockr address.
  **Share** in the file dialog gives you a direct link in the form
  `epix://<address>/?file=<id>`.
- **Discover Lockrs** lists the source of a clone and the owner's public
  recommendations. Use **Add Lockr** or **Unlist** to curate them.
  **Open link** accepts a bare address or a shared link.
- **Refresh** rereads the local node's synced files. Check the EpixNet
  publishing notification for peer delivery. Use **Manage Lockr** and
  **Publish again** to retry. Keep a node with all file chunks online.
  A signed catalog alone cannot supply missing files.
- **Open** or **Unlock** offers previews and downloads. The node may ask
  for optional file permission. Grant it and retry. Files can be 1 byte to
  256 MiB. Only **Download** assembles a complete file for saving.
- **Moderation** lets the owner approve, dismiss or hide comments, block
  authors and unblock them. Only public files accept comments. A signed
  comment is public immediately, even while waiting for approval. Moderation
  controls how the Lockr displays it. An approval binds the comment text,
  author, display name, timestamp, Lockr address, room and message ID.

## Play or preview a file

Open a file and choose **Play audio**, **Play video**, **View image** or
**Read PDF**. Use **Close preview** to stop. After unlocking, the Audio,
Videos, Images and PDFs filters include files shared with your key.
Existing encrypted files can use these previews without a new upload.

| Format | What the preview reads |
| --- | --- |
| MP3, M4A, AAC, Ogg, Opus, WebM audio, WAV, FLAC | The player requests audio as it plays. Seeking can skip chunks. |
| MP4, WebM, Ogg video, QuickTime | The browser requests playback data and may need an index near the end first. |
| JPEG, PNG, GIF, WebP, AVIF | Images load progressively when the encoding and browser allow it. A complete image generally needs all chunks. |
| PDF | The local viewer requests byte ranges for the selected page. Document structure can require chunks throughout the file. |

Audio, video and images use the browser's built-in decoders. They require
service workers on the Lockr's isolated, secure content origin. Use the local
EpixNet node if the browser blocks streaming. Codec support varies. PDF
pages render locally with PDF.js. Scripts, interactive forms and links are
disabled. Some specialized scans and fonts may require a separate viewer.
Unsupported files still have **Download**.

The xite verifies and decrypts 1 MiB chunks on demand. It holds up to two
decrypted chunks in the reader cache per open preview. Each preview uses
the existing permissions. The xite writes no separate plaintext file.
EpixNet may keep encrypted chunks on disk. Browser playback buffers,
decoded images and PDF.js use additional memory. PDF.js can reserve memory
for the whole document. A file smaller than one chunk decrypts in full.

## Share an encrypted file

1. The owner and readers open the **same Lockr**. Each chooses **Create
   profile**, grants `LOCAL_PROFILE`, saves a public display name and
   chooses **Enable encryption**. An xID is optional. A different clone
   has different profiles and keys.
2. Use a unique passphrase of at least 14 characters. Choose **Back up
   key**. Save the encrypted backup and passphrase separately. The file key
   is independent of your EpixNet master seed. To restore it, recover the
   same EpixNet identity on the original Lockr, then use **Restore key**.
3. The public key is announced in a signed post. If the owner cannot see
   it, wait for sync, use **Announce key** again and refresh. Local profile
   history and the number of profiles returned by the node are bounded.
4. The owner chooses **Upload**. Outside a folder, the default encrypts
   for the owner alone. To share, select **Encrypted · folder, groups or
   people**. Compare each reader's
   full profile address and fingerprint with them over another trusted
   channel and choose up to seven readers. Sending a link alone grants
   no access.
5. Recipients open the link and unlock their key with their passphrase.
   Choose **Lock** in the profile to hide the names and lock the file key.

## Manage groups and folders

The owner can grant read access to people, groups or both. Only the owner
can upload, organize, moderate or change permissions.

1. In **Groups**, choose **New group**, name it and select members.
   Each group supports up to seven members with file keys on this Lockr.
   Choose **Review changes**, then **Apply changes**. You can also create an empty group.
2. In **Folders**, choose **New folder**. Select a group or individual
   readers. Folders can be nested up to eight levels, and access flows
   down through every subfolder. Open the folder and choose **Upload**
   to encrypt a new file with those permissions.
3. To move an existing file, open it and choose **Manage access**. Choose
   the destination folder. You can also grant direct access on the file.
   A file can have up to seven distinct readers in addition to its owner,
   counting all direct, group and inherited grants together.
4. Use **Edit group** to change membership across the Lockr. Open a folder
   and choose **Manage access** to change readers, rename it or move it.
   Check the list of affected files and people before applying. Removing
   someone from a group leaves their direct access and other grants intact.
   To remove inherited access, edit the parent grant or move the file.
5. Readers unlock **Folders** to see the paths of files shared with them.
   Even a direct file grant reveals that file's full path. Empty folders
   and membership lists are private to the owner. All public
   files remain at the root. Choose **Encrypt file** to bring one into a
   protected folder. Existing public copies and comments may persist.

For example, sharing a folder named Workshop with the Coaches group gives
every coach access to new and existing files under Workshop. A coach who
also received one file directly keeps that file after leaving the group.

When a reader joins, the xite wraps the file key for the expanded list.
When a reader loses their last grant, the xite re-encrypts affected files
with fresh keys. Keep the original chunks available and allow enough disk
space for the replacements. File links stay the same. Changes take effect
for peers when they sync the updated catalog. Anyone with earlier versions,
keys or downloaded copies may retain access to those versions.

For a file created with the original v1 encryption format, choose everyone
who should still have access on the first edit. The original format did
not record a reader list. The xite re-encrypts that file once to migrate it.

## Follow a large update

**Review access** lists ten affected files per page. For a removal, check
the amount of data that needs re-encryption and allow extra disk space.
Key-only changes keep the existing file data.

After **Apply changes**, the panel shows the current file, file count,
elapsed time and a progress bar. It estimates time left in the file step
after a few seconds of work. Each key or path change counts as one unit.
Re-encryption counts one unit per 1 MiB chunk, including the last partial
chunk. The panel also tracks the amount of data processed.

Use **Pause** and **Resume** while the xite works on files. **Cancel
update** stops at a safe point, removes staged chunks and returns to the
review. The previous catalog stays in effect. Cancelling discards the
work done so far. Keep the tab open even while paused. Closing the tab
does not save a checkpoint.

After file processing, the xite disables cancellation to finish saving
and signing. Cleanup has its own progress bar. Publishing waits for a
response from the local node. Check the EpixNet notification for delivery
and use **Manage Lockr** then **Publish again** to retry.

The main library displays 40 files at a time. After unlocking, encrypted
names appear in batches, so search results and shared folders can fill
in while the xite reads names.

## Security

Only unlock keys on a Lockr you trust. The Lockr's JavaScript handles the
passphrase, unlocked keys and plaintext. The app stores a passphrase-encrypted
key in the node's private per-xite user settings. The xite publishes the
public key, ciphertext, sender, exact size and number of key copies.
The length of the encrypted name and folder path is visible as well.
The file name, media type, folder path and contents are encrypted.
Group and folder settings are encrypted separately for the owner.

[X-Wing](https://datatracker.ietf.org/doc/draft-connolly-cfrg-xwing-kem/)
combines ML-KEM-768 and X25519 for file key exchange. The app uses
XChaCha20-Poly1305 for authenticated encryption. A new hybrid Lockr requires
both secp256k1 and ML-DSA-65 signatures on its root.
This implementation has no independent security audit or forward secrecy.
See the [file format and security notes](docs/crypto.md).

## Develop and distribute

The HTML, CSS, frame bridge, library and vendored cryptography run locally.
No external scripts, plugins, client patches or special server flags are
required. Hybrid Lockrs need a node with native Xite address support.
Profiles need a node with the existing local profile commands.
They are unavailable on public gateways.

The root manifest template is `content.json`. The stock `siteClone` command
copies `data-default/` to `data/`, generates and signs the live user rules
and retains the defaults for future clones. Files under `data/objects/`
are optional 1 MiB chunks, with 40 extra bytes per encrypted chunk. The
small `version.bin` marker gives empty clones a fresh optional file list.
The signed `data/catalog.json` holds metadata, links and moderation decisions.
The app limits it to 8 MiB, 4,096 files and 64 recommendations. The
private policy has a separate 512 KiB limit. **Manage Lockr** shows current
catalog usage. Each reader needs a separate encrypted key per file, so the
byte limit can apply well before the file limit. In the 2,000-file test
below, the catalog grew from 4.26 MiB to 7.30 MiB after adding the first
reader. Adding a second reader would exceed the limit. Node storage and
manifest limits also apply.

Use one editing tab at a time. Uploads write chunks, check that the
catalog is unchanged, write the new catalog, sign and then publish.
For access changes the xite stages all replacements, signs the new
catalog, removes the old chunks, signs again and publishes. If cleanup
stops, use **Publish again** in **Manage Lockr** to resume. A crash or
signing failure can leave unsigned drafts. Inspect the files before
signing or reverting them in EpixNet. Keep backups.

To update an existing Lockr, back it up first. Copy the new
`index.html`, `app.js`, `access.js`, `library.js`, `frame.js`, `style.css`,
`preview.js`, `preview-worker.js`, `pdf-viewer.js` and `vendor/` from this
project to that xite. Keep its own `content.json`, `data/`, profile and
keys. To update the dashboard listing, edit the `title` and `description`
in the existing `content.json`. Sign and publish the changes. A new clone
starts empty and cannot read another Lockr's encrypted catalog.

To build a new signed starter, use Python 3.9+ and a stock server binary.
The command creates a fresh address, signs the xite, imports the public ZIP
into a second temporary profile and checks it. Output goes to `dist/`.
On a node that creates hybrid addresses, the build also requires both
owner signatures on `data/users/content.json`, the Lockr's user directory
rules. Clones inherit those rules. Existing Lockrs keep their signing policy.

```sh
python3 scripts/build.py --server /path/to/epix-server
```

By default the temporary signing profile is discarded. To retain control of
the new address, add `--data-dir /new/private/authoring-folder`. Pick a new
folder outside this project. Never distribute this private directory.
Share the signed ZIP or seed the public xite from a node. Cloned owners
can also edit the app assets in their own xite and sign the changes.

The bundled cryptography and PDF viewer work offline. Use Node.js 22.13
or later to rebuild the vendor files and run the tests. The PDF.js package
and its license are pinned in the project.

```sh
npm ci --ignore-scripts
npm run build
npm test
```

To exercise a 2,000-file group addition with real encryption and a simulated
node, run the separate bulk test. It also checks the size limit before a
second grant and verifies that file data is unchanged.

```sh
node tests/bulk.cjs
```

To exercise actual two-generation cloning, run the following against a
stock EpixNet checkout with its build dependencies cached. This test runs
locally with temporary profiles and no network peers.

```sh
python3 tests/clone.native.py dist/epix1pr93hfyxkxqs09y5z7w0j8wpya99vfaqgwus93.zip --epixnet ../EpixNet
```
