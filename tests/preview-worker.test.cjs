"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { byteRange } = require("../preview-worker.js");
const { legacy, hybrid } = require("./lockrs.cjs");

function loadPreview(context) {
  const filename = require.resolve("../preview.js");
  const source = fs.readFileSync(filename, "utf8");
  return vm.runInNewContext(source + "\nFilePreview", context, { filename });
}

async function previewRegistration(hostname, opaque = false) {
  const location = new URL("http://" + hostname + ":42222/");
  const registrations = [];
  const serviceWorker = {
    addEventListener() {},
    register(script) {
      registrations.push(script.href);
      this.controller = { scriptURL: script.href };
      return Promise.resolve(this.controller);
    }
  };
  const reader = { signal: new AbortController().signal, close() {} };
  const context = {
    URL, location, isSecureContext: true, self: { origin: opaque ? "null" : location.origin },
    FileCrypto: require("../vendor/crypto.js"), Access: require("../access.js"),
    navigator: { serviceWorker }, document: { createElement: () => ({ setAttribute() {} }) }
  };
  const preview = loadPreview(context);
  preview.open({ openReader: () => reader }, {}, { type: "image/png" }, { replaceChildren() {} });
  await new Promise(resolve => setImmediate(resolve));
  return registrations;
}

test("preview workers start only on isolated origins for both Lockr address formats", async () => {
  for (const host of ["epix-" + legacy + ".localhost", hybrid + ".localhost", "lockr.content.epix"]) {
    assert.deepEqual(await previewRegistration(host), ["http://" + host + ":42222/preview-worker.js"]);
  }
  for (const host of ["localhost", "127.0.0.1", "shared.example", legacy + ".localhost",
    "epix-" + hybrid + ".localhost", hybrid.slice(0, -1) + "q.localhost", hybrid + ".localhost.example"]) {
    assert.deepEqual(await previewRegistration(host), [], host);
  }
  assert.deepEqual(await previewRegistration(hybrid + ".localhost", true), []);
});

// Simulate a paused player with a full buffer. Advance the polling timer by
// hand to exercise cancellation and seeks without a real-time delay.
async function bufferedPreview(playError, failures = []) {
  const location = new URL("https://lockr.content.epix/");
  const serviceWorker = {
    addEventListener(event, listener) { this[event] = listener; },
    register(script) {
      this.controller = { scriptURL: script.href };
      return Promise.resolve(this.controller);
    }
  };
  class Media {
    readyState = 4;
    currentTime = 0;
    buffered = { length: 1, start: () => 0, end: () => 30 };
    setAttribute() {}
    removeAttribute() {}
    play() { return playError ? Promise.reject(playError) : Promise.resolve(); }
    pause() {}
    load() {}
  }
  const player = new Media();
  const info = { setAttribute() {} };
  const stop = new AbortController();
  const reads = [], replies = [], ticks = [];
  let now = 0;
  const token = "a".repeat(32);
  const reader = {
    signal: stop.signal, close: () => stop.abort(),
    read(start, end) {
      reads.push([start, end]);
      if (failures.length) return Promise.reject(failures.shift());
      return Promise.resolve(Uint8Array.of(42));
    }
  };
  const preview = loadPreview({
    URL, location, self: { origin: location.origin }, isSecureContext: true,
    Access: { id: () => token }, navigator: { serviceWorker }, HTMLMediaElement: Media,
    document: { createElement: tag => tag === "audio" ? player : info },
    performance: { now: () => now },
    setTimeout(callback, delay) {
      const timer = { callback, delay };
      ticks.push(timer);
      return timer;
    },
    clearTimeout(timer) {
      const index = ticks.indexOf(timer);
      if (index !== -1) ticks.splice(index, 1);
    }
  });
  preview.open({ openReader: () => reader }, {}, { type: "audio/mpeg" }, { replaceChildren() {} });
  await new Promise(resolve => setImmediate(resolve));
  const port = { postMessage: reply => replies.push(reply), close() {} };
  const request = first => serviceWorker.message({
    source: serviceWorker.controller, origin: location.origin, ports: [port],
    data: { channel: "epix-files/preview/1", token, range: { start: 2, end: 3, first } }
  });
  function tick(elapsed) {
    assert.equal(ticks.length, 1);
    const { callback, delay } = ticks.shift();
    now += elapsed ?? delay;
    callback();
    return delay;
  }
  return { preview, player, info, signal: stop.signal, request, reads, replies, port, tick, stop, ticks };
}

test("blocked autoplay leaves the preview ready for manual playback", async () => {
  const { info, signal, preview } = await bufferedPreview(new DOMException("Blocked", "NotAllowedError"));
  assert.equal(info.textContent, "Press play to start.");
  assert.equal(signal.aborted, false);
  preview.close();
});

test("playback failures close the reader and explain the error", async () => {
  const { info, signal } = await bufferedPreview(new Error("Unsupported format"));
  assert.equal(signal.aborted, true);
  assert.equal(info.textContent, "Unsupported format");
});

test("paused previews keep a live request open and stop reads on cancellation or close", async () => {
  for (const end of ["cancel", "close"]) {
    const { preview, port, request, reads, replies, tick } = await bufferedPreview();
    const waiting = request(false);
    tick(15000);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(replies, ["buffered"]);
    if (end === "cancel") port.onmessage();
    else preview.close();
    tick();
    await waiting;
    assert.deepEqual(reads, []);
    assert.deepEqual(replies, ["buffered", null]);
  }
});

test("a new range starts immediately and seeking releases a buffered read", async () => {
  const { player, request, reads, tick } = await bufferedPreview();
  await request(true);
  const waiting = request(false);
  assert.deepEqual(reads, [[2, 3]]);
  player.seeking = true;
  tick();
  await waiting;
  assert.deepEqual(reads, [[2, 3], [2, 3]]);
});

