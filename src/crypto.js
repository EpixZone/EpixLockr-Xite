// The caller verifies the signed Lockr catalog and xID keys. Directory
// recipients open their boxes through EpixNet, which retains the private key.
import { ml_kem768_x25519 as xwing } from "@noble/post-quantum/hybrid.js";
import { xchacha20poly1305 as aead } from "@noble/ciphers/chacha.js";
import { blake3 as hashBlake3 } from "@noble/hashes/blake3.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { scryptAsync } from "@noble/hashes/scrypt.js";
import { sha256, sha512 as hash512 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, isBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { base64urlnopad, bech32, bech32m } from "@scure/base";

const V1 = "file-v1";
const V2 = "file-v2";
const CHUNK = 1024 * 1024;
const MAX_ACCESS = 512 * 1024;
const KEY = 32;
const NONCE = aead.nonceLength;
export const OVERHEAD = NONCE + aead.tagLength;
const BOX = xwing.lengths.cipherText + KEY + OVERHEAD;
const NOTICE_OVERHEAD = xwing.lengths.cipherText + OVERHEAD;
const MAX_LABEL = 60;
// Group names hide their length with three bytes per UTF-16 code unit and
// one encrypted byte count. Folder notices store compact UTF-8 JSON.
const MEMBERSHIP_PLAIN = 1 + 3 * MAX_LABEL;
const MEMBERSHIP = { domain: "membership-v1", min: MEMBERSHIP_PLAIN, max: MEMBERSHIP_PLAIN, parse: readGroup };
const FOLDER = { domain: "folder-path-v1", min: 54, max: 2048, parse: readFolder };
export const MEMBERSHIP_SIZE = 4 * Math.ceil((NOTICE_OVERHEAD + MEMBERSHIP_PLAIN) / 3);
const signerAddress = value => typeof value === "string" && /^epix1[023456789acdefghjklmnpqrstuvwxyz]{38}$/.test(value);

// Lockr addresses are canonical signed fields. Keep the original spelling in
// links, catalogs and authenticated headers. Linked signers stay 20 bytes.
export function isLockrAddress(value) {
  if (typeof value !== "string" || (value.length !== 43 && value.length !== 63) ||
      !value.startsWith("epix1") || value !== value.toLowerCase()) return false;
  const legacy = value.length === 43;
  try {
    const { prefix, bytes } = (legacy ? bech32 : bech32m).decodeToBytes(value);
    return prefix === "epix" && bytes.length === (legacy ? 20 : 32);
  } catch {
    return false;
  }
}

function check(ok, message = "Invalid encrypted file.") {
  if (!ok) throw new Error(message);
}
function fields(value, expected) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === expected.length && expected.every(k => Object.hasOwn(value, k));
}

// Policy documents can exceed the argument limit for a single fromCodePoint.
function encode(bytes) {
  let raw = "";
  for (let i = 0; i < bytes.length; i += 8192) {
    raw += String.fromCodePoint(...bytes.subarray(i, i + 8192));
  }
  return btoa(raw);
}
function decode(value, max, min = max) {
  check(typeof value === "string" && value.length >= 4 * Math.ceil(min / 3) &&
    value.length <= 4 * Math.ceil(max / 3), "Invalid key or box length.");
  const raw = atob(value);
  check(raw.length >= min && raw.length <= max && btoa(raw) === value, "Invalid base64 data.");
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.codePointAt(i);
  return bytes;
}

export function digest(text) {
  return bytesToHex(sha256(utf8ToBytes(text)));
}

// EpixNet's manifest format uses the first 32 bytes of SHA-512.
export function sha512(bytes) {
  return bytesToHex(hash512(bytes).subarray(0, 32));
}

// EpixNet optional pages carry the BLAKE3 object ID alongside SHA-512.
export function blake3(bytes) {
  return bytesToHex(hashBlake3(bytes));
}

