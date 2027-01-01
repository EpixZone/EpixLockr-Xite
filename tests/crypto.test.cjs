"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash, webcrypto } = require("node:crypto");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");
const FileCrypto = require("../vendor/crypto.js");

const epix = char => "epix1" + char.repeat(38);
const { legacy: lockr, hybrid } = require("./lockrs.cjs");
const author = epix("q");
const header = { hub: lockr, author, id: "ab".repeat(16), size: 4 };
const chunk = 1024 * 1024;
const bytes = Uint8Array.of(0, 1, 254, 255);

function person(letter) {
  const seed = FileCrypto.newSeed();
  return { seed, contact: { author: epix(letter), key: FileCrypto.publicKey(seed) } };
}
function flip(base64, index = 0) {
  const raw = Buffer.from(base64, "base64");
  raw[index] ^= 0x40;
  return raw.toString("base64");
}

test("X-Wing key generation matches the first published test vector", () => {
  // SHA-256 of the first pk in draft-connolly-cfrg-xwing-kem-09, Appendix C.
  const seed = Buffer.from("7f9c2ba4e88f827d616045507605853ed73b8093f6efbc88eb1a6eacfa66ef26", "hex");
  const expected = "2e816deebcd76c5c80d0cd2d174478871658e8e2ff42bc9d4a6e486372e856bb";
  const key = FileCrypto.publicKey(seed.toString("base64"));
  const raw = Buffer.from(key, "base64");
  assert.equal(raw.length, 1216);
  assert.equal(createHash("sha256").update(raw).digest("hex"), expected);
  assert.equal(FileCrypto.fingerprint(key), expected.slice(0, 32));
  assert.ok(FileCrypto.validPublicKey(key));
  assert.equal(FileCrypto.digest("café"), createHash("sha256").update("café").digest("hex"));
  assert.equal(FileCrypto.sha512(bytes), createHash("sha512").update(bytes).digest("hex").slice(0, 64));
});

test("browser bundle works offline without subtle crypto and refuses missing randomness", () => {
  const source = readFileSync(require.resolve("../vendor/crypto.js"), "utf8");
  const frame = { btoa, atob, TextEncoder, crypto: { getRandomValues: a => webcrypto.getRandomValues(a) } };
  vm.runInNewContext(source, frame);
  const { contact, seed } = person("q");
  const { key, envelope } = frame.FileCrypto.seal(header, [contact]);
  const data = frame.FileCrypto.encrypt(envelope, key, 0, bytes);
  const recovered = FileCrypto.recover(JSON.parse(JSON.stringify(envelope)), author, seed);
  assert.deepEqual(FileCrypto.decrypt(envelope, recovered, 0, data), bytes);
  delete frame.crypto;
  assert.throws(() => frame.FileCrypto.newSeed());
  assert.throws(() => frame.FileCrypto.seal(header, [contact]));
});

test("only selected profiles recover the key and recipient details stay out of the envelope", () => {
  const people = [..."qacdefghjkr"].map(person);
  const { envelope, key } = FileCrypto.seal(header, people.map(p => p.contact));
  assert.equal(envelope.boxes.length, people.length);
  assert.equal(key.length, 32);
  assert.equal(FileCrypto.validateEnvelope(envelope), envelope);
  const raw = JSON.stringify(envelope);
  for (const { seed, contact } of people) {
    assert.deepEqual(FileCrypto.recover(JSON.parse(raw), contact.author, seed), key);
    assert.ok(!raw.includes(seed) && !raw.includes(contact.key));
    if (contact.author !== author) assert.ok(!raw.includes(contact.author));
  }
  const guest = person("m");
  assert.throws(() => FileCrypto.recover(envelope, guest.contact.author, guest.seed));
  assert.throws(() => FileCrypto.recover(envelope, author, people[1].seed));
  assert.throws(() => FileCrypto.recover(envelope, guest.contact.author, people[1].seed));
});

test("box sizing rejects impossible indexes before processing recipients", () => {
  const boxes = new Array(6000);
  for (const seal of [FileCrypto.seal, FileCrypto.sealV2]) {
    assert.throws(() => seal(header, boxes), /8 MiB/);
  }
  assert.throws(() => FileCrypto.validateEnvelope({ ...header, kind: "file-v2", boxes }), /8 MiB/);
});

