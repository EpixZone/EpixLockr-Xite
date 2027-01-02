"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { FolderImport, Queue } = require("../upload-queue.js");
const objects = require("../object-store.js");
const folder = "1".repeat(32);
const tree = { path: () => [{ name: "Photos" }] };
const directory = "a".repeat(64);
const digest = "b".repeat(64);
const publicPath = "data/public/Photos";
const token = index => index.toString(16).padStart(64, "0");
const row = index => ({ name: String(index).padStart(6, "0") + ".txt", size: 5,
  modified: 1, revision: token(index), partial: false });

function pages(count, alter = () => {}) {
  return async ({ page_size, cursor }) => {
    assert.equal(page_size, 4096);
    const offset = Number.parseInt(cursor || "0", 16);
    const end = Math.min(offset + page_size, count);
    const files = Array.from({ length: end - offset }, (_, index) => row(offset + index));
    const page = { directory_id: directory, exists: true, manifest_modified: 2,
      total: count, offset, files, next: end < count ? token(end) : null };
    alter(page);
    return page;
  };
}

function owner(files, read) {
  return { own: true, indexed: true, seed: {}, publicFolders: () => tree, catalog: { files },
    cmd: async (command, fields) => {
      if (command === "serverInfo") return { file_import: true };
      assert.equal(command, "fileImport");
      assert.equal(fields.action, "list");
      return read(fields);
    } };
}

function stored(count) {
  return Array.from({ length: count }, (_, index) => ({
    id: index.toString(16).padStart(32, "0"), layout: 3, folder, name: row(index).name, size: 5, sha512: digest
  }));
}

test("both upload queues and a single public Explorer directory can cross 100,000 files", async () => {
  const count = 100001;
  const lockr = owner(stored(count), pages(count));
  for (const encrypted of [false, true]) {
    const queue = new Queue(lockr, folder, encrypted);
    queue.files = [row(count)];
    queue.check();
  }
  const review = await new FolderImport(lockr, folder, false).scan();
  assert.deepEqual(review.changes, []);
});

test("only complete scans report missing names or permit signing a folder", async () => {
  const files = stored(4098);
  const lockr = owner(files, pages(4097));
  const plan = await new FolderImport(lockr, folder, false).scan();
  assert.deepEqual(plan.changes.map(change => change.name), [files.at(-1).name]);
  const signCheck = () => objects.checkPublic(lockr.cmd, [publicPath + "/upload.txt"], lockr.catalog, tree);
  await signCheck();
  for (const change of [
    page => { page.exists = false; },
    page => { page.files = []; },
    page => { page.files[0] = row(0); },
    page => { page.offset--; },
    page => { page.total--; },
    page => { page.next = token(4096); },
    page => { page.directory_id = digest; },
    page => { page.manifest_modified++; },
  ]) {
    const altered = owner(files, pages(4097, page => { if (page.offset) change(page); }));
    await assert.rejects(new FolderImport(altered, folder, false).scan(), /incomplete/);
    lockr.cmd = altered.cmd;
    await assert.rejects(signCheck(), /incomplete/);
    await assert.rejects(plan.verify(), /incomplete/);
  }
});

test("publishing and review detect replacements and unreviewed additions on the final page", async () => {
  const files = stored(4097);
  const lockr = owner(files, pages(4097));
  const plan = await new FolderImport(lockr, folder, false).scan();
  const check = () => objects.checkPublic(lockr.cmd, [publicPath + "/upload.txt"], lockr.catalog, tree);
  lockr.cmd = owner(files, pages(4098)).cmd;
  await assert.rejects(check(), /Review local changes/);
  await assert.rejects(plan.verify(), /changed during review/);
  lockr.cmd = owner(files, pages(4097, page => {
    if (page.offset) Object.assign(page.files[0], { size: 6, revision: digest });
  })).cmd;
  await assert.rejects(check(), /Review local changes/);
  await assert.rejects(plan.verify(), /changed during review/);
  const changes = (await new FolderImport(lockr, folder, false).scan()).changes;
  assert.deepEqual(changes.map(item => [item.name, item.kind]), [[files.at(-1).name, "Modified"]]);
});

test("inbox revisions span pages and a failed continuation cannot suggest private removals", async () => {
  const files = stored(4097);
  const policy = { folders: [{ id: folder }], files: files.map(({ id, name }, index) => ({
    id, folder, source: { directory, name, revision: token(index) }
  })) };
  const lockr = owner(files, pages(4098));
  const watch = new FolderImport(lockr, folder, true, policy);
  const plan = await watch.scan();
  assert.deepEqual(plan.changes.map(item => item.name), [row(4097).name]);
  assert.equal(plan.changes[0].source.directory, directory);
  lockr.cmd = owner(files, pages(4098, page => {
    if (page.offset) throw new Error("Connection lost");
  })).cmd;
  await assert.rejects(watch.scan(), /Connection lost/);
  await assert.rejects(plan.verify(), /Connection lost/);
});

test("polling checks just the active signed folder and hydrates all files only on review", async () => {
  const token = require("../folder-store.js").tokenFor(folder, "public");
  const files = stored(321);
  const lockr = owner(files.slice(0, 40), pages(321));
  let hydrated = 0;
  const reads = [];
  lockr.partial = true;
  lockr.store = {
    directory: { windows: { [token]: { count: files.length, width: 160 } } },
    async window(id, start, size, local) {
      assert.equal(id, token);
      assert.equal(local, true);
      reads.push(start);
      return files.slice(start, start + size);
    }
  };
  lockr.completeCatalog = async () => {
    hydrated++;
    lockr.partial = false;
    lockr.catalog = { files };
  };
  const watch = new FolderImport(lockr, folder, false);
  assert.equal((await watch.preview(true)).changes.length, 0);
  assert.deepEqual(reads, []);
  assert.equal((await watch.preview()).changes.length, 0);
  assert.deepEqual(reads, [0, 160, 320]);
  lockr.cmd = owner([], pages(320)).cmd;
  const preview = await watch.preview();
  assert.equal(preview.changes.length, 1);
  assert.deepEqual(reads, [0, 160, 320]);
  assert.equal(hydrated, 0);
  const plan = await preview.prepare();
  assert.equal(hydrated, 1);
  assert.deepEqual(plan.changes.map(item => item.name), [files[320].name]);
  await plan.verify();
  assert.equal((await watch.preview()).changes.length, 1);
});

test("owner changes cannot attach a partial folder review to a different catalog", async () => {
  const lockr = owner([], pages(1));
  lockr.partial = true;
  lockr.completeCatalog = async () => { lockr.partial = false; lockr.signer = "new.epix"; };
  await assert.rejects(new FolderImport(lockr, folder, false).scan(), /changed/);
});

test("the Explorer overview opens on a fresh clone before the first public folder", () => {
  const catalog = require("../data-default/catalog.json");
  assert.deepEqual(FolderImport.overview({ catalog, own: true, indexed: true }, null), []);
});
