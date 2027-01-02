"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Manager } = require("../spaces.js");
const { createHash } = require("node:crypto");
const { targetKey, fileKey, project } = require("../index-policy.js");
const { legacy, hybrid } = require("./lockrs.cjs");
const { address: main } = require("../scripts/starter/content.json");
const starter = require("../scripts/index-starter/content.json");
const index = starter.address;
const inner_path = "merged-EpixLockrIndex/" + index + "/content.json";
const target = { address: hybrid, name: "Gallery", xid: "editor.epix" };
const key = targetKey(hybrid);

const file = { id: "a".repeat(32), name: "Example.pdf", size: 123, type: "application/pdf" };
const sibling = { ...file, id: "b".repeat(32), name: "Second.pdf" };
const removed = { total: 16, remove: 12, own: null, removed: true };
const undecided = { total: 14, remove: 10, own: null, removed: false };
const item = fileKey(hybrid, file.id);

function sourceCatalog() {
  const source = { files: [file, sibling], grant: "ok", reads: [], onRead() {} };
  source.get = params => {
    source.reads.push(params.inner_path);
    const [prefix, ...path] = params.inner_path.split("/");
    const address = prefix.slice(5);
    assert.ok([hybrid, legacy].includes(address));
    const body = JSON.stringify({ version: 1, files: source.files });
    if (path.join("/") === "data/catalog.json") {
      source.onRead();
      return body;
    }
    assert.deepEqual(path, ["content.json"]);
    const sha512 = createHash("sha512").update(body).digest("hex").slice(0, 64);
    return JSON.stringify({ address, merged_type: "EpixLockr",
      files: { "data/catalog.json": { size: Buffer.byteLength(body), sha512 } } });
  };
  return source;
}