// The same file must be addressable after a restart. A keyed locator keeps
// private filenames and grant selections out of the public object namespace.
export function uploadId(context, seed) {
  const scope = associatedData("upload-v1", context);
  if (seed == null) return bytesToHex(sha256(scope).subarray(0, 16));
  const secret = decode(seed, xwing.lengths.seed);
  try { return bytesToHex(hkdf(sha256, secret, undefined, scope, 16)); }
  finally { secret.fill(0); }
}

export function fileDigest() {
  const hash = hash512.create();
  return {
    update(bytes) { hash.update(bytes); },
    finish() { return bytesToHex(hash.digest().subarray(0, 32)); },
    destroy() { hash.destroy(); }
  };
}

export function newSeed() {
  const seed = randomBytes(xwing.lengths.seed);
  try { return encode(seed); }
  finally { seed.fill(0); }
}

export function publicKey(seed) {
  const secret = decode(seed, xwing.lengths.seed);
  try { return encode(xwing.getPublicKey(secret)); }
  finally { secret.fill(0); }
}

export function validPublicKey(key) {
  try {
    // Use the same ML-KEM modulus and X25519 point checks as real delivery.
    const { sharedSecret } = xwing.encapsulate(decode(key, xwing.lengths.publicKey));
    sharedSecret.fill(0);
    return true;
  } catch { return false; }
}

export function fingerprint(key) {
  return bytesToHex(sha256(decode(key, xwing.lengths.publicKey)).subarray(0, 16));
}

function context(...parts) {
  return JSON.stringify(["epix-files/1", ...parts]);
}
function associatedData(...parts) {
  return utf8ToBytes(context(...parts));
}

function directoryData(address, { author, key }, domain, cipherText) {
  checkNoticeTarget(address, author);
  return utf8ToBytes(JSON.stringify(["epixnet/xid-box/1", address, author, key, domain, encode(cipherText)]));
}

// Requests contain only opaque boxes and public context. The native protocol
// returns one result per slot in the same order, including null for misses.
async function openBoxes(requests, open) {
  const results = [];
  for (let i = 0; i < requests.length; i += 32) {
    const batch = requests.slice(i, i + 32);
    const values = await open(batch);
    check(Array.isArray(values) && values.length === batch.length &&
      values.every(value => value === null || typeof value === "string"), "Invalid xID box reply.");
    results.push(...values);
  }
  return results;
}
function write(key, data, ad) {
  const nonce = randomBytes(NONCE);
  return concatBytes(nonce, aead(key, nonce, ad).encrypt(data));
}
function read(key, data, ad) {
  return aead(key, data.subarray(0, NONCE), ad).decrypt(data.subarray(NONCE));
}

// Neither a backup nor a link can choose the memory or CPU cost.
function stretchPassword(password, salt) {
  return scryptAsync(password, salt, { N: 2 ** 17, r: 8, p: 1, dkLen: KEY });
}

async function backupKey(password, salt, scope) {
  check(typeof password === "string" && password.trim().length > 0, "Enter a passphrase.");
  check(typeof scope === "string" && scope.length > 0, "Missing backup scope.");
  return stretchPassword(password, salt);
}

export async function lock(seed, password, scope) {
  const secret = decode(seed, xwing.lengths.seed);
  const salt = randomBytes(16);
  let key;
  try {
    key = await backupKey(password, salt, scope);
    const data = write(key, secret, associatedData("backup", scope));
    return { v: 1, salt: encode(salt), data: encode(data) };
  } finally {
    key?.fill(0);
    secret.fill(0);
  }
}

export async function unlock(locked, password, scope) {
  check(fields(locked, ["v", "salt", "data"]) && locked.v === 1, "Invalid key backup.");
  const data = decode(locked.data, xwing.lengths.seed + OVERHEAD);
  const key = await backupKey(password, decode(locked.salt, 16), scope);
  let secret;
  try {
    secret = read(key, data, associatedData("backup", scope));
    return encode(secret);
  } catch {
    throw new Error("Could not unlock this backup. Check the passphrase and identity.");
  } finally {
    key.fill(0);
    secret?.fill(0);
  }
}

