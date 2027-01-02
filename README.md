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
and pin its three shared scripts. From the matching signed release checkout,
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
EpixNet checks the signed directory policy and verifies the records it
receives from other peers. Search locally and choose **Open Lockr** to
visit one. Adding the index never downloads listed Lockrs or their files.

Creating a Lockr keeps it out of the index until someone lists it.
Choose **List a Lockr**, pick one of your own Lockrs and confirm its
public name. Your xID and the address will be public. **Withdraw** removes
your submission. Another person may submit a listing for the same address.
The xID beside a listing identifies the submitter. It does not prove
ownership. Anyone with the address can still open the Lockr and read its
public files. Encrypt files you want to restrict.

### Manage community voting

Community voting starts on. In **Explore Lockrs**, the owner of the
connected index can select **Manage voting** and confirm the change.
EpixNet signs that index's policy with its owner key and publishes the
change. Owning a personal Lockr gives no control over the shared index.

While voting is off, people can still browse public files, list Lockrs
and withdraw their submissions. Previously removed listings and files
stay blocked. Resuming voting keeps earlier votes and the same thresholds.
The comment setting under **Manage Lockr** is independent.

### Browse and vote on public files

In **Explore Lockrs**, choose **Browse public files** on one listing.
Check its address and choose **View public folders**. EpixNet may ask
you to grant the manager read access to that Lockr. The first visit can
fetch the required Xite files. Explore verifies the signed catalog and
loads folder listings as you open them. It skips encrypted entries and
doesn't request thumbnails or file contents while you browse. Search
and paging cover the current folder.

Choose **Open file** to review the source and vote counts. For a
supported public image, PDF, video or audio file, choose the viewer
button to start a preview using the existing read grant. **Open in
Lockr** visits the source in a separate tab.

Choose **Vote on file** in the file dialog, or **Select xID to vote**
if you haven't selected one. Voting doesn't require a preview or a
download. To vote on an entire Lockr, use **Vote** beside its listing.
Choose **Keep listed** or report malware, abuse or a scam. Your xID and
choice are public. Each verified xID has one final vote per file and
a separate vote on the Lockr, across all linked identities. EpixNet
checks the signature and active xID link when accepting a vote.

Explore hides a file or listing as soon as a peer verifies both rules.

- At least 10 distinct xIDs voted to remove that file or listing.
- At least 75% of votes on that target favor removal, counting keep
  votes in the total. For example, 12 remove and 4 keep qualifies.
  With 10 remove and 4 keep the target stays visible.

EpixNet checks votes during normal peer sync. The index owner can
be offline. Peers can see different vote sets during a network split.

A file removal leaves the Lockr and its other files discoverable.
The index stores the signed vote against a hash of the Lockr address
and stable file ID. File names, links and folder contents stay in the
source catalog. Moving or renaming a file preserves the decision.
A new file ID or a different Lockr gets its own vote count.

Removing an entire Lockr drops its listing and associated metadata
from the peer's stored index and replies to other peers. Signed votes
keyed by the address hash prevent stale listings or renames from
restoring that address.

Removal affects Explore only. Anyone with a direct link can still open
the original public file. Someone who knows the source address and file ID
can check the hash. Older releases, offline peers, backups and third-party
copies can retain earlier results.

## Use your Lockr

- Open **Manage Lockr** to rename **My Lockr** and choose whether to show
  comments on public files. Choose **New public folder** or **New encrypted
  folder**. Open the destination folder to see **Upload**.
  Only the Lockr owner can upload or remove files. Anyone can browse
  public files without an xID.
- In an encrypted folder, **Upload** starts with the folder’s groups and
  readers checked. Uncheck a grant to exclude it for the whole queue. Check
  **Can read** before selecting **Upload encrypted files**, since another
  group or a direct grant may still give the same person access.