const unavailable = new Error("Verified file range unavailable");
const flush = () => new Promise(resolve => setImmediate(resolve));

test("a missing media range retries in place through a minute-long peer outage", async () => {
  const { request, info, signal, reads, replies, tick, ticks } =
    await bufferedPreview(null, Array(16).fill(unavailable));
  const waiting = request(true);
  const delays = [];
  for (let step = 0; step < 16; step++) {
    await flush();
    assert.match(info.textContent, /retry automatically/);
    assert.equal(signal.aborted, false);
    delays.push(tick());
  }
  await waiting;
  assert.deepEqual(delays, [500, 1000, 2000, 4000, ...Array(12).fill(5000)]);
  assert.deepEqual(reads, Array(17).fill([2, 3]));
  assert.deepEqual(replies, [...Array(16).fill("buffered"), Uint8Array.of(42)]);
  assert.equal(info.textContent, "");
  assert.equal(ticks.length, 0);
});

test("a persistent outage stops within the retry window and reports the original error", async () => {
  const { request, info, signal, reads, replies, tick, ticks } =
    await bufferedPreview(null, Array(100).fill(unavailable));
  const waiting = request(true);
  await flush();
  let elapsed = 0;
  while (ticks.length) {
    elapsed += tick();
    assert.ok(elapsed < 90000);
    await flush();
  }
  await waiting;
  assert.ok(elapsed > 85000);
  assert.equal(reads.length, 21);
  assert.equal(signal.aborted, true);
  assert.equal(replies.at(-1), null);
  assert.equal(info.textContent, unavailable.message);
});

test("a timer delayed in the background never starts a read after the deadline", async () => {
  const { request, tick, reads, signal } = await bufferedPreview(null, [unavailable]);
  const waiting = request(true);
  await flush();
  tick(90000);
  await waiting;
  assert.equal(reads.length, 1);
  assert.equal(signal.aborted, true);
});

test("cancelling a range, closing the preview or losing access clears the pending retry", async () => {
  for (const end of ["seek", "close", "revocation"]) {
    const { request, reads, preview, port, ticks, replies, stop, signal } = await bufferedPreview(null, [unavailable]);
    const waiting = request(true);
    await flush();
    assert.equal(ticks.length, 1);
    if (end === "seek") port.onmessage();
    if (end === "close") preview.close();
    if (end === "revocation") stop.abort(new DOMException("Access revoked", "NotAllowedError"));
    await waiting;
    assert.equal(ticks.length, 0);
    assert.deepEqual(replies, [null]);
    assert.equal(reads.length, 1);
    if (end === "revocation") assert.equal(signal.reason.name, "NotAllowedError");
    if (end === "seek") {
      assert.equal(signal.aborted, false);
      await request(true);
      assert.deepEqual(replies.at(-1), Uint8Array.of(42));
    }
  }
});

test("changed, unverified or unauthorized data fails immediately even during recovery", async () => {
  for (const message of ["Signed file revision changed", "Incomplete public file range.",
    "File has no signed optional declaration", "Failed verification", "Access revoked"]) {
    const { request, signal, tick, ticks, info, reads } = await bufferedPreview(null, [unavailable, new Error(message)]);
    const waiting = request(true);
    await flush();
    tick();
    await waiting;
    assert.equal(signal.aborted, true);
    assert.equal(ticks.length, 0);
    assert.equal(reads.length, 2);
    assert.equal(info.textContent, message);
  }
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
  const scope = "https://lockr.content.epix/";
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
    clients: { get: id => Promise.resolve(id === "owner-tab" ? client : undefined) },
    addEventListener: (event, fn) => { events[event] = fn; }
  };
  const filename = require.resolve("../preview-worker.js");
  vm.runInNewContext(fs.readFileSync(filename, "utf8"),
    { self, URL, Headers, Response, AbortController, Uint8Array, MessageChannel, ReadableStream, setTimeout, clearTimeout },
    { filename });
  function send({ path = url, method = "GET", destination = "audio", clientId = "owner-tab", range } = {}) {
    let result;
    events.fetch({ clientId, request: {
      url: path, method, destination, headers: new Headers(range ? { Range: range } : {})
    }, respondWith(response) { result = response; } });
    return result;
  }
  function request(options) {
    const response = send(options);
    assert.ok(response, "the worker should handle this request");
    return response;
  }
  return { send, request, url, bytes, reads };
}

test("only inline media from the originating tab can request data, never arbitrary fetch or navigation", async () => {
  const { send, request, url, reads } = setup();
  assert.equal(send({ path: "https://lockr.content.epix/index.html" }), undefined);
  assert.equal(send({ path: "https://example.org/.epix-preview/" + "a".repeat(32) }), undefined);
  for (const opts of [{ destination: "" }, { destination: "script" }, { destination: "document" },
    { destination: "image" }, { clientId: "other-tab" }, { clientId: "" }, { method: "POST" },
    { path: url.slice(0, -1) + "f" }]) {
    const response = await request(opts);
    assert.equal(response.status, 404);
    assert.equal(response.body, null);
  }
  const bad = await request({ range: "bytes=99999999-" });
  assert.equal(bad.status, 416);
  assert.equal(bad.headers.get("Content-Range"), "bytes */3145728");
  const head = await request({ method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.body, null);
  assert.deepEqual(reads, []);
});

test("seeking returns exact slices without reading the rest of the file or allowing HTTP caching", async () => {
  const { request, reads, bytes } = setup();
  const response = await request({ range: "bytes=1048569-1310725" });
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
  const { request, reads } = setup();
  const response = await request();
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
