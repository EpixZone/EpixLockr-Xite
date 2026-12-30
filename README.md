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

Creating a Lockr does not list it automatically. The starter index is empty.
Anyone with your address can still open your Lockr and read its public
files. Encrypt files you want to restrict.

### Vote on a listing

Choose **Vote** next to a Lockr. You can vote to keep it or report malware,
abuse or a scam without opening the Lockr. Your xID and vote are public.
Each verified xID gets one vote per address across all linked identities.
The app checks the signature and the active xID link before counting it.

Explore hides a listing automatically as soon as a peer verifies both rules.

- At least 10 distinct xIDs voted to remove it.
- At least 75% of all votes on that Lockr favor removal, including keep
  votes in the total. For example, 12 remove and 4 keep qualifies.
  With 10 remove and 4 keep the listing stays visible.

There is no owner approval step. Peers can see different totals while
votes sync. Each peer remembers removals locally, and the index publisher
records them in the signed registry. Changing the name cannot bypass an
address block. A clone with a different address is a separate listing.

Votes and removal records identify the target by a hash of its address.
They contain no target name, link, thumbnail or free text. Someone with
an address can check its hash. Previously downloaded listings and old
releases can still reveal an address. Delisting affects Explore only.

## Use your Lockr

- Open **Manage Lockr** to rename **My Lockr** and choose whether to show
  approved comments. Choose **New public folder** or **New encrypted
  folder**. Open the destination folder to see **Upload**.
  Only the Lockr owner can upload or remove files. Anyone can browse
  public files without an xID.
- In an encrypted folder, **Upload** starts with the folder’s groups and
  readers checked. Uncheck a grant to exclude it for this file. Check
  **Can read** before selecting **Upload encrypted file**, since another
  group or a direct grant may still give the same person access.
- Choose **Share Lockr**, then **Copy link** to copy the Lockr address.
  **Share** in the file dialog gives you a direct link in the form
  `epix://<address>/?file=<id>`.
- Files download on demand by default. To keep a local copy of one Lockr,
  select **Sync all Lockr** and confirm in EpixNet. This turns on
  **Pre-download everything** for that Lockr, including future uploads.
  EpixNet shares downloads by default and respects **Don’t share** in
  the dashboard. Encrypted files stay encrypted and access stays the same.
  Select the switch again to stop automatic downloads. Existing copies
  keep their sharing settings.
- The **Refresh** icon beside **Share Lockr** rereads the local node's
  synced files. Check the EpixNet
  publishing notification for peer delivery. Use **Manage Lockr** and
  **Publish again** to retry. Keep a node with all file chunks online.
  A signed catalog alone cannot supply missing files.
- **Open** or **Unlock** offers previews and downloads. The node may ask
  for optional file permission. Grant it and retry. Files can be 1 byte to
  256 MiB. **Download** saves a complete copy to your chosen location.
- Find new public media, text files and archives under
  `data/public/<folder>/<filename>` inside your personal Xite. On a peer
  with sparse preview support the filename can appear as soon as playback
  starts. File managers show the final length even if only part has arrived.
  Other apps may read zeros in missing sections. Wait for completion before
  copying a file, or use **Download**. Manage names and moves in Lockr so
  the catalog, signatures and shared links stay in sync.
- Open **Peer availability** on a named public file to see each peer's
  last reported coverage. The strip runs from the beginning of the file
  to the end. Peers can supply different parts of the same request.
  Opening the panel reads local reports without initiating downloads.
- **Moderation** lets the owner approve, dismiss or hide comments, block
  authors and unblock them. Only public files accept comments. A signed
  comment is public immediately, even while waiting for approval. Moderation
  controls how the Lockr displays it. An approval binds the comment text,
  author, display name, timestamp, Lockr address, room and message ID.

## Browse all files

In a Lockr you own, **All files** lists files across folders, newest first.
It uses the local folder indexes. Browsing does not download file contents.
Visitors to an indexed Lockr open individual folders so they only need
the indexes they choose.

Each page shows up to 40 files. Use **Previous** or **Next** above or below
the list, or enter a page number and press Enter. Search covers all pages
of the current view. A new search or filter starts on the first page.

Select **All files** or its arrow to reveal **Audio**, **Video**, **Images**,
**PDF** and **ZIP**. The arrow also hides those filters without changing
the results. **Encrypted** stays separate. Unlock your key to include
private names in searches and type filters. Browsing reads encrypted names
on the current page. Searching or filtering by type checks names across
the Lockr in batches. ZIP archives are available for download.

## Play or preview a file

Open a file and choose **Play audio**, **Play video**, **View image** or
**Read PDF**. Use **Close preview** to stop.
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

The manager and regular personal Lockr views require **xID** at startup. If xID
is missing, EpixNet asks before downloading it. You can decline and try
again later. The public Lockr index stays optional.

## Send a password link

