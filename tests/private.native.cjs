"use strict";

// Opt in via scale.native.py --private. As in scale.native.rs, create real
// objects directly on disk, then use EpixNet to sign and verify the indexes.
const assert = require("node:assert/strict");
const { writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { start } = require("./upload.native.cjs");
const acl = require("../access.js");
const objects = require("../object-store.js");
const cipher = require("../vendor/crypto.js");

const count = 100000;
const perFolder = count;
const bucket = i => (i % 32).toString(16).padStart(2, "0");
const payload = i => Buffer.from("Private document " + i + "\n");

function makeFile(library, recipient, folder, i) {
  const id = bucket(i) + acl.id().slice(2);
  const plain = payload(i);
  const info = { hub: library.address, author: library.activeAuthor, id, size: plain.length };
  const { key, envelope } = cipher.sealV2(info, [recipient]);
  try {
    const details = { name: i + ".txt", type: "text/plain", path: [{ id: folder.id, name: folder.name }] };
    const sealed = Buffer.from(cipher.encrypt(envelope, key, -1, Buffer.from(JSON.stringify(details))));
    const encrypted = cipher.encrypt(envelope, key, 0, plain);
    const entry = { id, size: plain.length, created: Date.now(), envelope, layout: 4,
      sealed: sealed.toString("base64"), sha512: cipher.sha512(encrypted) };
    const path = objects.path(null, entry);
    writeFileSync(join(process.env.LOCKR_TEST_PROFILE, "profile", "data", library.address, path), encrypted,
      { flag: "wx" });
    return entry;
  } finally {
    key.fill(0);
  }
}

async function populate(library) {
  const samples = Array.from({ length: 32 }, (_, i) =>
    objects.path(null, { id: bucket(i) + "0".repeat(30), layout: 4 }));
  await objects.prepare(library.cmd, library.address, samples);
  const recipient = { author: library.activeAuthor, key: cipher.publicKey(library.seed) };
  const policy = library.policy();
  const group = { id: acl.id(), name: "Unpublished reviewers", members: [] };
  policy.groups.push(group);
  const files = [];
  for (let i = 0; i < count; i++) {
    if (i % perFolder === 0) {
      policy.folders.push({ id: acl.id(), name: "Private " + i, parent: null, people: [], groups: [group.id] });
    }
    const folder = policy.folders.at(-1);
    const entry = makeFile(library, recipient, folder, i);
    policy.files.push({ id: entry.id, folder: folder.id, people: [], groups: [] });
    files.push(entry);
    if (files.length % 10000 === 0) console.log("Encrypted", files.length, "files");
  }
  const access = library.sealPolicy(acl.validate(policy, library.activeAuthor));
  assert.ok([2, 3].includes(access.v));
  const catalog = { ...library.catalog, files, access };
  await library.writeCatalog(catalog);
  await library.sign(catalog, false, samples);
  console.log("Signed", files.length, "files and", access.pages.length, "private policy pages");
  return policy;
}

async function run() {
  let node = await start();
  try {
    const address = node.library.address;
    const policy = await populate(node.library);
    await node.stop();
    node = await start(address);
    const { library } = node;
    assert.deepEqual(library.policy(), policy);
    assert.ok(library.partial);
    assert.equal(library.catalog.files.length, 0);
    for (const i of [0, Math.floor(count / 2), count - 1]) {
      const entry = await library.findFile(policy.files[i].id);
      await library.prepareKeys([entry]);
      assert.equal(library.details(entry).name, i + ".txt");
      assert.equal(await (await library.download(entry, () => {})).text(), payload(i).toString());
    }
    console.log("Reopened and verified all rules and sampled the first, middle and last file");
  } finally {
    await node.stop();
  }
}
run().catch(error => { console.error(error.message.slice(0, 200), error.stack.split("\n").slice(1, 5)); process.exitCode = 1; });
