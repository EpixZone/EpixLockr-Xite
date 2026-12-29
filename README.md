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

**Browse folders** searches locally held public folder paths and file
names across the Lockrs you own. Choose **Open** to manage a folder.
Unlock encrypted folders inside the corresponding Lockr.

## Find other Lockrs

**Explore Lockrs** in the main Xite uses a separate public directory.
Choose **Add index** and approve `Merger:EpixLockrIndex` to download it
the first time. You can skip this permission and still manage your Lockrs.
The app checks the signed directory's address, type, file size and hash
before showing the names and addresses. Search locally and choose
**Open Lockr** to visit one. Adding the index never downloads the listed
Lockrs or their file chunks.

The directory signer chooses the entries. Creating a Lockr does not
list it automatically. The starter index is empty.
Anyone with your address can still open your Lockr and read its public
files. Encrypt files you want to restrict.

## Use your Lockr

- Open **Manage Lockr** to rename **My Lockr** and choose whether to show
  approved comments. Choose **New public folder** or **New encrypted
  folder**. Open the destination folder to see **Upload**.
  Only the Lockr owner can upload or remove files. Anyone can browse
  public files without an xID.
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

Open a personal Lockr and choose your current name or **Select xID**.
EpixNet signs comments and public encryption keys with the linked identity
you select. Selecting a name alone publishes nothing. Posting makes that
name and signer public and can link your activity across Lockrs.

Each linked signer has its own encrypted file key backup per Lockr. Use
the same signer to open it directly or through **My Lockrs**. In the
manager, check the xID, personal Lockr and setting in the session prompt
before you approve access to the backup. You can read public comments
without that approval.

## Share an encrypted file