- Choose **Share Lockr**, then **Copy link** to copy the Lockr address.
  **Share** in the file dialog gives you a direct link in the form
  `epix://<address>/?file=<id>`. Share this link instead of a disk path
  or a local node URL. It works across ports and follows the file when
  the owner moves it. Xites with a current EpixFrame viewer can preview
  supported public files after a read grant. Open encrypted links in
  Lockr so the embedding Xite never needs your decryption key.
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
  for optional file permission. Grant it and retry. **Download** saves a
  complete copy, including plaintext when you unlock an encrypted file.
- Find new public media, text files and archives under
  `data/public/<folder>/<filename>` inside your personal Xite. On a peer
  with sparse preview support the filename can appear as soon as playback
  starts. File managers show the final length even if only part has arrived.
  Other apps may read zeros in missing sections. Wait for completion before
  copying a file, or use **Download**. Manage names and moves in Lockr so
  the catalog, signatures and shared links stay in sync.
- Open **Peer availability** in Lockr for a new public or encrypted file
  to see each peer's last reported coverage. For encrypted files the strip
  covers the stored ciphertext. Peers can supply different parts of the
  same request. Opening the panel only reads local reports.
- Each Lockr requires comment approval by default. Only the owner can change
  this in **Manage Lockr**. Turn off **Require my approval before showing
  comments** to show eligible comments immediately, including any awaiting
  review. Turning approval back on shows only comments you explicitly
  approved. **Show comments on public files** controls visibility separately.
- In **Moderation**, approve, dismiss or hide comments, or block and unblock
  signing addresses across this Lockr. Hidden comments and blocked authors
  stay hidden in either mode. At 1,024 hidden or dismissed comments, approval
  stays on so older comments that leave the list can only return for review.
  Signed comments are public even while awaiting approval. Each approval
  covers the exact text, author, display name, timestamp, Lockr address,
  room and message ID.

## Add or remove files with a file manager

1. In your own indexed Lockr, open a folder and choose **Explorer folder**.
   Copy the displayed path, relative to your EpixNet profile. Use the same
   manager and local profile for later edits. The folder picker needs a
   local EpixNet node with `fileImport` support.
2. Add, replace or remove individual files in that directory. Create
   subfolders in Lockr. Use **Upload** for public formats that Lockr
   stores under opaque names. Large folders are listed in pages.
3. Return to **Folders** or the open folder. Lockr automatically shows the
   folder path and changed filenames. Check the list and select **Sign & Publish**.
   **Cancel** keeps the changes pending. The same list stays dismissed in
   this Lockr until another change or a page reload. To reopen it yourself,
   choose **Review changes** in the folder. To check files with preserved
   timestamps and sizes, choose **Explorer folder** and **Check now**.
4. Confirm public removals separately. An absent optional file might only have
   been evicted from this device. A missing directory or a partial preview
   does not remove anything. A rename in the file manager appears as a
   removal and an addition. Use Lockr to move files and preserve links.

When you refresh the main Xite while managing a Lockr, the tab reopens
that Lockr if you still own it. The overview checks one folder at a time.
Encrypted folders need to be unlocked before their filenames can appear.

**Public folders** use the real `data/public/<folder>` directory under
your Lockr. Only put files intended for public access here. Lockr hashes
the files in place and publishes optional declarations. Replacing a file
at the same path keeps its link.

**Encrypted folders** use a local inbox outside every Xite. Unlock the
folder with your linked identity first. New files inherit its readers
and groups. Replacements keep their individual access rules and get new
encrypted objects. Copy a file into the inbox only if you want that
inbox copy deleted automatically after a successful import. Keep your
own backup outside the inbox. Never put plaintext in a Xite directory.

Lockr decrypts the installed file in chunks using the owner's key and
compares the result with the inbox copy. It waits for at least one peer
to confirm the exact signed manifest. The peer downloads the payload
only on demand. A confirmed publication does not guarantee a remote backup.

