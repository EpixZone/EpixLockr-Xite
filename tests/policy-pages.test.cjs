"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const acl = require("../access.js");
const storage = require("../folder-store.js");
const cipher = require("../vendor/crypto.js");
const template = require("../data-default/catalog.json");
const scope = "owner on first Lockr";
const seed = cipher.newSeed();
const ownerFile = "data/permissions/owner.json";
const token = n => n.toString(16).padStart(32, "0");

function policy(count) {
  const folders = Array.from({ length: Math.ceil(count / 2000) }, (_, i) => ({
    id: token(i + 2), parent: null, name: "Private " + i, people: [], groups: [token(1)]
  }));
  return {
    ...acl.empty(), groups: [{ id: token(1), name: "Team", members: [] }], folders,
    files: Array.from({ length: count }, (_, i) => ({
      id: token(100 + i), folder: folders[Math.floor(i / 2000)].id, people: [], groups: []
    }))
  };
}

function disk(directory, docs) {
  const declarations = {};
  for (const [path, raw] of docs) {
    const bytes = Buffer.from(raw);
    declarations[path] = { size: bytes.length, sha512: cipher.sha512(bytes) };
    assert.match(path, new RegExp(require("../content.json").optional));
  }
  return new storage.Store(async (command, params) => {
    assert.equal(command, "fileGet");
    assert.equal(params.required, false);
    return docs.get(params.inner_path);
  }, directory, declarations);
}

test("the owner opens every encrypted rule and group edits reuse unchanged file pages", async () => {
  const data = policy(5200);
  const access = storage.sealPolicy(seed, scope, data);
  assert.equal(access.v, 2);
  assert.ok(access.pages.length > 3);
  const store = new storage.Store(null, template, {});
  const { directory, docs } = store.prepare({ ...template, access });
  assert.deepEqual(directory.pages, []);
  assert.equal(docs.size, access.pages.length + 1);
  for (const [path, raw] of docs) {
    // A short name can occur by chance in random base64. Check the wire
    // schema and complete JSON values instead of arbitrary substrings.
    const box = JSON.parse(raw);
    const fields = path === ownerFile ? ["count", "header", "version"] : ["data", "v"];
    assert.deepEqual(Object.keys(box).sort(), fields);
    for (const value of [data.groups[0].name, data.folders[0].name, data.files[0].id]) {
      assert.ok(!raw.includes(JSON.stringify(value)));
    }
    assert.ok(Buffer.byteLength(raw) < 700 * 1024);
  }
  const restored = await disk(directory, docs).openOwner();
  assert.deepEqual(storage.openPolicy(seed, scope, restored.access), data);
  data.groups[0].name = "Team update";
  const next = storage.sealPolicy(seed, scope, data, restored.access);
  assert.notDeepEqual(next.pages[0], access.pages[0]);
  assert.deepEqual(next.pages.slice(1), access.pages.slice(1));
  assert.deepEqual(storage.openPolicy(seed, scope, next), data);
  const small = storage.sealPolicy(seed, scope, policy(5), next);
  assert.equal(small.v, 1);
  assert.deepEqual(storage.openPolicy(seed, scope, small), policy(5));
});

test("private pages reject corruption, wrong scope, stale pages, reordering and truncation", async () => {
  const data = policy(5000);
  const old = storage.sealPolicy(seed, scope, data);
  data.files[0].folder = data.folders[1].id;
  const current = storage.sealPolicy(seed, scope, data, old);
  const fail = pages => assert.throws(() => storage.openPolicy(seed, scope, { ...current, pages }));
  fail(current.pages.slice(1));
  fail([...current.pages].reverse());
  fail([current.pages[0], ...old.pages.slice(1)]);
  assert.throws(() => storage.openPolicy(cipher.newSeed(), scope, current));
  assert.throws(() => storage.openPolicy(seed, "second Lockr", current));
  const { directory, docs } = new storage.Store(null, template, {}).prepare({ ...template, access: current });
  const copy = disk(directory, docs);
  const path = [...docs.keys()].find(key => key !== ownerFile);
  docs.set(path, docs.get(path).replace(/"v":1/, '"v":2'));
  await assert.rejects(copy.openOwner(), /folder changed/);
  docs.delete(path);
  await assert.rejects(disk(directory, docs).openOwner(), /Invalid folder/);
  docs.set(ownerFile, JSON.stringify({ ...JSON.parse(docs.get(ownerFile)), count: 513 }));
  await assert.rejects(disk(directory, docs).openOwner(), /Invalid folder/);
});

