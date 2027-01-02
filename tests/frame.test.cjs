"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { File } = require("node:buffer");
const { connectLockr, wrapperOrigins } = require("../frame.js");
const { legacy, hybrid } = require("./lockrs.cjs");

const local = "http://127.0.0.1:42222";
const alias = "http://localhost:42222";
const ipv6 = "http://[::1]:42222";
const locationFor = (host, ancestor) => ({
  href: "http://" + host + ":42222/index.html?wrapper_nonce=test",
  search: "?wrapper_nonce=test",
  ancestorOrigins: ancestor ? [ancestor] : undefined
});

test("Lockr targets only the node's wrapper origins, with its own protocol and port", () => {
  for (const host of ["epix-" + legacy + ".localhost", hybrid + ".localhost"]) {
    assert.deepEqual(wrapperOrigins(locationFor(host)), [alias, local, ipv6]);
    assert.deepEqual(wrapperOrigins(locationFor(host, ipv6)), [ipv6]);
    assert.deepEqual(wrapperOrigins(locationFor(host, "http://localhost:3000")), []);
    assert.deepEqual(wrapperOrigins(locationFor(host, "https://example.org")), []);
  }
  assert.deepEqual(wrapperOrigins({ href: "https://photos.content.epix/" }), ["https://photos.epix"]);
  assert.deepEqual(wrapperOrigins({ href: "https://" + hybrid + ".content.epix/" }),
    ["https://" + hybrid + ".epix", "https://" + hybrid]);
  assert.deepEqual(wrapperOrigins({ href: "https://gateway.example/" }), ["https://gateway.example"]);
  assert.deepEqual(wrapperOrigins({ href: "file:///index.html" }), []);
});

function wrapper(ancestor, onIdentity, onSite) {
  const sent = [], errors = [];
  const parent = { postMessage(message, origin, ports) { sent.push({ message, origin, ports }); } };
  const frame = {
    location: locationFor(hybrid + ".localhost", ancestor), parent,
    addEventListener(name, listener) { this[name] = listener; }
  };
  const session = {
    sent, errors, frame,
    receive(origin, data, source = parent) { frame.message({ source, origin, data }); }
  };
  connectLockr((cmd, origin) => { session.cmd = cmd; session.origin = origin; },
    error => errors.push(error), frame, onIdentity, onSite);
  return session;
}

test("a foreign parent receives no handshake or wrapper nonce", () => {
  const { sent, errors } = wrapper("https://example.org");
  assert.deepEqual(sent, []);
  assert.match(errors[0], /EpixNet/);
});

test("the first wrapper reply pins its origin for commands and responses", async () => {
  const session = wrapper();
  const { sent, receive } = session;
  assert.equal(sent.length, 6);
  const open = { cmd: "wrapperOpenedWebsocket" };
  receive(local, open, {});
  receive("https://example.org", open);
  assert.equal(session.cmd, undefined);
  receive(local, open);
  assert.equal(session.origin, local);
  const pending = session.cmd("siteInfo");
  assert.equal(sent.length, 7);
  const { message, origin } = sent.at(-1);
  assert.equal(origin, local);
  assert.equal(message.wrapper_nonce, "test");
  const response = { cmd: "response", to: message.id, result: "ignored" };
  receive(alias, response);
  receive(local, response, {});
  receive(local, { ...response, result: "ok" });
  assert.equal(await pending, "ok");
});

test("remembering the managed Lockr keeps its address out of the URL and needs no reply", () => {
  const session = wrapper(alias);
  session.receive(alias, { cmd: "wrapperOpenedWebsocket" });
  session.cmd.replaceState({ managedLockr: hybrid });
  const { message } = session.sent.at(-1);
  assert.equal(message.cmd, "wrapperReplaceState");
  assert.deepEqual(message.params, [{ managedLockr: hybrid }, "", null]);
});

test("disconnect rejects outstanding commands without replaying a write", async () => {
  const session = wrapper(alias);
  session.receive(alias, { cmd: "wrapperOpenedWebsocket" });
  const pending = session.cmd("fileWrite", {});
  session.receive(alias, { cmd: "wrapperClosedWebsocket" });
  await assert.rejects(pending, /Connection lost/);
  assert.equal(session.sent.filter(item => item.message.cmd === "fileWrite").length, 1);
  assert.ok(session.sent.every(item => item.origin === alias));
});