When delivery is queued, EpixNet retries automatically, even across
restarts. Leave Lockr open and unlocked to remove the reviewed inbox
copy as soon as a peer confirms. If you close the tab or lock the
session, publishing continues and the original stays in the inbox.
Select **Sign & Publish** when prompted to check the stored file again.
A **Retry** row reuses the existing encrypted
object. If you replaced the original, review the new version instead.
Cleanup never removes a changed file. Once an inbox copy is
consumed, an empty inbox is normal. Remove the published file in Lockr.
Older imports without automatic cleanup keep their existing behavior.

## Work with several files

- Drop local files into an open folder or choose multiple files in **Upload**.
  Review the names and remove any mistakes. The same sharing choices apply
  to every queued file. Start a separate batch for a different audience.
  Lockr signs one file at a time. If you pause or retry in the same dialog,
  completed files stay signed and only the remaining files are queued.
- Check individual rows or **Select page**. Selections persist across pages.
  **Select all** includes every match in the current list. Changing the
  search or switching folders clears the selection.
- Owners can select public files and choose **Move**, or drag them onto a
  public subfolder. Review the destination before confirming.
- **Pin** keeps selected files out of automatic cleanup on this device.
  Missing parts still download on demand. **Unpin** makes the files
  eligible for cleanup. Neither action changes sharing or turns on sync.
- **Download ZIP** may fetch missing parts. Keep the tab open until it
  finishes. The ZIP is unencrypted. Encrypted files are skipped unless
  you explicitly include them and can unlock them. Check the results for
  skipped files. A transfer failure partway through a file stops the ZIP.

## Upload, pause and resume

On a node with `fileUpload`, Lockr accepts nonempty public and encrypted
files without a fixed upload cap. The stored size must fit an exact
JavaScript integer (up to `2^53 - 1` bytes, including encryption overhead).
Browser and filesystem limits still apply. Leave room on the node for the
draft and final file. Older nodes support up to 256 MiB without resume.

1. Open the destination folder, choose **Upload**, select a file and
   check who can read it. Start the upload.
2. Choose **Pause** during transfer, then **Resume upload** when ready.
   After closing the tab or restarting the node, reopen the same Lockr
   through the same manager or personal Xite on that node. Choose the
   original file, folder, identity and sharing settings again.
3. Resume within seven days of your last upload activity. Keep the Lockr
   unchanged in the meantime. Editing the catalog or changing reader keys
   can start a new upload. **Checking saved data** compares the stored
   portion against your file, decrypting encrypted chunks locally. This
   can take time, but only the missing bytes need uploading.
4. If the saved bytes differ, select the original file or check **Start
   over and discard saved progress** to replace that unfinished draft.
   Once **Verifying and signing** starts, keep the tab open until it
   finishes. The node checks the whole stored file before Lockr signs it.

## Choose a thumbnail or video poster

Thumbnail creation is off by default. On an updated EpixNet node, select
a supported image or video and check **Create a thumbnail** before upload.
In the attachment picker, **Create thumbnails for these images and videos**
applies only to the new files in the current review. Later automatic
pastes never inherit that choice.

Lockr processes one file at a time on this device. For video, it tries a
frame 10% into the clip, up to ten seconds in. It uses the first frame
when the browser cannot determine the duration. Older browsers or an
unsupported codec may skip the thumbnail. The original can still upload.

For an existing file, open the image or play a video and pause on the
frame you want. Choose **Use image as thumbnail** or **Use paused frame
as thumbnail**. The owner can also replace or remove an existing
thumbnail without uploading the original again.

Click the thumbnail icon beside a file or choose **Show thumbnail** in
its dialog. This requests a separate JPEG of up to 480 × 480 pixels and
48 KiB. The viewer can use it as the poster when you play the video.
Opening a folder does not fetch thumbnails. **Sync all Lockr** still
includes optional files under the normal sync rules.

