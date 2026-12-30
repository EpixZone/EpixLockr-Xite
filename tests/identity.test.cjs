"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const identity = require("../identity.js");
const cipher = require("../vendor/crypto.js");
const { legacy: first, hybrid: address } = require("./lockrs.cjs");

const second = "epix1dashanwfts3qcflekhmkvcz66ss4kxz2tr2k6g";
const name = "alice.epix";
const directory = "data/users/" + name + "/";
const manifest = directory + "content.json";
const data = directory + "data.json";
const site = { address, xid_directory: name, auth_address: first, cert_user_id: "alice@xid.epix" };
const other = { ...site, auth_address: second };
const comment = {
  room: "epix-files/1/comment",
  text: JSON.stringify({ hub: address, file: "ab".repeat(16), text: "Nice photo 🌑" })
};

// Model the node's selected xID and exact signed bytes. A user file cannot
// replace another revision unless both sides still have the same bytes.
function wrapper() {
  const signatures = new Map();
  const node = {
    current: site, calls: [], raw: null, root: null, publish: "ok",
    rules: { user_address: name, signers: [name], cert_signers: { "xid.epix": ["chain"] } },
    entries: [{ name, is_dir: true }],
    snapshot: { name: "alice", tld: "epix", identities: [first, second].map(key =>
      ({ address: key, active: true, revoked_at: 0, revoked_at_time: 0 })) }
  };
  node.sign = () => {
    const bytes = Buffer.from(node.raw);
    node.root = JSON.stringify({
      address, inner_path: manifest, cert_user_id: site.cert_user_id, cert_auth_type: "xid",
      files: { "data.json": { sha512: cipher.sha512(bytes), size: bytes.length } }
    });
  };
  node.cmd = async (command, params) => {
    node.calls.push(command);
    switch (command) {
      case "siteInfo": return node.current;
      case "dirList":
        assert.deepEqual(params, { inner_path: "data/users", stats: true });
        return node.entries;
      case "fileRules":
        assert.deepEqual(params, [manifest]);
        return node.rules;
      case "fileGet":
        assert.equal(params.required, false);
        assert.equal(params.max_bytes, 1024 * 1024);
        assert.ok([data, manifest].includes(params.inner_path));
        return params.inner_path === data ? node.raw : node.root;
      case "xidResolveName":
        assert.deepEqual(params, [name]);
        return node.snapshot;
      case "ecdsaSign": {
        assert.equal(params.length, 1);
        const signature = randomBytes(65).toString("base64");
        signatures.set(signature, [params[0], node.current.auth_address]);
        return signature;
      }
      case "ecdsaVerify": {
        const [payload, signer, signature] = params;
        const pair = signatures.get(signature);
        return pair?.[0] === payload && pair[1] === signer;
      }
      case "fileWrite":
        assert.equal(params[0], data);
        assert.equal(node.raw, null);
        node.raw = Buffer.from(params[1], "base64").toString();
        return "ok";
      case "siteSign":
        assert.deepEqual(params, { inner_path: manifest, privatekey: null });
        node.sign();
        return "ok";
      case "fileWriteSign":
        assert.equal(params.inner_path, data);
        assert.equal(params.privatekey, undefined);
        if (Buffer.from(params.expected_base64, "base64").toString() !== node.raw) throw new Error("Concurrent edit");
        node.raw = Buffer.from(params.content_base64, "base64").toString();
        node.sign();
        return "ok";
      case "sitePublish":
        assert.deepEqual(params, { inner_path: manifest, sign: false });
        return node.publish;
      default: assert.fail("Unexpected command " + command);
    }
  };
  return node;
}

test("a selected linked signer needs no prior post or local profile", async () => {
  const node = wrapper();
  node.entries = [{ name: "../bob.epix", is_dir: true }, { name: "content.json", is_dir: false }];
  const view = await identity.read(node.cmd, address, site);
  assert.deepEqual(view, {
    profiles: [{ author: first, display_name: name, own: true, xid: { name, status: "verified" } }],
    public_messages: [], truncated: false
  });
  assert.equal(node.calls.filter(c => c === "fileRules").length, 1);
  assert.equal(node.calls.includes("ecdsaSign"), false);
});

