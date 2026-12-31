"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { File } = require("node:buffer");
const { readFileSync } = require("node:fs");
const { createContext, runInContext } = require("node:vm");
const Access = require("../access.js");
const FileCrypto = require("../vendor/crypto.js");
const Files = require("../library.js");
const Spaces = require("../spaces.js");
const Picker = require("../attachment-picker.js");
const {legacy, hybrid} = require("./lockrs.cjs");
const owner = "epix1qyqszqgpqyqszqgpqyqszqgpqyqszqgp8c0t28";
const reader = "epix1qgpqyqszqgpqyqszqgpqyqszqgpqyqszkufwp3";
const caller = "epix1talk58lw26c0cyrtuu8axptne2p6zf33s7xxwu";
const screenshot = () => new File(["picture"], "image.png", { type: "image/png" });
const settle = () => new Promise(resolve => setImmediate(resolve));
const manager = { content: { ...require("../content.json"), address: hybrid } };

function channel() {
  const messages = [];
  const port = {
    postMessage(message) { messages.push(structuredClone(message)); },
    close() { this.closed = true; }
  };
  const request = (files = []) => port.onmessage({data: {type: "request", files}});
  return {port, messages, request};
}

test("no response before verifying the manager, no caller swaps or concurrent requests", () => {
  const received = [];
  const session = new Picker.Session(files => received.push(files.length), () => {});
  const first = channel(), second = channel();
  session.bind(caller, first.port);
  assert.deepEqual(first.messages, []);
  session.authorize(new Spaces.Manager(() => {}, manager));
  assert.deepEqual(first.messages, [{type: "ready"}]);
  session.bind(legacy, second.port);
  assert.deepEqual(second.messages, [{type: "unavailable"}]);
  first.request();
  first.request([screenshot()]);
  assert.deepEqual(received, [0]);
  assert.deepEqual(first.messages.at(-1), {type: "cancel"});
  assert.equal(first.port.closed, true);
});

test("rejects malformed picker requests, extra fields, supplied paths and oversized batches", () => {
  const file = screenshot();
  for (const data of [
    { type: "request", files: [file], auto: true }, { type: "request", files: [{ name: "image.png" }] },
    { type: "request", files: [file], folder: "Public" }, { type: "request", files: Array(101).fill(file) },
    { type: "request", files: [new File([], "empty")] }, { type: "result", links: [] }
  ]) {
    const {port, messages} = channel();
    const session = new Picker.Session(assert.fail, () => {});
    session.authorize(new Spaces.Manager(() => {}, manager));
    session.bind(caller, port);
    port.onmessage({data});
    assert.equal(port.closed, true);
    assert.deepEqual(messages.at(-1), {type: "cancel"});
  }
});

function element(tag) {
  return {
    tag, children: [], parentElement: {}, textContent: "", value: "", isConnected: true,
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    setAttribute(key,value) { this[key] = value; },
    removeAttribute(key) { delete this[key]; },
    showModal() { this.open = true; },
    close() { this.open = false; }
  };
}

const flatten = element => [element, ...element.children.flatMap(flatten)];
const label = element => flatten(element).map(child => child.textContent).join(" ").trim();

