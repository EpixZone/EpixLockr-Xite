"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash, randomBytes } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { bech32 } = require("@scure/base");
const { Manager } = require("../spaces.js");
const { Publisher } = require("../scripts/watch_index.cjs");
const policy = require("../index-policy.js");
const { legacy, hybrid } = require("./lockrs.cjs");
const { address: main } = require("../scripts/starter/content.json");
const starter = require("../scripts/index-starter/content.json");
const { user_contents: rules } = require("../scripts/index-starter/data/users/content.json");
const index = starter.address;
const prefix = "merged-EpixLockrIndex/" + index + "/";
const target = { address: hybrid, name: "Private gallery" };
const other = { address: legacy, name: "Second listing" };

function declaration(raw) {
  return { size: Buffer.byteLength(raw), sha512: createHash("sha512").update(raw).digest("hex").slice(0, 64) };
}

function voter(n, alternate = false) {
  const key = Buffer.alloc(20, 2 * n + Number(alternate));
  return { xid_directory: "voter" + n + ".epix", auth_address: bech32.encode("epix", bech32.toWords(key)),
    cert_user_id: "voter" + n + "@xid.epix" };
}

// Only the wrapper is simulated. The manager opens the merged index, checks
// the registry and verifies the signed xID records via the real command adapter.
function fixture() {
  const site = { address: main, content: { ...require("../content.json"), address: main },
    settings: { permissions: ["Merger:EpixLockrIndex"] } };
  const root = structuredClone(starter);
  const files = new Map();
  const signatures = new Map();
  const names = new Set();
  const calls = [];
  let selected, storage = null;

  function list(item) {
    const raw = JSON.stringify({ version: 1, lockrs: [item, other] });
    root.files["lockrs.json"] = declaration(raw);
    root.settings.lockrsSha512 = root.files["lockrs.json"].sha512;
    files.set("lockrs.json", raw);
    files.set("content.json", JSON.stringify(root));
  }
  list(target);
  files.set("removals.json", readFileSync(require.resolve("../scripts/index-starter/removals.json"), "utf8"));

  function signature(payload, signer) {
    const sig = randomBytes(65).toString("base64");
    signatures.set(sig, { signer, payload });
    return sig;
  }

  function signUser(name) {
    const folder = "data/users/" + name + "/";
    const manifest = folder + "content.json";
    const data = declaration(files.get(folder + "data.json"));
    files.set(manifest, JSON.stringify({ address: index, inner_path: manifest, cert_auth_type: "xid",
      cert_user_id: name.slice(0, -5) + "@xid.epix", files: { "data.json": data } }));
    names.add(name);
  }

  function seed(n, reason, { alternate, tamper } = {}) {
    const { xid_directory: name, auth_address: author } = voter(n, alternate);
    const path = "data/users/" + name + "/data.json";
    const messages = files.has(path) ? JSON.parse(files.get(path)).messages : [];
    const id = randomBytes(32).toString("hex");
    const sent_at = 1_750_000_000 + n;
    const room = "epix-lockr-index/1/report";
    const text = JSON.stringify({ removedKey: policy.targetKey(target.address), reason });
    const payload = JSON.stringify(["Epix Lockr public message", 1, index, name, author, id, room, text, sent_at]);
    const item = { author, id, sent_at, room, text, signature: signature(payload, author) };
    messages.push(tamper ? tamper(item) : item);
    files.set(path, JSON.stringify({ version: 1, lockr: index, xid: name, messages }));
    signUser(name);
  }

  function read(command, path, params) {
    if (command === "dirList") {
      assert.equal(path, "data/users");
      return [...names].map(name => ({ name, is_dir: true }));
    }
    if (command === "fileRules") {
      const name = path.split("/")[2];
      return { user_address: name, signers: [name], cert_signers: rules.cert_signers };
    }
    assert.equal(command, path.endsWith("content.json") ? "manifestGetVerified" : "fileGet");
    if (command === "fileGet") assert.equal(params.required, false);
    const raw = files.get(path) ?? null;
    if (raw !== null) assert.ok(Buffer.byteLength(raw) <= params.max_bytes);
    return raw;
  }

  function write(command, path, params) {
    const name = selected.xid_directory;
    const folder = "data/users/" + name + "/";
    if (command === "siteSign" || command === "sitePublish") {
      assert.equal(path, folder + "content.json");
      if (command === "siteSign") {
        assert.equal(params.privatekey, null);
        signUser(name);
      } else assert.equal(params.sign, false);
      return "ok";
    }
    assert.equal(path, folder + "data.json");
    if (command === "fileWrite") assert.equal(files.has(path), false);
    else {
      assert.equal(command, "fileWriteSign");
      assert.equal(Buffer.from(params.expected_base64, "base64").toString(), files.get(path));
    }
    files.set(path, Buffer.from(params.content_base64 ?? params[1], "base64").toString());
    if (command === "fileWriteSign") signUser(name);
    return "ok";
  }

  async function call(command, params) {
    calls.push([command, params]);
    switch (command) {
      case "siteInfo": return site;
      case "mergerSiteList":
        return { [index]: { address: index, content: root, settings: { serving: true, own: false }, ...selected } };
      case "wrapperGetLocalStorage": return storage;
      case "wrapperSetLocalStorage": storage = params; return "ok";
      case "xidResolveName": {
        const local = params[0].slice(0, -5);
        const n = Number(local.slice(5));
        const identities = [voter(n), voter(n, true)].map(key =>
          ({ address: key.auth_address, active: true, revoked_at: 0, revoked_at_time: 0 }));
        return { name: local, tld: "epix", identities };
      }
      case "ecdsaSign":
        assert.equal(params.length, 1);
        return signature(params[0], selected.auth_address);
      case "ecdsaVerify": {
        const proof = signatures.get(params[2]);
        return proof?.payload === params[0] && proof.signer === params[1];
      }
    }
    const fullPath = Array.isArray(params) ? params[0] : params.inner_path;
    assert.ok(fullPath?.startsWith(prefix), "Unexpected " + command + " outside the merged index");
    const path = fullPath.slice(prefix.length);
    if (["fileWrite", "fileWriteSign", "siteSign", "sitePublish"].includes(command)) return write(command, path, params);
    return read(command, path, params);
  }

  const paramsFor = command => calls.filter(([cmd]) => cmd === command).map(([, params]) => params);
  const direct = policy.commands(call, index);
  const readIndex = (cmd, params) => cmd === "siteBadFiles" ? [] : direct(cmd, params);
  return { manager: new Manager(call, site), readIndex, files, seed, list, paramsFor, select(user) { selected = user; } };
}

