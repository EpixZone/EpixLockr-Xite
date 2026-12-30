"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const Thumbnails = require("../thumbnails.js");
const production = readFileSync(require.resolve("../thumbnails.js"), "utf8");

// Structural marker fixtures only. thumbnails.browser.cjs uses the real
// browser encoder, decoder and locally recorded media.
const frame = [255, 0xc0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 17, 0];
const scan = [255, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 7, 255, 0, 91, 255, 0xd1, 35];
const wrap = data => Uint8Array.of(255, 0xd8, ...data, 255, 0xd9);
const sample = wrap([...frame, ...scan]);
const metadata = marker => [255, marker, 0, 5, 1, 2, 3];
const image = new File([sample], "picture.jpeg", { type: "image/jpeg" });
const video = new File([Uint8Array.of(26, 69, 223, 163)], "movie.webm", { type: "video/webm" });
const tick = () => new Promise(resolve => setImmediate(resolve));

test("eligibility is a synchronous allowlist check, including generic browser MIME types", () => {
  for (const extension of ["jpg", "JPEG", "png", "gif", "avif", "webp", "mp4", "mov", "webm", "ogv"]) {
    assert.equal(Thumbnails.supports({name: "sample." + extension, type: "application/octet-stream"}), true);
  }
  assert.equal(Thumbnails.supports({name: "paste", type: "image/png"}), true);
  assert.equal(Thumbnails.supports({type: "video/webm;codecs=vp8"}), true);
  for (const file of [null, {}, { name: "cover.svg" }, { name: "cover.svg", type: "image/png" },
    { name: "cover.png", type: "image/svg+xml" }, { name: "audio.mp3" }, { name: "book.pdf" },
    { name: "clip.mov", type: "text/html" }, new File([], "empty.jpg")]) {
    assert.equal(Thumbnails.supports(file), false);
  }
});

test("validation accepts bounded baseline and progressive scans without changing stored bytes", () => {
  const progressive = wrap([...frame.toSpliced(1, 1, 0xc2), ...scan, ...scan]);
  const boundary = wrap([...frame.toSpliced(5, 4, 1, 224, 1, 224), ...scan]);
  for (const bytes of [sample, progressive, boundary]) {
    const before = bytes.slice();
    assert.equal(Thumbnails.validate(bytes), true);
    assert.deepEqual(bytes, before);
  }
});

test("validation rejects metadata, alternate formats, bad lengths, dimensions and missing markers", () => {
  const invalid = [null, sample.buffer, Array.from(sample), sample.slice(1), sample.slice(0, -1),
    new Uint8Array(49153), wrap(frame), wrap(scan), wrap([...frame, ...frame, ...scan]),
    wrap([...frame, ...scan.slice(0, 10)]), wrap([...frame, ...scan, 255, 217]),
    wrap([...frame.toSpliced(2, 2, 0, 0), ...scan]), wrap([...frame.toSpliced(5, 2, 0, 0), ...scan]),
    wrap([...frame.toSpliced(7, 2, 1, 225), ...scan]), wrap([...frame.toSpliced(1, 1, 195), ...scan]),
    wrap([...frame, ...scan.toSpliced(2, 2, 255, 255)])];
  for (const marker of [0xe0, 0xe1, 0xe2, 0xef, 0xfe]) {
    invalid.push(wrap([...metadata(marker), ...frame, ...scan]), wrap([...frame, ...scan, ...metadata(marker)]));
  }
  for (const bytes of invalid) assert.throws(() => Thumbnails.validate(bytes), /Invalid JPEG/);
});

function fixture({ duration = 3, stalled = false, bad = false, encode = true, oversized = false } = {}) {
  const elements = [], revoked = [], created = [], canvases = [], timers = new Map();
  class Media {
    set src(value) {
      this.url = value;
      if (!stalled) queueMicrotask(() => this.notify());
    }
    notify() {
      if (bad) this.onerror?.();
      else (this.onload || this.onloadedmetadata)?.();
    }
    removeAttribute() { this.url = null; }
  }
  class ImageElement extends Media {
    complete = true;
    naturalWidth = 240;
    naturalHeight = 960;
  }
  class VideoElement extends Media {
    duration = duration;
    readyState = 2;
    videoWidth = 720;
    videoHeight = 360;
    set currentTime(value) {
      this.seek = value;
      queueMicrotask(() => this.onseeked?.());
    }
    load() { this.released = true; }
  }
  function canvas() {
    const target = {
      getContext() {
        return {
          fillRect() {},
          drawImage() { target.dimensions = [target.width, target.height]; }
        };
      },
      toBlob(callback) {
        const bytes = oversized ? new Uint8Array(49153) : wrap([...metadata(0xe0), ...frame, ...metadata(0xfe), ...scan]);
        if (encode) callback(new Blob([bytes], {type:"image/jpeg"}));
      }
    };
    canvases.push(target);
    return target;
  }
  const api = runInNewContext(production + "\nThumbnails", {
    Blob, Uint8Array, DOMException, AbortController,
    HTMLImageElement: ImageElement, HTMLVideoElement: VideoElement,
    URL: {
      createObjectURL(blob) { created.push(blob); return "blob:local/" + created.length; },
      revokeObjectURL(url) { revoked.push(url); }
    },
    document: { createElement(tag) {
      if (tag === "canvas") return canvas();
      const media = tag === "video" ? new VideoElement() : new ImageElement();
      elements.push(media);
      return media;
    } },
    setTimeout(callback, delay) { timers.set(callback, delay); return callback; },
    clearTimeout(callback) { timers.delete(callback); }
  });
  return {api, elements, created, revoked, canvases, timers, VideoElement};
}