function fixture() {
  const folder = { id: Access.id(), name: "Pictures", parent: null };
  const site = { content: {address: legacy}, auth_address: owner, xid_directory: "owner.epix",
    privatekey: true, settings: {own: true} };
  const files = ["image.png", "report.pdf"].map(name =>
    ({ name, folder: folder.id, id: Access.id(), created: 1, size: 15 }));
  const policy = Access.empty();
  const group = { id: Access.id(), name: "Team", members: [reader] };
  policy.groups.push(group);
  policy.folders.push({ id: Access.id(), name: "Shared", parent: null, groups: [group.id], people: [] });
  const uploads = [];
  const lockr = {
    own: true, address: legacy, usingXid: true, xid: site.xid_directory, signer: owner, site,
    catalog: { name: "Home", files, folders: [folder] }, raw: "revision-1", cmd: async () => site,
    readCatalog: async () => lockr.raw, announcements: [], contacts: [{author: reader, display_name: "team.epix"}],
    publicFolders: () => ({path: () => [folder]}), policy: () => policy,
    details: entry => ({name: entry.name, path: [folder], thumbnail: entry.thumbnail || entry.privatePicture}),
    lock() { this.seed = null; }, async refresh() {}, async loadFolder() {}, async prepareKeys() {},
    async upload(file, recipients, progress, options) {
      uploads.push({file, recipients, options});
      await progress(1, 1, "uploading");
      if (lockr.fail === file.name) throw new Error("Lost connection");
      if (lockr.wait) await lockr.wait;
      options.signal.throwIfAborted();
      lockr.raw += ".";
      const entry = { name: file.name, id: Access.id(), size: file.size, created: Date.now() };
      if (recipients) {
        entry.envelope = { boxes: [{},{}] };
        policy.files.push({id:entry.id, folder:options.folder, people:[], groups:[]});
      } else entry.folder = options.folder;
      if (options.thumbnail && !lockr.skipThumbnail) {
        entry[recipients ? "privatePicture" : "thumbnail"] = {id:Access.id()};
      }
      files.unshift(entry);
    }
  };
  return {lockr, uploads, folder, site, files, policy};
}

// Exercise the real app and picker together. Replace only the wrapper, DOM
// and owner storage, which have their own command and signing tests.
async function page({encrypted = false, clone = false, Thumbnails, resumable = true} = {}) {
  const fixtureData = fixture();
  const {lockr} = fixtureData;
  if (encrypted) Object.assign(lockr, {seed:"unlocked", activeAuthor:owner});
  const {port, messages, request} = channel();
  const nodes = new Map(), events = new Map();
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, element(id));
    return nodes.get(id);
  };
  const find = (id, tag) => flatten(get(id)).filter(n => n.tag === tag);
  const text = id => label(get(id));
  const click = async (name, id = "body", nth = 0) => {
    const button = find(id, "button").filter(item => label(item) === name)[nth];
    assert.ok(button && !button.disabled, "Missing button " + name + " in " + text(id) + " (" + text("notice") + ")");
    await button.onclick();
  };
  class Manager extends Spaces.Manager {
    async mine() { return [{address: legacy, content: {title:"Home"}}]; }
    async localName() { return null; }
    forOwner() { return lockr.cmd; }
  }
  const browser = createContext({
    document: { getElementById:get, createElement:element, createElementNS:(_,tag) => element(tag), body:element("body") },
    location:{search:"?pick=1"}, URL, URLSearchParams, AbortController, File, window:{}, performance,
    addEventListener(name, callback) { events.set(name,callback); },
    setTimeout(callback, ms) { return setTimeout(callback, ms).unref(); }, clearTimeout,
    FileCrypto, Access, Thumbnails, Spaces:{Manager}, FilePreview:{close() {}},
    Files:{...Files, Library: function () { return lockr; }},
    async requireXid() {},
    connectLockr(open, reset, frame, identity, sync, bind) {
      bind(caller, port);
      open(async command => {
        if (command === "serverInfo") return {file_upload: resumable};
        return clone ? lockr.site : manager;
      }, "http://localhost:42222");
    }
  });
  for (const file of ["attachment-picker.js", "app.js"]) {
    runInContext(readFileSync(require.resolve("../" + file), "utf8"), browser, {filename:file});
  }
  await settle();
  const choose = async (name = "Pictures") => { await click("Manage"); await click(name); };
  const review = () => click("Review attachments", "attachments");
  const submit = () => click("Upload and attach", "panel-body");
  const results = () => messages.filter(message => message.type === "result");
  return { ...fixtureData, port, messages, request, get, find, text, click, choose, review, submit, results, events };
}

test("a personal clone refuses the picker before it requests any files", async () => {
  const {messages, port} = await page({clone:true});
  assert.deepEqual(messages,[{type:"unavailable"}]);
  assert.equal(port.closed,true);
});

