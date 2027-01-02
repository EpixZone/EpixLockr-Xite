"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { File } = require("node:buffer");
const { Library, KEY_ROOM, COMMENT_ROOM, commentsFor, dismiss } = require("../library.js");
const { tokenFor, page } = require("../folder-store.js");
const cipher = require("../vendor/crypto.js");
const Access = require("../access.js");
const template = require("../data-default/catalog.json");
const { legacy: address } = require("./lockrs.cjs");

const account = "0x" + "bc".repeat(20);
const owner = "epix1qyqszqgpqyqszqgpqyqszqgpqyqszqgp8c0t28";
const reader = "epix1qgpqyqszqgpqyqszqgpqyqszqgpqyqszkufwp3";
const secondReader = "epix1qvpsxqcrqvpsxqcrqvpsxqcrqvpsxqcrhvg0ts";
const names = new Map([[owner, "owner.epix"], [reader, "alice.epix"], [secondReader, "bob.epix"]]);
const catalogPath = "data/catalog.json";
const note = new File(["test message"], "notes.txt", { type: "text/plain" });
const noop = () => {};
const lookup = id => "data/lookup/" + id.slice(0, 2) + ".json";
const publicPage = folder => page(tokenFor(folder, "public"));
const disk = require("../object-store.js");
function declaration(bytes) {
  return { size: bytes.length, sha512: createHash("sha512").update(bytes).digest("hex").slice(0, 64) };
}
const folder = name => ({ id: Access.id(), name, parent: null });

function audience(count) {
  const { bech32 } = require("@scure/base");
  return Array.from({ length: count }, (_, index) => {
    const bytes = Buffer.alloc(20);
    bytes.writeUInt32BE(index + 1);
    const author = bech32.encodeFromBytes("epix", bytes);
    const seed = cipher.newSeed();
    return { author, seed, key: cipher.publicKey(seed) };
  });
}

