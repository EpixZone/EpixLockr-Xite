"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { targetKey, project } = require("../index-policy.js");
const { legacy, hybrid } = require("./lockrs.cjs");
const starter = require("../scripts/index-starter/content.json");
const manager = require("../scripts/starter/content.json");

const key = targetKey(hybrid);
const item = { address: hybrid, key, slot: "listing", value: { name: "Gallery" }, xid: "first.epix" };
const empty = { version: 1, minimum: 10, percent: 75, counts: {}, entries: [] };
const count = { total: 16, remove: 12, own: "keep", removed: true };

test("the signed starter contains only policy and an inert landing page", () => {
  assert.equal(starter.address, manager.lockr_directory);
  assert.deepEqual(Object.keys(starter.files), ["index.html"]);
  assert.equal(starter.merged_type, "EpixLockrIndex");
  assert.deepEqual(starter.settings.communityIndex, {
    version: 1, minimum: 10, percent: 75, manager: manager.address, submissions: "xid", blocked: []
  });
  assert.equal(targetKey(legacy), "c8a0a46cce146ea7105b0e42dfb9f5d6429335c8316e9464c36fc159b08daba0");
  assert.equal(key, "f1a217cb826011a0f7a7cab32405eb8fd02a6ed9ceb17e7616eba3019f767c3a");
});

test("Explore shows one listing per address and favors your own submission", () => {
  const entries = [
    item, { ...item, xid: "second.epix", value: { name: "Café", private: true } },
    { ...item, slot: "feedback" }
  ];
  assert.deepEqual(project({ ...empty, entries }, "second.epix").entries, [
    { address: hybrid, xid: "second.epix", name: "Café" }
  ]);
  assert.deepEqual(project({ ...empty, entries }).entries, [
    { address: hybrid, xid: "first.epix", name: "Gallery" }
  ]);
  const removed = project({ ...empty, entries, counts: { [key]: count } });
  assert.deepEqual(removed.entries, []);
  assert.deepEqual(removed.counts.get(key), count);
});

test("ignore unsafe names and reject incompatible policies, keys or malformed vote data", () => {
  const entries = [{ ...item, value: { name: "Hidden\u202e" } }, { ...item, xid: "../bad" }];
  assert.deepEqual(project({ ...empty, entries }).entries, []);
  for (const change of [
    { version: 2 }, { minimum: 1 }, { percent: 74 }, { counts: [] },
    { entries: [{ ...item, address: legacy }] }, { entries: Array(8193).fill(item) },
    { counts: { [key]: { ...count, own: "other" } } },
    { counts: { [key]: { ...count, total: 11 } } },
    { counts: { [hybrid]: count } }
  ]) assert.throws(() => project({ ...empty, ...change }), /verify/);
});
