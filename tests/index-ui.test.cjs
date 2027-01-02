"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const Files = require("../library.js");
const IndexPolicy = require("../index-policy.js");
const PublicCatalog = require("../public-catalog.js");
const { Manager } = require("../spaces.js");
const { legacy, hybrid } = require("./lockrs.cjs");
const content = { ...require("../content.json"), address: require("../scripts/starter/content.json").address };
const listing = { name: "Orbit Lockr", address: hybrid };
const voter = { xid_directory: "reader.epix", auth_address: legacy };
const settle = () => new Promise(resolve => setImmediate(resolve));

function element(tag) {
  return {
    tag, children: [], textContent: "",
    get childElementCount() { return this.children.length; },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    cloneNode() { return element(tag); },
    setAttribute() {},
    removeAttribute(key) { delete this[key]; },
    showModal() { this.open = true; },
    close() { this.open = false; }
  };
}

function all(node) {
  return [node, ...node.children.flatMap(all)];
}

async function page() {
  const nodes = new Map();
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, element(id));
    return nodes.get(id);
  };
  const find = (id, tag) => all(get(id)).filter(node => node.tag === tag);
  const text = id => all(get(id)).map(node => node.textContent).join(" ");
  const click = async (label, id = "body") => {
    const button = find(id, "button").find(node => all(node).some(child => child.textContent === label));
    assert.ok(button, "Missing button: " + label);
    await button.onclick();
  };

  const index = { entries: [listing], requests: [], submissions: [], votes: [], counts: new Map(), selected: null,
    itemVotes: false, fileVotes: [] };
  async function host(command) {
    if (command === "siteInfo") return { content, ...index.selected };
    if (command === "certXid") {
      index.selected = voter;
      return;
    }
    assert.fail("Unexpected wrapper command: " + command);
  }
  // Keep the real listing recheck and ballot lookup. Only the network reads
  // and the vote writer are replaced.
  class Directory extends Manager {
    async explore(add = false) {
      index.requests.push(add);
      this.moderation = null;
      if (index.error) throw new Error(index.error);
      if (add) index.entries = [listing];
      this.moderation = {
        site: await host("siteInfo"), counts: index.counts, entries: index.entries, itemVotes: index.itemVotes,
        moderation: index.moderation, canSetModeration: index.canSetModeration,
        setModeration(enabled) {
          index.moderation = enabled;
          return index.published !== false;
        },
        voteFile(address, id, reason) {
          index.fileVotes.push({ address, id, reason });
          if (index.voteError) throw new Error(index.voteError);
          index.counts.set(IndexPolicy.fileKey(address, id), { own: reason, total: 1, remove: Number(reason !== "keep") });
          return "ok";
        }
      };
      return index.entries;
    }
    async mine() {
      return [{ address: hybrid, content: { title: "Personal" } }];
    }
    async publishListing(address, name) {
      index.submissions.push({ address, name });
      index.entries = name === null ? [] : [{ address, name, xid: voter.xid_directory }];
    }
    async vote(item, reason) {
      index.votes.push({ item, reason });
      if (index.voteError) throw new Error(index.voteError);
      index.counts.set(IndexPolicy.targetKey(item.address), { own: reason, total: 1, remove: 1 });
      return "ok";
    }
  }
  let onSync, onIdentity;
  const timers = new Set();
  const previews = [];
  const FilePreview = {
    open(lockr, entry) {
      const reader = lockr.openReader(entry);
      previews.push(reader);
      return reader.signal;
    },
    close() { previews.at(-1)?.close(); }
  };
  const browser = {
    document: { getElementById: get, querySelector: get, createElement: element, body: element("body"),
      createElementNS: (_, tag) => element(tag) },
    location: { search: "" }, URL, URLSearchParams, window: {}, addEventListener() {},
    setTimeout(fn) {
      const timer = () => fn();
      timers.add(timer);
      return timer;
    },
    clearTimeout(fn) { timers.delete(fn); },
    FilePreview, Files, IndexPolicy, Spaces: { Manager: Directory }, async requireXid() {},
    connectLockr(ready, reset, window, identityChanged, syncChanged) {
      onSync = syncChanged;
      onIdentity = identityChanged;
      ready(host, "http://localhost:42231");
    }
  };
  runInNewContext(readFileSync(require.resolve("../app.js"), "utf8"), browser);
  await settle();
  async function notify(address, event = "community_index", content, path = true) {
    if (address) onSync({ address, event: [event, path], content });
    for (const fn of [...timers]) {
      if (timers.delete(fn)) fn();
    }
    await settle();
  }
  return { get, find, text, click, index, notify, onIdentity, previews };
}

