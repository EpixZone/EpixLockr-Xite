"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ml_kem768_x25519: xwing } = require("@noble/post-quantum/hybrid.js");
const { xchacha20poly1305 } = require("@noble/ciphers/chacha.js");
const { Library } = require("../library.js");
const cipher = require("../vendor/crypto.js");
const acl = require("../access.js");
const shares = require("../folder-shares.js");
const { hybrid: address, legacy } = require("./lockrs.cjs");

const encode = value => Buffer.from(value).toString("base64");
function person(author, name, directory) {
  const seed = cipher.newSeed();
  const key = cipher.publicKey(seed);
  return { seed, contact: { author, name, key, directory, fingerprint: cipher.fingerprint(key) } };
}
const owner = person("epix1qyqszqgpqyqszqgpqyqszqgpqyqszqgp8c0t28", "owner.epix", false);
const alice = person("epix1qgpqyqszqgpqyqszqgpqyqszqgpqyqszkufwp3", "alice.epix", true);
const bob = person("epix1qvpsxqcrqvpsxqcrqvpsxqcrqvpsxqcrhvg0ts", "bob.epix", false);
const users = [alice.contact, bob.contact];
const bytes = Uint8Array.of(1, 2, 3, 4);

// Emulate the native API independently. The directory secret never enters
// the Library, and every field in the wrapper's authenticated data matters.
function nativeOpen(person, lockr, signer, { box, context }) {
  const raw = Buffer.from(box, "base64");
  const kem = raw.subarray(0, 1120);
  const shared = xwing.decapsulate(kem, Buffer.from(person.seed, "base64"));
  const ad = Buffer.from(JSON.stringify([
    "epixnet/xid-box/1", lockr, signer, person.contact.key, context, encode(kem)
  ]));
  try {
    const plain = xchacha20poly1305(shared, raw.subarray(1120, 1144), ad).decrypt(raw.subarray(1144));
    return encode(plain);
  } catch {
    return null;
  } finally {
    shared.fill(0);
  }
}

function session(person = alice, files = []) {
  const { name, author, key, directory } = person.contact;
  const calls = [];
  const lib = new Library(async (command, params) => {
    if (command === "xidBoxLock") return "ok";
    assert.equal(command, "xidBoxOpen");
    const { address: lockr, signer, boxes } = params;
    assert.equal(lockr, address);
    assert.equal(signer, author);
    assert.ok(boxes.length && boxes.length <= 32);
    calls.push(boxes);
    return boxes.map(box => nativeOpen(person, lockr, signer, box));
  });
  const seed = directory ? cipher.newSeed() : person.seed;
  Object.assign(lib, {
    address, signer: author, activeAuthor: author, xid: name, seed, keyAccess: true, own: person === owner,
    profile: { author, own: true, xid: { name, status: "verified" } },
    directoryKey: directory ? { encryption_key: key, scope_key: seed } : null,
    catalog: { files }
  });
  return { lib, calls };
}

function file(recipients = [owner.contact, ...users], seal = cipher.sealV2) {
  const id = acl.id();
  const size = bytes.length;
  const { envelope, key } = seal({ hub: address, author: owner.contact.author, id, size }, recipients);
  const metadata = { name: "Private.mp3", type: "audio/mpeg" };
  const sealed = encode(cipher.encrypt(envelope, key, -1, Buffer.from(JSON.stringify(metadata))));
  return { entry: { id, size, sealed, envelope }, key, metadata };
}

test("mixed directory and local recipients can open the same file, including streamed reads", async () => {
  const { lib: sender } = session(owner);
  const policy = acl.empty();
  const rule = { id: acl.id(), folder: null, groups: [], people: users.map(user => user.author) };
  policy.files.push(rule);
  const recipients = sender.recipients(acl.pin(policy, users), rule, users);
  const { entry, key, metadata } = file(recipients);
  const { lib, calls } = session(alice, [entry]);
  const { envelope } = entry;
  const original = JSON.stringify(entry);
  assert.throws(() => lib.details(entry), /not shared/);
  assert.throws(() => cipher.recover(envelope, alice.contact.author, alice.seed), /not shared/);
  await lib.prepareKeys([entry, entry, { name: "Public" }]);
  assert.deepEqual(lib.fileKey(entry), key);
  lib.fileKey(entry).fill(0);
  assert.deepEqual(lib.details(entry), metadata);
  assert.equal(JSON.stringify(entry), original);
  assert.ok(!JSON.stringify(lib).includes(encode(key)));
  assert.equal(calls.length, 1);
  const header = ["file-v2", address, entry.id, bytes.length, owner.contact.author];
  assert.deepEqual(calls[0], envelope.boxes.map((box, slot) => ({
    box, context: JSON.stringify(["epix-files/1", "box", header, 3, slot])
  })));
  const request = calls[0].find(item => nativeOpen(alice, address, alice.contact.author, item));
  assert.equal(nativeOpen(alice, legacy, alice.contact.author, request), null);
  assert.equal(nativeOpen(alice, address, bob.contact.author, request), null);
  const swapped = structuredClone(envelope);
  swapped.boxes.reverse();
  [swapped.boxes[0], swapped.boxes[1]] = [swapped.boxes[1], swapped.boxes[0]];
  const wrong = { ...entry, envelope: swapped };
  await lib.prepareKeys([wrong]);
  assert.throws(() => lib.details(wrong), /not shared/);

  const local = session(bob);
  await local.lib.prepareKeys([entry]);
  assert.deepEqual(local.lib.details(entry), metadata);
  assert.equal(local.calls.length, 0);
  sender.directoryKey = { encryption_key: alice.contact.key, scope_key: owner.seed };
  await sender.prepareKeys([entry]);
  assert.deepEqual(sender.details(entry), metadata);

  lib.readChunk = async () => cipher.encrypt(envelope, key, 0, bytes);
  const reader = lib.openReader(entry);
  assert.deepEqual(await reader.read(1, 4), bytes.slice(1));
  assert.deepEqual(await reader.read(0, 2), bytes.slice(0, 2));
  assert.equal(calls.length, 2);
  lib.lock();
  assert.ok(reader.signal.aborted);
  assert.throws(() => lib.fileKey(entry), /Unlock/);
});