Public thumbnails are visible to anyone. Encrypted thumbnails use the
file's access rules and require the same unlock. Former readers and peers
can keep copies they already received. If you turn a public file into an
encrypted one, its previous public thumbnail may still be available to
people who downloaded it.

## Attach files to a draft

1. In a supported editor, choose **Attach from Lockr**, paste a screenshot
   or drop files into your draft. Allow the EpixNet popup if prompted.
2. In **My Lockrs**, open a Lockr you own. Choose **Select** on existing
   files, including files in different folders. To upload, open a
   destination folder. You can also use **Add files**, paste or drop
   files in the picker. Review up to 100 files per batch.
3. Choose **Review attachments**. Check the requesting Xite address,
   selected Lockr, upload folder and readers. Public uploads are visible
   to anyone. Encrypted uploads inherit the folder's groups and readers.
   Unlock with your linked xID or existing Lockr key to review those files.
4. Choose **Attach links** or **Upload and attach**. The picker returns
   ordinary `epix://` file links to your draft. Attaching an encrypted
   file leaves its permissions unchanged. Send the post separately.

If a transfer fails, **Review and retry** keeps the completed files and
uploads only the outstanding ones. Cancelling leaves completed uploads in
your Lockr. A signed file may still need **Publish again** if peers were
offline.

With a verified xID, **Automatically upload future files from this draft**
lets the same editor send more files to this folder without asking again.
Only enable this for a trusted Xite. It can supply files of its own, even
when you have not pasted anything. Return to your draft and keep the
picker open. Changing folders, switching xID or editing permissions ends
automatic approval. Choose **Stop automatic uploads** or close the picker
to disconnect. The next session requires a new review.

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

## Add subtitles and video quality choices

Upload the video, any other resolutions with the same timeline and UTF-8
WebVTT files to one public folder. Open the original video and choose
**Subtitles and quality**. Add up to eight alternate videos and eight
subtitle files (up to 1 MiB each). Label each option, supply a language
code such as `en` for subtitles and choose **Save playback options**.
Lockr signs links to the existing files. It does not transcode the video.

Viewers load alternatives on demand. The player keeps the current time
when switching quality. Open the transfer details to check availability
and playback errors. Updated EpixFrame viewers also support these choices
on public file links. Each linked file stays public if you unlink it or
encrypt the original. Manage access for each copy separately. Moving
linked files apart, deleting them or encrypting them removes their links.

## Play or preview a file

Open a file and choose **Play audio**, **Play video**, **View image** or
**Read PDF**. Use **Close preview** to stop.
Existing encrypted files can use these previews without a new upload.

Audio and video use the EpixFrame player. Use the Epix play button,
ten-second skips, seek bar, volume and speed controls. For video, choose
**Video quality** or **Subtitles** when the owner has linked tracks.
Open **Transfer details** with the signal bars to inspect chunks, buffer
health and peers for the selected source. Closing the panel keeps playback
running. **Peer availability** remains available before playback starts.

If a peer disconnects, Lockr keeps the player open and retries the missing
audio or video range for up to 90 seconds. Playback continues from the same
position when the data arrives. A paused player stays paused. Closing the
preview, switching quality or losing access cancels pending retries.
Lockr still checks access and the signed revision on every range.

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

**Download** uses the same reader. For files over 16 MiB, Lockr sends
one range at a time to the browser through an isolated service worker
or a supported file picker. Keep the tab open and the file unlocked until
the transfer ends. **Cancel** stops the transfer. Smaller downloads can
use an in-memory copy. Preview and decoder limits still apply separately.

## Use your xID

Open a personal Lockr and choose your current name or **Select xID**.
EpixNet signs comments and public encryption keys with the linked identity
you select. Selecting a name alone publishes nothing. Posting makes that
name and signer public and can link your activity across Lockrs.

The manager and regular personal Lockr views require **xID** at startup. If xID
is missing, EpixNet asks before downloading it. You can decline and try
again later. The public Lockr index stays optional.

