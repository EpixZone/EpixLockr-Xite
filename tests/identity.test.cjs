"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash, randomBytes } = require("node:crypto");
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

const revision = { id: "ab".repeat(16), layout: 3, sha512: "cd".repeat(32), size: 89,
  name: "My drawing.png", type: "image/png" };

test("existing version 1 creator proofs still require the signed file and an active xID", async () => {
  const node = wrapper();
  const { id, sha512, size, type } = revision;
  const payload = JSON.stringify(["Epix Lockr file creator", 1, address, id, sha512, size, revision.name, type, name, first]);
  const creator = { v: 1, xid: name, author: first, signature: await node.cmd("ecdsaSign", [payload]) };
  const file = { ...revision, creator };
  const verify = (row, source = address) => identity.verifyCreator(node.cmd, source, row);
  assert.equal(await verify(file), name);
  await assert.rejects(verify(file, first));
  for (const change of [{ id: "12".repeat(16) }, { sha512: "34".repeat(32) }, { size: 90 },
    { name: "Copy.png" }, { type: "text/plain" }, { layout: 2 }, { envelope: {} }]) {
    await assert.rejects(verify({ ...file, ...change }));
  }
  for (const change of [{ v: 2 }, { author: second }, { xid: "other.epix" }, { signature: "" }, { extra: true }]) {
    await assert.rejects(verify({ ...file, creator: { ...creator, ...change } }));
  }
  const key = node.snapshot.identities[0];
  for (const change of [{ active: false }, { revoked_at: 1 }, { revoked_at_time: 1 }, { active: undefined }]) {
    node.snapshot.identities = [{ ...key, ...change }];
    await assert.rejects(verify(file));
  }
  node.snapshot.identities = [key, key];
  await assert.rejects(verify(file));
});

test("a switched xID cannot authorize a creator signature", async () => {
  const node = wrapper();
  node.current = other;
  await assert.rejects(identity.signCreator(node.cmd, address, site, revision, "xid"), /changed/);
  assert.ok(!node.calls.includes("wrapperCreatorSign"));
});

const wallet = { v: 2, kind: "wallet", account: "0x" + "ad".repeat(20), signature: "0x" + "dc".repeat(65) };
const xid = { v: 2, kind: "xid", xid: name, author: first, signature: randomBytes(65).toString("base64") };

test("both creator methods use the same subject and reject signatures copied to another file", async () => {
  const { id, sha512, size, type } = revision;
  const bytes = JSON.stringify(["public", sha512, size, revision.name, type]);
  const subject = { source: address, scope: "epix-lockr-file-v1", id,
    revision: createHash("sha256").update(bytes).digest("hex") };
  for (const proof of [xid, wallet]) {
    const request = proof === wallet ? { kind: "wallet", subject } : { kind: "xid", subject, xid: name, author: first };
    const current = proof === wallet ? { address } : site;
    const cmd = async (command, params) => {
      if (command === "siteInfo") return current;
      if (command === "wrapperCreatorSign") {
        assert.deepEqual(params, request);
        return proof;
      }
      assert.equal(command, "creatorVerify");
      assert.deepEqual(params.proof, proof);
      return JSON.stringify(subject) === JSON.stringify(params.subject);
    };
    const creator = await identity.signCreator(cmd, address, current, revision, proof.kind);
    const file = { ...revision, creator };
    const verify = (row, source = address) => identity.verifyCreator(cmd, source, row);
    assert.equal(await verify(file), proof.account ?? proof.xid);
    await assert.rejects(verify(file, first), /did not match/);
    for (const change of [{ id: "12".repeat(16) }, { sha512: "34".repeat(32) }, { size: 90 },
      { name: "Copy.png" }, { type: "text/plain" }, { layout: 2 }, { envelope: {} }]) {
      await assert.rejects(verify({ ...file, ...change }));
    }
  }
});

test("creator labels require canonical proofs and a positive response without falling back to raw signing", async () => {
  const calls = [];
  const allow = async command => { calls.push(command); return true; };
  for (const creator of [null, { ...wallet, v: 1 }, { ...xid, v: 3 }, { ...wallet, kind: "other" },
    { ...wallet, xid: name }, { ...wallet, account: "0x" + "0".repeat(40) },
    { ...wallet, account: "0x" + "AB".repeat(20) }, { ...wallet, signature: wallet.signature.slice(2) },
    { ...xid, account: wallet.account }, { ...xid, signature: "B".repeat(87) + "=" }, { ...xid, author: address }]) {
    await assert.rejects(identity.verifyCreator(allow, address, { ...revision, creator }), /did not match/);
  }
  assert.deepEqual(calls, []);
  for (const invalid of [false, "true", undefined, { error: "unknown command" }]) {
    const cmd = async command => { calls.push(command); return invalid; };
    await assert.rejects(identity.verifyCreator(cmd, address, { ...revision, creator: xid }), /did not match/);
  }
  assert.deepEqual(calls, Array(4).fill("creatorVerify"));
});

test("creator signing rejects a different approval, a changed identity and a cancelled prompt", async () => {
  const node = wrapper();
  const approve = proof => async (command, params) => {
    if (command === "wrapperCreatorSign") return proof;
    if (command === "creatorVerify") {
      node.current = other;
      return true;
    }
    return node.cmd(command, params);
  };
  const sign = (proof, kind, scope = site) => identity.signCreator(approve(proof), address, scope, revision, kind);
  await assert.rejects(sign(wallet, undefined), /method/);
  await assert.rejects(sign(xid, "xid", { address }), /linked/);
  await assert.rejects(sign({ error: "cancelled" }, "wallet"), /cancelled/);
  await assert.rejects(sign(xid, "wallet"), /unavailable/);
  await assert.rejects(sign(wallet, "xid"), /unavailable/);
  await assert.rejects(sign({ ...xid, author: second }, "xid"), /changed/);
  await assert.rejects(sign({ ...xid, xid: "eve.epix" }, "xid"), /changed/);
  await assert.rejects(sign(xid, "xid"), /changed/);
  assert.ok(!node.calls.includes("ecdsaSign"));
});
