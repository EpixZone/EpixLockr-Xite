"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { File } = require("node:buffer");
const { Library, KEY_ROOM } = require("../library.js");
const identity = require("../identity.js");
const acl = require("../access.js");
const cipher = require("../vendor/crypto.js");
const { legacy: address } = require("./lockrs.cjs");
const { indexed, pages, ...template } = require("../data-default/catalog.json");

const owner = "epix1qyqszqgpqyqszqgpqyqszqgpqyqszqgp8c0t28";
const reader = "epix1qgpqyqszqgpqyqszqgpqyqszqgpqyqszkufwp3";
const second = "epix1qvpsxqcrqvpsxqcrqvpsxqcrqvpsxqcrhvg0ts";
const name = "alice.epix";
const key = cipher.publicKey(cipher.newSeed());
const other = cipher.publicKey(cipher.newSeed());
const group = "12".repeat(16);
const folder = "34".repeat(16);
const note = new File(["private"], "notes.txt", { type: "text/plain" });
const rawPath = "data/catalog.json";

function declaration(text) {
  const bytes = Buffer.from(text);
  return { size: bytes.length, sha512: cipher.sha512(bytes) };
}

function fixture() {
  const seed = cipher.newSeed();
  const site = { content: { address }, settings: { own: true }, privatekey: true,
    xid_directory: "owner.epix", auth_address: owner, cert_user_id: "owner@xid.epix" };
  const node = {
    site, raw: JSON.stringify(template), requests: [], active: [reader], local: [],
    reply: { name, identities: [{ address: reader, encryption_key: key }] }
  };
  function userFile(path) {
    if (!node.local.length || !path.startsWith("data/users/" + name + "/")) return null;
    const messages = node.local.map((text, i) => ({ author: reader, room: KEY_ROOM, text,
      id: String(i).padStart(64, "0"), sent_at: 100, signature: "A".repeat(87) + "=" }));
    const raw = JSON.stringify({ version: 1, lockr: address, xid: name, messages });
    if (path.endsWith("/data.json")) return raw;
    return JSON.stringify({ address, inner_path: path, cert_auth_type: "xid", cert_user_id: "alice@xid.epix",
      files: { "data.json": declaration(raw) } });
  }
  node.cmd = async (command, args) => {
    const path = args?.inner_path ?? args?.[0];
    switch (command) {
      case "siteInfo": return { ...site };
      case "dirList": return node.local.length ? [{ name, is_dir: true }] : [];
      case "fileGet":
        if (path === rawPath) return node.raw;
        if (path !== "content.json") return userFile(path);
        return JSON.stringify({ address, files: { [rawPath]: declaration(node.raw) } });
      case "fileRules": {
        const user = path.split("/")[2];
        return { user_address: user, signers: [user], cert_signers: { "xid.epix": ["chain"] } };
      }
      case "xidResolveName": {
        const ids = path === name ? [reader, second] : [owner];
        return { name: path.split(".")[0], tld: "epix", identities: ids.map(address =>
          ({ address, active: address === owner || node.active.includes(address), revoked_at: 0, revoked_at_time: 0 })) };
      }
      case "xidKeyLookup":
        node.requests.push(args);
        if (!node.reply) throw new Error("Unknown command");
        return node.reply;
      case "ecdsaVerify": return true;
      case "userGetSettings": return {};
      case "fileWrite":
        if (path === rawPath) node.raw = Buffer.from(args[1], "base64").toString();
        return "ok";
      case "siteSign":
      case "sitePublish": return "ok";
      default: throw new Error("Unexpected command " + command);
    }
  };
  node.client = async (unlocked = true) => {
    const app = new Library(node.cmd);
    await app.refresh();
    if (unlocked) {
      app.seed = seed;
      app.activeAuthor = owner;
      await app.restoreDirectoryContacts();
    }
    return app;
  };
  return node;
}

function grant(app) {
  const next = app.policy();
  next.groups.push({ id: group, name: "Class", members: [reader] });
  next.folders.push({ id: folder, name: "Photos", parent: null, groups: [group], people: [] });
  return app.previewAccess(next);
}

test("the directory fills missing Lockr announcements for each active linked signer", async () => {
  const node = fixture();
  node.active.push(second);
  node.reply.identities.push({ address: second, encryption_key: other });
  const app = await node.client();
  assert.deepEqual(node.requests, []);
  const users = await app.lookupXid(name);
  assert.deepEqual(node.requests, [{ name }]);
  assert.deepEqual(users.map(user => user.author), [reader, second]);
  assert.ok(users.every(user => user.name === name && user.directory && user.display_name === name + " (verified)"));
  const policy = grant(app).policy;
  assert.deepEqual(policy.directory, { [reader]: name });
  assert.deepEqual(policy.pins, { [reader]: cipher.fingerprint(key) });
  const fresh = await app.freshContacts(policy);
  assert.deepEqual(fresh, [users[0]]);
  assert.deepEqual(app.recipients(policy, policy.folders[0], fresh).slice(1), [{ author: reader, key, directory: true }]);
});