## Verify a file creator

In **Upload**, choose a linked xID or **Wallet address** under **Sign as
creator**. The default is **No creator signature**. One choice applies to
the remaining queue. EpixNet asks you to approve each file after Lockr
has staged its bytes. Check the file name in Lockr and the signer and
source in EpixNet. Expand **Details** to see the revision digest.
A wallet can sign a public file without a linked xID. Signing costs no gas.

If you cancel or the prompt expires, the current file stays unpublished.
Choose **Retry upload** to check the saved bytes and request approval
again, or explicitly select **No creator signature** before retrying.
Earlier files stay published. A resumed upload always requires fresh
approval if you select a signer. Signing does not change file access.

You can also open an existing file and choose **Sign as creator**.
Check the name and digest, then choose your linked xID or **Sign with
wallet**. Lockr verifies the signature before saving the proof.

On a public file, anyone can see the selected xID or full hex wallet
address and signature. Choose **Remove signature** to withdraw them from
the current listing. Earlier copies may still show them. To change
signers, remove the signature first and sign again.

Lockr, Explore and Epix Discover verify who signed this revision
independently of who submitted a listing. EpixNet checks that the signing
key is still actively linked for xIDs, or recovers the wallet address
from the signed message and checks that it matches. The badge establishes
neither copyright ownership nor authorization to receive payments.

For encrypted files, unlock the file first. The signature stays inside
the encrypted metadata. Lockr checks it for signed-in readers who can
decrypt the file. Password guests do not perform identity lookups.
Changing access without changing the bytes keeps the signature. Replacing
the file, renaming it or rotating its encryption clears the signature.
Older chunk-only files need to be uploaded in the current storage format
before signing.

New signatures use the generic EpixNet `wrapperCreatorSign` and
`creatorVerify` commands. The subject uses the Lockr address as `source`,
the scope `epix-lockr-file-v1` and the file ID. The revision is the SHA-256
digest of a UTF-8 JSON array containing the visibility (`public` or
`private`), the manifest's `sha512` field (first 32 bytes in hex), size,
name and media type (empty if absent). Only the digest of that array goes
into the subject. Existing version 1 xID proofs remain readable.

## Sell access to an encrypted file