test("one file can span native xID batches and retain all slots when granting access", async () => {
  const { bech32 } = require("@scure/base");
  const extras = Array.from({ length: 32 }, (_, i) =>
    person(bech32.encodeFromBytes("epix", Buffer.alloc(20, i + 10)), "member" + i + ".epix", true));
  const initial = [owner.contact, ...extras.map(extra => extra.contact)];
  const { entry, key } = file(initial);
  const { lib, calls } = session();
  await lib.prepareKeys([entry]);
  assert.throws(() => lib.details(entry), /not shared/);
  const updated = { ...entry, envelope: cipher.rewrap(entry.envelope, key, [...initial, alice.contact]) };
  await lib.prepareKeys([updated]);
  assert.deepEqual(calls.map(batch => batch.length), [32, 1, 32, 2]);
  assert.equal(lib.details(updated).name, "Private.mp3");
  const first = session(extras[0]).lib;
  await first.prepareKeys([updated]);
  assert.deepEqual(first.fileKey(updated), key);
  assert.throws(() => session(bob).lib.details(updated), /not shared/);
});

test("batched reads include v1, cache negative results and discard keys on removal or identity changes", async () => {
  const entries = Array.from({ length: 11 }, () => file().entry);
  const first = entries[0];
  entries.push(file(undefined, cipher.seal).entry);
  const privateEntry = file([owner.contact]).entry;
  entries.push(privateEntry);
  const { lib, calls } = session(alice, entries);
  await lib.prepareKeys(entries);
  assert.deepEqual(calls.map(batch => batch.length), [32, 5]);
  for (const entry of entries.slice(0, -1)) assert.equal(lib.details(entry).name, "Private.mp3");
  assert.throws(() => lib.details(privateEntry), /not shared/);
  await lib.prepareKeys(entries);
  assert.equal(calls.length, 2);

  first.envelope.boxes.pop();
  assert.throws(() => lib.details(first), /not shared/);
  await lib.prepareKeys([first]);
  assert.throws(() => lib.details(first), /not shared/);
  lib.directoryKey = { ...lib.directoryKey };
  assert.throws(() => lib.details(entries[1]), /not shared/);
  await lib.prepareKeys([entries[1]]);
  assert.equal(lib.details(entries[1]).name, "Private.mp3");
  lib.clearPreparedKeys();
  assert.throws(() => lib.details(entries[1]), /not shared/);
});

test("group and folder discovery opens only this xID's notices across native batches", async () => {
  const policy = acl.empty();
  for (let i = 0; i < 35; i++) {
    const group = { id: acl.id(), name: "Group " + i, members: [users[i === 34 ? 1 : 0].author] };
    policy.groups.push(group);
    policy.folders.push({ id: acl.id(), name: "Folder " + i, parent: null, people: [], groups: [group.id] });
  }
  const pinned = acl.pin(policy, users);
  const { lib: sender } = session(owner);
  const { memberships } = await sender.groupNotices(pinned, users, async () => {});
  const { boxes } = shares.seal(address, pinned, users);
  const { lib, calls } = session();
  lib.store = { notices: async kind => kind === "groups" ? memberships : boxes };
  await lib.loadGroups();
  await lib.discoverFolders();
  assert.deepEqual(calls.map(batch => batch.length), [32, 3, 32, 3]);
  assert.equal(calls[0][0].context, JSON.stringify(["epix-files/1", "membership-v1"]));
  assert.equal(calls[2][0].context, JSON.stringify(["epix-files/1", "folder-path-v1"]));
  const names = () => memberships.map(box => lib.membershipName(box)).filter(Boolean).sort();
  assert.deepEqual(names(), policy.groups.slice(0, -1).map(group => group.name).sort());
  assert.deepEqual(lib.sharedFolders().map(item => item.name).sort(),
    policy.folders.slice(0, -1).map(folder => folder.name).sort());
  assert.ok(!JSON.stringify(lib).includes("Folder 0"));
  assert.ok(!JSON.stringify(lib).includes("Group 0"));
  await lib.loadGroups();
  await lib.discoverFolders();
  assert.equal(calls.length, 4);

  const local = session(bob);
  local.lib.store = lib.store;
  await local.lib.loadGroups();
  await local.lib.discoverFolders();
  assert.deepEqual(memberships.map(box => local.lib.membershipName(box)).filter(Boolean), ["Group 34"]);
  assert.deepEqual(local.lib.sharedFolders().map(folder => folder.name), ["Folder 34"]);
  assert.equal(local.calls.length, 0);
  lib.directoryKey = { ...lib.directoryKey };
  assert.deepEqual(lib.sharedFolders(), []);
  assert.deepEqual(names(), []);
  lib.store = null;
  await lib.loadGroups();
  assert.equal(names().length, 34);
});

