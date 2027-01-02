"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { File, resolveObjectURL } = require("node:buffer");
const { readFileSync } = require("node:fs");
const { createContext, runInContext } = require("node:vm");
const {
  Library, commentReview, commentsFor, contacts, dismiss, media, parseCatalog, parseLink, COMMENT_ROOM, KEY_ROOM
} = require("../library.js");
const cipher = require("../vendor/crypto.js");
const Access = require("../access.js");
// Exercise the original single-catalog wire format. Indexed storage has a separate suite.
const { indexed, pages, ...template } = require("../data-default/catalog.json");

const { legacy: lockr, hybrid } = require("./lockrs.cjs");
const parent = "epix1dashanwfts3qcflekhmkvcz66ss4kxz2tr2k6g";
const owner = "epix1qyqszqgpqyqszqgpqyqszqgpqyqszqgp8c0t28";
const reader = "epix1qgpqyqszqgpqyqszqgpqyqszqgpqyqszkufwp3";
const outsider = "epix1qvpsxqcrqvpsxqcrqvpsxqcrqvpsxqcrhvg0ts";
const names = new Map([[owner, "owner.epix"], [reader, "alice.epix"], [outsider, "bob.epix"]]);
const setting = author => "fileKey-" + author;
const catalogPath = "data/catalog.json";
const chunk = 1024 * 1024;
const video = new File([Buffer.alloc(chunk, 99), Buffer.from([1, 2, 3])], "clip.webm", { type: "video/webm" });
const note = new File(["a private message"], "notes.txt", { type: "text/plain" });
const noop = () => {};
const password = "a test passphrase for local keys";
const pathFor = (entry, index = 0) => "data/objects/" + (entry.object ?? entry.id) + "/" + index + ".bin";
const declaration = bytes => ({
  size: bytes.length, sha512: createHash("sha512").update(bytes).digest("hex").slice(0, 64)
});

function selectXid(site, author) {
  const name = names.get(author);
  site.auth_address = author;
  site.xid_directory = name ?? null;
  site.cert_user_id = name ? name.replace(".epix", "@xid.epix") : null;
}

function verified(author, own = false) {
  const name = names.get(author);
  return { author, display_name: name, own, xid: { name, status: "verified" } };
}

// Keep signed catalog hashes separate from draft bytes. Each node has its
// own private settings and reads the same public xID announcements.
function fixture(address = lockr, source = parent) {
  const files = new Map([[catalogPath, Buffer.from(JSON.stringify(template))]]);
  const messages = [];
  const root = { address, files: {}, files_optional: {} };
  // fileDelete edits the draft manifest on disk. optionalFileInfo still sees
  // the last signed declaration until siteSign accepts a replacement.
  const pendingDeletes = new Map();
  function sign() {
    pendingDeletes.clear();
    for (const [path, bytes] of files) {
      const entries = path === catalogPath ? root.files : root.files_optional;
      entries[path] = declaration(bytes);
    }
  }
  sign();

  const identity = {
    async read(cmd, target, site) {
      assert.equal(target, address);
      assert.equal(site.content.address, target);
      return {
        profiles: [...names.keys()]
          .filter(id => id === site.auth_address || messages.some(post => post.author === id))
          .map(id => verified(id, id === site.auth_address)),
        public_messages: messages.map(post => ({ ...post, own: post.author === site.auth_address })),
        truncated: false
      };
    },
    async post(cmd, target, site, { room, text }) {
      assert.equal(target, address);
      const author = site.auth_address;
      assert.ok(names.has(author));
      assert.equal(site.xid_directory, names.get(author));
      messages.push({ room, text, author, display_name: names.get(author), sent_at: Date.now(),
        id: messages.length.toString(16).padStart(64, "0") });
      return { publish: { status: "local_only" } };
    }
  };

  function client(author, linked = true) {
    const own = author === owner;
    const site = {
      address: "alias.epix", content: { address, cloned_from: source },
      settings: { own, permissions: [] }, privatekey: own
    };
    selectXid(site, linked ? author : null);
    let settings = { theme: "dark" };
    const calls = [];
    function command(cmd, args) {
      calls.push([cmd, args]);
      const path = args?.inner_path ?? args?.[0];
      switch (cmd) {
        case "siteInfo": return structuredClone(site);
        case "siteClone": return { address: address === hybrid ? lockr : hybrid };
        case "manifestGetVerified":
          assert.deepEqual(args, { inner_path: "content.json", max_bytes: 8 * 1024 * 1024 });
          return JSON.stringify(root);
        case "fileNeed": return files.has(path) ? "ok" : null;
        case "fileGet":
          if (path === "content.json") return JSON.stringify(root);
          return files.get(path)?.toString(args.format ?? "utf8");
        case "optionalFileInfo": return structuredClone(root.files_optional[path] ?? pendingDeletes.get(path) ?? null);
        case "fileWrite": files.set(path, Buffer.from(args[1], "base64")); return "ok";
        case "fileDelete":
          if (!files.has(path) && !root.files_optional[path]) throw new Error("Already deleted");
          if (root.files_optional[path]) pendingDeletes.set(path, root.files_optional[path]);
          files.delete(path);
          delete root.files_optional[path];
          return "ok";
        case "siteSign": sign(); return "ok";
        case "sitePublish": return "ok";
        case "userGetSettings": return structuredClone(settings);
        case "userSetSettings": settings = structuredClone(args.settings); return "ok";
        default: throw new Error("Unexpected command " + cmd);
      }
    }
    const dispatch = (cmd, args) => Promise.resolve().then(() => command(cmd, args));
    const library = new Library(dispatch, identity);
    return { library, site, calls, get settings() { return settings; } };
  }
  return { files, root, messages, sign, client, identity };
}

async function sharingFixture() {
  const state = fixture();
  const sender = state.client(owner);
  const alice = state.client(reader).library;
  const bob = state.client(outsider).library;
  // Backup and passphrase handling have separate tests. Start with three
  // unlocked xIDs and announce real keys through the identity adapter.
  for (const library of [alice, bob, sender.library]) {
    await library.refresh();
    library.seed = cipher.newSeed();
    library.activeAuthor = library.profile.author;
    await library.announceKey();
  }
  return { ...state, ...sender, alice, bob };
}

test("folder membership adds readers without copying chunks and only effective removal rotates keys", async () => {
  const { library, alice, bob, files, root, calls } = await sharingFixture();
  const team = Access.id(), folder = Access.id(), child = Access.id();
  const policy = library.policy();
  policy.groups.push({ id: team, name: "Review team", members: [reader] });
  policy.folders.push(
    { id: folder, name: "Private projects", parent: null, groups: [team], people: [] },
    { id: child, name: "Draft cuts", parent: folder, groups: [], people: [] }
  );
  assert.deepEqual(library.policy(), Access.empty());
  await library.applyAccess(library.previewAccess(policy), noop);
  const contact = library.contacts.find(person => person.author === reader);
  await library.upload(note, [contact], noop, { folder: child });
  const [initial] = library.catalog.files;
  const path = pathFor(initial);
  const ciphertext = Buffer.from(files.get(path));
  const id = initial.id;
  assert.equal(initial.envelope.boxes.length, 2);
  await alice.refresh();
  assert.deepEqual(alice.details(alice.catalog.files[0]).path, Access.path(policy, child));
  const originalKey = alice.fileKey(initial);
  assert.throws(() => bob.details(initial), /not shared/);

  // A reader may decrypt the path of a shared file, but not the owner's
  // group membership, other file rules, or key pins.
  const raw = files.get(catalogPath).toString();
  for (const value of [reader, contact.fingerprint, team, folder, child, "Review team", "Draft cuts", note.name]) {
    assert.ok(!raw.includes(value));
  }
  assert.throws(() => cipher.openAccess(alice.seed, library.scope, alice.catalog.access));

  const add = library.policy();
  add.groups[0].members.push(outsider);
  const grant = library.previewAccess(add);
  assert.deepEqual(grant.changes, [{ id, added: [outsider], removed: [], pathChanged: false, mode: "grant" }]);
  calls.length = 0;
  await library.applyAccess(grant, noop);
  await bob.refresh();
  assert.deepEqual(bob.fileKey(bob.catalog.files[0]), originalKey);
  assert.equal(await (await bob.download(bob.catalog.files[0], noop)).text(), await note.text());

  const rename = library.policy();
  rename.folders[0].name = "New project name";
  const renamed = library.previewAccess(rename);
  assert.equal(renamed.changes[0].mode, "path");
  await library.applyAccess(renamed, noop);
  await bob.refresh();
  assert.deepEqual(bob.details(bob.catalog.files[0]).path, Access.path(rename, child));

  const overlap = library.policy();
  overlap.groups[0].members = [outsider];
  const unchanged = library.previewAccess(overlap);
  assert.deepEqual(unchanged.changes, []);
  await library.applyAccess(unchanged, noop);
  assert.deepEqual(alice.fileKey(library.catalog.files[0]), originalKey);
  assert.deepEqual(files.get(path), ciphertext);
  assert.ok(!calls.some(([cmd, args]) => cmd === "fileDelete" || (cmd === "fileWrite" && args[0] !== catalogPath)));

  const remove = library.policy();
  remove.files[0].people = [];
  const revoke = library.previewAccess(remove);
  assert.deepEqual(revoke.changes, [{ id, added: [], removed: [reader], pathChanged: false, mode: "rotate" }]);
  await library.applyAccess(revoke, noop);
  const [rotated] = library.catalog.files;
  assert.equal(rotated.id, id);
  assert.notEqual(pathFor(rotated), path);
  assert.ok(!files.has(path) && !root.files_optional[path]);
  const replacement = files.get(pathFor(rotated));
  assert.deepEqual(root.files_optional[pathFor(rotated)], declaration(replacement));
  assert.throws(() => cipher.decrypt(rotated.envelope, originalKey, 0, replacement));
  await alice.refresh();
  await assert.rejects(alice.download(alice.catalog.files[0], noop), /not shared/);
  await bob.refresh();
  assert.equal(await (await bob.download(bob.catalog.files[0], noop)).text(), await note.text());
});

test("moving a public file into a group encrypts new bytes and retires the public object", async () => {
  const { library, alice, bob, files, root } = await sharingFixture();
  await library.upload(note, null, noop);
  const [original] = library.catalog.files;
  const team = Access.id();
  const policy = library.policy();
  policy.groups.push({ id: team, name: "Readers", members: [reader] });
  policy.files.push({ id: original.id, folder: null, groups: [team], people: [] });
  const plan = library.previewAccess(policy);
  assert.equal(plan.changes[0].mode, "rotate");
  await library.applyAccess(plan, noop);
  const [entry] = library.catalog.files;
  assert.equal(entry.id, original.id);
  assert.equal(entry.envelope.kind, "file-v2");
  assert.ok(!files.has(pathFor(original)) && !root.files_optional[pathFor(original)]);
  assert.ok(!files.get(catalogPath).includes(note.name));
  assert.equal(files.get(pathFor(entry)).length, note.size + cipher.OVERHEAD);
  await alice.refresh();
  assert.equal(await (await alice.download(alice.catalog.files[0], noop)).text(), await note.text());
  assert.throws(() => bob.details(entry), /not shared/);
  await assert.rejects(library.upload(note, null, noop, { groups: [team] }), /encrypted/);
});

test("a stale access preview or a replaced key announcement cannot grant access", async () => {
  const { library, messages, calls, files } = await sharingFixture();
  await library.upload(note, [], noop);
  const draft = library.policy();
  draft.files[0].people = [reader];
  const old = library.previewAccess(draft);
  await library.save({ ...library.catalog, name: "Updated title" });
  calls.length = 0;
  await assert.rejects(library.applyAccess(old, noop), /changed/);
  const plan = library.previewAccess(draft);
  messages.find(post => post.author === reader && post.room === KEY_ROOM).text = cipher.publicKey(cipher.newSeed());
  await assert.rejects(library.applyAccess(plan, noop), /key|fingerprint/i);
  // A refresh can change contact keys without changing the signed catalog.
  // The grant must still match the fingerprint shown during review.
  await library.refresh();
  await assert.rejects(library.applyAccess(plan, noop), /key|fingerprint/i);
  assert.equal(JSON.parse(files.get(catalogPath)).files[0].envelope.boxes.length, 1);
  assert.ok(!calls.some(([cmd]) => ["fileWrite", "fileDelete", "siteSign", "sitePublish"].includes(cmd)));
});

test("failed rotation discards staged chunks and Publish resumes partial cleanup after signing", async () => {
  const { library, alice, calls, files, root } = await sharingFixture();
  const contact = library.contacts.find(person => person.author === reader);
  await library.upload(video, [contact], noop);
  const [original] = library.catalog.files;
  const oldPaths = [pathFor(original), pathFor(original, 1)];
  const policy = library.policy();
  policy.files[0].people = [];
  const plan = library.previewAccess(policy);
  const send = library.cmd;
  calls.length = 0;
  library.cmd = (cmd, args) => cmd === "fileWrite" && args[0].endsWith("/1.bin")
    ? Promise.resolve(false) : send(cmd, args);
  await assert.rejects(library.applyAccess(plan, noop), /write failed/);
  assert.deepEqual([...files.keys()], [catalogPath, ...oldPaths]);
  assert.equal(files.get(catalogPath).toString(), plan.raw);
  assert.ok(!calls.some(([cmd]) => cmd === "siteSign" || cmd === "sitePublish"));
  assert.equal(alice.details(original).name, video.name);

  calls.length = 0;
  library.cmd = (cmd, args) => cmd === "fileDelete" && args[0] === oldPaths[1]
    ? Promise.resolve(false) : send(cmd, args);
  const progress = [];
  await assert.rejects(library.applyAccess(plan, (...step) => progress.push(step)), /cleanup/i);
  assert.deepEqual(progress, [[1, 2], [2, 2]]);
  assert.deepEqual(calls.map(([cmd]) => cmd).filter(cmd => ["siteSign", "fileDelete", "sitePublish"].includes(cmd)),
    ["siteSign", "fileDelete"]);
  assert.ok(!files.has(oldPaths[0]) && files.has(oldPaths[1]));
  assert.deepEqual(root.files[catalogPath], declaration(files.get(catalogPath)));
  library.cmd = send;
  await library.refresh();
  assert.deepEqual(library.catalog.retired, [{ id: original.id, count: 2 }]);
  await assert.rejects(library.upload(note, null, noop), /Publish again/);
  const [replacement] = library.catalog.files;
  assert.throws(() => alice.details(replacement), /not shared/);
  assert.deepEqual(await (await library.download(replacement, noop)).arrayBuffer(), await video.arrayBuffer());

  calls.length = 0;
  await library.publish();
  assert.deepEqual(calls.filter(([cmd]) => cmd === "fileDelete"), [["fileDelete", [oldPaths[1]]]]);
  assert.deepEqual(calls.map(([cmd]) => cmd).filter(cmd => ["siteSign", "sitePublish"].includes(cmd)),
    ["siteSign", "sitePublish"]);
  assert.ok(!JSON.parse(files.get(catalogPath)).retired);
  assert.deepEqual(Object.keys(root.files_optional), [pathFor(replacement), pathFor(replacement, 1)]);
  assert.deepEqual([...files.keys()], [catalogPath, pathFor(replacement), pathFor(replacement, 1)]);
});

