"use strict";

// Run separately with node tests/bulk.cjs. Every entry uses a fresh file key.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { Library, KEY_ROOM } = require("../library.js");
const Access = require("../access.js");
const cipher = require("../vendor/crypto.js");
// Exercise the original single-catalog wire format. Indexed storage has a separate suite.
const { indexed, pages, ...template } = require("../data-default/catalog.json");

const count = 2000;
const catalogPath = "data/catalog.json";
const { hybrid: lockr } = require("./lockrs.cjs");
const owner = "epix1qyqszqgpqyqszqgpqyqszqgpqyqszqgp8c0t28";
const reader = "epix1qgpqyqszqgpqyqszqgpqyqszqgpqyqszkufwp3";
const extra = "epix1qvpsxqcrqvpsxqcrqvpsxqcrqvpsxqcrhvg0ts";
const ownerSeed = cipher.newSeed(), readerSeed = cipher.newSeed();
const pathFor = id => "data/objects/" + id + "/0.bin";
const nameFor = id => "private-note-" + id + ".txt";
const bodyFor = id => Buffer.from("Private contents of " + id);
const declaration = bytes => ({
  size: bytes.length, sha512: createHash("sha512").update(bytes).digest("hex").slice(0, 64)
});
const mib = bytes => (bytes / 1048576).toFixed(2) + " MiB";
const seconds = start => ((performance.now() - start) / 1000).toFixed(2) + " s";

// Build one snapshot directly so setup doesn't repeatedly sign a growing catalog.
// Start with an empty group. Its first reader brings the catalog above 7 MiB.
function snapshot() {
  const policy = Access.empty();
  const group = { id: Access.id(), name: "Private review team", members: [] };
  policy.groups.push(group);
  const recipients = [{ author: owner, key: cipher.publicKey(ownerSeed) }];
  const chunks = new Map(), files = [];
  for (let index = 0; index < count; index++) {
    const id = Access.id();
    const data = bodyFor(id);
    const size = data.length;
    const { envelope, key } = cipher.sealV2({ hub: lockr, id, size, author: owner }, recipients);
    const metadata = Buffer.from(JSON.stringify({ name: nameFor(id), type: "application/octet-stream" }));
    const sealed = Buffer.from(cipher.encrypt(envelope, key, -1, metadata)).toString("base64");
    chunks.set(pathFor(id), Buffer.from(cipher.encrypt(envelope, key, 0, data)));
    key.fill(0);
    files.push({ id, size, created: Date.now(), envelope, sealed });
    policy.files.push({ id, folder: null, groups: [group.id], people: [] });
  }
  const scope = JSON.stringify(["epix-files/1", lockr, owner]);
  const access = cipher.sealAccess(ownerSeed, scope, policy);
  return { chunks, raw: Buffer.from(JSON.stringify({ ...template, files, access })) };
}

function fixture({ chunks, raw }) {
  const root = { address: lockr, files: { [catalogPath]: declaration(raw) }, files_optional: {} };
  for (const [path, data] of chunks) root.files_optional[path] = declaration(data);
  const events = [];
  const accounts = new Map([[owner, "owner.epix"], [reader, "alice.epix"], [extra, "bob.epix"]]);
  const messages = [
    { author: reader, room: KEY_ROOM, text: cipher.publicKey(readerSeed) },
    { author: extra, room: KEY_ROOM, text: cipher.publicKey(cipher.newSeed()) }
  ];
  const identity = {
    async read(cmd, address, site) {
      assert.equal(address, lockr);
      assert.equal(site.auth_address, owner);
      return {
        profiles: [...accounts].map(([author, name]) => ({
          author, own: author === site.auth_address, display_name: name, xid: { name, status: "verified" }
        })),
        public_messages: messages,
        truncated: false
      };
    }
  };
  function dispatch(command, args) {
    const path = args?.inner_path ?? args?.[0];
    switch (command) {
      case "siteInfo": return {
        content: { address: lockr }, privatekey: true, settings: { own: true, permissions: [] },
        auth_address: owner, xid_directory: "owner.epix", cert_user_id: "owner@xid.epix"
      };
      case "userGetSettings": return {};
      case "fileGet":
        if (path === "content.json") return JSON.stringify(root);
        assert.equal(path, catalogPath);
        return raw.toString();
      case "fileWrite":
        assert.equal(path, catalogPath, "Adding a reader must not rewrite chunks");
        events.push(command);
        raw = Buffer.from(args[1], "base64");
        return "ok";
      case "siteSign":
        assert.equal(args.inner_path, "content.json");
        events.push(command);
        root.files[catalogPath] = declaration(raw);
        return "ok";
      case "sitePublish":
        assert.equal(args.sign, false);
        events.push(command);
        return "ok";
      default: throw new Error("Unexpected command during bulk grant: " + command);
    }
  }
  const library = new Library((cmd, args) => Promise.resolve().then(() => dispatch(cmd, args)), identity);
  return { library, events, root, get raw() { return raw; } };
}

