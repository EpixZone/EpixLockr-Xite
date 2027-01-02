"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const Access = require("../access.js");

const hex = n => n.toString(16).padStart(32, "0");
const [owner, ...readers] = [..."qacdefghj"].map(c => "epix1" + c.repeat(38));
const [alice, bob, carol, dan, eva] = readers;
const contacts = readers.map((author, index) => ({ author, fingerprint: hex(100 + index), key: "public" }));
const [team, root, leaf, first, second, third] = [1, 2, 3, 4, 5, 6].map(hex);
const folder = (id, parent, name, people = [], groups = []) => ({ id, parent, name, people, groups });
const rule = (id, folder, people = [], groups = []) => ({ id, folder, people, groups });

function sample() {
  const policy = Access.empty();
  policy.groups.push({ id: team, name: "Editors", members: [bob, alice] });
  policy.folders.push(folder(leaf, root, "Clips", [carol]), folder(root, null, "Projects", [bob], [team]));
  policy.files.push(rule(first, leaf, [dan], [team]), rule(second, root), rule(third, null));
  return Access.pin(policy, contacts);
}

test("empty policies are independent and IDs use browser randomness", () => {
  const a = Access.empty();
  a.pins[alice] = hex(5);
  a.folders.push(folder(root, null, "Private"));
  const b = Access.empty();
  assert.deepEqual(b, { v: 1, folders: [], groups: [], files: [], pins: {} });
  assert.equal(Access.validate(b, owner), b);
  const ids = Array.from({ length: 128 }, Access.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every(id => /^[a-f0-9]{32}$/.test(id)));
  const script = readFileSync(require.resolve("../access.js"), "utf8") + "\nAccess;";
  const browser = runInNewContext(script, { crypto: { getRandomValues: bytes => bytes.fill(171) } });
  assert.equal(browser.id(), "ab".repeat(16));
  assert.throws(() => runInNewContext(script, {}).id());
});

test("folder chains and draft files inherit the union of individual and group grants", () => {
  const policy = sample();
  assert.equal(Access.validate(policy, owner), policy);
  assert.deepEqual(Access.path(policy, null), []);
  assert.deepEqual(Access.path(policy, leaf), [{ id: root, name: "Projects" }, { id: leaf, name: "Clips" }]);
  assert.deepEqual(Access.people(policy, policy.folders[0]), [alice, bob, carol]);
  assert.deepEqual(Access.people(policy, policy.files[0]), [alice, bob, carol, dan]);
  assert.deepEqual(Access.people(policy, policy.files[2]), []);
  assert.deepEqual(Access.people(policy, { folder: leaf, people: [eva, alice], groups: [team] }),
    [alice, bob, carol, eva]);
  assert.throws(() => Access.path(policy, hex(42)), /folder/);
  assert.throws(() => Access.people(policy, rule(first, hex(42))), /folder/);
  assert.throws(() => Access.people(policy, rule(first, null, [], [hex(42)])), /group/);
});

test("inherited grant choices include each parent and child grant once, before group expansion", () => {
  const policy = sample();
  policy.folders[0].people.push(bob);
  policy.folders[0].groups.push(team);
  const view = Access.resolve(policy);
  assert.deepEqual(view.inherited(null), { people: [], groups: [] });
  assert.deepEqual(view.inherited(root), { people: [bob], groups: [team] });
  const inherited = view.inherited(leaf);
  assert.deepEqual(inherited, { people: [bob, carol], groups: [team] });
  assert.deepEqual(view.people({ ...rule(first, leaf), exclude: inherited }), []);
  inherited.people.pop();
  policy.folders[1].groups.pop();
  assert.deepEqual(view.inherited(leaf), { people: [bob, carol], groups: [team] });
  assert.throws(() => view.inherited(first), /folder/);
});

