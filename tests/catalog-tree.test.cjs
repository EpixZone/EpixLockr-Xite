"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const tree = require("../catalog-tree.js");
const cipher = require("../vendor/crypto.js");
const folder = i => "data/folders/" + i.toString(16).padStart(32, "0") + ".json";
const owner = "data/permissions/owner.json";
const root = /^pages\/lockr-[0-9a-f]\.json$/;
const limit = 512 * 1024;

function describe(raw) {
  const bytes = Buffer.from(raw);
  return {
    b3: cipher.blake3(bytes),
    sha512: createHash("sha512").update(bytes).digest("hex").slice(0, 64),
    size: bytes.length
  };
}

function folders(count) {
  return new Map(Array.from({ length: count }, (_, i) => [folder(i), JSON.stringify({ files: [i] })]));
}

function disk(docs) {
  const declarations = {};
  const reads = [];
  for (const [name, raw] of docs) {
    if (root.test(name) || name === owner) declarations[name] = describe(raw);
  }
  async function readRaw(name, info) {
    const raw = docs.get(name);
    assert.equal(info.size, Buffer.byteLength(raw));
    assert.equal(info.sha512, describe(raw).sha512);
    reads.push(name);
    return raw;
  }
  return { declarations, reads, read: name => tree.read(name, declarations, readRaw) };
}

test("a small catalog retains direct declarations and clears a prior tree flag", async () => {
  const docs = folders(1024);
  const expected = new Map(docs);
  const directory = { tree: 1 };
  tree.pack(docs, directory);
  assert.deepEqual(docs, expected);
  assert.equal(directory.tree, undefined);
  const info = describe(docs.get(folder(5)));
  const declarations = { [folder(5)]: info };
  assert.equal(tree.exists(declarations), false);
  assert.equal(await tree.read(folder(5), declarations, async name => docs.get(name)), docs.get(folder(5)));
  assert.equal(await tree.read(folder(6), declarations, assert.fail), null);
});

test("overflow signs only root pages and permissions, with canonical descriptors for every child", async () => {
  assert.equal(cipher.blake3(Buffer.alloc(0)), "af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262");
  const original = folders(1024);
  original.set(owner, '{"version":1}');
  const docs = new Map(original);
  const directory = {};
  tree.pack(docs, directory);
  const { declarations, read, reads } = disk(docs);
  assert.equal(directory.tree, 1);
  assert.equal(tree.exists(declarations), true);
  assert.ok(Object.keys(declarations).length <= 17);
  assert.equal(await read(owner), original.get(owner));
  assert.deepEqual(reads, [owner]);

  const referenced = new Set(Object.keys(declarations));
  for (const [name, raw] of docs) {
    if (name === owner) continue;
    assert.match(name, tree.path);
    assert.ok(Buffer.byteLength(raw) <= limit);
    const node = JSON.parse(raw);
    if (!node.epix_index) continue;
    const fields = {};
    const keys = Object.keys(node.files_optional).sort();
    assert.ok(keys.length > 0 && keys.length <= 16);
    for (const child of keys) {
      assert.equal(child.slice(0, -6) + ".json", name);
      assert.ok(!referenced.has(child));
      referenced.add(child);
      fields[child] = describe(docs.get(child));
    }
    assert.equal(raw, JSON.stringify({ epix_index: 1, files_optional: fields }));
  }
  assert.deepEqual(referenced, new Set(docs.keys()));
  const reverse = new Map([...original].reverse());
  tree.pack(reverse, {});
  assert.deepEqual(reverse, docs);

  reads.length = 0;
  const name = folder(201);
  assert.equal(await read(name), original.get(name));
  assert.ok(reads.length > 1 && reads.length <= 64);
  for (const [i, path] of reads.entries()) {
    assert.equal(path, "pages/lockr-" + cipher.digest(name).slice(0, i + 1) + ".json");
  }
  assert.equal(await read(folder(9999)), null);
});

test("large documents reassemble UTF-8 exactly and cannot silently lose a fragment", async () => {
  const docs = folders(1025);
  const key = folder(0);
  const raw = JSON.stringify({ label: '🌕✦"'.repeat(150000) });
  docs.set(key, raw);
  tree.pack(docs, {});
  const { read, reads } = disk(docs);
  assert.equal(await read(key), raw);
  const fragments = reads.filter(name => !JSON.parse(docs.get(name)).epix_index);
  assert.ok(fragments.length > 1);
  for (const name of fragments) {
    const page = docs.get(name);
    assert.ok(Buffer.byteLength(page) <= limit);
    const [{ text }] = Object.values(JSON.parse(page));
    assert.equal(Buffer.from(text).toString(), text);
  }
  const missing = fragments.at(-1);
  const incomplete = { [key]: { count: 2, text: "start" } };
  const first = "pages/lockr-" + cipher.digest(key)[0] + ".json";
  const isolated = disk(new Map([[first, JSON.stringify(incomplete)]]));
  await assert.rejects(isolated.read(key), /Invalid signed/);
  docs.delete(missing);
  await assert.rejects(read(key));
});

test("a signed bucket for a different key is absent and malformed routing fails closed", async () => {
  const key = folder(4);
  const digit = cipher.digest(key)[0];
  const name = "pages/lockr-" + digit + ".json";
  const other = Array.from(folders(256).keys()).find(path => path !== key && cipher.digest(path)[0] === digit);
  const raw = JSON.stringify({ [other]: { count: 1, text: "{}" } });
  const bucket = disk(new Map([[name, raw]]));
  assert.equal(await bucket.read(key), null);
  bucket.declarations[name].b3 = "f".repeat(64);
  await assert.rejects(bucket.read(other), /Invalid signed/);
  bucket.declarations[name].size = limit + 1;
  await assert.rejects(bucket.read(other), /Invalid signed/);
  const child = name.replace(".json", "a.json");
  const index = JSON.stringify({ epix_index: 1, files_optional: { [child]: describe(raw) } });
  const malformed = [
    index + "\n", index.replace(child, "../permissions/owner.json"),
    index.replace(child, child.replace(".json", "b.json")),
    index.replace('"epix_index":1', '"epix_index":1,"epix_index":1'),
    JSON.stringify({ epix_index: 1, files_optional: {} }),
    JSON.stringify({ [key]: { count: Number.MAX_SAFE_INTEGER, text: "{}" } })
  ];
  for (const text of malformed) {
    const bad = disk(new Map([[name, text]]));
    await assert.rejects(bad.read(key), /Invalid signed/);
  }
});
