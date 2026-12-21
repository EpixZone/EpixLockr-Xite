"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { byteRange } = require("../preview-worker.js");
const { legacy, hybrid } = require("./hubs.cjs");

async function previewRegistration(hostname, opaque = false) {
  const location = new URL("http://" + hostname + ":42222/");
  const registrations = [];
  const serviceWorker = {
    addEventListener() {},
    async register(script) {
      registrations.push(script.href);
      this.controller = { scriptURL: script.href };
    }
  };
  const reader = { signal: new AbortController().signal, close() {} };
  const context = {
    URL, location, isSecureContext: true, self: { origin: opaque ? "null" : location.origin },
    FileCrypto: require("../vendor/crypto.js"), Access: require("../access.js"),
    navigator: { serviceWorker }, document: { createElement: () => ({ setAttribute() {} }) }
  };
  const preview = vm.runInNewContext(fs.readFileSync(require.resolve("../preview.js"), "utf8") + "\nFilePreview", context);
  preview.open({ openReader: () => reader }, {}, { type: "image/png" }, { replaceChildren() {} });
  await new Promise(resolve => setImmediate(resolve));
  return registrations;
}

test("preview workers start only on isolated origins for both hub formats", async () => {
  for (const host of ["epix-" + legacy + ".localhost", hybrid + ".localhost", "files.content.epix"]) {
    assert.deepEqual(await previewRegistration(host), ["http://" + host + ":42222/preview-worker.js"]);
  }
  for (const host of ["localhost", "127.0.0.1", "shared.example", legacy + ".localhost",
    "epix-" + hybrid + ".localhost", hybrid.slice(0, -1) + "q.localhost", hybrid + ".localhost.example"]) {
    assert.deepEqual(await previewRegistration(host), [], host);
  }
  assert.deepEqual(await previewRegistration(hybrid + ".localhost", true), []);
});

test("native preview ranges use an exclusive end and reject invalid or multipart requests", () => {
  assert.deepEqual(byteRange(null, 123), { start: 0, end: 123 });
  assert.deepEqual(byteRange("bytes=0-0", 123), { start: 0, end: 1 });
  assert.deepEqual(byteRange("bytes=75-", 123), { start: 75, end: 123 });
  assert.deepEqual(byteRange("bytes=75-200", 123), { start: 75, end: 123 });
  assert.deepEqual(byteRange("bytes=-15", 123), { start: 108, end: 123 });
  assert.deepEqual(byteRange("bytes=-456", 123), { start: 0, end: 123 });
  for (const header of ["", "bytes=0-5,10-20", "bytes=-", "bytes=-0", "bytes=-1-3", "bytes=5-2",
    "bytes=123-", "bits=3-4", "bytes=1.4-5", "bytes=0-99999999999999999999999"]) {
    assert.equal(byteRange(header, 123), null);
  }
});

function setup() {
  const scope = "https://files.content.epix/";
  const token = "a".repeat(32);
  const url = scope + ".epix-preview/" + token;
  const bytes = Buffer.alloc(1024 * 1024 * 3, 90);
  const events = {};
  const reads = [];
  const client = {
    type: "window",
    postMessage({ token: requested, range }, [port]) {
      if (requested !== token) port.postMessage(null);
      else if (!range) port.postMessage({ type: "audio/mpeg", size: bytes.length });
      else {
        reads.push([range.start, range.end]);
        port.postMessage(bytes.subarray(range.start, range.end));
      }
      port.close();
    }
  };
  const self = {
    registration: { scope },
    clients: { get: async id => id === "owner-tab" ? client : undefined },
    addEventListener: (event, fn) => { events[event] = fn; }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve("../preview-worker.js"), "utf8"),
    { self, URL, Headers, Response, AbortController, Uint8Array, MessageChannel, ReadableStream, setTimeout, clearTimeout });
  function send({ path = url, method = "GET", destination = "audio", clientId = "owner-tab", range } = {}) {
    let result;
    events.fetch({ clientId, request: {
      url: path, method, destination, headers: new Headers(range ? { Range: range } : {})
    }, respondWith(response) { result = response; } });
    return result;
  }
  return { send, url, bytes, reads };
}

test("only inline media from the originating tab can request data, never arbitrary fetch or navigation", async () => {
  const { send, url, reads } = setup();
  assert.equal(send({ path: "https://files.content.epix/index.html" }), undefined);
  assert.equal(send({ path: "https://example.org/.epix-preview/" + "a".repeat(32) }), undefined);
  for (const opts of [{ destination: "" }, { destination: "script" }, { destination: "document" },
    { destination: "image" }, { clientId: "other-tab" }, { clientId: "" }, { method: "POST" },
    { path: url.slice(0, -1) + "f" }]) {
    const response = await send(opts);
    assert.equal(response.status, 404);
    assert.equal(response.body, null);
  }
  const bad = await send({ range: "bytes=99999999-" });
  assert.equal(bad.status, 416);
  assert.equal(bad.headers.get("Content-Range"), "bytes */3145728");
  const head = await send({ method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
  assert.deepEqual(reads, []);
});

test("seeking returns exact slices without reading the rest of the file or allowing HTTP caching", async () => {
  const { send, reads, bytes } = setup();
  const response = await send({ range: "bytes=1048569-1310725" });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("Content-Type"), "audio/mpeg");
  assert.equal(response.headers.get("Content-Range"), "bytes 1048569-1310725/3145728");
  assert.equal(response.headers.get("Content-Length"), "262157");
  assert.equal(response.headers.get("Accept-Ranges"), "bytes");
  assert.match(response.headers.get("Cache-Control"), /no-store/);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes.subarray(1048569, 1310726));
  assert.deepEqual(reads, [[1048569, 1048576], [1048576, 1179648], [1179648, 1310720], [1310720, 1310726]]);
});

test("full media requests honor stream backpressure and stop on cancellation", async () => {
  const { send, reads } = setup();
  const response = await send();
  const reader = response.body.getReader();
  const first = await reader.read();
  assert.equal(first.value.length, 128 * 1024);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(reads.length <= 2);
  await reader.cancel();
  const previous = reads.length;
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(reads.length, previous);
});