test("missing, repeated, malformed, noncanonical and low-order public keys fail closed", () => {
  const { contact } = person("q");
  const other = person("f").contact;
  for (const value of [
    undefined, "", "x".repeat(1624), other.key.slice(0, -1),
    Buffer.from(other.key, "base64").fill(255, 0, 3).toString("base64"),
    Buffer.from(other.key, "base64").fill(0, 1184).toString("base64")
  ]) {
    assert.equal(FileCrypto.validPublicKey(value), false);
    assert.throws(() => FileCrypto.seal(header, [contact, { ...other, key: value }]));
  }
  for (const recipients of [[], [other], [contact, contact], [contact, { ...other, key: contact.key }]]) {
    assert.throws(() => FileCrypto.seal(header, recipients));
  }
});

test("slot order, envelope fields, ciphertext and nonce are authenticated", () => {
  const alice = person("q");
  const bob = person("r");
  const sent = FileCrypto.seal(header, [alice.contact, bob.contact]);
  const { envelope, key } = sent;
  const ciphertext = FileCrypto.encrypt(envelope, key, 0, bytes);
  assert.equal(FileCrypto.OVERHEAD, 40);
  assert.equal(ciphertext.length, bytes.length + FileCrypto.OVERHEAD);
  assert.notDeepEqual(ciphertext, FileCrypto.encrypt(envelope, key, 0, bytes));
  assert.notDeepEqual(key, FileCrypto.seal(header, [alice.contact, bob.contact]).key);
  for (const edit of [
    { hub: hybrid }, { id: "cd".repeat(16) }, { size: 5 }, { author: epix("f") },
    { boxes: [...envelope.boxes].reverse() }, { boxes: [envelope.boxes[0]] },
    { boxes: [flip(envelope.boxes[0], 1170), envelope.boxes[1]] }
  ]) {
    const altered = { ...envelope, ...edit };
    assert.throws(() => FileCrypto.recover(altered, author, alice.seed));
    assert.throws(() => FileCrypto.decrypt(altered, key, 0, ciphertext));
  }
  // A recipient's own box can still open when a different box is altered.
  // Chunk authentication covers the entire box list and rejects the edit.
  const altered = { ...envelope, boxes: [envelope.boxes[0], flip(envelope.boxes[1])] };
  assert.deepEqual(FileCrypto.recover(altered, author, alice.seed), key);
  assert.throws(() => FileCrypto.decrypt(altered, key, 0, ciphertext));
  for (const i of [0, 24, ciphertext.length - 1]) {
    const broken = ciphertext.slice();
    broken[i] ^= 1;
    assert.throws(() => FileCrypto.decrypt(envelope, key, 0, broken));
  }
  assert.throws(() => FileCrypto.decrypt(envelope, key, -1, ciphertext));
  assert.throws(() => FileCrypto.decrypt(envelope, new Uint8Array(32), 0, ciphertext));
});

test("self-only encrypted metadata, full-sized chunks and a short final chunk", () => {
  const alice = person("q");
  const { envelope, key } = FileCrypto.seal({ ...header, size: chunk * 2 + 4 }, [alice.contact]);
  const reader = FileCrypto.recover(envelope, author, alice.seed);
  const metadata = new TextEncoder().encode(JSON.stringify({ name: "roadtrip.webm", type: "video/webm" }));
  const sealed = FileCrypto.encrypt(envelope, key, -1, metadata);
  assert.ok(!Buffer.from(sealed).includes("roadtrip.webm"));
  assert.deepEqual(FileCrypto.decrypt(envelope, reader, -1, sealed), metadata);
  const full = new Uint8Array(chunk).fill(93);
  const ciphertext = FileCrypto.encrypt(envelope, key, 0, full);
  assert.throws(() => FileCrypto.decrypt(envelope, reader, 1, ciphertext));
  assert.deepEqual(FileCrypto.decrypt(envelope, reader, 0, ciphertext), full);
  const last = FileCrypto.encrypt(envelope, key, 2, bytes);
  assert.deepEqual(FileCrypto.decrypt(envelope, reader, 2, last), bytes);
  for (const [index, length] of [[-2, 1], [-1, 0], [-1, 4097], [0, 4], [1.5, 4], [2, 5], [3, 4]]) {
    assert.throws(() => FileCrypto.encrypt(envelope, key, index, new Uint8Array(length)));
  }
  for (const edit of [{ kind: "file-v3" }, { extra: true }, { size: 0 }, { size: Number.MAX_SAFE_INTEGER },
    { id: "A".repeat(32) }, { hub: "bad" }, { author: "bad" }, { boxes: [] }, { boxes: [""] }]) {
    assert.throws(() => FileCrypto.validateEnvelope({ ...envelope, ...edit }));
  }
});

