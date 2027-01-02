# Encrypted files

The Xite you open runs file encryption. Either the main manager or a
personal Lockr can receive your unlocked file key, plaintext and any
passphrase you enter. Only unlock in a Xite you trust. EpixNet performs
xID wrapping locally. The Xite never needs the signing private key.

## Which identity signs what

| Identity | Role |
| --- | --- |
| Personal Lockr address | Identifies the Xite whose owner signs the catalog, optional chunks and digests of signed public folder pages. |
| Linked xID identity | Signs comments and public file keys. Its 43-character address identifies each reader in the access policy and key wrapping. |

EpixNet signs the user manifest in `data/users/<name>.epix/`. Each
message in `data.json` also carries the linked signer's signature over
a versioned JSON array containing the Lockr address, xID, signer,
message ID, room, text and time. Lockr checks the document hash,
each signature and the current chain record for the xID. Signers must
be active and unrevoked. A name with multiple linked signers can have
multiple distinct file keys. Check the exact address you want to grant.

The same signer can be recognized across Lockrs. Each Lockr uses a
separate owner key per signer. For directory unlock, the node derives
it from the master seed, signer and canonical Lockr address. For an
explicit separate key, the user must retain its encrypted backup.
Reads are limited to 64 local xID
directories, 512 messages and 8 MiB in total, with at most 256 messages
and 1 MiB per directory. The app flags incomplete results.

The app reads signed key announcements in the personal Lockr's
`epix-files/1/x-wing` room. Each post contains the base64 public key.
Repeated announcements of the same key are allowed. Authors with
conflicting keys or revoked xID links are excluded from new selections.
Existing grants remain until the owner changes access. Compare the full
linked signing address and key fingerprint over a separate trusted
channel before sharing. The fingerprint is the first 16 bytes of SHA-256
of the binary X-Wing public key, shown in lowercase hex.

## xID directory recipients

EpixNet looks up the name in the signed xID directory on demand and
checks the linked signer against a finalized chain record. Directory
peers can observe that request. The encrypted owner policy pins the
signer, fingerprint and directory name. An existing per-Lockr grant
keeps its original key source. Removing and adding a reader requires
checking the fingerprint again.

The node holds the directory private key. Unlocking gives the Xite a
separate, stable 32-byte key for its own owner boxes and access policy.
The Xite also gets session permission to ask EpixNet to open boxes for
that exact address and linked signer. An approved manager uses the
personal Lockr address. The node returns the authenticated plaintext of
matching boxes only. File chunks still decrypt in the local viewer.