test("Explore waits for opt-in, selects an xID and refreshes after a vote", async () => {
  const { get, find, text, click, index } = await page();
  assert.deepEqual(index.requests, []);
  index.entries = null;
  await click("Explore Lockrs", "navigation");
  assert.deepEqual(index.requests, [false]);
  await click("Add index");
  assert.deepEqual(index.requests, [false, true]);
  await click("Select xID to vote");
  assert.match(text("account"), /reader\.epix/);
  assert.deepEqual(index.votes, []);
  await click("Vote");
  assert.match(text("panel-body"), /Vote as reader\.epix/);
  const [choice] = find("panel-body", "select");
  assert.ok(choice.required);
  assert.ok(choice.children.some(option => option.value === "scam"));
  choice.value = "scam";
  const before = index.requests.length;
  find("panel-body", "form")[0].onsubmit({ preventDefault() {} });
  await settle();
  assert.deepEqual(index.votes, [{ item: listing, reason: "scam" }]);
  assert.equal(index.requests.length, before + 1);
  assert.equal(get("panel").open, false);
  assert.match(text("notice"), /Vote signed/);
  assert.match(text("body"), /You voted · Scam or phishing/);
  assert.doesNotMatch(text("body"), /\bVote\b/);
});

test("a failed vote refreshes the list without reporting a successful vote", async () => {
  const { get, find, text, click, index } = await page();
  index.selected = voter;
  await click("Explore Lockrs", "navigation");
  await click("Vote");
  index.entries = [];
  index.voteError = "This listing has been removed.";
  find("panel-body", "select")[0].value = "keep";
  find("panel-body", "form")[0].onsubmit({ preventDefault() {} });
  await settle();
  assert.deepEqual(index.votes, [{ item: listing, reason: "keep" }]);
  assert.equal(get("panel").open, false);
  assert.equal(text("notice"), index.voteError);
  assert.match(text("body"), /No Lockrs to show/);
  assert.doesNotMatch(text("body"), /Orbit Lockr/);
});

test("index events close a stale link and hide listings on verification failure", async () => {
  const { get, find, text, click, index, notify } = await page();
  await click("Explore Lockrs", "navigation");
  assert.equal(find("body", "a").length, 0);
  await click("Open Lockr");
  assert.equal(find("panel-body", "a")[0].href, "/" + hybrid + "/");
  index.error = "Unverified index";
  await notify(hybrid);
  assert.equal(get("panel").open, true);
  await notify(content.lockr_directory);
  assert.equal(get("panel").open, false);
  assert.equal(find("panel-body", "a").length, 0);
  assert.equal(find("body", "button").length, 0);
  assert.doesNotMatch(text("body"), /Orbit Lockr/);
  assert.match(text("notice"), /Unverified index/);
  index.error = null;
  await click("Refresh", "actions");
  assert.match(text("body"), /Orbit Lockr/);
});

test("a withdrawn listing cannot be opened between refreshes", async () => {
  const { get, find, text, click, index } = await page();
  await click("Explore Lockrs", "navigation");
  index.entries = [];
  await click("Open Lockr");
  assert.equal(get("panel").open, false);
  assert.equal(find("panel-body", "a").length, 0);
  assert.match(text("body"), /No Lockrs to show/);
  assert.match(text("notice"), /no longer available/);
});

test("listing and withdrawing a personal Lockr require explicit confirmation", async () => {
  const { find, text, click, index } = await page();
  index.selected = voter;
  index.entries = [];
  await click("Explore Lockrs", "navigation");
  await click("List a Lockr", "actions");
  assert.match(text("panel-body"), /reader\.epix/);
  const [select] = find("panel-body", "select");
  select.value = select.children[0].value;
  select.onchange();
  assert.ok(text("panel-body").includes(hybrid));
  find("panel-body", "input")[0].value = "  Travel  ";
  assert.deepEqual(index.submissions, []);
  find("panel-body", "form")[0].onsubmit({ preventDefault() {} });
  await settle();
  assert.match(text("body"), /Listed by reader\.epix/);
  await click("Withdraw");
  assert.deepEqual(index.submissions, [{ address: hybrid, name: "Travel" }]);
  await click("Withdraw listing", "panel-body");
  await settle();
  assert.deepEqual(index.submissions[1], { address: hybrid, name: null });
  assert.match(text("body"), /No Lockrs to show/);
});