const pickerOpen = { cmd: "wrapperOpenedWebsocket", filePicker: true };

test("only the pinned wrapper can enable the file picker", () => {
  const session = wrapper();
  session.receive(local, { cmd: "wrapperOpenedWebsocket" });
  session.receive(alias, pickerOpen);
  session.receive(local, pickerOpen, {});
  assert.equal(session.cmd.bindFilePicker, undefined);
  session.receive(local, { ...pickerOpen, filePicker: "true" });
  assert.equal(session.cmd.bindFilePicker, undefined);
  session.receive(local, pickerOpen);
  assert.equal(session.cmd.bindFilePicker, undefined); // No MessageChannel.
});

function picker(multiple = false) {
  const session = wrapper();
  const { frame, sent } = session;
  const events = [];
  const input = { isConnected: true };
  frame.File = File;
  frame.MessageChannel = class {
    port1 = { close() {} };
    // A queued reply may run after another click has closed this port.
    port2 = {
      postMessage: data => this.port1.onmessage({ data }),
      fail: () => this.port1.onmessageerror()
    };
  };
  session.receive(local, { ...pickerOpen, multipleFiles: true });
  session.cmd.bindFilePicker(input, file => events.push(file), () => events.push("unavailable"), multiple);
  function click(isTrusted = true) {
    let prevented = false;
    input.onclick({ isTrusted, preventDefault() { prevented = true; } });
    return prevented ? sent.at(-1).ports[0] : null;
  }
  return { input, click, sent, events, frame };
}

test("a user click asks the bound wrapper and accepts a File on its reply port", () => {
  const { click, sent, events } = picker();
  const before = sent.length;
  assert.equal(click(false), null);
  assert.equal(sent.length, before);
  const port = click();
  assert.deepEqual(sent.slice(before), [{
    message: { cmd: "wrapperPickFile", wrapper_nonce: "test" }, origin: local, ports: [port]
  }]);
  const file = new File(["example"], "note.txt");
  port.postMessage({ file });
  assert.deepEqual(events, [file]);
});

test("cancelled, superseded and detached pickers preserve the existing selection", () => {
  const { input, click, events } = picker();
  const stale = click();
  const current = click();
  const file = new File(["late"], "late.txt");
  stale.fail();
  stale.postMessage({ file });
  current.postMessage({ file: null });
  const detached = click();
  input.isConnected = false;
  detached.postMessage({ file });
  assert.deepEqual(events, []);
});

test("invalid replies and failed port transfers fall back to the native input", () => {
  const invalid = picker();
  invalid.click().postMessage({ file: { name: "not-a-file" } });
  assert.equal(invalid.input.onclick, null);
  assert.deepEqual(invalid.events, ["unavailable"]);

  const failed = picker();
  failed.frame.parent.postMessage = () => { throw new Error("Transfer failed"); };
  assert.equal(failed.click(), null);
  assert.equal(failed.input.onclick, null);
  assert.deepEqual(failed.events, ["unavailable"]);
});

test("only the bound wrapper can update Lockr sync progress", () => {
  const updates = [];
  const { receive } = wrapper(local, undefined, info => updates.push(info));
  const params = { address: hybrid, settings: { autodownloadoptional: true }, optional_progress: { percent: 17 } };
  const event = { cmd: "setSiteInfo", params };
  receive(alias, event);
  receive(local, event, {});
  assert.deepEqual(updates, []);
  receive(local, event);
  assert.deepEqual(updates, [params]);
});

test("only the bound wrapper can signal an xID switch", () => {
  let changed = 0;
  const { receive } = wrapper(local, () => changed++);
  const event = { cmd: "setSiteInfo", params: { event: ["cert_changed"] } };
  receive(alias, event);
  receive(local, event, {});
  receive(local, { cmd: "setSiteInfo", params: { event: ["file_done"] } });
  assert.equal(changed, 0);
  receive(local, event);
  assert.equal(changed, 1);
});

