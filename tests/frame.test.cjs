"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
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

function wrapper(ancestor, onIdentity) {
  const sent = [], errors = [];
  const parent = { postMessage(message, origin) { sent.push({ message, origin }); } };
  const frame = {
    location: locationFor(hybrid + ".localhost", ancestor), parent,
    addEventListener(name, listener) { this[name] = listener; }
  };
  const session = {
    sent, errors,
    receive(origin, data, source = parent) { frame.message({ source, origin, data }); }
  };
  connectLockr((cmd, origin) => { session.cmd = cmd; session.origin = origin; }, error => errors.push(error), frame, onIdentity);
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

test("disconnect rejects outstanding commands without replaying a write", async () => {
  const session = wrapper(alias);
  session.receive(alias, { cmd: "wrapperOpenedWebsocket" });
  const pending = session.cmd("fileWrite", {});
  session.receive(alias, { cmd: "wrapperClosedWebsocket" });
  await assert.rejects(pending, /Connection lost/);
  assert.equal(session.sent.filter(item => item.message.cmd === "fileWrite").length, 1);
  assert.ok(session.sent.every(item => item.origin === alias));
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
