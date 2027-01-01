"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const Files = require("../library.js");
const BulkFiles = require("../bulk.js");
const { Store } = require("../folder-store.js");
const cipher = require("../vendor/crypto.js");
const { hybrid } = require("./lockrs.cjs");
const template = require("../data-default/catalog.json");
const folder = { id: "f".repeat(32), name: "Photos", parent: null };

function fixture() {
  const files = Array.from({ length: 321 }, (_, i) => ({
    id: i.toString(16).padStart(32,"0"), name: i + ".png", folder: folder.id,
    layout: 3, sha512: "b".repeat(64), type: "image/png", size: i + 1, created: 5000 - i
  }));
  const { directory, docs } = new Store(null, template, {}).prepare({ ...template, folders: [folder], files });
  const declarations = {};
  for (const [path, raw] of docs) {
    declarations[path] = { size: Buffer.byteLength(raw), sha512: cipher.sha512(Buffer.from(raw)) };
  }
  const pins = [];
  const cmd = async (command, params) => {
    if (command === "fileGet") return docs.get(params.inner_path);
    if (command === "serverInfo") return { file_import: false };
    if (command === "optionalFilePin" || command === "optionalFileUnpin") {
      pins.push([command, params.inner_path]);
      return "ok";
    }
    assert.fail("Unexpected command " + command);
  };
  const library = new Files.Library(cmd);
  Object.assign(library, { own: true, address: hybrid, partial: true, signer: "user.epix",
    store: new Store(cmd, directory, declarations), catalog: { ...directory }, refresh: async () => {} });
  return { library, pins };
}

function surface(library, bulk = BulkFiles) {
  const nodes = new Map();
  function element(tag) {
    return {
      tag, value: "", textContent: "", parentElement: {}, children: [],
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      setAttribute(key, value) { this[key] = value; },
      removeAttribute(key) { delete this[key]; },
      add() {}, addEventListener() {}, querySelectorAll() { return []; },
      showModal() { this.open = true; }, close() { this.open = false; }
    };
  }
  function get(id) {
    if (!nodes.has(id)) nodes.set(id, element(id));
    return nodes.get(id);
  }
  function all(item) {
    return [item, ...item.children.flatMap(all)];
  }
  const call = async () => ({});
  runInNewContext(readFileSync(require.resolve("../app.js"), "utf8"), {
    document: { getElementById: get, createElement: element, createElementNS: (_, name) => element(name), body: element("body") },
    Files: { ...Files, Library: function () { return library; } }, BulkFiles: bulk, Option: class {},
    window: {}, location: {}, URL, URLSearchParams, AbortController,
    setTimeout() {}, clearTimeout() {}, addEventListener() {}, requireXid: async () => {},
    FilePreview: { close() {} }, connectLockr(ready) { ready(call, "https://localhost"); }
  });
  const button = (label, root = "body") => {
    const control = all(get(root)).find(item => item.tag === "button" &&
      item.children.some(span => span.textContent === label));
    assert.ok(control, label + " missing: " + get("notice").textContent + get("hint").textContent);
    return control.onclick();
  };
  const box = name => all(get("body")).find(item => item["aria-label"] === "Select " + name);
  function check(name) {
    const input = box(name);
    assert.ok(input, name);
    input.checked = true;
    input.onchange();
  }
  return { button, box, check, get };
}

test("All files keeps reviewed objects across signed windows and pins both pages without reading payloads", async () => {
  const { library, pins } = fixture();
  const { button, box, check } = surface(library);
  await new Promise(resolve => setImmediate(resolve));
  await button("All files", "navigation");
  check("0.png");
  const first = library.window.rows[0];
  await button("Next");
  assert.equal(box("0.png"), undefined);
  assert.ok(library.catalog.files.includes(first));
  assert.equal(library.window.rows.length, 40);
  check("40.png");
  await button("Previous");
  assert.equal(library.window.rows[0], first);
  assert.equal(box("0.png").checked, true);
  assert.equal(box("40.png"), undefined);
  await button("Pin");
  await button("Pin selected files", "panel-body");
  assert.deepEqual(pins, [["optionalFilePin", ["data/public/Photos/0.png", "data/public/Photos/40.png"]]]);
});

test("folder selection cannot cross contexts, reloads, or revisions with a reused ID", async () => {
  const { library } = fixture();
  await library.loadFolder(folder.id, "public");
  const selection = new BulkFiles.Selection();
  const bind = () => selection.bind(library, "folder", folder.id, "public");
  bind();
  const first = library.window.rows[0];
  selection.update(first, true);
  const flip = (start, selected = [...selection.entries]) =>
    library.showWindow("folder", folder.id, "public", start, 40, selected);
  await assert.rejects(flip(40, [{ ...first }]), /changed/);
  await assert.rejects(library.showWindow("all", null, null, 0, 40, [first]), /changed/);
  await flip(160);
  bind();
  assert.ok(selection.entries.has(first));
  const read = library.store.window.bind(library.store);
  library.store.window = async (...args) => {
    const rows = await read(...args);
    rows[0].name = "changed.png";
    return rows;
  };
  await assert.rejects(flip(0), /changed/);
  assert.equal(library.window.start, 160);
  selection.bind(library, "folder", folder.id, "encrypted");
  assert.equal(selection.entries.size, 0);
  bind();
  selection.update(first, true);
  await library.completeCatalog();
  assert.ok(library.catalog.files.includes(first));
  bind();
  assert.equal(selection.entries.size, 0);
});

async function selectTwo(ui) {
  await new Promise(resolve => setImmediate(resolve));
  await ui.button("All files", "navigation");
  ui.check("0.png");
  await ui.button("Next");
  ui.check("40.png");
}

test("the move draft includes files from both windows and preserves every unseen file", async () => {
  const { library } = fixture();
  let moved;
  library.movePublic = async catalog => { moved = catalog.files; return []; };
  library.sign = async () => {};
  const ui = surface(library);
  await selectTwo(ui);
  await ui.button("Move");
  const [form] = ui.get("panel-body").children;
  form.onsubmit({ preventDefault() {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(moved.length, 321);
  assert.equal(new Set(moved.map(file => file.id)).size, 321);
  const names = moved.filter(file => !file.folder).map(file => file.name).sort();
  assert.deepEqual(Array.from(names), ["0.png", "40.png"]);
});

test("ZIP receives the exact selected entries across pages, and navigation clears the selection", async () => {
  const { library } = fixture();
  let selected;
  const context = { module: {}, ObjectStore: require("../object-store.js"), FilePreview: {},
    LockrZip: { async save({entries}) {
      selected = entries;
      return { count: entries.length, bytes: 42, skipped: [] };
    } } };
  runInNewContext(readFileSync(require.resolve("../bulk.js"), "utf8"), context);
  const ui = surface(library, context.module.exports);
  await selectTwo(ui);
  await ui.button("Download ZIP");
  await ui.button("Download selected as ZIP", "panel-body");
  assert.deepEqual(Array.from(selected, row => row.name), ["0.png", "40.png"]);
  assert.ok(selected.every(row => library.catalog.files.includes(row)));
  ui.check("41.png");
  await ui.button("Folders", "navigation");
  await ui.button("All files", "navigation");
  await ui.button("Next");
  assert.equal(ui.box("41.png").checked, false);
});
