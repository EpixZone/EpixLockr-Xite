"use strict";

// EPIX_BROWSER_TEST_TOOLS=/path/to/node_modules EPIX_TEST_FFMPEG=/path/to/ffmpeg node tests/playback.browser.cjs
// Generate two short, silent VP8 streams from local canvas frames. Real media
// elements load through the production worker, never through a raw file URL.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { tmpdir } = require("node:os");
const { hybrid } = require("./lockrs.cjs");
const tools = process.env.EPIX_BROWSER_TEST_TOOLS;
const { chromium } = require(tools ? path.join(tools, "playwright") : "playwright");

async function movie(page, dir, width) {
  const jpeg = await page.evaluate(w => {
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = w / 2;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#397f62";
    ctx.fillRect(0, 0, w, w / 2);
    return canvas.toDataURL("image/jpeg").split(",")[1];
  }, width);
  const output = path.join(dir, width + ".webm");
  execFileSync(process.env.EPIX_TEST_FFMPEG || "ffmpeg", [
    "-v", "error", "-f", "image2pipe", "-vcodec", "mjpeg", "-r", "6", "-i", "pipe:0",
    "-pix_fmt", "yuv420p", "-vcodec", "libvpx", "-g", "1", "-f", "webm", output
  ], {input: Buffer.concat(Array(36).fill(Buffer.from(jpeg, "base64")))});
  return fs.readFileSync(output, "base64");
}

function start({ original, low }) {
  const bytes = encoded => Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
  const open = new Set();
  const data = new Map();
  const files = [];
  function file(name, body) {
    const type = name.endsWith("webm") ? "video/webm" : "application/octet-stream";
    const entry = { name, type, layout: 4, id: Access.id(), size: body.length, sha512: FileCrypto.sha512(body) };
    data.set(entry, body);
    files.push(entry);
    return entry;
  }
  const main = file("movie.webm", bytes(original));
  const small = file("low.webm", bytes(low));
  const bad = file("unavailable.webm", new Uint8Array(64));
  const subtitles = file("sample.vtt", new TextEncoder().encode("WEBVTT\n\n00:00.000 --> 00:05.000\nTest cue\n"));
  main.playback = {
    captions: [{ id: subtitles.id, sha512: subtitles.sha512, lang: "en", label: "English" }],
    sources: [small, bad].map(({ id, sha512, name }) => ({ id, sha512, label: name }))
  };
  window.reads = [];
  window.activeReaders = open;
  const lockr = {
    catalog: { files },
    details: item => item,
    async openPublic() {},
    openReader(entry) {
      const stop = new AbortController();
      open.add(entry);
      return {
        signal: stop.signal,
        size: entry.size,
        async read(from, to) {
          stop.signal.throwIfAborted();
          window.reads.push(entry.name);
          return data.get(entry).slice(from, to);
        },
        close() { open.delete(entry); stop.abort(); }
      };
    }
  };
  const container = document.querySelector("main");
  window.selectedSources = [];
  container.addEventListener("playbacksource", event => window.selectedSources.push(event.detail.name));
  FilePreview.open(lockr, main, main, container);
}

async function verify(page, dir) {
  await page.evaluate(start, {original: await movie(page, dir, 320), low: await movie(page, dir, 160)});
  const ready = width => page.waitForFunction(expected => {
    const player = document.querySelector("video");
    return player?.videoWidth === expected && player.readyState >= 2 && !player.seeking;
  }, width);
  await ready(320);
  assert.deepEqual(await page.evaluate(() => [...new Set(window.reads)]), ["movie.webm"]);
  const player = page.locator("video");
  await player.evaluate(node => { node.pause(); node.currentTime = 1.5; node.playbackRate = 1.5; });
  await ready(320);
  const captions = page.locator(".ep-subtitles");
  const quality = page.locator(".ep-quality");
  await captions.selectOption({label: "English"});
  await page.waitForFunction(() => document.querySelector("track")?.track.activeCues?.[0]?.text === "Test cue");
  await quality.selectOption({label: "low.webm"});
  await ready(160);
  const state = () => player.evaluate(node => [node.paused, node.currentTime, node.playbackRate, node.textTracks[0].mode]);
  assert.deepEqual(await state(), [true, 1.5, 1.5, "showing"]);
  await quality.selectOption({label: "unavailable.webm"});
  await ready(320);
  assert.deepEqual(await state(), [true, 1.5, 1.5, "showing"]);
  assert.equal(await quality.inputValue(), "0");
  assert.equal(await page.evaluate(() => window.activeReaders.size), 1);
  assert.deepEqual(await page.evaluate(() => window.selectedSources), ["low.webm", "unavailable.webm", "movie.webm"]);
  await captions.selectOption("0");
  assert.equal(await page.locator("track").count(), 0);
  await page.evaluate(() => FilePreview.close());
  assert.equal(await page.evaluate(() => window.activeReaders.size), 0);
}

async function main() {
  const scripts = ["vendor/crypto.js", "vendor/epix-playback.js", "access.js", "identity.js", "folder-store.js",
    "folder-shares.js", "public-folders.js", "object-store.js", "thumbnails.js", "thumbnail-store.js",
    "playback.js", "library.js", "preview.js"];
  const assets = new Map([...scripts, "preview-worker.js"].map(name =>
    ["/" + name, fs.readFileSync(path.join(__dirname, "..", name))]));
  const server = http.createServer((req, res) => {
    if (req.url === "/") {
      res.setHeader("Content-Type", "text/html");
      return res.end("<!doctype html><main></main>" + scripts.map(name => '<script src="/' + name + '"></script>').join(""));
    }
    if (!assets.has(req.url)) return res.writeHead(404).end();
    res.setHeader("Content-Type", "application/javascript");
    res.end(assets.get(req.url));
  });
  const dir = fs.mkdtempSync(path.join(tmpdir(), "lockr-playback-"));
  const browser = await chromium.launch(process.env.EPIX_CHROMIUM
    ? {executablePath: process.env.EPIX_CHROMIUM} : {});
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto("http://" + hybrid + ".localhost:" + server.address().port + "/");
    assert.deepEqual(errors, []);
    await verify(page, dir);
    assert.deepEqual(errors, []);
    console.log("Lockr preview passed subtitles, paused quality switch, fallback, reader release and lazy reads.");
  } finally {
    await browser.close();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