1. As the owner, unlock an encrypted file and choose **Share** and
   **Create password link**. For older files, use **Manage access** first
   to upgrade the file and confirm who should keep access.
2. Choose **Generate password** or enter a unique password of at least
   14 characters twice. Choose **Create link**.
3. Use **Copy link** and **Copy password** separately. Send the password
   through a different channel. Save both before closing the window.
   Lockr does not save the link or password for you.
4. The recipient opens the complete `epix://` link in EpixNet. They can
   also paste it into **My Lockrs** under **Open file link**. The direct
   link opens an isolated file view without the xID startup check,
   account selection or a directory lookup. Enter the file password to
   preview supported formats or choose **Download**. Closing the window
   locks the file.

The link contains a password-encrypted copy of one file key. Creating it
does not change the catalog, upload new chunks or use an xID reader slot.
Anyone with both parts can read the file and its encrypted metadata,
including its folder path. They can forward both parts. The link grants
no access to other encrypted files, group lists or the owner key.

Choose **Share** and **Reset password links** to re-encrypt that one file.
This invalidates all its password links on the updated Lockr and keeps
existing xID permissions. Sending a new link, adding an xID reader or
moving the file leaves earlier links valid. Removing an xID grant that
triggers re-encryption invalidates them. Previously downloaded copies or
older encrypted versions with their matching links can still be opened.

## Share an encrypted file by xID

1. Select a linked xID. With Private Channels enabled, EpixNet automatically
   publishes a separate long-lived public encryption key for each linked
   address in the signed xID directory. Existing identities enroll in the
   background. No Mail installation, wallet transaction or relink is needed.
2. Under **xID and encryption**, choose **Unlock with xID** and confirm
   the Lockr and signer in EpixNet. A new Lockr needs no separate password.
   Back up the node's master seed securely. You need it and the original
   linked address to recover directory shares on a different computer.
3. Create or open an encrypted folder. Look up a reader by xID in the
   folder, group or file permissions. Choose the intended linked address
   and verify its fingerprint with the reader. They can receive a grant
   before visiting your Lockr. If the key is missing, check directory sync
   and Private Channels on both nodes. Directory peers can see which xID
   was requested.
4. Choose **Upload** inside the folder and review who can read the file.
   Send the file link after publishing. The link alone grants no access.
5. The reader chooses **Unlock with xID** on the same linked identity.
   **Lock** clears the session. Each member unlocks independently.

### Existing Lockr keys

Earlier grants and backups still work. If a reader already announced a key
on this Lockr, it takes priority here. Owners can use an existing passphrase
or xID-protected backup to share with new directory readers. A name or key
change never silently replaces a pinned grant. Restore a missing separate
key with **Restore key** and the original signer. If a reader has both key
types here, choose **Unlock directory shares** to read directory grants.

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
   Each group supports up to seven readers with verified encryption keys.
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

Treat a password link as private. It can appear in history or local logs.
Someone with the link can try passwords offline, so use the generator
and never reuse an account password. Only enter the file password in a
Lockr you trust. This sharing method relies on password strength.
The link uses scrypt (N = 131072, r = 8, p = 1) with a fresh 16-byte salt
and XChaCha20-Poly1305 with a random nonce to protect the file key.
The authenticated data binds the key to the Lockr, file, owner, size
and current storage object. The password stays out of the URL and catalog.

Only unlock keys on a Xite you trust. The Xite you open receives the
unlocked file key, plaintext and any passphrase you enter. EpixNet keeps
the xID signing and directory private keys on the node. For separate Lockr
keys the node saves the encrypted
backup in the personal Lockr's private settings. With a separate xID-protected backup, someone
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
Directory access requires `xidKeyLookup`, `xidBoxUnlock`, `xidBoxOpen` and
`xidBoxLock`. Separate xID backups use `xidSeal` and `xidOpen`.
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

Update EpixNet first. Named public files use signed optional pages,
`fileJoin` and `fileReadRange`. A node without these commands cannot
publish or stream this layout.

An in-place upgrade preserves the Lockr address and file links. Earlier
test builds used a separate signing address for each Lockr. Those key
backups, grants and comments are bound to the old address. Before upgrading
one of those builds, download any encrypted files you need and retain the
old backup. Set up encryption with the linked signer and share those files
again. Changing a backup label alone will not migrate it.

1. Back up the Lockr, private node profile and encrypted file key.
2. Copy the new `index.html`, `favicon.svg`, `style.css`, `app.js`,
   `access.js`, `identity.js`, `recipient-picker.js`, `folder-shares.js`,
   `folder-store.js`, `public-folders.js`, `object-store.js`, `collection.js`, `library.js`,
   `spaces.js`, `index-policy.js`, `frame.js`, `preview.js`,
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

Indexed Lockrs store new public media, PDFs, text files and archives as
regular files under `data/public/`. Each occupied folder has a signed
`content.json` page listing its own optional files. The root pins a digest
for each page. Nested folders get their own direct grant. A move keeps
the file ID and link, then signs both changed pages. Names must be portable
and unique within a folder, including case differences.