test("multiple existing files require review and only the confirmed links cross the port", async () => {
  const p = await page();
  p.request();
  await p.choose();
  await p.click("Select");
  await p.click("Select");
  await p.review();
  assert.deepEqual(p.messages,[{type:"ready"}]);
  assert.match(p.text("panel-body"),new RegExp(caller));
  assert.match(p.text("panel-body"),/Public · Anyone/);
  await p.click("Attach links","panel-body");
  assert.deepEqual(p.results(),[{type:"result", keepOpen:false,
    links:p.files.map(file => "epix://" + legacy + "/?file=" + file.id)}]);
  assert.equal(p.uploads.length,0);
  p.port.onmessage({data:{type:"done"}});
  assert.equal(p.port.closed,true);
});

test("paste, local selection and drop stage unique names, retry preserves completed links", async () => {
  const p = await page();
  p.request([screenshot()]);
  await p.choose();
  const element = p.find("attachments","input")[0];
  element.files = [screenshot()];
  element.onchange();
  p.events.get("drop")({dataTransfer:{files:[screenshot()]},preventDefault() {}});
  p.events.get("paste")({clipboardData:{files:[screenshot()]},preventDefault() {}});
  await p.review();
  assert.equal(p.uploads.length,0);
  assert.match(p.text("panel-body"),/image \(5\).png/);
  p.lockr.fail = "image (3).png";
  await p.submit();
  assert.equal(p.results().length,0);
  assert.equal(p.files.length,5);
  await p.click("Review and retry","attachments");
  assert.match(p.text("panel-body"),/Lost connection/);
  p.lockr.fail = null;
  await p.submit();
  assert.equal(p.results()[0].links.length,4);
  assert.deepEqual(p.uploads.map(item => item.file.name),
    ["image (2).png", "image (3).png", "image (4).png", "image (5).png", "image (3).png"]);
});

test("automatic uploads apply to the same draft, owner, folder and signed revision only", async () => {
  const p = await page();
  p.request([screenshot()]);
  await p.choose();
  await p.review();
  const opt = p.find("panel-body","input")[0];
  assert.ok(!opt.checked);
  opt.checked = true;
  await p.submit();
  assert.equal(p.results()[0].keepOpen,true);
  assert.match(p.text("attachments"),/Return to the editor/);
  p.request([screenshot()]);
  await settle();
  assert.equal(p.results().length,2);
  assert.equal(p.uploads[1].file.name,"image (3).png");
  p.lockr.raw = "external revision";
  p.request([screenshot()]);
  await settle();
  assert.equal(p.uploads.length,2);
  await p.review();
  p.site.auth_address = reader;
  await p.submit();
  assert.equal(p.uploads.length,2);
  assert.equal(p.results().length,2);
});

test("encrypted uploads show inherited readers and pass only the selected folder for inheritance", async () => {
  const p = await page({encrypted:true});
  p.request([screenshot()]);
  await p.choose("Shared");
  await p.review();
  assert.match(p.text("panel-body"), /Encrypted · You and .*team.epix/);
  await p.submit();
  assert.equal(p.uploads.length,1);
  assert.deepEqual(Array.from(p.uploads[0].recipients), []);
  assert.equal(p.uploads[0].options.folder,p.policy.folders[0].id);
  assert.equal(p.results().length,1);
  assert.doesNotMatch(JSON.stringify(p.messages),/image|owner|Shared|team|unlocked/);
});

test("cancelling from the editor interrupts the upload and cannot return a stale link", async () => {
  const p = await page();
  p.lockr.wait = Promise.withResolvers();
  const {promise,resolve} = p.lockr.wait;
  p.lockr.wait = promise;
  p.request([screenshot()]);
  await p.choose();
  await p.review();
  const job = p.submit();
  await settle();
  p.port.onmessage({data:{type:"cancel"}});
  resolve();
  await job;
  assert.ok(p.uploads[0].options.signal.aborted);
  assert.equal(p.results().length,0);
  assert.equal(p.port.closed,true);
});

test("an unsigned catalog change prevents even approved existing links from leaving Lockr", async () => {
  const p = await page();
  p.request();
  await p.choose();
  await p.click("Select");
  await p.review();
  p.lockr.readCatalog = async () => "updated externally";
  await p.click("Attach links","panel-body");
  assert.equal(p.results().length,0);
  assert.match(p.text("notice"),/Refresh and review/);
});