test("v1 envelopes and chunks match the pre-v2 wire format", () => {
  // The original bundle at a65ae6b produced these bytes for the legacy
  // starter. The Lockr address is authenticated, so use the same one here.
  const source = readFileSync(require.resolve("../vendor/crypto.js"), "utf8");
  let next = 0;
  const frame = { btoa, atob, TextEncoder, crypto: { getRandomValues(data) {
    for (let i = 0; i < data.length; i++) data[i] = next++;
    return data;
  } } };
  vm.runInNewContext(source, frame);
  const original = frame.FileCrypto;
  const seed = original.newSeed();
  const sent = original.seal(header, [{ author, key: original.publicKey(seed) }]);
  assert.equal(sent.envelope.kind, "file-v1");
  assert.equal(original.digest(JSON.stringify(sent.envelope)),
    "fd5d864ab8cb326695eadaf82c1706bc023e5c1194d77d4c612f3f6327a3b023");
  const existing = Buffer.from("2Nna29zd3t/g4eLj5OXm5+jp6uvs7e7vKuwLmxJAAwsJCtQ4sabJbFDmLiI=", "base64");
  const key = FileCrypto.recover(sent.envelope, author, seed);
  assert.deepEqual(FileCrypto.decrypt(sent.envelope, key, 0, existing), bytes);
});

test("both envelope versions bind the complete hybrid Lockr address and retain profile-only author and recipient fields", () => {
  const alice = person("q"), bob = person("r");
  for (const seal of [FileCrypto.seal, FileCrypto.sealV2]) {
    const { envelope, key } = seal({ ...header, hub: hybrid }, [alice.contact, bob.contact]);
    assert.equal(envelope.hub, hybrid);
    const data = FileCrypto.encrypt(envelope, key, 0, bytes);
    const reader = FileCrypto.recover(envelope, bob.contact.author, bob.seed);
    assert.deepEqual(FileCrypto.decrypt(envelope, reader, 0, data), bytes);
    const moved = { ...envelope, hub: lockr };
    assert.throws(() => FileCrypto.recover(moved, author, alice.seed));
    assert.throws(() => FileCrypto.decrypt(moved, reader, 0, data));
    assert.throws(() => FileCrypto.validateEnvelope({ ...envelope, author: hybrid }));
    assert.throws(() => seal(header, [alice.contact, { ...bob.contact, author: hybrid }]));
  }
});

test("v2 adds a recipient without touching metadata, chunks or the previous envelope", () => {
  const [alice, bob, carol, outsider] = [..."qakc"].map(person);
  const readers = [alice.contact, bob.contact];
  const sent = FileCrypto.sealV2(header, readers);
  const { envelope, key } = sent;
  const before = JSON.stringify(envelope);
  assert.equal(envelope.kind, "file-v2");
  const metadata = new TextEncoder().encode("private.mp4");
  const name = FileCrypto.encrypt(envelope, key, -1, metadata);
  const data = FileCrypto.encrypt(envelope, key, 0, bytes);
  assert.throws(() => FileCrypto.recover(envelope, carol.contact.author, carol.seed));
  const ownerKey = FileCrypto.recover(envelope, author, alice.seed);
  const updated = FileCrypto.rewrap(envelope, ownerKey, [...readers, carol.contact]);
  assert.equal(JSON.stringify(envelope), before);
  assert.equal(updated.boxes.length, 3);
  assert.notEqual(updated.boxes[0], envelope.boxes[0]);
  for (const { contact, seed } of [alice, bob, carol]) {
    const recovered = FileCrypto.recover(updated, contact.author, seed);
    assert.deepEqual(FileCrypto.decrypt(updated, recovered, -1, name), metadata);
    assert.deepEqual(FileCrypto.decrypt(updated, recovered, 0, data), bytes);
  }
  assert.throws(() => FileCrypto.recover(updated, outsider.contact.author, outsider.seed));
  const moved = { ...updated, boxes: [...updated.boxes].reverse() };
  assert.throws(() => FileCrypto.recover(moved, author, alice.seed));
  for (const change of [{ kind: "file-v1" }, { id: "78".repeat(16) }, { author: epix("r") }, { hub: hybrid }]) {
    const tampered = { ...updated, ...change };
    assert.throws(() => FileCrypto.recover(tampered, author, alice.seed));
    assert.throws(() => FileCrypto.decrypt(tampered, ownerKey, 0, data));
  }
  assert.throws(() => FileCrypto.decrypt(updated, ownerKey, -1, data));
  assert.throws(() => FileCrypto.rewrap(updated, key, readers));
  assert.throws(() => FileCrypto.rewrap(envelope, key, readers));
  assert.throws(() => FileCrypto.rewrap(envelope, key, [...readers, bob.contact]));
  assert.throws(() => FileCrypto.rewrap(envelope, key, [bob.contact, alice.contact, carol.contact]));
  assert.throws(() => FileCrypto.rewrap(envelope, key.subarray(1), [...readers, carol.contact]));
  const legacy = FileCrypto.seal(header, readers);
  assert.throws(() => FileCrypto.rewrap(legacy.envelope, legacy.key, [...readers, carol.contact]));
});