The owner and buyer need the same [sales deployment and RPC configuration](https://github.com/EpixZone/EpixNet/tree/feat/xite-sales/examples/purchases).
Fresh personal clones include the five-minute delivery job and a separate
signed purchase ledger. Existing Lockrs need to install the program and
add the owner-only ledger rules before selling. The main manager does
not run delivery for other people's Lockrs. Open the file in your personal
Lockr directly.
If you're using the manager, choose **Open Lockr to sell access**.

1. Unlock the file and sign the current version as creator. Keep the same
   linked xID selected for an xID signature. For a wallet signature, use
   the same wallet to create the offer.
2. Choose **Sell access**. Enter a positive EPIX price and select
   **One buyer** or **Unlimited buyers**. Leave the payout address blank
   to use the connected wallet, or supply a hex address.
3. Choose **Review sale**. Creating an offer makes the creator signature,
   revision digest and sale terms public. The name stays encrypted, but
   someone who guesses it can check their guess against the digest.
   Allow background delivery in EpixNet, then review the transaction in
   your wallet.
4. Choose **View sale** and copy the file link. Keep the seller's EpixNet
   node online to deliver access. To stop new purchases, reopen **Sell
   access** and choose **Close sale**. Wait for outstanding deliveries.
   Use the personal Lockr to replace or remove a listed file or change
   its encryption once the sale is closed.

With one buyer, the first successful payment closes the offer. Later
attempts revert and can still cost network fees. Existing readers keep
access. Unlimited sales stay open until closed. Each buyer purchases
access to this version. They can keep any copy they download. The seller
can close an offer but cannot reopen it. A new offer needs a new item ID.
If you cancel creation in the wallet after approving the offer in
EpixNet, retry with the same terms. Keep your original EpixNet profile,
including its private purchase records.
Stopping EVX pauses fulfillment without closing sales on the contract.

EpixNet keeps offers and encrypted grants in separate trees of optional
pages. Each offer page holds up to 256 listings and 512 KiB. When a page
fills, EpixNet splits it into smaller pages and puts their hashes in an
index. The signed directory only needs the top level of each tree.
When removing or replacing files, Lockr follows the relevant offer
branches and checks the size and hash of each local page. It never
downloads buyer grants for this check. If a page is missing or has
changed, restore the signed version before making the change.

### Buy a file

Open the file link directly, select your xID and unlock it. Check the
creator, price and payout address. Buying exposes the paying wallet and
the linked identity's public encryption key on chain. Payment goes to the
payout address immediately. Delivery can be delayed while the seller is
offline. There is no automatic refund for failed delivery.

Lockr checks for delivery without resending your payment. You can reopen
the link with the same linked identity. Keep that identity and its keys.
EpixNet opens the delivered key for that identity and Lockr checks the
decrypted revision before opening the viewer. The purchase grants access
to one file without sharing the rest of its folder. A paid receipt still
works if the creator unlinks the signing identity. New buyers need an
active creator link for an xID signature.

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

Keep the entire `&share=` part of the link private. It contains a
password-encrypted copy of one file key. Creating it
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
   Choose **Review changes**, then **Apply changes**. You can also create an empty group.
2. In **Folders**, choose **New encrypted folder**. Select a group or individual
   readers. Folders can be nested up to eight levels, and access flows
   down through every subfolder. Open the folder and choose **Upload**.
   Under **Inherited from folder**, groups and individual readers start
   checked. Uncheck any grant to skip it for this file only. **Can read**
   lists everyone who will still have access, including through other grants.
3. To move an existing file, open it and choose **Manage access**. Choose
   the destination folder. You can also grant direct access on the file.
   Each linked signer gets one encrypted copy of the file key, even if
   several groups, folders and direct grants give them access.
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

There is no fixed number of readers per group or file. Each additional
signer adds about 1.6 KB per file to the signed listing. Large listings
split automatically. Each individual entry and each set of group or
folder notices must fit in 8 MiB. The separate budget of 4,096 distinct
folder and signer pairs still applies to folder notices.

When a reader joins, the xite wraps the file key for the expanded list.
When a reader loses their last grant, the xite re-encrypts affected files
with fresh keys. Keep the original chunks available and allow enough disk
space for the replacements. File links stay the same. Changes take effect
for peers when they sync the updated catalog. Anyone with earlier versions,
keys or downloaded copies may retain access to those versions.

When EpixNet reports a signed update, Lockr holds encrypted range reads
while it verifies the current file entry. If a reader loses access, the
preview closes and shows **Access revoked**. If the reader still has
access but the file was re-encrypted, **File changed** prompts them to
reopen it. Unrelated changes leave playback running.

Re-encryption and delivery take time. A reader can still receive data
until the update reaches their node. A peer with a previous copy can
continue to share that ciphertext. This check protects playback in an
updated Lockr and cannot recall a key or an older copy.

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

Update EpixNet first. Use a node reporting `serverInfo.file_upload` for
resumable uploads. Current readers need signed optional pages and
`fileReadRange` for streaming. Moving named files also uses `fileJoin`.
Update any Xites embedding public file links to a compatible EpixFrame
viewer before sharing new large files.

An in-place upgrade preserves the Lockr address and file links. Earlier
test builds used a separate signing address for each Lockr. Those key
backups, grants and comments are bound to the old address. Before upgrading
one of those builds, download any encrypted files you need and retain the
old backup. Set up encryption with the linked signer and share those files
again. Changing a backup label alone will not migrate it.

1. Back up the Lockr, private node profile and encrypted file key.
2. Copy the new `index.html`, `favicon.svg`, `style.css`, `app.js`,
   `access.js`, `identity.js`, `attachment-picker.js`, `recipient-picker.js`, `folder-shares.js`,
   `catalog-tree.js`, `folder-store.js`, `public-folders.js`, `object-store.js`, `collection.js`, `library.js`,
   `bulk.js`, `bulk-zip.js`, `upload-queue.js`, `playback.js`, `sales.js`,
   `thumbnails.js`, `thumbnail-store.js`,
   `spaces.js`, `index-policy.js`, `public-catalog.js`, `frame.js`, `preview.js`,
   `preview-worker.js`, `pdf-viewer.js` and `vendor/` to the personal Xite.
3. Edit its **own** root `content.json` to set `"merged_type": "EpixLockr"`.
   Set `optional_tree` to `1` and include the `pages/lockr-` pattern from
   the current template in the existing optional file rules.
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

On nodes with `fileUpload`, named public files use layout 3. Encrypted
files, public formats outside the safe extension list and uploads to
single-catalog Lockrs use layout 4. Each is one optional file at
`data/public/objects/<prefix>/<object>.bin`, where the prefix is the
first two hex digits of its object ID. One signed page entry covers the
whole file, regardless of length. An opaque path gives public files no
confidentiality. Encrypted objects contain consecutive authenticated
records, one per 1 MiB of plaintext, with 40 extra bytes per record.

Existing numbered chunks under `data/objects/` remain readable. Opening a
Lockr does not migrate them. The small `version.bin` marker gives empty
clones a fresh optional file list.

New Lockrs start with a small signed `data/catalog.json` directory.
Visitors see the folder tree before downloading file listings. Small
catalogs use optional `data/folders/<token>.json` and `data/lookup/` files.
Large folders use blocks of up to 160 listings, counted from the oldest
end so new uploads leave older blocks intact. The browser shows 40 rows
at a time. An owner can jump to a page in All files. Direct links use a
file ID index to find the correct block even after a move.

Above 1,024 metadata documents, Lockr stores these indexes in a recursive
tree under `pages/lockr-<hex>.json`. The signed root has at most 16
descriptors for this tree. Each descendant has a verified digest and
size and stays within 512 KiB. On updated EpixNet nodes, large physical
directories also split their signed declarations under `pages/files-`.
The payload files keep their normal names and paths.

Opening a layout 3 or 4 file requests its parent’s signed page. Each range
request pins the file digest and asks EDX for the missing verification
groups. Peers advertise which groups they hold. A remote claim can guide
selection, but only verified bytes enter playback. On Linux, Android and
Apple filesystems supporting the required extended attributes, partial
previews use a marked sparse file at the regular path. EpixNet reads and
shares verified data from the object store during streaming. Other systems
install the named file on completion. Owners read their indexes from local
storage when managing a Lockr.

There is no fixed file count per folder or per indexed Lockr. Opening
a large folder or direct link reads only the relevant blocks. The owner
still needs a complete local snapshot to sign an edit, check links or
change grants. Full searches and edits take more time and memory. The
folder directory, individual entries and each signed manifest must fit
in 8 MiB. Legacy numbered chunks still consume root manifest space.

Run `node --max-old-space-size=3072 tests/catalog-scale.cjs` for a
million-record catalog with ten 100,000-file folders. This tests
metadata and cold reads without creating a million payloads.

Run the native checks against a local EpixNet checkout with cached Cargo
dependencies. The first command creates 100,001 files in one folder. The second tests
both upload modes across a node restart, verifies the signed page and
seeks near the end of each file. Omit `LOCKR_LARGE_TEST=1` for smaller
samples. The third checks batch uploads, playback options, pinning and
ZIP downloads using Playwright and Chromium. Set `EPIX_BROWSER_TEST_TOOLS`
to the directory containing the Playwright package if installed elsewhere.
The fourth creates 100,000 owner-encrypted files in one folder, signs their
indexes, reopens the full policy after a node restart and reads sample files.
All four use a temporary profile and require a scratch directory.

```sh
python3 tests/scale.native.py --epixnet /path/to/EpixNet --workspace /path/to/scratch
LOCKR_LARGE_TEST=1 python3 tests/scale.native.py --uploads --epixnet /path/to/EpixNet --workspace /path/to/scratch
python3 tests/scale.native.py --bulk --epixnet /path/to/EpixNet --workspace /path/to/scratch
python3 tests/scale.native.py --private --epixnet /path/to/EpixNet --workspace /path/to/scratch
```

Use one editing tab at a time. Lockr reads and appends bounded parts to
a private node checkpoint. While resuming it rebuilds the digest from the
saved bytes. It checks the owner, reader keys and catalog before asking
the node to verify the stored digest and install the file. Lockr then
updates the catalog, signs and publishes. Older nodes join named uploads
from `data/staging/` without resumable checkpoints.

For access changes the Xite stages all replacements, signs the new
catalog, removes the old objects or chunks, signs again and publishes.
If cleanup stops, use **Publish again** in **Manage Lockr** to resume.
A crash or signing failure can leave unsigned drafts. Inspect the files
before signing or reverting them in EpixNet. Keep backups.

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

### Package or upgrade an index

Use an EpixNet release with `communityIndexList`, `communityIndexPut` and
`communityIndexVote`. Browsing and moderating files requires the updated
manager and a node that returns `itemVotes: true` from `communityIndexList`.
Older nodes still support whole-Lockr voting. The existing directory needs
no policy change or migration.

The signed directory in `scripts/index-starter/`
contains only a policy in `content.json` and a landing page. Package the
starter from the project root, import the ZIP and keep the index serving.

```sh
python3 scripts/build_index.py --starter --server /path/to/epix-server --output-dir dist
```

EpixNet exchanges live listings and votes with other peers. No extra
process, online signing key or per-removal release is needed. The index
is public. Anyone with a linked xID can submit a signed record. Its
signed policy names the manager allowed to access it through a merge.

To create a separate directory, use a new private profile outside the
checkout. Set the manager's `lockr_directory` to the resulting address
before signing the manager. If the manager has a different address, use
its own signed starter when building the index.

```sh
python3 scripts/build_index.py --server /path/to/epix-server \
  --data-dir /new/private/index-profile --output-dir /new/public/index-release
```

To upgrade an existing index, stop its signing profile and add
`--address "$index"` to the command. Use the existing private profile
and a fresh release directory. The builder verifies the previous signed
release, preserves blocked address hashes from its registry and builds
a clean tree. Contributors need to resubmit active listings. Old voter
files are not native ballots. Keep the private backup offline because it
can contain old addresses. Never add it to the release. Deploy the clean
package without copying any legacy files or databases. Verify the new
index with `siteVerify` before sharing it.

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

Run the packaging and directory tests with `EPIX_SERVER` set to include offline
creation and upgrade of a signed index. EpixNet's runtime tests exercise
peer sync and automatic removal over loopback.
The native clone test uses an
EpixNet checkout with cached build dependencies. It verifies the manager,
two generations of personal Lockrs, a named upload, range reads and a
rename without network peers. Substitute your own manager ZIP if you
built a new address.

```sh
node --test tests/spaces.test.cjs tests/index*.test.cjs tests/public-catalog.test.cjs tests/identity.test.cjs
EPIX_SERVER=/path/to/epix-server python3 -m unittest discover -s tests -p 'test_*.py'
python3 tests/clone.native.py dist/epix18ketw9pqv0lyu9qfclfqf3qmsvge8d9655a8lkhzqxckc0hjvd2qfnkx2a.zip --epixnet ../EpixNet
```
