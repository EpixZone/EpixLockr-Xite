"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { File } = require("node:buffer");
const { Library } = require("../library.js");
const { tokenFor, page } = require("../folder-store.js");
const cipher = require("../vendor/crypto.js");
const Access = require("../access.js");
const template = require("../data-default/catalog.json");
const { legacy: address } = require("./lockrs.cjs");

const owner = "epix1qyqszqgpqyqszqgpqyqszqgpqyqszqgp8c0t28";
const reader = "epix1qgpqyqszqgpqyqszqgpqyqszqgpqyqszkufwp3";
const names = new Map([[owner, "owner.epix"], [reader, "alice.epix"]]);
const catalogPath = "data/catalog.json";
const note = new File(["test message"], "notes.txt", { type: "text/plain" });
const noop = () => {};
const lookup = id => "data/lookup/" + id.slice(0, 2) + ".json";
const publicPage = folder => page(tokenFor(folder, "public"));
const folder = name => ({ id: Access.id(), name, parent: null });

function identities() {
  const messages = [];
  return {
    async read(cmd, target, site) {
      assert.equal(target, address);
      const profiles = Array.from(names, ([author, name]) => ({
        author, display_name: name, own: author === site.auth_address, xid: { name, status: "verified" }
      }));
      return { profiles, public_messages: messages, truncated: false };
    },
    async post(cmd, target, site, { room, text }) {
      const author = site.auth_address;
      messages.push({ room, text, author, display_name: names.get(author), sent_at: Date.now(),
        id: messages.length.toString(16).padStart(64, "0") });
      return { publish: { status: "local_only" } };
    }
  };
}

// The manifest represents a signed snapshot. Mutating stored bytes alone
// must never change the declarations used by a visitor or a reopening owner.
async function fixture() {
  const photos = folder("Photos"), archives = folder("Archives");
  const directory = { ...template, indexed: true, pages: [], folders: [photos, archives] };
  const files = new Map([[catalogPath, Buffer.from(JSON.stringify(directory))]]);
  const root = { address, files: {}, files_optional: {} };
  const identity = identities();
  function sign() {
    root.files_optional = {};
    for (const [path, bytes] of files) {
      const declarations = path === catalogPath ? root.files : root.files_optional;
      declarations[path] = { size: bytes.length,
        sha512: createHash("sha512").update(bytes).digest("hex").slice(0, 64) };
    }
    return "ok";
  }
  sign();

  async function client(author = reader) {
    const own = author === owner;
    const site = {
      address, content: { address }, settings: { own, permissions: [] }, privatekey: own,
      auth_address: author, xid_directory: names.get(author),
      cert_user_id: names.get(author).replace(".epix", "@xid.epix")
    };
    const calls = [];
    async function command(cmd, args) {
      const path = args?.inner_path ?? args?.[0];
      calls.push({ cmd, path });
      switch (cmd) {
        case "siteInfo": return structuredClone(site);
        case "userGetSettings": return {};
        case "fileNeed": return files.has(path) ? "ok" : null;
        case "fileGet":
          if (path === "content.json") return JSON.stringify(root);
          return files.get(path)?.toString(args.format === "base64" ? "base64" : "utf8") ?? null;
        case "optionalFileInfo": return root.files_optional[path] ?? null;
        case "fileWrite": files.set(path, Buffer.from(args[1], "base64")); return "ok";
        case "fileDelete": return files.delete(path) ? "ok" : null;
        case "siteSign": return sign();
        case "sitePublish": return "ok";
        default: throw new Error("Unexpected command " + cmd);
      }
    }
    const library = new Library(command, identity);
    await library.refresh();
    const paths = cmd => calls.filter(call => call.cmd === cmd).map(call => call.path);
    return { library, calls, paths };
  }
  return { ...await client(owner), files, root, sign, client, photos: photos.id, archives: archives.id };
}