const folder = { name: "Photos", id: "a".repeat(32), parent: null };
const subfolder = { name: "Summer", id: "b".repeat(32), parent: folder.id };
const unfiled = { id: "c".repeat(32), folder: null, name: "Guide.pdf", type: "application/pdf", size: 2048 };
const guideKey = IndexPolicy.fileKey(hybrid, unfiled.id);
const removed = { removed: true, total: 13, remove: 10 };

async function publicPage(t) {
  const ui = await page();
  const { index, click } = ui;
  index.itemVotes = true;
  const catalog = {
    revision: "one", modified: 11, requests: [], reads: [], rows: [unfiled], folders: [folder, subfolder],
    async files(id) {
      this.reads.push(id);
      await this.delay;
      return this.rows.filter(row => row.folder === id);
    }
  };
  // Keep the manager's actual verification, visibility and voting paths.
  // Replace only the remote metadata reader.
  t.mock.method(PublicCatalog, "open", async (_, address, grant = true) => {
    assert.equal(address, hybrid);
    catalog.requests.push(grant);
    if (catalog.error) throw new Error(catalog.error);
    return catalog;
  });
  async function browse() {
    await click("Explore Lockrs", "navigation");
    await click("Browse public files");
    await click("View public folders", "panel-body");
  }
  return { ...ui, catalog, browse };
}

test("file browsing requires a capable index and separate approval before a source read", async t => {
  const { index, catalog, get, text, click, find } = await publicPage(t);
  index.itemVotes = false;
  await click("Explore Lockrs", "navigation");
  assert.doesNotMatch(text("body"), /Browse public files/);
  index.itemVotes = true;
  await click("Refresh", "actions");
  await click("Browse public files");
  assert.match(text("panel-body"), /signed public catalog/);
  assert.match(text("panel-body"), /read access/);
  assert.equal(find("panel-body", "a").length, 0);
  assert.deepEqual(catalog.requests, []);
  catalog.error = "Permission denied";
  await click("View public folders", "panel-body");
  assert.deepEqual(catalog.requests, [true]);
  assert.deepEqual(catalog.reads, []);
  assert.equal(get("panel").open, false);
  assert.match(text("notice"), /Permission denied/);
  assert.doesNotMatch(text("body"), /Photos|Guide/);
  assert.ok(index.requests.every(add => add === false));
});

test("folder navigation reads only the selected listings and filters removals before search and paging", async t => {
  const { index, catalog, text, click, find, browse } = await publicPage(t);
  for (let i = 1; i <= 41; i++) {
    catalog.rows.push({ ...unfiled, id: i.toString(16).padStart(32, "0"), name: "Image " + i, folder: subfolder.id });
  }
  const hidden = { ...unfiled, id: "e".repeat(32), name: "Hidden.jpg", folder: subfolder.id };
  catalog.rows.unshift(hidden);
  index.counts.set(IndexPolicy.fileKey(hybrid, hidden.id), removed);
  await browse();
  assert.deepEqual(catalog.reads, [null]);
  assert.match(text("body"), /Guide\.pdf/);
  assert.doesNotMatch(text("body"), /Select xID to vote|Vote on file/);
  assert.doesNotMatch(text("body"), /Summer|Image 1/);
  await click("Photos");
  assert.doesNotMatch(text("body"), /Guide\.pdf/);
  await click("Summer");
  assert.deepEqual(catalog.reads, [null, folder.id, subfolder.id]);
  assert.match(text("body"), /1 to 40 of 41 items/);
  assert.doesNotMatch(text("body"), /Hidden|Image 41/);
  await click("Next");
  assert.match(text("body"), /41 to 41 of 41 items/);
  assert.match(text("body"), /Image 41/);
  const [search] = find("body", "input");
  search.value = "hidden";
  search.oninput();
  assert.match(text("body"), /No matches in this folder/);
  assert.doesNotMatch(text("body"), /Hidden|41 items/);
  search.value = " image 3 ";
  search.oninput();
  assert.match(text("body"), /Image 39/);
  assert.doesNotMatch(text("body"), /Image 41/);
  await click("Photos");
  await click("All folders");
  assert.deepEqual(catalog.reads, [null, folder.id, subfolder.id, folder.id, null]);
  assert.deepEqual(catalog.requests, [true]);
  assert.equal(find("body", "input")[0].value, "");
  for (const tag of ["a", "img", "video", "audio", "iframe"]) assert.equal(find("body", tag).length, 0);
});