1. The owner and readers [use their xIDs](#use-your-xid) on the **same
   personal Lockr**. Each opens **xID and encryption** and chooses
   **Enable encryption**. A different clone has separate keys.
2. Choose **Use linked xID** for passwordless unlock, or **Use passphrase**
   to require a separate passphrase of at least 14 characters. Each person
   chooses independently. Choose **Back up key** and keep the encrypted
   backup. Restore it on this Lockr with **Restore key** and the original
   linked identity. Keep any passphrase separately.
3. The public key is announced in a signed post. If the owner cannot see
   it, wait for sync, use **Announce key** again and refresh. Lockr checks
   the signed messages against the current linked identities. A revoked
   or unverifiable signer cannot receive a new grant.
4. The owner opens an encrypted folder and chooses **Upload**. To
   add a reader, enter their xID and choose **Look up**. Select each
   linked identity that should have access. Compare the full signing
   address and key fingerprint over another trusted channel. You can
   also choose a group. Sending a link alone grants no access.
5. Recipients open the link and choose **Unlock with xID**. Check the
   requesting Xite, Lockr and signing address before approving **Unlock
   once** in EpixNet. Passphrase users choose **Unlock key** and enter
   their own passphrase. Choose **Lock** in **xID and encryption** to
   hide encrypted names and lock the file key.

### Switch an existing key to xID unlock

Open your personal Lockr directly. Under **xID and encryption**, choose
**Switch to xID unlock**. Unlock the old key once with your passphrase
and choose **Back up and switch**. Save the downloaded passphrase backup.
Then choose **Back up key** for the new xID backup. The file key,
fingerprint and sharing permissions stay the same. Older backup copies
still work with their original passphrase and signer.

A group has no shared password. Each member uses their own key. An xID
with several signers needs the exact signer selected for that backup.
The signing key alone cannot regenerate a lost file key backup.

## Manage groups and folders

The owner can grant read access to people, groups or both. Only the owner
can upload, organize, moderate or change permissions.

1. In **Groups**, choose **New group**, name it and look up each member
   by xID. Verify the address and key before selecting the signer.
   Each group supports up to seven members with file keys on this Lockr.
   Choose **Review changes**, then **Apply changes**. You can also create an empty group.
2. In **Folders**, choose **New encrypted folder**. Select a group or individual
   readers. Folders can be nested up to eight levels, and access flows
   down through every subfolder. Open the folder and choose **Upload**.
   Under **Inherited from folder**, groups and individual readers start
   checked. Uncheck any grant to skip it for this file only. **Can read**
   lists everyone who will still have access, including through other grants.
3. To move an existing file, open it and choose **Manage access**. Choose
   the destination folder. You can also grant direct access on the file.
   A file can have up to seven distinct readers in addition to its owner,
   counting all direct, group and inherited grants together.
4. Use **Edit group** to change membership across the Lockr. Open a folder
   and choose **Manage access** to change readers, rename it or move it.
   Check the list of affected files and people before applying. Removing
   someone from a group leaves their direct access and other grants intact.
   Open a file and choose **Manage access** to change its inherited
   permissions. Recheck a group or reader to follow that folder grant again.
5. Readers unlock **My groups** to see only the names of groups shared
   with their selected signer. Only the owner can see or edit the roster.
   A direct file grant reveals the path of that file. A folder grant
   also exposes the folder to its readers when empty.

Public folders work without a file key. Use **Move public files** to
reorganize them in batches. Choose **Encrypt file** to move a public
file into an encrypted folder. Earlier public copies and comments
may persist. Public and encrypted folders have separate trees.

For example, sharing a folder named Workshop with the Coaches group gives
every coach access to new and existing files under Workshop by default.
If you uncheck Coaches on one file, later additions to the group also
skip that file. A coach who received a separate direct grant keeps that
access after leaving the group.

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

Only unlock keys on a Xite you trust. The Xite you open receives the
unlocked file key, plaintext and any passphrase you enter. EpixNet keeps
the xID signing private key on the node. The node saves the encrypted
backup in the personal Lockr's private settings. With xID unlock, someone
with your linked signing private key and backup can open that file key.
Use a separate passphrase if you need protection independent of that key.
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
that supports `certXid`, `xidResolveName` and xID-signed user documents.
Passwordless unlock requires `xidSeal` and `xidOpen` on the local node.
Managing encrypted backups from **My Lockrs** also needs session approval
through `mergerSetting`. On older nodes, open the personal Lockr directly.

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

An in-place upgrade preserves the Lockr address and file links. Earlier
test builds used a separate signing address for each Lockr. Those key
backups, grants and comments are bound to the old address. Before upgrading
one of those builds, download any encrypted files you need and retain the
old backup. Set up encryption with the linked signer and share those files
again. Changing a backup label alone will not migrate it.

1. Back up the Lockr, private node profile and encrypted file key.
2. Copy the new `index.html`, `favicon.svg`, `style.css`, `app.js`,
   `access.js`, `identity.js`, `recipient-picker.js`, `folder-shares.js`,
   `folder-store.js`, `public-folders.js`, `collection.js`, `library.js`,
   `spaces.js`, `frame.js`, `preview.js`,
   `preview-worker.js`, `pdf-viewer.js` and `vendor/` to the personal Xite.
3. Edit its **own** root `content.json` to set `"merged_type": "EpixLockr"`.
   Keep its address, signing policy, include rules, `data/`, defaults
   and keys intact. Leave `lockr_manager` unset. Do not copy the manager's
   `content.json` or `content.json-default` onto the personal Xite.
4. Check that `data/users/content.json` and
   `data-default/users/content.json-default` authorize
   `"cert_signers": {"xid.epix": ["chain"]}` under `user_contents`.
   Sign and publish the user directory rules with the Lockr owner key
   if they changed.
5. Sign and publish the root with the existing owner key. Keep the Xite serving on
   the same node. Open **My Lockrs** and choose **Refresh**. Check the
   address before unlocking the file key. Older single-catalog Lockrs
   remain readable. To start with on-demand indexes, create a new Lockr
   through **My Lockrs**. An existing catalog needs its file rows split
   into indexes before setting `indexed`. Keep a backup.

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
New Lockrs start with a small signed `data/catalog.json` directory.
Visitors see the folder tree before downloading file listings. Opening
a folder requests its optional `data/folders/<token>.json` index. A
direct file link first requests one `data/lookup/<prefix>.json` to
locate its folder. These indexes are verified against the signed root.
Opening or downloading a file retrieves its chunks on demand. Owners
read their indexes from local storage when managing a Lockr.

Each folder holds up to 4,096 direct files. Subfolders have their own
limit. Each index and the directory must fit in 8 MiB, and the private
policy in 512 KiB. Multiple reader keys per file can fill an index
before the file count limit. Split files into smaller folders when an
index fills up. EpixNet also limits the signed manifest for the entire
Xite. Use additional Lockrs when the manifest or private policy fills up.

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
