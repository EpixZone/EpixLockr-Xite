"use strict";

// EPIX_BROWSER_TEST_TOOLS=/path/to/node_modules EPIX_TEST_FFMPEG=/path/to/ffmpeg node tests/playback.browser.cjs
// Generate silent VP8 and PCM clips locally. Real media elements load through
// Lockr's range reader and production worker, never through a raw file URL.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { tmpdir } = require("node:os");
const { contentURL } = require("./lockrs.cjs");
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
  ], {input: Buffer.concat(new Array(120).fill(Buffer.from(jpeg, "base64")))});
  return fs.readFileSync(output, "base64");
}

function silence() {
  // Twenty seconds of unsigned, mono 8-bit PCM at 8 kHz.
  const wav = Buffer.alloc(44 + 20 * 8000, 128);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  return wav.toString("base64");
}

function start({ original, low, audio }) {
  const bytes = encoded => Uint8Array.from(atob(encoded), c => c.codePointAt(0));
  const data = new Map();
  const files = [];
  function file(name, body, transport) {
    const type = Files.media("", name);
    const entry = { name, type, layout: 4, id: Access.id(), size: body.length, sha512: FileCrypto.sha512(body) };
    data.set(ObjectStore.path(null, entry), {entry, body, transport});
    files.push(entry);
    return entry;
  }
  const main = file("movie.webm", bytes(original), "quic");
  const small = file("low.webm", bytes(low), "tcp");
  const bad = file("unavailable.webm", new Uint8Array(64), "tcp");
  const sound = file("silence.wav", bytes(audio), "i2p");
  const subtitles = file("sample.vtt", new TextEncoder().encode("WEBVTT\n\n00:00.000 --> 00:05.000\nTest cue\n"));
  main.playback = {
    captions: [{ id: subtitles.id, sha512: subtitles.sha512, lang: "en", label: "English" }],
    sources: [small, bad].map(({ id, sha512, name }) => ({ id, sha512, label: name }))
  };
  window.reads = [];
  window.unavailable = new Set([main.name, sound.name]);
  window.attempts = [];
  const lockr = new Files.Library(async (command, params) => {
    const {inner_path, offset, length} = params;
    if (command === "fileNeed" && inner_path.endsWith("/content.json")) return "ok";
    const {entry, body, transport} = data.get(inner_path);
    const {size, sha512} = entry;
    if (command === "optionalFileInfo") return {size, sha512, is_downloaded: true};
    if (command === "fileTransferStats") {
      const groups = Math.ceil(size / 16384);
      const map = "h".repeat(groups);
      const availability = {size, have: size, age: 1, map};
      return {size, have: size, chunks: {groups, map}, peers: [{peer: "private-endpoint", transport, availability}]};
    }
    if (command !== "fileReadRange" || params.sha512 !== sha512 || !params.mirror) throw new Error("Unexpected read");
    window.reads.push(entry.name);
    window.attempts.push([entry.name, offset, length]);
    if (window.unavailable.has(entry.name)) throw new Error("Verified file range unavailable");
    return btoa(Array.from(body.subarray(offset, offset + length), byte => String.fromCodePoint(byte)).join(""));
  });
  lockr.catalog = {files};
  window.activeReaders = new Set();
  const open = lockr.openReader.bind(lockr);
  lockr.openReader = (...args) => {
    const reader = open(...args);
    window.activeReaders.add(reader);
    reader.signal.addEventListener("abort", () => window.activeReaders.delete(reader), {once: true});
    return reader;
  };
  const container = document.querySelector(".preview");
  window.selectedSources = [];
  container.addEventListener("playbacksource", event => window.selectedSources.push(event.detail.name));
  window.openAudio = () => FilePreview.open(lockr, sound, sound, container);
  FilePreview.open(lockr, main, main, container);
}

async function ready(page, width, time) {
  await page.waitForFunction(({width, time}) => {
    const player = document.querySelector(width ? "video" : "audio");
    return player?.readyState >= 2 && !player.seeking && (!width || player.videoWidth === width) &&
      (time === undefined || Math.abs(player.currentTime - time) < 0.01);
  }, {width, time});
}

