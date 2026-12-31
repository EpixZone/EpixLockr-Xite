"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const { index } = require("../public-folders.js");

const hex = n => n.toString(16).padStart(32, "0");
const [root, other, leaf, file] = [1, 2, 3, 4].map(hex);
const folder = (id, name, parent = null) => ({ id, name, parent });
const validate = (folders, files = []) => index({ folders, files });

test("the standalone browser helper also accepts catalogs from before public folders", () => {
  const source = readFileSync(require.resolve("../public-folders.js"), "utf8");
  const browser = runInNewContext(source + "\nPublicFolders", {});
  const catalog = { files: [{ id: file }, { id: other, envelope: {}, sealed: "private" }] };
  assert.equal(browser.index(catalog).path(null).length, 0);
  assert.deepEqual(index(catalog).path(), []);
  assert.equal(Object.hasOwn(catalog, "folders"), false);
  assert.throws(() => index(catalog).path(root), /Unknown/);
});

test("public paths use a snapshot, resolve children first and omit parent fields", () => {
  const folders = [folder(leaf, "Concerts", root), folder(root, "Travel"), folder(other, "Concerts")];
  const entries = [{ id: file, folder: leaf }, { id: hex(5), folder: null }];
  const view = validate(folders, entries);
  const expected = [{ id: root, name: "Travel" }, { id: leaf, name: "Concerts" }];
  assert.deepEqual(view.path(leaf), expected);
  view.path(leaf)[0].name = "Edited";
  folders[0].parent = other;
  assert.deepEqual(view.path(leaf), expected);
  assert.deepEqual(validate(folders, entries).path(leaf), [
    { id: other, name: "Concerts" }, { id: leaf, name: "Concerts" }
  ]);
});

test("every public folder must reach the root within eight levels even if it is empty", () => {
  const chain = Array.from({ length: 8 }, (_, i) => folder(hex(i), "Part", i ? hex(i - 1) : null));
  assert.equal(validate(chain).path(hex(7)).length, 8);
  assert.throws(() => validate([...chain, folder(hex(8), "Part", hex(7))]), /eight/);
  assert.throws(() => validate([folder(root, "Loop", root)]), /itself/);
  assert.throws(() => validate([folder(root, "A", leaf), folder(leaf, "B", root)]), /itself/);
  assert.throws(() => validate([folder(root, "Lost", other)]), /Unknown/);
});

test("public folder labels are safe and unique among siblings", () => {
  for (const name of [
    null, 5, "", " ", ".", " .. ", "a/b", "a\\b", "x".repeat(61), "x\ud800", "x\u0000", "x\u007f",
    "x\n", "\u202eReact", "\u2066Title"
  ]) {
    assert.throws(() => validate([folder(root, name)]), /name/);
  }
  for (const name of ["Café", " CAFÉ ", "Cafe\u0301"]) {
    assert.throws(() => validate([folder(root, "Café"), folder(other, name)]), /already exists/);
  }
  assert.throws(() => validate([
    folder(root, "Trips"), folder(leaf, "山", root), folder(other, "山", root)
  ]), /already exists/);
  assert.equal(validate([folder(root, "山".repeat(60))]).path(root)[0].name, "山".repeat(60));
});

test("malformed records, duplicate IDs and invalid file references fail closed", () => {
  const record = folder(root, "Photos");
  for (const folders of [
    undefined, null, {}, [null], [{ id: root, name: "Missing parent" }], [{ ...record, people: [] }],
    [{ ...record, parent: 7 }], [{ ...record, id: "A".repeat(32) }], [record, folder(root, "Duplicate")]
  ]) assert.throws(() => validate(folders));
  for (const files of [
    null, {}, [null], [{ id: "file" }], [{ id: root }], [{ id: file }, { id: file }],
    [{ id: file, folder: other }], [{ id: file, folder: undefined }], [{ id: file, path: ["Photos"] }]
  ]) assert.throws(() => validate([record], files));
  assert.throws(() => index({ files: [{ id: file, folder: root }] }), /Unknown/);
});

test("encrypted entries cannot disclose plaintext paths or attach to public folders", () => {
  const folders = [folder(root, "Open")];
  const encrypted = { id: file, created: 1, size: 10, object: leaf, envelope: {}, sealed: "opaque" };
  validate(folders, [encrypted]);
  for (const extra of [
    { folder: root }, { folder: null }, { path: [] }, { path: "Secret" }, { name: "file" }, { type: "image/png" }
  ]) assert.throws(() => validate(folders, [{ ...encrypted, ...extra }]), /Encrypted/);
});

test("indexing 100,000 folders and files avoids rescanning collections for paths", () => {
  // Exercise logical entries independently of the signed catalog's byte limit.
  const count = 100_000;
  let reads = 0;
  const tracked = items => new Proxy(items, {
    get(array, key) {
      if (++reads > 10 * count) throw new Error("Repeated collection scan");
      return array[key];
    }
  });
  const folders = Array.from({ length: count }, (_, i) =>
    folder(hex(i), "Folder " + i, i === 0 ? null : hex(Math.floor((i - 1) / 10))));
  const files = Array.from({ length: count }, (_, i) => ({ id: hex(count + i), folder: hex(i) }));
  const view = validate(tracked(folders.reverse()), tracked(files));
  const initial = reads;
  for (const entry of files) {
    const path = view.path(entry.folder);
    assert.equal(path[0].id, hex(0));
    assert.equal(path.at(-1).id, entry.folder);
  }
  assert.equal(reads, initial);
});
