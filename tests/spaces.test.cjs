"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { Manager, parseDirectory } = require("../spaces.js");
const { legacy, hybrid } = require("./lockrs.cjs");
const { address: main } = require("../scripts/starter/content.json");
const template = require("../content.json");
const index = template.lockr_directory;
const entries = [{ address: legacy, name: "Café" }, { address: hybrid, name: "Gallery" }];
const raw = JSON.stringify({ version: 1, lockrs: entries });

function declaration(text) {
  return {
    size: Buffer.byteLength(text),
    sha512: createHash("sha512").update(text).digest("hex").slice(0, 64)
  };
}

function personal(address) {
  return {
    address, privatekey: true,
    content: { address, merged_type: "EpixLockr", cloned_from: main },
    auth_address: legacy, xid_directory: "owner.epix",
    settings: { serving: true, own: true, permissions: [] }
  };
}

function fixture() {
  const site = { address: main, content: { ...template, address: main }, settings: { permissions: [] } };
  const sites = { [legacy]: personal(legacy) };
  const calls = [];
  const files = {};
  const settings = new Map();
  const granted = new Set();

  function setting({ address, action, params }) {
    if (action === "status") return { granted: granted.has(address) };
    if (action === "request") {
      granted.add(address);
      return { granted: true };
    }
    if (action === "getSetting") return { value: settings.get(address) };
    if (action === "createSetting") settings.set(address, params.value);
    return "ok";
  }

  async function call(command, params) {
    calls.push([command, params]);
    switch (command) {
      case "siteInfo": return structuredClone(site);
      case "wrapperPermissionAdd": site.settings.permissions.push(params[0]); return "ok";
      case "mergerSiteList": return structuredClone(sites);
      case "siteClone": sites[hybrid] = personal(hybrid); return { address: hybrid };
      case "mergerSiteAdd":
        sites[index] = {
          address: index, content: { address: index, merged_type: "EpixLockrIndex" },
          settings: { serving: true }
        };
        return "ok";
      case "fileGet": return files[params[0] || params.inner_path];
      case "manifestGetVerified": return files[params.inner_path];
      case "dirList": return [];
      case "wrapperGetLocalStorage": return null;
      case "mergerSetting": return setting(params);
      default: return "ok";
    }
  }

  const paramsFor = name => calls.filter(([command]) => command === name).map(([, args]) => args);
  return { manager: new Manager(call, site), site, sites, files, calls, paramsFor };
}

test("connecting and creating a personal Lockr never requests or downloads the index", async () => {
  const { manager, sites, calls, paramsFor } = fixture();
  sites[hybrid] = personal(hybrid);
  sites[hybrid].settings.own = false;
  assert.equal(await manager.mine(), null);
  assert.deepEqual(calls.map(([name]) => name), ["siteInfo"]);
  assert.deepEqual(await manager.connect(), [sites[legacy]]);
  assert.equal(await manager.create(), hybrid);
  assert.deepEqual(await manager.mine(), [sites[legacy], sites[hybrid]]);
  assert.deepEqual(paramsFor("wrapperPermissionAdd"), [["Merger:EpixLockr"]]);
  assert.deepEqual(paramsFor("siteClone"), [{ address: main, redirect: false }]);
  assert.deepEqual(paramsFor("mergerSiteAdd"), []);
  assert.deepEqual(paramsFor("fileGet"), []);
});

test("management requires a serving, owned Lockr and a stored key", async () => {
  const { manager, sites, paramsFor } = fixture();
  await manager.connect();
  assert.throws(() => manager.forOwner(main));
  const run = manager.forOwner(legacy);
  await run("siteInfo");
  for (const change of [
    site => { site.privatekey = false; },
    site => { site.settings.own = false; },
    site => { site.settings.serving = false; },
    site => { site.content.merged_type = "EpixLockrIndex"; },
    site => { site.content.address = hybrid; }
  ]) {
    sites[legacy] = personal(legacy);
    change(sites[legacy]);
    assert.deepEqual(await manager.mine(), []);
    await assert.rejects(run("siteInfo"), /no longer available/);
    await assert.rejects(run("fileWrite", ["data/catalog.json", "e30="]), /Open your Lockr/);
  }
  assert.deepEqual(paramsFor("fileWrite"), []);
});

test("sync is scoped to the selected personal Lockr, never the manager or another clone", async () => {
  const { manager, paramsFor } = fixture();
  await manager.connect();
  const run = manager.forOwner(legacy);
  const enable = { address: legacy, value: true };
  await assert.rejects(run("optionalHelpAll", enable), /Open your Lockr/);
  await run("siteInfo");
  for (const address of [main, hybrid, index]) {
    await assert.rejects(run("optionalHelpAll", { address, value: true }), /this Lockr/);
  }
  await assert.rejects(run("optionalHelpAll", { address: legacy, value: "false" }), /this Lockr/);
  await run("optionalHelpAll", enable);
  await run("optionalHelpAll", { address: legacy, value: false });
  assert.deepEqual(paramsFor("optionalHelpAll"), [enable, { address: legacy, value: false }]);
});