test("two active signers on one xID keep separate keys and histories", async () => {
  const node = wrapper();
  const key = { room: "epix-files/1/x-wing", text: cipher.publicKey(cipher.newSeed()) };
  const posted = await identity.post(node.cmd, address, site, key);
  assert.equal(posted.publish.status, "published");
  const previous = JSON.parse(node.raw).messages[0];
  node.current = other;
  node.publish = "no peers";
  const next = await identity.post(node.cmd, address, other, comment);
  assert.equal(next.publish.status, "local_only");
  assert.deepEqual(JSON.parse(node.raw).messages[0], previous);
  assert.equal(node.calls.filter(c => c === "fileWriteSign").length, 1);
  const view = await identity.read(node.cmd, address, other);
  assert.equal(view.truncated, false);
  assert.deepEqual(view.profiles.map(p => [p.author, p.own]), [[second, true], [first, false]]);
  assert.deepEqual(view.public_messages.map(m => [m.author, m.text, m.own]), [
    [first, key.text, false], [second, comment.text, true]
  ]);
  assert.match(view.public_messages[0].id, /^[a-f0-9]{64}$/);
  const anonymous = await identity.read(node.cmd, address, { address });
  assert.equal(anonymous.profiles.length, 2);
  assert.ok(anonymous.profiles.every(p => !p.own));
});

test("inactive and revoked signers lose their profiles and cannot publish", async () => {
  for (const revoked of [{ active: false }, { revoked_at: 1 }, { revoked_at_time: 1 }]) {
    const node = wrapper();
    await identity.post(node.cmd, address, site, comment);
    Object.assign(node.snapshot.identities[0], revoked);
    node.calls.length = 0;
    const view = await identity.read(node.cmd, address, site);
    assert.deepEqual(view.profiles, []);
    assert.deepEqual(view.public_messages, []);
    await assert.rejects(identity.post(node.cmd, address, site, comment), /active/);
    assert.equal(node.calls.includes("ecdsaSign"), false);
    node.current = other;
    await identity.post(node.cmd, address, other, comment);
    assert.equal(JSON.parse(node.raw).messages.length, 2);
    assert.deepEqual((await identity.read(node.cmd, address, other)).public_messages.map(m => m.author), [second]);
  }
});

test("a valid file digest cannot authenticate altered or foreign records", async () => {
  for (const change of [
    doc => { doc.lockr = first; },
    doc => { doc.xid = "mallory.epix"; },
    doc => { doc.messages[0].author = second; },
    doc => { doc.messages[0].sent_at++; },
    doc => { doc.messages[0].text = comment.text.replace("Nice", "Bad"); },
    doc => { doc.messages.push(doc.messages[0]); },
    doc => { doc.secret = "other application"; }
  ]) {
    const node = wrapper();
    await identity.post(node.cmd, address, site, comment);
    const doc = JSON.parse(node.raw);
    change(doc);
    node.raw = JSON.stringify(doc);
    node.sign();
    node.calls.length = 0;
    const view = await identity.read(node.cmd, address, site);
    assert.equal(view.truncated, true);
    assert.deepEqual(view.public_messages, []);
    await assert.rejects(identity.post(node.cmd, address, site, comment));
    assert.equal(node.calls.includes("ecdsaSign"), false);
  }
});

test("wrong authority, mismatched proof or an unsigned draft prevent signing", async () => {
  for (const edit of [
    node => { node.rules.user_address = "mallory.epix"; },
    node => { node.rules.cert_signers = {}; },
    node => { node.snapshot.name = "mallory"; },
    node => { node.raw = "{}"; }
  ]) {
    const node = wrapper();
    edit(node);
    await assert.rejects(identity.post(node.cmd, address, site, comment));
    assert.equal(node.calls.includes("ecdsaSign"), false);
  }
});

test("switching xID interrupts signing, writing and publishing", async () => {
  for (const [after, forbidden] of [["xidResolveName", "ecdsaSign"], ["ecdsaVerify", "fileWrite"], ["fileWrite", "siteSign"]]) {
    const node = wrapper();
    const cmd = async (command, params) => {
      const result = await node.cmd(command, params);
      if (command === after) node.current = other;
      return result;
    };
    await assert.rejects(identity.post(cmd, address, site, comment), /changed/);
    assert.equal(node.calls.includes(forbidden), false);
    assert.equal(node.calls.includes("sitePublish"), false);
  }
});