test("file exceptions remove only inherited grants and respect overlapping access", () => {
  const policy = sample();
  const view = Access.resolve(policy);
  const exclude = { people: [carol, bob], groups: [team] };
  const draft = { ...rule(first, leaf), exclude };
  assert.deepEqual(view.people(draft), []);
  assert.deepEqual(view.people({ ...draft, people: [carol] }), [carol]);
  assert.deepEqual(view.people({ ...draft, groups: [team] }), [alice, bob]);
  assert.deepEqual(view.people({ ...draft, exclude: { people: [bob], groups: [] } }), [alice, bob, carol]);
  assert.deepEqual(view.people({ ...draft, exclude: { people: [], groups: [team] } }), [bob, carol]);
  assert.deepEqual(view.people(policy.files[1]), [alice, bob]);
  assert.deepEqual(view.people(policy.folders[0]), [alice, bob, carol]);
});

test("exceptions survive folder grant and membership edits without pinning an excluded reader", () => {
  const before = sample();
  const after = structuredClone(before);
  const file = after.files[1];
  file.exclude = { people: [bob, eva], groups: [team] };
  assert.deepEqual(Access.changes(before, after), [
    { id: second, added: [], removed: [alice, bob], pathChanged: false }
  ]);
  after.folders[1].people = [];
  after.folders[1].groups = [];
  after.groups[0].members = [alice];
  const pinned = Access.pin(after, []);
  assert.equal(Access.validate(pinned, owner), pinned);
  assert.equal(Object.hasOwn(pinned.pins, bob), false);
  const restored = structuredClone(pinned);
  restored.folders[1].people = [bob, carol];
  restored.folders[1].groups = [team];
  restored.groups[0].members.push(eva);
  const changes = Access.changes(pinned, Access.pin(restored, contacts));
  assert.deepEqual(changes, [
    { id: first, added: [bob, eva], removed: [], pathChanged: false },
    { id: second, added: [carol], removed: [], pathChanged: false }
  ]);
  delete restored.files[1].exclude;
  assert.deepEqual(Access.people(restored, restored.files[1]), [alice, bob, carol, eva]);
});

test("invalid file exceptions and exceptions on folders fail closed", () => {
  const policy = sample();
  for (const exclude of [null, {}, { people: [] }, { people: [], groups: [root] },
    { people: [bob, bob], groups: [] }, { people: [], groups: [team, team] },
    { people: ["invalid"], groups: [] }, { people: [], groups: [], extra: true }]) {
    policy.files[1].exclude = exclude;
    assert.throws(() => Access.validate(policy, owner));
    assert.throws(() => Access.people(policy, policy.files[1]));
  }
  delete policy.files[1].exclude;
  policy.folders[0].exclude = { people: [], groups: [team] };
  assert.throws(() => Access.validate(policy, owner));
});

test("a resolver keeps a snapshot while a new resolver observes in-place edits", () => {
  const policy = sample();
  const file = policy.files[0];
  const view = Access.resolve(policy);
  const draft = { ...file, people: [eva] };
  assert.deepEqual(view.people(draft), [alice, bob, carol, eva]);
  assert.deepEqual(view.people(policy.folders[0]), [alice, bob, carol]);
  assert.deepEqual(view.path(null), []);
  assert.throws(() => view.path(hex(42)), /folder/);
  assert.throws(() => view.people({ ...draft, groups: [hex(42)] }), /group/);

  // Neither caller-owned arrays nor edits to the input can alter this view.
  view.path(leaf)[0].name = "Edited result";
  view.people(file).pop();
  policy.groups[0].members.splice(0, 2, eva);
  policy.folders[1].name = "Current";
  policy.folders[0].people.length = 0;
  file.people.length = 0;
  assert.deepEqual(view.path(leaf), [{ id: root, name: "Projects" }, { id: leaf, name: "Clips" }]);
  assert.deepEqual(view.people(file), [alice, bob, carol, dan]);
  assert.deepEqual(view.people(draft), [alice, bob, carol, eva]);
  const current = Access.resolve(policy);
  assert.deepEqual(current.people(file), [bob, eva]);
  assert.deepEqual(current.people(file), Access.people(policy, file));
  assert.equal(current.path(leaf)[0].name, "Current");
  assert.deepEqual(current.path(leaf), Access.path(policy, leaf));
  policy.folders[1].parent = leaf;
  assert.throws(() => Access.resolve(policy), /itself/);
});