for (const [remove, keep, removed] of [[10, 4, false], [10, 3, true], [9, 0, false], [12, 4, true]]) {
  test("a visitor sees the index decision for " + remove + " removal votes and " + keep + " keep votes", async () => {
    const f = fixture();
    for (let i = 1; i <= remove; i++) f.seed(i, ["abuse", "malware", "scam"][i % 3]);
    for (let i = 1; i <= keep; i++) f.seed(remove + i, "keep");
    assert.deepEqual(await f.manager.explore(), removed ? [other] : [target, other]);
    assert.deepEqual(f.manager.ballot(target), { remove, total: remove + keep, removed, own: undefined });
    await assert.rejects(f.manager.vote(target, "keep"), /linked xID/);
    for (const cmd of ["ecdsaSign", "fileWrite", "fileNeed", "mergerSiteAdd"]) assert.deepEqual(f.paramsFor(cmd), []);
  });
}

test("extra linked keys, invalid signatures and malformed rows cannot tip a decision", async () => {
  const f = fixture();
  for (let i = 1; i <= 9; i++) f.seed(i, "abuse");
  f.seed(1, "scam", { alternate: true });
  f.seed(2, "abuse", { tamper: () => null });
  f.seed(10, "keep", { tamper: item => ({ ...item, text: item.text.replace("keep", "malware") }) });
  assert.deepEqual(await f.manager.explore(), [target, other]);
  assert.deepEqual(f.manager.ballot(target), { remove: 9, total: 9, removed: false, own: undefined });
});