test("a concurrent replacement is preserved and never published by a stale page", async () => {
  const node = wrapper();
  await identity.post(node.cmd, address, site, comment);
  node.calls.length = 0;
  const cmd = (command, params) => {
    if (command === "fileWriteSign") node.raw = "newer";
    return node.cmd(command, params);
  };
  await assert.rejects(identity.post(cmd, address, site, comment), /Concurrent/);
  assert.equal(node.raw, "newer");
  assert.equal(node.calls.includes("sitePublish"), false);
});

const index = { ...site, content: { address, merged_type: "EpixLockrIndex" } };
const report = { removedKey: "ab".repeat(32), reason: "malware" };
const voteRoom = "epix-lockr-index/1/report";

function indexNode() {
  const node = wrapper();
  node.current = index;
  return node;
}

test("only the index can publish ballots and ordinary messages never accept the report room", async () => {
  const node = indexNode();
  for (const invalid of [site, { ...index, address: first }, { ...index, content: { ...index.content, address: first } },
    { ...index, content: { address, merged_type: "EpixLockr" } }]) {
    await assert.rejects(identity.vote(node.cmd, address, invalid, report), /index/);
    await assert.rejects(identity.readVotes(node.cmd, address, invalid), /index/);
  }
  await assert.rejects(identity.vote(node.cmd, address, { ...index, xid_directory: null }, report), /linked xID/);
  await assert.rejects(identity.post(node.cmd, address, site, { room: voteRoom, text: JSON.stringify(report) }), /Unknown/);
  await assert.rejects(identity.post(node.cmd, address, index, comment), /index voting/);
  assert.deepEqual(node.calls, []);
  await identity.vote(node.cmd, address, index, report);
  const view = await identity.read(node.cmd, address, site);
  assert.deepEqual(view.public_messages, []);
  assert.equal(view.truncated, true);
  await assert.rejects(identity.post(node.cmd, address, site, comment), /Unknown/);
});

test("each ballot signs the index, linked signer, digest, closed choice and proof metadata", async () => {
  const node = indexNode();
  const expected = [];
  for (const [i, reason] of ["malware", "abuse", "scam", "keep"].entries()) {
    const ballot = { removedKey: String(i).repeat(64), reason };
    if (i === 3) node.publish = "offline";
    const posted = await identity.vote(node.cmd, address, index, ballot);
    assert.equal(posted.publish.status, i === 3 ? "local_only" : "published");
    const item = JSON.parse(node.raw).messages.at(-1);
    assert.equal(item.room, voteRoom);
    assert.equal(item.text, JSON.stringify(ballot));
    const { id, sent_at, signature } = item;
    const payload = JSON.stringify(["Epix Lockr public message", 1, address, name, first, id, voteRoom, item.text, sent_at]);
    assert.equal(await node.cmd("ecdsaVerify", [payload, first, signature]), true);
    expected.push({ name, author: first, ...ballot, id, sent_at, signature });
  }
  const visitor = { address, content: index.content };
  assert.deepEqual(await identity.readVotes(node.cmd, address, visitor), { votes: expected, truncated: false });
  assert.equal(node.calls.filter(c => c === "fileWriteSign").length, 3);
});

test("ballots reject notes, addresses, noncanonical digests, extra fields and withdrawals before signing", async () => {
  const node = indexNode();
  for (const patch of [{ note: "private" }, { address }, { name: "target" }, { reason: "spam" }, { reason: null },
    { removedKey: "epix://" + address }, { removedKey: report.removedKey.toUpperCase() }, { removedKey: "c".repeat(63) },
    { removedKey: ["c".repeat(64)] }, { removedKey: null }, { reason: ["keep"] }]) {
    await assert.rejects(identity.vote(node.cmd, address, index, { ...report, ...patch }), /valid report/);
  }
  assert.deepEqual(node.calls, []);
});

