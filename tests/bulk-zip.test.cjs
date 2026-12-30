"use strict";

const assert = require("node:assert/strict");
const { once } = require("node:events");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const vm = require("node:vm");
const { crc32 } = require("node:zlib");
const { save } = require("../bulk-zip.js");

const MiB = 1024 * 1024;
const publicFile = { id: "one", name: "Report.txt", size: 4 };
const privateFile = { id: "two", name: "private.txt", envelope: {}, size: 5 };

function fixture(entries, read) {
  const events = [];
  const prepared = new Set();
  const lockr = {
    catalog: { files: entries },
    async prepareKeys(keys) {
      for (const entry of keys) {
        events.push("prepare " + entry.id);
        if (!entry.locked) prepared.add(entry);
      }
    },
    details(entry) {
      events.push("details " + entry.id);
      if (entry.envelope && !prepared.has(entry)) throw new Error("Access denied");
      return entry;
    },
    openReader(entry) {
      assert.ok(this.catalog.files.includes(entry));
      const stop = new AbortController();
      events.push("open " + entry.id);
      return {
        signal: stop.signal, size: entry.size,
        close() {
          if (!stop.signal.aborted) events.push("close " + entry.id);
          stop.abort();
        },
        async read(start, end) {
          events.push("read " + entry.id + " " + start);
          if (read) return read(entry, start, end, stop.signal);
          if (entry.offline) throw new Error("Unavailable");
          return new Uint8Array(end - start).fill(entry.size & 255);
        }
      };
    }
  };
  return { lockr, entries, events };
}

function browser(override) {
  const deliveries = [];
  const filename = require.resolve("../bulk-zip.js");
  const source = readFileSync(filename, "utf8");
  const context = {
    TextEncoder, AbortController, Uint8Array, Blob, setTimeout(fn, ms) { if (!ms) return setTimeout(fn, ms); },
    URL: { createObjectURL: blob => blob },
    window: { top: {}, self: {} },
    document: {
      createElement: () => ({
        click() { deliveries.push([this.download, this.href]); },
        remove() {}
      }),
      body: { append() {} }
    },
    ...override
  };
  const api = vm.runInNewContext(source + "\nLockrZip", context, { filename });
  return { deliveries, save: api.save };
}

// Inspect the actual central records, independent of the writer's offset
// calculations. The two manual integration tests also use Python zipfile.
async function records(blob) {
  const bytes = Buffer.from(await blob.arrayBuffer());
  const end = bytes.length - 22;
  assert.equal(bytes.readUInt32LE(end), 0x06054b50);
  const files = [];
  let i = bytes.readUInt32LE(end + 16);
  while (i < end) {
    assert.equal(bytes.readUInt32LE(i), 0x02014b50);
    const length = bytes.readUInt16LE(i + 28);
    const name = bytes.toString("utf8", i + 46, i + 46 + length);
    const offset = bytes.readUInt32LE(i + 42);
    assert.equal(bytes.readUInt32LE(offset), 0x04034b50);
    const start = offset + 30 + length;
    assert.equal(bytes.toString("utf8", offset + 30, start), name);
    const size = bytes.readUInt32LE(i + 20);
    const payload = bytes.subarray(start, start + size);
    assert.equal(bytes.readUInt32LE(start + size), 0x08074b50);
    assert.equal(bytes.readUInt32LE(start + size + 4), crc32(payload));
    assert.equal(bytes.readUInt32LE(i + 16), crc32(payload));
    files.push({ name, size, payload });
    i += 46 + length;
  }
  assert.equal(i, end);
  assert.equal(files.length, bytes.readUInt16LE(end + 10));
  return files;
}

test("small ZIP exports verified bytes and skips inaccessible files without leaking encrypted names", async () => {
  const app = browser();
  const job = fixture([privateFile, publicFile, { ...publicFile, id: "offline", offline: true }]);
  const updates = [];
  const result = await app.save({ ...job, progress: (...args) => updates.push(args), includeDecrypted: "yes" });
  assert.equal(result.count, 1);
  assert.equal(result.bytes, 4);
  assert.equal(result.skipped.length, 2);
  assert.equal(result.skipped[0].name, "Encrypted file");
  assert.equal(result.skipped[1].name, "Report.txt");
  assert.deepEqual(updates.at(-1), [4, 4, "download"]);
  assert.ok(!job.events.some(event => event.includes("two")));
  const [[name, blob]] = app.deliveries;
  assert.equal(name, "Lockr files.zip");
  assert.deepEqual(await records(blob), [{ name: "Report.txt", size: 4, payload: Buffer.alloc(4, 4) }]);
});