// Only the owner needs the folder, group and direct recipient lists. They
// have a separate encryption domain from every shared file and key backup.
function accessKey(seed, scope) {
  check(typeof scope === "string" && scope.length > 0, "Missing policy scope.");
  const secret = decode(seed, xwing.lengths.seed);
  try { return hkdf(sha256, secret, undefined, associatedData("access-key", scope), KEY); }
  finally { secret.fill(0); }
}

export function sealAccess(seed, scope, policy) {
  const plain = utf8ToBytes(JSON.stringify(policy));
  let key;
  try {
    check(plain.length <= MAX_ACCESS, "Access policy exceeds 512 KiB.");
    key = accessKey(seed, scope);
    return { v: 1, data: encode(write(key, plain, associatedData("access", scope))) };
  } finally {
    plain.fill(0);
    key?.fill(0);
  }
}

export function openAccess(seed, scope, sealed) {
  check(fields(sealed, ["v", "data"]) && sealed.v === 1, "Invalid access policy.");
  const data = decode(sealed.data, MAX_ACCESS + OVERHEAD, 1 + OVERHEAD);
  const key = accessKey(seed, scope);
  let plain;
  try {
    plain = read(key, data, associatedData("access", scope));
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plain));
  } finally {
    key.fill(0);
    plain?.fill(0);
  }
}

function checkNoticeTarget(lockr, author) {
  check(isLockrAddress(lockr) && signerAddress(author) && isLockrAddress(author),
    "Invalid Lockr or recipient address.");
}

