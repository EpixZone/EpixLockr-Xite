# Encrypted files

Encryption runs in the Xite you open. When you choose **Manage** in the
main Epix Lockr Xite, its JavaScript receives your passphrase, unlocked keys
and plaintext. When you follow a link to a personal Lockr, the code at
that address receives them. Only unlock keys in a Xite you trust. Use a
different passphrase for each Lockr.

## Which identity signs what

| Identity | Role |
| --- | --- |
| Personal Lockr address | Identifies the Xite whose owner signs the root manifest covering the catalog and optional file chunks. |
| xID signer | Signs a public link between the selected `.epix` name, the personal Lockr and the user's profile on that Lockr. |
| Profile author | Signs comments and file key announcements. This 43-character address identifies a recipient in the access policy and key wrapping. |

EpixNet derives the profile author for the current node identity and
personal Lockr address. Managing that Lockr from the main Xite uses the
same author and encrypted backup as opening it directly. Another clone
has its own author and backup even if you select the same xID.

Selecting an xID in the wrapper chooses an identity. Confirming its use
on a Lockr publishes a signed link to the profile and its history. The
app checks that the name and signing address match the selected xID and
that the link has no reported revocation. A **verified** label requires
a current positive lookup. Stale or unknown results appear as
**unverified** and can still appear in the sharing list.

The app reads signed key announcements in the personal Lockr's
`epix-files/1/x-wing` room. Each post contains the base64 public key.
Repeated announcements of the same key are allowed. Authors with
conflicting keys or revoked xID links are excluded from new selections.
Existing grants remain until the owner changes access. Compare the full
profile signing address and key fingerprint over a separate trusted
channel before sharing. The fingerprint is the first 16 bytes of SHA-256
of the binary X-Wing public key, shown in lowercase hex.

## Manager permissions

`Merger:EpixLockr` enables access to merged Lockrs. The manager checks
that the target is serving locally, belongs to the user and has a stored
owner key. It addresses files under `merged-EpixLockr/<address>/`.
Each library keeps its target even if a request finishes after you switch
Lockrs. The optional `Merger:EpixLockrIndex` permission covers a separate
directory. A directory entry or recommendation grants no decryption
rights.

For profile operations the manager requests separate session approval
via `mergerProfile`. Check the manager, personal Lockr, selected xID
and setting name in the prompt. This approval lets the manager read
public profiles and messages, link the selected xID, post as the local
author, and read or create the personal Lockr's `fileKey` setting.
It cannot replace an existing setting through this command. Changing
the selected identity or approving another Lockr requires fresh consent.

A personal Xite opened directly uses its own `LOCAL_PROFILE` grant.
EpixNet also asks for confirmation before publishing the xID link
directly. That grant does not authorize the manager.

## What is protected

