"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { Manager } = require("../spaces.js");
const { guardChanges } = require("../sales.js");
const { legacy, hybrid } = require("./lockrs.cjs");
const { address: main } = require("../scripts/starter/content.json");
const template = require("../content.json");
const index = template.lockr_directory;
const entries = [{ address: legacy, name: "Café" }, { address: hybrid, name: "Gallery" }];
const { targetKey } = require("../index-policy.js");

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
      case "communityIndexList": return files.directory;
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
  await first("sitePublishStatus", { inner_path: "content.json", sha512: "a".repeat(64) });
  await assert.rejects(first("sitePublishStatus", { inner_path: "content.json", sha512: "wrong" }));
  await assert.rejects(first("sitePublishStatus", { inner_path: chunk, sha512: "a".repeat(64) }));
  await assert.rejects(first("fileWrite", ["../data/catalog.json", "e30="]));
  await assert.rejects(first("sitePublish", { inner_path: "content.json", sign: true }));
  assert.deepEqual(calls.slice(start), [
    ["fileWrite", [prefix + "data/catalog.json", "e30="]],
    ["fileWrite", ["merged-EpixLockr/" + hybrid + "/" + chunk, "YQ=="]],
    ["fileDelete", [prefix + chunk]],
    ["siteSign", { inner_path: prefix + "content.json", privatekey: "stored", keep_missing: true }],
    ["sitePublish", { inner_path: prefix + "content.json", sign: false }],
    ["sitePublishStatus", { inner_path: prefix + "content.json", sha512: "a".repeat(64) }]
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
  const chunk = "data/objects/" + "b".repeat(32) + "/7.bin";
  await run("fileTransferStats", { inner_path: chunk, offset: 42 });
  assert.deepEqual(paramsFor("fileTransferStats").at(-1), { inner_path: prefix + chunk, offset: 42 });
  await assert.rejects(run("fileTransferStats", { inner_path: "data/users/file.txt" }));
  await assert.rejects(run("fileTransferStats", { inner_path: "data/permissions/groups.json" }));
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

test("only explicit exploration adds the index and never adds listed Lockrs", async () => {
  const { manager, files, paramsFor } = fixture();
  const xid = "editor.epix";
  files.directory = {
    version: 1, minimum: 10, percent: 75, counts: {},
    entries: entries.map(({ address, name }) => ({
      address, key: targetKey(address), xid, slot: "listing", value: { name }
    }))
  };
  assert.equal(await manager.explore(), null);
  assert.deepEqual(paramsFor("wrapperPermissionAdd"), []);
  assert.deepEqual(paramsFor("communityIndexList"), []);
  assert.deepEqual(await manager.explore(true), entries.map(item => ({ ...item, xid })));
  assert.deepEqual(paramsFor("communityIndexList"), [
    { inner_path: "merged-EpixLockrIndex/" + index + "/content.json" }
  ]);
  files.directory = null;
  await assert.rejects(manager.explore(), /verify the Lockr index/);
  assert.equal(manager.moderation, null);
  assert.deepEqual(paramsFor("fileGet"), []);
  assert.deepEqual(paramsFor("manifestGetVerified"), []);
  assert.deepEqual(paramsFor("wrapperPermissionAdd"), [["Merger:EpixLockrIndex"]]);
  assert.deepEqual(paramsFor("mergerSiteAdd"), [[index]]);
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

test("resumable transfers stay bound to the selected merged Lockr and a passive destination", async () => {
  const { manager, paramsFor } = fixture();
  const run = manager.forOwner(legacy);
  await run("siteInfo");
  await run("serverInfo");
  assert.deepEqual(paramsFor("serverInfo"), [{}]);
  const path = "data/public/objects/ab/" + "ab".repeat(16) + ".bin";
  const params = { inner_path: path, upload_id: "cd".repeat(16), size: 2 ** 40 };
  const actions = ["begin", "read", "append", "finish", "cancel"];
  for (const action of actions) await run("fileUpload", { ...params, action });
  assert.deepEqual(paramsFor("fileUpload"), actions.map(action => ({
    ...params, action, inner_path: "merged-EpixLockr/" + legacy + "/" + path
  })));
  for (const inner_path of ["data/users/notes.txt", "../public/photo.jpg", "data/public/app.js",
    "merged-EpixLockr/" + hybrid + "/" + path]) {
    await assert.rejects(run("fileUpload", { ...params, action: "begin", inner_path }), /Unsupported/);
  }
  await assert.rejects(run("fileUpload", { ...params, action: "replace" }), /Unsupported/);
});

test("bulk pins target only payload paths in the managed personal Lockr", async () => {
  const { manager, paramsFor } = fixture();
  const run = manager.forOwner(legacy);
  await run("siteInfo");
  const paths = ["data/public/Reading/Index.pdf", "data/objects/" + "f".repeat(32) + "/1.bin"];
  const request = { address: legacy, inner_path: paths };
  for (const action of ["optionalFilePin", "optionalFileUnpin"]) {
    await run(action, request);
    await assert.rejects(run(action, { ...request, address: hybrid }), /this Lockr/);
    for (const inner_path of [[], [null], ["content.json"], [...paths, "../a"], ["data/public/a/content.json"],
      ["merged-EpixLockr/" + hybrid + "/" + paths[0]], Array(257).fill(paths[0])]) {
      await assert.rejects(run(action, {address: legacy, inner_path}), /this Lockr/);
    }
    assert.deepEqual(paramsFor(action), [request]);
  }
});

test("Explorer access stays inside the active personal Lockr and its own import folders", async () => {
  const { manager, paramsFor } = fixture();
  const run = manager.forOwner(legacy);
  await run("siteInfo");
  const prefix = "merged-EpixLockr/" + legacy + "/";
  const inbox = "imports/" + "a".repeat(32);
  for (const [source, inner_path] of [["inbox", inbox], ["public", "data/public/Albums"]]) {
    await run("fileImport", { action: "list", source, inner_path });
    assert.equal(paramsFor("fileImport").at(-1).inner_path, prefix + inner_path);
  }
  for (const inner_path of [inbox, "data/public/objects/aa", "data/users/keys", "data/public/../private", "../x", prefix + inbox]) {
    await assert.rejects(run("fileImport", { action: "list", source: "public", inner_path }));
  }
  await assert.rejects(run("fileImport", { action: "read", source: "public", inner_path: "data/public/Albums" }));
  await assert.rejects(run("fileImport", { action: "list", source: "inbox", inner_path: inbox + "/../private" }));
});

test("consuming an original is restricted to a managed inbox and the local encrypted object tree", async () => {
  const { manager, paramsFor } = fixture();
  const run = manager.forOwner(legacy);
  await run("siteInfo");
  const args = { action: "consume", source: "inbox", inner_path: "imports/" + "a".repeat(32),
    stored_path: "data/public/objects/cc/" + "c".repeat(32) + ".bin" };
  await run("fileImport", args);
  assert.deepEqual(paramsFor("fileImport")[0], { ...args, inner_path: "merged-EpixLockr/" + legacy + "/" + args.inner_path });
  await assert.rejects(run("fileImport", { ...args, source: "public", inner_path: "data/public/Photos" }));
  for (const stored_path of ["data/public/Photos/file.jpg", "../data/private", "merged-EpixLockr/" + hybrid + "/" + args.stored_path]) {
    await assert.rejects(run("fileImport", { ...args, stored_path }));
  }
});

test("creator approvals stay scoped to the managed Lockr and its selected signer", async () => {
  const { manager, paramsFor, sites } = fixture();
  const run = manager.forOwner(await manager.create());
  await run("siteInfo");
  const subject = { source: hybrid, scope: "epix-lockr-file-v1", id: "ab".repeat(16), revision: "cd".repeat(32) };
  const request = { subject, kind: "xid", xid: "owner.epix", author: legacy };
  for (const change of [{ source: legacy }, { scope: "other" }, { id: "invalid" },
    { revision: "invalid" }, { title: "private" }]) {
    const altered = { ...subject, ...change };
    await assert.rejects(run("wrapperCreatorSign", { kind: "wallet", subject: altered }));
    await assert.rejects(run("creatorVerify", { subject: altered, proof: {} }));
  }
  for (const change of [{ kind: "other" }, { kind: "wallet" }, { author: hybrid }, { xid: "reader.epix" }]) {
    await assert.rejects(run("wrapperCreatorSign", { ...request, ...change }));
  }
  await run("wrapperCreatorSign", request);
  delete sites[hybrid].xid_directory;
  await run("siteInfo");
  await assert.rejects(run("wrapperCreatorSign", request));
  const wallet = { kind: "wallet", subject };
  const verify = { subject, proof: { v: 2, kind: "wallet" } };
  await run("wrapperCreatorSign", wallet);
  await run("creatorVerify", verify);
  assert.deepEqual(paramsFor("wrapperCreatorSign"), [request, wallet]);
  assert.deepEqual(paramsFor("creatorVerify"), [verify]);
});

const directoryPath = "data/purchases/ledger.json";
const offerPage = prefix => "data/purchases/pages/o-" + prefix + ".json";
const item = n => ({ id: n.toString(16).padStart(32, "0"), sha512: "abc", envelope: {} });
const listing = { offer: { id: "0x" + "2".repeat(64) }, next: 0 };

async function managedSales() {
  const { manager, files, paramsFor } = fixture();
  await manager.connect();
  const cmd = manager.forOwner(legacy);
  const site = await cmd("siteInfo");
  const target = path => "merged-EpixLockr/" + legacy + "/" + path;
  const directory = offers => { files[target(directoryPath)] = JSON.stringify({ version: 2, offers }); };
  const check = (batch, next = []) => guardChanges({ cmd, site }, batch, next);
  function page(prefix, value) {
    const text = JSON.stringify(value);
    files[target(offerPage(prefix))] = text;
    return { ...declaration(text), b3: "b".repeat(64) };
  }
  function tree(offers) {
    files[target(directoryPath)] = JSON.stringify({ version: 3, offers });
  }
  return { cmd, files, paramsFor, target, directory, check, page, tree };
}

test("managed replacements read each matching local offer page once and stop at a listed file", async () => {
  const { files, paramsFor, target, directory, check } = await managedSales();
  // Truncated SHA-512 routes are 98b6, 9f7d, 1b4a and 520a respectively.
  const batch = [item(0), item(1), item(3), item(2)];
  directory(["d4", "1b", "9", "520a"]);
  files[target(offerPage("9"))] = JSON.stringify({ [item(8).id]: listing });
  files[target(offerPage("1b"))] = JSON.stringify({ [item(7).id]: listing });
  files[target(offerPage("520a"))] = JSON.stringify({ [item(2).id]: listing });
  await check(batch, [...batch]);
  assert.deepEqual(paramsFor("fileGet"), []);
  await assert.rejects(check(batch, [{ ...item(2), sha512: "changed" }]), /personal Lockr/);
  const reads = paramsFor("fileGet");
  assert.deepEqual(reads.map(row => row.inner_path), [directoryPath, ...["9", "1b", "520a"].map(offerPage)].map(target));
  assert.ok(reads.every(row => row.required === false));
  assert.ok(reads.slice(1).every(row => row.max_bytes === 512 * 1024));
});

test("a manager can only read local sale directories and offer pages", async () => {
  const { cmd } = await managedSales();
  for (const path of [directoryPath, offerPage("9")]) {
    await assert.rejects(cmd("fileGet", { inner_path: path, required: true }));
    await assert.rejects(cmd("fileNeed", [path]));
    await assert.rejects(cmd("fileWrite", [path, "e30="]));
    await assert.rejects(cmd("fileDelete", [path]));
  }
  for (const path of ["data/purchases/pages/g-9.json", offerPage("A"), offerPage("a".repeat(65)), offerPage("../9")]) {
    await assert.rejects(cmd("fileGet", { inner_path: path, required: false }));
  }
});

test("empty directories and unmatched routes require no offer page and old listings remain protected", async () => {
  const { files, paramsFor, target, directory, check } = await managedSales();
  directory([]);
  await check([item(0)]);
  directory(["1b", "9f"]);
  await check([item(0)]);
  files[target(directoryPath)] = "{}";
  await check([item(0)]);
  files[target(directoryPath)] = JSON.stringify({ [item(0).id]: listing });
  await assert.rejects(check([item(0)]), /personal Lockr/);
  assert.deepEqual(paramsFor("fileGet").map(row => row.inner_path), Array(4).fill(target(directoryPath)));
});

test("broken sales routes or missing, oversized and misrouted pages prevent deletion", async () => {
  const { files, target, directory, check } = await managedSales();
  const reject = () => assert.rejects(check([item(0)]), /Refresh the sales directory/);
  for (const routes of [null, ["9", "9"], ["98", "9"], ["9F"], [9], ["a".repeat(65)], ["../"]]) {
    directory(routes);
    await reject();
  }
  directory(["9"]);
  await reject();
  const oversized = { [item(8).id]: { ...listing, text: "é".repeat(262144) } };
  const tooMany = Object.fromEntries(Array.from({ length: 257 }, (_, i) => [item(i).id, listing]));
  const wrongItem = { [item(8).id]: { offer: { ...listing.offer, subject: { id: item(0).id } }, next: 0 } };
  for (const page of [null, [], {}, { [item(2).id]: listing }, { [item(8).id]: {} }, oversized, tooMany, wrongItem]) {
    files[target(offerPage("9"))] = JSON.stringify(page);
    await reject();
  }
  files[target(offerPage("9"))] = "{";
  await reject();
});

function branch(children) {
  return { epix_index: 1, files_optional: children };
}

test("managed edits follow only matching offer branches and read a shared index once", async () => {
  const { target, page, tree, paramsFor, check } = await managedSales();
  const leaf = page("98b", { [item(0).id]: listing });
  const middle = page("98", branch({ "pages/o-98b.json": leaf }));
  // Only 98b is listed. The 90 branch is absent on disk and must stay unread.
  tree({ 9: page("9", branch({ "pages/o-98.json": middle, "pages/o-90.json": leaf })) });
  await assert.rejects(check([item(1), item(0)]), /personal Lockr/);
  const reads = paramsFor("fileGet");
  assert.deepEqual(reads.map(row => row.inner_path), [directoryPath, ...["9", "98", "98b"].map(offerPage)].map(target));
  assert.ok(reads.every(row => row.required === false));
  await check([item(1)]);
});

test("a stale or missing offer branch blocks an edit even if the leaf still parses", async () => {
  const { files, target, tree, page, check } = await managedSales();
  const leaf = page("98", { [item(0).id]: listing });
  const root = page("9", branch({ "pages/o-98.json": leaf }));
  const reject = () => assert.rejects(check([item(0)]), /Refresh the sales directory/);
  tree({ 9: { ...root, size: root.size + 1 } });
  await reject();
  tree({ 9: root });
  page("98", { [item(0).id]: { ...listing, next: 1 } });
  await reject();
  delete files[target(offerPage("98"))];
  await reject();
  page("9", branch({ "pages/o-97.json": leaf }));
  await reject();
});

test("a recursive offer index cannot point to a grant, skip a level or loop", async () => {
  const { page, tree, check, paramsFor, target } = await managedSales();
  const reject = () => assert.rejects(check([item(0)]), /Refresh the sales directory/);
  const leaf = page("98", { [item(0).id]: listing });
  for (const offers of [[], { 98: leaf }, { 9: { ...leaf, b3: "bad" } }, { 9: { ...leaf, size: 524289 } }]) {
    tree(offers);
    await reject();
  }
  for (const path of ["pages/g-98.json", "pages/o-98b.json", "pages/o-9.json", "pages/o-88.json", "../o-98.json"]) {
    tree({ 9: page("9", branch({ [path]: leaf })) });
    await reject();
  }
  for (const invalid of [branch({}), branch(null), { ...branch({ "pages/o-98.json": leaf }), other: 1 }]) {
    tree({ 9: page("9", invalid) });
    await reject();
  }
  const allowed = [directoryPath, offerPage("9")].map(target);
  assert.ok(paramsFor("fileGet").every(row => allowed.includes(row.inner_path)));
});