function checkLabel(name, kind) {
  check(typeof name === "string" && name.length <= MAX_LABEL && !["", ".", ".."].includes(name.trim()) &&
    !/[\\/\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(name),
    "Invalid " + kind + " name.");
}

function decodeNotice(type, encoded) {
  return decode(encoded, NOTICE_OVERHEAD + type.max, NOTICE_OVERHEAD + type.min);
}

function sealNotice(type, lockr, recipient, plain) {
  let sharedSecret;
  try {
    const { author, key } = recipient;
    checkNoticeTarget(lockr, author);
    check(plain.length >= type.min && plain.length <= type.max);
    const pair = xwing.encapsulate(decode(key, xwing.lengths.publicKey));
    sharedSecret = pair.sharedSecret;
    const ad = recipient.directory === true
      ? directoryData(lockr, recipient, context(type.domain), pair.cipherText)
      : associatedData(type.domain, lockr, author, key, encode(pair.cipherText));
    return encode(concatBytes(pair.cipherText, write(sharedSecret, plain, ad)));
  } finally {
    sharedSecret?.fill(0);
    plain.fill(0);
  }
}

function openNotice(type, lockr, author, seed, encoded) {
  let secret, sharedSecret, plain;
  try {
    checkNoticeTarget(lockr, author);
    const data = decodeNotice(type, encoded);
    const cipherText = data.subarray(0, xwing.lengths.cipherText);
    secret = decode(seed, xwing.lengths.seed);
    sharedSecret = xwing.decapsulate(cipherText, secret);
    const ad = associatedData(type.domain, lockr, author, encode(xwing.getPublicKey(secret)), encode(cipherText));
    plain = read(sharedSecret, data.subarray(cipherText.length), ad);
    return type.parse(plain);
  } catch {
    // Other readers' notices and unauthenticated data reveal no label.
    return null;
  } finally {
    secret?.fill(0);
    sharedSecret?.fill(0);
    plain?.fill(0);
  }
}

async function openDirectoryNotices(type, boxes, open) {
  const domain = context(type.domain);
  const sizes = boxes.map(box => decodeNotice(type, box).length - NOTICE_OVERHEAD);
  const results = await openBoxes(boxes.map(box => ({ context: domain, box })), open);
  return results.map((value, i) => {
    if (value === null) return null;
    const plain = decode(value, sizes[i]);
    try { return type.parse(plain); }
    finally { plain.fill(0); }
  });
}

export function openDirectoryMemberships(boxes, open) {
  return openDirectoryNotices(MEMBERSHIP, boxes, open);
}

export function openDirectoryFolders(boxes, open) {
  return openDirectoryNotices(FOLDER, boxes, open);
}

function readGroup(plain) {
  const end = 1 + plain[0];
  check(end <= plain.length && !plain.subarray(end).some(Boolean));
  const name = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(plain.subarray(1, end));
  checkLabel(name, "group");
  return name;
}

export function validateMembership(encoded) {
  decodeNotice(MEMBERSHIP, encoded);
  return true;
}

export function sealMembership(lockr, recipient, groupName) {
  checkLabel(groupName, "group");
  const plain = new Uint8Array(MEMBERSHIP_PLAIN);
  plain[0] = new TextEncoder().encodeInto(groupName, plain.subarray(1)).written;
  return sealNotice(MEMBERSHIP, lockr, recipient, plain);
}

export function openMembership(lockr, author, seed, encoded) {
  return openNotice(MEMBERSHIP, lockr, author, seed, encoded);
}

// One node with a one-byte name takes 54 bytes. Eight levels with 60
// three-byte characters per name fit within 2 KiB. Keep paths free of ACLs.
function folderPath(path) {
  check(Array.isArray(path) && path.length >= 1 && path.length <= 8, "Invalid folder depth.");
  const ids = new Set();
  const result = [];
  for (const node of path) {
    check(fields(node, ["id", "name"]), "Invalid folder entry.");
    const { id, name } = node;
    check(typeof id === "string" && /^[0-9a-f]{32}$/.test(id) && !ids.has(id), "Invalid folder ID.");
    checkLabel(name, "folder");
    ids.add(id);
    result.push({ id, name });
  }
  return result;
}

function readFolder(plain) {
  const raw = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(plain);
  const path = folderPath(JSON.parse(raw));
  check(JSON.stringify(path) === raw, "Invalid folder encoding.");
  return path;
}

export function validateFolder(encoded) {
  decodeNotice(FOLDER, encoded);
  return true;
}

export function sealFolder(lockr, recipient, path) {
  const plain = utf8ToBytes(JSON.stringify(folderPath(path)));
  return sealNotice(FOLDER, lockr, recipient, plain);
}

export function openFolder(lockr, author, seed, encoded) {
  return openNotice(FOLDER, lockr, author, seed, encoded);
}

// The signed format calls the Lockr address "hub" in both envelope versions.
function header({ kind, hub, id, size, author }) {
  check((kind === V1 || kind === V2) && isLockrAddress(hub) && signerAddress(author));
  check(typeof id === "string" && /^[0-9a-f]{32}$/.test(id));
  check(Number.isSafeInteger(size) && size > 0 && Number.isSafeInteger(size + Math.ceil(size / CHUNK) * OVERHEAD));
  return [kind, hub, id, size, author];
}

// Every key box occupies a base64 string, quotes and a separator in a
// signed 8 MiB folder index. Reject impossible sizes before doing any KEM
// work. The complete serialized page is checked independently at commit.
const slotBytes = 4 * Math.ceil(BOX / 3) + 3;
function checkSlots(items) {
  check(Array.isArray(items) && items.length > 0, "Include the sender first.");
  check(items.length * slotBytes <= 8 * 1024 * 1024, "File keys exceed the 8 MiB index budget.");
}

export function validateEnvelope(envelope) {
  check(fields(envelope, ["kind", "hub", "id", "size", "author", "boxes"]));
  header(envelope);
  const { boxes } = envelope;
  checkSlots(boxes);
  for (const box of boxes) decode(box, BOX);
  check(new Set(boxes).size === boxes.length);
  return envelope;
}

// A password link carries a wrapped file key. No password verifier is
// published in the catalog. Rotating the file key changes its object ID,
// while adding a v2 reader or moving a file leaves the link usable.
const LINK_VERSION = "v1.";
const LINK_SALT = 16;
const LINK_BYTES = LINK_SALT + KEY + OVERHEAD;

function passwordLinkData(entry, password) {
  const envelope = validateEnvelope(entry?.envelope);
  const object = entry.object ?? entry.id;
  check(entry.id === envelope.id && entry.size === envelope.size &&
    typeof object === "string" && /^[0-9a-f]{32}$/.test(object));
  check(typeof password === "string" && password.length <= 256 &&
    !password.includes("\0") && !/[\r\n\ud800-\udfff]/u.test(password) &&
    [...password.trim()].length >= 14,
    "Use a password of 14 to 256 characters.");
  return associatedData("password-link-v1", header(envelope), object);
}

function passwordTokenBytes(token) {
  if (typeof token !== "string" || token.length !== LINK_VERSION.length + Math.ceil(LINK_BYTES * 4 / 3) ||
      !token.startsWith(LINK_VERSION)) return null;
  const encoded = token.slice(LINK_VERSION.length);
  try {
    const bytes = base64urlnopad.decode(encoded);
    return bytes.length === LINK_BYTES && base64urlnopad.encode(bytes) === encoded ? bytes : null;
  } catch { return null; }
}

export function validPasswordToken(token) {
  return passwordTokenBytes(token) !== null;
}

export function newSharePassword() {
  const bytes = randomBytes(18);
  try { return base64urlnopad.encode(bytes); }
  finally { bytes.fill(0); }
}

export async function sealPasswordLink(entry, key, password) {
  const ad = passwordLinkData(entry, password);
  check(isBytes(key) && key.length === KEY, "Invalid file key.");
  const salt = randomBytes(LINK_SALT);
  const secret = new Uint8Array(key);
  let wrappingKey;
  try {
    wrappingKey = await stretchPassword(password, salt);
    const box = write(wrappingKey, secret, ad);
    return LINK_VERSION + base64urlnopad.encode(concatBytes(salt, box));
  } finally {
    wrappingKey?.fill(0);
    secret.fill(0);
  }
}

export async function openPasswordLink(entry, token, password) {
  const bytes = passwordTokenBytes(token);
  check(bytes, "Invalid password link. Ask the sender for the complete link.");
  const ad = passwordLinkData(entry, password);
  const wrappingKey = await stretchPassword(password, bytes.subarray(0, LINK_SALT));
  try {
    return read(wrappingKey, bytes.subarray(LINK_SALT), ad);
  } catch {
    throw new Error("Incorrect password or outdated link. Check with the sender.");
  } finally { wrappingKey.fill(0); }
}

// The recipient and their key are authenticated but do not appear on the wire.
// X-Wing supplies a fresh 32-byte combined secret for each one-use key wrap.
function boxData(envelope, slot, author, key, cipherText) {
  return associatedData("box", header(envelope), envelope.boxes.length, slot, author, key, encode(cipherText));
}

function boxContext(envelope, slot) {
  return context("box", header(envelope), envelope.boxes.length, slot);
}

export async function openDirectoryKeys(envelopes, open) {
  const files = envelopes.map(envelope => validateEnvelope(envelope).boxes.map((box, slot) =>
    ({ context: boxContext(envelope, slot), box })));
  const results = await openBoxes(files.flat(), open);
  let offset = 0;
  return files.map(boxes => {
    const matches = results.slice(offset, offset + boxes.length).filter(value => value !== null);
    offset += boxes.length;
    check(matches.length <= 1, "Conflicting xID file keys.");
    return matches.length ? decode(matches[0], KEY) : null;
  });
}

function wrap(kind, { hub, id, size, author }, key, recipients) {
  checkSlots(recipients);
  check(recipients[0]?.author === author, "Include the sender first.");
  const envelope = { kind, hub, id, size, author, boxes: new Array(recipients.length) };
  header(envelope);
  const authors = new Set();
  const keys = new Set();
  for (const [slot, person] of recipients.entries()) {
    check(signerAddress(person?.author) && !authors.has(person.author) && !keys.has(person.key),
      "Invalid or duplicate recipient.");
    authors.add(person.author);
    keys.add(person.key);
    const { sharedSecret, cipherText } = xwing.encapsulate(decode(person.key, xwing.lengths.publicKey));
    try {
      const ad = person.directory === true
        ? directoryData(hub, person, boxContext(envelope, slot), cipherText)
        : boxData(envelope, slot, person.author, person.key, cipherText);
      envelope.boxes[slot] = encode(concatBytes(cipherText, write(sharedSecret, key, ad)));
    } finally { sharedSecret.fill(0); }
  }
  return envelope;
}

function sealNew(kind, file, recipients) {
  const key = randomBytes(KEY);
  try {
    return { envelope: wrap(kind, file, key, recipients), key };
  } catch (error) {
    key.fill(0);
    throw error;
  }
}

export function seal(file, recipients) {
  return sealNew(V1, file, recipients);
}

export function sealV2(file, recipients) {
  return sealNew(V2, file, recipients);
}

// Boxes hide their recipients. The caller must compare the old and new
// verified contacts with the owner's policy, including each public key.
export function rewrap(envelope, key, recipients) {
  validateEnvelope(envelope);
  check(envelope.kind === V2 && Array.isArray(recipients) && recipients.length > envelope.boxes.length,
    "Only additions to a v2 file can reuse its key.");
  check(isBytes(key) && key.length === KEY, "Invalid file key.");
  return wrap(V2, envelope, key, recipients);
}

export function recover(envelope, author, seed) {
  validateEnvelope(envelope);
  check(signerAddress(author), "Invalid signer address.");
  const secret = decode(seed, xwing.lengths.seed);
  try {
    const pk = encode(xwing.getPublicKey(secret));
    for (const [slot, encoded] of envelope.boxes.entries()) {
      const box = decode(encoded, BOX);
      const cipherText = box.subarray(0, xwing.lengths.cipherText);
      const sharedSecret = xwing.decapsulate(cipherText, secret);
      try {
        const ad = boxData(envelope, slot, author, pk, cipherText);
        return read(sharedSecret, box.subarray(cipherText.length), ad);
      } catch {
        // Unlabelled boxes for other readers also fail authentication.
      } finally { sharedSecret.fill(0); }
    }
    throw new Error("This file is not shared with this key, or the envelope is damaged.");
  } finally { secret.fill(0); }
}

// Index -1 is the encrypted filename and media type. V2 uses the catalog
// signature for the ordered boxes so new readers need no new chunk copies.
function chunkData(envelope, key, index, data, overhead) {
  validateEnvelope(envelope);
  check(isBytes(key) && key.length === KEY && isBytes(data), "Invalid file key or data.");
  const length = data.length - overhead;
  if (index === -1) {
    check(length > 0 && length <= 4096, "Invalid metadata length.");
  } else {
    check(Number.isInteger(index) && index >= 0 && index < Math.ceil(envelope.size / CHUNK),
      "Invalid file index.");
    check(length === Math.min(CHUNK, envelope.size - index * CHUNK), "Incorrect file chunk length.");
  }
  return envelope.kind === V1
    ? associatedData("chunk", header(envelope), envelope.boxes, index, length)
    : associatedData("chunk", header(envelope), index, length);
}

export function encrypt(envelope, key, index, data) {
  return write(key, data, chunkData(envelope, key, index, data, 0));
}

export function decrypt(envelope, key, index, data) {
  return read(key, data, chunkData(envelope, key, index, data, OVERHEAD));
}

// A thumbnail has its own authenticated domain and random object ID.
// Changes to the recipient boxes alone leave the file key unchanged.
function thumbnailData(envelope, key, id, bytes, overhead) {
  validateEnvelope(envelope);
  check(typeof id === "string" && /^[a-f0-9]{32}$/.test(id));
  check(isBytes(key) && key.length === KEY && isBytes(bytes));
  const length = bytes.length - overhead;
  check(length > 0 && length <= 48 * 1024, "Invalid thumbnail length.");
  return associatedData("thumbnail-v1", header(envelope), id, length);
}

export function sealThumbnail(envelope, key, id, bytes) {
  return write(key, bytes, thumbnailData(envelope, key, id, bytes, 0));
}

export function openThumbnail(envelope, key, id, bytes) {
  return read(key, bytes, thumbnailData(envelope, key, id, bytes, OVERHEAD));
}