test("changing folders ends automatic approval and cancellation returns no new references", async () => {
  const p = await page();
  p.request([screenshot()]);
  await p.choose();
  await p.review();
  p.find("panel-body","input")[0].checked = true;
  await p.submit();
  await p.click("All folders");
  await p.click("Pictures");
  p.request([screenshot()]);
  await settle();
  assert.equal(p.uploads.length,1);
  await p.click("Cancel","attachments");
  assert.deepEqual(p.messages.at(-1),{type:"cancel"});
  assert.equal(p.results().length,1);
});

test("local owners without verified xID can confirm a public upload but cannot enable automatic mode", async () => {
  const p = await page();
  p.lockr.usingXid = false;
  p.site.xid_directory = p.lockr.xid = null;
  p.request([screenshot()]);
  await p.choose();
  await p.review();
  assert.equal(p.find("panel-body","input").length,0);
  await p.submit();
  assert.equal(p.results()[0].keepOpen,false);
});

test("revoking owner access during a request stops signing and no results are sent", async () => {
  const p = await page();
  p.request([screenshot()]);
  await p.choose();
  await p.review();
  p.site.privatekey = false;
  await p.submit();
  assert.equal(p.results().length,0);
  assert.equal(p.uploads.length,0);
});

const thumbnailInput = p => p.find("panel-body","label")
  .find(element => element.className === "choice thumbnail-choice")?.children[0];

test("picker thumbnail consent applies only to supported files in the reviewed batch", async () => {
  const generated = [];
  const jpeg = Uint8Array.of(1, 2, 3);
  const Thumbnails = {
    supports: file => file.type.startsWith("image/"),
    async generate(file, signal) {
      generated.push(file);
      assert.ok(!signal.aborted);
      return jpeg;
    }
  };
  const p = await page({Thumbnails, encrypted:true});
  p.request([screenshot(),new File(["notes"],"notes.txt")]);
  await p.choose("Shared");
  await p.review();
  assert.equal(generated.length,0);
  assert.equal(thumbnailInput(p).checked,false);
  assert.match(p.text("panel-body"),/Encrypted for the same readers/);
  p.find("panel-body","input")[0].checked = true;
  thumbnailInput(p).checked = true;
  await p.submit();
  assert.equal(p.results()[0].keepOpen,true);
  assert.equal(p.uploads[0].options.thumbnail,jpeg);
  assert.equal(p.uploads[1].options.thumbnail,undefined);
  p.request([screenshot()]);
  await settle();
  assert.equal(generated.length,1);
  assert.equal(p.uploads[2].options.thumbnail,undefined);
  assert.equal(p.results().length,2);
});

test("picker omits thumbnail controls on older nodes and never decodes unchecked uploads", async () => {
  for (const resumable of [false,true]) {
    const p = await page({Thumbnails:{supports:() => true,generate:assert.fail},resumable});
    p.request([screenshot()]);
    await p.choose();
    await p.review();
    assert.equal(!!thumbnailInput(p),resumable);
    await p.submit();
    assert.equal(p.uploads[0].options.thumbnail,undefined);
    assert.equal(p.results().length,1);
  }
});

test("picker warns on thumbnail decode and storage failures without repeating uploads", async () => {
  for (const failStorage of [false,true]) {
    const Thumbnails = {
      supports:() => true,
      async generate() {
        if (!failStorage) throw new Error("Decode failed");
        return Uint8Array.of(1, 2);
      }
    };
    const p = await page({Thumbnails});
    p.lockr.skipThumbnail = failStorage;
    p.request([screenshot()]);
    await p.choose();
    await p.review();
    thumbnailInput(p).checked = true;
    await p.submit();
    assert.equal(p.uploads.length,1);
    assert.equal(p.results().length,0);
    assert.match(p.text("panel-title"),/without thumbnails/);
    await p.click("Attach links","panel-body");
    assert.equal(p.results().length,1);
    assert.equal(p.uploads.length,1);
  }
});