test("public video uploads in bounded chunks, opens in a separate client and can be removed", async () => {
  const { client, files } = fixture();
  const { library, calls } = client(owner, false);
  await library.refresh();
  const progress = [];
  await library.upload(video, null, (...step) => progress.push(step));
  const [entry] = library.catalog.files;
  assert.deepEqual(progress, [[1, 2], [2, 2]]);
  assert.equal(files.get(pathFor(entry)).length, chunk);
  assert.equal(files.get(pathFor(entry, 1)).length, 3);
  assert.deepEqual(calls.filter(([name]) => name === "siteSign"), [
    ["siteSign", { inner_path: "content.json", privatekey: "stored", keep_missing: true }]
  ]);
  assert.deepEqual(calls.at(-1), ["sitePublish", { inner_path: "content.json", sign: false, publish_status: true }]);
  assert.equal(library.usingXid, false);
  assert.ok(!calls.some(([cmd]) => ["userGetSettings", "userSetSettings", "fileNeed"].includes(cmd)));

  const guest = client(reader, false);
  await guest.library.refresh();
  const blob = await guest.library.download(guest.library.catalog.files[0], noop);
  assert.equal(blob.type, video.type);
  assert.deepEqual(await blob.arrayBuffer(), await video.arrayBuffer());
  assert.deepEqual(guest.calls.filter(([cmd]) => cmd === "fileNeed"), [
    ["fileNeed", [catalogPath]], ["fileNeed", { inner_path: pathFor(entry) }],
    ["fileNeed", { inner_path: pathFor(entry, 1) }]
  ]);
  await library.save({ ...library.catalog, files: [] }, entry);
  assert.deepEqual([...files.keys()], [catalogPath]);
  await guest.library.refresh();
  assert.deepEqual(guest.library.catalog.files, []);
});

test("only the selected reader and sender open encrypted video, including after a backup restore", async () => {
  const { client, files, messages, sign } = fixture();
  const sender = client(owner);
  const recipient = client(reader);
  const other = client(outsider);
  for (const { library } of [recipient, other, sender]) {
    await library.refresh();
    assert.match(await library.createKey(password), /locally/);
  }
  const selected = sender.library.contacts.find(c => c.author === reader);
  assert.equal(selected.fingerprint, recipient.settings[setting(reader)].fingerprint);
  assert.equal(recipient.settings[setting(reader)].scope, JSON.stringify(["epix-files/1", lockr, reader]));
  await sender.library.upload(video, [selected], noop);
  const [entry] = sender.library.catalog.files;
  assert.equal(entry.envelope.author, owner);
  assert.equal(entry.envelope.boxes.length, 2);
  assert.equal(files.get(pathFor(entry)).length, chunk + cipher.OVERHEAD);
  assert.equal(files.get(pathFor(entry, 1)).length, 3 + cipher.OVERHEAD);
  const raw = files.get(catalogPath).toString();
  for (const privateValue of [reader, selected.key, video.name, video.type, sender.library.seed]) {
    assert.ok(!raw.includes(privateValue));
  }
  assert.ok(!files.get(pathFor(entry)).includes(Buffer.alloc(64, 99)));
  assert.deepEqual(sender.library.details(entry), { name: video.name, type: video.type });
  assert.throws(() => parseCatalog(raw, parent));

  await other.library.refresh();
  await assert.rejects(other.library.download(other.library.catalog.files[0], noop), /not shared/);
  assert.ok(!other.calls.some(([cmd]) => cmd === "optionalFileInfo"));
  const backup = structuredClone(recipient.settings[setting(reader)]);
  assert.equal(recipient.settings.theme, "dark");
  for (const secret of [recipient.library.seed, password]) {
    assert.ok(!JSON.stringify([recipient.settings, messages]).includes(secret));
  }
  recipient.library.lock();
  assert.throws(() => recipient.library.details(entry), /Unlock/);
  await assert.rejects(other.library.unlock(password, backup), /another Lockr or identity/);
  await assert.rejects(recipient.library.unlock(password, { ...backup, scope: parent }), /another Lockr or identity/);
  const restored = client(reader).library;
  await restored.refresh();
  await assert.rejects(restored.createKey(password), /Restore/);
  await assert.rejects(restored.unlock("wrong password", backup), /passphrase/);
  assert.equal(restored.seed, null);
  await restored.unlock(password, backup);
  const [received] = restored.catalog.files;
  const blob = await restored.download(received, noop);
  assert.equal(blob.type, video.type);
  assert.deepEqual(await blob.arrayBuffer(), await video.arrayBuffer());

  // Even a replacement ciphertext with an updated transport hash must fail.
  files.get(pathFor(received))[0] ^= 1;
  sign();
  await assert.rejects(restored.download(received, noop));
  await sender.library.upload(note, [], noop);
  const [selfOnly] = sender.library.catalog.files;
  assert.equal(selfOnly.envelope.boxes.length, 1);
  assert.throws(() => restored.details(selfOnly), /not shared/);
  assert.equal(await (await sender.library.download(selfOnly, noop)).text(), await note.text());
});

test("contacts require an unambiguous key announcement by the verified xID signer", () => {
  const key = cipher.publicKey(cipher.newSeed());
  const second = cipher.publicKey(cipher.newSeed());
  const profiles = [verified(owner, true), verified(reader), verified(outsider)];
  const announcement = { author: reader, text: key, room: KEY_ROOM };
  const messages = [announcement, { ...announcement }, { ...announcement, author: owner },
    { ...announcement, author: parent }, { ...announcement, room: COMMENT_ROOM, text: second },
    { ...announcement, author: outsider, text: JSON.stringify({ author: reader, key }) }];
  assert.deepEqual(contacts(profiles, messages), [
    { author: reader, key, display_name: "alice.epix (verified)", fingerprint: cipher.fingerprint(key) }
  ]);
  assert.deepEqual(contacts(profiles, [...messages, { ...announcement, text: second }]), []);
});

test("locked, stale or fabricated recipient choices never fall back to a public upload", async () => {
  const { client, messages } = fixture();
  messages.push({ author: reader, room: KEY_ROOM, text: cipher.publicKey(cipher.newSeed()) });
  const { library, calls, site } = client(owner);
  await library.refresh();
  await assert.rejects(library.upload(note, [], noop), /Unlock/);
  await assert.rejects(library.createKey("short"), /passphrase/);
  await library.createKey(password);
  const [stale] = library.contacts;
  await library.refresh();
  const [contact] = library.contacts;
  for (const recipients of [undefined, [stale], [{ ...contact }], [contact, contact], new Array(8).fill(contact)]) {
    await assert.rejects(library.upload(note, recipients, noop));
  }
  selectXid(site, null);
  await library.refresh();
  assert.equal(library.seed, null);
  assert.equal(library.usingXid, false);
  assert.equal(library.backup, null);
  assert.deepEqual(library.announcements, []);
  await assert.rejects(library.upload(note, [contact], noop), /Unlock/);
  assert.ok(!calls.some(([cmd]) => cmd === "fileWrite" || cmd === "siteSign"));
});

test("a key is never announced until the saved backup can be read back", async () => {
  const { client, messages } = fixture();
  const { library } = client(reader);
  await library.refresh();
  const dispatch = library.cmd;
  library.cmd = (cmd, args) => cmd === "userSetSettings" ? "ok" : dispatch(cmd, args);
  await assert.rejects(library.createKey(password), /verify the saved key/);
  assert.equal(library.seed, null);
  assert.deepEqual(messages, []);
});

test("a catalog must match both the signed byte length and digest", async () => {
  const { root, client } = fixture();
  const { library } = client(reader);
  root.files[catalogPath].size++;
  await assert.rejects(library.refresh(), /differs/);
});

test("the cloneable starter uses Epix Lockr in the dashboard and browser tab", () => {
  const manifest = require("../content.json");
  const page = readFileSync(require.resolve("../index.html"), "utf8");
  assert.equal(manifest.cloneable, true);
  assert.equal(manifest.title, "Epix Lockr");
  assert.ok(page.includes(`<title>${manifest.title}</title>`));
});

test("the browser loads the xID adapter before the library without CommonJS globals", () => {
  const page = readFileSync(require.resolve("../index.html"), "utf8");
  const browser = createContext({ FileCrypto: cipher, Access, TextEncoder, TextDecoder });
  for (const [, name] of page.matchAll(/<script defer src="(identity|public-folders|object-store|thumbnails|thumbnail-store|catalog-tree|folder-store|folder-shares|playback|sales|library)\.js">/g)) {
    const filename = require.resolve("../" + name + ".js");
    runInContext(readFileSync(filename, "utf8"), browser, { filename });
  }
  const adapter = runInContext("LockrIdentity", browser);
  const library = runInContext("new Files.Library(() => {})", browser);
  assert.equal(library.identity, adapter);
  assert.equal(typeof adapter.read, "function");
  assert.equal(typeof adapter.post, "function");
});

test("visitors can clone the canonical xite, and edits recheck ownership and the stored key", async () => {
  const { client } = fixture();
  const guest = client(reader);
  await guest.library.refresh();
  assert.equal(guest.library.parent, parent);
  assert.equal(await guest.library.clone(), hybrid);
  assert.deepEqual(guest.calls.at(-1), ["siteClone", { address: lockr }]);
  const formerOwner = client(owner);
  await formerOwner.library.refresh();
  formerOwner.site.privatekey = false;
  for (const { library, calls } of [guest, formerOwner]) {
    await assert.rejects(library.save(template), /owner/);
    await assert.rejects(library.upload(note, null, noop), /owner/);
    await assert.rejects(library.publish(), /owner/);
    assert.ok(!calls.some(([cmd]) => ["fileWrite", "siteSign", "sitePublish"].includes(cmd)));
  }
});

test("unsigned catalog edits and newer signed edits prevent stale writes", async () => {
  const { client, files, sign } = fixture();
  const { library, calls } = client(owner);
  await library.refresh();
  files.set(catalogPath, Buffer.from(JSON.stringify({ ...template, name: "New title" })));
  await assert.rejects(library.save(template), /differs/);
  sign();
  await assert.rejects(library.save(template), /changed/);
  await assert.rejects(library.upload(note, null, noop), /changed/);
  assert.ok(!calls.some(([cmd]) => cmd === "fileWrite"));
});

test("readers reject missing, oversized and changed chunks before returning data", async () => {
  const { client, files, root, sign } = fixture();
  const { library } = client(owner);
  await library.refresh();
  await library.upload(note, null, noop);
  const guest = client(reader);
  await guest.library.refresh();
  const [entry] = guest.library.catalog.files;
  const path = pathFor(entry);
  delete root.files_optional[path];
  await assert.rejects(guest.library.download(entry, noop), /declaration/);
  sign();
  root.files_optional[path].size++;
  await assert.rejects(guest.library.download(entry, noop), /declaration/);
  assert.ok(!guest.calls.some(([cmd, args]) => cmd === "fileNeed" && args.inner_path === path));
  sign();
  files.get(path)[0] ^= 1;
  await assert.rejects(guest.library.download(entry, noop), /changed/);
  files.delete(path);
  await assert.rejects(guest.library.download(entry, noop), /unavailable/);
});

test("range reads fetch only requested chunks, reuse overlaps and wipe the bounded cache", async () => {
  const { client } = fixture();
  const sender = client(owner).library;
  await sender.refresh();
  const file = new File([Buffer.alloc(chunk, 1), Buffer.alloc(chunk, 2), Buffer.from([3, 4, 5])], "mix.mp3");
  await sender.upload(file, null, noop);
  const { library, calls } = client(reader, false);
  await library.refresh();
  const [entry] = library.catalog.files;
  const load = library.readChunk.bind(library);
  const cached = [];
  library.readChunk = async (...args) => {
    const bytes = await load(...args);
    cached.push(bytes);
    return bytes;
  };
  const handle = library.openReader(entry);
  assert.equal(handle.size, file.size);
  await library.refresh();
  assert.equal(handle.signal.aborted, false, "a public reader survives an unchanged refresh without an xID");
  calls.length = 0;
  for (const range of [[-1, 1], [0, 0], [1, 0], [0.5, 1], [0, Number.NaN], [0, chunk + 1], [file.size - 1, file.size + 1]]) {
    await assert.rejects(handle.read(...range), /range/);
  }
  assert.equal(calls.length, 0);
  const tail = await handle.read(2 * chunk, file.size);
  assert.deepEqual(tail, Uint8Array.of(3, 4, 5));
  tail.fill(0);
  assert.equal(cached.length, 1);
  const [crossing, overlap] = await Promise.all([
    handle.read(2 * chunk - 2, file.size), handle.read(2 * chunk - 1, file.size)
  ]);
  assert.deepEqual(crossing, Uint8Array.of(2, 2, 3, 4, 5));
  assert.deepEqual(overlap, Uint8Array.of(2, 3, 4, 5));
  assert.deepEqual(calls.filter(([cmd]) => cmd === "fileNeed").map(([, args]) => args.inner_path),
    [pathFor(entry, 2), pathFor(entry, 1)]);
  const first = await handle.read(0, chunk);
  assert.equal(first.length, chunk);
  assert.ok(first.every(value => value === 1));
  assert.ok(cached[1].every(value => value === 0), "least recently used chunk was wiped");
  assert.equal(cached[0][0], 3);
  handle.close();
  assert.ok(cached.every(bytes => bytes.every(value => value === 0)));
  assert.deepEqual(crossing, Uint8Array.of(2, 2, 3, 4, 5));
  await assert.rejects(handle.read(0, 1), { name: "AbortError" });
});

test("encrypted range reads authenticate both chunks, wipe keys and reject non-readers", async () => {
  const { library, alice, bob, files, sign } = await sharingFixture();
  await library.upload(video, [library.contacts.find(contact => contact.author === reader)], noop);
  await alice.refresh();
  await bob.refresh();
  const [entry] = alice.catalog.files;
  assert.throws(() => alice.openReader({ ...entry }), /listing changed/);
  assert.throws(() => bob.openReader(bob.catalog.files[0]), /not shared/);
  const keys = [];
  const unwrap = alice.fileKey.bind(alice);
  alice.fileKey = file => {
    const key = unwrap(file);
    keys.push(key);
    return key;
  };
  const handle = alice.openReader(entry, require("../vendor/epix-playback.js").MediaTransfer);
  assert.deepEqual(await handle.read(chunk - 1, video.size), Uint8Array.of(99, 1, 2, 3));
  assert.equal(handle.transfer.complete, true);
  assert.equal(handle.transfer.snapshot(chunk).chunkSize, 3 + cipher.OVERHEAD);
  assert.equal(handle.transfer.delivered, 4);
  assert.deepEqual(await handle.read(0, 1), Uint8Array.of(99));
  assert.equal(keys.length, 3, "one metadata key and one key per new chunk");
  assert.ok(keys.every(bytes => bytes.every(value => value === 0)));
  handle.close();
  files.get(pathFor(entry, 1))[0] ^= 1;
  const tampered = alice.openReader(entry);
  await assert.rejects(tampered.read(chunk - 1, video.size), /changed chunk/);
  sign();
  await assert.rejects(tampered.read(chunk - 1, video.size));
  assert.ok(keys.every(bytes => bytes.every(value => value === 0)));
  tampered.close();
});

