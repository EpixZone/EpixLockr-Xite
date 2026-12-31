"use strict";

const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const { create, grants } = require("../recipient-picker.js");

class Element {
  constructor(tag) {
    this.tag = tag;
    this.textContent = "";
    this.value = "";
    this.children = [];
  }
  setAttribute(key, value) { this[key] = value; }
  append(...items) {
    for (const child of items) child.parent = this;
    this.children.push(...items);
  }
  replaceChildren(...items) {
    this.children = [];
    this.append(...items);
  }
  dispatchEvent(event) {
    this["on" + event.type]?.(event);
    if (event.bubbles) this.parent?.dispatchEvent(event);
  }
  focus() { this.focused = true; }
  all(tag) {
    return this.children.flatMap(child => [child, ...child.all(tag)]).filter(child => child.tag === tag);
  }
}

global.document = { createElement: tag => new Element(tag) };
after(() => { delete global.document; });

const alice = { display_name: "alice.epix (verified)", author: "first", fingerprint: "first fingerprint" };
const linked = { ...alice, author: "second", fingerprint: "second fingerprint" };

function setup(lookupXid, selected = []) {
  const { list, values } = create({ contacts: [alice, linked], lookupXid }, selected);
  const field = list.all("input")[0];
  const button = text => list.all("button").find(item => item.textContent === text);
  function type(value) {
    field.value = value;
    field.oninput();
  }
  return { list, values, field, button, type, search: () => button("Look up").onclick() };
}

test("name suggestions are local and lookups use the full canonical xID", async () => {
  const requested = [];
  const picker = setup(async name => { requested.push(name); return [alice, linked]; });
  picker.type("@Al");
  assert.deepEqual(requested, []);
  assert.equal(picker.list.all("button").filter(b => b.textContent === "alice.epix").length, 1);
  await picker.button("alice.epix").onclick();
  for (const value of ["alice", " @ALICE ", "Alice.EPIX", "alice.epix."]) {
    picker.type(value);
    await picker.search();
  }
  for (const value of ["", "alice/bob", "alice.example", "alice,bob", "../alice.epix"]) {
    picker.type(value);
    await picker.search();
  }
  assert.deepEqual(requested, Array(5).fill("alice.epix"));
  assert.deepEqual(picker.values(), []);
});

test("each signer is selected explicitly and unavailable members remain removable", async () => {
  const picker = setup(async () => [alice, linked], ["offline"]);
  let changes = 0;
  picker.list.onchange = () => changes++;
  picker.type("alice");
  await picker.search();
  assert.deepEqual(picker.values(), ["offline"]);
  const [first, second] = picker.list.all("input").filter(input => input.type === "checkbox");
  assert.equal(first.checked, false);
  assert.equal(second.checked, false);
  const labels = picker.list.all("code").map(item => item.textContent);
  assert.ok(labels.includes("first") && labels.includes("second"));
  assert.ok(labels.some(line => line.includes(linked.fingerprint)));
  second.checked = true;
  second.dispatchEvent(new Event("change", { bubbles: true }));
  assert.deepEqual(picker.values(), ["offline", "second"]);
  picker.button("Remove").onclick();
  assert.deepEqual(picker.values(), ["second"]);
  picker.button("Remove").onclick();
  assert.equal(second.checked, false);
  assert.deepEqual(picker.values(), []);
  assert.equal(changes, 3);
  assert.ok(picker.list.all("button").every(button => button.type === "button"));
});

test("late results cannot replace a newer error or grant a reader", async () => {
  let resolve;
  const slow = new Promise(done => { resolve = done; });
  const picker = setup(async name => {
    if (name === "alice.epix") return slow;
    throw new Error("Bob has no file key yet.");
  });
  picker.type("alice");
  const first = picker.search();
  picker.type("@bob");
  await picker.search();
  resolve([alice]);
  await first;
  assert.equal(picker.list.all("small")[0].textContent, "Bob has no file key yet.");
  assert.equal(picker.list.all("input").length, 1);
  assert.deepEqual(picker.values(), []);
});

test("Enter starts a lookup without submitting the surrounding editor", async () => {
  const calls = [];
  const picker = setup(async name => { calls.push(name); return []; });
  picker.type("alice");
  let prevented = false;
  const event = { key: "Enter", preventDefault() { prevented = true; } };
  picker.field.onkeydown({ ...event, isComposing: true });
  assert.equal(prevented, false);
  picker.field.onkeydown(event);
  assert.equal(prevented, true);
  await Promise.resolve();
  assert.deepEqual(calls, ["alice.epix"]);
  assert.match(picker.list.all("small")[0].textContent, /No file key/);
});

function toggle(box) {
  box.checked = !box.checked;
  box.dispatchEvent(new Event("change", { bubbles: true }));
}

const editors = { id: "editors", name: "Editors", members: ["alice"] };
const extra = { id: "team", name: "Team", members: [] };
const inherited = { groups: [editors.id], people: ["bob"] };

test("upload follows the folder without copying its group or signers into direct grants", () => {
  const picker = grants([editors, extra], { groups: [] }, name => name);
  picker.setFolder(inherited);
  const [group, person, direct] = picker.list.all("input");
  assert.deepEqual([group.value, person.value, direct.value], ["editors", "bob", "team"]);
  assert.deepEqual([group.checked, person.checked, direct.checked], [true, true, false]);
  assert.deepEqual(picker.values(), { groups: [] });
  toggle(group);
  assert.deepEqual(picker.values(), { groups: [], exclude: { groups: ["editors"], people: [] } });
  toggle(person);
  toggle(direct);
  assert.deepEqual(picker.values(), { groups: ["team"], exclude: inherited });
  toggle(group);
  toggle(person);
  assert.deepEqual(picker.values(), { groups: ["team"] });
});

test("editing or moving a file keeps separate grants and remembers unchecked folder permissions", () => {
  const rule = { groups: [editors.id], exclude: structuredClone(inherited) };
  const picker = grants([editors], rule, name => name);
  picker.setFolder(inherited);
  const boxes = () => picker.list.all("input");
  assert.deepEqual(boxes().map(box => box.checked), [false, false, true]);
  assert.deepEqual(picker.values(), rule);
  picker.setFolder({ groups: [], people: [] });
  assert.deepEqual(boxes().map(box => box.checked), [true]);
  picker.setFolder(inherited);
  for (const box of boxes()) toggle(box);
  assert.deepEqual(picker.values(), { groups: [] });
  assert.deepEqual(rule.exclude, inherited);
});
