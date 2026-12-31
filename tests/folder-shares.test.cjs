"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const acl = require("../access.js");
const cipher = require("../vendor/crypto.js");
const shares = require("../folder-shares.js");
const { legacy, hybrid: address } = require("./lockrs.cjs");

function reader(author) {
  const seed = cipher.newSeed();
  const key = cipher.publicKey(seed);
  return { seed, author, key, fingerprint: cipher.fingerprint(key) };
}

const alice = reader("epix1qgpqyqszqgpqyqszqgpqyqszqgpqyqszkufwp3");
const bob = reader("epix1qvpsxqcrqvpsxqcrqvpsxqcrqvpsxqcrhvg0ts");
const carol = reader("epix1qyqszqgpqyqszqgpqyqszqgpqyqszqgp8c0t28");
const contacts = [alice, bob, carol].map(({ author, key, fingerprint }) => ({ author, key, fingerprint }));
const root = { id: acl.id(), name: "Club", parent: null };
const library = { id: acl.id(), name: "Books", parent: root.id };
const drafts = { id: acl.id(), name: "Drafts", parent: library.id };
const folder = (node, people = [], groups = []) => ({ ...node, people, groups });
const file = (folder, people = [], groups = []) => ({ id: acl.id(), folder, people, groups });
const open = (person, boxes) => shares.open(address, person.author, person.seed, boxes);

function setup() {
  const group = { id: acl.id(), name: "Members", members: [alice.author] };
  const policy = acl.empty();
  policy.groups.push(group);
  policy.folders.push(folder(library), folder(root, [], [group.id]), folder(drafts));
  policy.files.push(file(library.id, [bob.author]), file(library.id, [bob.author]), file(null, [carol.author]));
  return acl.pin(policy, contacts);
}

test("one notice per signer and folder covers inherited, direct and overlapping grants", () => {
  const policy = setup();
  policy.files[0].groups.push(policy.groups[0].id);
  const { boxes, slots } = shares.seal(address, policy, contacts, null);
  assert.equal(boxes.length, 4);
  assert.deepEqual([...slots].sort(), [0, 1, 2, 3]);
  assert.deepEqual(open(alice, boxes), [root, library, drafts]);
  assert.deepEqual(open(bob, boxes), [root, library]);
  assert.deepEqual(open(carol, boxes), []);
  assert.deepEqual(shares.open(legacy, alice.author, alice.seed, boxes), []);
  for (const box of boxes) {
    assert.equal(cipher.validateFolder(box), true);
    const data = Buffer.from(box, "base64");
    for (const secret of [alice.author, bob.author, library.id, drafts.name]) {
      assert.equal(data.includes(secret), false);
    }
  }
});

test("a file group exposes its path but no sibling paths or root notice", () => {
  const policy = setup();
  policy.folders = [folder(root), folder(library), folder(drafts)];
  policy.files = [file(library.id, [], [policy.groups[0].id]), file(null, [bob.author])];
  const { boxes } = shares.seal(address, acl.pin(policy, []), contacts);
  assert.equal(boxes.length, 1);
  assert.deepEqual(open(alice, boxes), [root, library]);
  assert.deepEqual(open(bob, boxes), []);
  assert.deepEqual(shares.seal(address, acl.empty(), []), { boxes: [], slots: [] });
});

test("unavailable signers retain unchanged paths and lose a notice only on their last grant", () => {
  const policy = setup();
  const prior = { policy, ...shares.seal(address, policy, contacts) };
  const next = structuredClone(policy);
  next.folders.reverse();
  next.files.shift();
  next.groups[0].name = "Renamed";
  const reused = shares.seal(address, next, [], prior);
  assert.deepEqual(reused.boxes, prior.boxes);
  assert.deepEqual(open(bob, reused.boxes), [root, library]);

  const removed = structuredClone(next);
  removed.files.shift();
  const final = shares.seal(address, acl.pin(removed, []), [], { policy: next, ...reused });
  assert.equal(final.boxes.length, 3);
  assert.ok(final.boxes.every(box => prior.boxes.includes(box)));
  assert.deepEqual(open(bob, final.boxes), []);
  assert.deepEqual(open(alice, final.boxes), [root, library, drafts]);
});

test("changed paths and replacement keys require fresh contacts matching the pins", () => {
  const policy = setup();
  const prior = { policy, ...shares.seal(address, policy, contacts) };
  const next = structuredClone(policy);
  next.folders[1].name = "Workshop";
  assert.throws(() => shares.seal(address, next, [], prior), /pinned key/);
  const renamed = shares.seal(address, next, contacts, prior);
  assert.ok(renamed.boxes.every(box => !prior.boxes.includes(box)));
  assert.deepEqual(open(bob, renamed.boxes), [{ ...root, name: "Workshop" }, library]);

  const newBob = reader(bob.author);
  const rekeyed = structuredClone(policy);
  rekeyed.pins[bob.author] = newBob.fingerprint;
  assert.throws(() => shares.seal(address, rekeyed, contacts, prior), /pinned key/);
  const forged = { ...bob, fingerprint: newBob.fingerprint };
  assert.throws(() => shares.seal(address, rekeyed, [forged], prior), /pinned key/);
  const rotated = shares.seal(address, rekeyed, [newBob], prior);
  assert.equal(rotated.boxes.filter(box => prior.boxes.includes(box)).length, 3);
  assert.deepEqual(open(bob, rotated.boxes), []);
  assert.deepEqual(open(newBob, rotated.boxes), [root, library]);
});

test("an invalid slot map cannot associate ciphertexts with the wrong grants", () => {
  const policy = setup();
  const prior = { policy, ...shares.seal(address, policy, contacts) };
  for (const slots of [[0], [0, 1, 1, 3], [0, 1, 2, 4], [0, 1, 2, 0.5], [-1, 0, 1, 2]]) {
    assert.throws(() => shares.seal(address, policy, [], { ...prior, slots }));
  }
  assert.throws(() => shares.seal(address, policy, contacts, { ...prior, boxes: prior.boxes.map(() => prior.boxes[0]) }));
  assert.throws(() => shares.seal(address, policy, contacts, { ...prior, boxes: ["bad", ...prior.boxes.slice(1)] }));
});

test("discovery ignores unauthenticated data and rejects contradictory folder trees", () => {
  const box = name => cipher.sealFolder(address, alice, [{ id: root.id, name }]);
  const first = box(root.name);
  assert.deepEqual(open(alice, [null, first, "bad", first]), [root]);
  assert.throws(() => open(alice, [first, box("Different")]), /Conflicting/);
  assert.throws(() => open(alice, new Array(4097)));
});

test("a large policy exceeding the notice budget fails before encryption", () => {
  const policy = acl.empty();
  policy.folders = Array.from({ length: 4097 }, (_, index) =>
    folder({ id: acl.id(), name: "Folder " + index, parent: null }, [alice.author]));
  assert.throws(() => shares.seal(address, acl.pin(policy, contacts), []), /Too many private folder shares/);
});