test("confirmation links target one file in a new wrapper and disappear on sync", async t => {
  const { index, catalog, get, find, text, click, notify, browse } = await publicPage(t);
  await browse();
  const [search] = find("body", "input");
  index.counts.set(guideKey, { remove: 3, total: 5, removed: false });
  await click("Open file");
  assert.deepEqual(catalog.requests, [true, false]);
  assert.match(text("panel-body"), /3 to remove · 2 to keep/);
  assert.match(text("panel-body"), /Several people have reported this file/);
  const [link] = find("panel-body", "a");
  assert.equal(link.href, "http://localhost:42231/" + hybrid + "/?file=" + unfiled.id);
  assert.equal(link.target, "_blank");
  assert.equal(link.rel, "noopener noreferrer");
  index.counts.set(guideKey, removed);
  await notify(content.lockr_directory);
  search.value = "Guide";
  search.oninput();
  assert.equal(get("panel").open, false);
  assert.equal(link.href, undefined);
  assert.doesNotMatch(text("body"), /Guide|Photos/);
  assert.equal(find("panel-body", "a").length, 0);
  assert.deepEqual(catalog.requests, [true, false]);
  await browse();
  assert.doesNotMatch(text("body"), /Guide/);
  assert.ok(index.requests.every(add => add === false));
});

test("selecting an xID for a file vote is offered only inside the file dialog", async t => {
  const { index, text, click, browse, previews } = await publicPage(t);
  await browse();
  assert.doesNotMatch(text("body"), /Select xID to vote|Vote on file/);
  await click("Open file");
  assert.match(text("panel-body"), /Select xID to vote/);
  assert.doesNotMatch(text("panel-body"), /Vote on file|Read PDF/);
  await click("Select xID to vote", "panel-body");
  assert.equal(index.selected, voter);
  assert.deepEqual(previews, []);
  assert.deepEqual(index.fileVotes, []);
});

test("the modal opens a preview only on request and closes it on voting, dismissal or sync", async t => {
  const { index, catalog, previews, browse, click, get, notify } = await publicPage(t);
  index.selected = voter;
  catalog.rows = [{ ...unfiled, preview: { layout: 3, sha512: "1".repeat(64) } }];
  await browse();
  for (const action of ["Close preview", "close", "Vote on file", "sync"]) {
    await click("Open file");
    assert.ok(previews.every(item => item.signal.aborted));
    await click("Read PDF", "panel-body");
    const reader = previews.at(-1);
    assert.equal(reader.size, unfiled.size);
    await notify(hybrid, "file_done", undefined, "data/public/content.json");
    await notify(hybrid, "file_done", undefined, "data/public/Guide.pdf");
    await notify(hybrid, "updated");
    await notify(hybrid, "updated", { modified: 11 });
    assert.equal(reader.signal.aborted, false);
    if (action === "sync") await notify(hybrid, "updated", { modified: 12 });
    else if (action === "close") get("close").onclick();
    else await click(action, "panel-body");
    assert.equal(reader.signal.aborted, true);
    if (get("panel").open) get("close").onclick();
  }
  assert.deepEqual(index.fileVotes, []);
  assert.equal(catalog.requests.filter(Boolean).length, 1);
});

test("a removal while the modal is open prevents the preview from starting", async t => {
  const { index, catalog, previews, browse, click, get, find } = await publicPage(t);
  catalog.rows = [{ ...unfiled, preview: { layout: 3, sha512: "1".repeat(64) } }];
  await browse();
  await click("Open file");
  const [link] = find("panel-body", "a");
  index.counts.set(guideKey, removed);
  await click("Read PDF", "panel-body");
  assert.equal(get("panel").open, false);
  assert.equal(link.href, undefined);
  assert.deepEqual(previews, []);
});

