"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const policy = require("../index-policy.js");
const Registry = require("../vendor/RemovalRegistry.js");
const { parseDirectory } = require("../spaces.js");
const { legacy, hybrid } = require("./lockrs.cjs");
const starter = require("../scripts/index-starter/content.json");
const authority = starter.address;
const policyId = "epix-xite-removal-v1";
const alice = { xid_directory: "alice.epix", auth_address: legacy, cert_user_id: "alice@xid.epix" };
const site = { address: authority, settings: { serving: true }, content: { address: authority, merged_type: "EpixLockrIndex" } };
const first = { name: "Hidden gallery", address: legacy };
const second = { name: "Another listing", address: hybrid };

// Fixed vectors from EpixSites' address policy. Check both address formats
// without deriving the expected keys from the implementation under test.
const legacyKey = "c8a0a46cce146ea7105b0e42dfb9f5d6429335c8316e9464c36fc159b08daba0";
const hybridKey = "f1a217cb826011a0f7a7cab32405eb8fd02a6ed9ceb17e7616eba3019f767c3a";

function record(overrides = {}) {
  return { authority, policyId, subjectKind: "address", removedKey: legacyKey, action: "remove",
    reasonCode: "scam", decisionId: "R-one", revision: 1, ...overrides };
}

function snapshot(records = [record()], sequence = 2) {
  return Registry.buildSnapshot({ authority, policyId, records, sequence, issuedAt: 1_700_000_000, expiresAt: 0 });
}

function declaration(raw) {
  return { size: Buffer.byteLength(raw), sha512: createHash("sha512").update(raw).digest("hex").slice(0, 64) };
}

function files(data = snapshot()) {
  const root = structuredClone(starter);
  const listings = JSON.stringify({ version: 1, lockrs: [first, second] });
  const removals = JSON.stringify(data);
  root.settings.removals.checkpoint = structuredClone(data.checkpoint);
  root.files["lockrs.json"] = declaration(listings);
  root.settings.lockrsSha512 = root.files["lockrs.json"].sha512;
  root.files["removals.json"] = declaration(removals);
  return { root, listings, removals };
}

function localStorage(initial = null) {
  const state = { storage: initial, writes: [] };
  state.call = async (command, params) => {
    if (command === "wrapperGetLocalStorage") return structuredClone(state.storage);
    assert.equal(command, "wrapperSetLocalStorage");
    state.storage = structuredClone(params);
    state.writes.push(state.storage);
    return "ok";
  };
  return state;
}

test("Lockr commits to the same legacy and hybrid address keys as EpixSites", () => {
  for (const [address, key] of [[legacy, legacyKey], [hybrid, hybridKey]]) {
    assert.equal(policy.targetKey(address), key);
    assert.equal(policy.targetKey(address.toUpperCase()), key);
    for (const invalid of [address + "/file", "epix://" + address, "E" + address.slice(1), address.slice(1)]) {
      assert.throws(() => policy.targetKey(invalid));
    }
  }
});

test("a complete registry must match the signed checkpoint, authority and policy", () => {
  const data = snapshot();
  const { root, removals } = files(data);
  const accepted = policy.registryFor(root, removals);
  assert.deepEqual(accepted.records, [record()]);
  for (const mutate of [
    copy => { copy.records[0].reasonCode = "abuse"; },
    copy => { copy.records[0].url = "epix://" + legacy; },
    copy => { copy.records.length = 0; },
    copy => { copy.checkpoint.root = "f".repeat(64); },
    copy => { copy.checkpoint.sequence++; }
  ]) {
    const changed = structuredClone(data);
    mutate(changed);
    assert.throws(() => policy.registryFor(root, JSON.stringify(changed)));
  }
  for (const mutate of [
    copy => { copy.address = hybrid; },
    copy => { copy.settings.removals.policyId = "other"; },
    copy => { copy.settings.removals.snapshot = "other.json"; },
    copy => { delete copy.settings.removals.checkpoint; }
  ]) {
    const changed = structuredClone(root);
    mutate(changed);
    assert.throws(() => policy.registryFor(changed, removals));
  }
});

test("a valid registry for individual items or reinstatements is outside the index policy", () => {
  for (const changes of [{ subjectKind: "item" }, { action: "reinstate", reasonCode: "reinstated" }]) {
    const { root, removals } = files(snapshot([record(changes)]));
    assert.throws(() => policy.registryFor(root, removals));
  }
});

