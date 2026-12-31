"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const { randomBytes } = require("node:crypto");
const { resolveObjectURL } = require("node:buffer");
const Files = require("../library.js");
const { hybrid } = require("./lockrs.cjs");

const file = randomBytes(16).toString("hex");
const share = "v1." + randomBytes(88).toString("base64url");
const search = "?file=" + file + "&share=" + share;

test("password links keep one complete token and file ID across EpixNet ports", () => {
  const url = "epix://" + hybrid + "/";
  assert.deepEqual(Files.parseLink(url + search), { address: hybrid, file, share });
  const params = new URLSearchParams(search + "&wrapper_nonce=test");
  assert.deepEqual(Files.passwordRequest(params), { file, share });
  assert.equal(Files.passwordRequest(new URLSearchParams("file=" + file)), null);
  for (const suffix of ["?share=" + share, search.slice(0, -1), search + "&file=" + file,
    search + "&share=" + share, search + "&share=", "?file=" + file + "&share="]) {
    assert.throws(() => Files.parseLink(url + suffix), /Invalid password link/);
  }
});

function element(tag) {
  return {
    tag, children: [], value: "", textContent: "", isConnected: true,
    removeAttribute(name) { delete this[name]; },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    showModal() { this.open = true; },
    close() { this.open = false; },
    focus() {}, select() {}
  };
}

function all(node) {
  return [node, ...node.children.flatMap(all)];
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test("the guest view needs no xID, allows retry and clears access on close", async () => {
  const nodes = new Map();
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, element(id));
    return nodes.get(id);
  };
  const document = { getElementById: get, querySelector: get, createElement: element, body: element("body") };
  let locked = 0, attempts = 0, thumbnailReads = 0;
  const secret = randomBytes(18).toString("base64url");
  const visitor = {
    address: hybrid,
    async unlockPasswordFile(token, value) {
      assert.equal(token, share);
      if (!attempts++) throw new Error("Incorrect password");
      assert.equal(value, secret);
      return { name: "Guest photo.png", type: "image/png", thumbnail: {id:"private"} };
    },
    async readThumbnail(entry) {
      assert.equal(entry.id, file);
      thumbnailReads++;
      return Uint8Array.of(1, 2, 3);
    },
    lock() { locked++; }
  };
  const commands = [];
  const browser = {
    document, location: { search }, Blob, URL, URLSearchParams, window: {}, addEventListener() {},
    setTimeout: (...args) => setTimeout(...args).unref(), clearTimeout, FilePreview: { close() {} },
    Files: { ...Files, Library: { async passwordGuest(cmd, id) {
      assert.equal(id, file);
      return { visitor, entry: { id, size: 10, envelope: {} } };
    } } },
    connectLockr: ready => ready(command => commands.push(command), "http://localhost:42231")
  };
  runInNewContext(readFileSync(require.resolve("../app.js"), "utf8"), browser);
  await settle();
  const body = get("panel-body");
  const controls = tag => all(body).filter(child => child.tag === tag);
  const labels = () => controls("button").map(button => button.children[0]?.textContent || button.textContent);
  const [phrase] = controls("input");
  assert.equal(phrase.type, "password");
  for (const input of ["wrong file password", secret]) {
    phrase.value = input;
    controls("form")[0].onsubmit({ preventDefault() {} });
    await settle();
    assert.equal(phrase.value, "");
    if (attempts === 1) assert.equal(get("notice").textContent, "Incorrect password");
  }
  assert.equal(get("panel-title").textContent, "Guest photo.png");
  assert.deepEqual(labels(), ["View image", "Download", "Lock file", "Show thumbnail"]);
  assert.equal(thumbnailReads, 0);
  await controls("button").at(-1).onclick();
  assert.equal(thumbnailReads, 1);
  const thumbnail = controls("img")[0];
  const url = thumbnail.src;
  assert.match(url, /^blob:/);
  await controls("button")[2].onclick();
  assert.equal(thumbnail.src, undefined);
  assert.equal(resolveObjectURL(url), undefined);
  assert.equal(locked, 1);
  assert.equal(get("panel").open, false);
  assert.equal(body.children.length, 0);
  assert.deepEqual(commands, []);
});