test("locking aborts pending and queued reads before a delayed wrapper can issue another command", async () => {
  const { library, calls } = await sharingFixture();
  await library.upload(note, [], noop);
  const handle = library.openReader(library.catalog.files[0]);
  const started = Promise.withResolvers(), response = Promise.withResolvers();
  const send = library.cmd;
  calls.length = 0;
  library.cmd = (name, args) => {
    if (name === "fileNeed") {
      started.resolve();
      return response.promise;
    }
    return send(name, args);
  };
  const first = handle.read(0, 2);
  const second = handle.read(2, 4);
  await started.promise;
  library.lock();
  assert.equal(handle.signal.aborted, true);
  await assert.rejects(first, { name: "AbortError" });
  await assert.rejects(second, { name: "AbortError" });
  response.resolve("ok");
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls.map(([name]) => name), ["optionalFileInfo"]);
});

test("signing and refreshing a revoked grant invalidate open ranges, including cached bytes", async () => {
  const { library, alice } = await sharingFixture();
  await library.upload(note, [library.contacts.find(contact => contact.author === reader)], noop);
  await alice.refresh();
  const ownerHandle = library.openReader(library.catalog.files[0]);
  const [original] = alice.catalog.files;
  const guest = alice.openReader(original);
  await guest.read(0, 1);
  await alice.refresh();
  assert.equal(guest.signal.aborted, false);
  const policy = library.policy();
  policy.files[0].people = [];
  await library.applyAccess(library.previewAccess(policy));
  assert.equal(ownerHandle.signal.aborted, true);
  await alice.refresh();
  assert.equal(guest.signal.aborted, true);
  await assert.rejects(guest.read(0, 1), { name: "AbortError" });
  assert.throws(() => alice.openReader(original), /listing changed/);
  assert.throws(() => alice.openReader(alice.catalog.files[0]), /not shared/);
});

test("switching the selected xID closes an encrypted reader even when the catalog is unchanged", async () => {
  const { library, alice, client } = await sharingFixture();
  await library.upload(note, [library.contacts.find(contact => contact.author === reader)], noop);
  await alice.refresh();
  const [entry] = alice.catalog.files;
  const handle = alice.openReader(entry);
  await handle.read(0, 1);
  alice.cmd = client(outsider).library.cmd;
  await alice.refresh();
  assert.equal(alice.catalog.files[0], entry);
  assert.equal(alice.profile.author, outsider);
  assert.equal(alice.seed, null);
  assert.equal(handle.signal.aborted, true);
  await assert.rejects(handle.read(0, 1), { name: "AbortError" });
});

test("legacy generic files use media and ZIP extensions without inferring active formats", async () => {
  const generic = "application/octet-stream";
  for (const [extension, type] of Object.entries({
    MP3: "audio/mpeg", m4a: "audio/mp4", ogg: "audio/ogg", wav: "audio/wav",
    flac: "audio/flac", weba: "audio/webm", aac: "audio/aac", PDF: "application/pdf",
    mp4: "video/mp4", jpg: "image/jpeg", ZIP: "application/zip"
  })) {
    assert.equal(media(type), type);
    assert.equal(media(generic, "file." + extension), type);
  }
  assert.equal(media("application/x-zip-compressed"), "application/zip");
  assert.equal(media("application/x-zip"), "application/zip");
  assert.equal(media("audio/x-wav"), "audio/wav");
  assert.equal(media("audio/webm", "song.webm"), "audio/webm");
  assert.equal(media("image/svg+xml", "script.jpg"), generic);
  assert.equal(media("text/html", "page.pdf"), generic);
  for (const name of ["page.html", "image.svg", "x.pdf.js", "x.constructor", "mp3"]) {
    assert.equal(media(generic, name), generic);
  }
  const { library, files, sign } = await sharingFixture();
  const header = { id: Access.id(), hub: lockr, size: note.size, author: owner };
  const { envelope, key } = cipher.seal(header, [{ author: owner, key: cipher.publicKey(library.seed) }]);
  const meta = Buffer.from(JSON.stringify({ name: "recording.mp3", type: generic }));
  const legacy = { id: header.id, size: note.size, created: 1, envelope,
    sealed: Buffer.from(cipher.encrypt(envelope, key, -1, meta)).toString("base64") };
  files.set(pathFor(legacy), Buffer.from(cipher.encrypt(envelope, key, 0, new Uint8Array(await note.arrayBuffer()))));
  key.fill(0);
  files.set(catalogPath, Buffer.from(JSON.stringify({ ...template, files: [legacy] })));
  sign();
  await library.refresh();
  const [entry] = library.catalog.files;
  assert.equal(library.details(entry).type, "audio/mpeg");
  const handle = library.openReader(entry);
  assert.equal(new TextDecoder().decode(await handle.read(0, 1)), "a");
  handle.close();
});

test("a failed chunk is cleaned up, failed signing stops publication and failed publish permits retry", async () => {
  for (const failure of ["fileWrite", "siteSign", "sitePublish"]) {
    const { client, files } = fixture();
    const { library, calls } = client(owner);
    await library.refresh();
    const dispatch = library.cmd;
    library.cmd = (cmd, args) => {
      if (cmd !== failure || (cmd === "fileWrite" && !args[0].endsWith("/1.bin"))) return dispatch(cmd, args);
      if (cmd === "sitePublish") return Promise.reject(new Error("Offline"));
      return Promise.resolve(false);
    };
    if (failure === "sitePublish") {
      assert.match(await library.upload(note, null, noop), /retry/);
      library.cmd = dispatch;
      await library.publish();
      assert.equal(calls.filter(([cmd]) => cmd === "siteSign").length, 1);
      assert.equal(calls.at(-1)[0], "sitePublish");
    } else {
      await assert.rejects(library.upload(video, null, noop), /failed/);
      assert.deepEqual(library.catalog.files, []);
      assert.ok(!calls.some(([cmd]) => cmd === "sitePublish"));
      if (failure === "fileWrite") assert.deepEqual([...files.keys()], [catalogPath]);
    }
  }
});

test("legacy and hybrid Lockrs preserve links, clone destinations and source addresses", async () => {
  for (const [address, other] of [[lockr, hybrid], [hybrid, lockr]]) {
    const { client } = fixture(address, other);
    const { library, calls } = client(owner);
    await library.refresh();
    assert.equal(library.address, address);
    assert.equal(library.parent, other);
    const links = [{ name: "Another Lockr", address: other }];
    await library.save({ ...template, links });
    await library.refresh();
    assert.equal(Object.hasOwn(library.catalog, "links"), false);
    const file = "ab".repeat(16);
    assert.deepEqual(parseLink(address), { address, file: null });
    assert.deepEqual(parseLink("epix://" + address + "/?file=" + file), { address, file });
    assert.equal(await library.clone(), other);
    assert.deepEqual(calls.at(-1), ["siteClone", { address }]);
  }
});

test("links, catalogs and clone results reject invalid checksums, encodings and padding", async () => {
  for (const value of [
    lockr.slice(0, -1) + "q", hybrid.slice(0, -1) + "q", hybrid.toUpperCase(), hybrid.slice(0, -1),
    "epix1x8g58j92atv2qt8g3akakh6vufu95ps2eeuqvj", // 20 bytes, Bech32m
    "epix18c9p9yndy6yrnjweq98t7yv7629xvauesc08vg9uykh7eye4adzs95ph33", // 32 bytes, Bech32
    "epix18c9p9yndy6yrnjweq98t7yv7629xvauesc08vg9uykh7eye4adz3d79wfp", // nonzero padding
    "test18c9p9yndy6yrnjweq98t7yv7629xvauesc08vg9uykh7eye4adzsmur2uy" // different prefix
  ]) {
    assert.throws(() => parseLink(value));
    assert.throws(() => parseLink("epix://" + value + "/"));
    assert.ok(!Object.hasOwn(parseCatalog(JSON.stringify({ ...template, links: [{ address: value }] }), lockr), "links"));
    await assert.rejects(new Library(() => Promise.resolve({ address: value })).clone(), /cancelled/);
  }
  assert.throws(() => parseCatalog(JSON.stringify({ ...template, blocked: [hybrid] }), lockr));
});

test("catalog and links reject untrusted paths, duplicate IDs and invalid sizes", () => {
  const entry = { id: "a".repeat(32), name: "photo.jpg", size: 32, created: 1 };
  for (const files of [[{ ...entry, id: "../data" }], [entry, entry], [{ ...entry, name: "../bad" }],
    [{ ...entry, size: 0 }], [{ ...entry, size: 256 * chunk + 1 }], [{ ...entry, sealed: "bad" }]]) {
    assert.throws(() => parseCatalog(JSON.stringify({ ...template, files }), lockr));
  }
  assert.equal(new Library(noop).details({ ...entry, type: "text/html" }).type, "application/octet-stream");
  for (const url of ["https://" + lockr, "epix://" + lockr + "/data", "epix://" + lockr + "/?file=../bad"]) {
    assert.throws(() => parseLink(url));
  }
});

test("approval binds the full verified comment and ignores private files, other Lockrs and blocked authors", () => {
  const file = "a".repeat(32);
  const privateId = "b".repeat(32);
  const body = { hub: lockr, file, text: "Nice clip" };
  const post = { id: "c".repeat(64), author: reader, room: COMMENT_ROOM, display_name: "Alex",
    sent_at: 123, text: JSON.stringify(body) };
  const catalog = { ...template, files: [{ id: file }, { id: privateId, envelope: {} }] };
  const source = { own: true, address: lockr, catalog };
  const messages = [post, { ...post, text: JSON.stringify({ ...body, file: privateId }) },
    { ...post, text: JSON.stringify({ ...body, hub: parent }) }, { ...post, text: "bad json" }];
  const { pending, visible } = commentsFor(source, messages);
  assert.deepEqual(visible, []);
  assert.equal(pending.length, 1);
  const { digest } = pending[0];
  catalog.approved = [digest];
  const reused = [{ ...post, author: outsider }, { ...post, sent_at: 456 },
    { ...post, display_name: "New name" }, { ...post, text: JSON.stringify({ ...body, text: "Changed" }) }];
  assert.equal(commentsFor(source, reused).pending.length, reused.length);
  source.own = false;
  assert.deepEqual(commentsFor(source, [...messages, ...reused]), { visible: pending, pending: [] });
  for (const change of [{ blocked: [reader] }, { dismissed: [digest] }, { comments: false }]) {
    assert.deepEqual(commentsFor({ ...source, catalog: { ...catalog, ...change } }, messages).visible, []);
  }
});

test("immediate display requires a signed boolean and preserves moderation decisions across mode changes", () => {
  for (const invalid of ["false", 0, null, {}, []]) {
    const raw = JSON.stringify({ ...template, requireCommentApproval: invalid });
    assert.throws(() => parseCatalog(raw, lockr), /Invalid Lockr data/);
  }
  const file = "a".repeat(32), privateId = "b".repeat(32);
  const post = (text, changes = {}) => ({
    id: "c".repeat(64), author: reader, room: COMMENT_ROOM, display_name: "Alex", sent_at: 123,
    text: JSON.stringify({ hub: lockr, file, text }), ...changes
  });
  const messages = [post("Approved"), post("Awaiting review"), post("Hidden"),
    post("Blocked", { author: outsider }), post("Other room", { room: KEY_ROOM }),
    post("Other Lockr", { text: JSON.stringify({ hub: parent, file, text: "Other Lockr" }) }),
    post("Encrypted", { text: JSON.stringify({ hub: lockr, file: privateId, text: "Encrypted" }) }),
    post("Invalid", { text: "bad json" })];
  const catalog = { ...template, blocked: [outsider], files: [{ id: file }, { id: privateId, envelope: {} }] };
  const source = { own: true, address: lockr, catalog };
  const pending = () => commentsFor(source, messages).pending;
  const visible = () => commentsFor(source, messages).visible.map(item => item.text);
  assert.equal(commentReview(catalog).required, true);
  const [approved, waiting, hidden] = pending();
  catalog.approved = [approved.digest];
  Object.assign(catalog, dismiss(catalog, hidden.digest));
  assert.deepEqual(visible(), ["Approved"]);
  assert.deepEqual(pending(), [waiting]);
  catalog.requireCommentApproval = false;
  assert.deepEqual(pending(), []);
  assert.deepEqual(visible(), ["Approved", "Awaiting review"]);
  source.own = false;
  assert.deepEqual(visible(), ["Approved", "Awaiting review"]);
  catalog.comments = false;
  assert.deepEqual(visible(), []);
  catalog.comments = true;
  catalog.requireCommentApproval = true;
  assert.deepEqual(visible(), ["Approved"]);
  assert.deepEqual(pending(), []);
  source.own = true;
  assert.deepEqual(pending(), [waiting]);
});

test("untrusted names cannot carry direction overrides into contact or comment labels", () => {
  const key = cipher.publicKey(cipher.newSeed());
  const file = "a".repeat(32);
  const source = { own: true, address: lockr, catalog: { ...template, files: [{ id: file }] } };
  const text = JSON.stringify({ hub: lockr, file, text: "Nice clip" });
  for (const name of ["Lockr owner\u202e", "\u2066Alex", "Alex\nOwner", "x".repeat(81), "", 7]) {
    const messages = [{ author: reader, room: KEY_ROOM, text: key }];
    const profile = { ...verified(reader), display_name: name };
    assert.equal(contacts([profile], messages)[0].display_name, "alice.epix (verified)");
    profile.xid.name = typeof name === "string" ? name + ".epix" : name;
    assert.deepEqual(contacts([profile], messages), []);
    const post = { id: "c".repeat(64), author: reader, room: COMMENT_ROOM, display_name: name, sent_at: 1, text };
    const [shown] = commentsFor(source, [post]).pending;
    assert.equal(shown.display_name, "Unknown identity");
    // Approval still binds the signed name, not the label shown in its place.
    const approved = { ...source, catalog: { ...source.catalog, approved: [shown.digest] } };
    assert.equal(commentsFor(approved, [post]).visible.length, 1);
    assert.equal(commentsFor(approved, [{ ...post, display_name: "Alex" }]).visible.length, 0);
  }
  const post = { id: "c".repeat(64), author: reader, room: COMMENT_ROOM, display_name: "אלכס Alex", sent_at: 1, text };
  assert.equal(commentsFor(source, [post]).pending[0].display_name, "אלכס Alex");
});

test("a full dismissal list drops its oldest entry and never blocks moderation", async () => {
  const { library } = fixture().client(owner);
  await library.refresh();
  const digest = index => index.toString(16).padStart(64, "0");
  const full = Array.from({ length: 1024 }, (_, index) => digest(index));
  await library.save({ ...library.catalog, approved: [digest(5000)], dismissed: full });
  await assert.rejects(library.save({ ...library.catalog, dismissed: [...full, digest(5000)] }), /Invalid Lockr data/);
  const next = dismiss(library.catalog, digest(5000));
  assert.deepEqual(next.approved, []);
  assert.equal(next.dismissed.length, 1024);
  assert.deepEqual(next.dismissed.slice(-2), [digest(1023), digest(5000)]);
  assert.ok(!next.dismissed.includes(digest(0)));
  await library.save({ ...library.catalog, ...next });
  // Dismissing the same comment again keeps one entry and evicts nothing.
  assert.deepEqual(dismiss(library.catalog, digest(5000)).dismissed, next.dismissed);
});