test("a changed manifest, mismatched file pin, unavailable vote scan or changed xID blocks projection", async () => {
  for (const fault of ["root", "registry", "listing", "pin", "votes", "signer"]) {
    const { root, listings, removals } = files();
    if (fault === "pin") root.settings.lockrsSha512 = "1".repeat(64);
    let manifests = 0, sites = 0;
    async function cmd(command, args) {
      if (command === "siteInfo") return ++sites === 2 && fault === "signer" ? { ...site, ...alice } : site;
      if (command === "manifestGetVerified") {
        if (++manifests === 2 && fault === "root") root.modified++;
        return JSON.stringify(root);
      }
      if (command === "dirList") return fault === "votes" ? null : [];
      assert.equal(command, "fileGet");
      assert.equal(args.required, false);
      if (args.inner_path === "removals.json") return fault === "registry" ? removals.replace("scam", "spam") : removals;
      assert.equal(args.inner_path, "lockrs.json");
      return fault === "listing" ? listings.replace("Hidden", "Public") : listings;
    }
    await assert.rejects(policy.read(cmd, authority, parseDirectory), /index|changed/i, fault);
  }
});

test("history persists only the rollback floor and sorted digests and ignores votes for unlisted keys", async () => {
  const { root, removals } = files();
  const registry = policy.registryFor(root, removals);
  const history = new policy.History(authority);
  const prefs = localStorage({ layout: "grid" });
  const counts = new Map([[hybridKey, { removed: true, own: "abuse" }], ["a".repeat(64), { removed: true }]]);
  const state = { entries: [first, second], registry, counts };
  assert.deepEqual(await policy.project(state, history, prefs.call), []);
  const { sequence, root: digest } = registry.checkpoint;
  assert.deepEqual(prefs.storage, { layout: "grid", [history.key]: { sequence, root: digest, keys: [legacyKey, hybridKey] } });
  const raw = JSON.stringify(prefs.writes);
  for (const value of [legacy, hybrid, first.name, second.name, "scam", "abuse", "epix://"]) assert.ok(!raw.includes(value));
  const refreshed = { ...state, entries: [{ ...second, name: "Renamed" }], counts: new Map() };
  assert.deepEqual(await policy.project(refreshed, new policy.History(authority), prefs.call), []);
  assert.equal(prefs.writes.length, 1);
});

test("persisted and in-memory floors reject rollback and conflicting roots at the same sequence", async () => {
  const history = new policy.History(authority);
  const prefs = localStorage();
  const { checkpoint } = snapshot();
  await history.remember(prefs.call, checkpoint, [legacyKey]);
  for (const stale of [snapshot([], 1).checkpoint, snapshot([], checkpoint.sequence).checkpoint]) {
    await assert.rejects(new policy.History(authority).remember(prefs.call, stale, []), /out of date/);
    await assert.rejects(history.remember(localStorage().call, stale, []), /out of date/);
  }
  const newer = snapshot([], checkpoint.sequence + 1).checkpoint;
  assert.deepEqual(await history.remember(prefs.call, newer, [hybridKey]), new Set([legacyKey, hybridKey]));
  assert.equal(prefs.writes.length, 2);
});

test("corrupted preferences never authorize rewriting the rollback floor", async () => {
  const history = new policy.History(authority);
  const { checkpoint } = snapshot();
  const floor = { sequence: checkpoint.sequence, root: checkpoint.root, keys: [legacyKey] };
  for (const patch of [{ root: null }, { sequence: -1 }, { keys: [legacy] }, { keys: "not a list" }]) {
    const prefs = localStorage({ [history.key]: { ...floor, ...patch } });
    await assert.rejects(history.remember(prefs.call, checkpoint, []));
    assert.equal(prefs.writes.length, 0);
  }
});

function wrapper() {
  const f = { site: { ...site, ...alice }, calls: [] };
  f.cmd = policy.commands(async (command, params) => {
    if (command === "mergerSiteList") return { [authority]: f.site };
    f.calls.push([command, params]);
    return "ok";
  }, authority);
  return f;
}

test("reads use the index prefix, verify manifests and never request a personal Lockr", async () => {
  const f = wrapper();
  f.site = site;
  await f.cmd("siteInfo");
  const prefix = "merged-EpixLockrIndex/" + authority + "/";
  const voter = "data/users/alice.epix/content.json";
  await f.cmd("manifestGetVerified", { inner_path: "content.json", max_bytes: 1024 });
  await f.cmd("fileGet", { inner_path: voter, required: false, max_bytes: 512 });
  await f.cmd("fileGet", { inner_path: "lockrs.json", required: false, max_bytes: 256 });
  assert.deepEqual(f.calls, [
    ["manifestGetVerified", { inner_path: prefix + "content.json", max_bytes: 1024 }],
    ["manifestGetVerified", { inner_path: prefix + voter, max_bytes: 512 }],
    ["fileGet", { inner_path: prefix + "lockrs.json", required: false, max_bytes: 256 }]
  ]);
});