test("a second linked key cannot replace its xID's ballot or cast another on the same listing", async () => {
  const node = indexNode();
  await identity.vote(node.cmd, address, index, report);
  const previous = node.raw;
  node.current = { ...index, auth_address: second };
  node.calls.length = 0;
  for (const reason of ["malware", "keep"]) {
    await assert.rejects(identity.vote(node.cmd, address, node.current, { ...report, reason }), /already voted/);
  }
  assert.equal(node.raw, previous);
  assert.equal(node.calls.includes("ecdsaSign"), false);
  await identity.vote(node.cmd, address, node.current, { ...report, removedKey: "d".repeat(64) });
  node.snapshot.identities[0].revoked_at_time = 1;
  const result = await identity.readVotes(node.cmd, address, index);
  assert.deepEqual(result.votes.map(row => row.author), [second]);
  assert.equal(result.truncated, false);
  node.current = index;
  await assert.rejects(identity.vote(node.cmd, address, index, { ...report, removedKey: "f".repeat(64) }), /active/);
});

test("forgeries and duplicate votes cannot suppress or multiply a valid ballot", async () => {
  const node = indexNode();
  await identity.vote(node.cmd, address, index, report);
  const original = await identity.readVotes(node.cmd, address, index);
  const doc = JSON.parse(node.raw);
  const [valid] = doc.messages;
  const duplicate = { ...valid, author: second, id: "1".repeat(64), text: JSON.stringify({ ...report, reason: "keep" }) };
  node.current = { ...index, auth_address: second };
  duplicate.signature = await node.cmd("ecdsaSign", [JSON.stringify(["Epix Lockr public message", 1, address, name,
    second, duplicate.id, voteRoom, duplicate.text, duplicate.sent_at])]);
  node.current = index;
  doc.messages = [null, { ...valid, sent_at: 1 }, { ...valid, author: second }, { ...valid, text: "{" },
    { ...valid, text: JSON.stringify({ ...report, note: "extra" }) }, { ...valid, room: comment.room },
    { ...valid, signature: "invalid" }, valid, valid, duplicate];
  node.raw = JSON.stringify(doc);
  node.sign();
  assert.deepEqual(await identity.readVotes(node.cmd, address, index), original);
  node.calls.length = 0;
  await assert.rejects(identity.vote(node.cmd, address, index, { ...report, removedKey: "f".repeat(64) }));
  assert.equal(node.calls.includes("ecdsaSign"), false);
});

test("unavailable index files or verification yield a partial result with no unverified votes", async () => {
  const node = indexNode();
  await identity.vote(node.cmd, address, index, report);
  for (const failure of ["dirList", "fileRules", "fileGet", "xidResolveName", "ecdsaVerify"]) {
    const cmd = async (command, params) => {
      if (command === failure) throw new Error("Unavailable");
      return node.cmd(command, params);
    };
    assert.deepEqual(await identity.readVotes(cmd, address, index), { votes: [], truncated: true });
  }
  node.raw += " ";
  assert.deepEqual(await identity.readVotes(node.cmd, address, index), { votes: [], truncated: true });
  node.raw = null;
  assert.deepEqual(await identity.readVotes(node.cmd, address, index), { votes: [], truncated: true });
});

test("an unsigned directory cannot block reading the index or be silently overwritten", async () => {
  const node = indexNode();
  node.raw = "local draft";
  assert.deepEqual(await identity.readVotes(node.cmd, address, index), { votes: [], truncated: false });
  assert.deepEqual(node.calls, ["dirList", "fileGet"]);
  await assert.rejects(identity.vote(node.cmd, address, index, report), /incomplete/);
  assert.equal(node.raw, "local draft");
  assert.equal(node.calls.includes("ecdsaSign"), false);
});

test("invalid or forged reports need no chain service and cannot block other voters", async () => {
  const node = indexNode();
  await identity.vote(node.cmd, address, index, report);
  const doc = JSON.parse(node.raw);
  doc.messages[0].sent_at++;
  doc.messages.push(null, { ...doc.messages[0], text: "{" });
  node.raw = JSON.stringify(doc);
  node.sign();
  node.calls.length = 0;
  node.snapshot = null;
  assert.deepEqual(await identity.readVotes(node.cmd, address, index), { votes: [], truncated: false });
  assert.equal(node.calls.includes("xidResolveName"), false);
  assert.equal(node.calls.filter(c => c === "ecdsaVerify").length, 1);
});

