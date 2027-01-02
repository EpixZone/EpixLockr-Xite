"use strict";

// Run separately with node --max-old-space-size=3072 tests/catalog-scale.cjs.
// Exercise the real catalog writer and cold readers without a million payloads.
const assert = require("node:assert/strict");
const { Store, tokenFor } = require("../folder-store.js");
const cipher = require("../vendor/crypto.js");
const template = require("../data-default/catalog.json");
const sample = cipher.sha512(Uint8Array.of(1));
const perFolder = 100000;
const folders = Array.from({ length: 10 }, (_, i) => ({
  id: (i + 1).toString(16).padStart(32, "0"), name: "Folder " + i, parent: null
}));
const count = folders.length * perFolder;

function row(i) {
  // A permutation gives unique IDs and evenly distributed lookup prefixes.
  const prefix = (Math.imul(i + 1, 0x9e3779b1) >>> 0).toString(16).padStart(8, "0");
  return {
    id: prefix.padEnd(32, "e"), folder: folders[Math.floor(i / perFolder)].id,
    name: i + ".txt", type: "text/plain", size: 1, layout: 3, sha512: sample, created: count - i
  };
}

function build() {
  const catalog = { ...template, folders, files: Array.from({ length: count }, (_, i) => row(i)) };
  const { directory, docs } = new Store(null, template, {}).prepare(catalog);
  assert.equal(directory.total, count);
  assert.equal(directory.tree, 1);
  assert.equal(directory.pages.length, folders.length);
  const declarations = {};
  for (const [name, raw] of docs) {
    assert.match(name, /^pages\/lockr-[0-9a-f]{1,64}\.json$/);
    assert.ok(Buffer.byteLength(raw) <= 512 * 1024);
    if (!/^pages\/lockr-[0-9a-f]\.json$/.test(name)) continue;
    const bytes = Buffer.from(raw);
    declarations[name] = { b3: cipher.blake3(bytes), sha512: cipher.sha512(bytes), size: bytes.length };
  }
  const roots = Object.keys(declarations).length;
  assert.ok(roots > 0 && roots <= 16);
  console.log(count, "files across", folders.length, "folders,", docs.size, "metadata pages,", roots, "signed roots");
  return { directory, docs, declarations };
}

function cold({ directory, docs, declarations }) {
  let reads = 0;
  let needs = 0;
  const cmd = async (command, params) => {
    const raw = docs.get(params.inner_path);
    assert.equal(params.max_bytes, Buffer.byteLength(raw));
    if (command === "fileNeed") {
      needs++;
      return "ok";
    }
    assert.equal(command, "fileGet");
    assert.equal(params.required, false);
    reads++;
    return raw;
  };
  return {
    store: new Store(cmd, directory, declarations),
    verify(label, local) {
      assert.equal(needs, local ? 0 : reads);
      assert.ok(reads > 0 && reads <= 32, label + " read " + reads + " pages");
      console.log(label, "read", reads, "pages");
    },
    untouched() {
      assert.equal(reads, 0);
      assert.equal(needs, 0);
    }
  };
}

async function run() {
  const disk = build();
  const folder = 5;
  const token = tokenFor(folders[folder].id, "public");
  const reader = cold(disk);
  const start = 50073;
  const window = await reader.store.window(token, start, 40, false);
  assert.deepEqual(window, Array.from({ length: 40 }, (_, i) => row(folder * perFolder + start + i)));
  reader.verify("Cold folder window", false);

  const owner = cold(disk);
  const partial = await owner.store.openOwner(true);
  assert.deepEqual(partial.files, []);
  assert.equal(partial.total, count);
  owner.untouched();
  const ordered = await owner.store.ordered("all", perFolder - 10, 40);
  assert.deepEqual(ordered, Array.from({ length: 40 }, (_, i) => row(perFolder - 10 + i)));
  owner.verify("Owner window across folders", true);

  for (const i of [0, count / 2, count - 1]) {
    const visitor = cold(disk);
    const expected = row(i);
    assert.deepEqual(await visitor.store.find(expected.id, false), [expected]);
    visitor.verify("Cold link " + i, false);
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