A file has a random 32-byte content key. The author gets a copy and may include up to seven other profiles. The xite uses the [X-Wing hybrid KEM](https://datatracker.ietf.org/doc/draft-connolly-cfrg-xwing-kem/) from [noble-post-quantum](https://github.com/paulmillr/noble-post-quantum) to wrap each copy independently. It combines ML-KEM-768 with X25519. An invalid public key aborts sharing.

The file name, media type and file bytes are encrypted. The Lockr address, author, file ID, byte length, number of key copies and publication timing remain visible. The encrypted metadata is not padded, so the combined length of the name, media type and folder path is visible too. A key announcement itself is public. The envelope omits recipient names and addresses.

A native hybrid Lockr requires secp256k1 and ML-DSA-65 signatures on its root. The address and signing policy of the Lockr are independent of each reader's local profile. This protocol has no forward secrecy. Disclosure of a seed exposes retained files shared with its owner. Anyone who can read a file can keep its contents. Removing a listing cannot invalidate downloaded copies. When a reader loses their last grant, the xite encrypts a new copy with a fresh file key for the remaining recipients.

This implementation has not had an independent security review. JavaScript cannot guarantee constant-time execution or zeroization of strings and temporary values.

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
| `size` | Original size from 1 byte through 256 MiB |
| `author` | Author's 43-character local profile address |
| `boxes` | Ordered array of one to eight base64 strings, author first |

Base64 uses the standard alphabet and padding. The header is the array `[kind,hub,id,size,author]`. Associated data uses UTF-8 bytes of the indicated arrays serialized with `JSON.stringify` and no whitespace. Field order in the envelope object is immaterial.

Every encrypted value uses XChaCha20-Poly1305 and a fresh 24-byte nonce. The binary form is nonce, ciphertext, then 16-byte authentication tag.

1. Each box begins with a fresh 1120-byte X-Wing encapsulation. The 32-byte shared secret encrypts the file key. Append its 72-byte encrypted form and base64 the result. The associated data is `["epix-files/1","box",header,boxCount,slot,recipientAuthor,publicKey,encapsulation]`. Slots start at zero. The public key and encapsulation are base64 strings.
2. The file key encrypts the metadata at index -1 and the file at indexes starting at zero. Metadata holds 1 to 4096 bytes. Each data chunk holds 1 MiB except for a possibly shorter final chunk. A missing, swapped or modified chunk must stop the download.
3. The signed catalog binds the envelope and ciphertext to the publisher. X-Wing alone does not establish the sender's identity. Each recipient knows the content key and could create new ciphertext, so check the publisher's file hashes too.

| Version | Associated data for metadata and chunks |
| --- | --- |
| v1 | `["epix-files/1","chunk",header,boxes,index,plaintextLength]` |
| v2 | `["epix-files/1","chunk",header,index,plaintextLength]` |

## Previewing encrypted files

The range reader checks that the catalog entry is current and that the
profile can open its metadata. Each cache miss uses the existing optional
file declaration, byte length, signed hash and authenticated chunk index.
A read returns only the requested span. The reader clears each temporary
file key after decryption and wipes cached chunks on eviction or closure.
Locking, changing profiles, replacing the catalog and closing the preview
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

## Changing access

For v2, the signed catalog authenticates the ordered box list. The owner can add readers by wrapping the existing file key again for the full expanded list. The encrypted file bytes and unchanged metadata remain valid. Every new box uses a fresh X-Wing encapsulation and nonce.

Only reuse a file key when every previous recipient address and public key remains in the list. The caller checks this against the owner policy. The boxes hide identities, so `rewrap` can only enforce a larger number of boxes and the owner in the first slot. An unchanged reader set needs no new boxes.

For a removal, a key replacement or any v1 membership change, encrypt the file and metadata again with a fresh key. An old reader may still have the old key, file and metadata.

## Private folder and group policy

The catalog stores the owner's policy as `access`, a JSON object with `v` equal to 1 and `data` containing base64 ciphertext. The policy can hold up to 512 KiB of UTF-8 JSON. Its encrypted size is visible. The encrypted file metadata can include the file's folder path for its readers.

The owner derives a separate 32-byte policy key using HKDF-SHA-256, the owner's X-Wing seed as input, the default zero salt and `["epix-files/1","access-key",scope]` as the information bytes. The policy uses XChaCha20-Poly1305 with a fresh nonce and `["epix-files/1","access",scope]` as associated data. Both arrays use the same UTF-8 JSON serialization and scope as the backup. A recipient's file key cannot open the owner policy.

## Backup and restore

The 32-byte X-Wing seed comes from `crypto.getRandomValues`. An encrypted backup is a JSON object with `v` equal to 1, `salt` containing 16 random bytes in base64 and `data` containing the encrypted seed in base64. Scrypt derives a 32-byte key from the UTF-8 passphrase and salt with N = 131072, r = 8 and p = 1. This takes about 128 MiB of working memory. The associated data is `["epix-files/1","backup",scope]`, where `scope` is the exact string produced by `JSON.stringify(["epix-files/1", lockrAddress, profileAuthor])` on this Lockr. The app keeps this encrypted object in the `locked` field of a backup with its scope and fingerprint.

Keep the encrypted backup and its passphrase separately. To restore,
recover the original node identity, open the same personal Lockr, select
its original xID and choose **Restore key**. The backup scope uses the
personal Lockr address and its profile author. A new clone changes that
scope. Restoring an EpixNet identity alone cannot regenerate a random file
seed.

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