test("the manager signs a digest-only report through the merged index without downloading a Lockr", async () => {
  const f = fixture();
  f.select(voter(7));
  await f.manager.explore();
  const renamed = { ...target, name: "Another name" };
  await assert.rejects(f.manager.vote(renamed, "malware"), /no longer available/);
  assert.deepEqual(f.paramsFor("ecdsaSign"), []);
  assert.deepEqual(await f.manager.vote(target, "scam"), { publish: { status: "published" } });
  const folder = "data/users/voter7.epix/";
  const path = folder + "data.json";
  const raw = f.files.get(path);
  const [item] = JSON.parse(raw).messages;
  assert.deepEqual(JSON.parse(item.text), { removedKey: policy.targetKey(target.address), reason: "scam" });
  for (const value of [raw, ...f.paramsFor("ecdsaSign").flat()]) {
    for (const secret of [target.name, target.address, "epix://", "http://", "https://"]) assert.ok(!value.includes(secret));
  }
  assert.equal(f.paramsFor("fileWrite")[0][0], prefix + path);
  assert.deepEqual(f.paramsFor("sitePublish"), [{ inner_path: prefix + folder + "content.json", sign: false }]);
  f.list(renamed);
  f.select(voter(7, true));
  await f.manager.explore();
  assert.equal(f.manager.ballot(renamed).own, "scam");
  await assert.rejects(f.manager.vote(renamed, "keep"), /already voted/);
  assert.equal(f.files.get(path), raw);
  await f.manager.vote(other, "keep");
  assert.equal(f.paramsFor("fileWriteSign")[0].inner_path, prefix + path);
  await f.manager.explore();
  assert.equal(f.manager.ballot(other).own, "keep");
  assert.equal(f.manager.ballot(renamed).own, "scam");
  for (const cmd of ["fileNeed", "mergerSiteAdd", "wrapperPermissionAdd"]) assert.deepEqual(f.paramsFor(cmd), []);
});
test("the publisher checks a complete quorum twice and retries delivery without signing again", async () => {
  const f = fixture();
  const worker = new Publisher();
  let signed, attempts = 0;
  const release = {
    pending: digest => signed?.rootSha512 === digest,
    sign(report) {
      assert.equal(signed, undefined);
      signed = report;
    },
    deliver(digest) {
      assert.equal(digest, signed.rootSha512);
      attempts++;
      if (attempts === 1) throw new Error("offline");
      const raw = JSON.stringify({ version: 1, lockrs: [other] });
      const root = JSON.parse(f.files.get("content.json"));
      root.files["lockrs.json"] = declaration(raw);
      root.settings.lockrsSha512 = root.files["lockrs.json"].sha512;
      f.files.set("lockrs.json", raw);
      f.files.set("content.json", JSON.stringify(root));
      return declaration(f.files.get("content.json")).sha512;
    }
  };
  const tick = () => worker.tick(f.readIndex, index, release);
  for (let i = 1; i <= 10; i++) f.seed(i, "abuse");
  const rootSha512 = declaration(f.files.get("content.json")).sha512;
  assert.match(await tick(), /Confirming/);
  for (let i = 11; i <= 14; i++) f.seed(i, "keep");
  assert.match(await tick(), /No changes/);
  for (let i = 15; i <= 16; i++) f.seed(i, "scam");
  assert.match(await tick(), /Confirming/);
  const missing = (cmd, p) => cmd === "siteBadFiles" ? ["data/users/voter9.epix/data.json"] : f.readIndex(cmd, p);
  await assert.rejects(worker.tick(missing, index, release), /still syncing/);
  assert.match(await tick(), /Confirming/);
  assert.equal(signed, undefined);
  await assert.rejects(tick(), /offline/);
  assert.deepEqual(signed, { address: index, rootSha512, removedKeys: [policy.targetKey(target.address)] });
  assert.match(await new Publisher().tick(f.readIndex, index, release), /Verified/);
  assert.match(await tick(), /No changes/);
  assert.equal(attempts, 2);
  for (const command of ["wrapperGetLocalStorage", "fileWrite", "siteSign"]) assert.deepEqual(f.paramsFor(command), []);
});
