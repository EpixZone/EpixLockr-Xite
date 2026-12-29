# Epix Lockr

Use the main [EpixNet](https://github.com/EpixZone/EpixNet) Xite to
create and manage your personal Lockrs. Each Lockr is a separate merged
Xite with its own address, signing key, files and sharing settings. You can
manage several from **My Lockrs** without downloading other people's files.

Each personal Lockr also works on its own. Share its address with readers
or open it directly if the main Xite is offline. Use the full address in
links, either 43 characters for legacy Xites (Bech32) or 63 for hybrid
Xites (Bech32m). Each person's signing address within a Lockr is 43
characters.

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

1. Open [Epix Lockr on your local node](http://127.0.0.1:42222/epix18ketw9pqv0lyu9qfclfqf3qmsvge8d9655a8lkhzqxckc0hjvd2qfnkx2a/).
   Adjust the port if needed. For an offline install, [import the signed
   starter](#install-the-signed-starter).
2. In **My Lockrs**, choose **Connect my Lockrs** and approve
   `Merger:EpixLockr`. This lets the manager work with merged Lockrs on
   your node. The app lists only active Lockrs you own with a stored
   signing key. It reads their names from local signed catalogs.
3. Choose **Create Lockr** and confirm **Create xite** in EpixNet.
   The manager opens your empty clone. Back up your private node profile
   securely so you can keep signing updates.
4. Return to **My Lockrs** to create another or choose **Manage** beside
   an existing one. Switching Lockrs closes the preview and locks the
   previous file key. **Open Lockr** visits the personal Xite directly.
   Select the **Epix Lockr** logo or name to return to the main Xite.

You can also visit a personal Lockr and choose **Clone**, **Clone to get
started** or **Clone this Lockr**. Each new clone starts empty. Cloning
copies the app and defaults. Your source's files, comments and private
settings stay with the source. To connect a Lockr created before merged
Xites were supported, [update it in place](#update-an-existing-lockr).

## Find other Lockrs

**Recommendations** belongs to the personal Lockr you are viewing. It shows
the source of a clone and public recommendations chosen by its owner.
Use **Add Lockr** or **Unlist** to edit your own list. **Open link**
accepts a bare address or an `epix://` link.

**Explore Lockrs** in the main Xite uses a separate public directory.
Choose **Add index** and approve `Merger:EpixLockrIndex` to download it
the first time. You can skip this permission and still manage your Lockrs.
The app checks the signed directory's address, type, file size and hash
before showing the names and addresses. Search locally and choose
**Open Lockr** to visit one. Adding the index never downloads the listed
Lockrs or their file chunks.

The directory signer chooses the entries. Creating a Lockr or adding a
recommendation never lists it automatically. The starter index is empty.
Anyone with your address can still open your Lockr and read its public
files. Encrypt files you want to restrict.

## Use your Lockr

- Open **Manage Lockr** to rename **My Lockr** and choose whether to show
  approved comments. Choose **Upload** to add a public or encrypted file.
  Only the Lockr owner can upload or remove files. Anyone can browse
  public files without a profile.
- Choose **Share Lockr**, then **Copy link** to copy the Lockr address.
  **Share** in the file dialog gives you a direct link in the form
  `epix://<address>/?file=<id>`.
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

## Use your xID

You can browse public files without an xID. To comment or set up encryption,
open a personal Lockr and choose **Select xID** or your current name. Select
a linked `.epix` name in EpixNet. Review the address and permissions in
the prompt.

- In the manager, **Allow for this session** lets the app read public
  profiles and messages, link your selected xID, post as you and read or
  create the encrypted `fileKey` setting on the selected Lockr. This
  approval covers one Lockr and identity in the current wrapper session.
  You may need to approve again after changing Lockrs or identities.
- When visiting the personal Xite directly, grant `LOCAL_PROFILE` there.
  EpixNet asks you to confirm **Publish xID** when linking the name.
  The manager has its own approval even if you granted access directly.

Choose **Use** with your selected name to link it publicly to your
profile, including its history, comments and key announcements on this
Lockr. If it already has a linked xID, select that identity. Your
per-Lockr signing address stays the same when you manage the same Lockr
from the main Xite or open it directly.

## Share an encrypted file

1. The owner and readers [use their xIDs](#use-your-xid) on the **same
   personal Lockr**. Each opens **xID and encryption** and chooses
   **Enable encryption**. A different clone has separate keys.
2. Use a unique passphrase of at least 14 characters. Choose **Back up
   key**. Save the encrypted backup and passphrase separately. To restore
   it, recover the same EpixNet identity, select the original xID on that
   Lockr and choose **Restore key**. Your master seed alone cannot restore
   the file key.
3. The public key is announced in a signed post. If the owner cannot see
   it, wait for sync, use **Announce key** again and refresh. The node
   returns a limited number of profiles and recent posts.
4. The owner chooses **Upload**. Outside a folder, the default encrypts
   for the owner alone. To share, select **Encrypted · folder, groups or
   people**. Compare each reader's full signing address and key fingerprint
   with them over another trusted channel. Choose up to seven readers.
   Sending a link alone grants no access.
5. Recipients open the link and unlock their key with their passphrase.
   Choose **Lock** in **xID and encryption** to hide the names and lock
   the file key.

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

Only unlock keys on a Xite you trust. The manager's JavaScript handles
the passphrase, unlocked keys and plaintext when you manage a Lockr.
When you open a personal Xite directly, its own code handles them.
The node saves the encrypted backup in that Lockr's private settings.
The Lockr publishes the public key, ciphertext, sender, exact size and
number of key copies.
The length of the encrypted name and folder path is visible as well.
The file name, media type, folder path and contents are encrypted.
Group and folder settings are encrypted separately for the owner.

[X-Wing](https://datatracker.ietf.org/doc/draft-connolly-cfrg-xwing-kem/)
combines ML-KEM-768 and X25519 for file key exchange. The app uses
XChaCha20-Poly1305 for authenticated encryption. A new hybrid Lockr requires
both secp256k1 and ML-DSA-65 signatures on its root.
This implementation has no independent security audit or forward secrecy.
See the [file format and security notes](docs/crypto.md).

## Install the signed starter

Use a local EpixNet node with hybrid Xite support. The manager needs
`siteClone` and the merger commands. For account features, use a version
that supports `certXid`, `localProfileUseXid` and session approval through
`mergerProfile`. Older nodes without `mergerProfile` can still manage
public files. Public gateways cannot grant local profile access.

Run the first command from an unmodified release checkout. It repackages
the signed manager without a private key. Stop your node before importing
the ZIP into its usual profile. For a custom profile add
`--data-dir /path/to/profile` before each server action.

```sh
python3 scripts/build.py --starter --server /path/to/epix-server
manager=epix18ketw9pqv0lyu9qfclfqf3qmsvge8d9655a8lkhzqxckc0hjvd2qfnkx2a
epix-server importBundle "dist/$manager.zip"
epix-server siteVerify "$manager"
```

Restart the node and open **Epix Lockr** on the dashboard. The public
ZIP contains the manager and its clone template. The directory has its
own address and can be installed separately.

## Update an existing Lockr

Upgrade a personal Lockr in place to keep its file links, keys and readers.

1. Back up the Lockr, private node profile and encrypted file key.
2. Copy the new `index.html`, `favicon.svg`, `style.css`, `app.js`,
   `access.js`, `library.js`, `spaces.js`, `frame.js`, `preview.js`,
   `preview-worker.js`, `pdf-viewer.js` and `vendor/` to the personal Xite.
3. Edit its **own** root `content.json` to set `"merged_type": "EpixLockr"`.
   Keep its address, signing policy, include rules, `data/`, defaults
   and keys intact. Leave `lockr_manager` unset. Do not copy the manager's
   `content.json` or `content.json-default` onto the personal Xite.
4. Sign and publish with the existing owner key. Keep the Xite serving on
   the same node. Open **My Lockrs** and choose **Refresh**. Check the
   address before unlocking the file key.

## Develop and distribute

The main `content.json` sets `lockr_manager` to true and has no
`merged_type`. Its signed `content.json-default` tells `siteClone` to make
an `EpixLockr` merged Xite with automatic optional downloads off.
EpixNet initializes `data/` from `data-default/`, signs the user
directory rules and keeps the defaults for future clones. The manager
operates on `merged-EpixLockr/<address>/` paths. The personal Xite signs
and publishes its own catalog and files.

Files under `data/objects/` are optional 1 MiB chunks with 40 extra
bytes per encrypted chunk. The small `version.bin` marker gives empty
clones a fresh optional file list.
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

### Build a manager with a new address

Use Python 3.9+ and an EpixNet server binary. The command creates a
fresh address, signs the Xite, imports the public ZIP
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

### Package or publish an index

The shipped public files in `scripts/index-starter/` form a signed empty
index. To seed it unchanged, run this from the project root. The ZIP
contains only three public files under the index address.

```sh
python3 scripts/build_index.py --starter --server /path/to/epix-server --output-dir dist
```

Import the ZIP at the printed path and run `siteVerify` with the index
address. Start the node and keep it serving the index.

To curate a different directory, start with a copy of
`scripts/index-starter/lockrs.json`. Add objects with only `address`
and `name` to its `lockrs` array. Each full Xite address must be unique.
Names may use up to 60 UTF-16 code units. The version 1 JSON file may
contain up to 1,000 entries and occupy up to 256 KiB. Everything in
this file will be public.

```sh
python3 scripts/build_index.py --server /path/to/epix-server \
  --entries /path/to/lockrs.json --data-dir /new/private/index-profile \
  --output-dir /new/public/index-release
```

Keep the private signing profile outside the repository and separate from
the public output. To update the list, use the same profile, pass
`--address` with the index address and choose a fresh output directory.
Seed the new signed release. Changing the directory address requires
setting `lockr_directory` in the main manifest and signing the manager
again. Updates to listings at the same address only require the directory
signer.

### Test the release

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

Run the directory tests with `EPIX_SERVER` set to include offline
creation and update of a signed index. The native clone test uses an
EpixNet checkout with cached build dependencies. It verifies the manager,
two generations of personal Lockrs and their signatures without network
peers. Substitute your own manager ZIP if you built a new address.

```sh
node --test tests/spaces.test.cjs
EPIX_SERVER=/path/to/epix-server python3 tests/test_build_index.py
python3 tests/clone.native.py dist/epix18ketw9pqv0lyu9qfclfqf3qmsvge8d9655a8lkhzqxckc0hjvd2qfnkx2a.zip --epixnet ../EpixNet
```