test("file ballots review every reason, voter and finality without starting a preview", async t => {
  const { index, catalog, get, find, text, click, browse, previews } = await publicPage(t);
  index.selected = voter;
  index.counts.set(guideKey, { total: 6, remove: 2 });
  catalog.rows = [{ ...unfiled, preview: { layout: 3, sha512: "1".repeat(64) } }];
  await browse();
  assert.doesNotMatch(text("body"), /Vote on file|Select xID to vote/);
  await click("Open file");
  assert.match(text("panel-body"), /Read PDF.*Open in Lockr.*Vote on file/);
  const [link] = find("panel-body", "a");
  await click("Vote on file", "panel-body");
  assert.equal(link.href, undefined);
  const [choice] = find("panel-body", "select");
  assert.deepEqual(choice.children.map(option => option.value), ["", ...Object.keys(IndexPolicy.reasons)]);
  assert.ok(choice.required);
  assert.match(text("panel-body"), /Vote as reader\.epix/);
  assert.match(text("panel-body"), /2 to remove · 4 to keep/);
  assert.match(text("panel-body"), /vote is final/);
  assert.match(text("panel-body"), /10 xIDs.*75%/);
  assert.deepEqual(index.fileVotes, []);
  choice.value = "abuse";
  find("panel-body", "form")[0].onsubmit({ preventDefault() {} });
  await settle();
  assert.deepEqual(index.fileVotes, [{ address: hybrid, id: unfiled.id, reason: "abuse" }]);
  assert.deepEqual(index.votes, []);
  assert.deepEqual(catalog.requests, [true, false, false, false]);
  assert.deepEqual(previews, []);
  assert.equal(get("panel").open, false);
  assert.match(text("notice"), /Vote signed/);
  assert.doesNotMatch(text("body"), /Guide|Photos/);
  await browse();
  assert.doesNotMatch(text("body"), /Vote on file/);
  await click("Open file");
  assert.match(text("panel-body"), /You voted · Abuse or exploitation/);
  assert.doesNotMatch(text("panel-body"), /Vote on file/);
});

test("a changed identity, source revision or removal prevents acting on stale rows", async t => {
  const { index, catalog, get, find, text, click, browse } = await publicPage(t);
  index.selected = voter;
  await browse();
  catalog.revision = "two";
  await click("Open file");
  assert.equal(get("panel").open, false);
  assert.equal(find("panel-body", "a").length, 0);
  assert.doesNotMatch(text("body"), /Guide/);
  await browse();
  await click("Open file");
  index.selected = null;
  await click("Vote on file", "panel-body");
  assert.equal(get("panel").open, false);
  assert.match(text("notice"), /selected xID changed/);
  index.selected = voter;
  await browse();
  await click("Open file");
  await click("Vote on file", "panel-body");
  index.counts.set(guideKey, removed);
  find("panel-body", "select")[0].value = "keep";
  find("panel-body", "form")[0].onsubmit({ preventDefault() {} });
  await settle();
  assert.equal(get("panel").open, false);
  assert.deepEqual(index.fileVotes, []);
  assert.doesNotMatch(text("body"), /Guide/);
  assert.match(text("notice"), /no longer available/);
});

test("source changes, account changes and leaving Explore invalidate detached forms and searches", async t => {
  const { index, catalog, get, find, text, click, notify, onIdentity, browse } = await publicPage(t);
  index.selected = voter;
  await browse();
  await click("Open file");
  await click("Vote on file", "panel-body");
  const [form] = find("panel-body", "form");
  find("panel-body", "select")[0].value = "malware";
  await notify(hybrid, "site_changed");
  assert.equal(get("panel").open, false);
  form.onsubmit({ preventDefault() {} });
  await settle();
  assert.deepEqual(index.fileVotes, []);
  await browse();
  await click("Open file");
  const [link] = find("panel-body", "a");
  index.selected = null;
  onIdentity();
  assert.equal(link.href, undefined);
  assert.doesNotMatch(text("body"), /Guide/);
  await settle();
  await browse();
  const [search] = find("body", "input");
  const before = catalog.requests.length;
  await click("My Lockrs", "navigation");
  search.oninput();
  assert.doesNotMatch(text("body"), /Guide|Photos/);
  assert.equal(catalog.requests.length, before);
});

test("a late public directory response cannot restore rows after an index update", async t => {
  const { index, catalog, text, notify, browse } = await publicPage(t);
  let release;
  catalog.delay = new Promise(resolve => { release = resolve; });
  const pending = browse();
  await settle();
  assert.deepEqual(catalog.reads, [null]);
  await notify(content.lockr_directory);
  release();
  await pending;
  assert.doesNotMatch(text("body"), /Guide|Photos/);
  await notify();
  assert.match(text("body"), /Browse public files/);
  assert.deepEqual(catalog.requests, [true]);
  assert.ok(index.requests.every(add => add === false));
});