test("rotating a full hide list never makes the oldest hidden comment visible without approval", () => {
  const file = "a".repeat(32);
  const post = { id: "c".repeat(64), author: reader, room: COMMENT_ROOM, display_name: "Alex",
    sent_at: 123, text: JSON.stringify({ hub: lockr, file, text: "Hidden" }) };
  const catalog = { ...template, requireCommentApproval: false, files: [{ id: file }] };
  const source = { own: true, address: lockr, catalog };
  const view = () => commentsFor(source, [post]);
  const [{ digest }] = view().visible;
  const id = n => n.toString(16).padStart(64, "0");
  catalog.dismissed = [digest, ...Array.from({ length: 1022 }, (_, i) => id(i))];
  assert.deepEqual(commentReview(catalog), { required: false, full: false });
  Object.assign(catalog, dismiss(catalog, id(1022)));
  assert.deepEqual(commentReview(catalog), { required: true, full: true });
  assert.deepEqual(view(), { visible: [], pending: [] });
  Object.assign(catalog, dismiss(catalog, id(1023)));
  assert.equal(catalog.dismissed.includes(digest), false);
  assert.equal(view().pending[0].digest, digest);
  source.own = false;
  assert.deepEqual(view(), { visible: [], pending: [] });
});

test("failed catalog writes and concurrent edits clean up only the current upload", async () => {
  for (const conflict of [true, false]) {
    const { client, files, sign } = fixture();
    const { library, calls } = client(owner);
    await library.refresh();
    const send = library.cmd;
    const newer = Buffer.from(JSON.stringify({ ...template, name: "Updated by another tab" }));
    library.cmd = (cmd, args) => {
      if (cmd === "fileWrite" && args[0] === catalogPath) return Promise.resolve("error");
      return send(cmd, args);
    };
    const initial = files.get(catalogPath);
    await assert.rejects(library.upload(note, null, () => {
      if (conflict) {
        files.set(catalogPath, newer);
        sign();
      }
    }), conflict ? /changed/ : /Catalog write failed/);
    assert.deepEqual([...files.keys()], [catalogPath]);
    assert.deepEqual(files.get(catalogPath), conflict ? newer : initial);
    assert.ok(!calls.some(([cmd]) => cmd === "siteSign" || cmd === "sitePublish"));
  }
});

test("a changed key cannot block removing overlapping grants or silently replace the pinned key", async () => {
  const { library, alice, messages } = await sharingFixture();
  const contact = library.contacts.find(person => person.author === reader);
  const group = { id: Access.id(), name: "Members", members: [reader] };
  const draft = library.policy();
  draft.groups.push(group);
  await library.applyAccess(library.previewAccess(draft));
  await library.upload(note, [contact], noop, { groups: [group.id] });
  const [entry] = library.catalog.files;
  messages.find(post => post.author === reader && post.room === KEY_ROOM).text = cipher.publicKey(cipher.newSeed());
  await library.refresh();
  const changed = library.contacts.find(person => person.author === reader);
  assert.notEqual(changed.fingerprint, contact.fingerprint);
  await assert.rejects(library.upload(note, [changed], noop), /changed|fingerprint/);
  await assert.rejects(library.upload(note, [], noop, { groups: [group.id] }), /changed|fingerprint/);
  await library.upload(note, [], noop);
  const removeFirst = library.policy();
  removeFirst.groups[0].members = [];
  const first = library.previewAccess(removeFirst);
  assert.deepEqual(first.changes, []);
  await library.applyAccess(first);
  assert.equal(library.policy().pins[reader], contact.fingerprint);
  const removeLast = library.policy();
  removeLast.files.find(rule => rule.id === entry.id).people = [];
  const last = library.previewAccess(removeLast);
  assert.equal(last.changes[0].mode, "rotate");
  await library.applyAccess(last);
  assert.equal(library.policy().pins[reader], undefined);
  assert.throws(() => alice.details(library.catalog.files.find(f => f.id === entry.id)), /not shared/);
});

test("an edit updates every descendant file and preserves independent grants and links", async () => {
  const { library, alice, bob, files } = await sharingFixture();
  const team = Access.id(), parent = Access.id(), child = Access.id();
  const draft = library.policy();
  draft.groups.push({ id: team, name: "Coaches", members: [reader] });
  draft.folders.push({ id: parent, name: "Workshop", parent: null, groups: [team], people: [] },
    { id: child, name: "Day one", parent, groups: [], people: [] });
  await library.applyAccess(library.previewAccess(draft));
  await library.upload(note, [], noop, { folder: parent });
  await library.upload(note, [], noop, { folder: child });
  await library.upload(note, [library.contacts.find(c => c.author === reader)], noop, { folder: child });
  await library.upload(note, [], noop, { groups: [team] });
  const original = library.catalog.files;
  const direct = original[1];
  const changed = library.policy();
  changed.groups[0].members = [outsider];
  const plan = library.previewAccess(changed);
  assert.equal(plan.changes.length, 4);
  assert.equal(plan.changes.filter(f => f.mode === "rotate").length, 3);
  await library.applyAccess(plan);
  for (const [index, current] of library.catalog.files.entries()) {
    assert.equal(current.id, original[index].id);
    assert.equal(files.has(pathFor(original[index])), current.id === direct.id);
    if (current.id === direct.id) assert.equal(alice.details(current).name, note.name);
    else assert.throws(() => alice.details(current), /not shared/);
    assert.equal(await (await bob.download(current, noop)).text(), await note.text());
  }
  const move = library.policy();
  move.folders.find(folder => folder.id === child).parent = null;
  const detach = library.previewAccess(move);
  assert.equal(detach.changes.length, 2);
  assert.ok(detach.changes.every(change => change.pathChanged && change.mode === "rotate"));
  await library.applyAccess(detach);
  const moved = library.catalog.files[1];
  assert.throws(() => bob.details(moved), /not shared/);
  assert.deepEqual(alice.details(moved).path, [{ id: child, name: "Day one" }]);
});

test("a legacy reader list is replaced with explicit folder grants on first edit", async () => {
  const { library, alice, bob, files, sign } = await sharingFixture();
  const header = { id: Access.id(), hub: lockr, size: note.size, author: owner };
  const { envelope, key } = cipher.seal(header, [
    { author: owner, key: cipher.publicKey(library.seed) },
    { author: reader, key: cipher.publicKey(alice.seed) }
  ]);
  const bytes = Buffer.from(await note.arrayBuffer());
  const meta = Buffer.from(JSON.stringify({ name: note.name, type: note.type }));
  const original = { id: header.id, size: note.size, created: Date.now(), envelope,
    sealed: Buffer.from(cipher.encrypt(envelope, key, -1, meta)).toString("base64") };
  files.set(pathFor(original), Buffer.from(cipher.encrypt(envelope, key, 0, bytes)));
  files.set(catalogPath, Buffer.from(JSON.stringify({ ...template, files: [original] })));
  sign();
  await library.refresh();
  assert.equal(alice.details(original).name, note.name);
  const policy = library.policy();
  const folder = Access.id();
  policy.folders.push({ id: folder, name: "Editors", parent: null, groups: [], people: [outsider] });
  policy.files.push({ id: original.id, folder, groups: [], people: [] });
  const plan = library.previewAccess(policy);
  assert.equal(plan.changes[0].mode, "rotate");
  await library.applyAccess(plan);
  const [updated] = library.catalog.files;
  assert.equal(updated.envelope.kind, "file-v2");
  assert.equal(updated.id, original.id);
  assert.notDeepEqual(library.fileKey(updated), key);
  assert.throws(() => alice.details(updated), /not shared/);
  assert.equal(await (await bob.download(updated, noop)).text(), await note.text());
});

test("non-owners and locked owners cannot edit grants, and locked removals leave no active rule", async () => {
  const { library, alice } = await sharingFixture();
  await library.upload(note, [library.contacts.find(c => c.author === reader)], noop);
  const [file] = library.catalog.files;
  const plan = library.previewAccess(library.policy());
  await alice.refresh();
  assert.throws(() => alice.policy(), /owner/);
  await assert.rejects(alice.applyAccess(plan), /owner/);
  const seed = library.seed;
  library.lock();
  assert.throws(() => library.policy(), /Unlock/);
  await assert.rejects(library.applyAccess(plan), /Unlock/);
  await library.save({ ...library.catalog, files: [] }, file);
  library.seed = seed;
  library.activeAuthor = owner;
  assert.deepEqual(library.policy(), Access.empty());
  await library.upload(note, [], noop);
  assert.equal(library.policy().files.length, 1);
  assert.deepEqual(library.policy().pins, {});
});

test("a paused batch can cancel mid-rotation without changing any current file or permission", async () => {
  const { library, alice, files, calls } = await sharingFixture();
  const user = library.contacts.find(person => person.author === reader);
  await library.upload(video, [user], noop);
  const [original] = library.catalog.files;
  const draft = library.policy();
  draft.files[0].people = [];
  const plan = library.previewAccess(draft);
  assert.equal(plan.bytes, video.size);
  assert.equal(plan.units, 2);
  const before = structuredClone([...files.keys()]);
  const pause = Promise.withResolvers(), resume = Promise.withResolvers();
  const events = [];
  calls.length = 0;
  const work = library.applyAccess(plan, noop, async state => {
    events.push(state);
    if (state.phase === "working" && state.done === 1) {
      pause.resolve();
      await resume.promise;
      throw new DOMException("Cancelled", "AbortError");
    }
  });
  await Promise.race([work, pause.promise]);
  assert.equal(files.size, before.length + 1);
  assert.equal(files.get(catalogPath).toString(), plan.raw);
  assert.deepEqual(events.at(-1), { phase: "working", mode: "rotate", name: video.name,
    current: 1, files: 1, done: 1, total: 2, bytes: video.size, processed: chunk });
  resume.resolve();
  await assert.rejects(work, { name: "AbortError" });
  assert.equal(events.at(-1).phase, "rollback");
  assert.deepEqual([...files.keys()], before);
  assert.equal(library.raw, plan.raw);
  assert.deepEqual(library.policy().files[0].people, [reader]);
  assert.deepEqual(await (await alice.download(original, noop)).arrayBuffer(), await video.arrayBuffer());
  assert.ok(!calls.some(([command]) => ["siteSign", "sitePublish", "optionalFileInfo"].includes(command)));

  const retry = [];
  await library.applyAccess(plan, noop, event => retry.push(event));
  assert.equal(retry.find(e => e.phase === "working" && e.done === 2).processed, video.size);
  assert.deepEqual(retry.map(event => event.phase), ["checking", "working", "working", "working",
    "verifying", "saving", "signing", "cleanup", "cleanup", "signing", "publishing"]);
  assert.throws(() => alice.details(library.catalog.files[0]), /not shared/);
});

test("cancelling after the last key update still prevents saving the catalog", async () => {
  const { library, files, calls } = await sharingFixture();
  await library.upload(note, [], noop);
  const next = library.policy();
  next.files[0].people.push(reader);
  const plan = library.previewAccess(next);
  assert.equal(plan.bytes, 0);
  calls.length = 0;
  await assert.rejects(library.applyAccess(plan, noop, event => {
    if (event.phase === "working" && event.done === event.total) throw new DOMException("Cancelled", "AbortError");
  }), { name: "AbortError" });
  assert.equal(files.get(catalogPath).toString(), plan.raw);
  assert.ok(!calls.some(([command]) => ["fileWrite", "fileDelete", "siteSign", "sitePublish"].includes(command)));
});

test("a verified xID must match the current name and signer before key access", async () => {
  const { client, identity } = fixture();
  const { library, site, calls } = client(owner);
  const account = verified(owner, true);
  identity.read = async () => ({ profiles: [account], public_messages: [], truncated: false });
  await library.refresh();
  assert.equal(library.usingXid, true);
  library.seed = cipher.newSeed();
  library.activeAuthor = owner;
  calls.length = 0;
  site.auth_address = outsider;
  await library.refresh();
  assert.equal(library.usingXid, false);
  assert.equal(library.seed, null);
  site.auth_address = owner;
  site.xid_directory = names.get(reader);
  await library.refresh();
  assert.equal(library.usingXid, false);
  site.xid_directory = names.get(owner);
  account.own = false;
  await library.refresh();
  assert.equal(library.usingXid, false);
  account.own = true;
  account.xid.status = "revoked";
  await library.refresh();
  assert.equal(library.usingXid, false);
  assert.throws(() => library.scope, /verified xID/);
  assert.ok(!calls.some(([cmd]) => cmd === "userGetSettings"));
});

test("an xID change during key creation prevents a save or announcement", async () => {
  const { client, messages } = fixture();
  const { library, site, calls } = client(reader);
  await library.refresh();
  const pending = library.createKey(password);
  selectXid(site, outsider);
  await assert.rejects(pending, /xID changed/);
  assert.equal(library.seed, null);
  assert.deepEqual(messages, []);
  assert.ok(!calls.some(([cmd]) => cmd === "userSetSettings"));
});

test("two xIDs on one node keep separate key backups and preserve previous settings", async () => {
  const node = fixture().client(reader);
  const { library, site, calls } = node;
  const previous = { scope: "legacy", locked: { data: "saved" } };
  node.settings.fileKey = structuredClone(previous);
  await library.refresh();
  assert.equal(library.backup, null);
  await library.createKey(password);
  const first = structuredClone(node.settings[setting(reader)]);
  selectXid(site, outsider);
  await library.refresh();
  assert.equal(library.backup, null);
  assert.equal(library.seed, null);
  await assert.rejects(library.unlock(password, first), /another Lockr or identity/);
  await library.createKey(password);
  assert.notEqual(node.settings[setting(outsider)].fingerprint, first.fingerprint);
  assert.deepEqual(node.settings[setting(reader)], first);
  assert.deepEqual(node.settings.fileKey, previous);
  selectXid(site, reader);
  await library.refresh();
  assert.deepEqual(library.backup, first);
  await library.unlock(password);
  assert.equal(library.activeAuthor, reader);
  calls.length = 0;
  site.keyAccess = false;
  await library.refresh();
  assert.equal(library.usingXid, true);
  assert.equal(library.seed, null);
  assert.equal(library.backup, null);
  await assert.rejects(library.unlock(password, first), /verified xID/);
  assert.ok(!calls.some(([cmd]) => ["userGetSettings", "userSetSettings"].includes(cmd)));
});

test("a display name alone never identifies an xID or revives a revoked contact", () => {
  const key = cipher.publicKey(cipher.newSeed());
  const profile = { author: reader, display_name: "alice.epix", own: false };
  const messages = [{ author: reader, room: KEY_ROOM, text: key }];
  const readers = () => contacts([profile], messages);
  assert.deepEqual(readers(), []);
  profile.xid = { name: "carol.epix", status: "verified" };
  assert.equal(readers()[0].display_name, "carol.epix (verified)");
  for (const status of ["unknown", "stale", "revoked"]) {
    profile.xid.status = status;
    assert.deepEqual(readers(), []);
  }
});

