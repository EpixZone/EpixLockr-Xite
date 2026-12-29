"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Collection } = require("../collection.js");
const { parseCatalog } = require("../library.js");
const Access = require("../access.js");
// Exercise the original single-catalog wire format. Indexed storage has a separate suite.
const { indexed, pages, ...template } = require("../data-default/catalog.json");
const { hybrid } = require("./lockrs.cjs");
const id = number => number.toString(16).padStart(32, "0");
const folders = [{ id: id(1), name: "Public", parent: null }, { id: id(2), name: "Photos", parent: id(1) }];

function catalog(count, offset = 0) {
  const files = Array.from({ length: count }, (_, index) => ({
    id: id(offset + index + 3), name: "file-" + (offset + index) + ".png", size: 4, created: 42,
    type: "image/png", folder: index >= 4096 ? id(2) : id(1)
  }));
  return { ...template, folders, files };
}

test("file limits apply separately to each public folder, encrypted folder and the root", () => {
  const data = catalog(8192);
  const parse = () => parseCatalog(JSON.stringify(data), hybrid);
  assert.equal(parse().files.length, 8192);
  data.files[4096].folder = id(1);
  assert.throws(parse, /4,096/);
  for (const file of data.files.slice(0, 4097)) delete file.folder;
  assert.throws(parse, /4,096/);
  data.files[4096].folder = id(2);
  assert.equal(parse().files.length, 8192);
  const rules = data.files.map(({ id, folder }) => ({ id, folder: folder ?? null, groups: [], people: [] }));
  const policy = { ...Access.empty(), folders: folders.map(f => ({ ...f, groups: [], people: [] })), files: rules };
  assert.ok(Access.resolve(policy));
  rules[0].folder = id(2);
  assert.throws(() => Access.resolve(policy), /4,096/);
});

test("100,000 public files across owned catalogs can be located by folder, name or Lockr", async () => {
  const sites = Array.from({ length: 20 }, (_, index) => ({ address: "site-" + index, index }));
  const index = new Collection();
  const manager = {
    async localCatalog(site) {
      return JSON.stringify({ ...catalog(5000, site.index * 5000), name: "Space " + site.index });
    }
  };
  let scanned = 0;
  await index.scan(manager, sites, () => true, done => { scanned = done; });
  assert.equal(scanned, 20);
  assert.equal(index.count, 100000);
  assert.equal(index.skipped, 0);
  assert.equal(index.search("Public / PHOTOS").length, 20);
  assert.equal(index.search("space 15").length, 3);
  const [result] = index.search("FILE-99999.png");
  assert.equal(result.address, "site-19");
  assert.equal(result.id, id(2));
});

test("unavailable and invalid catalogs are skipped without blocking other Lockrs", async () => {
  const sites = [{ address: "missing" }, { address: "bad" }, { address: hybrid }];
  const index = new Collection();
  await index.scan({ localCatalog: site => ({ bad: "{}", [hybrid]: JSON.stringify(catalog(1)) })[site.address] },
    sites, () => true, () => {});
  assert.equal(index.skipped, 2);
  assert.equal(index.count, 1);
});