function identities(members) {
  const messages = members.map(({ author, key }) => ({ author, room: KEY_ROOM, text: key }));
  const accounts = new Map(names);
  members.forEach(({ author }, i) => accounts.set(author, "member" + i + ".epix"));
  return {
    async read(cmd, target, site) {
      assert.equal(target, address);
      const profiles = Array.from(accounts, ([author, name]) => ({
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

// Keep the node independent from a client instance. A fresh caller after
// losing the socket sees only the bytes acknowledged for this upload ID.
function uploadNode(files) {
  const sessions = new Map(), events = [];
  function request({ action, inner_path: path, upload_id, size, offset, length, metadata, content_base64, sha512 }) {
    assert.match(upload_id, /^[0-9a-f]{32}$/);
    assert.ok(disk.validPath(path));
    const token = JSON.stringify([path, upload_id]);
    events.push({ action, offset, length, token });
    if (action === "cancel") {
      sessions.delete(token);
      return "ok";
    }
    if (action === "begin") assert.ok(Buffer.byteLength(metadata) <= 512 * 1024);
    if (action === "begin" && !sessions.has(token)) {
      assert.ok(!files.has(path));
      sessions.set(token, { body: Buffer.alloc(size), offset: 0, metadata });
    }
    const state = sessions.get(token);
    assert.ok(state);
    const body = state.body;
    if (action === "read") {
      assert.ok(offset + length <= state.offset);
      return { content_base64: body.subarray(offset, offset + length).toString("base64") };
    }
    if (action === "append") {
      assert.equal(offset, state.offset);
      const bytes = Buffer.from(content_base64, "base64");
      assert.ok(bytes.length <= 1024 * 1024 + cipher.OVERHEAD);
      assert.equal(bytes.copy(body, offset), bytes.length);
      state.offset += bytes.length;
    } else if (action === "finish") {
      assert.equal(state.offset, body.length);
      assert.equal(declaration(body).sha512, sha512);
      state.sha512 = sha512;
      files.set(path, body);
    } else assert.equal(action, "begin");
    return { offset: state.offset, size: body.length, sha512: state.sha512, metadata: state.metadata };
  }
  return { sessions, events, request };
}

// The manifest represents a signed snapshot. Mutating stored bytes alone
// must never change the declarations used by a visitor or a reopening owner.
async function fixture(resumable = false, members = []) {
  const photos = folder("Photos"), archives = folder("Archives");
  const directory = { ...template, indexed: true, pages: [], folders: [photos, archives] };
  const signatures = new Map();
  const files = new Map([[catalogPath, Buffer.from(JSON.stringify(directory))]]);
  const root = { address, files: {}, files_optional: {}, includes: {} };
  const uploads = uploadNode(files);
  const published = new Map();
  const identity = identities(members);
  function sign(name = "content.json") {
    if (name !== "content.json") {
      assert.ok(root.includes[name]);
      const child = JSON.parse(files.get(name));
      child.files_optional = {};
      for (const [path, bytes] of files) {
        if (!disk.validPath(path) || disk.pageFor(path) !== name) continue;
        child.files_optional[path.split("/").at(-1)] = declaration(bytes);
      }
      files.set(name, Buffer.from(JSON.stringify(child)));
      published.set(name, child);
      return "ok";
    }
    root.modified = (root.modified ?? 0) + 1;
    root.files_optional = {};
    for (const [path, bytes] of files) {
      if (path.startsWith("data/public/") || path.startsWith("data/staging/")) continue;
      const declarations = path === catalogPath ? root.files : root.files_optional;
      declarations[path] = { size: bytes.length,
        sha512: createHash("sha512").update(bytes).digest("hex").slice(0, 64) };
    }
    return "ok";
  }
  sign();

  function approve({ subject, kind, xid, author }) {
    const bytes = Buffer.alloc(65, signatures.size + 1);
    const proof = kind === "wallet" ? { v: 2, kind, account, signature: "0x" + bytes.toString("hex") }
      : { v: 2, kind, xid, author, signature: bytes.toString("base64") };
    signatures.set(proof.signature, JSON.stringify({ subject, proof }));
    return proof;
  }

  async function client(author = reader, linked = true) {
    const own = author === owner;
    const site = {
      address, content: { address }, settings: { own, permissions: [] }, privatekey: own,
      auth_address: author, xid_directory: names.get(author),
      cert_user_id: names.get(author).replace(".epix", "@xid.epix")
    };
    if (!linked) {
      delete site.xid_directory;
      delete site.cert_user_id;
    }
    const calls = [];
    async function command(cmd, args) {
      const path = args?.inner_path ?? args?.[0];
      calls.push({ cmd, path });
      switch (cmd) {
        case "serverInfo": return { file_upload: resumable };
        case "xidResolveName":
          return { name: "owner", tld: "epix", identities: [
            { address: owner, active: true, revoked_at: 0, revoked_at_time: 0 }] };
        case "wrapperCreatorSign":
          assert.ok(own);
          calls.at(-1).subject = args.subject;
          return approve(args);
        case "creatorVerify": return signatures.get(args.proof.signature) === JSON.stringify(args);
        case "fileUpload": {
          assert.ok(resumable && own && published.has(disk.pageFor(path)));
          return uploads.request(args);
        }
        case "siteInfo": return structuredClone({ ...site, content: { address, modified: root.modified } });
        case "manifestGetVerified":
          assert.deepEqual(args, { inner_path: "content.json", max_bytes: 8 * 1024 * 1024 });
          return JSON.stringify(root);
        case "userGetSettings": return {};
        case "fileNeed": return files.has(path) ? "ok" : null;
        case "fileGet":
          if (path === "content.json") return JSON.stringify(root);
          return files.get(path)?.toString(args.format === "base64" ? "base64" : "utf8") ?? null;
        case "optionalFileInfo":
          if (disk.validPath(path)) return published.get(disk.pageFor(path))?.files_optional[path.split("/").at(-1)];
          return root.files_optional[path] ?? null;
        case "fileWrite":
          if (path === "content.json") {
            disk.checkEdit(address, JSON.stringify(root), args[1]);
            Object.assign(root, JSON.parse(Buffer.from(args[1], "base64")));
          } else files.set(path, Buffer.from(args[1], "base64"));
          return "ok";
        case "fileJoin": {
          assert.ok(!files.has(path) && disk.validPath(path));
          assert.ok(published.has(disk.pageFor(path)));
          const body = Buffer.concat(args.parts.map(part => files.get(part)));
          files.set(path, body);
          return declaration(body);
        }
        case "fileReadRange": {
          const body = files.get(path);
          assert.equal(args.sha512, declaration(body).sha512);
          if (args.local_only) assert.equal(args.mirror, undefined);
          else assert.equal(args.mirror, true);
          assert.ok(args.length > 0 && args.length <= 1024 * 1024);
          return body.subarray(args.offset, args.offset + args.length).toString("base64");
        }
        case "fileDelete": return files.delete(path) ? "ok" : null;
        case "siteSign": return sign(path);
        case "sitePublish": return args.publish_receipt
          ? { published: true, peers: 1, sha512: declaration(Buffer.from(JSON.stringify(root))).sha512 } : "ok";
        default: throw new Error("Unexpected command " + cmd);
      }
    }
    const library = new Library(command, identity);
    await library.refresh();
    const paths = cmd => calls.filter(call => call.cmd === cmd).map(call => call.path);
    return { library, calls, paths };
  }
  return { ...await client(owner), uploads, files, root, sign, client, photos: photos.id, archives: archives.id };
}

test("creator signatures persist across owner and visitor sessions without fetching the payload", async () => {
  const { library, client, photos, uploads } = await fixture(true);
  await library.upload(note, null, noop, { folder: photos });
  const [original] = library.catalog.files;
  uploads.events.length = 0;
  await library.setCreator(original, "xid");
  assert.deepEqual(uploads.events, []);
  await assert.rejects(library.setCreator(original, "xid"), /changed/);
  const visitor = await client();
  const file = await visitor.library.findFile(original.id);
  assert.equal(await visitor.library.verifyCreator(file), "owner.epix");
  assert.deepEqual(visitor.paths("fileReadRange"), []);
  await assert.rejects(visitor.library.setCreator(file, null), /owner/);
  const reopened = (await client(owner)).library;
  const entry = await reopened.findFile(file.id);
  assert.equal(await reopened.verifyCreator(entry), "owner.epix");
  await reopened.setCreator(entry, null);
  assert.equal(reopened.catalog.files[0].creator, undefined);
  await assert.rejects(visitor.library.verifyCreator(file), /current version/);
});

test("an owner without an xID can publish and withdraw a wallet creator signature", async () => {
  const { client, photos } = await fixture(true);
  const { library, paths } = await client(owner, false);
  assert.equal(library.usingXid, false);
  await library.upload(note, null, noop, { folder: photos });
  const [entry] = library.catalog.files;
  await assert.rejects(library.setCreator(entry, "xid"), /linked/);
  assert.deepEqual(paths("wrapperCreatorSign"), []);
  await library.setCreator(entry, "wallet");
  const [signed] = library.catalog.files;
  await assert.rejects(library.setCreator(signed, "wallet"), /current version/);
  assert.equal(await library.verifyCreator(signed), account);
  const visitor = await client(reader, false);
  const shared = await visitor.library.findFile(entry.id);
  assert.equal(await visitor.library.verifyCreator(shared), account);
  assert.deepEqual(visitor.paths("fileReadRange"), []);
  await library.setCreator(signed, null);
  assert.equal(library.catalog.files[0].creator, undefined);
  await assert.rejects(visitor.library.verifyCreator(shared), /current version/);
  assert.deepEqual(paths("xidResolveName"), []);
});

async function privateCreator(kind, expected) {
  const { library, client, files, calls } = await fixture(true);
  const visitor = await client();
  await announceKeys(visitor.library, library);
  const secret = await privateFolder(library, [reader]);
  await library.upload(note, [], noop, { folder: secret });
  const [entry] = library.catalog.files;
  await library.setCreator(entry, kind);
  const [signed] = library.catalog.files;
  assert.equal(signed.sha512, entry.sha512);
  const proof = library.details(signed).creator;
  assert.equal(proof.kind, kind);
  assert.equal(proof.xid ?? proof.account, expected);
  for (const bytes of files.values()) {
    assert.ok(!bytes.includes(expected) && !bytes.includes(proof.signature));
  }
  const payload = JSON.stringify(calls.find(call => call.cmd === "wrapperCreatorSign").subject);
  assert.ok(!payload.includes(note.name) && !payload.includes(note.type));
  await visitor.library.refresh();
  const shared = await visitor.library.findFile(entry.id);
  assert.equal(await visitor.library.verifyCreator(shared), expected);
  const policy = library.policy();
  policy.folders[0].people = [];
  await library.applyAccess(library.previewAccess(policy));
  const [rotated] = library.catalog.files;
  assert.notEqual(rotated.sha512, entry.sha512);
  assert.equal(library.details(rotated).creator, undefined);
}

test("private creator signatures stay encrypted and expire with the ciphertext", async () => {
  await privateCreator("xid", "owner.epix");
  await privateCreator("wallet", account);
});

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

test("only the owner can change approval and indexed visitors apply the signed setting to public files", async () => {
  const { library, client, photos, files } = await fixture();
  await library.upload(note, null, noop, { folder: photos });
  const file = library.catalog.files[0].id;
  const visitor = await client();
  const author = visitor.library;
  await author.loadFolder(photos, "public");
  await author.publicPost({ room: COMMENT_ROOM, text: JSON.stringify({ hub: address, file, text: "Nice!" }) });
  await assert.rejects(author.save({ ...author.catalog, requireCommentApproval: false }), /owner required/);
  assert.deepEqual(visitor.paths("fileWrite"), []);
  const read = async () => {
    const { library: guest } = await client(secondReader);
    await guest.loadFolder(photos, "public");
    return commentsFor(guest, guest.messages).visible;
  };
  assert.deepEqual(await read(), []);
  await library.save({ ...library.catalog, requireCommentApproval: false });
  assert.equal(JSON.parse(files.get(catalogPath)).requireCommentApproval, false);
  const [comment] = await read();
  assert.equal(comment.text, "Nice!");
  const reopened = (await client(owner)).library;
  await reopened.save({ ...reopened.catalog, ...dismiss(reopened.catalog, comment.digest) });
  assert.deepEqual(await read(), []);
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

test("named public files seek without fetching the entire file and authenticate the folder page", async () => {
  const { library, client, files, photos, root } = await fixture();
  const block = 1024 * 1024;
  const clip = new File([Buffer.alloc(block, 31), Buffer.alloc(17, 47)], "Sample movie.webm");
  await library.upload(clip, null, noop, { folder: photos });
  const path = "data/public/Photos/Sample movie.webm";
  const page = disk.pageFor(path);
  const [item] = library.catalog.files;
  assert.equal(item.layout, 3);
  assert.deepEqual(files.get(path), Buffer.from(await clip.arrayBuffer()));
  assert.equal(item.sha512, declaration(files.get(path)).sha512);
  assert.equal(root.includes[page].page_sha512, declaration(files.get(page)).sha512);
  assert.ok(!root.files_optional[path] && !root.files[path]);
  assert.ok(![...files.keys()].some(key => key.startsWith("data/staging/")));
  const guest = await client();
  const entry = await guest.library.findFile(item.id);
  guest.calls.length = 0;
  const stream = guest.library.openReader(entry);
  assert.deepEqual(await stream.read(block - 1, block + 2), Uint8Array.of(31, 47, 47));
  assert.deepEqual(await stream.read(0, 2), Uint8Array.of(31, 31));
  assert.deepEqual(guest.paths("fileNeed"), [page]);
  assert.deepEqual(guest.paths("fileReadRange"), [path, path]);
  stream.close();
  assert.equal((await guest.library.download(entry, noop)).size, clip.size);
  assert.deepEqual(guest.paths("fileNeed"), [page, path]);
});

test("inspecting peer coverage never starts a download or treats a missing report as zero", async () => {
  const { library, photos } = await fixture();
  await library.upload(note, null, noop, { folder: photos });
  const [entry] = library.catalog.files;
  library.cmd = async (command, params) => {
    assert.equal(command, "fileTransferStats");
    assert.deepEqual(params, { inner_path: "data/public/Photos/notes.txt" });
    const availability = { size: entry.size, have: 3, age: 5, map: "h..." };
    return { peers: [{ peer: "a", availability }, { peer: "b" },
      { peer: "c", availability: { ...availability, have: entry.size + 1 } },
      { peer: "d", availability: { ...availability, age: 90 } }] };
  };
  const rows = await library.peerReports(entry);
  assert.deepEqual(rows[0].coverage, { have: 3, percent: 25, age: 5, map: "h..." });
  assert.equal(rows[1].coverage, null);
  assert.equal(rows[2].coverage, null);
  assert.equal(rows[3].coverage, null);
});

test("folder edits preserve signed file IDs and reject collisions or reserved filenames before staging", async () => {
  const { library, files, photos, calls } = await fixture();
  await library.upload(note, null, noop, { folder: photos });
  calls.length = 0;
  for (const name of ["NOTES.txt", ".hidden.txt", "../file.txt", "content.json", "LPT1.txt", "conout$.txt"]) {
    await assert.rejects(library.upload(new File(["other"], name), null, noop, { folder: photos }));
  }
  assert.ok(!calls.some(c => c.cmd === "fileWrite"));
  const [original] = library.catalog.files;
  const folders = library.catalog.folders.map(f => f.id === photos ? { ...f, name: "New photos" } : f);
  await library.save({ ...library.catalog, folders });
  assert.equal(library.catalog.files[0].id, original.id);
  assert.equal(files.get("data/public/New photos/notes.txt").toString(), "test message");
  assert.ok(!files.has("data/public/Photos/notes.txt"));
});

test("active content stays downloadable without creating an executable resource", async () => {
  const { library, files, photos } = await fixture();
  const page = new File(["<h1>example</h1>"], "sample.html");
  await library.upload(page, null, noop, { folder: photos });
  const [entry] = library.catalog.files;
  assert.ok(!entry.layout && !files.has("data/public/Photos/sample.html"));
  assert.equal(await (await library.download(entry, noop)).text(), await page.text());
});

test("encrypting a named file removes the public copy and retains authenticated range access", async () => {
  const { library, photos, files } = await fixture();
  await announceKeys(library);
  await library.upload(note, null, noop, { folder: photos });
  const [original] = library.catalog.files;
  const policy = library.policy();
  policy.files.push({ id: original.id, folder: null, groups: [], people: [] });
  await library.applyAccess(library.previewAccess(policy));
  assert.ok(!files.has("data/public/Photos/notes.txt"));
  const [secret] = library.catalog.files;
  assert.ok(secret.envelope && !secret.layout);
  assert.equal(await (await library.download(secret, noop)).text(), await note.text());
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
  const obsolete = calls.findIndex(call => call.cmd === "fileDelete" && call.path === publicPage(photos));
  const lastPage = calls.findLastIndex(call => call.cmd === "siteSign" && disk.validPath(call.path, true));
  const rootSign = calls.findLastIndex(call => call.cmd === "siteSign" && call.path === "content.json");
  assert.ok(lastPage >= 0 && lastPage < obsolete && obsolete < rootSign);
  assert.ok(!files.has(publicPage(photos)));
  assert.equal(root.files_optional[publicPage(photos)], undefined);
  await visitor.library.refresh();
  assert.deepEqual(visitor.library.catalog.files, []);
  assert.deepEqual(await visitor.library.findFile(photo.id), moved);
  await library.save({ ...library.catalog, files: [] }, moved);
  assert.deepEqual([...files.keys()].filter(path => !disk.validPath(path, true)), [catalogPath]);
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
  await library.upload(new File(["another note"], "other.txt"), null, noop, { folder: photos });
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

async function announceKeys(...accounts) {
  for (const account of accounts) {
    account.seed = cipher.newSeed();
    account.activeAuthor = account.profile.author;
    await account.announceKey();
  }
}

test("encrypted paths and group notices load separately from file pages and content", async () => {
  const { library, client, files } = await fixture();
  const visitor = await client();
  await announceKeys(visitor.library, library);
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

test("uploads inherit parent groups and folder readers except for unchecked grants on that file", async () => {
  const { library, client, files } = await fixture();
  const alice = (await client(reader)).library;
  const bob = (await client(secondReader)).library;
  await announceKeys(alice, bob, library);
  const team = Access.id(), parent = Access.id(), child = Access.id();
  const policy = library.policy();
  policy.groups.push({ id: team, name: "Editors", members: [reader] });
  policy.folders.push({ id: parent, parent: null, name: "Projects", groups: [team], people: [] },
    { id: child, parent, name: "Drafts", groups: [], people: [secondReader] });
  await library.applyAccess(library.previewAccess(policy));

  const exclude = { groups: [team], people: [secondReader] };
  const upload = options => library.upload(note, [], noop, { folder: child, ...options });
  await upload({ exclude });
  await upload({ exclude: { groups: [team], people: [] } });
  await upload({ exclude: { groups: [], people: [secondReader] } });
  await upload({});
  const [shared, aliceOnly, bobOnly, privateFile] = library.catalog.files;
  for (const [viewer, allowed, denied] of [[alice, aliceOnly, bobOnly], [bob, bobOnly, aliceOnly]]) {
    await viewer.refresh();
    await viewer.loadFolder(child, "encrypted");
    assert.equal(viewer.details(await viewer.findFile(shared.id)).name, note.name);
    assert.equal(await (await viewer.download(allowed, noop)).text(), await note.text());
    assert.throws(() => viewer.details(denied), /not shared/);
    const linked = await viewer.findFile(privateFile.id);
    assert.throws(() => viewer.details(linked), /not shared/);
  }
  assert.equal(privateFile.envelope.boxes.length, 1);
  for (const bytes of files.values()) {
    for (const value of [reader, secondReader, team, '"exclude"']) assert.ok(!bytes.includes(value));
  }

  const reopened = (await client(owner)).library;
  reopened.seed = library.seed;
  reopened.activeAuthor = owner;
  const updated = reopened.policy();
  assert.deepEqual(updated.files.find(rule => rule.id === privateFile.id).exclude, exclude);
  updated.groups[0].members = [secondReader];
  await reopened.applyAccess(reopened.previewAccess(updated));
  const current = file => reopened.catalog.files.find(entry => entry.id === file.id);
  assert.throws(() => alice.details(current(aliceOnly)), /not shared/);
  assert.equal(bob.details(current(aliceOnly)).name, note.name);
  assert.throws(() => bob.details(current(privateFile)), /not shared/);

  const restore = reopened.policy();
  delete restore.files.find(rule => rule.id === privateFile.id).exclude;
  const grant = reopened.previewAccess(restore);
  assert.deepEqual(grant.changes.map(change => change.id), [privateFile.id]);
  await reopened.applyAccess(grant);
  assert.equal(bob.details(current(privateFile)).name, note.name);
  const revoke = reopened.policy();
  revoke.files.find(rule => rule.id === privateFile.id).exclude = exclude;
  const rotation = reopened.previewAccess(revoke);
  assert.equal(rotation.changes[0].mode, "rotate");
  await reopened.applyAccess(rotation);
  assert.throws(() => bob.details(current(privateFile)), /not shared/);
  assert.equal(await (await reopened.download(current(privateFile), noop)).text(), await note.text());
});

test("restarting a large direct grant keeps a small checkpoint and restores every reader", async () => {
  const members = audience(256);
  const { library, client, uploads } = await fixture(true, members);
  await announceKeys(library);
  const selected = await privateFolder(library);
  const stop = new AbortController();
  await assert.rejects(library.upload(note, library.contacts, () => stop.abort(), {
    folder: selected, signal: stop.signal
  }), { name: "AbortError" });
  const [state] = uploads.sessions.values();
  assert.ok(state.metadata.length < 4096);
  assert.ok(!state.metadata.includes(members[0].author));
  const restarted = (await client(owner)).library;
  restarted.seed = library.seed;
  restarted.activeAuthor = owner;
  await restarted.upload(note, restarted.contacts, noop, { folder: selected });
  assert.equal(uploads.events.filter(event => event.action === "append").length, 1);
  assert.equal(uploads.sessions.size, 0);
  const [entry] = restarted.catalog.files;
  assert.equal(entry.envelope.boxes.length, members.length + 1);
  assert.equal(restarted.policy().files[0].people.length, members.length);
  const key = restarted.fileKey(entry);
  for (const { author, seed } of [members[0], members.at(-1)]) {
    assert.deepEqual(cipher.recover(entry.envelope, author, seed), key);
  }
});

test("an inherited group above seven grants access without rewriting bytes and rotates on removal", async () => {
  const members = audience(10);
  const { library, client, files } = await fixture(true, members);
  const alice = (await client(reader)).library;
  await announceKeys(alice, library);
  const policy = library.policy();
  const group = { id: Access.id(), name: "Crew", members: members.map(member => member.author) };
  const shared = { ...folder("Drafts"), groups: [group.id], people: [] };
  policy.groups.push(group);
  policy.folders.push(shared);
  await library.applyAccess(library.previewAccess(policy));
  await library.upload(note, [], noop, { folder: shared.id });
  const [initial] = library.catalog.files;
  assert.equal(initial.envelope.boxes.length, members.length + 1);
  assert.throws(() => alice.details(initial), /not shared/);

  const add = library.policy();
  add.groups[0].members.push(reader);
  await library.applyAccess(library.previewAccess(add));
  const [granted] = library.catalog.files;
  assert.equal(granted.sha512, initial.sha512);
  assert.equal(granted.object, initial.object);
  await alice.refresh();
  await alice.loadGroups();
  assert.deepEqual(alice.catalog.memberships.map(box => alice.membershipName(box)).filter(Boolean), [group.name]);
  assert.deepEqual(alice.sharedFolders(), [{ id: shared.id, name: shared.name, parent: null }]);
  assert.equal(await (await alice.download(await alice.findFile(granted.id), noop)).text(), await note.text());
  const remove = library.policy();
  remove.groups[0].members = group.members;
  await library.applyAccess(library.previewAccess(remove));
  const [rotated] = library.catalog.files;
  assert.notEqual(rotated.sha512, granted.sha512);
  assert.ok(!files.has(disk.path(null, granted)));
  await alice.refresh();
  assert.deepEqual(alice.sharedFolders(), []);
  assert.throws(() => alice.details(rotated), /not shared/);
  const last = members.at(-1);
  assert.deepEqual(cipher.recover(rotated.envelope, last.author, last.seed), library.fileKey(rotated));
});

test("public uploads with exceptions and malformed encrypted exceptions fail before any write", async () => {
  const { library, photos, calls, paths } = await fixture();
  await announceKeys(library);
  const draft = library.policy();
  const id = Access.id();
  draft.folders.push({ id, name: "Projects", parent: null, people: [], groups: [] });
  await library.applyAccess(library.previewAccess(draft));
  calls.length = 0;
  const exclude = { groups: [], people: [reader] };
  await assert.rejects(library.upload(note, null, noop, { folder: photos, exclude }), /Only encrypted/);
  for (const malformed of [null, { people: [reader] }, { groups: [Access.id()], people: [] }]) {
    await assert.rejects(library.upload(note, [], noop, { folder: id, exclude: malformed }));
  }
  assert.deepEqual(paths("fileWrite"), []);
});

// Expose only a visitor's read commands. Any attempt to resolve an xID,
// load a backup, ask for a private key or write to the Lockr fails here.
function guestNode(read) {
  const requests = [];
  async function cmd(command, params) {
    requests.push([command, params]);
    if (command === "siteInfo") return { address, content: { address }, settings: { own: false } };
    assert.ok(["fileNeed", "fileGet", "manifestGetVerified", "optionalFileInfo", "fileReadRange"].includes(command), command);
    return read(command, params);
  }
  const paths = command => requests.filter(([name]) => name === command)
    .map(([, params]) => params.inner_path ?? params[0]);
  return { cmd, requests, paths };
}

async function passwordFixture(target) {
  const { library, client, calls, files, root } = await fixture();
  const alice = (await client()).library;
  await announceKeys(alice, library);
  const shared = folder("Projects");
  const policy = library.policy();
  policy.folders.push({ ...shared, groups: [], people: [reader] });
  await library.applyAccess(library.previewAccess(policy));
  await library.upload(note, [], noop, { folder: shared.id });
  await library.upload(target, [], noop, { folder: shared.id });
  const [original, neighbor] = library.catalog.files;
  const password = cipher.newSharePassword();
  const before = new Map(files);
  calls.length = 0;
  const link = await library.createPasswordLink(original, password);
  const { file, share } = require("../library.js").parseLink(link);
  assert.equal(file, original.id);
  assert.ok(!link.includes(password));
  assert.deepEqual(files, before);
  assert.ok(!calls.some(({ cmd }) => ["fileWrite", "fileDelete", "siteSign", "sitePublish"].includes(cmd)));
  return { library, alice, shared, original, neighbor, file, share, password, root, node: guestNode(library.cmd) };
}

test("a password guest reads one indexed file without an xID or a full-file preview download", async () => {
  const chunk = 1024 * 1024;
  const video = new File([Buffer.alloc(chunk, 41), Buffer.alloc(chunk, 42), Buffer.from([43])],
    "clip.webm", { type: "video/webm" });
  const { node, shared, neighbor, file, share, password } = await passwordFixture(video);
  const { visitor, entry } = await Library.passwordGuest(node.cmd, file);
  const indexes = [catalogPath, lookup(file), page(tokenFor(shared.id, "encrypted"))];
  assert.deepEqual(node.paths("fileNeed"), indexes);
  assert.deepEqual(node.paths("fileGet"), ["content.json", ...indexes]);
  assert.equal(visitor.own, false);
  assert.equal(visitor.usingXid, false);
  assert.throws(() => visitor.openReader(entry), /password/);
  await assert.rejects(visitor.unlockPasswordFile(share, cipher.newSharePassword()), /password/);
  await assert.rejects(visitor.download(entry, noop), /password/);
  assert.deepEqual(node.paths("fileNeed"), indexes);

  const details = await visitor.unlockPasswordFile(share, password);
  assert.deepEqual(details, { name: video.name, type: video.type });
  const other = visitor.catalog.files.find(row => row.id === neighbor.id);
  assert.ok(other);
  assert.throws(() => visitor.openReader(other), /password/);
  await assert.rejects(visitor.download(other, noop), /password/);
  await assert.rejects(visitor.createPasswordLink(entry, password), /owner/);
  assert.throws(() => visitor.previewLinkReset(entry), /owner/);
  assert.deepEqual(visitor.sharedFolders(), []);
  const stream = visitor.openReader(entry);
  assert.deepEqual(node.paths("optionalFileInfo"), []);
  assert.deepEqual(await stream.read(chunk - 2, chunk + 2), Uint8Array.of(41, 41, 42, 42));
  const paths = [0, 1].map(index => "data/objects/" + file + "/" + index + ".bin");
  assert.deepEqual(node.paths("optionalFileInfo"), paths);
  const downloaded = await visitor.download(entry, noop);
  assert.equal(downloaded.type, video.type);
  assert.deepEqual(await downloaded.arrayBuffer(), await video.arrayBuffer());
  assert.ok(!JSON.stringify(node.requests).includes(password));
  assert.ok(!JSON.stringify(node.requests).includes(share));
  visitor.lock();
  assert.ok(stream.signal.aborted);
  await assert.rejects(stream.read(0, 1), { name: "AbortError" });
  await assert.rejects(visitor.download(entry, noop), /password/);
});

test("resetting an indexed password link blocks old and reopened links while keeping the xID grant", async () => {
  const { node, library, alice, original, file, share, password } = await passwordFixture(note);
  const prior = library.policy();
  const pending = await Library.passwordGuest(node.cmd, file);
  await library.applyAccess(library.previewLinkReset(original));
  await assert.rejects(pending.visitor.unlockPasswordFile(share, password), /changed/);
  const { visitor, entry } = await Library.passwordGuest(node.cmd, file);
  await assert.rejects(visitor.unlockPasswordFile(share, password), /outdated link/);
  assert.throws(() => visitor.openReader(entry), /password/);
  assert.deepEqual(node.paths("optionalFileInfo"), []);
  assert.deepEqual(library.policy(), prior);
  await alice.refresh();
  for (const user of [library, alice]) {
    const current = await user.findFile(file);
    assert.equal(await (await user.download(current, noop)).text(), await note.text());
  }
});

const mib = 1024 * 1024;

// Generate one source window at a time. LOCKR_LARGE_TEST=1 exercises actual
// 256 MiB boundary crossings without keeping a second full input in memory.
function virtualVideo(parts, value = 3) {
  const size = parts * mib + 19;
  return {
    name: "draft-movie.mp4", type: "video/mp4", size,
    slice(start, end) {
      assert.ok(start < size && end - start <= mib);
      return new Blob([Buffer.alloc(Math.min(end, size) - start, (start / mib + value) % 251)]);
    }
  };
}

async function privateFolder(library, readers = []) {
  const secret = folder("Secret folder");
  const policy = library.policy();
  policy.folders.push({ ...secret, groups: [], people: readers });
  await library.applyAccess(library.previewAccess(policy));
  return secret.id;
}

for (const encrypted of [false, true]) {
  test((encrypted ? "encrypted" : "public") + " uploads across restarts verify the prefix, stream and sign one optional object", async () => {
    const { library, client, photos, files, uploads, root } = await fixture(true);
    const alice = await client();
    await announceKeys(alice.library, library);
    const selected = encrypted ? await privateFolder(library, [reader]) : photos;
    const recipients = encrypted ? [] : null;
    const parts = process.env.LOCKR_LARGE_TEST ? 256 : 2;
    const file = virtualVideo(parts);
    const stop = new AbortController();
    await assert.rejects(library.upload(file, recipients, () => stop.abort(), {
      folder: selected, signal: stop.signal
    }), { name: "AbortError" });
    assert.equal(uploads.sessions.size, 1);
    const [state] = uploads.sessions.values();
    const stride = mib + (encrypted ? cipher.OVERHEAD : 0);
    assert.equal(state.offset, stride);
    assert.equal(library.catalog.files.length, 0);
    assert.ok(![...files.keys()].some(path => disk.validPath(path)));
    if (encrypted) {
      for (const text of [file.name, selected, reader, library.seed]) assert.ok(!state.metadata.includes(text));
      assert.ok(!state.body.subarray(0, 48).equals(Buffer.alloc(48, 3)));
    }
    const restarted = (await client(owner)).library;
    restarted.seed = library.seed;
    restarted.activeAuthor = owner;
    await assert.rejects(restarted.upload(virtualVideo(parts, 9), recipients, noop, { folder: selected }), /differs/);
    assert.equal(state.offset, stride);
    uploads.events.length = 0;
    const stages = [];
    await restarted.upload(file, recipients, (done, total, phase) => stages.push({ done, total, phase }), { folder: selected });
    assert.deepEqual(stages[0], { done: 1, total: parts + 1, phase: "checking" });
    assert.equal(stages.at(-1).phase, "finishing");
    assert.equal(uploads.events.filter(event => event.action === "read").length, 1);
    const writes = uploads.events.filter(event => event.action === "append");
    assert.equal(writes.length, parts);
    assert.equal(writes[0].offset, stride);
    assert.equal(uploads.sessions.size, 0);
    const [entry] = restarted.catalog.files;
    const target = disk.path(restarted.publicFolders(), entry);
    assert.equal(entry.layout, encrypted ? 4 : 3);
    assert.equal(files.get(target).length, file.size + (parts + 1) * (encrypted ? cipher.OVERHEAD : 0));
    assert.ok(!Object.hasOwn(root.files_optional, target));
    assert.equal(Object.keys(JSON.parse(files.get(disk.pageFor(target))).files_optional).length, 1);
    assert.equal(target.includes(file.name), !encrypted);
    await alice.library.refresh();
    const item = await alice.library.findFile(entry.id);
    const { MediaTransfer } = require("../vendor/epix-playback.js");
    const stream = alice.library.openReader(item, MediaTransfer);
    assert.equal(stream.transfer.path, target);
    assert.equal(stream.transfer.size, files.get(target).length);
    assert.equal(stream.transfer.signal, stream.signal);
    alice.calls.length = 0;
    const boundary = parts * mib;
    const left = (parts + 2) % 251, right = (parts + 3) % 251;
    assert.deepEqual(await stream.read(boundary - 1, boundary + 2), Uint8Array.of(left, right, right));
    assert.deepEqual(alice.paths("fileNeed"), [disk.pageFor(target)]);
    assert.equal(alice.paths("fileReadRange").length, encrypted ? 3 : 1);
    assert.equal(stream.transfer.delivered, 3);
    assert.equal(stream.transfer.requested, encrypted ? parts * stride : boundary - 1);
    assert.equal(stream.transfer.reads, 1);
    stream.close();
    if (encrypted) {
      const password = cipher.newSharePassword();
      const { share } = require("../library.js").parseLink(await restarted.createPasswordLink(entry, password));
      const guest = await Library.passwordGuest(guestNode(restarted.cmd).cmd, entry.id);
      await guest.visitor.unlockPasswordFile(share, password);
      const preview = guest.visitor.openReader(guest.entry, MediaTransfer);
      assert.equal(preview.transfer.size, files.get(target).length);
      assert.deepEqual(await preview.read(file.size - 1, file.size), Uint8Array.of(right));
      assert.equal(preview.transfer.delivered, 1);
      preview.close();
    }
    await restarted.save({ ...restarted.catalog, files: [] }, entry);
    assert.ok(!files.has(target));
  });
}

test("an encrypted object keeps its public link on grants and rotates the full object on revocation", async () => {
  const { library, client, photos, files, uploads } = await fixture(true);
  const alice = (await client()).library;
  await announceKeys(alice, library);
  const secret = await privateFolder(library);
  await library.upload(virtualVideo(1), null, noop, { folder: photos });
  const [initial] = library.catalog.files;
  const policy = library.policy();
  policy.files.push({ id: initial.id, folder: secret, groups: [], people: [] });
  await library.applyAccess(library.previewAccess(policy));
  const [encrypted] = library.catalog.files;
  assert.equal(encrypted.layout, 4);
  assert.ok(!files.has(disk.path(library.publicFolders(), initial)));
  const grant = library.policy();
  grant.folders[0].people = [reader];
  uploads.events.length = 0;
  await library.applyAccess(library.previewAccess(grant));
  assert.equal(uploads.events.length, 0);
  const [shared] = library.catalog.files;
  assert.equal(shared.sha512, encrypted.sha512);
  assert.equal(shared.object, encrypted.object);
  await alice.refresh();
  const item = await alice.findFile(initial.id);
  const preview = alice.openReader(item);
  assert.deepEqual(await preview.read(mib - 1, mib + 1), Uint8Array.of(3, 4));
  const revoke = library.policy();
  revoke.folders[0].people = [];
  await library.applyAccess(library.previewAccess(revoke));
  const [rotated] = library.catalog.files;
  assert.equal(rotated.id, initial.id);
  assert.equal(rotated.layout, 4);
  assert.notEqual(rotated.sha512, shared.sha512);
  assert.notEqual(rotated.object, shared.object);
  assert.ok(!files.has(disk.path(library.publicFolders(), shared)));
  assert.deepEqual(await library.openReader(rotated).read(mib - 1, mib + 1), Uint8Array.of(3, 4));
  await alice.refresh();
  assert.ok(preview.signal.aborted);
  assert.throws(() => alice.openReader(rotated), /not shared|changed/);
  assert.throws(() => alice.details(rotated), /not shared/);
});

function notifyReader(library, root) {
  library.siteChanged({ address, event: ["updated", true], content: { address, modified: root.modified } });
}

// Let an actual response reach the reader only when the test releases it.
function holdReply(library, command, failure) {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const call = library.cmd;
  library.cmd = async (name, params) => {
    const value = await call(name, params);
    if (command === name) {
      started.resolve();
      await release.promise;
      if (failure) throw failure;
    }
    return value;
  };
  return { started: started.promise, release: release.resolve };
}

async function activeVideo() {
  const env = await fixture(true);
  const { library, client } = env;
  const alice = await client();
  const bob = await client(secondReader);
  await announceKeys(alice.library, bob.library, library);
  const folder = await privateFolder(library, [reader]);
  await library.upload(virtualVideo(1), [], noop, { folder });
  await alice.library.refresh();
  const item = await alice.library.findFile(library.catalog.files[0].id);
  const { MediaTransfer } = require("../vendor/epix-playback.js");
  const stream = alice.library.openReader(item, MediaTransfer);
  assert.deepEqual(await stream.read(0, 1), Uint8Array.of(3));
  alice.calls.length = 0;
  async function setReaders(people) {
    const policy = library.policy();
    policy.folders[0].people = people;
    await library.applyAccess(library.previewAccess(policy));
  }
  return { ...env, alice, bob, stream, item, setReaders };
}

function checkClosed(stream, name, message) {
  assert.equal(stream.signal.aborted, true);
  assert.equal(stream.signal.reason.name, name);
  assert.equal(stream.signal.reason.message, message);
}

test("a signed revocation gates cached and queued reads even when the original object is still available", async () => {
  const { alice, files, item, root, setReaders, stream } = await activeVideo();
  const path = disk.path(alice.library.publicFolders(), item);
  const original = files.get(path);
  await setReaders([]);
  // Keep a previously downloaded copy at the reader. Losing access must
  // depend on the current signed grant, not on the old path disappearing.
  files.set(path, original);
  const check = holdReply(alice.library, "manifestGetVerified");
  notifyReader(alice.library, root);
  const reads = [stream.read(0, 1), stream.read(mib, mib + 1)];
  let settled = 0;
  for (const read of reads) read.then(() => settled++, () => settled++);
  await check.started;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, 0);
  assert.deepEqual(alice.paths("fileReadRange"), []);
  check.release();
  for (const read of reads) await assert.rejects(read);
  checkClosed(stream, "NotAllowedError", "Access revoked");
  assert.equal(stream.transfer.delivered, 1);
  assert.ok(alice.paths("fileGet").includes(lookup(item.id)));
  await assert.rejects(async () => alice.library.openReader(item).read(0, 1));
  assert.deepEqual(alice.paths("fileReadRange"), []);
});

test("an encrypted read already in flight cannot return its bytes after the signed grant is removed", async () => {
  const { alice, root, setReaders, stream } = await activeVideo();
  const response = holdReply(alice.library, "fileReadRange");
  const read = stream.read(mib, mib + 1);
  const blocked = assert.rejects(read);
  await response.started;
  await setReaders([]);
  notifyReader(alice.library, root);
  response.release();
  await blocked;
  checkClosed(stream, "NotAllowedError", "Access revoked");
});

test("a retired range checks the signed grant before the site update notification arrives", async () => {
  const { alice, item, root, setReaders, stream } = await activeVideo();
  const response = holdReply(alice.library, "fileReadRange", new Error("File has no signed optional declaration"));
  const next = stream.read(mib, mib + 1);
  await response.started;
  await setReaders([]);
  // The node already retired the object. The wrapper has not delivered updated yet.
  const cached = stream.read(0, 1);
  response.release();
  await Promise.all([next, cached].map(read => assert.rejects(read, /Access revoked/)));
  checkClosed(stream, "NotAllowedError", "Access revoked");
  assert.deepEqual(alice.paths("manifestGetVerified"), ["content.json"]);
  assert.deepEqual(alice.paths("fileReadRange"), [disk.path(alice.library.publicFolders(), item)]);
  assert.equal(stream.transfer.delivered, 1);
  notifyReader(alice.library, root);
  checkClosed(stream, "NotAllowedError", "Access revoked");
});

test("an ordinary range failure with an unchanged grant preserves the error and the reader", async () => {
  const { alice, stream } = await activeVideo();
  const response = holdReply(alice.library, "fileReadRange", new Error("Range unavailable"));
  const failed = assert.rejects(stream.read(mib, mib + 1), /Range unavailable/);
  await response.started;
  response.release();
  await failed;
  assert.deepEqual(alice.paths("manifestGetVerified"), ["content.json"]);
  assert.equal(stream.signal.aborted, false);
  assert.deepEqual(await stream.read(0, 1), Uint8Array.of(3));
  stream.close();
});

test("a failed preview still observes a later signed revocation without reopening the file", async () => {
  const { alice, item, stream, root, setReaders } = await activeVideo();
  const failure = holdReply(alice.library, "fileReadRange", new Error("Range unavailable"));
  const failed = assert.rejects(stream.read(mib, mib + 1), /Range unavailable/);
  await failure.started;
  failure.release();
  await failed;
  stream.close();
  const result = Promise.withResolvers();
  const stop = alice.library.watchFailedPreview(item, result.resolve);
  await setReaders([]);
  alice.library.siteChanged({ address, event: ["checking"], content: { modified: root.modified } });
  const reason = await result.promise;
  assert.equal(reason.name, "NotAllowedError");
  assert.equal(reason.message, "Access revoked");
  assert.throws(() => alice.library.openReader(item), /Access revoked/);
  assert.equal(alice.paths("fileReadRange").length, 1);
  stop();
});

test("closing a failed preview cancels pending and future access checks", async () => {
  const { alice, item, stream, root, setReaders } = await activeVideo();
  stream.close();
  await setReaders([]);
  const check = holdReply(alice.library, "manifestGetVerified");
  const stop = alice.library.watchFailedPreview(item, () => assert.fail("closed dialog was updated"));
  await check.started;
  stop();
  check.release();
  notifyReader(alice.library, root);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(alice.paths("manifestGetVerified").length, 1);
});

test("a missing range cannot mask a pending revocation on a Lockr opened by alias", async () => {
  const { alice, root, setReaders, stream } = await activeVideo();
  const response = holdReply(alice.library, "fileReadRange", new Error("Range unavailable"));
  const blocked = assert.rejects(stream.read(mib, mib + 1), /Access revoked/);
  await response.started;
  await setReaders([]);
  const check = holdReply(alice.library, "manifestGetVerified");
  alice.library.siteChanged({ address: "alias.epix", event: ["updated", true],
    content: { address, modified: root.modified } });
  await check.started;
  response.release();
  await new Promise(resolve => setImmediate(resolve));
  check.release();
  await blocked;
  checkClosed(stream, "NotAllowedError", "Access revoked");
});

test("idle sync checks and repeated progress for the same revision do not fetch folder indexes", async () => {
  const { alice, root, library, stream, photos } = await activeVideo();
  const idle = { address, event: ["updated", true], update_applied: false };
  alice.library.siteChanged({ ...idle, content: { modified: root.modified } });
  assert.deepEqual(await stream.read(0, 1), Uint8Array.of(3));
  assert.deepEqual(alice.paths("manifestGetVerified"), []);
  await library.upload(note, null, noop, { folder: photos });
  const content = { modified: root.modified };
  alice.library.siteChanged({ address, content });
  assert.deepEqual(await stream.read(0, 1), Uint8Array.of(3));
  assert.equal(alice.paths("manifestGetVerified").length, 1);
  alice.calls.length = 0;
  alice.library.siteChanged({ address, content });
  alice.library.siteChanged({ ...idle, content });
  assert.deepEqual(await stream.read(0, 1), Uint8Array.of(3));
  assert.deepEqual(alice.paths("fileNeed"), []);
  stream.close();
});

test("a newer signed change supersedes a pending access check before releasing cached bytes", async () => {
  const { alice, library, photos, root, setReaders, stream } = await activeVideo();
  await library.upload(note, null, noop, { folder: photos });
  const first = holdReply(alice.library, "manifestGetVerified");
  notifyReader(alice.library, root);
  await first.started;
  const blocked = assert.rejects(stream.read(0, 1));
  await setReaders([]);
  notifyReader(alice.library, root);
  first.release();
  await blocked;
  checkClosed(stream, "NotAllowedError", "Access revoked");
  assert.ok(alice.paths("manifestGetVerified").length >= 2);
  assert.deepEqual(alice.paths("fileReadRange"), []);
});

test("a stale file dialog checks access on reopen even if there was no reader at update time", async () => {
  const { alice, item, root, setReaders, stream } = await activeVideo();
  stream.close();
  await setReaders([]);
  notifyReader(alice.library, root);
  await assert.rejects(async () => alice.library.openReader(item).read(0, 1), /Access revoked/);
  assert.deepEqual(alice.paths("fileReadRange"), []);
});

test("unrelated updates and grants keep playback running, rotation distinguishes retained and revoked readers", async () => {
  const { alice, bob, item, library, photos, root, setReaders, stream } = await activeVideo();
  const catalog = alice.library.catalog;
  const otherAddress = require("./lockrs.cjs").hybrid;
  alice.library.siteChanged({ address: otherAddress, event: ["updated", true] });
  assert.deepEqual(await stream.read(0, 1), Uint8Array.of(3));
  assert.deepEqual(alice.paths("manifestGetVerified"), []);

  await library.upload(note, null, noop, { folder: photos });
  notifyReader(alice.library, root);
  assert.deepEqual(await stream.read(0, 1), Uint8Array.of(3));
  assert.equal(stream.signal.aborted, false);
  assert.equal(alice.library.catalog, catalog);
  assert.ok(!alice.paths("fileGet").includes(publicPage(photos)));

  await setReaders([reader, secondReader]);
  notifyReader(alice.library, root);
  assert.deepEqual(await stream.read(mib, mib + 1), Uint8Array.of(4));
  assert.equal(stream.signal.aborted, false);
  await bob.library.refresh();
  const other = bob.library.openReader(await bob.library.findFile(item.id));
  assert.deepEqual(await other.read(0, 1), Uint8Array.of(3));
  await setReaders([reader]);
  notifyReader(alice.library, root);
  notifyReader(bob.library, root);
  await assert.rejects(stream.read(0, 1));
  await assert.rejects(other.read(0, 1));
  checkClosed(stream, "InvalidStateError", "File changed");
  checkClosed(other, "NotAllowedError", "Access revoked");
  await alice.library.refresh();
  const fresh = alice.library.openReader(await alice.library.findFile(item.id));
  assert.deepEqual(await fresh.read(0, 1), Uint8Array.of(3));
  fresh.close();
});

test("an unlocked password reader survives unrelated edits and stops on a signed link reset", async () => {
  const { node, library, original, file, share, password, root } = await passwordFixture(note);
  const { visitor, entry } = await Library.passwordGuest(node.cmd, file);
  await visitor.unlockPasswordFile(share, password);
  const stream = visitor.openReader(entry);
  const first = await stream.read(0, 1);
  await library.save({ ...library.catalog, comments: !library.catalog.comments });
  notifyReader(visitor, root);
  assert.deepEqual(await stream.read(0, 1), first);
  await library.applyAccess(library.previewLinkReset(original));
  notifyReader(visitor, root);
  await assert.rejects(stream.read(0, 1));
  checkClosed(stream, "NotAllowedError", "Access revoked");
  await assert.rejects(async () => visitor.openReader(entry).read(0, 1));
  assert.ok(!JSON.stringify(node.requests).includes(password));
  assert.ok(!JSON.stringify(node.requests).includes(share));
});

test("a lost installation reply resumes the completed upload without retransmitting bytes", async () => {
  const { library, client, uploads, photos } = await fixture(true);
  const cmd = library.cmd;
  library.cmd = async (action, params) => {
    const result = await cmd(action, params);
    if (action === "fileUpload" && params.action === "finish") throw new Error("Disconnected");
    return result;
  };
  await assert.rejects(library.upload(note, null, noop, { folder: photos }), /Disconnected/);
  assert.equal(library.catalog.files.length, 0);
  assert.equal(uploads.sessions.size, 1);
  const { library: reopened } = await client(owner);
  await assert.rejects(reopened.upload(note, null, noop, { folder: photos, restart: true }), /already finished/);
  assert.equal(uploads.sessions.size, 1);
  uploads.events.length = 0;
  await reopened.upload(note, null, noop, { folder: photos });
  assert.deepEqual(uploads.events.map(event => event.action), ["begin", "read", "finish", "cancel"]);
  assert.equal(reopened.catalog.files.length, 1);
  assert.equal(uploads.sessions.size, 0);
});

test("explicit restart discards damaged encrypted staging and starts a fresh session", async () => {
  const { library, uploads, client } = await fixture(true);
  await announceKeys(library);
  const folder = await privateFolder(library);
  const file = virtualVideo(1);
  const stop = new AbortController();
  await assert.rejects(library.upload(file, [], () => stop.abort(), { folder, signal: stop.signal }), { name: "AbortError" });
  const [staged] = uploads.sessions.values();
  assert.ok(staged.metadata && staged.offset);
  staged.body[16] ^= 1;
  await assert.rejects(library.upload(file, [], noop, { folder }));
  assert.equal(library.catalog.files.length, 0);
  const reopened = (await client(owner)).library;
  reopened.seed = library.seed;
  reopened.activeAuthor = owner;
  uploads.events.length = 0;
  await reopened.upload(file, [], noop, { folder, restart: true });
  assert.deepEqual(uploads.events.slice(0, 4).map(event => event.action), ["begin", "cancel", "begin", "append"]);
  const [entry] = reopened.catalog.files;
  assert.deepEqual(await reopened.openReader(entry).read(0, 1), Uint8Array.of(3));
  assert.equal(uploads.sessions.size, 0);
});

test("a change in encrypted recipients uses a separate upload session", async () => {
  const { library, client, uploads } = await fixture(true);
  const alice = (await client()).library;
  await announceKeys(alice, library);
  const folder = await privateFolder(library);
  const stop = new AbortController();
  const file = virtualVideo(1);
  const selected = library.contacts.find(person => person.author === reader);
  await assert.rejects(library.upload(file, [selected], () => stop.abort(), {
    folder, signal: stop.signal
  }), { name: "AbortError" });
  const [first] = uploads.events;
  uploads.events.length = 0;
  await library.upload(file, [], noop, { folder });
  assert.notEqual(uploads.events[0].token, first.token);
  assert.ok(!uploads.events.some(event => event.action === "read"));
  assert.throws(() => alice.details(library.catalog.files[0]), /not shared/);
});

test("large public and encrypted tail reads keep exact offsets and fetch only one record", async () => {
  const { library, photos } = await fixture(true);
  await announceKeys(library);
  const size = 5 * (2 ** 40) + 7;
  const tail = Uint8Array.of(1, 2, 3, 4, 5, 6, 7);
  for (const encrypted of [false, true]) {
    const entry = { id: Access.id(), created: 1, size, layout: encrypted ? 4 : 3, sha512: "a".repeat(64) };
    const details = { name: "Movie.mp4", type: "video/mp4" };
    let bytes = tail;
    if (encrypted) {
      const { key, envelope } = cipher.sealV2({ hub: address, author: owner, id: entry.id, size },
        [{ author: owner, key: cipher.publicKey(library.seed) }]);
      entry.envelope = envelope;
      const metadata = new TextEncoder().encode(JSON.stringify(details));
      entry.sealed = Buffer.from(cipher.encrypt(envelope, key, -1, metadata)).toString("base64");
      bytes = cipher.encrypt(envelope, key, (size - tail.length) / mib, tail);
      key.fill(0);
    } else Object.assign(entry, { ...details, folder: photos });
    const catalog = { ...library.catalog, protected: true, files: [entry] };
    library.catalog = require("../library.js").parseCatalog(JSON.stringify(catalog), address);
    const stored = size + (encrypted ? Math.ceil(size / mib) * cipher.OVERHEAD : 0);
    const calls = [];
    library.cmd = async (command, params) => {
      if (command === "fileNeed") return "ok";
      if (command === "optionalFileInfo") return { size: stored, sha512: entry.sha512 };
      assert.equal(command, "fileReadRange");
      calls.push([params.offset, params.length]);
      return Buffer.from(bytes).toString("base64");
    };
    const stream = library.openReader(library.catalog.files[0]);
    assert.deepEqual(await stream.read(size - tail.length, size), tail);
    assert.deepEqual(calls, [[stored - bytes.length, bytes.length]]);
    stream.close();
  }
});

test("resumable uploads keep unknown public types inside passive objects", async () => {
  const { library, client, photos, files } = await fixture(true);
  const file = new File(["test"], "draft.html", { type: "text/html" });
  await library.upload(file, null, noop, { folder: photos });
  const [entry] = library.catalog.files;
  assert.equal(entry.layout, 4);
  assert.equal(entry.type, "application/octet-stream");
  const path = disk.path(library.publicFolders(), entry);
  assert.match(path, /^data\/public\/objects\/[0-9a-f]{2}\/[0-9a-f]{32}\.bin$/);
  assert.ok(files.has(path));
  assert.ok(![...files.keys()].some(p => p.endsWith(".html")));
  const { library: visitor } = await client();
  const stream = visitor.openReader(await visitor.findFile(entry.id));
  assert.equal(new TextDecoder().decode(await stream.read(0, 4)), "test");
  stream.close();
});

const makePicture = require("./thumbnail-fixture.cjs");
const pictures = require("../thumbnail-store.js");

test("thumbnails are opt-in, independently signed and read without the video", async () => {
  const { library, client, photos, files } = await fixture(true);
  await library.upload(virtualVideo(0), null, noop, {folder: photos});
  const [video] = library.catalog.files;
  assert.equal(video.thumbnail, undefined);
  await assert.rejects(library.readThumbnail(video), /no thumbnail/);
  await library.setThumbnail(video, makePicture());
  const [entry] = library.catalog.files;
  const path = pictures.path(entry.thumbnail);
  assert.equal(entry.id, video.id);
  assert.deepEqual(declaration(files.get(path)), {sha512: entry.thumbnail.sha512, size: entry.thumbnail.size});
  const visitor = await client();
  const item = await visitor.library.findFile(entry.id);
  assert.deepEqual(visitor.paths("fileReadRange"), []);
  assert.deepEqual(await visitor.library.readThumbnail(item), makePicture());
  assert.deepEqual(visitor.paths("fileReadRange"), [path]);
  await assert.rejects(visitor.library.setThumbnail(item, null), /owner/);
  files.get(path)[4] ^= 1;
  await assert.rejects(visitor.library.readThumbnail(item));
  assert.deepEqual(await visitor.library.openReader(item).read(0, 2), Uint8Array.of(3, 3));
  await library.setThumbnail(entry, makePicture());
  assert.ok(!files.has(path));
  const [updated] = library.catalog.files;
  assert.notEqual(updated.thumbnail.id, entry.thumbnail.id);
  await library.setThumbnail(updated, null);
  assert.ok(!files.has(pictures.path(updated.thumbnail)));
  assert.equal(library.catalog.files[0].thumbnail, undefined);
  assert.deepEqual(await library.openReader(library.catalog.files[0]).read(0, 2), Uint8Array.of(3, 3));
});

test("an invalid optional thumbnail cannot block publishing the original or become a file path", async () => {
  const { library, photos, files } = await fixture(true);
  await library.upload(virtualVideo(0), null, noop, {folder: photos, thumbnail: Uint8Array.of(1,2,3)});
  const [entry] = library.catalog.files;
  assert.equal(entry.thumbnail, undefined);
  const count = files.size;
  await assert.rejects(library.setThumbnail(entry, new Uint8Array(48 * 1024 + 1)), /thumbnail/);
  assert.equal(files.size, count);
  const good = {id: Access.id(), ...declaration(makePicture())};
  for (const bad of [{id:"../video"}, {id:entry.id}, {size:49153}, {sha512:"x"}, {path:"user.json"}]) {
    const modified = {...entry, thumbnail: {...good, ...bad}};
    await assert.rejects(library.save({...library.catalog, files:[modified]}));
  }
});

test("group access, public to private conversion and revocation follow the same thumbnail as the file", async () => {
  const {library, client, photos, files, uploads} = await fixture(true);
  const alice = await client();
  await announceKeys(alice.library, library);
  const secret = await privateFolder(library);
  await library.upload(virtualVideo(0), null, noop, {folder:photos, thumbnail:makePicture()});
  const [initial] = library.catalog.files;
  assert.deepEqual(await library.readThumbnail(initial), makePicture());
  const policy = library.policy();
  const group = Access.id();
  policy.groups.push({id:group, name:"Artists", members:[]});
  policy.folders[0].groups = [group];
  policy.files.push({id:initial.id, folder:secret, groups:[], people:[]});
  await library.applyAccess(library.previewAccess(policy));
  const [hidden] = library.catalog.files;
  assert.ok(!files.has(pictures.path(initial.thumbnail)));
  assert.ok(!JSON.stringify(hidden).includes("thumbnail"));
  const old = library.details(hidden).thumbnail;
  assert.equal(hidden.auxiliary, old.id);
  assert.ok(!files.get(pictures.path(old)).includes(Buffer.from(makePicture())));
  assert.equal(old.size, makePicture().length + cipher.OVERHEAD);
  const grant = library.policy();
  grant.groups[0].members = [reader];
  uploads.events.length = 0;
  await library.applyAccess(library.previewAccess(grant));
  assert.deepEqual(uploads.events, []);
  await alice.library.refresh();
  const shared = await alice.library.findFile(initial.id);
  assert.deepEqual(await alice.library.readThumbnail(shared), makePicture());
  const revoke = library.policy();
  revoke.groups[0].members = [];
  await library.applyAccess(library.previewAccess(revoke));
  const [current] = library.catalog.files;
  const fresh = library.details(current).thumbnail;
  assert.notEqual(fresh.id, old.id);
  assert.notEqual(fresh.sha512, old.sha512);
  assert.ok(!files.has(pictures.path(old)));
  assert.deepEqual(await library.readThumbnail(current), makePicture());
  await alice.library.refresh();
  const restricted = await alice.library.findFile(initial.id);
  alice.calls.length = 0;
  await assert.rejects(alice.library.readThumbnail(restricted), /not shared|changed/);
  assert.deepEqual(alice.paths("fileReadRange"), []);
  library.lock();
  await library.save({...library.catalog, files:[]}, current);
  assert.ok(!files.has(pictures.path(fresh)));
});

test("private thumbnails work with password links only after unlock and close on key reset", async () => {
  const {library, files} = await fixture(true);
  await announceKeys(library);
  const destination = await privateFolder(library);
  await library.upload(virtualVideo(0), [], noop, {folder:destination, thumbnail:makePicture()});
  const [entry] = library.catalog.files;
  const before = library.details(entry).thumbnail;
  const password = cipher.newSharePassword();
  const {share} = require("../library.js").parseLink(await library.createPasswordLink(entry, password));
  const node = guestNode(library.cmd);
  const guest = await Library.passwordGuest(node.cmd, entry.id);
  await assert.rejects(guest.visitor.readThumbnail(guest.entry), /password/);
  assert.deepEqual(node.paths("fileReadRange"), []);
  const info = await guest.visitor.unlockPasswordFile(share, password);
  assert.deepEqual(info.thumbnail, before);
  assert.deepEqual(await guest.visitor.readThumbnail(guest.entry), makePicture());
  assert.deepEqual(node.paths("fileReadRange"), [pictures.path(before)]);
  guest.visitor.lock();
  await assert.rejects(guest.visitor.readThumbnail(guest.entry), /password/);
  await library.applyAccess(library.previewLinkReset(entry));
  assert.ok(!files.has(pictures.path(before)));
  const after = await Library.passwordGuest(node.cmd, entry.id);
  await assert.rejects(after.visitor.unlockPasswordFile(share, password), /outdated link/);
  const [rotated] = library.catalog.files;
  assert.deepEqual(await library.readThumbnail(rotated), makePicture());
  await library.setThumbnail(rotated, null);
  assert.equal(library.details(library.catalog.files[0]).thumbnail, undefined);
});

test("losing the thumbnail installation reply leaves only the requested original", async () => {
  const {library, photos, files, uploads} = await fixture(true);
  const command = library.cmd;
  let lost;
  library.cmd = async (name, args) => {
    const result = await command(name, args);
    if (name === "fileUpload" && args.action === "finish" && args.inner_path.startsWith("data/public/objects/")) {
      lost = args.inner_path;
      throw new Error("Lost reply");
    }
    return result;
  };
  await library.upload(virtualVideo(0), null, noop, {folder:photos, thumbnail:makePicture()});
  const [entry] = library.catalog.files;
  assert.ok(lost);
  assert.ok(!files.has(lost));
  assert.ok(!entry.thumbnail);
  assert.equal(uploads.sessions.size, 0);
  assert.deepEqual(await library.openReader(entry).read(0, 1), Uint8Array.of(3));
});

test("a corrupt optional poster cannot prevent key rotation or break older encrypted row readers", async () => {
  const {library, files, client} = await fixture(true);
  await announceKeys(library);
  const folder = await privateFolder(library);
  await library.upload(virtualVideo(0), [], noop, {folder, thumbnail:makePicture()});
  const [entry] = library.catalog.files;
  const raw = JSON.parse(files.get(page(tokenFor(folder, "encrypted"))));
  const [stored] = raw.files;
  assert.equal(raw.auxiliary[stored.id], entry.auxiliary);
  assert.deepEqual(Object.keys(stored).sort(), ["created","envelope","id","layout","object","sealed","sha512","size"]);
  const {library: reopened} = await client(owner);
  reopened.seed = library.seed;
  reopened.activeAuthor = owner;
  const [first] = reopened.catalog.files;
  assert.deepEqual(await reopened.readThumbnail(first), makePicture());
  const path = pictures.path(reopened.details(first).thumbnail);
  files.get(path)[0] ^= 1;
  await assert.rejects(reopened.readThumbnail(first));
  await reopened.applyAccess(reopened.previewLinkReset(first));
  const [rotated] = reopened.catalog.files;
  assert.notEqual(rotated.object, entry.object);
  assert.equal(reopened.details(rotated).thumbnail, undefined);
  assert.ok(!files.has(path));
  assert.deepEqual(await reopened.openReader(rotated).read(0, 1), Uint8Array.of(3));
});

test("locking a private file while fetching a thumbnail discards the result", async () => {
  const {library} = await fixture(true);
  await announceKeys(library);
  const folder = await privateFolder(library);
  await library.upload(virtualVideo(0), [], noop, {folder, thumbnail:makePicture()});
  const [entry] = library.catalog.files;
  const command = library.cmd;
  library.cmd = async (name, args) => {
    const result = await command(name, args);
    if (name === "fileReadRange") library.lock();
    return result;
  };
  await assert.rejects(library.readThumbnail(entry), /xID changed/);
});

const playback = require("../playback.js");
const sampleCaptions = "WEBVTT\n\n00:00.000 --> 00:01.000\nHello!\n";

async function videoFolder(subtitles = sampleCaptions) {
  const env = await fixture(true);
  const { library, photos } = env;
  const folder = { folder: photos };
  await library.upload(virtualVideo(0), null, noop, folder);
  await library.upload({ ...virtualVideo(0, 9), name: "low.mp4" }, null, noop, folder);
  await library.upload(new File([subtitles], "dialogue.vtt", { type: "text/vtt" }), null, noop, folder);
  const [caption, variant, video] = library.catalog.files;
  const tracks = {
    captions: [{ id: caption.id, sha512: caption.sha512, lang: "en", label: "English" }],
    sources: [{ id: variant.id, sha512: variant.sha512, label: "360p" }]
  };
  return { ...env, caption, variant, video, tracks };
}

test("a signed video uses one index page and fetches subtitles or another resolution only on selection", async () => {
  const { library, photos, client, paths, calls, files, video, caption, variant, tracks } = await videoFolder();
  calls.length = 0;
  await library.setPlayback(video, tracks);
  const captionPath = disk.path(library.publicFolders(), caption);
  assert.deepEqual(paths("fileReadRange"), [captionPath]);
  assert.deepEqual(paths("fileWrite"), [publicPage(photos), catalogPath]);
  assert.deepEqual(paths("siteSign"), ["content.json"]);
  const page = JSON.parse(files.get(publicPage(photos)));
  assert.deepEqual(page.files.find(file => file.id === video.id).playback, tracks);
  assert.equal(caption.layout, 4);
  const visitor = await client();
  visitor.calls.length = 0;
  const linked = await visitor.library.findFile(video.id);
  const { captions, sources } = playback.choices(visitor.library, linked, file => visitor.library.openReader(file));
  assert.deepEqual(visitor.paths("fileNeed"), [lookup(video.id), publicPage(photos)]);
  assert.deepEqual(visitor.paths("fileReadRange"), []);
  assert.equal(captions[0].lang, "en");
  assert.equal(sources[0].label, "360p");
  const pending = new AbortController();
  pending.abort();
  await assert.rejects(captions[0].read(pending.signal), { name: "AbortError" });
  assert.deepEqual(visitor.paths("fileReadRange"), []);
  assert.equal(new TextDecoder().decode(await captions[0].read()), sampleCaptions);
  const stream = sources[0].open();
  assert.deepEqual(await stream.read(0, 3), Uint8Array.of(9, 9, 9));
  stream.close();
  assert.deepEqual(visitor.paths("fileReadRange"), [captionPath, disk.path(library.publicFolders(), variant)]);
  await assert.rejects(visitor.library.setPlayback(linked, tracks), /owner/);
  await assert.rejects(library.setPlayback(video, tracks), /listing changed/);
  const current = await library.findFile(video.id);
  await library.setPlayback(current, { captions: [], sources: [] });
  assert.ok(!Object.hasOwn(await library.findFile(video.id), "playback"));
  assert.ok(files.has(captionPath));
});

test("saving playback options rejects invalid subtitles and stale public references before writing", async () => {
  const { library, calls, paths, video, tracks } = await videoFolder("WEBVTT\n\nNot a cue");
  calls.length = 0;
  await assert.rejects(library.setPlayback(video, tracks), /WebVTT/);
  const changed = structuredClone(tracks);
  changed.sources[0].sha512 = "f".repeat(64);
  await assert.rejects(library.setPlayback(video, changed), /changed/);
  assert.deepEqual(paths("fileWrite"), []);
  assert.deepEqual(paths("siteSign"), []);
  assert.ok(library.catalog.files.includes(video));
});

test("public file moves retain playback links only if the associated files move together", async () => {
  const { library, video, caption, variant, archives, tracks } = await videoFolder();
  await library.setPlayback(video, tracks);
  const files = library.catalog.files.map(file => file.id === caption.id ? file : { ...file, folder: archives });
  await library.save({ ...library.catalog, files });
  const updated = await library.findFile(video.id);
  assert.deepEqual(updated.playback, { captions: [], sources: tracks.sources });
  const removed = await library.findFile(variant.id);
  await library.save({ ...library.catalog, files: library.catalog.files.filter(file => file !== removed) }, removed);
  assert.ok(!Object.hasOwn(await library.findFile(video.id), "playback"));
  assert.equal((await library.findFile(caption.id)).name, caption.name);
});

test("encrypting a source or the main video removes all newly private playback references", async () => {
  const { library, photos, video, caption, variant, files, tracks } = await videoFolder();
  await library.setPlayback(video, tracks);
  await announceKeys(library);
  const folder = await privateFolder(library);
  for (const file of [variant, video]) {
    const policy = library.policy();
    policy.files.push({ id: file.id, folder, groups: [], people: [] });
    await library.applyAccess(library.previewAccess(policy));
    const encrypted = await library.findFile(file.id);
    assert.ok(encrypted.envelope);
    assert.ok(!Object.hasOwn(encrypted, "playback"));
    const visible = files.get(publicPage(photos)).toString();
    assert.ok(!visible.includes(file.id));
    assert.ok(!visible.includes(file.sha512));
    if (file === variant) assert.deepEqual((await library.findFile(video.id)).playback, { captions: tracks.captions, sources: [] });
    await assert.rejects(library.setPlayback(encrypted, tracks), /public video/);
  }
  assert.equal((await library.findFile(caption.id)).name, caption.name);
});

test("large private policies stay optional across group edits, rollback, reopening and removal", async () => {
  const { library, client, files, paths, calls } = await fixture();
  const alice = (await client()).library;
  await announceKeys(alice, library);
  const team = Access.id();
  const policy = library.policy();
  policy.groups.push({ id: team, name: "Reviewers", members: [reader] });
  for (let i = 0; i < 5100; i++) {
    policy.folders.push({ ...folder("Confidential folder " + i), groups: i ? [] : [team], people: [] });
  }
  await library.applyAccess(library.previewAccess(policy));
  const privatePaths = paths("fileWrite").filter(path => path.startsWith("data/folders/"));
  assert.ok(privatePaths.length > 1);
  const visible = policy.folders[0];
  await library.upload(note, [], noop, { folder: visible.id });
  const [entry] = library.catalog.files;
  const visitor = await client();
  visitor.library.seed = alice.seed;
  visitor.library.activeAuthor = reader;
  await visitor.library.refresh();
  await visitor.library.loadGroups();
  await visitor.library.loadFolder(visible.id, "encrypted");
  assert.equal(visitor.library.details(visitor.library.catalog.files[0]).name, note.name);
  for (const path of visitor.paths("fileGet")) {
    assert.ok(path !== "data/permissions/owner.json" && !privatePaths.includes(path));
  }
  const before = new Map(files);
  const proposed = library.policy();
  proposed.groups[0].name = "Edited team";
  const original = library.cmd;
  library.cmd = async (cmd, params) => {
    if (cmd === "fileWrite" && params[0] === catalogPath) return "error";
    return original(cmd, params);
  };
  await assert.rejects(library.applyAccess(library.previewAccess(proposed)), /Catalog write failed/);
  assert.deepEqual(files, before);
  library.cmd = original;
  calls.length = 0;
  await library.applyAccess(library.previewAccess(proposed));
  const reopened = (await client(owner)).library;
  reopened.seed = library.seed;
  reopened.activeAuthor = owner;
  const revoke = reopened.policy();
  assert.equal(revoke.groups[0].name, "Edited team");
  assert.equal(revoke.files[0].folder, visible.id);
  revoke.groups[0].members = [];
  revoke.folders.length = 1;
  await reopened.applyAccess(reopened.previewAccess(revoke));
  assert.equal(reopened.catalog.access.v, 1);
  assert.ok(privatePaths.every(path => !files.has(path)));
  assert.equal(reopened.catalog.files[0].id, entry.id);
  assert.throws(() => visitor.library.details(reopened.catalog.files[0]), /not shared/);
});

// Use the real catalog and crypto. Only the host directory calls are faked.
function explorer(node, encrypted = false) {
  const { library, files, photos } = node;
  const originals = encrypted ? new Map() : files;
  const prefix = encrypted ? "" : "data/public/Photos/";
  const command = library.cmd;
  const state = { exists: true, directory_id: "f".repeat(64), partial: false };
  const widths = [];
  library.cmd = async (name, params) => {
    if (name === "fileDelete" && params.only_if_missing) {
      assert(!files.has(params.inner_path));
      return "ok";
    }
    if (name !== "fileImport") return command(name, params);
    const { action, revision } = params;
    assert.equal(params.source, encrypted ? "inbox" : "public");
    assert.equal(params.inner_path, encrypted ? "imports/" + photos : prefix.slice(0, -1));
    if (action === "list") {
      const rows = [];
      for (const [path, data] of originals) {
        if (!path.startsWith(prefix) || path.endsWith("content.json")) continue;
        rows.push({ name: path.slice(prefix.length), size: data.length, revision: declaration(data).sha512,
          modified: 2, partial: state.partial });
      }
      const visible = state.exists ? rows : [];
      const offset = params.cursor ? Number.parseInt(params.cursor, 16) : 0;
      const end = offset + params.page_size;
      const next = end < visible.length ? end.toString(16).padStart(64, "0") : null;
      return { ...state, files: visible.slice(offset, end), manifest_modified: 1, total: visible.length, offset, next };
    }
    const data = originals.get(prefix + params.name);
    assert.equal(revision, declaration(data).sha512);
    if (action === "hash") return declaration(data);
    if (action === "consume") {
      assert(encrypted);
      assert.equal(params.directory_id, state.directory_id);
      assert.equal(params.sha512, declaration(data).sha512);
      assert.equal(params.stored_sha512, declaration(files.get(params.stored_path)).sha512);
      assert(originals.delete(params.name));
      return { consumed: true };
    }
    assert.equal(action, "read");
    assert(encrypted);
    widths.push(params.length);
    return data.subarray(params.offset, params.offset + params.length).toString("base64");
  };
  const { FolderImport } = require("../upload-queue.js");
  return { state, originals, widths, put: (name, data) => originals.set(prefix + name, Buffer.from(data)),
    drop: name => originals.delete(prefix + name),
    open: () => new FolderImport(library, photos, encrypted, encrypted && library.policy()) };
}

test("Explorer updates a public folder in place and never removes a file without approval", async () => {
  const node = await fixture(true);
  const { library, photos, client, files, uploads } = node;
  const diskView = explorer(node);
  diskView.put("one.txt", "one");
  diskView.put("two.txt", "two");
  const first = await diskView.open().scan();
  assert.equal(first.changes.length, 2);
  assert.equal(node.paths("siteSign").length, 0);
  diskView.put("one.txt", "new");
  await assert.rejects(library.importFolder(first, noop), /changed during review/);
  await library.importFolder(await diskView.open().scan(), noop);
  const [entry] = library.catalog.files;
  assert.equal(entry.folder, photos);
  assert.equal(entry.layout, 3);
  assert.equal(uploads.events.length, 0);
  const viewer = (await client()).library;
  assert.equal((await viewer.findFile(entry.id)).name, "one.txt");
  const watch = diskView.open();
  assert.deepEqual((await watch.scan()).changes, []);
  diskView.put("one.txt", "abc");
  diskView.drop("two.txt");
  const next = await watch.scan();
  assert.deepEqual(next.changes.map(item => item.kind), ["Modified", "Missing"]);
  await library.importFolder(next, noop, true);
  assert.equal(library.catalog.files.length, 1);
  assert.equal(library.catalog.files[0].id, entry.id);
  assert.equal(library.catalog.files[0].sha512, declaration(Buffer.from("abc")).sha512);
  diskView.drop("one.txt");
  const removal = await diskView.open().scan();
  await assert.rejects(library.importFolder(removal, noop), /Select changes/);
  diskView.put("one.txt", "restored");
  await assert.rejects(library.importFolder(removal, noop, true), /changed during review/);
  assert.equal(files.get("data/public/Photos/one.txt").toString(), "restored");
  diskView.state.partial = true;
  assert.deepEqual((await diskView.open().scan()).changes, []);
  diskView.state.exists = false;
  assert.equal(await diskView.open().scan(), null);
});

test("private Explorer imports stream chunks, inherit group grants and remember only their source directory", async () => {
  const node = await fixture(true);
  const { library, photos, client, files } = node;
  const visitor = (await client()).library;
  await announceKeys(visitor, library);
  const team = Access.id();
  const policy = library.policy();
  policy.groups.push({ id: team, name: "Editors", members: [reader] });
  policy.folders.push({ ...folder("Private"), id: photos, groups: [team], people: [] });
  await library.applyAccess(library.previewAccess(policy));
  const source = explorer(node, true);
  const file = "Only here.txt";
  const secret = "private document body";
  const data = Buffer.concat([Buffer.alloc(1048576, 97), Buffer.from(secret)]);
  source.put(file, data);
  const progress = [];
  await library.importFolder(await source.open().scan(), (done, total, phase) => progress.push(phase));
  const [entry] = library.catalog.files;
  assert.equal(entry.layout, 4);
  assert.equal(entry.envelope.boxes.length, 2);
  assert.deepEqual(source.widths, [1048576, secret.length]);
  assert(progress.includes("encrypting"));
  assert(progress.includes("verifying"));
  assert(progress.includes("publishing"));
  assert(progress.includes("consuming"));
  assert.equal(source.originals.size, 0);
  assert.deepEqual((await source.open().scan()).changes, []);
  for (const raw of files.values()) {
    assert(!raw.includes(secret));
    assert(!raw.includes(file));
  }
  await visitor.refresh();
  const shared = await visitor.findFile(entry.id);
  assert.ok(Buffer.from(await (await visitor.download(shared, noop)).arrayBuffer()).equals(data));
  const oldPath = disk.path(null, entry);
  source.put(file, "replacement");
  const changes = await source.open().scan();
  assert.equal(changes.changes[0].kind, "Modified");
  await library.importFolder(changes, noop);
  assert.equal(library.catalog.files[0].id, entry.id);
  assert.equal(files.has(oldPath), false);
  await visitor.refresh();
  assert.equal(await (await visitor.download(await visitor.findFile(entry.id), noop)).text(), "replacement");
  assert.equal(source.originals.size, 0);
  assert.deepEqual((await source.open().scan()).changes, []);
  source.state.directory_id = "e".repeat(64);
  assert.deepEqual((await source.open().scan()).changes, []);
  source.state.directory_id = "f".repeat(64);
  await library.refresh();
  assert.deepEqual((await source.open().scan()).changes, []);
  assert.equal(library.catalog.files.length, 1);
  assert.equal(library.policy().files.length, 1);
});

test("a normal upload cannot silently publish other files dropped in Explorer", async () => {
  const node = await fixture(true);
  const { library, photos } = node;
  const diskView = explorer(node);
  const command = library.cmd;
  library.cmd = (name, params) => name === "serverInfo"
    ? Promise.resolve({ file_import: true, file_upload: true }) : command(name, params);
  diskView.put("review.txt", "not approved");
  const overview = require("../upload-queue.js").FolderImport.overview(library);
  const { watch } = overview.find(({ watch }) => watch.folder === photos);
  assert.equal((await watch.scan()).changes[0].name, "review.txt");
  await assert.rejects(library.upload(note, null, noop, { folder: photos }), /Review local changes/);
  assert.equal(node.paths("siteSign").length, 0);
  await library.importFolder(await watch.scan(), noop);
  await library.upload(note, null, noop, { folder: photos });
  assert.equal(library.catalog.files.length, 2);
});

test("a late Explorer addition cannot enter a pinned folder page", async () => {
  const node = await fixture(true);
  const { library, photos } = node;
  const diskView = explorer(node);
  const command = library.cmd;
  library.cmd = (name, params) => {
    if (name === "siteSign" && params.inner_path.endsWith("/Photos/content.json")) {
      diskView.put("late.txt", "not reviewed");
    }
    return command(name, params);
  };
  await assert.rejects(library.upload(note, null, noop, { folder: photos }), /Review local changes/);
  assert.equal(node.paths("sitePublish").length, 0);
});

test("a new Lockr cannot sign loose Explorer files as required root files", () => {
  const source = require("node:fs");
  for (const file of ["content.json", "content.json-default"]) {
    const root = JSON.parse(source.readFileSync(require("node:path").join(__dirname, "..", file)));
    const ignore = new RegExp(root.ignore);
    assert.match("data/public/Empty/copied.txt", ignore);
    assert.match("data/staging/part.bin", ignore);
    assert.doesNotMatch("data/catalog.json", ignore);
  }
});

async function inboxFixture() {
  const node = await fixture(true);
  const { library, photos } = node;
  await announceKeys(library);
  const policy = library.policy();
  policy.folders.push({ ...folder("Private"), id: photos, groups: [], people: [] });
  await library.applyAccess(library.previewAccess(policy));
  const source = explorer(node, true);
  source.put("original.txt", "private content");
  const run = async () => library.importFolder(await source.open().scan(), noop);
  return { ...node, source, run, command: library.cmd };
}

test("encrypted Explorer cleanup requires the exact peer receipt and can retry after refresh", async () => {
  const { library, source, run, command, uploads } = await inboxFixture();
  const attempts = [
    null, "ok", { published: false, peers: 0 }, { published: true, peers: 0 },
    { published: true, peers: 1, sha512: "0".repeat(64) }
  ];
  let cleanups = 0;
  library.cmd = async (name, params) => {
    if (name === "sitePublish") {
      assert.equal(params.publish_receipt, true);
      assert.equal(params.sign, false);
      assert(source.originals.has("original.txt"));
      if (attempts.length) {
        const receipt = attempts.shift();
        if (receipt === null) throw new Error("Offline");
        return receipt;
      }
    }
    if (name === "fileImport" && params.action === "consume") cleanups++;
    return command(name, params);
  };
  await assert.rejects(run(), /unconfirmed/);
  const [entry] = library.catalog.files;
  const writes = uploads.events.length;
  await library.refresh();
  while (attempts.length) {
    assert.equal((await source.open().scan()).changes[0].kind, "Retry");
    await assert.rejects(run(), /unconfirmed/);
    assert.equal(cleanups, 0);
  }
  await run();
  assert.equal(cleanups, 1);
  assert.equal(source.originals.size, 0);
  assert.equal(uploads.events.length, writes);
  assert.deepEqual(library.catalog.files, [entry]);
  assert.equal((await source.open().scan()).changes.length, 0);
});

async function queuedInbox() {
  const { library, source, run, command } = await inboxFixture();
  let receipt;
  const calls = [];
  library.cmd = async (name, params) => {
    calls.push(name);
    if (name === "sitePublish") {
      const { sha512 } = await command(name, params);
      receipt = { sha512, queued: true, published: false, peers: 0 };
      return receipt;
    }
    if (name === "sitePublishStatus") {
      assert.deepEqual(params, { inner_path: "content.json", sha512: receipt.sha512 });
      return receipt;
    }
    return command(name, params);
  };
  assert.match(await run(), /automatically/);
  return { library, source, calls, confirm() {
    receipt = { ...receipt, queued: false, published: true, peers: 1 };
  } };
}

test("a pending inbox receipt stays quiet until new files need approval", async () => {
  const { source } = await queuedInbox();
  const watch = source.open();
  assert.deepEqual((await watch.preview(true)).changes, []);
  source.put("second.txt", "more private content");
  const preview = await watch.preview(true);
  assert.deepEqual(preview.changes.map(item => item.kind).sort(), ["New", "Retry"]);
  assert.deepEqual((await preview.prepare()).changes, preview.changes);
});

test("a delayed receipt finishes cleanup in the same unlocked session without another publish", async () => {
  const { library, source, calls, confirm } = await queuedInbox();
  assert.equal(library.waitingInbox, source.open().path);
  assert.equal(await library.checkInboxPublication(), undefined);
  assert.equal(source.originals.size, 1);
  confirm();
  const messages = await Promise.all([library.checkInboxPublication(), library.checkInboxPublication()]);
  assert.match(messages[0], /removed/);
  assert.equal(source.originals.size, 0);
  assert.equal(library.waitingInbox, undefined);
  assert.equal(calls.filter(name => name === "sitePublish").length, 1);
  assert.equal(calls.filter(name => name === "sitePublishStatus").length, 2);
  assert.equal((await source.open().scan()).changes.length, 0);
});

test("a delayed receipt cannot delete an edited file or survive locking or a stale reply", async () => {
  for (const change of ["edit", "lock", "stale"]) {
    const { library, source, confirm } = await queuedInbox();
    confirm();
    if (change === "edit") source.put("original.txt", "changed content");
    if (change === "lock") {
      library.lock();
      assert.equal(await library.checkInboxPublication(), undefined);
    } else {
      if (change === "stale") {
        const cmd = library.cmd;
        library.cmd = (name, params) => name === "sitePublishStatus" ?
          { published: true, peers: 1, sha512: "0".repeat(64) } : cmd(name, params);
      }
      await assert.rejects(library.checkInboxPublication(), /inbox/);
    }
    assert.equal(source.originals.size, 1);
    assert.equal(library.waitingInbox, undefined);
  }
});

test("an unsigned, incomplete or undecryptable inbox import never deletes the input", async () => {
  for (const fail of ["fileUpload", "siteSign", "fileReadRange", "hash"]) {
    const { library, source, run, command } = await inboxFixture();
    const calls = [];
    library.cmd = async (name, params) => {
      const op = name === "fileImport" ? params.action : name;
      calls.push(op);
      if (op !== fail) return command(name, params);
      if (op === "fileReadRange") {
        assert.equal(params.local_only, true);
        const bytes = Buffer.from(await command(name, params), "base64");
        bytes[0] ^= 1;
        return bytes.toString("base64");
      }
      if (op === "hash") return { sha512: "1".repeat(64) };
      throw new Error("interrupted");
    };
    await assert.rejects(run());
    assert(calls.includes(fail));
    assert(!calls.includes("consume"));
    assert(!calls.includes("sitePublish"));
    assert.equal(source.originals.get("original.txt").toString(), "private content");
  }
});

test("a new local file at the reviewed name survives a successful publication", async () => {
  const { library, source, run, command } = await inboxFixture();
  library.cmd = async (name, params) => {
    const answer = await command(name, params);
    if (name === "sitePublish") source.put("original.txt", "changed content");
    return answer;
  };
  await assert.rejects(run(), /remaining originals/);
  assert.equal(source.originals.get("original.txt").toString(), "changed content");
  assert.equal((await source.open().scan()).changes[0].kind, "Modified");
});

test("a failed inbox cleanup is retryable and does not affect earlier persistent imports", async () => {
  const { library, source, run, command } = await inboxFixture();
  source.put("another.bin", "other file");
  library.cmd = async (name, params) => {
    if (name === "fileImport" && params.action === "consume" && params.name === "another.bin") {
      throw new Error("Read-only disk");
    }
    return command(name, params);
  };
  await assert.rejects(run(), /remaining originals/);
  assert.deepEqual([...source.originals.keys()], ["another.bin"]);
  const [retry] = (await source.open().scan()).changes;
  assert.equal(retry.kind, "Retry");
  assert.equal(retry.name, "another.bin");
  const previous = library.policy();
  for (const rule of previous.files) delete rule.source.consume;
  const { FolderImport } = require("../upload-queue.js");
  const legacy = await new FolderImport(library, source.open().folder, true, previous).scan();
  assert.deepEqual(legacy.changes.map(row => [row.kind, row.name]), [["Missing", "original.txt"]]);
  library.cmd = command;
  await run();
  assert.equal(source.originals.size, 0);
  assert.equal(library.catalog.files.length, 2);
});

test("a changed file during creator approval cancels the catalog write", async () => {
  const { library, photos, calls } = await fixture(true);
  await library.upload(note, null, noop, { folder: photos });
  const [entry] = library.catalog.files;
  const host = library.cmd;
  let signed = false;
  library.cmd = async (command, params) => {
    const result = await host(command, params);
    if (command === "wrapperCreatorSign") signed = true;
    if (signed && command === "optionalFileInfo") return { ...result, sha512: "ff".repeat(32) };
    return result;
  };
  calls.length = 0;
  await assert.rejects(library.setCreator(entry, "wallet"), /file changed/);
  assert.equal(signed, true);
  assert.ok(!calls.some(({ cmd }) => ["siteSign", "sitePublish", "fileWrite"].includes(cmd)));
  assert.equal(entry.creator, undefined);
});

for (const kind of ["xid", "wallet"]) {
  const expected = kind === "xid" ? "owner.epix" : account;

  test("a public upload publishes its verified " + kind + " creator in the first revision", async () => {
    const { client, photos, uploads } = await fixture(true);
    const { library, paths, calls } = await client(owner, kind === "xid");
    const phases = [];
    await library.upload(note, null, (_, __, phase) => phases.push(phase), { folder: photos, creator: kind });
    assert.deepEqual(phases, ["uploading", "signing", "finishing"]);
    assert.equal(paths("sitePublish").length, 1);
    assert.equal(paths("wrapperCreatorSign").length, 1);
    assert.equal(uploads.sessions.size, 0);
    const [entry] = library.catalog.files;
    const review = calls.find(call => call.cmd === "wrapperCreatorSign").subject;
    assert.equal(review.id, entry.id);
    assert.equal(review.source, address);
    assert.equal(entry.creator.kind, kind);
    const { library: visitor } = await client(reader, false);
    assert.equal(await visitor.verifyCreator(await visitor.findFile(entry.id)), expected);
  });

  test("an encrypted upload preserves inherited readers and hides the " + kind + " proof with the thumbnail", async () => {
    const { library, client, calls, files } = await fixture(true);
    const visitor = await client();
    await announceKeys(visitor.library, library);
    const secret = await privateFolder(library, [reader]);
    const movie = virtualVideo(0);
    await library.upload(movie, [], noop, { folder: secret, creator: kind, thumbnail: makePicture() });
    const [entry] = library.catalog.files;
    assert.equal(entry.creator, undefined);
    const proof = library.details(entry).creator;
    assert.equal(proof.kind, kind);
    const request = JSON.stringify(calls.find(call => call.cmd === "wrapperCreatorSign").subject);
    assert.ok(!request.includes(movie.name) && !request.includes(movie.type));
    for (const bytes of files.values()) {
      assert.ok(!bytes.includes(expected) && !bytes.includes(proof.signature));
    }
    await visitor.library.refresh();
    const shared = await visitor.library.findFile(entry.id);
    assert.equal(await visitor.library.verifyCreator(shared), expected);
    assert.deepEqual(await visitor.library.readThumbnail(shared), makePicture());
  });
}

test("cancelling or timing out a wallet approval leaves only resumable bytes until approval", async () => {
  const { library, photos, files, paths, uploads } = await fixture(true);
  const saved = files.get(catalogPath);
  const options = { folder: photos, creator: "wallet" };
  const host = library.cmd;
  for (const reason of ["cancelled", "Signing timed out. Start again."]) {
    library.cmd = async (name, args) => {
      if (name === "wrapperCreatorSign") throw new Error(reason);
      return host(name, args);
    };
    await assert.rejects(library.upload(note, null, noop, options), /wasn't published.*Retry/);
    assert.equal(uploads.sessions.size, 1);
    assert.ok(!uploads.events.some(event => event.action === "finish"));
    assert.deepEqual(paths("sitePublish"), []);
    assert.equal(files.get(catalogPath), saved);
    assert.equal(library.catalog.files.length, 0);
  }
  library.cmd = host;
  uploads.events.length = 0;
  await library.upload(note, null, noop, options);
  assert.deepEqual(uploads.events.map(event => event.action), ["begin", "read", "finish", "cancel"]);
  assert.equal(await library.verifyCreator(library.catalog.files[0]), account);
});

test("a resumed encrypted upload signs the original staged revision with a fresh approval", async () => {
  const { library, client, calls, uploads } = await fixture(true);
  await announceKeys(library);
  const options = { folder: await privateFolder(library), creator: "xid" };
  const host = library.cmd;
  library.cmd = (name, args) => name === "creatorVerify" ? false : host(name, args);
  await assert.rejects(library.upload(note, [], noop, options), /did not match/);
  const original = calls.find(call => call.cmd === "wrapperCreatorSign").subject;
  assert.equal(library.catalog.files.length, 0);
  const reopened = await client(owner);
  reopened.library.seed = library.seed;
  reopened.library.activeAuthor = owner;
  uploads.events.length = 0;
  await reopened.library.upload(note, [], noop, options);
  const second = reopened.calls.find(call => call.cmd === "wrapperCreatorSign").subject;
  assert.deepEqual(original, second);
  assert.deepEqual(uploads.events.map(event => event.action), ["begin", "read", "finish", "cancel"]);
  const [entry] = reopened.library.catalog.files;
  assert.equal(entry.creator, undefined);
  assert.equal(await reopened.library.verifyCreator(entry), "owner.epix");
});

test("upload approval fails closed on an identity switch without installing or publishing the file", async () => {
  const { library, photos, uploads, paths } = await fixture(true);
  const host = library.cmd;
  let approved = false;
  library.cmd = async (name, args) => {
    const reply = await host(name, args);
    if (name === "wrapperCreatorSign") approved = true;
    if (approved && name === "siteInfo") reply.auth_address = reader;
    return reply;
  };
  await assert.rejects(library.upload(note, null, noop, { folder: photos, creator: "xid" }), /changed/);
  assert.equal(approved, true);
  assert.ok(!uploads.events.some(event => event.action === "finish"));
  assert.deepEqual(paths("sitePublish"), []);
  assert.equal(library.catalog.files.length, 0);
});

test("unsupported creator selections never downgrade to unsigned uploads", async () => {
  const { library, paths, photos } = await fixture();
  await assert.rejects(library.upload(note, null, noop, { folder: photos, creator: "wallet" }), /Update EpixNet/);
  await assert.rejects(library.upload(note, null, noop, { folder: photos, creator: "unknown" }), /signing method/);
  assert.deepEqual(paths("fileWrite"), []);
  assert.deepEqual(paths("sitePublish"), []);
});

async function saleFixture(kind = "wallet") {
  const { library, client, files, root } = await fixture(true);
  await announceKeys(library);
  const folder = await privateFolder(library);
  await library.upload(note, [], noop, { folder, creator: kind });
  const [entry] = library.catalog.files;
  const { library: buyer } = await client();
  const item = await buyer.findFile(entry.id);
  buyer.seed = cipher.newSeed();
  buyer.activeAuthor = reader;
  buyer.directoryKey = { encryption_key: cipher.publicKey(cipher.newSeed()) };
  const purchases = [];
  const chain = {
    terms: { price: "1000000000000000001", single: kind === "wallet", payout: "" },
    grant: { granted: true, mode: "enable" },
    receipt: { hash: "0x" + "e".repeat(64) }
  };
  for (const peer of [library, buyer]) {
    const cmd = peer.cmd;
    peer.cmd = async (name, args) => {
      if (name === "evxRequest") return chain.grant;
      if (name === "wrapperPurchase") {
        purchases.push(args);
        return chain.receipt;
      }
      if (name === "purchaseInfo") {
        assert.equal(args.item, item.id);
        assert.equal(args.recipient, peer.directoryKey?.encryption_key);
        return structuredClone(chain.offer);
      }
      if (name === "creatorVerify" && chain.unlinked) return false;
      if (name === "ecdsaVerify") {
        const { subject, proof } = purchases[0];
        const payload = ["EpixNet creator proof v2", "Source: " + address, "Scope: epix-lockr-file-v1",
          "Item: " + item.id, "Revision SHA-256: " + subject.revision, "xID: owner.epix", "Signer: " + owner].join("\n");
        return args[0] === payload && args[1] === owner && args[2] === proof.signature;
      }
      if (name === "xidBoxOpen") {
        assert.equal(args.signer, reader);
        assert.equal(args.address, address);
        return args.boxes.map(value => value.context === "delivery" ? chain.value : null);
      }
      return cmd(name, args);
    };
  }
  async function sell() {
    assert.deepEqual(await library.createOffer(entry, chain.terms), chain.receipt);
    const { action, secret, ...offer } = purchases[0];
    assert.equal(action, "create");
    assert.equal(offer.digest, entry.sha512);
    assert.equal(secret, Buffer.from(library.fileKey(entry)).toString("base64"));
    chain.value = secret;
    chain.offer = { ...offer, id: "0x" + "7".repeat(64), seller: account, contract: "0x" + "d".repeat(40),
      paid: false, payout: account, closed: false, count: 0, delivery: null };
  }
  return { library, buyer, entry, item, chain, purchases, sell, files, root };
}

for (const kind of ["xid", "wallet"]) {
  test("paid " + kind + " file delivery opens only this signed revision for the current xID", async () => {
    const { library, buyer, entry, item, chain, purchases, sell, files } = await saleFixture(kind);
    await sell();
    assert.equal(chain.offer.single, kind === "wallet");
    assert.equal(chain.offer.price, chain.terms.price);
    const listing = JSON.stringify(chain.offer);
    assert.ok(!listing.includes(note.name) && !listing.includes(chain.value));
    await buyer.prepareKeys([item]);
    assert.throws(() => buyer.details(item), /not shared/);
    const offer = await buyer.saleInfo(item);
    assert.equal(offer.creator, kind === "xid" ? "owner.epix" : account);
    await buyer.buy(item, offer);
    assert.deepEqual(purchases[1], { action: "buy", item: item.id, id: offer.id,
      recipient: buyer.directoryKey.encryption_key });
    chain.offer.paid = true;
    const pending = await buyer.saleInfo(item);
    await assert.rejects(buyer.buy(item, pending), /paid/);
    await assert.rejects(buyer.redeem(item, pending), /Waiting/);
    const expected = await library.saleInfo(entry);
    await library.closeOffer(entry, expected);
    assert.deepEqual(purchases[2], { action: "close", item: item.id, id: offer.id });
    chain.offer.closed = true;
    chain.offer.delivery = { context: "delivery", box: "opaque" };
    const confirmed = await buyer.saleInfo(item);
    const details = await buyer.redeem(item, confirmed);
    assert.equal(details.name, note.name);
    assert.equal(await buyer.verifyCreator(item), offer.creator);
    const stream = buyer.openReader(item);
    assert.equal(new TextDecoder().decode(await stream.read(1, 5)), "est ");
    stream.close();
    for (const bytes of files.values()) assert.ok(!bytes.includes(chain.value));
    buyer.lock();
    assert.throws(() => buyer.details(item), /Unlock/);
    await assert.rejects(buyer.redeem(item, confirmed), /xID changed/);
  });
}

test("declined EVX and one-time approvals do not register sale secrets", async () => {
  const { library, entry, chain, purchases } = await saleFixture();
  for (const grant of [{ granted: true, mode: "once" }, { granted: false, mode: "enable" }]) {
    chain.grant = grant;
    await assert.rejects(library.createOffer(entry, chain.terms), /automatic delivery/);
  }
  assert.equal(purchases.length, 0);
});

test("invalid offer, receipt and session changes never authorize the buyer", async () => {
  const { buyer, item, chain, purchases, sell } = await saleFixture();
  await sell();
  const original = chain.offer;
  for (const patch of [{ digest: "f".repeat(64) }, { subject: { ...original.subject, id: Access.id() } },
    { proof: { ...original.proof, signature: "0x" + "e".repeat(130) } }, { seller: original.contract },
    { price: "0" }, { paid: "no" }]) {
    chain.offer = { ...original, ...patch };
    await assert.rejects(buyer.saleInfo(item));
  }
  chain.offer = { ...original, paid: true, delivery: { context: "delivery", box: "opaque" } };
  const delivered = await buyer.saleInfo(item);
  chain.value = Buffer.alloc(32, 1).toString("base64");
  await assert.rejects(buyer.redeem(item, delivered));
  assert.throws(() => buyer.details(item));
  chain.offer = original;
  const offer = await buyer.saleInfo(item);
  await assert.rejects(buyer.buy(item, { ...offer }), /Reopen/);
  buyer.lock();
  await assert.rejects(buyer.buy(item, offer));
  assert.equal(purchases.length, 1);
});

test("an unlinked seller cannot take a new sale but a signed paid receipt remains usable", async () => {
  const { buyer, item, chain, sell } = await saleFixture("xid");
  await sell();
  const open = await buyer.saleInfo(item);
  chain.unlinked = true;
  await assert.rejects(buyer.saleInfo(item), /did not match/);
  await assert.rejects(buyer.buy(item, open), /did not match/);
  chain.offer.paid = true;
  chain.offer.delivery = { context: "delivery", box: "opaque" };
  const receipt = await buyer.saleInfo(item);
  assert.equal(receipt.creator, undefined);
  assert.equal((await buyer.redeem(item, receipt)).name, note.name);
  await assert.rejects(buyer.verifyCreator(item));
  chain.offer.subject = { ...chain.offer.subject, revision: "d".repeat(64) };
  await assert.rejects(buyer.saleInfo(item));
});

test("open sales and outstanding deliveries block removal before a catalog change", async () => {
  const { library, entry, chain, sell, files, root } = await saleFixture();
  await sell();
  root.includes["data/purchases/content.json"] = {};
  const prefix = createHash("sha512").update(entry.id).digest("hex")[0];
  const ledger = { [entry.id]: { offer: chain.offer, next: 0 } };
  const writeLedger = () => {
    const bytes = Buffer.from(JSON.stringify(ledger));
    const offers = { [prefix]: { ...declaration(bytes), b3: "b".repeat(64) } };
    files.set("data/purchases/ledger.json", Buffer.from(JSON.stringify({ version: 3, offers })));
    files.set("data/purchases/pages/o-" + prefix + ".json", bytes);
  };
  const remove = () => library.save({ ...library.catalog, files: [] }, entry);
  await assert.rejects(remove(), /Refresh the sales directory/);
  writeLedger();
  await assert.rejects(remove(), /Close the sale/);
  assert.ok(library.catalog.files.includes(entry));
  chain.offer.closed = true;
  chain.offer.count = 1;
  await assert.rejects(remove(), /Wait for delivery/);
  ledger[entry.id].next = 1;
  writeLedger();
  await remove();
  assert.equal(library.catalog.files.length, 0);
});

test("a personal clone requires only the sale directory and permits optional offers and grants", () => {
  const source = require("node:fs");
  const read = name => JSON.parse(source.readFileSync(require("node:path").join(__dirname, "..", name)));
  const rules = read("content.json-default").includes["data/purchases/content.json"];
  const child = read("data-default/purchases/content.json-default");
  assert.deepEqual(read("data-default/purchases/ledger.json"), { version: 3, offers: {} });
  assert.equal(child.optional_tree, 1);
  assert.equal(rules.files_allowed, String.raw`^ledger\.json$`);
  assert.equal(child.optional, String.raw`^pages/[og]-[0-9a-f]{1,64}\.json$`);
  assert.equal(rules.files_allowed_optional, child.optional);
  assert.equal(rules.includes_allowed, false);
});