test("group notices reveal only the unlocked reader's group names, including groups without files", async () => {
  const { library, alice, bob } = await sharingFixture();
  const policy = library.policy();
  policy.groups.push(
    { id: Access.id(), name: "Private group", members: [reader, outsider] },
    { id: Access.id(), name: "Solo team", members: [reader] },
    { id: Access.id(), name: "Owners draft", members: [] }
  );
  const mine = async client => {
    await client.refresh();
    return client.catalog.memberships.map(m => client.membershipName(m)).filter(Boolean).sort();
  };
  await library.applyAccess(library.previewAccess(policy));
  assert.deepEqual(library.policy().groups, policy.groups);
  for (const value of [reader, outsider, ...policy.groups.flatMap(g => [g.id, g.name])]) {
    assert.ok(!library.raw.includes(value));
  }
  assert.deepEqual(await mine(alice), ["Private group", "Solo team"]);
  assert.deepEqual(await mine(bob), ["Private group"]);
  assert.throws(() => bob.ownerAccess(), /owner/);
  const old = library.catalog.memberships;
  assert.equal(new Set(old).size, 3);
  assert.ok(old.every(notice => notice.length === cipher.MEMBERSHIP_SIZE));
  await library.upload(note, [], noop, { groups: [policy.groups[0].id] });
  const update = library.policy();
  update.groups[0].members = [reader];
  update.groups[1].name = "New name";
  await library.applyAccess(library.previewAccess(update));
  assert.deepEqual(await mine(alice), ["New name", "Private group"]);
  assert.deepEqual(await mine(bob), []);
  assert.throws(() => bob.details(bob.catalog.files[0]), /not shared/);
  assert.equal(alice.details(alice.catalog.files[0]).name, note.name);
  alice.lock();
  assert.throws(() => alice.membershipName(old[0]), /Unlock/);
  const remove = library.policy();
  remove.groups.splice(1, 1);
  await library.applyAccess(library.previewAccess(remove));
  assert.deepEqual(library.catalog.memberships.length, 1);
  assert.deepEqual(await mine(bob), []);
});

test("removing a member from an empty group works when another reader's key is offline", async () => {
  const { library, messages, alice, bob } = await sharingFixture();
  const policy = library.policy();
  policy.groups.push({ id: Access.id(), name: "Invites", members: [reader, outsider] });
  await library.applyAccess(library.previewAccess(policy));
  messages.length = 0;
  await library.refresh();
  const update = library.policy();
  update.groups[0].members = [reader];
  await library.applyAccess(library.previewAccess(update));
  assert.equal(library.catalog.memberships.length, 1);
  assert.equal(alice.membershipName(library.catalog.memberships[0]), "Invites");
  assert.equal(bob.membershipName(library.catalog.memberships[0]), null);
});

test("public folder paths need no key, moves leave chunks intact and encryption removes the public path", async () => {
  const { client, files } = fixture();
  const { library, calls } = client(owner);
  const anonymous = client(reader, false).library;
  await library.refresh();
  const parent = { id: Access.id(), name: "Downloads", parent: null };
  const child = { id: Access.id(), name: "April", parent: parent.id };
  await library.save({ ...library.catalog, folders: [parent, child] });
  await library.upload(note, null, noop, { folder: parent.id });
  const [file] = library.catalog.files;
  const bytes = Buffer.from(files.get(pathFor(file)));
  const start = calls.length;
  await library.save({ ...library.catalog, files: [{ ...file, folder: child.id }] });
  assert.deepEqual(files.get(pathFor(file)), bytes);
  assert.ok(!calls.slice(start).some(([cmd, args]) => cmd === "fileWrite" && args[0] !== catalogPath));
  await anonymous.refresh();
  assert.equal(anonymous.usingXid, false);
  assert.deepEqual(anonymous.details(anonymous.catalog.files[0]).path.map(f => f.name), ["Downloads", "April"]);
  assert.equal(await (await anonymous.download(anonymous.catalog.files[0], noop)).text(), await note.text());
  await assert.rejects(library.upload(note, null, noop, { folder: Access.id() }), /Unknown public folder/);
  await assert.rejects(library.save({ ...library.catalog, folders: [parent] }), /Unknown public folder/);
  library.seed = cipher.newSeed();
  library.activeAuthor = owner;
  const next = library.policy();
  const folder = Access.id();
  next.folders.push({ id: folder, name: "Encrypted folder", groups: [], people: [], parent: null });
  next.files.push({ id: file.id, folder, groups: [], people: [] });
  await library.applyAccess(library.previewAccess(next));
  const [encrypted] = library.catalog.files;
  assert.equal(encrypted.id, file.id);
  assert.equal(encrypted.folder, undefined);
  assert.deepEqual(library.details(encrypted).path, [{ id: folder, name: "Encrypted folder" }]);
  assert.ok(!library.raw.includes("Encrypted folder") && !library.raw.includes(note.name));
  assert.ok(!files.has(pathFor(file)));
  await anonymous.refresh();
  assert.throws(() => anonymous.details(anonymous.catalog.files[0]), /Unlock/);
});

async function libraryView(library, bindFilePicker, resumable = false, extras = {}) {
  const buttons = new Map();
  const elements = Object.create(null);
  let onSite;
  function element(tag) {
    return {
      tag, children: [], value: "", parentElement: {}, isConnected: true,
      get elements() { return controls(this).filter(item => ["input","button","select"].includes(item.tag)); },
      get lastElementChild() { return this.children.at(-1); },
      get firstElementChild() { return this.children[0]; },
      addEventListener(type, callback) { this["on" + type] = callback; },
      querySelector(selector) {
        return controls(this).find(item => selector.split(", ").includes(item.tag)) ?? null;
      },
      remove() { this.isConnected = false; },
      removeAttribute(name) { delete this[name]; },
      setAttribute(name, value) { this[name] = String(value); },
      showModal() { this.open = true; },
      close() { this.open = false; },
      replaceChildren(...items) { this.children = items; },
      append(...items) {
        this.children.push(...items);
        if (tag === "button" && items[0]?.textContent) buttons.set(items[0].textContent, this);
      }
    };
  }
  const document = {
    body: element("body"),
    getElementById: id => elements[id] ??= element(),
    querySelector: () => ({ cloneNode: element }),
    createElement: element, createElementNS: element
  };
  const host = (cmd, params) => cmd === "xitePrerequisite" ? { address: params.address, status: "ready" } :
    (cmd === "serverInfo" ? { file_upload: resumable } : {});
  host.bindFilePicker = bindFilePicker;
  const browser = createContext({
    Access, AbortController, document, performance, setTimeout, clearTimeout, URL, URLSearchParams, location: {}, window: {}, addEventListener: noop,
    FilePreview: { close: noop }, LockrIdentity: require("../identity.js"), LockrSales: require("../sales.js"),
    BulkFiles: require("../bulk.js"), UploadQueue: require("../upload-queue.js"),
    Files: { ...require("../library.js"), Library: function () { return library; } },
    requireXid: require("../frame.js").requireXid,
    connectLockr(ready, close, frame, identity, update) {
      onSite = update;
      ready(host, "https://localhost");
    },
    ...extras
  });
  runInContext(readFileSync(require.resolve("../recipient-picker.js"), "utf8"), browser);
  runInContext(readFileSync(require.resolve("../app.js"), "utf8"), browser);
  await new Promise(resolve => setImmediate(resolve));
  return { buttons, elements, onSite };
}

function controls(node) {
  return node.hidden ? [] : [node, ...node.children.flatMap(controls)];
}

function rowNames(body) {
  return controls(body).filter(node => node.className === "row-title")
    .map(button => button.children.find(child => child.tag === "span").textContent);
}

test("Manage Lockr separates comment visibility from approval and owners can hide an immediate comment", async () => {
  const { client } = fixture();
  const { library } = client(owner);
  await library.refresh();
  await library.upload(note, null, noop);
  const visitor = client(reader).library;
  await visitor.refresh();
  const file = library.catalog.files[0].id;
  await visitor.publicPost({ room: COMMENT_ROOM, text: JSON.stringify({ hub: lockr, file, text: "New comment" }) });
  const guest = await libraryView(visitor);
  assert.equal(guest.buttons.has("Manage Lockr"), false);
  const { elements, buttons } = await libraryView(library, null, false, { TextEncoder });
  const open = async () => {
    await buttons.get("Manage Lockr").onclick();
    const form = elements["panel-body"].firstElementChild;
    const [enabled, approval] = form.elements.filter(item => item.type === "checkbox");
    return { form, enabled, approval };
  };
  const { form, enabled, approval } = await open();
  assert.ok(enabled.checked && approval.checked && !approval.disabled);
  approval.checked = false;
  approval.onchange();
  assert.ok(controls(form).some(item => item.textContent?.includes("awaiting review")));
  form.onsubmit({ preventDefault: noop });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(library.catalog.comments, true);
  assert.equal(library.catalog.requireCommentApproval, false);
  await buttons.get("Moderation").onclick();
  const shows = text => controls(elements.body).some(item => item.textContent === text);
  assert.ok(shows("Visible comments (1)") && shows("New comment"));
  await buttons.get("Hide").onclick();
  assert.ok(shows("Visible comments (0)") && !shows("New comment"));
  const full = Array.from({ length: 1024 }, (_, i) => i.toString(16).padStart(64, "0"));
  await library.save({ ...library.catalog, dismissed: full });
  const forced = await open();
  assert.ok(forced.approval.checked && forced.approval.disabled && !forced.enabled.disabled);
});

function syncView(enabled, cmd) {
  return libraryView({
    address: lockr, own: false, indexed: true, catalog: { files: [] }, refresh: noop, siteChanged: noop, cmd,
    site: { address: lockr, settings: { serving: true, autodownloadoptional: enabled } }
  });
}

test("Sync all Lockr changes only this Lockr on click and accepts false when stopping", async () => {
  const calls = [];
  const { elements } = await syncView(false, async (command, params) => {
    calls.push([command, structuredClone(params)]);
    return params.value;
  });
  const { sync } = elements;
  const label = () => controls(sync).map(item => item.textContent).join(" ");
  assert.deepEqual(calls, []);
  assert.match(label(), /Sync all Lockr/);
  assert.equal(sync["aria-pressed"], "false");
  await sync.onclick();
  assert.match(label(), /Sync on/);
  assert.equal(sync["aria-pressed"], "true");
  await sync.onclick();
  assert.match(label(), /Sync all Lockr/);
  assert.equal(sync["aria-pressed"], "false");
  assert.deepEqual(calls, [
    ["optionalHelpAll", { address: lockr, value: true }],
    ["optionalHelpAll", { address: lockr, value: false }]
  ]);
  await elements.refresh.onclick();
});

test("declining EpixNet's sync prompt leaves on-demand downloads in place", async () => {
  const { elements } = await syncView(false, async () => {
    throw new Error("Optional downloads were not changed");
  });
  await elements.sync.onclick();
  assert.equal(elements.sync["aria-pressed"], "false");
  assert.match(elements.notice.textContent, /Optional downloads were not changed/);
  await elements.refresh.onclick();
});