test("large encrypted policies authenticate branch pages and reuse unaffected subtrees", async () => {
  const data = policy(132000);
  const first = storage.sealPolicy(seed, scope, data);
  assert.equal(first.v, 3);
  const store = new storage.Store(null, template, {});
  const { directory, docs } = store.prepare({ ...template, access: first });
  const [branches] = first.branches;
  assert.ok(branches.length > 1);
  assert.equal(docs.size, first.pages.length + branches.length + 1);
  assert.deepEqual(directory.pages, []);
  for (const [path, raw] of docs) {
    const fields = path === ownerFile ? ["count", "header", "version"] : ["data", "v"];
    assert.deepEqual(Object.keys(JSON.parse(raw)).sort(), fields);
    assert.ok(Buffer.byteLength(raw) < 700 * 1024);
  }
  const { access } = await disk(directory, docs).openOwner();
  assert.deepEqual(storage.openPolicy(seed, scope, access), data);
  data.groups[0].name = "Changed";
  const next = storage.sealPolicy(seed, scope, data, access);
  assert.notDeepEqual(next.branches[0][0], branches[0]);
  assert.deepEqual(next.branches[0].slice(1), branches.slice(1));
  const open = change => storage.openPolicy(seed, scope, { ...next, ...change });
  assert.throws(() => open({ branches: [] }), /Invalid folder/);
  assert.throws(() => open({ branches: first.branches }), /private access index changed/);
  assert.throws(() => open({ pages: first.pages }), /private access index changed/);
  assert.throws(() => open({ pages: next.pages.slice(0, -1) }));
  assert.throws(() => open({ v: 2, branches: undefined }));
  assert.deepEqual(open({}), data);
});

test("metadata with multi-byte labels round trips even when the last page is full", () => {
  const data = policy(0);
  const width = 128 * 1024;
  data.folders = Array.from({ length: 2100 }, (_, i) => ({
    id: token(i + 2), name: "⭐".repeat(55), people: [], groups: [], parent: null
  }));
  const { files, ...labels } = data;
  const extra = width - JSON.stringify(labels).length % width;
  const slots = Array(Math.floor((extra - 10) / 2)).fill(0);
  if (JSON.stringify({ ...labels, slots }).length % width) slots[0] = 10;
  assert.equal(JSON.stringify({ ...labels, slots }).length % width, 0);
  data.slots = slots;
  const sealed = storage.sealPolicy(seed, scope, data);
  assert.equal(sealed.v, 2);
  assert.deepEqual(storage.openPolicy(seed, scope, sealed), data);
});

test("large rotation cleanup is recoverable after restart and disappears on commit", async () => {
  const retired = Array.from({ length: 201000 }, (_, i) =>
    ({ id: token(i), count: 1, publicFile: "data/public/objects/00/" + token(i) + ".bin" }));
  const store = new storage.Store(null, template, {});
  const { directory, docs } = store.prepare({ ...template, retired });
  assert.ok(JSON.stringify(directory).length < 1024);
  assert.ok(directory.cleanupPages > Math.ceil(200000 / 512));
  assert.equal(directory.retired, undefined);
  const truncated = { ...directory, cleanupPages: directory.cleanupPages + 1 };
  await assert.rejects(disk(truncated, docs).openOwner(), /Invalid folder/);
  const reopened = disk(directory, docs);
  const restored = await reopened.openOwner();
  assert.deepEqual(restored.retired, retired);
  delete restored.retired;
  const clean = reopened.prepare(restored);
  assert.equal(clean.directory.cleanupPages, undefined);
  await reopened.commit(clean, assert.fail, async () => {});
  assert.deepEqual(new Set(reopened.obsolete), new Set(docs.keys()));
});