test("generation starts only on request and releases all URLs and canvases", async () => {
  const f = fixture();
  assert.equal(f.api.supports(image), true);
  await assert.rejects(f.api.generate(new File(["x"], "target.svg")), /Unsupported/);
  assert.equal(f.created.length, 0);
  assert.deepEqual(await f.api.generate(image), sample);
  assert.deepEqual(f.canvases[0].dimensions, [120, 480]);
  assert.equal(f.canvases[0].width, 0);
  assert.equal(f.elements[0].url, null);
  assert.deepEqual(f.revoked, ["blob:local/1"]);
  assert.equal(f.timers.size, 0);
});

test("video extraction seeks 10 percent up to ten seconds and never starts playback", async () => {
  for (const [duration, expected] of [[3, 0.3], [180, 10], [Infinity, undefined]]) {
    const f = fixture({duration});
    assert.deepEqual(await f.api.generate(video), sample);
    assert.equal(f.elements[0].seek, expected);
    assert.equal(f.elements[0].muted, true);
    assert.equal(f.elements[0].released, true);
    assert.deepEqual(f.canvases[0].dimensions, [480, 240]);
    assert.deepEqual(f.revoked, ["blob:local/1"]);
  }
});

test("capturing an existing video never changes playback or owns its URL", async () => {
  const f = fixture();
  const playing = new f.VideoElement();
  playing.url = "blob:preview";
  assert.deepEqual(await f.api.capture(playing), sample);
  assert.equal(playing.url, "blob:preview");
  assert.equal(playing.released, undefined);
  assert.equal(playing.seek, undefined);
  assert.deepEqual(f.created, []);
  assert.deepEqual(f.revoked, []);
  playing.readyState = 1;
  await assert.rejects(f.api.capture(playing), /Load an image/);
});

test("aborting queued, active and pre-cancelled jobs releases the lane without overlapping decoders", async () => {
  const f = fixture({stalled:true});
  const active = new AbortController(), queued = new AbortController();
  const first = f.api.generate(video, active.signal);
  const second = f.api.generate(image, queued.signal);
  const third = f.api.generate(image);
  await tick();
  assert.equal(f.elements.length, 1);
  queued.abort();
  await assert.rejects(second, {name:"AbortError"});
  assert.equal(f.elements.length, 1);
  active.abort();
  await assert.rejects(first, {name:"AbortError"});
  await tick();
  assert.equal(f.elements[0].onloadedmetadata, null);
  assert.equal(f.elements[0].released, true);
  assert.equal(f.elements.length, 2);
  f.elements[1].notify();
  assert.deepEqual(await third, sample);
  await assert.rejects(f.api.generate(video, active.signal), {name:"AbortError"});
  assert.equal(f.created.length, 2);
  assert.equal(f.revoked.length, 2);
  assert.equal(f.timers.size, 0);
});

test("decode errors and timeouts release browser resources, including a stalled encoder", async () => {
  const broken = fixture({bad:true});
  await assert.rejects(broken.api.generate(video), /decode/);
  assert.equal(broken.elements[0].released, true);
  assert.equal(broken.revoked.length, 1);
  for (const options of [{stalled:true}, {encode:false}]) {
    const f = fixture(options);
    const request = f.api.generate(image);
    await tick();
    assert.equal(f.timers.size, 1);
    for (const timeout of f.timers.keys()) timeout();
    await assert.rejects(request, {name:"TimeoutError"});
    assert.equal(f.elements[0].url, null);
    assert.equal(f.timers.size, 0);
    assert.equal(f.revoked.length, 1);
  }
});

test("an oversized encoder result has bounded retries and is never returned", async () => {
  const f = fixture({oversized:true});
  await assert.rejects(f.api.generate(video), /48 KiB/);
  assert.deepEqual(f.canvases.map(canvas => canvas.dimensions), [[480, 240], [320, 160], [240, 120]]);
  assert.ok(f.canvases.every(canvas => canvas.width === 0 && canvas.height === 0));
  assert.equal(f.revoked.length, 1);
});
