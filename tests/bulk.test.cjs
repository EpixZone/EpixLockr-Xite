"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Selection, pin, pathsFor } = require("../bulk.js");
const { Queue, dropped } = require("../upload-queue.js");
const { hybrid } = require("./lockrs.cjs");
const file = (index, size = 19) => ({
  id: index.toString(16).padStart(32, "0"), layout: 3, name: index + ".png", folder: "images", size
});
const tree = { path: () => [{name: "Photos"}] };
const ok = async () => "ok";
function lockr(files, cmd = ok) {
  return { catalog: { files }, address: hybrid, cmd, publicFolders: () => tree, own: true, raw: "first", signer: "user.epix" };
}

test("selecting 100,000 rows stays local and clears on a changed catalog, identity or folder", () => {
  const files = Array.from({length: 100000}, (_, i) => file(i));
  const owner = lockr(files, () => assert.fail("selection made a node call"));
  const all = new Selection();
  const bind = () => all.bind(owner, "all", null, null);
  bind();
  for (const item of files) all.update(item, true);
  all.update(files[20], true);
  bind();
  assert.equal(all.bytes, 1900000);
  assert.equal(all.entries.size, 100000);
  all.update(files[20], false);
  assert.equal(all.bytes, 1900000 - files[20].size);
  owner.catalog = {files: files.slice()};
  bind();
  assert.equal(all.entries.size, 0);
  all.update({...files[0], envelope:{}}, true);
  assert.equal(all.privateCount, 1);
  owner.signer = "other.epix";
  bind();
  assert.equal(all.privateCount, 0);
  all.update(files[99], true);
  all.bind(owner, "folder", "images", "public");
  assert.equal(all.bytes, 0);
});

test("group pins use current public, encrypted and legacy paths without fetching or changing sharing", async () => {
  const opaque = {...file(2), envelope: {}, object:"a".repeat(32), layout:4};
  const old = {...file(3, 1048577), layout:undefined};
  const entries = [file(1), opaque, old];
  const calls = [];
  const owner = lockr(entries, async (...args) => { calls.push(args); return "ok"; });
  const progress = (done, count) => assert.equal(done, count);
  for (const enable of [true, false]) {
    await pin({lockr:owner, entries, enable, signal:new AbortController().signal, progress});
    assert.deepEqual(calls.pop(), [enable ? "optionalFilePin" : "optionalFileUnpin", {
      address: hybrid, inner_path: ["data/public/Photos/1.png", "data/public/objects/aa/" + opaque.object + ".bin",
        "data/objects/" + old.id + "/0.bin", "data/objects/" + old.id + "/1.bin"]
    }]);
  }
  await assert.rejects(pin({lockr: owner, entries:[{...entries[0]}], enable:true}), /selection changed/);
  assert.equal(calls.length, 0);
  for (const bad of [{...old,size:257*1048576}, {...old,id:"bad"}, {...file(4),name:"../home.png"}]) {
    assert.throws(() => pathsFor(tree,bad));
  }
});

test("a pin request never splits a file across batches and cancellation stops subsequent writes", async () => {
  const entries = Array.from({length:255}, (_, i) => file(i));
  entries.push({...file(500, 1048577), layout:undefined});
  const calls = [];
  const owner = lockr(entries, async (_,p) => { calls.push(p.inner_path.length); return "ok"; });
  const cancel = new AbortController();
  const args = {lockr:owner, entries, enable:true, signal:cancel.signal, progress:() => cancel.abort()};
  await assert.rejects(pin(args), {name:"AbortError"});
  assert.deepEqual(calls, [255]);
  await pin({...args, signal:new AbortController().signal, progress:()=>{}});
  assert.deepEqual(calls, [255,255,2]);
});

test("upload review rejects duplicates, empty files and changed signers before writing", async () => {
  const owner = lockr([file(1)]);
  const queue = new Queue(owner, "images", false);
  const write = () => queue.run(new AbortController().signal, () => assert.fail("unexpected transfer"));
  queue.files = [file(3), {...file(1), name:"1.PNG"}];
  await assert.rejects(write(), /duplicate/);
  queue.files = [file(2),file(2)];
  await assert.rejects(write(), /duplicate/);
  queue.files = [file(2),file(3,0)];
  await assert.rejects(write(), /nonempty/);
  queue.files = Array.from({length: 4097}, (_, i) => file(i + 2));
  queue.check();
  queue.files.push(file(2));
  await assert.rejects(write(), /duplicate/);
  queue.files = [file(2)];
  owner.signer = "new.epix";
  await assert.rejects(write(), /changed/);
});

test("resuming a paused queue retries only the incomplete file, even after a catalog revision", async () => {
  const owner = lockr([]);
  const queue = new Queue(owner, "images", false);
  queue.files = [file(1), file(2), file(3)];
  const attempted = [];
  const first = new AbortController();
  const send = async (item, index) => {
    attempted.push(item.id);
    if (attempted.length === 2) {
      first.abort();
      first.signal.throwIfAborted();
    }
    owner.raw = String(index);
    owner.catalog.files.push(item);
    return {message:"Signed."};
  };
  await assert.rejects(queue.run(first.signal, send), {name:"AbortError"});
  assert.equal(queue.completed, 1);
  await queue.run(new AbortController().signal, send);
  assert.deepEqual(attempted, [1,2,2,3].map(n => file(n).id));
  assert.equal(queue.bytes, 57);
  assert.equal(queue.completed, 3);
});

test("dropping folders does not silently upload a partial set", () => {
  const files = [file(1),file(2)];
  assert.deepEqual(dropped({files}), files);
  assert.throws(() => dropped({files, items:[{webkitGetAsEntry:()=>({isDirectory:true})}]}), /files only/);
  assert.throws(() => dropped({files:[]}), /local files/);
});

test("resolving an encrypted name removes hidden results from the current selection", () => {
  const items = [file(1), {...file(2), envelope:{}}];
  const selected = new Selection();
  selected.retain(items);
  for (const item of items) selected.update(item, true);
  selected.retain([items[0]]);
  assert.deepEqual([...selected.entries], [items[0]]);
  assert.equal(selected.privateCount, 0);
  assert.equal(selected.bytes, items[0].size);
});

test("a public batch validates portable names and child folder conflicts before the first upload", async () => {
  const owner = lockr([]);
  owner.indexed = true;
  owner.catalog.folders = [{name:"album.png", parent:"images"}];
  const queue = new Queue(owner, "images", false);
  const send = () => queue.run(new AbortController().signal, () => assert.fail("unexpected upload"));
  queue.files = [file(1), {...file(2), name:"Album.PNG"}];
  await assert.rejects(send(), /duplicate/);
  queue.files = [file(1), {...file(2), name:"aux.png"}];
  await assert.rejects(send(), /portable/);
});