test("directory pin source and name are required even with an identical folder key", async () => {
  const policy = acl.empty();
  policy.folders.push({ id: acl.id(), name: "Photos", parent: null, people: [alice.contact.author], groups: [] });
  const local = { ...alice.contact, directory: false };
  const old = acl.pin(policy, [local]);
  const prior = { policy: old, ...shares.seal(address, old, [local]) };
  const pinned = acl.pin(policy, [alice.contact]);
  assert.throws(() => shares.seal(address, pinned, [local], prior), /pinned key/);
  assert.throws(() => shares.seal(address, pinned, [{ ...alice.contact, name: "other.epix" }], prior), /pinned key/);
  const { boxes } = shares.seal(address, pinned, [alice.contact], prior);
  assert.notDeepEqual(boxes, prior.boxes);
  const { lib } = session();
  lib.store = { boxes };
  await lib.discoverFolders();
  assert.equal(lib.sharedFolders()[0].name, "Photos");
});

test("a lock interrupts pending batches even on immediate unlock with the same xID", async () => {
  const entry = file().entry;
  const { lib, calls } = session();
  const pending = lib.prepareKeys([entry]);
  const { seed, activeAuthor, directoryKey } = lib;
  lib.lock();
  Object.assign(lib, { seed, activeAuthor, directoryKey });
  await assert.rejects(pending, /xID changed/);
  assert.throws(() => lib.fileKey(entry), /not shared/);
  assert.equal(calls.length, 1);
});

test("malformed native replies cannot yield a key, label or private path", async () => {
  const { entry } = file([owner.contact, alice.contact]);
  const { lib } = session();
  const value = encode(new Uint8Array(32));
  for (const reply of [null, {}, [value], [true, null], [value, value], ["!bad!", null], [value + " ", null]]) {
    lib.cmd = async () => reply;
    await assert.rejects(lib.prepareKeys([entry]));
    assert.throws(() => lib.details(entry), /not shared/);
  }
  const notice = cipher.sealMembership(address, alice.contact, "Group");
  lib.catalog.memberships = [notice];
  lib.cmd = async () => [encode(new Uint8Array(181))];
  await assert.rejects(lib.loadGroups(), /group name/);
  assert.equal(lib.membershipName(notice), null);
  lib.store = { boxes: [cipher.sealFolder(address, alice.contact, [{ id: acl.id(), name: "Photos" }])] };
  await assert.rejects(lib.discoverFolders());
  assert.deepEqual(lib.sharedFolders(), []);
});

test("a linked xID can unlock the same remote Lockr again without retaining prior results", async () => {
  const { entry } = file();
  const { lib, calls } = session(alice, [entry]);
  const open = lib.cmd;
  const directoryKey = lib.directoryKey;
  lib.lock();
  lib.identity = { lookup: async () => ({ profiles: [lib.profile] }) };
  lib.cmd = async (command, params) => {
    if (command === "siteInfo") return { address, auth_address: lib.signer, xid_directory: lib.xid };
    if (command === "xidBoxUnlock") return directoryKey;
    return open(command, params);
  };
  const path = [{ id: acl.id(), name: "Albums" }];
  lib.store = { boxes: [cipher.sealFolder(address, alice.contact, path)] };
  const group = cipher.sealMembership(address, alice.contact, "Music");
  lib.catalog.memberships = [group];
  for (let i = 0; i < 2; i++) {
    await lib.unlockDirectory();
    assert.equal(lib.sharedFolders()[0].name, "Albums");
    assert.throws(() => lib.details(entry), /not shared/);
    assert.equal(lib.membershipName(group), null);
    await lib.prepareKeys([entry]);
    await lib.loadGroups();
    assert.equal(lib.details(entry).name, "Private.mp3");
    assert.equal(lib.membershipName(group), "Music");
    lib.lock();
    assert.deepEqual(lib.sharedFolders(), []);
  }
  assert.equal(calls.length, 6);
});