test("an owner's encrypted policy restores the reader after restart and rechecks inherited uploads", async () => {
  const node = fixture();
  const app = await node.client();
  await app.lookupXid(name);
  await app.applyAccess(grant(app));
  for (const secret of [name, reader, "Class", key, cipher.fingerprint(key)]) assert.ok(!node.raw.includes(secret));
  node.requests.length = 0;
  const locked = await node.client(false);
  assert.deepEqual(locked.contacts, []);
  assert.deepEqual(node.requests, []);
  const restored = await node.client();
  assert.deepEqual(node.requests, [{ name }]);
  assert.equal(restored.contacts[0].author, reader);
  await restored.upload(note, [], () => {}, { folder });
  assert.equal(restored.catalog.files[0].envelope.boxes.length, 2);
  assert.deepEqual(restored.policy().directory, { [reader]: name });
  node.active = [];
  await assert.rejects(restored.upload(note, [], () => {}, { folder }), /Missing or changed/);
  await restored.refresh();
  assert.deepEqual(restored.contacts, []);
});

test("legacy keys retain priority even on older nodes and conflicting announcements do not fall back", async () => {
  const node = fixture();
  node.local = [other];
  node.reply = null;
  const app = await node.client();
  const [user] = await app.lookupXid(name);
  assert.equal(user.key, other);
  assert.equal(user.directory, undefined);
  assert.deepEqual(node.requests, []);
  await app.applyAccess(grant(app));
  assert.equal(app.policy().directory, undefined);
  node.local = [];
  node.reply = { name, identities: [{ address: reader, encryption_key: key }] };
  await assert.rejects(app.lookupXid(name), /No verified file key/);
  await assert.rejects(app.upload(note, [], () => {}, { folder }), /Missing or changed/);
  node.local = [other, key];
  const conflict = fixture();
  conflict.local = node.local;
  await assert.rejects((await conflict.client()).lookupXid(name), /No verified file key/);
  assert.deepEqual(conflict.requests, []);
});

test("a directory pin survives later local announcements and unavailable readers can be removed", async () => {
  const node = fixture();
  const app = await node.client();
  await app.lookupXid(name);
  const plan = grant(app);
  node.reply.identities[0].encryption_key = other;
  await assert.rejects(app.applyAccess(plan), /no verified file key/);
  node.reply.identities[0].encryption_key = key;
  await app.applyAccess(plan);
  node.local = [other];
  await app.refresh();
  assert.deepEqual(app.contacts.map(user => user.key), [key]);
  assert.equal((await app.lookupXid(name))[0].directory, true);
  node.reply = null;
  await app.refresh();
  assert.deepEqual(app.contacts, []);
  const next = app.policy();
  next.groups[0].members = [];
  await app.applyAccess(app.previewAccess(next));
  assert.equal(app.policy().directory, undefined);
  assert.deepEqual(app.policy().pins, {});
});

test("controller edits and equal fingerprints cannot substitute a key source or xID name", async () => {
  const node = fixture();
  const app = await node.client();
  const [user] = await app.lookupXid(name);
  const before = grant(app).policy;
  for (const replacement of [{ ...user, directory: false }, { ...user, name: "mallory.epix" }]) {
    assert.throws(() => acl.pin(before, [replacement]), /key changed/);
  }
  for (const directory of [null, { [reader]: "../alice.epix" }, { [second]: name }]) {
    assert.throws(() => acl.validate({ ...before, directory }, owner));
  }
  const edit = { ...before, directory: { [reader]: "mallory.epix" } };
  assert.deepEqual(app.pinEdits(before, edit, []).directory, before.directory);
  assert.deepEqual(app.pinEdits(acl.empty(), edit, [user]).directory, before.directory);
});

test("invalid directory replies, duplicate signers and revoked signers fail closed", async () => {
  const node = fixture();
  const entry = node.reply.identities[0];
  for (const reply of [null, {}, { name: "wrong.epix", identities: [entry] }, { name, identities: [entry, entry] },
    { name, identities: [{ ...entry, encryption_key: "bad" }] }, { name, identities: [entry, { ...entry, address: second }] },
    { name, identities: [entry], error: "untrusted" }]) {
    node.reply = reply;
    await assert.rejects(identity.directory(node.cmd, name));
  }
  node.reply = { name, identities: [entry] };
  node.active = [];
  await assert.rejects(identity.directory(node.cmd, name));
});

test("a selection change during directory lookup cannot populate the next owner's contacts", async () => {
  const node = fixture();
  const app = await node.client();
  const cmd = app.cmd;
  app.cmd = async (command, args) => {
    const reply = await cmd(command, args);
    if (command === "xidKeyLookup") node.site.auth_address = second;
    return reply;
  };
  await assert.rejects(app.lookupXid(name), /changed/);
  assert.deepEqual(app.contacts, []);
  assert.equal(app.seed, null);
});
