"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const cipher = require("../vendor/crypto.js");
const { legacy, hybrid } = require("./lockrs.cjs");

const alice = "epix1qgpqyqszqgpqyqszqgpqyqszqgpqyqszkufwp3";
const bob = "epix1qvpsxqcrqvpsxqcrqvpsxqcrqvpsxqcrhvg0ts";
const entry = (i, name) => ({ id: i.toString(16).padStart(32, "0"), name });
const path = [entry(1, "Family archive"), entry(2, "Été ⛱️")];

function recipient() {
  const seed = cipher.newSeed();
  return { seed, contact: { author: alice, key: cipher.publicKey(seed) } };
}

test("folder notices encode one to eight private levels on legacy and hybrid Lockrs", () => {
  const { seed, contact } = recipient();
  const longest = Array.from({ length: 8 }, (_, i) => entry(i, "東".repeat(60)));
  for (const lockr of [legacy, hybrid]) {
    for (const route of [[entry(0, "A")], path, longest, [entry(0, "🔒".repeat(30))]]) {
      const box = cipher.sealFolder(lockr, contact, route);
      assert.equal(cipher.validateFolder(box), true);
      assert.deepEqual(cipher.openFolder(lockr, alice, seed, box), route);
    }
  }
});

test("each path is sealed independently and bound to its signer, key and Lockr", () => {
  const { seed, contact } = recipient();
  const box = cipher.sealFolder(hybrid, contact, path);
  assert.notEqual(box, cipher.sealFolder(hybrid, contact, path));
  const bytes = Buffer.from(box, "base64");
  for (const value of [hybrid, alice, path[0].name, path[1].id, Buffer.from(contact.key, "base64")]) {
    assert.equal(bytes.includes(value), false);
  }
  assert.equal(cipher.openFolder(legacy, alice, seed, box), null);
  assert.equal(cipher.openFolder(hybrid, bob, seed, box), null);
  assert.equal(cipher.openFolder(hybrid, alice, cipher.newSeed(), box), null);
  for (const position of [0, 1088, 1120, 1144, bytes.length - 1]) {
    const changed = Buffer.from(bytes);
    changed[position] ^= 1;
    assert.equal(cipher.openFolder(hybrid, alice, seed, changed.toString("base64")), null);
  }
});

test("folder and membership notices cannot substitute for each other even at the same length", () => {
  const { seed, contact } = recipient();
  const sameSize = [entry(1, "F".repeat(38)), entry(2, "G".repeat(38))];
  const box = cipher.sealFolder(legacy, contact, sameSize);
  const group = cipher.sealMembership(legacy, contact, "Family");
  assert.equal(box.length, group.length);
  assert.equal(cipher.openFolder(legacy, alice, seed, group), null);
  assert.equal(cipher.openMembership(legacy, alice, seed, box), null);
});

test("folder path notices reject malformed, cyclic, unsafe and overlong paths", () => {
  const { contact } = recipient();
  for (const invalid of [
    null, {}, [], [null], [path[0], path[0]], [{ ...path[0], people: [bob] }],
    [{ name: "Missing ID" }], [{ ...path[0], id: "A".repeat(32) }], [{ ...path[0], id: [path[0].id] }],
    Array.from({ length: 9 }, (_, i) => entry(i, "Part"))
  ]) assert.throws(() => cipher.sealFolder(hybrid, contact, invalid));
  for (const name of ["", "  ", ".", " .. ", "a/b", "a\\b", "a\nb", "\ud800", "\u2066x", "x".repeat(61)]) {
    assert.throws(() => cipher.sealFolder(hybrid, contact, [entry(1, name)]), /folder name/);
  }
  assert.throws(() => cipher.sealFolder("alias.epix", contact, path));
  assert.throws(() => cipher.sealFolder(hybrid, { ...contact, author: hybrid }, path));
  assert.throws(() => cipher.sealFolder(hybrid, { ...contact, key: "invalid" }, path));
});

test("folder notice validation bounds and checks canonical base64 before decryption", () => {
  const { seed, contact } = recipient();
  const box = cipher.sealFolder(legacy, contact, path);
  for (const value of [null, [], "", "!" + box.slice(1), box + "\n",
    Buffer.alloc(1120 + 40 + 53).toString("base64"), Buffer.alloc(1120 + 40 + 2049).toString("base64")]) {
    assert.throws(() => cipher.validateFolder(value));
    assert.equal(cipher.openFolder(legacy, alice, seed, value), null);
  }
});