test("missing governing rules and a changing index cannot authorize a vote", async () => {
  const node = indexNode();
  await identity.vote(node.cmd, address, index, report);
  // fileRules may return only a fallback signer when its parent is missing.
  node.rules = { signers: [first] };
  assert.deepEqual(await identity.readVotes(node.cmd, address, index), { votes: [], truncated: true });
  const fresh = indexNode();
  await assert.rejects(identity.post(fresh.cmd, address, site, comment), /index voting/);
  assert.equal(fresh.calls.includes("ecdsaSign"), false);
});

test("changing the selected index signer blocks every subsequent write or publish", async () => {
  for (const [after, forbidden] of [["xidResolveName", "ecdsaSign"], ["ecdsaVerify", "fileWrite"],
    ["fileWrite", "siteSign"], ["siteSign", "sitePublish"], ["fileWriteSign", "sitePublish"]]) {
    const node = indexNode();
    if (after === "fileWriteSign") await identity.vote(node.cmd, address, index, { ...report, removedKey: "e".repeat(64) });
    node.calls.length = 0;
    const cmd = async (command, params) => {
      const result = await node.cmd(command, params);
      if (command === after) node.current = { ...index, auth_address: second };
      return result;
    };
    await assert.rejects(identity.vote(cmd, address, index, report), /changed/);
    assert.equal(node.calls.includes(forbidden), false);
  }
});

test("the index verifies more than 64 distinct xIDs and keeps other ballots on a partial read", async () => {
  const node = indexNode();
  const entries = Array.from({ length: 80 }, (_, i) => ({ name: "voter" + i + ".epix", is_dir: true }));
  const files = new Map();
  for (const { name: xid } of entries) {
    const record = { author: first, id: randomBytes(32).toString("hex"), room: voteRoom,
      text: JSON.stringify(report), sent_at: 1_750_000_000 };
    record.signature = await node.cmd("ecdsaSign", [JSON.stringify(["Epix Lockr public message", 1,
      address, xid, first, record.id, voteRoom, record.text, record.sent_at])]);
    // More than 16,384 rows in total. Only the 80 verified ballots count.
    const messages = [...Array(255).fill(null), record];
    const raw = JSON.stringify({ version: 1, lockr: address, xid, messages });
    const bytes = Buffer.from(raw);
    const folder = "data/users/" + xid + "/";
    files.set(folder + "data.json", raw);
    files.set(folder + "content.json", JSON.stringify({
      address, inner_path: folder + "content.json", cert_user_id: xid.slice(0, -5) + "@xid.epix",
      cert_auth_type: "xid", files: { "data.json": { sha512: cipher.sha512(bytes), size: bytes.length } }
    }));
  }
  const cmd = async (command, params) => {
    if (command === "dirList") return [...entries, entries[0]];
    if (command === "fileRules") {
      const xid = params[0].split("/")[2];
      return { ...node.rules, user_address: xid, signers: [xid] };
    }
    if (command === "fileGet") return files.get(params.inner_path) ?? null;
    if (command === "xidResolveName") return { ...node.snapshot, name: params[0].slice(0, -5) };
    return node.cmd(command, params);
  };
  const all = await identity.readVotes(cmd, address, index);
  assert.equal(all.truncated, false);
  assert.deepEqual(all.votes.map(v => v.name), entries.map(e => e.name));
  files.delete("data/users/voter20.epix/data.json");
  const partial = await identity.readVotes(cmd, address, index);
  assert.equal(partial.truncated, true);
  assert.deepEqual(partial.votes, all.votes.filter(v => v.name !== "voter20.epix"));
});

test("the index caps directory work and distinguishes an empty index from an incomplete one", async () => {
  const entries = [];
  let inspected = 0;
  const cmd = async command => {
    if (command === "dirList") return entries;
    assert.equal(command, "fileGet");
    inspected++;
    return null;
  };
  assert.deepEqual(await identity.readVotes(cmd, address, index), { votes: [], truncated: false });
  for (let i = 0; i < 2049; i++) entries.push({ name: "v" + i + ".epix", is_dir: true });
  assert.deepEqual(await identity.readVotes(cmd, address, index), { votes: [], truncated: true });
  assert.equal(inspected, 2048);
});
