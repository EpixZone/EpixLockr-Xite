"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const cipher = require("../vendor/crypto.js");
const { Store, page, tokenFor } = require("../folder-store.js");
const template = require("../data-default/catalog.json");

const limit = 8 * 1024 * 1024;
const folderSize = 4000;
const fileCount = 100_000;

// Match the size and truncated SHA-512 declarations in a signed manifest.
function declaration(text) {
  return {
    b3: cipher.blake3(Buffer.from(text)),
    size: Buffer.byteLength(text),
    sha512: createHash("sha512").update(text).digest("hex").slice(0, 64)
  };
}

function catalogPages() {
  const folders = Array.from({ length: fileCount / folderSize }, (_, i) => ({
    id: (i + 1).toString(16).padStart(32, "0"), parent: null, name: "Folder " + i
  }));
  const files = Array.from({ length: fileCount }, (_, i) => {
    const contents = declaration("file " + i);
    return {
      id: contents.sha512.slice(0, 32), layout: 3, folder: folders[Math.floor(i / folderSize)].id,
      name: "file-" + i + ".txt", type: "text/plain", created: 1700000000000 + i, ...contents
    };
  });
  const store = new Store(assert.fail, template, {});
  const { directory, docs } = store.prepare({ ...template, folders, files });
  return { directory, docs, last: files.at(-1) };
}

function client(directory, docs, declarations) {
  const calls = [];
  async function command(cmd, { inner_path: path, max_bytes, required }) {
    calls.push([cmd, path]);
    assert.ok(docs.has(path), "A listing should never request a file payload");
    assert.equal(max_bytes, Buffer.byteLength(docs.get(path)));
    if (cmd === "fileNeed") return "ok";
    assert.equal(cmd, "fileGet");
    assert.equal(required, false);
    return docs.get(path);
  }
  return { store: new Store(command, directory, declarations), calls };
}

test("100,000 named files reopen and a direct link reads only two branches", async () => {
  const { directory, docs, last } = catalogPages();
  assert.deepEqual(directory.files, []);
  assert.equal(directory.pages.length, 25);
  assert.equal(directory.total, fileCount);
  assert.ok(Buffer.byteLength(JSON.stringify(directory)) < limit);
  const declarations = {};
  for (const [path, raw] of docs) {
    assert.ok(Buffer.byteLength(raw) <= 512 * 1024, path);
    if (/^pages\/lockr-[0-9a-f]\.json$/.test(path)) declarations[path] = declaration(raw);
  }
  assert.equal(Object.keys(declarations).length, 16);
  const visitor = client(directory, docs, declarations);
  assert.deepEqual(visitor.calls, []);
  assert.deepEqual(await visitor.store.find(last.id), [last]);
  assert.ok(visitor.calls.length < 40);
  const owner = client(directory, docs, declarations);
  const catalog = await owner.store.openOwner();
  assert.equal(catalog.files.length, fileCount);
  assert.deepEqual(catalog.files.find(entry => entry.id === last.id), last);
  assert.ok(owner.calls.every(([cmd]) => cmd === "fileGet"));
  assert.deepEqual(new Set(owner.calls.map(([, path]) => path)), new Set(docs.keys()));
  await owner.store.checkDrafts(declarations);
  const leaf = visitor.calls.at(-1)[1];
  docs.set(leaf, "{}");
  await assert.rejects(client(directory, docs, declarations).store.find(last.id));
});

test("cached folder tokens still distinguish encrypted pages and validate later rows", async () => {
  const folder = "a".repeat(32);
  const first = { id: "1".repeat(32), folder };
  const second = { id: "2".repeat(32), folder };
  const privateFile = { id: "3".repeat(32), envelope: {} };
  const store = new Store(assert.fail, template, {});
  const { directory, docs, tokens } = store.prepare(
    { ...template, files: [first, second, privateFile] },
    { folders: new Map([[privateFile.id, folder]]) }
  );
  const token = tokenFor(folder, "public");
  assert.equal(tokens.get(first.id), token);
  assert.equal(tokens.get(second.id), token);
  assert.equal(tokens.get(privateFile.id), tokenFor(folder, "encrypted"));
  assert.notEqual(token, tokens.get(privateFile.id));

  const wrong = { ...second, folder: "b".repeat(32) };
  docs.set(page(token), JSON.stringify({ version: 1, files: [first, wrong] }));
  const declarations = Object.fromEntries([...docs].map(([path, raw]) => [path, declaration(raw)]));
  const visitor = client(directory, docs, declarations);
  await assert.rejects(visitor.store.load(token), /Invalid folder index/);
});