test("only the owner's seed can read the scoped group and folder policy", () => {
  const owner = person("q");
  const member = person("z");
  const scope = JSON.stringify(["epix-files/1", lockr, author]);
  const policy = { folders: ["私有"], groups: [{ name: "Wildlife team", members: [member.contact] }] };
  const sealed = FileCrypto.sealAccess(owner.seed, scope, policy);
  const persisted = JSON.stringify(sealed);
  for (const secret of [owner.seed, member.contact.author, member.contact.key, "Wildlife team", "私有"]) {
    assert.ok(!persisted.includes(secret));
  }
  assert.notDeepEqual(sealed, FileCrypto.sealAccess(owner.seed, scope, policy));
  assert.deepEqual(FileCrypto.openAccess(owner.seed, scope, JSON.parse(persisted)), policy);
  assert.throws(() => FileCrypto.openAccess(member.seed, scope, sealed));
  assert.throws(() => FileCrypto.openAccess(owner.seed, scope + "-other", sealed));
  assert.throws(() => FileCrypto.sealAccess(owner.seed, "", policy));
  for (const change of [{ v: 2 }, { data: "bad" }, { data: flip(sealed.data) }, { data: flip(sealed.data, 27) }]) {
    assert.throws(() => FileCrypto.openAccess(owner.seed, scope, { ...sealed, ...change }));
  }
});

test("the encrypted policy limit counts UTF-8 bytes and bounds imported ciphertext", () => {
  const seed = FileCrypto.newSeed();
  const limit = 512 * 1024;
  const policy = { name: "a".repeat(limit - Buffer.byteLength(JSON.stringify({ name: "" }))) };
  const sealed = FileCrypto.sealAccess(seed, lockr, policy);
  assert.equal(sealed.data.length, 699104);
  assert.deepEqual(FileCrypto.openAccess(seed, lockr, sealed), policy);
  assert.throws(() => FileCrypto.sealAccess(seed, lockr, { name: policy.name.slice(1) + "é" }));
  assert.throws(() => FileCrypto.openAccess(seed, lockr, { ...sealed, data: sealed.data + "AAAA" }));
});

test("encrypted key backups bind the passphrase, scope and exact seed", async () => {
  const seed = FileCrypto.newSeed();
  const password = "enough words for this test";
  const scope = lockr + "/" + author;
  const locked = await FileCrypto.lock(seed, password, scope);
  const encoded = JSON.stringify(locked);
  assert.ok(!encoded.includes(seed) && !encoded.includes(password));
  const restored = JSON.parse(encoded);
  assert.equal(await FileCrypto.unlock(restored, password, scope), seed);
  await assert.rejects(FileCrypto.unlock(restored, "wrong", scope));
  await assert.rejects(FileCrypto.unlock(restored, password, epix("h") + "/" + author));
  await assert.rejects(FileCrypto.unlock({ ...locked, data: flip(locked.data) }, password, scope));
  await assert.rejects(FileCrypto.unlock({ ...locked, v: 2 }, password, scope));
  await assert.rejects(FileCrypto.unlock({ ...locked, N: 2 ** 25 }, password, scope));
  await assert.rejects(FileCrypto.lock(seed, "  ", scope));
});

test("a private thumbnail is authenticated separately from metadata, file chunks and other posters", () => {
  const alice = person("q");
  const poster = "12".repeat(16);
  const {key, envelope} = FileCrypto.sealV2(header, [alice.contact]);
  const sealed = FileCrypto.sealThumbnail(envelope, key, poster, bytes);
  assert.deepEqual(FileCrypto.openThumbnail(envelope, key, poster, sealed), bytes);
  assert.throws(() => FileCrypto.decrypt(envelope, key, -1, sealed));
  assert.throws(() => FileCrypto.decrypt(envelope, key, 0, sealed));
  assert.throws(() => FileCrypto.openThumbnail(envelope, key, "13".repeat(16), sealed));
  assert.throws(() => FileCrypto.openThumbnail({...envelope, id: poster}, key, poster, sealed));
  assert.throws(() => FileCrypto.sealThumbnail(envelope, key, poster, new Uint8Array(48 * 1024 + 1)));
  sealed[1] ^= 1;
  assert.throws(() => FileCrypto.openThumbnail(envelope, key, poster, sealed));
});
