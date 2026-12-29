"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const cipher = require("../vendor/crypto.js");
const { legacy, hybrid } = require("./lockrs.cjs");

const alice = "epix1qgpqyqszqgpqyqszqgpqyqszqgpqyqszkufwp3";
const bob = "epix1qvpsxqcrqvpsxqcrqvpsxqcrqvpsxqcrhvg0ts";

function recipient(author = alice) {
  const seed = cipher.newSeed();
  return { seed, contact: { author, key: cipher.publicKey(seed) } };
}

test("membership notices hide the name length on both Lockr address formats", () => {
  const { seed, contact } = recipient();
  const names = ["A", "Équipe 42", "東".repeat(60), "🔐".repeat(30), "תמונות", "\ufeffArchive"];
  assert.equal(cipher.MEMBERSHIP_SIZE, 1788);
  for (const lockr of [legacy, hybrid]) {
    for (const name of names) {
      const notice = cipher.sealMembership(lockr, contact, name);
      assert.equal(notice.length, cipher.MEMBERSHIP_SIZE);
      assert.equal(cipher.validateMembership(notice), true);
      assert.equal(cipher.openMembership(lockr, alice, seed, notice), name);
    }
  }
});

test("each notice is independent and only opens for its Lockr, signer and key", () => {
  const { seed, contact } = recipient();
  const name = "Garden volunteers";
  const notice = cipher.sealMembership(hybrid, contact, name);
  const next = cipher.sealMembership(hybrid, contact, name);
  assert.notEqual(next, notice);
  const raw = Buffer.from(notice, "base64");
  const again = Buffer.from(next, "base64");
  assert.notDeepEqual(raw.subarray(0, 1120), again.subarray(0, 1120));
  assert.notDeepEqual(raw.subarray(1120, 1144), again.subarray(1120, 1144));
  for (const value of [alice, hybrid, name, Buffer.from(contact.key, "base64"), Buffer.from(seed, "base64")]) {
    assert.equal(raw.includes(value), false);
  }
  assert.equal(cipher.openMembership(hybrid, alice, seed, notice), name);
  assert.equal(cipher.openMembership(legacy, alice, seed, notice), null);
  assert.equal(cipher.openMembership(hybrid, bob, seed, notice), null);
  assert.equal(cipher.openMembership(hybrid, alice, cipher.newSeed(), notice), null);
  assert.equal(cipher.openMembership(hybrid, alice, "invalid", notice), null);
});

test("changing the encapsulation, nonce, encrypted name, padding or tag invalidates a notice", () => {
  const { seed, contact } = recipient();
  const notice = cipher.sealMembership(legacy, contact, "Team");
  const bytes = Buffer.from(notice, "base64");
  for (const index of [0, 1088, 1120, 1144, 1145, bytes.length - 17, bytes.length - 1]) {
    const altered = Buffer.from(bytes);
    altered[index] ^= 1;
    assert.equal(cipher.openMembership(legacy, alice, seed, altered.toString("base64")), null);
  }
});

test("membership parsing requires canonical base64 of the exact encoded size", () => {
  const { seed, contact } = recipient();
  const notice = cipher.sealMembership(hybrid, contact, "Team");
  const shorter = Buffer.from(notice, "base64").subarray(1).toString("base64");
  assert.equal(shorter.length, notice.length);
  for (const value of [
    undefined, null, {}, "", shorter, notice.slice(1), notice + "=", " " + notice,
    "!" + notice.slice(1), notice.slice(0, -2) + "=="
  ]) {
    assert.throws(() => cipher.validateMembership(value));
    assert.equal(cipher.openMembership(hybrid, alice, seed, value), null);
  }
});

test("sealing requires canonical addresses, a valid public key and a safe group name", () => {
  const { contact } = recipient();
  for (const name of [
    null, 42, "", "   ", ".", " .. ", "a/b", "a\\b", "\ud800", "x\udfff",
    "a\u0000b", "a\nb", "a\u007fb", "a\u202eb", "a\u2066b", "a".repeat(61), "🔐".repeat(31)
  ]) {
    assert.throws(() => cipher.sealMembership(hybrid, contact, name), /group name/);
  }
  for (const lockr of ["alias.epix", hybrid.toUpperCase(), legacy.slice(0, -1) + "q"]) {
    assert.throws(() => cipher.sealMembership(lockr, contact, "Team"));
  }
  for (const author of ["alice.epix", alice.slice(0, -1) + "q", hybrid]) {
    assert.throws(() => cipher.sealMembership(hybrid, { ...contact, author }, "Team"));
  }
  for (const key of [null, "bad", contact.key + " ", Buffer.alloc(1216).toString("base64")]) {
    assert.throws(() => cipher.sealMembership(hybrid, { ...contact, key }, "Team"));
  }
});