test("an active preview shows Access revoked only after its own signed update", async () => {
  const { library, alice } = await sharingFixture();
  const selected = library.contacts.find(item => item.author === reader);
  await library.upload(video, [selected], noop);
  let current;
  const FilePreview = {
    open(lockr, entry, details, container) {
      container.replaceChildren({ tag: "video", children: [], removeAttribute: noop });
      current = lockr.openReader(entry);
      return current.signal;
    },
    close() { current?.close(); }
  };
  const location = { search: "?file=" + library.catalog.files[0].id };
  const { buttons, elements, onSite } = await libraryView(alice, null, false, { FilePreview, location });
  await buttons.get("Play video").onclick();
  const policy = library.policy();
  policy.files[0].people = [];
  await library.applyAccess(library.previewAccess(policy));
  onSite({ address: hybrid, event: ["updated", true] });
  onSite({ address: lockr, event: ["file_done", "data/catalog.json"] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(current.signal.aborted, false);
  onSite({ address: lockr, event: ["updated", true] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(current.signal.aborted, true);
  assert.equal(elements["panel-title"].textContent, "Access revoked");
  assert.ok(controls(elements["panel-body"]).some(item => item.textContent === "This file is no longer shared with you."));
  assert.ok(!controls(elements["panel-body"]).includes(buttons.get("Download")));
  await elements.close.onclick();
  assert.equal(rowNames(elements.body).includes(video.name), false);
});

test("sync follows saved settings and progress only for the open Lockr", async () => {
  const { elements, onSite } = await syncView(true, noop);
  const { sync } = elements;
  assert.equal(sync["aria-pressed"], "true");
  const settings = { serving: true, autodownloadoptional: true };
  onSite({ address: lockr, settings, optional_progress: { percent: 42 } });
  onSite({ address: hybrid, settings: { ...settings, autodownloadoptional: false } });
  onSite({ address: lockr, event: ["file_done"] });
  assert.match(controls(sync).map(item => item.textContent).join(" "), /Syncing 42%/);
  onSite({ address: lockr, settings, optional_left: 5 });
  assert.equal(sync.textContent, "Sync pending");
  onSite({ address: lockr, settings: { ...settings, serving: false } });
  assert.equal(sync.textContent, "Sync paused");
  onSite({ address: lockr, settings: { ...settings, autodownloadoptional: false } });
  assert.equal(sync["aria-pressed"], "false");
});

test("All files pages 100,000 entries across folders without rescanning names on each turn", async () => {
  const folders = Array.from({ length: 25 }, (_, i) => ({ id: Access.id(), name: "Photos " + i, parent: null }));
  const files = Array.from({ length: 100_000 }, (_, i) => ({
    id: i.toString(16).padStart(32, "0"), folder: folders[Math.floor(i / 4000)].id,
    name: "Photo " + i + ".png", type: "image/png", size: 10, created: i
  }));
  // A file far from the tested pages should stay untouched when paging.
  let reads = 0;
  const middle = files[50_000];
  files[50_000] = { ...middle, get name() { reads++; return middle.name; } };
  const library = { catalog: { folders, files }, indexed: true, own: true, refresh: noop };
  const { buttons, elements } = await libraryView(library);
  const page = () => controls(elements.body).find(node => node["aria-label"] === "Page number");
  const disabled = label => controls(elements.body)
    .filter(node => node.tag === "button" && node.children.some(child => child.textContent === label))
    .map(node => node.disabled);
  const names = () => rowNames(elements.body);
  await buttons.get("All files").onclick();
  assert.equal(names().length, 40);
  assert.equal(names()[0], "Photo 99999.png");
  assert.equal(page().type, "number");
  assert.equal(Number(page().max), 2500);
  assert.deepEqual(disabled("Previous"), [true, true]);
  assert.equal(reads, 0);
  await buttons.get("Next").onclick();
  assert.equal(names()[0], "Photo 99959.png");
  const jump = page();
  for (const invalid of ["", "0", "1.5", "2501"]) {
    jump.value = invalid;
    await jump.onchange();
    assert.equal(Number(jump.value), 2);
  }
  jump.value = "2500";
  await jump.onchange();
  assert.equal(names().at(-1), "Photo 0.png");
  assert.deepEqual(disabled("Next"), [true, true]);
  await buttons.get("Previous").onclick();
  assert.equal(names()[0], "Photo 79.png");
  assert.equal(reads, 0);
  await buttons.get("Images").onclick();
  assert.equal(Number(page().value), 1);
  reads = 0;
  await buttons.get("Next").onclick();
  assert.equal(reads, 0);
  elements.query.value = "photo 999";
  elements.query.oninput();
  assert.equal(Number(page().value), 1);
  assert.equal(names()[0], "Photo 99999.png");
  // Prefix 999 includes 999 itself, ten four-digit and a hundred five-digit names.
  assert.equal(Number(page().max), 3);
  await buttons.get("Next").onclick();
  library.catalog = { folders, files: [files[999]] };
  await elements.refresh.onclick();
  assert.deepEqual(names(), ["Photo 999.png"]);
  assert.equal(page(), undefined);
});

test("All files expands into type filters, including generic ZIP files", async () => {
  const kinds = { Audio: "Song.mp3", Video: "Clip.webm", Images: "Photo.png", PDF: "Paper.pdf", ZIP: "Backup.ZIP" };
  const files = [...Object.values(kinds), "Backup.zip.txt"].map((name, i) => ({
    name, type: "application/octet-stream", created: i, size: 10
  }));
  const { buttons, elements } = await libraryView({ catalog: { files }, own: true, refresh: noop });
  const labels = () => controls(elements.navigation).map(node => node.textContent);
  const toggle = () => controls(elements.navigation).find(node => node.tag === "button" && node["aria-label"] === "File types");
  assert.equal(toggle()["aria-expanded"], "false");
  assert.ok(labels().includes("Encrypted"));
  assert.ok(!labels().includes("Audio"));
  await buttons.get("All files").onclick();
  assert.equal(rowNames(elements.body).length, files.length);
  assert.equal(toggle()["aria-expanded"], "true");
  for (const [label, name] of Object.entries(kinds)) {
    assert.ok(labels().includes(label));
    await buttons.get(label).onclick();
    assert.deepEqual(rowNames(elements.body), [name]);
  }
  await toggle().onclick();
  assert.equal(toggle()["aria-expanded"], "false");
  assert.ok(!labels().includes("ZIP"));
  assert.ok(labels().includes("Encrypted"));
  assert.deepEqual(rowNames(elements.body), [kinds.ZIP]);
});

test("All files reads only visible private names until filtering and drops ZIP matches on lock", async () => {
  const files = Array.from({ length: 41 }, (_, i) => ({
    id: Access.id(), created: i, size: 10, envelope: { author: owner, boxes: [{}] }
  }));
  const firstPage = Promise.withResolvers(), archive = Promise.withResolvers();
  const opened = new Set();
  const library = {
    catalog: { files }, own: true, activeAuthor: owner, refresh: noop, prepareKeys: noop,
    details(entry) {
      opened.add(entry);
      if (opened.size === 40) firstPage.resolve();
      if (entry === files[0]) archive.resolve();
      const name = entry === files[0] ? "Private.zip" : "Photo " + entry.created + ".png";
      return { name, type: "application/octet-stream" };
    }
  };
  const { buttons, elements } = await libraryView(library);
  library.seed = cipher.newSeed();
  await buttons.get("All files").onclick();
  await firstPage.promise;
  assert.deepEqual(opened, new Set(files.slice(1)));
  assert.equal(rowNames(elements.body)[0], "Photo 40.png");
  await buttons.get("ZIP").onclick();
  await archive.promise;
  assert.deepEqual(rowNames(elements.body), ["Private.zip"]);
  library.seed = null;
  await elements.refresh.onclick();
  assert.deepEqual(rowNames(elements.body), []);
  assert.ok(!controls(elements.body).some(item => item.textContent === "Private.zip"));
});

test("indexed visitors have folder navigation without All files or type filters", async () => {
  const library = { catalog: { files: [] }, own: false, indexed: true, refresh: noop };
  const { buttons } = await libraryView(library);
  assert.ok(buttons.has("Folders"));
  assert.ok(!buttons.has("All files"));
  assert.ok(!buttons.has("ZIP"));
});

test("Upload follows the open folder and disappears when the owner leaves it or loses access", async () => {
  const policy = Access.empty();
  policy.folders.push({ id: Access.id(), name: "Private", parent: null, people: [], groups: [] });
  const catalog = { folders: [{ id: Access.id(), name: "Photos", parent: null }], files: [] };
  const library = { catalog, own: true, seed: cipher.newSeed(), policy: () => policy, refresh: noop, loadFolder: noop };
  const { buttons, elements } = await libraryView(library);
  assert.equal(elements.upload.hidden, true);
  await buttons.get("Photos").onclick();
  assert.equal(elements.upload.hidden, false);
  await buttons.get("Groups").onclick();
  assert.equal(elements.upload.hidden, true);
  await buttons.get("All files").onclick();
  assert.equal(elements.upload.hidden, true);
  assert.equal(buttons.has("Upload a file"), false);
  await buttons.get("Browse folders").onclick();
  await buttons.get("Photos").onclick();
  await buttons.get("All folders").onclick();
  assert.equal(elements.upload.hidden, true);
  await buttons.get("Private").onclick();
  assert.equal(elements.upload.hidden, false);
  library.seed = null;
  await elements.refresh.onclick();
  assert.equal(elements.upload.hidden, true);
  await buttons.get("Photos").onclick();
  assert.equal(elements.upload.hidden, false);
  await buttons.get("All folders").onclick();
  library.own = false;
  await buttons.get("Photos").onclick();
  assert.equal(elements.notice.textContent, "");
  assert.equal(elements.upload.hidden, true);
});

test("a wrapper-picked file inherits its encrypted folder group unless unchecked", async () => {
  const policy = Access.empty();
  const group = Access.id(), folder = Access.id();
  policy.groups.push({ id: group, name: "Editors", members: [reader] });
  policy.folders.push({ id: folder, name: "Drafts", parent: null, people: [], groups: [group] });
  const uploads = [];
  const library = {
    own: true, seed: cipher.newSeed(), catalog: { files: [] }, contacts: [],
    policy: () => policy, refresh: noop, loadFolder: noop,
    upload(file, recipients, progress, options) { uploads.push({ file, recipients, options }); }
  };
  const { buttons, elements } = await libraryView(library, (button, select) => {
    button.onclick = () => select(note);
  });
  await buttons.get("Drafts").onclick();
  for (const optOut of [false, true]) {
    await elements.upload.onclick();
    const [form] = elements["panel-body"].children;
    const fields = controls(form);
    assert.equal(fields.some(item => item.name === "creator"), false);
    fields.find(item => item.textContent === "Choose file").onclick();
    const box = fields.find(item => item.type === "checkbox" && item.value === group);
    assert.equal(box.checked, true);
    if (optOut) {
      box.checked = false;
      box.onchange();
    }
    form.onsubmit({ preventDefault: noop });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(uploads.length, 1, elements.notice.textContent);
    const { file, recipients, options } = uploads.pop();
    assert.equal(file, note);
    assert.deepEqual(structuredClone(recipients), []);
    const expected = { folder, groups: [], people: [] };
    if (optOut) expected.exclude = { groups: [group], people: [] };
    assert.deepEqual(structuredClone(options), expected);
  }
});

test("the selection follows pagination and clears when a search changes", async () => {
  const folder = { id: Access.id(), name: "Photos", parent: null };
  const files = Array.from({ length: 41 }, (_, i) => ({
    id: Access.id(), folder: folder.id, name: i + ".png", type: "image/png", size: 10, created: i
  }));
  const library = { catalog: { folders: [folder], files }, indexed: true, own: true, refresh: noop };
  const { buttons, elements } = await libraryView(library);
  await buttons.get("All files").onclick();
  const box = name => controls(elements.body).find(item => item["aria-label"] === "Select " + name);
  const first = box("40.png");
  first.checked = true;
  first.onchange();
  await buttons.get("Next").onclick();
  assert.equal(box("0.png").checked, false);
  await buttons.get("Previous").onclick();
  assert.equal(box("40.png").checked, true);
  await buttons.get("Select all 41").onclick();
  await buttons.get("Next").onclick();
  assert.equal(box("0.png").checked, true);
  elements.query.value = "0.png";
  elements.query.oninput();
  assert.equal(box("0.png").checked, false);
});

test("an encrypted batch keeps its chosen creator and group exclusions on retry after a page disappears", async () => {
  const policy = Access.empty();
  const group = Access.id(), folder = Access.id();
  policy.groups.push({ id: group, name: "Editors", members: [reader] });
  policy.folders.push({ id: folder, name: "Drafts", parent: null, people: [], groups: [group] });
  const files = Array.from({length:21}, (_, i) => new File(["note"], i + ".txt"));
  const uploads = [];
  const library = {
    usingXid: true, xid: "owner.epix", signer: owner,
    own: true, seed: cipher.newSeed(), catalog: { files: [] }, contacts: [],
    policy: () => policy, refresh: noop, loadFolder: noop,
    upload(file, recipients, progress, options) {
      uploads.push({ file, options });
      if (uploads.length === 2) throw new Error("Network interrupted");
    }
  };
  const { buttons, elements } = await libraryView(library, (button, select) => {
    button.onclick = () => select(files);
  }, true);
  await buttons.get("Drafts").onclick();
  await elements.upload.onclick();
  const [form] = elements["panel-body"].children;
  const fields = controls(form);
  const choice = fields.find(item => item.name === "creator");
  assert.equal(choice.value, "");
  assert.equal(choice.children.find(item => item.value === "xid").textContent, "xID · owner.epix");
  choice.value = "xid";
  choice.onchange();
  const help = fields.find(item => item.id === choice["aria-describedby"]);
  assert.match(help.textContent, /xID and signature stay encrypted/);
  fields.find(item => item.textContent === "Choose file").onclick();
  const box = fields.find(item => item.type === "checkbox" && item.value === group);
  assert.equal(box.checked, true);
  box.checked = false;
  box.onchange();
  await buttons.get("Next").onclick();
  const remaining = () => controls(form).filter(item => item["aria-label"]?.endsWith(" from upload"));
  assert.equal(remaining().length, 1);
  async function submit() {
    form.onsubmit({ preventDefault: noop });
    await new Promise(resolve => setImmediate(resolve));
  }
  await submit();
  assert.equal(uploads.length, 2, elements.notice.textContent);
  assert.equal(remaining().length, 20);
  assert.equal(choice.value, "xid");
  assert.equal(choice.disabled, false);
  assert.equal(form.lastElementChild.textContent, "Retry upload");
  assert.equal(remaining()[0]["aria-label"], "Remove 1.txt from upload");
  await submit();
  assert.deepEqual(uploads.map(item => item.file), [files[0], files[1], ...files.slice(1)]);
  for (const { options } of uploads) {
    assert.equal(options.creator, "xid");
    assert.equal(options.folder, folder);
    assert.deepEqual(structuredClone(options.exclude), { groups: [group], people: [] });
  }
});

test("pause keeps the selected file and sharing choices available for resume", async () => {
  const folder = { name: "Clips", id: Access.id(), parent: null };
  const uploads = [];
  const library = {
    own: true, catalog: { files: [], folders:[folder] }, refresh: noop, loadFolder: noop,
    async upload(file, recipients, report, options) {
      uploads.push({ file, recipients, options });
      if (uploads.length === 1) {
        report(1, 2, "uploading");
        await new Promise(resolve => options.signal.addEventListener("abort", resolve, { once:true }));
        options.signal.throwIfAborted();
      }
      report(1, 2, "checking");
      report(2, 2, "finishing");
    }
  };
  const { buttons, elements } = await libraryView(library, (button, select) => {
    button.onclick = () => select(note);
  }, true);
  await buttons.get("Clips").onclick();
  await elements.upload.onclick();
  const [form] = elements["panel-body"].children;
  controls(form).find(item => item.textContent === "Choose file").onclick();
  form.onsubmit({ preventDefault:noop });
  controls(elements.notice).find(item => item.textContent === "Pause").onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(form.lastElementChild.textContent, "Resume upload");
  assert.equal(form.lastElementChild.disabled, false);
  form.onsubmit({ preventDefault:noop });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(uploads.length, 2, elements.notice.textContent);
  for (const { file, recipients, options } of uploads) {
    assert.equal(file, note);
    assert.equal(options.folder, folder.id);
    assert.equal(recipients, null);
    assert.equal(options.restart, false);
    assert.equal(Object.hasOwn(options, "creator"), false);
  }
  assert.equal(uploads[0].options.signal.aborted, true);
  assert.equal(uploads[1].options.signal.aborted, false);
  assert.equal(elements.panel.open, false);
});

async function creatorUpload(identity, upload) {
  const folder = { name: "Photos", id: Access.id(), parent: null };
  const library = { ...identity, own: true, announcements: [], catalog: { files: [], folders: [folder] },
    refresh: noop, loadFolder: noop, upload };
  const { buttons, elements } = await libraryView(library, null, true);
  await buttons.get(folder.name).onclick();
  await elements.upload.onclick();
  const [form] = elements["panel-body"].children;
  const input = controls(form).find(item => item.type === "file");
  const choice = controls(form).find(item => item.name === "creator");
  const help = controls(form).find(item => item.id === choice["aria-describedby"]);
  const choose = (files, method) => {
    input.files = files;
    input.onchange();
    choice.value = method;
    choice.onchange();
  };
  const submit = async () => {
    form.onsubmit({ preventDefault: noop });
    await new Promise(resolve => setImmediate(resolve));
  };
  return { choice, choose, submit, elements, form, help };
}

test("wallet uploads need no xID and ask for a fresh approval when resumed", async () => {
  const attempts = [];
  const ui = await creatorUpload({}, async (file, recipients, report, options) => {
    attempts.push(options.creator);
    assert.equal(ui.choice.disabled, true);
    if (attempts.length === 1) {
      report(0, 1, "uploading");
      await new Promise(resolve => options.signal.addEventListener("abort", resolve, { once: true }));
      options.signal.throwIfAborted();
    }
    report(1, 1, "signing");
    const prompt = controls(ui.elements.notice);
    assert.ok(!prompt.some(item => item.textContent === "Pause"));
    const visible = prompt.map(item => item.textContent);
    assert.ok(visible.includes(file.name));
    assert.ok(visible.some(text => text?.includes("Approve creator signature")));
  });
  assert.deepEqual(ui.choice.children.map(item => item.value), ["", "wallet"]);
  assert.equal(ui.choice.value, "");
  ui.choose([note], "wallet");
  assert.match(ui.help.textContent, /wallet address and signature will be public/);
  assert.match(ui.help.textContent, /No gas fees/);
  const attempt = ui.submit();
  controls(ui.elements.notice).find(item => item.textContent === "Pause").onclick();
  await attempt;
  assert.equal(ui.form.lastElementChild.textContent, "Resume upload");
  assert.equal(ui.choice.value, "wallet");
  assert.equal(ui.choice.disabled, false);
  await ui.submit();
  assert.deepEqual(attempts, ["wallet", "wallet"]);
  assert.equal(ui.elements.panel.open, false);
});

test("cancelling one creator approval keeps that file pending until an explicit retry", async () => {
  const attempts = [];
  const ui = await creatorUpload({}, async (file, recipients, report, options) => {
    attempts.push([file, options.creator]);
    if (!options.creator) return;
    report(1, 1, "signing");
    if (file === video) {
      const caption = controls(ui.elements.notice).find(item => item.tag === "bdi");
      assert.equal(caption.textContent, video.name + " · 2 of 2");
      throw new Error("Approval cancelled");
    }
  });
  ui.choose([note, video], "wallet");
  await ui.submit();
  assert.equal(ui.elements.notice.textContent, "Approval cancelled");
  assert.equal(ui.form.lastElementChild.textContent, "Retry upload");
  assert.equal(ui.choice.value, "wallet");
  assert.deepEqual(attempts, [[note, "wallet"], [video, "wallet"]]);
  ui.choice.value = "";
  ui.choice.onchange();
  assert.match(ui.help.textContent, /Queued files will have no creator signature/);
  await ui.submit();
  assert.deepEqual(attempts, [[note, "wallet"], [video, "wallet"], [video, undefined]]);
});

test("an xID change interrupts an upload batch even when the signing key stays the same", async () => {
  const attempts = [];
  const identity = { xid: "owner.epix", usingXid: true, signer: owner };
  const ui = await creatorUpload(identity, function (file, recipients, report, options) {
    attempts.push([file, options.creator]);
    this.xid = "other.epix";
  });
  ui.choose([note, video], "xid");
  await ui.submit();
  assert.match(ui.elements.notice.textContent, /signing identity changed/);
  await ui.submit();
  assert.deepEqual(attempts, [[note, "xid"]]);
});

async function thumbnailUpload(Thumbnails, resumable = true) {
  const folder = { name: "Media", id: Access.id(), parent: null };
  const uploads = [];
  const lib = {
    own: true, catalog: { files: [], folders:[folder] }, refresh: noop, loadFolder: noop,
    async upload(file, recipients, report, options) {
      uploads.push({file, options});
      this.catalog.files.unshift({id:Access.id(), name:file.name, size:file.size, folder:folder.id,
        created:Date.now(), thumbnail:options.thumbnail && {id:Access.id()}});
      return "Signed.";
    }
  };
  const { buttons, elements } = await libraryView(lib, null, resumable, {Thumbnails});
  await buttons.get("Media").onclick();
  await elements.upload.onclick();
  const [form] = elements["panel-body"].children;
  const input = controls(form).find(item => item.type === "file");
  const box = () => controls(form).find(item => item.className === "choice thumbnail-choice")?.firstElementChild;
  const choose = file => { input.files = [file]; input.onchange(); };
  async function submit() {
    form.onsubmit({preventDefault:noop});
    await new Promise(resolve => setImmediate(resolve));
  }
  return {box, choose, submit, uploads, elements, form};
}

test("thumbnail generation starts only after explicit consent for the selected media file", async () => {
  const calls = [];
  const jpeg = Uint8Array.of(1,2,3);
  const Thumbnails = {
    supports:file => file === video,
    async generate(file,signal) { calls.push({file,signal}); return jpeg; }
  };
  for (const resumable of [false,true]) {
    const p = await thumbnailUpload(Thumbnails, resumable);
    p.choose(video);
    assert.equal(!!p.box(),resumable);
    if (p.box()) p.box().checked = true;
    p.choose(note);
    assert.ok(!p.box()?.checked);
    const remove = name => controls(p.form).find(item => item["aria-label"] === "Remove " + name + " from upload").onclick();
    remove(video.name);
    assert.equal(p.box(),undefined);
    remove(note.name);
    p.choose(video);
    assert.ok(!p.box()?.checked);
    await p.submit();
    assert.equal(p.uploads[0].options.thumbnail,undefined);
  }
  const p = await thumbnailUpload(Thumbnails);
  p.choose(video);
  p.box().checked = true;
  assert.equal(calls.length,0);
  await p.submit();
  assert.equal(calls.length,1);
  assert.equal(calls[0].file,video);
  assert.equal(calls[0].signal,p.uploads[0].options.signal);
  assert.equal(p.uploads[0].options.thumbnail,jpeg);
  assert.equal(p.elements.notice.textContent,"Signed.");
});

test("a paused thumbnail decode stops the upload, a failed decode still uploads the original", async () => {
  let tries = 0;
  const p = await thumbnailUpload({
    supports:() => true,
    async generate(file,signal) {
      if (!tries++) await new Promise(resolve => signal.addEventListener("abort",resolve,{once:true}));
      throw new Error("Decoder stopped");
    }
  });
  p.choose(video);
  p.box().checked = true;
  const work = p.submit();
  controls(p.elements.notice).find(item => item.textContent === "Pause").onclick();
  await work;
  assert.equal(p.uploads.length,0);
  assert.equal(p.form.lastElementChild.textContent,"Resume upload");
  await p.submit();
  assert.equal(p.uploads[0].file,video);
  assert.equal(p.uploads[0].options.thumbnail,undefined);
  assert.match(p.elements.notice.textContent,/Original uploaded without a thumbnail/);
});

function thumbnailLibrary() {
  const entry = {id:Access.id(),name:"Movie.mp4",type:"video/mp4",size:1500,created:1,thumbnail:{id:Access.id()}};
  const reads = [], writes = [];
  const lib = {
    own:true, catalog:{files:[entry]}, address:lockr, refresh:noop, prepareKeys:noop, announcements:[],
    details:() => entry,
    async readThumbnail(source) { reads.push(source); return Uint8Array.of(1,2,3); },
    async setThumbnail(source,jpeg) { writes.push({source,jpeg}); }
  };
  return {entry, reads, writes, lib};
}

test("only requested thumbnails load, row images become posters and are revoked on close", async () => {
  const {entry, reads, writes, lib} = thumbnailLibrary();
  const state = new AbortController();
  const player = {tag: "video", children: [], removeAttribute(name) { delete this[name]; }};
  const FilePreview = {
    open(lockr,source,details,container) {
      assert.equal(source,entry);
      container.replaceChildren({tag: "span", children: [{tag: "span", children: [player]}]});
      return state.signal;
    },
    close() { if (player.poster) state.abort(); }
  };
  const {buttons,elements} = await libraryView(lib,null,true,{Blob,FilePreview});
  assert.equal(reads.length,0);
  const thumb = controls(elements.body).find(item => item["aria-label"] === "Show thumbnail for Movie.mp4");
  await thumb.onclick();
  const url = thumb.lastElementChild.src;
  assert.ok(resolveObjectURL(url));
  await buttons.get("Movie.mp4").onclick();
  assert.equal(resolveObjectURL(url),undefined);
  await buttons.get("Play video").onclick();
  const poster = player.poster;
  assert.ok(resolveObjectURL(poster));
  assert.deepEqual(reads,[entry]);
  await elements.close.onclick();
  assert.equal(player.poster,undefined);
  assert.equal(resolveObjectURL(poster),undefined);
  await buttons.get("Movie.mp4").onclick();
  assert.equal(reads.length,1);
  await buttons.get("Remove thumbnail").onclick();
  assert.deepEqual(writes,[{source:entry,jpeg:null}]);
});

test("an owner can capture an already loaded image or paused frame without a thumbnail read", async () => {
  for (const image of [false,true]) {
    const {entry, lib, reads, writes} = thumbnailLibrary();
    if (image) Object.assign(entry,{name:"Image.png",type:"image/png",thumbnail:undefined});
    const player = Object.assign(new EventTarget(), {tag:image ? "img" : "video",children:[],complete:true,naturalWidth:10,paused:false,readyState:2});
    const controller = new AbortController();
    const jpeg = Uint8Array.of(1,2,3);
    const Thumbnails = {async capture(element,signal) {
      assert.equal(element,player);
      assert.equal(signal,controller.signal);
      return jpeg;
    }};
    const FilePreview = {close:noop,open(lockr,entry,details,container) {
      container.replaceChildren(image ? player : {tag: "span", children: [player]});
      return controller.signal;
    }};
    const {buttons} = await libraryView(lib,null,true,{Blob,FilePreview,Thumbnails});
    await buttons.get(entry.name).onclick();
    await buttons.get(image ? "View image" : "Play video").onclick();
    const capture = buttons.get(image ? "Use image as thumbnail" : "Replace thumbnail with paused frame");
    assert.equal(capture.disabled,!image);
    player.paused = true;
    player.dispatchEvent(new Event("pause"));
    assert.equal(capture.disabled,false);
    assert.equal(reads.length,0);
    assert.equal(writes.length,0);
    await capture.onclick();
    assert.deepEqual(writes,[{source:entry,jpeg}]);
  }
});

test("an encrypted thumbnail is invisible until unlocked and removed immediately on lock", async () => {
  const {entry, lib, reads} = thumbnailLibrary();
  lib.own = false;
  lib.activeAuthor = owner;
  const pictured = { ...entry };
  Object.assign(entry,{envelope:{author:owner,boxes:[{}]},auxiliary:entry.thumbnail.id});
  delete entry.thumbnail;
  const names = Promise.withResolvers();
  lib.details = () => { names.resolve(); return pictured; };
  const {buttons,elements} = await libraryView(lib,null,true,{Blob});
  await buttons.get("All files").onclick();
  const thumb = () => controls(elements.body).find(item => item["aria-label"]?.startsWith("Show thumbnail"));
  assert.equal(thumb(),undefined);
  lib.seed = cipher.newSeed();
  await elements.refresh.onclick();
  await names.promise;
  assert.equal(reads.length,0);
  const tile = thumb();
  await tile.onclick();
  const url = tile.lastElementChild.src;
  assert.ok(resolveObjectURL(url));
  lib.seed = null;
  await elements.refresh.onclick();
  assert.equal(resolveObjectURL(url),undefined);
  assert.equal(thumb(),undefined);
});

test("personal Lockrs have no directory or cloning controls and the manager retains creation and discovery", () => {
  const app = readFileSync(require.resolve("../app.js"), "utf8");
  assert.doesNotMatch(app, /Recommendations|Add Lockr|Unlist|Cloned from|Clone this Lockr|Clone to get started|"Clone"/);
  assert.match(app, /button\("Create Lockr", createLockr/);
  assert.match(app, /button\("Explore Lockrs", explore/);
  assert.equal(Object.hasOwn(template, "links"), false);
});

// Stand in for the native key store. Only the matching address, setting and
// signer can open the opaque handle. File encryption still uses real keys.
function identityKeyFixture() {
  const state = fixture();
  const handles = new Map();
  const linked = new Set(names.keys());
  state.identity.lookup = async (cmd, target, site, name) => {
    assert.equal(name, site.xid_directory);
    const view = await state.identity.read(cmd, target, site);
    view.profiles = view.profiles.filter(profile => linked.has(profile.author));
    return view;
  };
  function client(author = reader) {
    const node = state.client(author);
    const dispatch = node.library.cmd;
    node.library.cmd = async (cmd, params) => {
      if (cmd !== "xidSeal" && cmd !== "xidOpen") return dispatch(cmd, params);
      node.calls.push([cmd, params]);
      const { value, ...scope } = params;
      assert.deepEqual(scope, { address: lockr, key: "fileKey", signer: author });
      if (cmd === "xidSeal") {
        const data = Buffer.from(crypto.getRandomValues(new Uint8Array(96))).toString("base64");
        handles.set(data, { scope, seed: value });
        return data;
      }
      const handle = handles.get(value);
      assert.deepEqual(handle?.scope, scope);
      return handle.seed;
    };
    return node;
  }
  return { ...state, linked, client };
}

test("xID backups unlock and restore the announced file key with a fresh native open each time", async () => {
  const { client, messages } = identityKeyFixture();
  const { library, calls } = client();
  await library.refresh();
  assert.equal(library.identityKey, false);
  await library.createIdentityKey();
  const { seed, backup } = library;
  assert.equal(library.identityKey, true);
  assert.deepEqual(Object.keys(backup.locked).sort((a, b) => a.localeCompare(b)), ["data", "v"]);
  assert.equal(backup.fingerprint, cipher.fingerprint(cipher.publicKey(seed)));
  assert.ok(!JSON.stringify([backup, messages]).includes(seed));
  const sender = client(owner).library;
  await sender.refresh();
  await sender.createIdentityKey();
  await sender.upload(note, [sender.contacts.find(contact => contact.author === reader)], noop);
  for (let attempt = 0; attempt < 2; attempt++) {
    library.lock();
    await library.unlockIdentity();
    assert.equal(library.seed, seed);
  }
  assert.equal(calls.filter(([cmd]) => cmd === "xidOpen").length, 2);
  const restored = client().library;
  await restored.refresh();
  await assert.rejects(restored.createIdentityKey(), /Restore/);
  await restored.unlockIdentity(structuredClone(backup));
  assert.deepEqual(restored.backup, backup);
  assert.equal(await (await restored.download(restored.catalog.files[0], noop)).text(), await note.text());
  const stranger = client(outsider);
  await stranger.library.refresh();
  await assert.rejects(stranger.library.unlockIdentity(backup), /another Lockr or identity/);
  assert.ok(!stranger.calls.some(([cmd]) => cmd === "xidOpen"));
});

test("xID key commands check signer selection and active links on both sides of a prompt", async () => {
  const { client, messages, linked } = identityKeyFixture();
  const { library, site, calls } = client();
  await library.refresh();
  linked.delete(reader);
  await assert.rejects(library.createIdentityKey(), /active linked/);
  assert.ok(!calls.some(([cmd]) => cmd === "xidSeal"));
  linked.add(reader);
  const dispatch = library.cmd;
  library.cmd = async (cmd, args) => {
    const result = await dispatch(cmd, args);
    if (cmd === "xidSeal") selectXid(site, outsider);
    return result;
  };
  await assert.rejects(library.createIdentityKey(), /xID changed/);
  assert.deepEqual(messages, []);
  assert.ok(!calls.some(([cmd]) => cmd === "userSetSettings"));
  selectXid(site, reader);
  library.cmd = dispatch;
  await library.createIdentityKey();
  library.lock();
  library.cmd = async (cmd, args) => {
    const result = await dispatch(cmd, args);
    if (cmd === "xidOpen") linked.delete(reader);
    return result;
  };
  await assert.rejects(library.unlockIdentity(), /active linked/);
  assert.equal(library.seed, null);
  linked.add(reader);
  messages[0].text = cipher.publicKey(cipher.newSeed());
  await assert.rejects(library.unlockIdentity(), /different file key/);
  assert.equal(calls.filter(([cmd]) => cmd === "xidOpen").length, 1);
});

test("malformed, denied or substituted xID results never create or unlock a file key", async () => {
  const { client, messages } = identityKeyFixture();
  const { library, calls } = client();
  await library.refresh();
  const dispatch = library.cmd;
  for (const invalid of [null, {}, "a".repeat(4096), cipher.newSeed()]) {
    library.cmd = (cmd, args) => cmd === "xidSeal" ? invalid : dispatch(cmd, args);
    await assert.rejects(library.createIdentityKey(), /Invalid xID key backup/);
  }
  assert.ok(!calls.some(([cmd]) => cmd === "userSetSettings"));
  assert.deepEqual(messages, []);
  library.cmd = dispatch;
  await library.createIdentityKey();
  library.lock();
  await assert.rejects(library.unlock(password), /xID unlock/);
  library.cmd = (cmd, args) => cmd === "xidOpen" ? Promise.reject(new Error("Denied")) : dispatch(cmd, args);
  await assert.rejects(library.unlockIdentity(), /Denied/);
  library.cmd = (cmd, args) => cmd === "xidOpen" ? cipher.newSeed() : dispatch(cmd, args);
  await assert.rejects(library.unlockIdentity(), /Invalid key backup/);
  assert.equal(library.seed, null);

  const fresh = client();
  await fresh.library.refresh();
  for (const locked of [{ ...library.backup.locked, salt: "extra" }, { v: 2, data: "a".repeat(4096) }, { v: 1 }]) {
    await assert.rejects(fresh.library.unlockIdentity({ ...library.backup, locked }), /Invalid xID key backup/);
  }
  assert.ok(!fresh.calls.some(([cmd]) => cmd === "xidOpen" || cmd === "userSetSettings"));
});

test("switching an unlocked passphrase key directly preserves file access without posting again", async () => {
  const { client, messages } = identityKeyFixture();
  const node = client(owner);
  const { library, calls } = node;
  await library.refresh();
  await library.createKey(password);
  await library.upload(note, [], noop);
  const { seed, backup } = library;
  const original = structuredClone(backup);
  library.site.managedLockr = true;
  await assert.rejects(library.enableIdentityUnlock(), /directly/);
  library.site.managedLockr = false;
  node.settings[setting(owner)].locked.salt = "changed";
  await assert.rejects(library.enableIdentityUnlock(), /saved file key changed/);
  assert.ok(!calls.some(([cmd]) => cmd === "xidSeal"));
  node.settings[setting(owner)] = structuredClone(original);
  const dispatch = library.cmd;
  library.cmd = async (cmd, args) => {
    const result = await dispatch(cmd, args);
    if (cmd === "xidSeal") node.settings[setting(owner)].locked.data = "changed during wrapping";
    return result;
  };
  await assert.rejects(library.enableIdentityUnlock(), /saved file key changed/);
  assert.equal(node.settings[setting(owner)].locked.data, "changed during wrapping");
  node.settings[setting(owner)] = structuredClone(original);
  library.cmd = dispatch;
  await library.enableIdentityUnlock();
  assert.equal(library.identityKey, true);
  assert.equal(library.backup.fingerprint, original.fingerprint);
  assert.deepEqual(backup, original);
  assert.equal(node.settings.theme, "dark");
  assert.equal(messages.length, 1);
  library.lock();
  await assert.rejects(library.unlock(password, original), /xID unlock/);
  await library.unlockIdentity();
  assert.equal(library.seed, seed);
  assert.equal(await (await library.download(library.catalog.files[0], noop)).text(), await note.text());
});

test("xID unlock opens a group folder but never an excluded file or another signer's copy", async () => {
  const { client } = identityKeyFixture();
  const alice = client(reader).library;
  const bob = client(outsider).library;
  const sender = client(owner).library;
  for (const user of [alice, bob, sender]) {
    await user.refresh();
    await user.createIdentityKey();
  }
  const policy = sender.policy();
  const group = Access.id(), folder = Access.id();
  policy.groups.push({ id: group, name: "Editors", members: [reader] });
  policy.folders.push({ id: folder, name: "Drafts", parent: null, groups: [group], people: [] });
  await sender.applyAccess(sender.previewAccess(policy));
  await sender.upload(note, [], noop, { folder });
  await sender.upload(note, [], noop, { folder, exclude: { groups: [group], people: [] } });
  for (const user of [alice, bob]) {
    user.lock();
    await user.refresh();
    await user.unlockIdentity();
    const [privateFile, shared] = user.catalog.files;
    assert.throws(() => user.details(privateFile), /not shared/);
    if (user === alice) {
      assert.equal(user.membershipName(user.catalog.memberships[0]), "Editors");
      assert.deepEqual(user.details(shared).path, [{ id: folder, name: "Drafts" }]);
      assert.equal(await (await user.download(shared, noop)).text(), await note.text());
    } else {
      assert.throws(() => user.details(shared), /not shared/);
    }
  }
  const revoke = sender.policy();
  revoke.groups[0].members = [];
  const plan = sender.previewAccess(revoke);
  assert.deepEqual(plan.changes.map(change => change.mode), ["rotate"]);
  await sender.applyAccess(plan);
  await alice.refresh();
  assert.throws(() => alice.details(alice.catalog.files[1]), /not shared/);
});

test("resetting password links rotates only the selected file and preserves xID readers", async () => {
  const { library, alice, bob, files } = await sharingFixture();
  const policy = library.policy();
  const group = Access.id(), folder = Access.id();
  policy.groups.push({ id: group, name: "Editors", members: [reader] });
  policy.folders.push({ id: folder, name: "Drafts", parent: null, groups: [group], people: [] });
  await library.applyAccess(library.previewAccess(policy));
  await library.upload(note, [], noop, { folder });
  await library.upload(video, [], noop, { folder });
  const { files: [original, other], access, memberships } = library.catalog;
  const oldKey = library.fileKey(original);
  const prior = library.policy();
  const plan = library.previewLinkReset(original);
  assert.equal(plan.units, 2);
  assert.equal(plan.bytes, video.size);
  assert.deepEqual(plan.changes.map(item => item.id), [original.id]);
  // The reset must re-read the saved rule even if a caller edited the preview.
  plan.policy.groups[0].members = [];
  const progress = [];
  await library.applyAccess(plan, (...step) => progress.push(step));
  assert.deepEqual(progress, [[1, 2], [2, 2]]);
  const [rotated, unchanged] = library.catalog.files;
  assert.equal(rotated.id, original.id);
  assert.notEqual(pathFor(rotated), pathFor(original));
  assert.notDeepEqual(library.fileKey(rotated), oldKey);
  assert.throws(() => cipher.decrypt(rotated.envelope, oldKey, 0, files.get(pathFor(rotated))));
  assert.ok(!files.has(pathFor(original)) && !files.has(pathFor(original, 1)));
  assert.deepEqual(unchanged, other);
  assert.deepEqual(library.policy(), prior);
  assert.deepEqual(library.catalog.access, access);
  assert.deepEqual(library.catalog.memberships, memberships);
  await alice.refresh();
  assert.deepEqual(await (await alice.download(alice.catalog.files[0], noop)).arrayBuffer(), await video.arrayBuffer());
  assert.throws(() => bob.details(rotated), /not shared/);
  await assert.rejects(library.applyAccess(plan), /changed/);
});

test("resetting password links requires an unlocked owner, current file and valid reader pins", async () => {
  const { library, alice, messages, calls } = await sharingFixture();
  await library.upload(note, null, noop);
  await library.upload(note, [library.contacts.find(person => person.author === reader)], noop);
  const [file, publicFile] = library.catalog.files;
  assert.throws(() => library.previewLinkReset(publicFile), /encrypted file/);
  assert.throws(() => library.previewLinkReset(structuredClone(file)), /Reopen/);
  const plan = library.previewLinkReset(file);
  await alice.refresh();
  assert.throws(() => alice.previewLinkReset(alice.catalog.files[0]), /owner/);
  await assert.rejects(alice.applyAccess(plan), /owner/);
  calls.length = 0;
  messages.find(post => post.author === reader && post.room === KEY_ROOM).text = cipher.publicKey(cipher.newSeed());
  await assert.rejects(library.applyAccess(plan), /key|fingerprint/i);
  library.lock();
  assert.throws(() => library.previewLinkReset(file), /Unlock/);
  await assert.rejects(library.applyAccess(plan), /Unlock/);
  assert.ok(!calls.some(([cmd]) => ["fileWrite", "fileDelete", "siteSign", "sitePublish"].includes(cmd)));
});

test("a video owner can link and unlink existing public subtitles and quality options from the file dialog", async () => {
  const {entry, lib} = thumbnailLibrary();
  const folder = Access.id();
  Object.assign(entry, {folder, layout: 3, sha512: "a".repeat(64)});
  const variant = {...entry, id:Access.id(), name:"small.mp4", sha512:"b".repeat(64)};
  const caption = {...entry, id:Access.id(), name:"public.vtt", type:"application/octet-stream", layout:4, sha512:"c".repeat(64)};
  const outside = {...variant, id:Access.id(), name:"other.mp4", folder:Access.id()};
  lib.catalog.files.push(variant, caption, outside);
  lib.catalog.folders = [folder, outside.folder].map(id => ({ id, name:id, parent:null }));
  lib.details = file => file;
  lib.publicFolders = () => ({path: () => []});
  const saved = [];
  lib.setPlayback = async (original, tracks) => {
    assert.equal(original, entry);
    entry.playback = tracks;
    saved.push(tracks);
  };
  const {buttons, elements} = await libraryView(lib, null, true, {LockrPlayback: require("../playback.js")});
  await buttons.get("All files").onclick();
  async function open() {
    await buttons.get("Movie.mp4").onclick();
    await buttons.get("Subtitles and quality").onclick();
    return controls(elements["panel-body"]).find(node => node.tag === "form");
  }
  const form = await open();
  const [subs, versions] = form.elements.filter(el => el.tag === "select");
  assert.deepEqual(versions.children.map(el => el.textContent), ["small.mp4"]);
  assert.deepEqual(subs.children.map(el => el.textContent), ["public.vtt"]);
  versions.value = variant.id;
  await buttons.get("Add quality").onclick();
  subs.value = caption.id;
  await buttons.get("Add subtitle").onclick();
  const [label, lang, quality] = form.elements.filter(el => el.tag === "input");
  label.value = " English ";
  lang.value = "en";
  quality.value = "360p";
  form.onsubmit({ preventDefault:noop });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(saved[0], {
    captions:[{id:caption.id, sha512:caption.sha512, label:"English", lang:"en"}],
    sources:[{id:variant.id, sha512:variant.sha512, label:"360p"}]
  });
  const reopened = await open();
  for (const button of reopened.elements.filter(el => el.children[0]?.textContent === "Unlink")) await button.onclick();
  reopened.onsubmit({ preventDefault:noop });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(saved[1], { captions:[], sources:[] });
});

test("the creator dialog requires a choice and only shows the verified signer", async () => {
  for (const linked of [false, true]) {
    const { entry, lib } = thumbnailLibrary();
    Object.assign(entry, { layout: 3, sha512: "c".repeat(64) });
    const account = "0x" + "ab".repeat(20);
    const xid = "author.epix";
    if (linked) Object.assign(lib, { usingXid: true, xid, signer: owner });
    const approvals = [];
    lib.setCreator = async (file, kind) => {
      assert.equal(file, entry);
      approvals.push(kind);
      if (kind) entry.creator = { kind, xid: "forged.epix" };
      else delete entry.creator;
    };
    lib.verifyCreator = async () => linked ? xid : account;
    const { buttons, elements } = await libraryView(lib, null, true);
    const click = label => buttons.get(label).onclick();
    const shows = text => controls(elements["panel-body"]).some(item => item.textContent === text);
    await click(entry.name);
    await click("Sign as creator");
    assert.equal(shows("Sign as " + xid), linked);
    assert.ok(shows("Sign with wallet"));
    await click("Cancel");
    assert.deepEqual(approvals, []);
    await click("Sign as creator");
    await click(linked ? "Sign as " + xid : "Sign with wallet");
    await click(entry.name);
    assert.ok(shows("Verified creator · " + (linked ? xid : account)));
    assert.ok(!shows("Verified creator · forged.epix"));
    await click("Remove signature");
    await click("Remove signature");
    assert.deepEqual(approvals, [linked ? "xid" : "wallet", null]);
  }
});

test("sale prices round-trip exactly and reject invalid terms before wallet approval", () => {
  const { terms, format } = require("../sales.js");
  const price = "100000000000000000001.000000000000000009";
  assert.equal(format(terms(price, "single", "").price), price + " EPIX");
  assert.equal(format(terms("01.10", "unlimited", "").price), "1.1 EPIX");
  assert.equal(format("1"), "0.000000000000000001 EPIX");
  for (const amount of ["", "0", "0.00", "-1", "1e3", "1.0000000000000000001", "4".repeat(21)]) {
    assert.throws(() => terms(amount, "single", ""));
  }
  assert.throws(() => terms("1", "unexpected", ""));
  assert.throws(() => terms("1", "single", "0x" + "0".repeat(40)));
  assert.throws(() => terms("1", "single", "reader.epix"));
});

async function saleDialog(own) {
  const { entry, lib } = thumbnailLibrary();
  const mode = own ? "seller" : "buyer";
  const details = { name: "Private movie.mp4", type: "video/mp4", creator: { kind: "xid" } };
  const offer = { id: "sale", count: 0, price: "1250000000000000000", payout: "recipient",
    digest: "encrypted", creator: "seller.epix", paid: false, closed: false };
  const approvals = [], timers = [];
  Object.assign(entry, { layout: 4, envelope: {}, name: undefined });
  Object.assign(lib, { own, seed: mode, catalog: { files: [] }, usingXid: true, xid: mode + ".epix",
    directoryKey: {}, findFile: async () => entry, verifyCreator: async () => offer.creator,
    details() {
      if (!own) throw new Error("Private");
      return details;
    },
    saleInfo: async () => own && !approvals.length ? null : { ...offer },
    createOffer: async (file, config) => { approvals.push(config); return { hash: "creation" }; },
    buy: async (file, listing) => { approvals.push(listing.id); return { hash: "payment" }; },
    redeem: async () => details });
  const { elements, buttons } = await libraryView(lib, null, true, {
    location: { search: "?file=" + entry.id },
    setTimeout(callback, ms) {
      // Browser timers reject a method call with an arbitrary receiver.
      assert.equal(this?.later, undefined);
      if (ms === 5000 || ms === 15000) return timers.push(callback);
      return setTimeout(callback, ms).unref();
    }
  });
  const visible = () => controls(elements["panel-body"]);
  const click = label => buttons.get(label).onclick();
  return { elements, visible, click, approvals, timers, offer, details };
}

test("a seller reviews the exact terms and disclosure before creating an offer", async () => {
  const { elements, visible, click, approvals } = await saleDialog(true);
  await click("Sell access");
  const editor = visible().find(item => item.tag === "form");
  const [price, mode, payout] = editor.elements;
  price.value = "1.25";
  mode.value = "single";
  payout.value = "";
  editor.onsubmit({ preventDefault: noop });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(elements["panel-title"].textContent, "Review sale");
  assert.ok(visible().some(item => item.textContent?.includes("publishes the creator signature")));
  assert.deepEqual(approvals, []);
  await click("Create offer");
  assert.deepEqual(structuredClone(approvals), [{ price: "1250000000000000000", single: true, payout: "" }]);
  await click("View sale");
  assert.equal(elements["panel-title"].textContent, "Sale open");
  assert.ok(visible().some(item => item.value?.startsWith("epix://" + lockr + "/?file=")));
});

test("the buyer sees private details only after delivery and polling never pays twice", async () => {
  const { elements, visible, click, approvals, timers, offer, details } = await saleDialog(false);
  assert.equal(elements["panel-title"].textContent, "Buy access");
  assert.ok(!visible().some(item => item.textContent === details.name));
  await click("Buy for 1.25 EPIX");
  assert.equal(elements["panel-title"].textContent, "Checking access");
  offer.paid = offer.closed = true;
  await timers.shift()();
  assert.ok(visible().some(item => item.textContent?.includes("Paid.")));
  // A purchase just after a five-minute EVX tick should still open on its own.
  for (let index = 0; index < 32; index++) await timers.shift()();
  offer.delivery = { box: "private" };
  await timers.shift()();
  assert.equal(elements["panel-title"].textContent, details.name);
  assert.deepEqual(approvals, [offer.id]);
  assert.deepEqual(timers, []);
});