test("explicit encrypted export prepares each xID key and never creates an empty archive", async () => {
  const app = browser();
  const job = fixture([privateFile, { ...privateFile, id: "locked", locked: true }]);
  const result = await app.save({ ...job, includeDecrypted: true });
  assert.deepEqual(job.events, ["prepare two", "details two", "open two", "read two 0", "close two",
    "prepare locked", "details locked"]);
  assert.equal(result.count, 1);
  assert.equal(result.skipped[0].name, "Encrypted file");
  assert.equal((await records(app.deliveries[0][1]))[0].name, privateFile.name);
  const skipped = await app.save(fixture([privateFile, { ...publicFile, offline: true }]));
  assert.equal(skipped.count, 0);
  assert.equal(skipped.bytes, 0);
  assert.equal(skipped.skipped.length, 2);
  assert.equal(app.deliveries.length, 1);
});

test("portable flat names disambiguate duplicate, decomposed and reserved names", async () => {
  const app = browser();
  const names = ["Café.png", "Café (2).png", "CAFE\u0301.png", "Café.png", "CON.txt", "LPT¹.txt",
    "../reveal/../../secret", "evil\\path\u202e:bad", "..", "👋".repeat(120) + ".jpg", "👋".repeat(120) + ".jpg"];
  const entries = names.map((name, id) => ({ name, id, size: 1 }));
  await app.save({ ...fixture(entries), name: "../CON.zip" });
  const [[name, blob]] = app.deliveries;
  assert.doesNotMatch(name, /[\\/]/);
  const files = (await records(blob)).map(x => x.name);
  assert.deepEqual(files.slice(0, 6), ["Café.png", "Café (2).png", "CAFÉ (3).png", "Café (4).png", "_CON.txt", "_LPT¹.txt"]);
  assert.equal(new Set(files.map(file => file.toLowerCase())).size, entries.length);
  for (const file of files) {
    assert.doesNotMatch(file, /^[.]|[\\/:\p{Cf}\uFFFD]/u);
    assert.ok(Buffer.byteLength(file) <= 255);
  }
  assert.match(files.at(-1), / \(2\)\.jpg$/);
});

test("late range errors abort instead of silently publishing a truncated or padded archive", async () => {
  for (const short of [true, false]) {
    const app = browser();
    const job = fixture([{ ...publicFile, size: 2 * MiB + 1 }], (_entry, start, end) => {
      if (start && !short) throw new Error("Peer vanished");
      return new Uint8Array(end - start - Number(start > 0));
    });
    await assert.rejects(app.save(job), /ZIP stopped.*Report\.txt/);
    assert.deepEqual(job.events, ["details one", "open one", "read one 0", "read one " + MiB, "close one"]);
    assert.equal(app.deliveries.length, 0);
  }
});

test("cancelling an in-flight read closes the current reader and prevents later requests", async () => {
  const app = browser();
  const controller = new AbortController();
  const job = fixture([publicFile, privateFile], (_entry, _start, _end, signal) =>
    new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      controller.abort();
    }));
  await assert.rejects(app.save({ ...job, signal: controller.signal }), { name: "AbortError" });
  assert.deepEqual(job.events, ["details one", "open one", "read one 0", "close one"]);
  assert.equal(app.deliveries.length, 0);
});

test("changing the catalog or linked identity invalidates the entire selection", async () => {
  for (const change of ["catalog", "files", "activeAuthor", "seed"]) {
    const app = browser();
    const job = fixture([privateFile, publicFile], () => {
      if (change === "files") job.lockr.catalog.files = [];
      else job.lockr[change] = {};
      return new Uint8Array(privateFile.size);
    });
    await assert.rejects(app.save({ ...job, includeDecrypted: true }), /Lockr changed/);
    assert.equal(app.deliveries.length, 0);
    assert.equal(job.events.at(-1), "close two");
  }
});