test("personal names come from locally available signed catalogs only", async () => {
  const { manager, files, paramsFor } = fixture();
  const [mine] = await manager.connect();
  const prefix = "merged-EpixLockr/" + mine.address + "/";
  const catalog = JSON.stringify({ ...require("../data-default/catalog.json"), name: "Photos" });
  files[prefix + "content.json"] = JSON.stringify({
    address: mine.address, files: { "data/catalog.json": declaration(catalog) }
  });
  assert.equal(await manager.localName(mine), null);
  files[prefix + "data/catalog.json"] = catalog;
  assert.equal(await manager.localName(mine), "Photos");
  files[prefix + "data/catalog.json"] = catalog.replace("Photos", "Drafts");
  assert.equal(await manager.localName(mine), null);
  assert.deepEqual(paramsFor("fileNeed"), []);
  assert.ok(paramsFor("fileGet").every(([path, required]) => path.startsWith(prefix) && required === false));
});

test("switching Lockrs keeps each file operation and signature bound to its original owner", async () => {
  const { manager, calls } = fixture();
  const second = manager.forOwner(await manager.create());
  const first = manager.forOwner(legacy);
  await first("siteInfo");
  await second("siteInfo");
  const chunk = "data/objects/" + "a".repeat(32) + "/0.bin";
  const prefix = "merged-EpixLockr/" + legacy + "/";
  const start = calls.length;
  await first("fileWrite", ["data/catalog.json", "e30="]);
  await second("fileWrite", [chunk, "YQ=="]);
  await first("fileDelete", [chunk]);
  await first("siteSign", { inner_path: "content.json", privatekey: "stored", keep_missing: true });
  await first("sitePublish", { inner_path: "content.json", sign: false });
  await assert.rejects(first("fileWrite", ["../data/catalog.json", "e30="]));
  await assert.rejects(first("sitePublish", { inner_path: "content.json", sign: true }));
  assert.deepEqual(calls.slice(start), [
    ["fileWrite", [prefix + "data/catalog.json", "e30="]],
    ["fileWrite", ["merged-EpixLockr/" + hybrid + "/" + chunk, "YQ=="]],
    ["fileDelete", [prefix + chunk]],
    ["siteSign", { inner_path: prefix + "content.json", privatekey: "stored", keep_missing: true }],
    ["sitePublish", { inner_path: prefix + "content.json", sign: false }]
  ]);
});

test("managed uploads can grant one signed public page without rewriting unrelated root settings", async () => {
  const objects = require("../object-store.js");
  const { manager, files, paramsFor } = fixture();
  const run = manager.forOwner(legacy);
  await run("siteInfo");
  const prefix = "merged-EpixLockr/" + legacy + "/";
  const root = prefix + "content.json";
  const target = "data/public/Summer/Trip.mp4";
  const page = objects.pageFor(target);
  const source = { address: legacy, merged_type: "EpixLockr", includes: { "data/users/content.json": {} } };
  files[root] = JSON.stringify(source);
  await objects.prepare(run, legacy, [target]);
  const [[path, update], [draft]] = paramsFor("fileWrite");
  assert.equal(path, root);
  assert.equal(draft, prefix + page);
  const revised = JSON.parse(Buffer.from(update, "base64"));
  assert.equal(revised.includes[page].optional_page, true);
  assert.equal(revised.includes[page].includes_allowed, false);
  revised.includes["data/users/content.json"] = { signers_required: 0 };
  await assert.rejects(run("fileWrite", ["content.json", Buffer.from(JSON.stringify(revised)).toString("base64")]));
  assert.equal(paramsFor("fileWrite").length, 2);
  const part = "data/staging/" + "a".repeat(32) + "/0.bin";
  await run("fileJoin", { inner_path: target, size: 5, parts: [part] });
  assert.deepEqual(paramsFor("fileJoin"), [{ inner_path: prefix + target, size: 5, parts: [part] }]);
  await run("fileTransferStats", { inner_path: target });
  assert.deepEqual(paramsFor("fileTransferStats"), [{ inner_path: prefix + target }]);
  await assert.rejects(run("fileTransferStats", { inner_path: "data/users/file.txt" }));
  await assert.rejects(run("fileJoin", { inner_path: target, size: 5, parts: [prefix + part] }));
});

test("only the selected signer’s backup is requested from the personal Lockr", async () => {
  const { manager, paramsFor } = fixture();
  const run = manager.forOwner(await manager.create());
  assert.equal((await run("siteInfo")).keyAccess, false);
  const fileKey = { scope: hybrid, locked: { data: "test" } };
  const key = "fileKey";
  const scoped = key + "-" + legacy;
  await run("requestKeyAccess");
  await assert.rejects(run("userSetSettings", { settings: { fileKey } }));
  await run("userSetSettings", { settings: { [scoped]: fileKey, unrelated: true } });
  assert.deepEqual(await run("userGetSettings"), { [scoped]: fileKey });
  assert.deepEqual(paramsFor("mergerSetting"), [
    { address: hybrid, action: "status", params: { key } },
    { address: hybrid, action: "request", params: { key } },
    { address: hybrid, action: "createSetting", params: { key, value: fileKey } },
    { address: hybrid, action: "getSetting", params: { key } }
  ]);
});

