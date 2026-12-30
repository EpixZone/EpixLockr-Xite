"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { choices, prepare, prune } = require("../playback.js");
const cipher = require("../vendor/crypto.js");

const noop = () => {};
const caption = new TextEncoder().encode("WEBVTT\n\n00:00.000 --> 00:01.000\nExample\n");

function fixture() {
  const video = {
    id: "a".repeat(32), layout: 3, folder: "f".repeat(32), size: 9000,
    type: "video/webm", name: "sample.webm", sha512: "1".repeat(64)
  };
  const variant = { ...video, name: "low.webm", id: "b".repeat(32), sha512: "2".repeat(64) };
  const track = {
    ...video, name: "subtitles.vtt", type: "application/octet-stream", id: "c".repeat(32),
    layout: 4, size: caption.length, sha512: cipher.sha512(caption)
  };
  const alternative = { id: variant.id, sha512: variant.sha512, label: "240p" };
  const subtitles = { id: track.id, sha512: track.sha512, label: "English", lang: "en-US" };
  video.playback = { captions: [subtitles], sources: [alternative] };
  const files = [video, variant, track];
  const lockr = { catalog: { files }, openReader() { assert.fail("Unexpected media read"); } };
  return { video, variant, track, alternative, subtitles, lockr };
}

test("no paths, private targets, stale revisions or references outside the open folder", async () => {
  for (const fields of [
    { folder: "9".repeat(32) }, { path: "../other" }, { envelope: {} }, { sealed: "secret" },
    { auxiliary: "encrypted" }, { layout: undefined }, { sha512: "7".repeat(64) },
    { type: "text/html" }, { object: "a".repeat(32) }, { name: "conflict.zip" }
  ]) {
    const { lockr, video, variant, alternative } = fixture();
    Object.assign(variant, fields);
    const result = choices(lockr, video);
    assert.equal(result.captions.length, 1);
    assert.equal(result.sources.length, 0);
    await assert.rejects(prepare(lockr, video, { captions: [], sources: [alternative] }, noop), /public file/);
    prune(lockr.catalog);
    assert.equal(lockr.catalog.files[0].playback.sources.length, 0);
    assert.equal(video.playback.sources.length, 1);
  }
});

test("invalid WebVTT references stay out of the player without requesting their contents", async () => {
  for (const fields of [
    { name: "style.css" }, { type: "text/html" }, { size: 1048577 }, { size: 0 }, { envelope: {} }
  ]) {
    const { lockr, video, track } = fixture();
    Object.assign(track, fields);
    assert.equal(choices(lockr, video).captions.length, 0);
    await assert.rejects(prepare(lockr, video, video.playback, noop), /public file/);
  }
  const { lockr, video, track, subtitles } = fixture();
  track.size = 1048576;
  assert.equal(choices(lockr, video).captions.length, 1);
  for (const lang of ["", "e", "English language", "en--US", "fr-", "en" + "-abc".repeat(9)]) {
    subtitles.lang = lang;
    assert.equal(choices(lockr, video).captions.length, 0);
    await assert.rejects(prepare(lockr, video, video.playback, noop), /language code/);
  }
});

test("malformed choices do not suppress valid rows or allow duplicate labels and file IDs", async () => {
  const { lockr, video, variant, alternative } = fixture();
  const others = Array.from({ length: 8 }, (_, i) => {
    const file = { ...variant, id: String(i).repeat(32), name: "example-" + i + ".webm" };
    lockr.catalog.files.push(file);
    return { id: file.id, sha512: file.sha512, label: "Video " + i };
  });
  const set = sources => ({ captions: [], sources });
  assert.equal((await prepare(lockr, video, set(others), noop)).playback.sources.length, 8);
  for (const label of ["", "ORIGINAL", "Control\n", "\u202e", "x".repeat(41), "240P"]) {
    const bad = { ...others[0], label };
    video.playback = set([alternative, bad]);
    assert.equal(choices(lockr, video).sources.length, 1);
    await assert.rejects(prepare(lockr, video, video.playback, noop), /label/);
  }
  for (const bad of [
    set([alternative, ...others]), set([null]), set([{ ...alternative, url: "https://example.com" }]),
    set([alternative, { ...alternative, label: "copy" }]), set([{ ...alternative, id: video.id }]),
    { ...set([alternative]), command: "unsupported" }, { sources: "file" }
  ]) await assert.rejects(prepare(lockr, video, bad, noop));
  video.envelope = {};
  assert.deepEqual(choices(lockr, video), {});
});

test("cancel and post-read digest checks release the subtitle reader", async () => {
  const { lockr, video } = fixture();
  const signal = new AbortController();
  let closed = 0;
  lockr.openReader = () => {
    const stop = new AbortController();
    stop.signal.addEventListener("abort", () => closed++);
    return {
      signal: stop.signal, close: () => stop.abort(),
      read: () => Promise.resolve(Uint8Array.of(1))
    };
  };
  const { captions } = choices(lockr, video);
  const request = captions[0].read(signal.signal);
  signal.abort();
  await assert.rejects(request, { name: "AbortError" });
  await assert.rejects(captions[0].read(), /changed/);
  assert.equal(closed, 2);
});