async function fixture() {
  const site = {
    content: { ...require("../content.json"), address: main },
    settings: { permissions: ["Merger:EpixLockrIndex", "Merger:EpixLockr", "Cors:" + hybrid, "Cors:" + legacy] }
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
    version: 1, minimum: 10, percent: 75, itemVotes: true,
    entries: [{ key, address: hybrid, xid: target.xid, slot: "listing", value: { name: target.name } }],
    counts: { [key]: { total: 12, remove: 9, own: null, removed: false } }
  };
  const source = sourceCatalog();
  const writes = [];
  const reply = { status: "ok" };
  const manager = new Manager(async (command, params) => {
    switch (command) {
      case "siteInfo": return site;
      case "mergerSiteList": return structuredClone({ [index]: directory, [hybrid]: personal });
      case "communityIndexList":
        assert.deepEqual(params, { inner_path });
        return structuredClone(result);
      case "corsPermission": return source.grant;
      case "fileNeed":
        assert.ok(params.inner_path.endsWith("/data/catalog.json"));
        return "ok";
      case "fileGet": return source.get(params);
      case "sitePublish":
        writes.push([command, params]);
        return reply.publish ?? "ok";
      case "communityIndexSetModeration":
      case "communityIndexVote":
      case "communityIndexPut":
        writes.push([command, params]);
        return reply.status;
      default: assert.fail(command);
    }
  }, site);
  assert.deepEqual(await manager.explore(), [target]);
  const rows = async (listing = target) => (await manager.browseFiles(listing)).files();
  return { manager, result, directory, personal, writes, reply, site, source, rows };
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

test("registry vectors bind a stable file ID to its Lockr independently of the listing hash", async () => {
  assert.equal(item, "9aca77a7693b9d79f75f78686be99509399c2ddb9823e3d2ff636ec60b315cb2");
  assert.equal(fileKey(legacy, file.id), "9369cfe61922caf2aee58a2f0a923318d771ead48b1c49aa47ac906e139a2396");
  for (const id of ["", file.id.toUpperCase(), file.name, [file.id], "../file"]) assert.throws(() => fileKey(legacy, id));
  assert.throws(() => fileKey("example", file.id));
  const { result } = await fixture();
  result.counts[item] = { ...removed, removed: false };
  assert.throws(() => project(result), /verify/);
});

test("both thresholds apply per file before discovery, including after a rename", async () => {
  const { result, manager, source, rows } = await fixture();
  result.counts[item] = undecided;
  result.counts[fileKey(hybrid, sibling.id)] = { ...undecided, total: 9, remove: 9 };
  assert.equal((await rows()).length, 2);
  result.counts[item] = removed;
  source.files = [{ ...file, name: "Renamed.pdf" }, sibling];
  assert.deepEqual((await rows()).map(row => row.name), [sibling.name]);
  result.entries.push({ ...result.entries[0], key: targetKey(legacy), address: legacy });
  assert.equal((await rows({ ...target, address: legacy })).length, 2);
  assert.equal(manager.moderation.entries.length, 2);
  assert.doesNotMatch(JSON.stringify(result), /Renamed|Second|aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/);
});

test("file votes pass only the merged path, source, ID and choice to EpixNet and reject repeats", async () => {
  for (const reason of ["keep", "malware", "abuse", "scam"]) {
    const { manager, result, writes, rows } = await fixture();
    result.counts[item] = undecided;
    const [entry] = await rows();
    assert.deepEqual(manager.fileBallot(entry), undecided);
    assert.ok(Object.isFrozen(entry));
    await assert.rejects(manager.voteFile({ ...entry }, reason), /no longer available/);
    await assert.rejects(manager.voteFile(entry, "delete"), /Choose/);
    await manager.voteFile(entry, reason);
    result.counts[item] = { ...undecided, own: reason };
    await assert.rejects(manager.voteFile(entry, "keep"), /already voted/);
    assert.deepEqual(writes, [["communityIndexVote", { inner_path, address: hybrid, itemId: file.id, reason }]]);
  }
});

test("a removal received during a read is applied before returning any results", async () => {
  const { source, result, rows } = await fixture();
  source.onRead = () => { result.counts[item] = removed; };
  assert.deepEqual((await rows()).map(row => row.id), [sibling.id]);
  source.onRead = () => { result.counts[key] = removed; };
  await assert.rejects(rows(), /no longer available/);
});

test("public previews reuse the existing grant for exactly one signed file and no companion assets", async () => {
  for (const layout of [3, 4]) {
    const { source, manager, rows } = await fixture();
    const object = "c".repeat(32);
    const sha512 = "d".repeat(64);
    const expected = "cors-" + hybrid + "/data/public/" + (layout === 3 ? file.name : "objects/cc/" + object + ".bin");
    const page = expected.slice(0, expected.lastIndexOf("/") + 1) + "content.json";
    source.files[0] = { ...file, layout, sha512, ...(layout === 4 ? { object } : {}),
      thumbnail: { id: sibling.id }, playback: { sources: [sibling] } };
    const [selected, other] = await rows();
    assert.equal(manager.canPreview(selected), true);
    assert.equal(manager.canPreview(other), false);
    assert.equal(manager.canPreview({ ...selected }), false);
    assert.equal(selected.preview, undefined);
    const calls = [];
    const host = manager.call;
    manager.call = async (command, params) => {
      assert.notEqual(command, "corsPermission");
      if (["fileNeed", "optionalFileInfo", "fileReadRange"].includes(command)) {
        calls.push([command, params.inner_path]);
        if (command === "fileNeed") return "ok";
        if (command === "optionalFileInfo") return { size: file.size, sha512 };
        assert.equal(params.sha512, sha512);
        assert.equal(params.offset, 2);
        assert.equal(params.length, 3);
        return Buffer.from("abc").toString("base64");
      }
      return host(command, params);
    };
    const preview = await manager.previewFile(selected);
    assert.equal(preview.entry.thumbnail, undefined);
    assert.equal(preview.entry.playback, undefined);
    assert.throws(() => preview.openReader(other), /listing changed/);
    const reader = preview.openReader(preview.entry);
    assert.deepEqual(calls, []);
    assert.equal(Buffer.from(await reader.read(2, 5)).toString(), "abc");
    reader.close();
    await assert.rejects(reader.read(2, 5), { name: "AbortError" });
    assert.deepEqual(calls, [["fileNeed", page], ["optionalFileInfo", expected], ["fileReadRange", expected]]);
  }
});

test("unverified storage, encrypted entries and unsupported formats cannot create a viewer", async () => {
  const { source, manager, rows } = await fixture();
  for (const fields of [
    { layout: 4, object: "../private" }, { layout: 3, object: file.id },
    { layout: 3, sha512: "invalid" }, { type: "text/html" }, { type: "application/zip" }, { layout: 2 }
  ]) {
    source.files = [{ ...file, layout: 3, sha512: "f".repeat(64), ...fields }, { ...sibling, sealed: "secret" }];
    const visible = await rows();
    assert.equal(visible.length, 1);
    assert.equal(manager.canPreview(visible[0]), false);
    await assert.rejects(manager.previewFile(visible[0]), /source Lockr/);
  }
});

test("stale file actions fail closed on current index, identity and source changes", async () => {
  for (const change of [
    f => { f.result.counts[item] = removed; },
    f => { f.result.entries.shift(); },
    f => { f.directory.auth_address = hybrid; },
    f => { f.result.itemVotes = false; },
    f => { f.site.settings.permissions = []; },
    f => { f.source.files = [sibling]; },
    f => { f.source.onRead = () => { f.result.counts[item] = removed; }; }
  ]) {
    const f = await fixture();
    const [entry] = await f.rows();
    await f.manager.checkFile(entry);
    change(f);
    await assert.rejects(f.manager.checkFile(entry));
    await assert.rejects(f.manager.previewFile(entry));
    await assert.rejects(f.manager.voteFile(entry, "abuse"));
    assert.deepEqual(f.writes, []);
  }
});

test("older nodes can still vote on Lockrs but never cast a file vote as an address vote", async () => {
  const { manager, result, rows, writes, source } = await fixture();
  delete result.itemVotes;
  await assert.rejects(rows(), /Update EpixNet/);
  await manager.vote(target, "keep");
  assert.deepEqual(writes, [["communityIndexVote", { inner_path, address: hybrid, reason: "keep" }]]);
  assert.deepEqual(source.reads, []);
});

test("anonymous readers may browse with consent but cannot vote", async () => {
  const { manager, directory, rows, writes, source } = await fixture();
  delete directory.xid_directory;
  await manager.explore();
  source.grant = "denied";
  await assert.rejects(rows(), /not granted/);
  assert.deepEqual(source.reads, []);
  source.grant = "ok";
  const [entry] = await rows();
  await assert.rejects(manager.voteFile(entry, "keep"), /linked xID/);
  assert.deepEqual(writes, []);
});

test("voting defaults on, needs the index owner to change it and rejects malformed settings", async () => {
  const { manager, result, writes, directory, reply } = await fixture();
  assert.equal(manager.moderation.moderation, true);
  assert.equal(manager.moderation.canSetModeration, false);
  await assert.rejects(manager.moderation.setModeration(false), /index owner/);
  assert.deepEqual(writes, []);
  for (const malformed of [{ moderation: null }, { canSetModeration: "true" }]) {
    assert.throws(() => project({...result, ...malformed}), /verify/);
  }
  result.canSetModeration = true;
  delete directory.xid_directory;
  await manager.explore();
  await assert.rejects(manager.moderation.setModeration(true), /index owner/);
  assert.equal(await manager.moderation.setModeration(false), true);
  assert.deepEqual(writes.splice(0), [
    ["communityIndexSetModeration", {inner_path, enabled:false, expected:true}],
    ["sitePublish", {inner_path, sign:false}]
  ]);
  result.moderation = false;
  await manager.explore();
  reply.status = "stale";
  await assert.rejects(manager.moderation.setModeration(true), /confirm/);
  assert.equal(writes.length, 1);
  reply.status = "ok";
  reply.publish = "failed";
  assert.equal(await manager.moderation.setModeration(true), false);
});

test("paused voting still filters earlier removals and supports browsing and listing edits", async () => {
  const { manager, result, rows, writes } = await fixture();
  result.moderation = false;
  result.counts[item] = removed;
  const [entry] = await rows();
  assert.equal(entry.id, sibling.id);
  await assert.rejects(manager.voteFile(entry, "abuse"), /voting is off/);
  await assert.rejects(manager.vote(target, "abuse"), /voting is off/);
  assert.deepEqual(writes, []);
  await manager.publishListing(hybrid, null);
  assert.equal(writes[0][0], "communityIndexPut");
  result.counts[key] = removed;
  assert.deepEqual(await manager.explore(), []);
});

test("Explore verifies the creator against the current public file independently of the submitter", async () => {
  for (const creator of [
    { v: 2, kind: "wallet", account: "0x" + "cd".repeat(20), signature: "0x" + "ef".repeat(65) },
    { v: 2, kind: "xid", xid: "author.epix", author: legacy, signature: Buffer.alloc(65).toString("base64") }
  ]) {
    const { source, manager, rows } = await fixture();
    const sha512 = "ab".repeat(32);
    source.files[0] = { ...file, layout: 3, sha512, creator };
    const [entry, unsigned] = await rows();
    assert.equal(entry.xid, target.xid);
    assert.equal(entry.creator, undefined);
    const host = manager.call;
    let confirmed = false;
    manager.call = (command, params) => {
      if (command !== "creatorVerify") return host(command, params);
      const bytes = JSON.stringify(["public", sha512, file.size, file.name, file.type]);
      const subject = { source: hybrid, scope: "epix-lockr-file-v1", id: file.id,
        revision: createHash("sha256").update(bytes).digest("hex") };
      assert.deepEqual(params, { subject, proof: creator });
      return confirmed;
    };
    assert.equal(await manager.fileCreator(unsigned), null);
    await assert.rejects(manager.fileCreator(entry), /did not match/);
    confirmed = true;
    assert.equal(await manager.fileCreator(entry), creator.xid ?? creator.account);
    source.files[0] = file;
    await assert.rejects(manager.fileCreator(entry), /no longer available/);
  }
});