// Use the visible controls, including the branded play button. Browser
// controls or a bare, unstyled collection of elements must not pass.
async function transport(page, width) {
  const shell = page.locator(".epix-playback");
  const player = shell.locator(width ? "video" : "audio");
  const button = name => shell.getByRole("button", {name, exact: true});
  assert.equal(await player.evaluate(node => node.controls), false);
  assert.equal(await shell.evaluate(node => getComputedStyle(node).colorScheme), "dark");
  assert.equal(await shell.locator(".ep-play svg.ep-mark").isVisible(), true);
  if (!await player.evaluate(node => node.paused)) await button("Pause").click();
  if (width) await shell.locator(".ep-badge svg.ep-mark").waitFor();
  const start = await player.evaluate(node => node.currentTime);
  await button("Play").click();
  await page.waitForFunction(previous => {
    const media = document.querySelector("video, audio");
    return !media.paused && media.currentTime > previous + 0.1;
  }, start);
  await button("Pause").click();
  assert.equal(await player.evaluate(node => node.paused), true);
  await button("Mute").click();
  assert.equal(await player.evaluate(node => node.muted), true);
  await button("Unmute").click();
  assert.equal(await player.evaluate(node => node.muted), false);
  await shell.getByLabel("Playback speed").selectOption("1.5");
  assert.equal(await player.evaluate(node => node.playbackRate), 1.5);
  await shell.getByRole("slider", {name: "Seek"}).fill("1.5");
  await ready(page, width, 1.5);
  await button("Forward 10 seconds").click();
  await ready(page, width, 11.5);
  await button("Back 10 seconds").click();
  await ready(page, width, 1.5);
  assert.match(await shell.locator(".ep-time").innerText(), /^0:01 \/ 0:20/);
}

// Each source reports a different transport. Verify that changing the
// resolution also switches the active file in the live transfer panel.
async function checkPeers(page, protocol) {
  const shell = page.locator(".epix-playback");
  const toggle = shell.locator(".ep-transfer-toggle");
  const panel = shell.locator(".ep-transfer");
  assert.equal(await panel.isHidden(), true);
  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  await panel.getByText("Peer 1 " + protocol + " · 100% of file", {exact: false}).waitFor();
  assert.doesNotMatch(await panel.innerText(), /private-endpoint/);
  assert.match(await panel.locator(".ep-summary").innerText(), /chunks?/);
  assert.equal(await panel.locator(".ep-chunks").isVisible(), true);
  assert.equal(await panel.locator(".ep-peer-map").isVisible(), true);
  assert.equal(await panel.locator(".ep-spark").isVisible(), true);
  const reads = panel.locator(".ep-metric").filter({hasText: "Preview requests"});
  assert.ok(Number(await reads.locator(".ep-value").innerText()) > 0);
  await panel.getByRole("button", {name: "Close transfer details"}).click();
  assert.equal(await panel.isHidden(), true);
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
}

async function closePreview(page) {
  await page.evaluate(() => FilePreview.close());
  assert.equal(await page.evaluate(() => window.activeReaders.size), 0);
  assert.equal(await page.locator(".epix-playback").count(), 0);
}

// Simulate a peer becoming available without replacing the player, changing
// its source, or pressing Play again. Keep the actual worker and range reader.
async function restorePeer(page, name, width) {
  const status = page.locator(".preview > small");
  await status.filter({hasText: "Waiting for a peer."}).waitFor();
  const source = await page.evaluate(name => {
    window.unavailable.delete(name);
    return document.querySelector("video, audio").src;
  }, name);
  await ready(page, width);
  await status.waitFor({state: "hidden"});
  assert.equal(await page.locator("video, audio").evaluate(media => media.src), source);
  const attempts = await page.evaluate(name => window.attempts.filter(([file]) => file === name), name);
  assert.deepEqual(attempts[1], attempts[0]);
}

