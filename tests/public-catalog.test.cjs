"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const PublicCatalog = require("../public-catalog.js");
const { tokenFor, page } = require("../folder-store.js");
const { legacy, hybrid } = require("./lockrs.cjs");

const catalog = "data/catalog.json";
const limit = 8 * 1024 * 1024;
const hex = n => n.toString(16).padStart(32, "0");
const folder = (n, parent = null) => ({ id: hex(n), name: "Folder " + n, parent });
const album = folder(1);
const sub = folder(2, album.id);
const empty = folder(3);
const photo = { id: hex(40), name: "L'été.jpg", type: "image/jpeg", size: 28, folder: album.id };
const secret = { id: hex(91), envelope: {}, sealed: "private bytes", name: "private title" };
const location = (id, kind = "public") => page(tokenFor(id, kind));

function declaration(raw) {
  return { size: Buffer.byteLength(raw), sha512: createHash("sha512").update(raw).digest("hex").slice(0, 64) };
}

// Keep signed declarations independent of the data the node returns.
function node(address = hybrid) {
  const root = { address, merged_type: "EpixLockr", files: {}, files_optional: {} };
  const directory = { version: 1, indexed: true, files: [], folders: [album, sub, empty], pages: [] };
  const raw = new Map(), calls = [];
  const permissions = ["Cors:" + address];
  const prefix = "cors-" + address + "/";
  function sign(data = directory) {
    raw.set(catalog, JSON.stringify(data));
    root.files[catalog] = declaration(raw.get(catalog));
  }
  function add(id, rows, kind = "public") {
    const token = tokenFor(id, kind);
    const path = page(token);
    if (!directory.pages.includes(token)) directory.pages.push(token);
    raw.set(path, JSON.stringify({ version: 1, files: rows }));
    root.files_optional[path] = declaration(raw.get(path));
    sign();
    return path;
  }
  sign();
  async function call(command, params) {
    if (command === "corsPermission") {
      assert.deepEqual(params, [address]);
      calls.push([command]);
      return "ok";
    }
    if (command === "siteInfo") {
      calls.push([command]);
      return { settings: { permissions } };
    }
    assert.ok(params.inner_path.startsWith(prefix));
    const path = params.inner_path.slice(prefix.length);
    calls.push([command, path, params.required]);
    if (path === "content.json") {
      assert.equal(command, "fileGet");
      assert.equal(params.max_bytes, limit);
      return JSON.stringify(root);
    }
    assert.equal(params.max_bytes, (root.files[path] || root.files_optional[path]).size);
    if (command === "fileNeed") return raw.has(path) ? "ok" : null;
    assert.equal(command, "fileGet");
    assert.equal(params.required, false);
    return raw.get(path);
  }
  const open = grant => PublicCatalog.open(call, address, grant);
  return { root, raw, sign, add, directory, call, calls, permissions, open };
}

test("access is explicit and failures do not probe the source", async () => {
  const calls = [];
  const deny = async (...args) => { calls.push(args); return "denied"; };
  for (const bad of [legacy.toUpperCase(), hybrid.slice(0, -1) + "0", legacy + "/content.json"]) {
    await assert.rejects(PublicCatalog.open(deny, bad), /Invalid Lockr/);
  }
  assert.deepEqual(calls, []);
  await assert.rejects(PublicCatalog.open(deny, legacy), /not granted/);
  assert.deepEqual(calls, [["corsPermission", [legacy]]]);
  const f = node();
  f.permissions[0] = "Cors:" + legacy;
  await assert.rejects(f.open(false), /No existing/);
  assert.deepEqual(f.calls, [["siteInfo"]]);
});

test("only the chosen public folder is requested, with no routing, media, thumbnail or private reads", async () => {
  const f = node();
  const path = f.add(album.id, [{...photo, layout: 4, object: hex(41), thumbnail: {id: hex(42)}}]);
  f.add(sub.id, []);
  const privateToken = tokenFor(hex(90), "encrypted");
  f.add(hex(90), [secret], "encrypted");
  const view = await f.open();
  assert.deepEqual(view.folders, [album, sub, empty]);
  assert.equal(view.hasUnfiled, false);
  assert.deepEqual(await view.files(null), []);
  assert.deepEqual(await view.files(empty.id), []);
  for (const other of [hex(90), privateToken, "../data", location(album.id), {}]) {
    await assert.rejects(view.files(other), /Unknown public folder/);
  }
  assert.deepEqual(f.calls, [["corsPermission"], ["fileGet", "content.json", true],
    ["fileNeed", catalog, undefined], ["fileGet", catalog, false]]);
  f.calls.length = 0;
  assert.deepEqual(await view.files(album.id), [photo]);
  assert.deepEqual(f.calls, [["fileNeed", path, undefined], ["fileGet", path, false]]);
  assert.ok(!JSON.stringify(view).includes(privateToken));
  f.raw.set(path, f.raw.get(path).replace("28", "29"));
  await assert.rejects(view.files(album.id), /changed/);
});

