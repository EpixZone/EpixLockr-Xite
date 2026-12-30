"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Manager } = require("../spaces.js");
const { targetKey } = require("../index-policy.js");
const { legacy, hybrid } = require("./lockrs.cjs");
const { address: main } = require("../scripts/starter/content.json");
const starter = require("../scripts/index-starter/content.json");
const index = starter.address;
const inner_path = "merged-EpixLockrIndex/" + index + "/content.json";
const target = { address: hybrid, name: "Gallery", xid: "editor.epix" };
const key = targetKey(hybrid);

async function fixture() {
  const site = {
    content: { ...require("../content.json"), address: main },
    settings: { permissions: ["Merger:EpixLockrIndex", "Merger:EpixLockr"] }
  };
  const directory = {
    address: index, content: starter, settings: { serving: true },
    auth_address: legacy, xid_directory: "editor.epix", cert_user_id: "editor@xid.epix"
  };
  const personal = {
    address: hybrid, content: { address: hybrid, merged_type: "EpixLockr", cloned_from: main },
    settings: { serving: true, own: true }, privatekey: true
  };
  const result = {
    version: 1, minimum: 10, percent: 75,
    entries: [{ key, address: hybrid, xid: target.xid, slot: "listing", value: { name: target.name } }],
    counts: { [key]: { total: 12, remove: 9, own: null, removed: false } }
  };
  const writes = [];
  const reply = { status: "ok" };
  const manager = new Manager(async (command, params) => {
    switch (command) {
      case "siteInfo": return site;
      case "mergerSiteList": return structuredClone({ [index]: directory, [hybrid]: personal });
      case "communityIndexList":
        assert.deepEqual(params, { inner_path });
        return structuredClone(result);
      case "communityIndexVote":
      case "communityIndexPut":
        writes.push([command, params]);
        return reply.status;
      default: assert.fail(command);
    }
  }, site);
  assert.deepEqual(await manager.explore(), [target]);
  return { manager, result, directory, personal, writes, reply };
}

test("vote uses the merged directory and the native signer for both keep and remove", async () => {
  for (const reason of ["keep", "malware", "abuse", "scam"]) {
    const { manager, result, writes } = await fixture();
    await manager.vote(target, reason);
    assert.deepEqual(writes, [["communityIndexVote", { address: hybrid, reason, inner_path }]]);
    result.counts[key].own = reason;
    await assert.rejects(manager.vote(target, "keep"), /already voted/);
    assert.equal(writes.length, 1);
  }
});

test("recheck before voting or opening a stale card, even if another submission replaces it", async () => {
  for (const change of [
    ({ result }) => { result.counts[key].removed = true; },
    ({ result }) => { result.entries[0].value.name = "Different"; },
    ({ result }) => { result.entries[0].xid = "other.epix"; },
    ({ result }) => { result.entries = []; }
  ]) {
    const f = await fixture();
    change(f);
    await assert.rejects(f.manager.vote(target, "scam"), /no longer available/);
    await assert.rejects(f.manager.checkListing(target), /no longer available/);
    assert.deepEqual(f.writes, []);
  }
});

test("a linked identity change cancels the pending write", async () => {
  for (const write of [
    manager => manager.vote(target, "abuse"),
    manager => manager.publishListing(hybrid, "Gallery"),
    manager => manager.publishListing(hybrid, null)
  ]) {
    const { manager, directory, writes } = await fixture();
    directory.auth_address = hybrid;
    await assert.rejects(write(manager), /selected xID changed/);
    assert.deepEqual(writes, []);
  }
});

test("only offer owned Lockrs for publication and allow withdrawing after losing local access", async () => {
  const { manager, result, personal, writes } = await fixture();
  await manager.publishListing(hybrid, "Holiday");
  personal.privatekey = false;
  await assert.rejects(manager.publishListing(hybrid, "Holiday"), /manage/);
  await manager.publishListing(hybrid, null);
  personal.privatekey = true;
  result.counts[key].removed = true;
  await assert.rejects(manager.publishListing(hybrid, "Renamed"), /no longer listed/);
  const params = { inner_path, address: hybrid, slot: "listing" };
  assert.deepEqual(writes, [
    ["communityIndexPut", { ...params, value: { name: "Holiday" } }],
    ["communityIndexPut", { ...params, value: null }]
  ]);
});

test("a rejected write is never reported as saved", async () => {
  const { manager, reply } = await fixture();
  reply.status = null;
  await assert.rejects(manager.vote(target, "keep"), /confirm/);
});