test("opening a Lockr, browsing a folder and following a link read only their own indexes", async () => {
  const { library, client, photos, archives, files, root } = await fixture();
  await library.upload(note, null, noop, { folder: photos });
  const [photo] = library.catalog.files;
  await library.upload(note, null, noop, { folder: archives });
  const directory = JSON.parse(files.get(catalogPath));
  assert.deepEqual(directory.files, []);
  assert.equal(directory.pages.length, 2);
  assert.deepEqual(Object.keys(root.files), [catalogPath]);

  const visitor = await client();
  assert.deepEqual(visitor.library.catalog.files, []);
  assert.deepEqual(visitor.paths("fileNeed"), [catalogPath]);
  assert.deepEqual(visitor.paths("fileGet"), ["content.json", catalogPath]);
  visitor.calls.length = 0;
  await visitor.library.loadFolder(photos, "public");
  await visitor.library.loadFolder(photos, "public");
  assert.deepEqual(visitor.library.catalog.files, [photo]);
  assert.deepEqual(visitor.paths("fileNeed"), [publicPage(photos)]);
  assert.deepEqual(visitor.paths("fileGet"), [publicPage(photos)]);

  const linked = await client();
  linked.calls.length = 0;
  assert.deepEqual(await linked.library.findFile(photo.id), photo);
  const expected = [lookup(photo.id), publicPage(photos)];
  assert.deepEqual(linked.paths("fileNeed"), expected);
  assert.deepEqual(linked.paths("fileGet"), expected);
  assert.deepEqual(linked.library.catalog.files, [photo]);

  const reopened = await client(owner);
  assert.deepEqual(reopened.library.catalog.files, library.catalog.files);
  assert.deepEqual(reopened.paths("fileNeed"), []);
  assert.ok(!reopened.paths("fileGet").some(path => path.startsWith("data/objects/")));
});

test("new public and encrypted files require a folder before any write", async () => {
  const { library, paths } = await fixture();
  library.seed = cipher.newSeed();
  library.activeAuthor = owner;
  for (const recipients of [null, []]) {
    await assert.rejects(library.upload(note, recipients, noop), /Choose a folder/);
    await assert.rejects(library.upload(note, recipients, noop, { folder: null }), /Choose a folder/);
  }
  assert.deepEqual(paths("fileWrite"), []);
  assert.deepEqual(library.catalog.files, []);
});

test("a move keeps links valid and deleting the final file removes its route and page", async () => {
  const { library, client, files, root, photos, archives, paths, calls } = await fixture();
  await library.upload(note, null, noop, { folder: photos });
  const [photo] = library.catalog.files;
  const visitor = await client();
  await visitor.library.loadFolder(photos, "public");
  const moved = { ...photo, folder: archives };
  calls.length = 0;
  await library.save({ ...library.catalog, files: [moved] });
  assert.ok(!paths("fileWrite").some(path => path.startsWith("data/objects/")));
  assert.ok(!files.has(publicPage(photos)));
  assert.equal(root.files_optional[publicPage(photos)], undefined);
  await visitor.library.refresh();
  assert.deepEqual(visitor.library.catalog.files, []);
  assert.deepEqual(await visitor.library.findFile(photo.id), moved);
  await library.save({ ...library.catalog, files: [] }, moved);
  assert.deepEqual([...files.keys()], [catalogPath]);
  assert.deepEqual(root.files_optional, {});
  await visitor.library.refresh();
  assert.equal(await visitor.library.findFile(photo.id), undefined);
  assert.deepEqual(visitor.library.catalog.files, []);
});

test("a new revision drops old rows even when its folder or lookup fails verification", async () => {
  const { library, client, files, photos } = await fixture();
  await library.upload(note, null, noop, { folder: photos });
  const [photo] = library.catalog.files;
  const visitor = await client();
  await visitor.library.findFile(photo.id);
  await library.upload(note, null, noop, { folder: photos });
  await visitor.library.refresh();
  for (const path of [lookup(photo.id), publicPage(photos)]) {
    const original = files.get(path);
    const corrupt = Buffer.from(original);
    corrupt[0] ^= 1;
    files.set(path, corrupt);
    await assert.rejects(visitor.library.findFile(photo.id), /folder changed/i);
    await assert.rejects(client(owner), /folder changed/i);
    await assert.rejects(library.save({ ...library.catalog, name: "Edited" }), /folder changed/i);
    assert.deepEqual(files.get(path), corrupt);
    assert.deepEqual(visitor.library.catalog.files, []);
    files.set(path, original);
  }
  assert.deepEqual(await visitor.library.findFile(photo.id), photo);
});