test("the root page can contain both public and encrypted files and exposes only safe fields", async () => {
  const f = node();
  const visible = {id: hex(44), name: "Notes.pdf", size: 2 ** 38, type: "application/pdf", folder: null};
  f.add(null, [{id: visible.id, name: visible.name, size: visible.size, caption: "discard"},
    secret, {id: hex(92), sealed: null, name: "not public"}, {id: hex(93), envelope: false, name: "secret"}]);
  const view = await f.open();
  assert.equal(view.hasUnfiled, true);
  assert.deepEqual(await view.files(null), [visible]);
});

test("legacy catalogs filter private files and never make a second source request", async () => {
  const f = node(legacy);
  delete f.root.merged_type;
  const visible = {id: hex(45), name: "bin.dat", size: 123, type: "text/html"};
  f.sign({version: 1, folders: [album], files: [photo, secret, visible]});
  const view = await f.open();
  f.calls.length = 0;
  assert.deepEqual(await view.files(), [{...visible, type: "application/octet-stream", folder: null}]);
  const rows = await view.files(album.id);
  assert.deepEqual(rows, [photo]);
  rows[0].name = "modified";
  assert.deepEqual(await view.files(album.id), [photo]);
  assert.deepEqual(f.calls, []);
});

test("local rechecks never prompt or request missing data and compare the complete signed snapshot", async () => {
  const f = node();
  const path = f.add(album.id, [photo]);
  const before = await f.open();
  f.calls.length = 0;
  const local = await f.open(false);
  assert.equal(before.revision, local.revision);
  assert.deepEqual(await local.files(album.id), [photo]);
  assert.deepEqual(f.calls, [["siteInfo"], ["fileGet", "content.json", false],
    ["fileGet", catalog, false], ["fileGet", path, false]]);
  f.raw.delete(path);
  await assert.rejects(local.files(album.id), /unavailable/);
  assert.deepEqual(f.calls.at(-1), ["fileGet", path, false]);
  f.add(album.id, [{...photo, size: 99}]);
  assert.notEqual((await f.open(false)).revision, before.revision);
  await assert.rejects(before.files(album.id), /changed/);
});

test("invalid root, wrong source, bad declarations and draft catalogs fail before a page read", async () => {
  for (const change of [
    f => { f.root.address = legacy; },
    f => { f.root.lockr_manager = true; },
    f => { f.root.merged_type = "EpixLockrIndex"; },
    f => { f.root.inner_path = "data/content.json"; },
    f => { f.root.files_optional[catalog] = f.root.files[catalog]; },
    f => { f.root.files[catalog].size = limit + 1; },
    f => { f.root.files[catalog].sha512 = "g".repeat(64); },
    f => { f.raw.set(catalog, f.raw.get(catalog).replace("Folder 1", "Folder X")); },
    f => { f.root.files[location(album.id)] = f.root.files_optional[location(album.id)]; },
    f => { f.root.files_optional[location(album.id)].size = 0; },
    f => { f.root.files_optional[location(album.id)].sha512 = "Z".repeat(64); },
    f => { delete f.root.files_optional[location(album.id)]; }
  ]) {
    const f = node();
    f.add(album.id, [photo]);
    change(f);
    await assert.rejects(f.open());
    assert.ok(f.calls.every(([,path]) => !path || path === catalog || path === "content.json"));
  }
});

test("folder routes and titles must come from an unambiguous public tree", async () => {
  for (const invalid of [
    {pages: ["../data"]}, {pages: [hex(9), hex(9)]}, {files: [photo]},
    {folders: [album, album]}, {folders: [sub]}, {folders: [{...album, parent: album.id}]},
    {folders: [{...album, name: "<img src=x>"}]}, {folders: [{...album, name: "bad\u200bname"}]}
  ]) {
    const f = node();
    f.sign({...f.directory, ...invalid});
    await assert.rejects(f.open());
  }
});

test("a public page rejects ambiguous IDs, misplaced files, unsafe names and oversized listings", async () => {
  for (const rows of [
    [photo, photo], [{...photo, id: album.id}], [{...photo, id: "A".repeat(32)}],
    [{...photo, folder: sub.id}], [{...photo, name: "x\u202emp4"}], [{...photo, name: "<script>"}],
    [{...photo, name: "../other"}], [{...photo, size: 0}], [{...photo, path: "private.dat"}],
    Array.from({length: 4097}, (_, i) => ({...photo, id: hex(i + 100)}))
  ]) {
    const f = node();
    f.add(album.id, rows);
    await assert.rejects((await f.open()).files(album.id));
  }
});

test("100,000 files across 25 signed folders require only one selected 4,000-row page", async () => {
  const f = node();
  const folders = Array.from({length: 25}, (_, i) => folder(i + 1));
  f.directory.folders = folders;
  for (const [n, item] of folders.entries()) {
    const rows = Array.from({length: 4000}, (_, i) => ({...photo, folder: item.id, id: hex(100 + 4000 * n + i)}));
    const path = f.add(item.id, rows);
    if (n !== 24) f.raw.delete(path);
  }
  const view = await f.open();
  assert.equal(view.folders.length, 25);
  const last = await view.files(folders[24].id);
  assert.equal(last.length, 4000);
  assert.equal(last.at(-1).id, hex(100099));
  assert.deepEqual(f.calls.filter(([cmd]) => cmd === "fileGet").map(([, path]) => path),
    ["content.json", catalog, location(folders[24].id)]);
});
