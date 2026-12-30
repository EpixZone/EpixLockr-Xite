"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const Files = require("../library.js");
const IndexPolicy = require("../index-policy.js");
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

  const index = { entries: [listing], requests: [], submissions: [], votes: [], counts: new Map(), selected: null };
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
      this.moderation = { site: await host("siteInfo"), counts: index.counts, entries: index.entries };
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
  let onSync;
  const timers = new Set();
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
    FilePreview: { close() {} }, Files, IndexPolicy, Spaces: { Manager: Directory }, async requireXid() {},
    connectLockr(ready, reset, window, identityChanged, syncChanged) {
      onSync = syncChanged;
      ready(host, "http://localhost:42231");
    }
  };
  runInNewContext(readFileSync(require.resolve("../app.js"), "utf8"), browser);
  await settle();
  async function notify(address) {
    onSync({ address, event: ["community_index", true] });
    for (const fn of [...timers]) {
      if (timers.delete(fn)) fn();
    }
    await settle();
  }
  return { get, find, text, click, index, notify };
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