test("a batch resolves 4096 rules without scanning the policy for each file", () => {
  const policy = sample();
  const files = Array.from({ length: 4096 }, (_, i) =>
    rule(hex(10 + i), i % 2 ? null : leaf, i === 0 ? [dan] : []));
  // Count collection accesses instead of depending on a wall-clock threshold.
  let reads = 0;
  Object.defineProperty(policy, "files", { get() { reads++; return files; } });
  Access.validate(policy, owner);
  const view = Access.resolve(policy);
  const setupReads = reads;
  for (const [i, file] of files.entries()) {
    const inherited = i % 2 ? [] : [alice, bob, carol];
    const expected = i === 0 ? [...inherited, dan] : inherited;
    assert.deepEqual(view.people(file), expected);
    assert.equal(view.path(file.folder).length, i % 2 ? 0 : 2);
  }
  assert.equal(reads, setupReads);
  const after = structuredClone(policy);
  after.groups[0].members = [eva];
  const changes = Access.changes(policy, Access.pin(after, contacts));
  assert.equal(changes.length, 2048);
  for (const [i, change] of changes.entries()) {
    assert.deepEqual(change, { id: hex(10 + i * 2), added: [eva], removed: [alice], pathChanged: false });
  }
});

test("one folder can inherit grants across more than 100,000 rules", () => {
  const policy = sample();
  policy.files = Array.from({ length: 100001 }, (_, i) => rule(hex(10 + i), leaf));
  policy.files.at(-1).people.push(dan);
  assert.equal(Access.validate(policy, owner), policy);
  const view = Access.resolve(policy);
  assert.deepEqual(view.people(policy.files[4096]), [alice, bob, carol]);
  assert.deepEqual(view.people(policy.files.at(-1)), [alice, bob, carol, dan]);
  policy.files.at(-1).id = policy.files[0].id;
  assert.throws(() => Access.validate(policy, owner), /duplicate/);
});

test("pinning prunes obsolete contacts, preserves offline keys and rejects substitution", () => {
  const original = sample();
  const draft = structuredClone(original);
  draft.files[0].people = [eva];
  draft.groups.push({ id: hex(20), name: "Unused group", members: [readers[5]] });
  const pinned = Access.pin(draft, contacts.slice(4));
  assert.equal(Access.validate(pinned, owner), pinned);
  assert.deepEqual(Object.keys(pinned.pins).sort((a, b) => a.localeCompare(b, "en")), [alice, bob, carol, eva, readers[5]]);
  assert.equal(pinned.pins[alice], original.pins[alice]);
  assert.equal(pinned.pins[eva], contacts[4].fingerprint);
  assert.deepEqual(draft.pins, original.pins);
  pinned.groups[0].members.length = 0;
  assert.deepEqual(draft.groups[0].members, [bob, alice]);
  assert.throws(() => Access.pin(draft, []), /verified file key/);
  const changed = { author: alice, fingerprint: "f".repeat(32) };
  assert.throws(() => Access.pin(original, [changed]), /changed/);
  assert.throws(() => Access.pin({ ...original, pins: {} }, [...contacts, changed]), /changed/);
  assert.throws(() => Access.pin(original, [{ author: alice, fingerprint: "broken" }]), /fingerprint/);
  assert.deepEqual(Access.pin(original, []), original);
});

test("membership diffs only report effective changes for files still present", () => {
  const before = sample();
  const after = structuredClone(before);
  after.groups[0].members = [eva];
  after.files[0].people.push(alice);
  after.files.pop();
  assert.deepEqual(Access.changes(before, Access.pin(after, contacts)), [
    { id: first, added: [eva], removed: [], pathChanged: false },
    { id: second, added: [eva], removed: [alice], pathChanged: false }
  ]);
  const equivalent = structuredClone(before);
  equivalent.files[0].groups = [];
  equivalent.groups[0].members.reverse();
  equivalent.groups[0].name = "Reviewers";
  assert.deepEqual(Access.changes(before, equivalent), []);
});

