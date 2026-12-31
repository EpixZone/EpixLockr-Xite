"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const cipher = require("../vendor/crypto.js");
const { legacy, hybrid } = require("./lockrs.cjs");

const author = "epix1" + "q".repeat(38);
const recipient = address => ({ author: address, key: cipher.publicKey(cipher.newSeed()) });

function sample(seal = cipher.sealV2) {
  const owner = recipient(author);
  const id = "ab".repeat(16), size = 4;
  const { envelope, key } = seal({ hub: hybrid, id, author, size }, [owner]);
  return { entry: { id, size, envelope }, key, owner };
}

test("password links carry only a freshly wrapped key and survive v2 grants and moves", async () => {
  const { entry, key, owner } = sample();
  const password = cipher.newSharePassword();
  assert.match(password, /^[A-Za-z0-9_-]{24}$/);
  assert.notEqual(password, cipher.newSharePassword());
  const token = await cipher.sealPasswordLink(entry, key, password);
  assert.match(token, /^v1\.[A-Za-z0-9_-]{118}$/);
  assert.equal(cipher.validPasswordToken(token), true);
  assert.ok(!token.includes(password));
  const other = await cipher.sealPasswordLink(entry, key, password);
  const raw = value => Buffer.from(value.slice(3), "base64url");
  assert.notDeepEqual(raw(token).subarray(0, 16), raw(other).subarray(0, 16));
  assert.ok(!raw(token).includes(key));
  const plain = Uint8Array.of(1, 2, 3, 4);
  const data = cipher.encrypt(entry.envelope, key, 0, plain);
  const readers = [owner, recipient("epix1" + "f".repeat(38))];
  const envelope = cipher.rewrap(entry.envelope, key, readers);
  const moved = { ...entry, envelope, sealed: "changed metadata" };
  const opened = await cipher.openPasswordLink(moved, token, password);
  assert.deepEqual(opened, key);
  assert.deepEqual(cipher.decrypt(envelope, opened, 0, data), plain);
});

test("a legacy file also opens by password, but changing password or token fails", async () => {
  const { entry, key } = sample(cipher.seal);
  const password = "  " + cipher.newSharePassword() + " 🗝  ";
  const token = await cipher.sealPasswordLink(entry, key, password);
  assert.deepEqual(await cipher.openPasswordLink(entry, token, password), key);
  await assert.rejects(cipher.openPasswordLink(entry, token, password.trim()), /password/);
  const raw = Buffer.from(token.slice(3), "base64url");
  raw[raw.length - 1] ^= 1;
  await assert.rejects(cipher.openPasswordLink(entry, "v1." + raw.toString("base64url"), password), /password/);
});

test("a valid password cannot move the key across a Lockr, file, author or rotation", async () => {
  const { entry, key } = sample();
  const password = cipher.newSharePassword();
  const token = await cipher.sealPasswordLink(entry, key, password);
  const id = "cd".repeat(16);
  for (const edit of [{ hub: legacy }, { id }, { author: "epix1" + "w".repeat(38) }, { size: 8 }]) {
    const envelope = { ...entry.envelope, ...edit };
    const changed = { ...entry, id: envelope.id, size: envelope.size, envelope };
    await assert.rejects(cipher.openPasswordLink(changed, token, password), /outdated link/);
  }
  await assert.rejects(cipher.openPasswordLink({ ...entry, object: id }, token, password), /outdated link/);
});

test("link parsing rejects padded, noncanonical, wrong-version and oversized inputs", async () => {
  const { entry } = sample();
  const token = "v1." + "A".repeat(118);
  assert.equal(cipher.validPasswordToken(token), true);
  for (const invalid of [
    null, {}, [token], "", token.slice(1), "v2." + token.slice(3), token + "=",
    token.slice(0, -1) + "B", token.slice(0, -1) + "/", token + "\n", token.repeat(100)
  ]) {
    assert.equal(cipher.validPasswordToken(invalid), false);
    await assert.rejects(cipher.openPasswordLink(entry, invalid, cipher.newSharePassword()), /Invalid password link/);
  }
});

test("invalid passwords, mismatched catalog fields and wrong key sizes fail before wrapping", async () => {
  const { entry, key } = sample();
  for (const invalid of [
    undefined, [], "", "  abcdefghijklm  ", "🌳".repeat(7), "a".repeat(257),
    "a".repeat(14) + "\ud800", "a".repeat(14) + "\n", "a".repeat(14) + "\0"
  ]) {
    await assert.rejects(cipher.sealPasswordLink(entry, key, invalid), /14 to 256/);
  }
  const password = cipher.newSharePassword();
  for (const edit of [{ id: "ab" }, { size: 99 }, { object: "../other" }, { envelope: null }]) {
    await assert.rejects(cipher.sealPasswordLink({ ...entry, ...edit }, key, password));
  }
  await assert.rejects(cipher.sealPasswordLink(entry, key.subarray(1), password), /Invalid file key/);
});