test("xID signatures use the selected signer and user documents stay on the personal Lockr", async () => {
  const { manager, paramsFor } = fixture();
  const run = manager.forOwner(await manager.create());
  await run("siteInfo");
  const prefix = "merged-EpixLockr/" + hybrid + "/";
  const path = "data/users/owner.epix/";
  const inner_path = path + "content.json";
  await run("dirList", { inner_path: "data/users", stats: true });
  await run("fileRules", [inner_path]);
  await run("ecdsaSign", ["message"]);
  await run("fileWrite", [path + "data.json", "e30="]);
  await run("siteSign", { inner_path, privatekey: null });
  await run("sitePublish", { inner_path, sign: false });
  await assert.rejects(run("siteSign", { inner_path, privatekey: "stored" }));
  await assert.rejects(run("fileWrite", ["data/users/other.epix/data.json", "e30="]));
  await assert.rejects(run("fileWrite", [path + "../data.json", "e30="]));
  assert.deepEqual(paramsFor("dirList"), [{ inner_path: prefix + "data/users", stats: true }]);
  assert.deepEqual(paramsFor("fileRules"), [[prefix + inner_path]]);
  assert.deepEqual(paramsFor("fileWrite"), [[prefix + path + "data.json", "e30="]]);
  assert.deepEqual(paramsFor("siteSign"), [{ inner_path: prefix + inner_path, privatekey: null }]);
  assert.deepEqual(paramsFor("ecdsaSign"), [["message"]]);
  assert.deepEqual(paramsFor("mergerSetting").map(x => x.action), ["status"]);
});

test("an existing index permission does not cause a download on refresh", async () => {
  const { manager, site, paramsFor } = fixture();
  site.settings.permissions.push("Merger:EpixLockrIndex");
  assert.equal(await manager.explore(), null);
  assert.deepEqual(paramsFor("mergerSiteAdd"), []);
  assert.deepEqual(paramsFor("fileGet"), []);
});

test("only explicit exploration adds the index, verifies its bytes and never adds listed Lockrs", async () => {
  const { manager, files, paramsFor } = fixture();
  const prefix = "merged-EpixLockrIndex/" + index + "/";
  const root = structuredClone(require("../scripts/index-starter/content.json"));
  root.files["lockrs.json"] = declaration(raw);
  root.settings.lockrsSha512 = root.files["lockrs.json"].sha512;
  files[prefix + "content.json"] = JSON.stringify(root);
  files[prefix + "removals.json"] = require("node:fs").readFileSync(
    require.resolve("../scripts/index-starter/removals.json"), "utf8");
  files[prefix + "lockrs.json"] = raw;
  assert.equal(await manager.explore(), null);
  assert.deepEqual(paramsFor("wrapperPermissionAdd"), []);
  assert.deepEqual(paramsFor("fileGet"), []);
  assert.deepEqual(await manager.explore(true), entries);
  assert.deepEqual(paramsFor("manifestGetVerified").map(p => p.inner_path), Array(2).fill(prefix + "content.json"));
  assert.deepEqual(paramsFor("fileGet").map(p => p.inner_path), [prefix + "removals.json", prefix + "lockrs.json"]);
  assert.ok(paramsFor("fileGet").every(p => p.required === false && p.max_bytes > 0));
  files[prefix + "lockrs.json"] = raw.replace("Gallery", "Changed");
  await assert.rejects(manager.explore(), /Index changed/);
  assert.deepEqual(paramsFor("wrapperPermissionAdd"), [["Merger:EpixLockrIndex"]]);
  assert.deepEqual(paramsFor("mergerSiteAdd"), [[index]]);
});

test("an index contains only unique Lockr addresses and display names", () => {
  assert.deepEqual(parseDirectory(raw), entries);
  for (const lockrs of [
    [entries[0], entries[0]], [{ address: "../" + legacy, name: "Invalid" }],
    [{ ...entries[0], name: "Hidden\u202e" }], [{ ...entries[0], files: ["image.jpg"] }]
  ]) {
    assert.throws(() => parseDirectory(JSON.stringify({ version: 1, lockrs })));
  }
});

test("the manager forwards xID key commands only for the approved Lockr, setting and linked signer", async () => {
  const { manager, paramsFor } = fixture();
  const run = manager.forOwner(await manager.create());
  const request = { address: hybrid, key: "fileKey", signer: legacy, value: "YQ==" };
  assert.equal((await run("siteInfo")).managedLockr, true);
  await assert.rejects(run("xidSeal", request), /allow access/);
  await run("requestKeyAccess");
  await run("siteInfo");
  for (const command of ["xidSeal", "xidOpen"]) {
    for (const change of [{ address: main }, { key: "other" }, { signer: hybrid }, { value: {} }, { extra: true }]) {
      await assert.rejects(run(command, { ...request, ...change }), /Invalid xID key request/);
    }
    await run(command, request);
    assert.deepEqual(paramsFor(command), [request]);
  }
});