test("renames and moves affect descendant paths even when access stays unchanged", () => {
  const before = sample();
  const renamed = structuredClone(before);
  renamed.folders[1].name = "Work";
  const pathChange = id => ({ id, added: [], removed: [], pathChanged: true });
  assert.deepEqual(Access.changes(before, renamed), [pathChange(first), pathChange(second)]);
  const moved = structuredClone(before);
  moved.folders.push({ ...moved.folders[1], id: hex(9) });
  moved.folders[0].parent = hex(9);
  assert.deepEqual(Access.changes(before, moved), [pathChange(first)]);
  moved.files[0].folder = null;
  assert.deepEqual(Access.changes(before, moved), [
    { id: first, added: [], removed: [carol], pathChanged: true }
  ]);
  assert.deepEqual(Access.changes(Access.empty(), before), [
    { ...pathChange(first), added: [alice, bob, carol, dan] },
    { ...pathChange(second), added: [alice, bob] },
    pathChange(third)
  ]);
});

test("exactly eight folder levels work, cycles and deeper nesting fail", () => {
  const policy = Access.empty();
  for (let n = 1; n <= 8; n++) policy.folders.push(folder(hex(n), n > 1 ? hex(n - 1) : null, "Level " + n));
  policy.files.push(rule(hex(20), hex(8)));
  Access.validate(policy, owner);
  assert.equal(Access.path(policy, hex(8)).length, 8);
  policy.folders.push(folder(hex(9), hex(8), "One too many"));
  assert.throws(() => Access.validate(policy, owner), /eight/);
  assert.throws(() => Access.path(policy, hex(9)), /eight/);
  policy.folders.pop();
  for (const parent of [hex(1), hex(8)]) {
    policy.folders[0].parent = parent;
    assert.throws(() => Access.validate(policy, owner), /itself/);
    assert.throws(() => Access.path(policy, parent), /itself/);
  }
});

test("expanded grants deduplicate signers across groups, empty folders and file rules", () => {
  const policy = Access.empty();
  policy.groups.push({ id: team, name: "Team", members: [...readers] });
  policy.folders.push(folder(root, null, "Work", [alice], [team]), folder(leaf, root, "Drafts", readers));
  policy.files.push(rule(first, root, readers, [team]), rule(second, root));
  const before = Access.validate(Access.pin(policy, contacts), owner);
  const resolved = Access.resolve(before);
  for (const grant of [...before.folders, ...before.files]) assert.deepEqual(resolved.people(grant), readers);
  assert.deepEqual(resolved.people(rule(third, leaf, [readers.at(-1)])), readers);

  const removed = policy.groups[0].members.pop();
  const after = Access.validate(Access.pin(policy, contacts), owner);
  assert.deepEqual(Access.changes(before, after), [
    { id: second, added: [], removed: [removed], pathChanged: false }
  ]);
});

test("invalid names, references, duplicate IDs, explicit owner grants and incomplete pins fail closed", () => {
  for (const name of ["", " ", ".", "..", "../files", "x\\y", "bad\nline", "x\u202e", "x".repeat(61)]) {
    const policy = sample();
    policy.folders[0].name = name;
    assert.throws(() => Access.validate(policy, owner), /name/);
  }
  const bad = [
    p => { p.v = 2; },
    p => { p.allowAll = true; },
    p => { p.folders = {}; },
    p => { p.files[0].id = "A".repeat(32); },
    p => { p.groups[0].id = root; },
    p => { p.files.push(p.files[0]); },
    p => { p.groups[0].members.push(alice); },
    p => { p.folders[1].groups.push(team); },
    p => { p.files[0].people.push(dan); },
    p => { p.groups[0].members.push(owner); },
    p => { p.folders[0].people.push(owner); },
    p => { p.files[0].people.push(owner); },
    p => { p.files[0].people.push("epix1" + "b".repeat(38)); },
    p => { p.groups[0].members = null; },
    p => { p.files[0].folder = team; },
    p => { p.folders[0].parent = undefined; },
    p => { p.files[1].groups = [root]; },
    p => { p.pins = []; },
    p => { p.pins[alice] = "not a fingerprint"; },
    p => { p.pins[eva] = hex(5); },
    p => { delete p.pins[alice]; },
    p => { delete p.files[0].people; }
  ];
  for (const edit of bad) {
    const policy = sample();
    edit(policy);
    assert.throws(() => Access.validate(policy, owner), undefined, edit.toString());
  }
  assert.throws(() => Access.validate(sample(), "invalid owner"), /owner/);
});