test("the wrapper refuses anonymous, cross-voter, owner and unrelated file operations", async () => {
  const f = wrapper();
  const mine = "data/users/alice.epix/data.json";
  const manifest = "data/users/alice.epix/content.json";
  await assert.rejects(f.cmd("fileWrite", [mine, "e30="]));
  await f.cmd("siteInfo");
  for (const [command, params] of [
    ["fileWrite", ["data/users/bob.epix/data.json", "e30="]],
    ["fileWrite", ["lockrs.json", "e30="]],
    ["fileWriteSign", { inner_path: mine, privatekey: "stored", expected_base64: "" }],
    ["fileWriteSign", { inner_path: mine }],
    ["siteSign", { inner_path: manifest, privatekey: "stored" }],
    ["siteSign", { inner_path: "content.json" }],
    ["sitePublish", { inner_path: manifest, sign: true }],
    ["sitePublish", { inner_path: "data/users/bob.epix/content.json", sign: false }],
    ["fileGet", { inner_path: "data/catalog.json", required: false }],
    ["fileGet", { inner_path: "content.json", required: false }],
    ["fileGet", { inner_path: mine, required: true }],
    ["fileGet", { inner_path: "data/users/../data.json", required: false }],
    ["fileNeed", { inner_path: mine }],
    ["fileDelete", [mine]],
    ["dirList", { inner_path: "data/users/alice.epix", stats: true }]
  ]) await assert.rejects(f.cmd(command, params), /Unsupported index/);
  f.site = site;
  await f.cmd("siteInfo");
  await assert.rejects(f.cmd("fileWrite", [mine, "e30="]));
  assert.deepEqual(f.calls, []);
});

test("the wrapper rejects other merged types, substituted addresses and disconnected sites", async () => {
  const f = wrapper();
  for (const invalid of [{ ...site, address: legacy }, { ...site, content: { address: authority, merged_type: "EpixLockr" } },
    { ...site, content: { ...site.content, address: hybrid } }, { ...site, settings: { serving: false } }]) {
    f.site = invalid;
    await assert.rejects(f.cmd("siteInfo"), /index/);
  }
  assert.deepEqual(f.calls, []);
});

function ballot() {
  const text = JSON.stringify({ removedKey: hybridKey, reason: "keep" });
  return ["Epix Lockr public message", 1, authority, alice.xid_directory, alice.auth_address,
    "1".repeat(64), "epix-lockr-index/1/report", text, Math.floor(Date.now() / 1000)];
}

test("the signing adapter accepts only one ballot from the connected index and selected signer", async () => {
  const f = wrapper();
  const valid = JSON.stringify(ballot());
  await assert.rejects(f.cmd("ecdsaSign", [valid]));
  await f.cmd("siteInfo");
  for (const [position, value] of [[0, "Other message"], [1, 2], [2, hybrid], [3, "bob.epix"],
    [4, "epix1dashanwfts3qcflekhmkvcz66ss4kxz2tr2k6g"], [5, "bad id"], [6, "epix-files/1/comment"],
    [7, JSON.stringify({ removedKey: hybridKey, reason: "abuse", note: "private" })],
    [7, JSON.stringify({ removedKey: hybridKey, reason: "withdraw" })], [8, 0]]) {
    const changed = ballot();
    changed[position] = value;
    await assert.rejects(f.cmd("ecdsaSign", [JSON.stringify(changed)]));
  }
  await assert.rejects(f.cmd("ecdsaSign", ["arbitrary text"]));
  await assert.rejects(f.cmd("ecdsaSign", [valid + " "]));
  await assert.rejects(f.cmd("ecdsaSign", [valid, "stored"]));
  assert.deepEqual(f.calls, []);
  await f.cmd("ecdsaSign", [valid]);
  assert.deepEqual(f.calls, [["ecdsaSign", [valid]]]);
});

test("an xID label alone grants no signing authority without a matching linked identity", async () => {
  const f = wrapper();
  for (const patch of [{ auth_address: null }, { cert_user_id: "bob@xid.epix" }]) {
    f.site = { ...site, ...alice, ...patch };
    await f.cmd("siteInfo");
    await assert.rejects(f.cmd("ecdsaSign", [JSON.stringify(ballot())]));
    await assert.rejects(f.cmd("fileWrite", ["data/users/alice.epix/data.json", "e30="]));
  }
  assert.deepEqual(f.calls, []);
});

test("a failed site refresh clears the previously selected signing and writing authority", async () => {
  const f = wrapper();
  await f.cmd("siteInfo");
  f.site = { ...f.site, settings: { serving: false } };
  await assert.rejects(f.cmd("siteInfo"), /index/);
  await assert.rejects(f.cmd("ecdsaSign", [JSON.stringify(ballot())]));
  await assert.rejects(f.cmd("fileWrite", ["data/users/alice.epix/data.json", "e30="]));
  await assert.rejects(f.cmd("siteSign", { inner_path: "data/users/alice.epix/content.json", privatekey: null }));
  assert.deepEqual(f.calls, []);
});