test("a newly reported removal on another file also invalidates the visible folder", async t => {
  const { index, catalog, get, click, text, find, browse } = await publicPage(t);
  const sibling = { ...unfiled, name: "Old.pdf", id: "f".repeat(32) };
  catalog.rows.push(sibling);
  await browse();
  const [search] = find("body", "input");
  index.counts.set(IndexPolicy.fileKey(hybrid, sibling.id), removed);
  await click("Open file");
  search.value = "Old";
  search.oninput();
  assert.equal(get("panel").open, false);
  assert.doesNotMatch(text("body"), /Old\.pdf|Guide\.pdf/);
  assert.match(text("body"), /Browse public files/);
  assert.deepEqual(catalog.requests, [true, false]);
});

test("only the index owner can pause and resume voting without an xID", async () => {
  const { click, text, index } = await page();
  await click("Explore Lockrs", "navigation");
  assert.match(text("body"), /Community voting is on/);
  assert.doesNotMatch(text("actions"), /Manage voting/);
  index.canSetModeration = true;
  await click("Refresh", "actions");
  await click("Manage voting", "actions");
  assert.match(text("panel-body"), /Previous removals stay blocked/);
  assert.equal(index.moderation, undefined);
  await click("Turn off voting", "panel-body");
  assert.equal(index.moderation, false);
  assert.match(text("body"), /Community voting is off/);
  assert.doesNotMatch(text("body"), /Select xID to vote|No votes/);
  assert.match(text("actions"), /List a Lockr/);
  await click("Manage voting", "actions");
  index.published = false;
  await click("Turn on voting", "panel-body");
  assert.match(text("notice"), /signed locally/);
  assert.match(text("body"), /Select xID to vote/);
});

test("file lists remain accessible without vote controls while community voting is paused", async t => {
  const { index, browse, text, click } = await publicPage(t);
  index.moderation = false;
  index.selected = voter;
  await browse();
  assert.match(text("body"), /Community voting is off/);
  assert.match(text("body"), /Open file/);
  assert.doesNotMatch(text("body"), /Vote on file|No votes yet/);
  await click("Open file");
  assert.match(text("panel-body"), /Open in Lockr/);
  assert.doesNotMatch(text("panel-body"), /Vote on file|Select xID to vote|No votes yet/);
});

test("a peer policy update closes a stale vote and restores voting after re-enable", async () => {
  const { index, get, click, text, notify, find } = await page();
  index.selected = voter;
  await click("Explore Lockrs", "navigation");
  await click("Vote");
  const [form] = find("panel-body", "form");
  const on = { settings: { communityIndex: { version: 1 } } };
  const off = { settings: { communityIndex: { version: 1, moderation: false } } };
  await notify(hybrid, "updated", off);
  await notify(content.lockr_directory, "updated", on);
  assert.equal(get("panel").open, true);
  index.moderation = false;
  await notify(content.lockr_directory, "updated", off);
  assert.equal(get("panel").open, false);
  assert.match(text("body"), /Community voting is off/);
  form.onsubmit({ preventDefault() {} });
  await settle();
  assert.deepEqual(index.votes, []);
  index.moderation = true;
  await notify(content.lockr_directory, null, on);
  assert.match(text("body"), /Community voting is on/);
});

test("Explore fetches further signed windows on demand and counts only visible rows", async t => {
  const { index, catalog, text, click, find, browse } = await publicPage(t);
  const rows = Array.from({length: 321}, (_, i) => ({
    ...unfiled, id: (i + 1).toString(16).padStart(32, "0"), name: "Entry " + i, folder: folder.id
  }));
  catalog.folders = [folder];
  catalog.count = id => id ? rows.length : 0;
  catalog.files = async (id, start, length) => {
    if (!id) return [];
    catalog.reads.push([start, length]);
    return rows.slice(start, start + length);
  };
  index.counts.set(IndexPolicy.fileKey(hybrid, rows[0].id), removed);
  await browse();
  await click("Photos");
  assert.deepEqual(catalog.reads, [[0, 160]]);
  assert.match(text("body"), /1 to 40 of 159 loaded items/);
  assert.doesNotMatch(text("body"), /Entry 0|Entry 160/);
  for (let i = 0; i < 3; i++) await click("Next");
  assert.deepEqual(catalog.reads, [[0, 160]]);
  await click("Next");
  assert.match(text("body"), /Entry 160/);
  assert.deepEqual(catalog.reads, [[0, 160], [160, 160]]);
  const [search] = find("body", "input");
  search.value = "Entry 320";
  search.oninput();
  assert.match(text("body"), /No matching public listings on the loaded pages/);
  await click("Search more");
  assert.match(text("body"), /Entry 320/);
  assert.deepEqual(catalog.reads.at(-1), [320, 160]);
});