test("invalid sizes are rejected and large archives never fall back to an unbounded Blob", async () => {
  for (const size of [0, -1, 1.5, 2 ** 53, Number.MAX_SAFE_INTEGER, "1"]) {
    await assert.rejects(save(fixture([{ size }])), /Invalid ZIP selection/);
  }
  const job = fixture([{ ...publicFile, size: 2 ** 40 }]);
  const app = browser();
  await assert.rejects(app.save({ ...job, controlPage: async () => { throw new Error("No worker"); } }), /No worker/);
  assert.deepEqual(job.events, []);
  assert.equal(app.deliveries.length, 0);
});

function worker() {
  const events = {};
  const scope = "https://unit.content.epix/";
  const token = "b".repeat(32);
  const self = { registration: { scope }, addEventListener(name, fn) { events[name] = fn; } };
  const filename = require.resolve("../preview-worker.js");
  vm.runInNewContext(readFileSync(filename, "utf8"),
    { self, URL, Headers, Response, ReadableStream, Uint8Array, setTimeout, clearTimeout }, { filename });
  function send(port, overrides, settings) {
    events.message({ source: { type: "window" }, origin: new URL(scope).origin, ports: [port], ...settings,
      data: { channel: "epix-files/zip/1", token, name: "Test.zip", ...overrides } });
  }
  function start(extra) {
    let response;
    events.fetch({ request: { url: scope + ".epix-save/" + token, method: "GET", mode: "navigate",
      destination: "iframe", headers: new Headers(), ...extra }, respondWith(value) { response = value; } });
    return response;
  }
  return { send, start };
}

test("the ZIP worker allows only a same-origin window, fresh token and download navigation", async () => {
  const { send, start } = worker();
  const reject = { postMessage: () => assert.fail("Invalid registration accepted") };
  for (const bad of [{ token: "invalid" }, { name: "../x.zip" }, { name: "x.pdf" }, { size: 6 },
    { channel: "epix-files/save/1" }, { channel: "other" }]) send(reject, bad);
  send(reject, {}, { origin: "https://attacker.content.epix" });
  send(reject, {}, { source: { type: "worker" } });
  assert.equal(start().status, 404);
  const { port1, port2 } = new MessageChannel();
  send(port2);
  assert.deepEqual(await once(port1, "message"), ["ready"]);
  send(reject);
  for (const invalid of [{ mode: "cors" }, { destination: "script" }, { headers: new Headers({ Range: "bytes=1-" }) }]) {
    assert.equal(start(invalid).status, 404);
  }
  const response = start();
  assert.equal(start().status, 404);
  assert.equal(response.headers.get("Content-Type"), "application/zip");
  assert.equal(response.headers.get("Content-Length"), null);
  assert.match(response.headers.get("Cache-Control"), /no-store/);
  const reader = response.body.getReader();
  const first = reader.read();
  assert.deepEqual(await once(port1, "message"), [0]);
  port1.postMessage(Uint8Array.of(4, 9));
  assert.deepEqual(Array.from((await first).value), [4, 9]);
  const done = reader.read();
  assert.deepEqual(await once(port1, "message"), [2]);
  port1.postMessage("done");
  assert.equal((await done).done, true);
  assert.deepEqual(await once(port1, "message"), ["done"]);
  port1.close();
});

test("the worker rejects empty, oversized and short fixed-length replies", async () => {
  for (const [data, value] of [
    [{}, new Uint8Array(0)], [{}, new Uint8Array(MiB + 1)], [{}, "done"],
    [{ channel: "epix-files/save/1", size: 7 }, new Uint8Array(6)],
    [{ channel: "epix-files/save/1", size: 7 }, "done"]
  ]) {
    const { send, start } = worker();
    const { port1, port2 } = new MessageChannel();
    send(port2, data);
    await once(port1, "message");
    const response = start();
    if (data.size) assert.equal(response.headers.get("Content-Length"), "7");
    const next = response.body.getReader().read();
    await once(port1, "message");
    port1.postMessage(value);
    await assert.rejects(next, /interrupted/);
    assert.deepEqual(await once(port1, "message"), ["cancel"]);
    port1.close();
  }
});