async function main() {
  const start = performance.now();
  const initial = snapshot();
  const state = fixture(initial);
  const { library, events, root } = state;
  await library.refresh();
  assert.equal(library.usingXid, true);
  assert.equal(library.setting, "fileKey-" + owner);
  library.seed = ownerSeed;
  library.activeAuthor = owner;
  const policy = library.policy();
  assert.equal(policy.files.length, count);
  assert.throws(() => cipher.recover(library.catalog.files[0].envelope, reader, readerSeed), /not shared/);
  console.log("Prepared " + count + " encrypted files in " + seconds(start) + " (" + mib(initial.raw.length) + ").");

  const grantStart = performance.now();
  policy.groups[0].members.push(reader);
  const plan = library.previewAccess(policy);
  assert.equal(plan.changes.length, count);
  assert.ok(plan.changes.every(change => change.mode === "grant" && change.added[0] === reader));
  let completed = 0;
  await library.applyAccess(plan, (done, total) => {
    assert.equal(total, count);
    assert.equal(done, ++completed);
    if (done % 500 === 0) console.log("Updated " + done + " of " + total + " files.");
  });
  assert.equal(completed, count);
  assert.deepEqual(events, ["fileWrite", "siteSign", "sitePublish"]);
  assert.deepEqual(root.files[catalogPath], declaration(state.raw));
  assert.ok(state.raw.length > 7 * 1048576 && state.raw.length <= 8 * 1048576);
  assert.ok(!state.raw.includes(reader) && !state.raw.includes("private-note-"));
  console.log("Granted access in " + seconds(grantStart) + " (" + mib(state.raw.length) + ", no chunk writes).");

  await library.refresh();
  assert.deepEqual(library.policy(), plan.policy);
  const files = library.catalog.files;
  assert.equal(files.length, count);
  assert.ok(files.every(file => file.envelope.kind === "file-v2" && file.envelope.boxes.length === 2));
  for (const index of [0, Math.floor(count / 2), count - 1]) {
    const { id, envelope, sealed } = files[index];
    const key = cipher.recover(envelope, reader, readerSeed);
    const metadata = cipher.decrypt(envelope, key, -1, Buffer.from(sealed, "base64"));
    assert.equal(JSON.parse(Buffer.from(metadata).toString()).name, nameFor(id));
    const data = cipher.decrypt(envelope, key, 0, initial.chunks.get(pathFor(id)));
    assert.deepEqual(Buffer.from(data), bodyFor(id));
    key.fill(0);
  }
  // A second reader would add 2,000 more hybrid key boxes. Fail before
  // processing the files or modifying the current catalog.
  const overflow = library.policy();
  overflow.groups[0].members.push(extra);
  assert.throws(() => library.previewAccess(overflow), /8 MiB/);
  assert.deepEqual(events, ["fileWrite", "siteSign", "sitePublish"]);
  console.log("Verified signed catalog and reader samples in " + seconds(start) + " total.");
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