test("a signed lookup cannot redirect a link outside the declared folder pages", async () => {
  const { library, client, files, photos, sign } = await fixture();
  await library.upload(note, null, noop, { folder: photos });
  const [{ id }] = library.catalog.files;
  for (const token of ["../permissions/owner", Access.id()]) {
    const route = { version: 1, locations: { [id]: token } };
    files.set(lookup(id), Buffer.from(JSON.stringify(route)));
    sign();
    const visitor = await client();
    visitor.calls.length = 0;
    await assert.rejects(visitor.library.findFile(id), /Invalid folder index/);
    assert.deepEqual(visitor.paths("fileNeed"), [lookup(id)]);
    assert.deepEqual(visitor.paths("fileGet"), [lookup(id)]);
    assert.deepEqual(visitor.library.catalog.files, []);
  }
});

test("encrypted paths and group notices load separately from file pages and content", async () => {
  const { library, client, files } = await fixture();
  const visitor = await client();
  for (const account of [visitor.library, library]) {
    account.seed = cipher.newSeed();
    account.activeAuthor = account.profile.author;
    await account.announceKey();
  }
  const team = Access.id();
  const shared = folder("Projects"), hidden = folder("Personal");
  const policy = library.policy();
  policy.groups.push({ id: team, name: "Reviewers", members: [reader] });
  policy.folders.push({ ...shared, groups: [team], people: [] }, { ...hidden, groups: [], people: [] });
  await library.applyAccess(library.previewAccess(policy));
  await library.upload(note, [], noop, { folder: shared.id });
  const [entry] = library.catalog.files;
  await library.upload(note, [], noop, { folder: hidden.id });
  const raw = files.get(catalogPath).toString();
  for (const value of [reader, shared.name, shared.id, hidden.name, hidden.id, entry.id, note.name]) {
    assert.ok(!raw.includes(value));
  }

  visitor.calls.length = 0;
  const alice = visitor.library;
  await alice.refresh();
  assert.deepEqual(alice.sharedFolders(), [shared]);
  assert.deepEqual(alice.catalog.files, []);
  assert.deepEqual(visitor.paths("fileNeed"), [catalogPath, "data/permissions/paths.json"]);
  visitor.calls.length = 0;
  await alice.loadGroups();
  assert.deepEqual(alice.catalog.memberships.map(box => alice.membershipName(box)), ["Reviewers"]);
  await assert.rejects(alice.loadFolder(hidden.id, "encrypted"), /Unlock/);
  await alice.loadFolder(shared.id, "encrypted");
  const expected = ["data/permissions/groups.json", page(tokenFor(shared.id, "encrypted"))];
  assert.deepEqual(visitor.paths("fileNeed"), expected);
  assert.deepEqual(visitor.paths("fileGet"), expected);
  const [visible] = alice.catalog.files;
  assert.equal(visible.id, entry.id);
  assert.equal(alice.details(visible).name, note.name);
  assert.equal(await (await alice.download(visible, noop)).text(), await note.text());
  const reopened = await client(owner);
  reopened.library.seed = library.seed;
  reopened.library.activeAuthor = owner;
  const revoke = reopened.library.policy();
  revoke.groups[0].members = [];
  await reopened.library.applyAccess(reopened.library.previewAccess(revoke));
  await alice.refresh();
  await alice.loadGroups();
  assert.deepEqual(alice.sharedFolders(), []);
  assert.deepEqual(alice.catalog.memberships, []);
  assert.throws(() => alice.details(reopened.library.catalog.files.find(file => file.id === entry.id)), /not shared/);
  assert.ok(!files.has("data/permissions/groups.json") && !files.has("data/permissions/paths.json"));
  alice.lock();
  assert.deepEqual(alice.sharedFolders(), []);
});