Encrypted files, older uploads, active content such as HTML, and formats
outside the safe extension list stay under `data/objects/` in optional
1 MiB chunks with 40 extra bytes per encrypted chunk. No migration runs
when a Lockr opens. The small `version.bin` marker gives empty clones a
fresh optional file list.

New Lockrs start with a small signed `data/catalog.json` directory.
Visitors see the folder tree before downloading file listings. Opening
a folder requests its optional `data/folders/<token>.json` index. A
direct file link first requests one `data/lookup/<prefix>.json` to
locate its folder. These indexes are verified against the signed root.
Opening a named file requests that folder's signed page. Each range
request pins the file digest and asks EDX for the missing verification
groups. Peers advertise which groups they hold. A remote claim can guide
selection, but only verified bytes enter playback. On Linux, Android and
Apple filesystems supporting the required extended attributes, partial
previews use a marked sparse file at the regular path. EpixNet reads and
shares verified data from the object store during streaming. Other systems
install the named file on completion. Owners read their indexes from local
storage when managing a Lockr.

Each folder holds up to 4,096 direct files. Subfolders have their own
limit. Each index and the directory must fit in 8 MiB, and the private
policy in 512 KiB. Multiple reader keys per file can fill an index
before the file count limit. Split files into smaller folders when an
index fills up. The catalog limit is 100,000 files. The native scale test
uses 25 folders of 4,000 public files. Encrypted chunks and legacy uploads
still consume root manifest space and can reach their limits sooner.
Run `python3 tests/scale.native.py --epixnet /path/to/EpixNet --workspace /path/to/scratch`
to exercise the signed folder pages with 100,000 files on disk.

Use one editing tab at a time. Named uploads stage bounded parts under
`data/staging/`, join them without replacing existing files, then remove
the staging parts. Uploads check that the catalog is unchanged, write
the new catalog, sign and then publish.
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
contains five public files under the index address. These are the signed
root, the landing page, `lockrs.json`, `removals.json` and the signed xID
directory policy in `data/users/content.json`. Each voter publishes their
own data separately. Use Node.js 22.13+, Python 3.10+ and a build of
EpixNet with `manifestGetVerified`. Older nodes cannot verify this index.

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
again. The first signed update of an old three-file index adds voting and
initializes the removal registry. Keep the signing profile and its latest
checkpoint together. The publisher rejects a previously removed address.

### Run the automatic index publisher

Explore enforces the vote on each peer, even if the index signer is
offline. Only the index key can change the original signed listing file.
For an index you host, run this worker as a service alongside the node
that serves it. Set it up once. No browser or manual review is needed.

```sh
mkdir -m 700 /path/to/release-queue
node scripts/watch_index.cjs --server /path/to/epix-server \
  --address "$index" --peer-port "$port" --node-dir /path/to/serving-node \
  --data-dir /path/to/private/index-profile --output-dir /path/to/release-queue
```

Use the index address and the local node’s file server port. Run as the
node user on Unix. Use three separate directories outside the repository.
The dedicated signing profile must hold the same signed revision as the
serving node. Keep its key private. Never expose the local admin socket,
the signing profile or the release queue through a web server.

The worker checks the local node every minute. It requires two complete
scans with the same qualifying addresses and root before signing. Only
hashes and the expected revision go to the signer through a local pipe.
The signer removes those listings and advances the checkpoint. A temporary
peer serves the five public files until the local node verifies the update.
This peer uses direct networking and its file listener can accept incoming
connections. The worker retries a pending delivery without signing again.

Every peer checks the root and snapshot before showing listings. A known
incomplete vote scan prevents a decision. Current limits are 2,048 voter
directories, 256 votes per xID and 65,536 verified ballots per scan.
The registry is limited to 10,000 records or 2 MiB, whichever comes first.
The hash format and verifier come from the MIT-licensed
[EpixSites removal registry](https://github.com/EpixZone/EpixSites-Xite/tree/bc6cf6ff4f782553a526922dd75103889418f99e).
See `vendor/RemovalRegistry-LICENSE.txt`.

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
creation and update of a signed index. The delivery test runs two local
nodes when launched inside a loopback-only network namespace.
The native clone test uses an
EpixNet checkout with cached build dependencies. It verifies the manager,
two generations of personal Lockrs, a named upload, range reads and a
rename without network peers. Substitute your own manager ZIP if you
built a new address.

```sh
node --test tests/spaces.test.cjs tests/index*.test.cjs tests/identity.test.cjs
EPIX_SERVER=/path/to/epix-server python3 -m unittest discover -s tests -p 'test_*index.py'
python3 tests/clone.native.py dist/epix18ketw9pqv0lyu9qfclfqf3qmsvge8d9655a8lkhzqxckc0hjvd2qfnkx2a.zip --epixnet ../EpixNet
```