async function verifyVideo(page, dir) {
  await page.evaluate(start, {original: await movie(page, dir, 320), low: await movie(page, dir, 160), audio: silence()});
  await restorePeer(page, "movie.webm", 320);
  assert.deepEqual(await page.evaluate(() => [...new Set(window.reads)]), ["movie.webm"]);
  const player = page.locator("video");
  await transport(page, 320);
  await checkPeers(page, "QUIC");
  assert.deepEqual(await page.evaluate(() => [...new Set(window.reads)]), ["movie.webm"]);
  const captions = page.locator(".ep-subtitles");
  const quality = page.locator(".ep-quality");
  await captions.selectOption({label: "English"});
  await page.waitForFunction(() => document.querySelector("track")?.track.activeCues?.[0]?.text === "Test cue");
  await quality.selectOption({label: "low.webm"});
  await ready(page, 160, 1.5);
  await checkPeers(page, "TCP");
  const state = () => player.evaluate(node => [node.paused, node.currentTime, node.playbackRate, node.textTracks[0].mode]);
  assert.deepEqual(await state(), [true, 1.5, 1.5, "showing"]);
  await quality.selectOption({label: "unavailable.webm"});
  await ready(page, 320, 1.5);
  await checkPeers(page, "QUIC");
  assert.deepEqual(await state(), [true, 1.5, 1.5, "showing"]);
  assert.equal(await quality.inputValue(), "0");
  assert.equal(await page.evaluate(() => window.activeReaders.size), 1);
  assert.deepEqual(await page.evaluate(() => window.selectedSources), ["low.webm", "unavailable.webm", "movie.webm"]);
  // Switching away while a rendition waits for bytes must keep the
  // original paused, with no lingering reader or retry message.
  await page.evaluate(() => { window.unavailable.add("low.webm"); });
  await quality.selectOption({label: "low.webm"});
  await page.locator(".preview > small").filter({hasText: "Waiting for a peer."}).waitFor();
  await quality.selectOption("0");
  await ready(page, 320, 1.5);
  await page.locator(".preview > small").waitFor({state: "hidden"});
  assert.deepEqual(await state(), [true, 1.5, 1.5, "showing"]);
  assert.equal(await page.evaluate(() => window.activeReaders.size), 1);
  await captions.selectOption("0");
  assert.equal(await page.locator("track").count(), 0);
  await closePreview(page);
}

async function verifyAudio(page) {
  await page.setViewportSize({width: 390, height: 820});
  await page.evaluate(() => { window.reads = []; window.openAudio(); });
  await restorePeer(page, "silence.wav");
  await transport(page);
  await checkPeers(page, "I2P");
  assert.equal(await page.locator(".ep-badge, .ep-fullscreen, .ep-quality, .ep-subtitles").count(), 0);
  assert.deepEqual(await page.evaluate(() => [...new Set(window.reads)]), ["silence.wav"]);
  assert.ok(await page.locator(".epix-playback").evaluate(node => node.scrollWidth <= node.clientWidth));
  await closePreview(page);
}

async function main() {
  const scripts = ["vendor/crypto.js", "vendor/epix-playback.js", "access.js", "identity.js", "catalog-tree.js", "folder-store.js",
    "folder-shares.js", "public-folders.js", "object-store.js", "thumbnails.js", "thumbnail-store.js",
    "playback.js", "sales.js", "library.js", "preview.js"];
  const index = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const styles = index.match(/<link rel="stylesheet" [^>]*>/g).join("");
  const assets = new Map([...scripts, "preview-worker.js", "style.css", "vendor/epix-files.css"].map(name =>
    ["/" + name, fs.readFileSync(path.join(__dirname, "..", name))]));
  const server = http.createServer((req, res) => {
    if (req.url === "/") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      const preview = '<dialog open><div id="panel-body"><div class="preview"></div></div></dialog>';
      return res.end("<!doctype html>" + styles + preview + scripts.map(name => '<script src="/' + name + '"></script>').join(""));
    }
    if (!assets.has(req.url)) return res.writeHead(404).end();
    res.setHeader("Content-Type", req.url.endsWith(".css") ? "text/css" : "application/javascript");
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
    await page.goto(contentURL(server).href);
    assert.deepEqual(errors, []);
    await verifyVideo(page, dir);
    await verifyAudio(page);
    assert.deepEqual(errors, []);
    console.log("Lockr passed automatic peer recovery, EpixFrame audio and video controls, seeking, peer details, subtitles, quality, fallback and reader cleanup.");
  } finally {
    await browser.close();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