Directory recipients use the same box lengths as older grants with the
[generic xID box protocol](https://github.com/EpixZone/EpixNet/blob/xid-lockr-media/docs/xid-box.md).
The authenticated data is the UTF-8 encoding of
`["epixnet/xid-box/1",address,signer,publicKey,context,encapsulation]`.
The context is a compact JSON **string** encoding
`["epix-files/1","box",header,boxCount,slot]` or
`["epix-files/1",purpose]` for a group or folder notice. The other
associated data examples below apply to separate Lockr keys.

## Manager permissions

`Merger:EpixLockr` enables access to merged Lockrs. The manager checks
that the target is serving locally, belongs to the user and has a stored
owner key. It addresses files under `merged-EpixLockr/<address>/`.
Each library keeps its target even if a request finishes after you switch
Lockrs. The optional `Merger:EpixLockrIndex` permission covers a separate
directory. A directory entry grants no decryption rights.

The manager requests session approval through `mergerSetting` to read
or create one encrypted backup on the selected personal Lockr. EpixNet
scopes the setting to `fileKey-<auth_address>` for the selected signer.
The manager cannot replace a saved backup through this command. Opening
the personal Xite directly uses its ordinary Xite settings. Reading
public user documents requires no access to those settings.

## What is protected

A file has a random 32-byte content key. The author and each distinct authorized signer get one copy. The xite uses the [X-Wing hybrid KEM](https://datatracker.ietf.org/doc/draft-connolly-cfrg-xwing-kem/) from [noble-post-quantum](https://github.com/paulmillr/noble-post-quantum) to wrap each copy independently. It combines ML-KEM-768 with X25519. An invalid public key aborts sharing.

The file name, media type and file bytes are encrypted. The Lockr address, author, file ID, byte length, number of key copies and publication timing remain visible. The encrypted metadata is not padded, so the combined length of the name, media type and folder path is visible too. A key announcement itself is public. The envelope omits recipient names and addresses.

A native hybrid Lockr requires secp256k1 and ML-DSA-65 signatures on its root. The address and signing policy of the Lockr are independent of each reader's linked identity. This protocol has no forward secrecy. Disclosure of a seed exposes retained files shared with its owner. Anyone who can read a file can keep its contents. Removing a listing cannot invalidate downloaded copies. When a reader loses their last grant, the xite encrypts a new copy with a fresh file key for the remaining recipients.

This implementation has not had an independent security review. JavaScript cannot guarantee constant-time execution or zeroization of strings and temporary values.

## Optional image thumbnails and video posters

The owner can choose to publish one companion JPEG. Lockr draws a fresh
canvas, strips metadata, and limits each image to 480 pixels on either
axis and 48 KiB before encryption. A signed folder index carries a small
descriptor. The image itself is a separately signed optional object
with a random ID under the same sharded binary paths as other files.

Private images use the file's key and a fresh XChaCha20-Poly1305 nonce.
The authenticated data uses the separate `thumbnail-v1` domain, file
header, companion ID and plaintext byte count. The descriptor, including
size and hash, stays inside the encrypted metadata. For cleanup without
unlocking, an `auxiliary` table next to the file rows associates the file
ID with the opaque object ID. Presence, stored byte length and the hash
of ciphertext remain visible in the signed listings. No public JPEG,
filename or list of readers is needed.

A grant alone keeps the same companion. When the file key rotates, the
new listing uses a newly encrypted thumbnail and retires the old object.
If the previous image is corrupt or unavailable, Lockr can drop it and
finish revoking access. Removing the file or replacing the thumbnail also
retires the old image. Cached copies cannot be recalled. Older clients
can read the underlying files, but should be updated before editing a
catalog with thumbnails so they preserve its companion references.

## Encrypted file formats

Epix Lockr keeps the original `hub` field for the Lockr address in file
envelopes and signed comments. It also keeps the `epix-files/1` prefix in
room names, associated data and key derivation. This lets existing Lockrs
read earlier files, comments, key announcements, access policies and backups.

The envelope has exactly six fields.

| Field | Meaning |
| --- | --- |
| `kind` | `file-v1` or `file-v2` |
| `hub` | Full lowercase `epix1…` Xite address, either 43 characters (20-byte Bech32) or 63 characters (32-byte Bech32m) |
| `id` | File ID as 32 lowercase hex digits |
| `size` | Positive plaintext byte count. Both plaintext and stored sizes must be safe integers in JavaScript. |
| `author` | Author's 43-character linked signer address |
| `boxes` | Ordered array of base64 strings, author first and one per distinct reader |

Each 1,192-byte box takes 1,592 base64 characters. The enclosing 8 MiB
index bounds the number of boxes. For directory readers, Lockr sends up
to 32 boxes per request to EpixNet. It preserves the original slot number
and total count across requests and rejects multiple matching keys.

Base64 uses the standard alphabet and padding. The header is the array `[kind,hub,id,size,author]`. Associated data uses UTF-8 bytes of the indicated arrays serialized with `JSON.stringify` and no whitespace. Field order in the envelope object is immaterial.

Every encrypted value uses XChaCha20-Poly1305 and a fresh 24-byte nonce. The binary form is nonce, ciphertext, then 16-byte authentication tag.

1. Each box begins with a fresh 1120-byte X-Wing encapsulation. The 32-byte shared secret encrypts the file key. Append its 72-byte encrypted form and base64 the result. The associated data is `["epix-files/1","box",header,boxCount,slot,recipientAuthor,publicKey,encapsulation]`. Slots start at zero. The public key and encapsulation are base64 strings.
2. The file key encrypts the metadata at index -1 and the file at indexes starting at zero. Metadata holds 1 to 4096 bytes. Each data chunk holds 1 MiB except for a possibly shorter final chunk. A missing, swapped or modified chunk must stop the download.
3. The signed catalog binds the envelope and ciphertext to the publisher. X-Wing alone does not establish the sender's identity. Each recipient knows the content key and could create new ciphertext, so check the publisher's file hashes too.

| Version | Associated data for metadata and chunks |
| --- | --- |
| v1 | `["epix-files/1","chunk",header,boxes,index,plaintextLength]` |
| v2 | `["epix-files/1","chunk",header,index,plaintextLength]` |

## Storage and resumable uploads

The envelope version governs encryption. The catalog's `layout` field
governs storage. Older encrypted files have one optional object per chunk.
Layout 4 stores all encrypted chunks in order in one optional file.
For `object = entry.object ?? entry.id`, the path is
`data/public/objects/<first two hex digits of object>/<object>.bin`.
The catalog and the signed folder page bind the stored file to its
digest. The page lists the stored byte count. The envelope retains
the original plaintext size.

Let `C = 1048576` and `S = entry.size`. Record `i` starts at stored
offset `i * (C + 40)` and contains `min(C, S - i * C) + 40` bytes.
Each record carries its own 24-byte nonce and 16-byte tag. The expected
stored length is `S + 40 * ceil(S / C)`. For a seek, fetch all bytes
of each touched record in bounded ranges. Authenticate the record with
its own index before returning any plaintext. The same layout can hold
a public file with no envelope. In that case offsets and sizes are
unchanged and the opaque filename offers no privacy.

Lockr uses EpixNet's `fileUpload` checkpoint on the owner's node. The
draft ID depends on the Lockr, signer, catalog revision, file name,
media type, size, folder and access choices, including reader keys.
For encrypted uploads, Lockr derives that ID with HKDF-SHA-256 using
the owner's seed. The checkpoint holds ciphertext and a v2 envelope
containing only the owner box, sealed with the owner policy routine under
the scope `JSON.stringify(["upload-envelope", uploadId])`. The checkpoint
metadata stays below the node's 512 KiB limit regardless of the reader
count. The upload ID commits to the full set of reader keys. Lockr
rewraps the v2 file key for those readers before transferring data and
checks the pins again before installation. Existing checkpoints containing
all the boxes remain valid. Lockr never stores a raw key or password in
the checkpoint. Public drafts contain plaintext.

When resuming, Lockr recovers the file key from the sealed envelope,
authenticates each saved record and compares its plaintext to the
selected file. The comparison covers the saved prefix. The unsent
remainder comes from the newly selected file. A difference in the
prefix stops the transfer before any append. Lockr hashes the stored
bytes incrementally, including resumed records. EpixNet checks the
first 32 bytes of the full SHA-512 digest before installation. Signing
and publication are separate. A lost finish reply can be retried with
the same checkpoint. Removing a checkpoint leaves installed files intact.

## Previewing encrypted files

The range reader checks that the catalog entry is current and that the
identity can open its metadata. Each cache miss uses the existing optional
file declaration, byte length, signed hash and authenticated chunk index.
A read returns only the requested span. The reader clears each temporary
file key after decryption and wipes cached chunks on eviction or closure.
Locking, changing identities, replacing the catalog and closing the preview
invalidate the reader. The node may finish an in-flight request. Its result
is discarded if the reader has closed.

For audio, video and images, a same-origin service worker handles only a
random per-preview path. It serves browser media and image requests and
supports single byte ranges. The worker asks the initiating browser tab
for slices of up to 128 KiB. The tab must still have the matching live
preview. Responses use `Cache-Control: private, no-store`. The worker never
receives the file key, stores no file registry and uses no persistent cache.
Worker code can remain installed on the content origin of the Xite that
opened the preview.

For PDFs, the local renderer asks the reader for document ranges directly.
The PDF parser runs in a separate worker. It renders a single selected page
to a canvas. Closing the preview terminates the worker. The viewer can
hold decrypted ranges for the lifetime of the document. Browser-managed
media, image and PDF buffers cannot be reliably erased by JavaScript.

An explicit **Download** saves plaintext. For files larger than 16 MiB,
the page passes one range at a time to a browser file writer or to the
isolated service worker over a dedicated message port. The worker uses
a one-use attachment URL with `Cache-Control: private, no-store`. Keep
the page open until the browser receives the file. The worker receives
no decryption keys. The downloaded copy can outlive access to the Lockr.

## Changing access

For v2, the signed catalog authenticates the ordered box list. The owner can add readers by wrapping the existing file key again for the full expanded list. The encrypted file bytes and unchanged metadata remain valid. Every new box uses a fresh X-Wing encapsulation and nonce.

Only reuse a file key when every previous recipient address and public key remains in the list. The caller checks this against the owner policy. The boxes hide identities, so `rewrap` can only enforce a larger number of boxes and the owner in the first slot. An unchanged reader set needs no new boxes.

For a removal, a key replacement or any v1 membership change, encrypt
the file and metadata again with a fresh key. On a node with `fileUpload`,
Lockr writes a new layout 4 object a record at a time, then signs the new
catalog before removing the old object. The file ID and ordinary
`epix://` link stay the same. Password links bind the storage object,
so rotating it invalidates them on the new revision. An old reader may
still have the old key, file and metadata.

## Private folder and group policy

Only the owner loads the private policy, from local storage. Readers receive
file and folder grants separately. In indexed Lockrs, the optional
`data/permissions/owner.json` uses version 1 for up to 2,048 file rules
when the whole policy fits in one encrypted `access` box. Each box accepts
at most 512 KiB of UTF-8 JSON before encryption. Larger policies use pages.
The number of pages grows with the rules, including those in a single folder.

Files imported from a local inbox have an optional `source` in the
encrypted owner rule. It contains the original `name`, an opaque local
`directory` ID and a `revision` token. No absolute path or import record
is added to a reader grant. An edit only replaces a file with a matching
source in the same folder. It retains the rule's grants and exclusions,
generates a fresh file key and retires the old object.

New inbox rules include `consume: true` inside the encrypted policy. A
missing source for these rules is expected and never removes a listing.
If the reviewed revision is still present, Lockr offers to retry the
verification and publication without generating another object.

Before requesting cleanup, the owner recovers the file key, authenticates
the metadata and decrypts all records from verified local ranges. The
streaming digest must match the original. The plaintext digest is used
only for local verification. Lockr checks the returned peer count and
signed root hash, then calls `fileImport` with `action: "consume"`.
EpixNet independently checks the session receipt, current signed root,
stored ciphertext, inbox directory and original bytes before removal.
When delivery is queued, the node persists the request without the
inbox details. An unlocked Lockr session uses `sitePublishStatus` to
collect its own delayed root receipt. The node can finish publication
after a restart, but the new session must review the inbox again before
removing an original.
An unconfirmed publication leaves the plaintext outside the Xite. A
peer confirms the manifest, while the payload remains optional. Removal
is a normal filesystem deletion and does not guarantee secure erasure.

Versions 2 and 3 hold a leaf count and encrypted header. Each leaf uses the
JSON scope `["owner-policy-page",scope,i]` with its zero-based position.
For up to 128 leaves, version 2 authenticates the ordered list of SHA-256
hashes of their base64 ciphertext strings directly in the header. Its scope
is `["owner-policy-index",scope]`. Existing version 2 headers with more
hashes remain readable.

Version 3 groups the same hashes into encrypted branches of up to 128
entries. Each higher level authenticates the preceding level's ciphertexts
in the same way. The header covers the final list of at most 128 hashes
and binds the leaf count through `["owner-policy-root",scope,count]`.
Branches use `["owner-policy-branch",scope,level,i]`, with level zero
immediately above the leaves and positions starting at zero at each level.
The owner checks the signed declarations, tree shape, hashes, authenticated
boxes, assembled rules and key pins. A missing or mismatched page stops
the edit.

The first section contains the policy excluding file rules. Following
sections contain arrays of up to 2,048 rules. A page encrypts a `text`
fragment of at most 131,072 UTF-16 code units and a boolean `end` marking
the final fragment of its section. The logical folder index tokens use
the first 32 hex characters of SHA-256 of `lockr-owner-index-v2/` followed
by the decimal leaf number. Branches use `lockr-owner-branch-v3/<depth>/<i>`
instead, where depth is one plus the branch level. These tokens are absent
from the visitor folder list and file lookup tables. Page counts, sizes
and which pages change are visible. Unchanged ciphertext is reused.

When a catalog needs more than 1,024 index documents, Lockr sets `tree: 1`
in the directory. Permission files stay in `data/permissions/`. Other index
documents use EpixNet's `optional_tree` under `pages/lockr-<prefix>.json`.
The prefix grows one hex digit per level along the SHA-256 of the logical
path. Each leaf contains a single text fragment. For additional fragments,
append `#1`, `#2` and so on to the logical path before hashing. EpixNet
signs up to 16 first-level descriptors, each linking to nested descriptors
through BLAKE3, truncated SHA-512 and byte size. Every physical page fits
in 512 KiB. Loading one document only requires its own branches and leaves.

When a rotation retires over 512 entries, `cleanupPages` records the count
of temporary signed optional indexes with 512 rows each except the last.
These use the separate `lockr-cleanup-v1/` token prefix. They contain old
object IDs, chunk counts and optional storage paths, never membership lists.
A restarted owner can finish cleanup before publishing. Successful cleanup
removes these indexes.

The owner derives a separate 32-byte policy key using HKDF-SHA-256, the owner's X-Wing seed as input, the default zero salt and `["epix-files/1","access-key",scope]` as the information bytes. The policy uses XChaCha20-Poly1305 with a fresh nonce and `["epix-files/1","access",scope]` as associated data. Both arrays use the same UTF-8 JSON serialization and scope as the backup. A recipient's file key cannot open the owner policy.

File rules inherit group IDs and signer addresses from the whole folder
path. An optional `exclude` object contains `groups` and `people` arrays.
Lockr skips those inherited grants before expanding group membership. A
different group or a separate file grant can still authorize the same
reader. Exceptions stay in the encrypted owner policy and follow the
file when its folder changes. Deleting a group removes its exceptions.
Older clients that cannot validate an exception must stop editing.

## Private folder and group discovery

The encrypted owner policy contains the roster, key pins and mapping
from memberships to notices. The owner encrypts the folder mapping
separately with the same policy routine and the JSON scope
`["folder-slots",scope]`. Neither mapping is sent to readers in plaintext.

`data/permissions/groups.json` holds unlabelled notices, one per group
and recipient. Each encrypts a single length-prefixed group name padded
to 181 bytes. `data/permissions/paths.json` holds notices containing only
the folder paths each reader can see. Each notice uses a fresh X-Wing
encapsulation and XChaCha20-Poly1305. Associated data binds the versioned
purpose, Lockr address, signer address, public key and encapsulation.
Unlocking a notice does not authorize reading a file. The selected key
must also open a file key box.

Observers can see signed file sizes, optional index names, update timing
and ciphertext counts. Folder notices can reveal the encoded path length.
Signed public key announcements identify potential readers. Membership
changes may be correlated with other activity. Revocation does not erase
old notices, earlier keys or files someone already copied.

## Backup and restore

The 32-byte X-Wing seed comes from `crypto.getRandomValues`. The encrypted
backup contains `locked`, the public key fingerprint and a scope. That
scope is `JSON.stringify(["epix-files/1", lockrAddress, signerAddress])`.
The app checks the selected signer and fingerprint before using the seed.

### Linked xID

Version 2 of `locked` holds `{v: 2, data}`. EpixNet's `xidSeal` encrypts
the base64 seed for the linked identity. `xidOpen` requires a separate
wrapper approval each time. Both commands bind the target Lockr address,
the setting name `fileKey` and the selected signing address. The manager
also needs session approval on that exact target and setting.

X-Wing still protects the file keys sent to other people. The local
xID backup depends on the security of the linked secp256k1 private key.
Anyone with that key and backup can recover the seed. An independent
passphrase avoids relying on that private key alone for backup secrecy.
Switching methods rewraps the same seed. Old backups remain usable.

### Passphrase

Version 1 of `locked` holds `{v: 1, salt, data}`. The salt is 16 random
bytes in base64. Scrypt derives a 32-byte key from the UTF-8 passphrase
and salt with N = 131072, r = 8 and p = 1. This takes about 128 MiB of
working memory. The associated data is `["epix-files/1","backup",scope]`.
Keep any passphrase separate from the encrypted backup.

To restore either format, recover the original linked signing identity,
open the same personal Lockr, select the original xID and choose
**Restore key**. A new clone changes the scope. Restoring an EpixNet
identity alone cannot regenerate a random file seed.

## Rebuild and test

The checked-in `vendor/crypto.js` works offline. It exports `FileCrypto` in the browser and via CommonJS in Node. Run the tests against the shipped bundle with Node 22.13 or newer.

```sh
node --test tests/crypto.test.cjs tests/spaces.test.cjs
```

To rebuild from `src/crypto.js` with the locked dependencies, run these commands in the repository root.

```sh
npm ci --ignore-scripts
npm run build
node --test tests/crypto.test.cjs
```

Keep `vendor/NOTICE.txt` with the bundle. It contains the included libraries' licenses.
