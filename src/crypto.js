// Runs entirely in the Lockr page. The caller verifies the signed Lockr
// catalog and local-profile key announcements before supplying their data.
import { ml_kem768_x25519 as xwing } from "@noble/post-quantum/hybrid.js";
import { xchacha20poly1305 as aead } from "@noble/ciphers/chacha.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { scryptAsync } from "@noble/hashes/scrypt.js";
import { sha256, sha512 as hash512 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, isBytes, randomBytes, utf8ToBytes } from "@noble/hashes/utils.js";
import { bech32, bech32m } from "@scure/base";

const V1 = "file-v1";
const V2 = "file-v2";
const CHUNK = 1024 * 1024;
const MAX_SIZE = 256 * CHUNK;
const MAX_ACCESS = 512 * 1024;
const KEY = 32;
const NONCE = aead.nonceLength;
export const OVERHEAD = NONCE + aead.tagLength;
const BOX = xwing.lengths.cipherText + KEY + OVERHEAD;
const profileAddress = value => typeof value === "string" && /^epix1[023456789acdefghjklmnpqrstuvwxyz]{38}$/.test(value);

// Lockr addresses are canonical signed fields. Keep the original spelling in
// links, catalogs and authenticated headers. Local profiles stay 20 bytes.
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

function associatedData(label, ...parts) {
  return utf8ToBytes(JSON.stringify(["epix-files/1", label, ...parts]));
}
function write(key, data, ad) {
  const nonce = randomBytes(NONCE);
  return concatBytes(nonce, aead(key, nonce, ad).encrypt(data));
}
function read(key, data, ad) {
  return aead(key, data.subarray(0, NONCE), ad).decrypt(data.subarray(NONCE));
}

// Backup v1 fixes the scrypt cost in code so imported files cannot choose it.
async function backupKey(password, salt, scope) {
  check(typeof password === "string" && password.trim().length > 0, "Enter a passphrase.");
  check(typeof scope === "string" && scope.length > 0, "Missing backup scope.");
  return scryptAsync(password, salt, { N: 2 ** 17, r: 8, p: 1, dkLen: KEY });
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
    throw new Error("Could not unlock this backup. Check the passphrase and profile.");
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

// The signed format calls the Lockr address "hub" in both envelope versions.
function header({ kind, hub, id, size, author }) {
  check((kind === V1 || kind === V2) && isLockrAddress(hub) && profileAddress(author));
  check(typeof id === "string" && /^[0-9a-f]{32}$/.test(id));
  check(Number.isSafeInteger(size) && size > 0 && size <= MAX_SIZE);
  return [kind, hub, id, size, author];
}

export function validateEnvelope(envelope) {
  check(fields(envelope, ["kind", "hub", "id", "size", "author", "boxes"]));
  header(envelope);
  const { boxes } = envelope;
  check(Array.isArray(boxes) && boxes.length >= 1 && boxes.length <= 8);
  for (const box of boxes) decode(box, BOX);
  check(new Set(boxes).size === boxes.length);
  return envelope;
}

// The recipient and their key are authenticated but do not appear on the wire.
// X-Wing supplies a fresh 32-byte combined secret for each one-use key wrap.
function boxData(envelope, slot, author, key, cipherText) {
  return associatedData("box", header(envelope), envelope.boxes.length, slot, author, key, encode(cipherText));
}

function wrap(kind, { hub, id, size, author }, key, recipients) {
  check(Array.isArray(recipients) && recipients.length >= 1 && recipients.length <= 8 &&
    recipients[0]?.author === author, "Include the sender first and up to seven other recipients.");
  const envelope = { kind, hub, id, size, author, boxes: new Array(recipients.length) };
  header(envelope);
  const authors = new Set();
  const keys = new Set();
  for (const [slot, person] of recipients.entries()) {
    check(profileAddress(person?.author) && !authors.has(person.author) && !keys.has(person.key),
      "Invalid or duplicate recipient.");
    authors.add(person.author);
    keys.add(person.key);
    const { sharedSecret, cipherText } = xwing.encapsulate(decode(person.key, xwing.lengths.publicKey));
    try {
      const ad = boxData(envelope, slot, person.author, person.key, cipherText);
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
  check(profileAddress(author), "Invalid local profile.");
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