test("the manager and personal Lockrs require only xID and ask just once per download", async () => {
  const { requireXid } = require("../frame.js");
  const address = "epix1xauthduuyn63k6kj54jzgp4l8nnjlhrsyaku8c";
  const fs = require("node:fs");
  const path = require("node:path");
  for (const name of ["content.json", "content.json-default"]) {
    const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", name)));
    assert.deepEqual(manifest.prerequisites, [{ address, title: "xID", required: true }]);
  }
  const requests = [];
  const statuses = ["downloading", "downloading", "ready"];
  await requireXid(async (cmd, params) => {
    assert.equal(cmd, "xitePrerequisite");
    assert.equal(params.address, address);
    requests.push(params.download);
    return { address, status: statuses.shift() };
  }, () => {}, async () => {});
  assert.deepEqual(requests, [true, false, false]);
  for (const reply of [{ address, status: "declined" }, { address: legacy, status: "ready" }, null]) {
    await assert.rejects(requireXid(async () => reply, () => {}), /xID/);
  }
});

test("long transfers wrap below privileged IDs without reusing an outstanding receipt", async () => {
  const session = wrapper(alias);
  session.receive(alias, { cmd: "wrapperOpenedWebsocket" });
  const start = session.cmd("fileUpload", {action: "finish"});
  const reserved = session.sent.at(-1).message.id;
  let highest = 0, current = 0;
  session.frame.parent.postMessage = ({id}) => {
    highest = Math.max(highest, id);
    current = id;
    assert.notEqual(id, reserved);
  };
  const ping = { cmd: "ping", id: 71 };
  for (let i = 0; i < 999999; i++) session.receive(alias, ping);
  assert.equal(highest, 999999);
  assert.equal(current, reserved + 1);
  session.receive(alias, {cmd:"response", to:reserved, result:"saved"});
  assert.equal(await start, "saved");
});

test("the attachment session accepts one transferred port from the pinned parent in picker mode", () => {
  const { MessageChannel, MessagePort } = require("node:worker_threads");
  const { port1, port2 } = new MessageChannel();
  const parent = { postMessage: (message, origin) => sent.push({ message, origin }) };
  const sent = [], bindings = [];
  function open(search) {
    const location = locationFor(hybrid + ".localhost", local);
    location.search += search;
    const frame = { parent, location, MessagePort, addEventListener(name, handler) { this[name] = handler; } };
    connectLockr(() => {}, assert.fail, frame, undefined, undefined, (...args) => bindings.push(args));
    return (data, ports, source = parent, origin = local) => frame.message({ source, origin, data, ports });
  }
  const ready = { cmd: "wrapperOpenedWebsocket", xitePicker: true };
  const pick = { cmd: "wrapperPicker", address: legacy };
  const normal = open("");
  normal(ready);
  normal(pick, [port1]);
  const picker = open("&pick=1");
  picker({ ...ready, xitePicker: false });
  picker(pick, [port1]);
  assert.equal(sent.some(({ message }) => message.cmd === "wrapperPickerReady"), false);
  picker(ready);
  assert.deepEqual(sent.at(-1), { origin: local, message: { cmd: "wrapperPickerReady", wrapper_nonce: "test" } });
  picker(pick, [port1], {});
  picker(pick, [port1], parent, alias);
  picker(pick, [port1, port2]);
  picker(pick, [{}]);
  picker({ ...pick, address: "example.org" }, [port1]);
  assert.equal(bindings.length, 0);
  picker(pick, [port1]);
  picker(pick, [port2]);
  assert.equal(bindings.length, 1);
  assert.equal(bindings[0][0], legacy);
  assert.equal(bindings[0][1], port1);
  port1.close();
  port2.close();
});

test("a batch picker accepts only File objects on its live reply port", () => {
  const { click, sent, events } = picker(true);
  const files = [new File(["one"], "first.txt"), new File(["two"], "second.txt")];
  click().postMessage({ files: [] });
  assert.equal(sent.at(-1).message.multiple, true);
  assert.deepEqual(events, []);
  const old = click();
  const current = click();
  old.postMessage({ files });
  current.postMessage({ files });
  assert.deepEqual(events, [files]);
  click().postMessage({ files: [files[0], { name: "forged" }] });
  assert.deepEqual(events, [files, "unavailable"]);
});
