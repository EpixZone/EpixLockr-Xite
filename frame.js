"use strict";

// Derive the wrapper from the content URL. Sandboxed pages can have a null
// window.origin and a blank referrer. Keep the node's scheme and port.
function wrapperOrigins(location) {
  const url = new URL(location.href);
  if (!["https:", "http:"].includes(url.protocol)) return [];
  const { hostname } = url;
  const label = hostname.split(".")[0];
  const targets = [];
  function allow(host) {
    url.hostname = host;
    targets.push(url.origin);
  }
  if (hostname === label + ".content.epix") {
    allow(label + ".epix");
    if (label.startsWith("epix1") && label.length > 20) allow(label);
  } else if (hostname === label + ".localhost" && /^(?:epix-epix1[a-z0-9]{38}|epix1[a-z0-9]{58})$/.test(label)) {
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) allow(host);
  } else {
    targets.push(url.origin);
  }
  const ancestor = location.ancestorOrigins?.[0];
  if (!ancestor) return targets;
  return targets.includes(ancestor) ? [ancestor] : [];
}

// Only the parent wrapper owns the socket. Never replay a write after disconnect.
function connectLockr(onOpen, onClose, frame = window, onIdentity = () => {}) {
  const { parent, location } = frame;
  const nonce = new URLSearchParams(location.search).get("wrapper_nonce");
  let origins = wrapperOrigins(location);
  const pending = new Map();
  let sequence = 0;
  function send(message) {
    if (sequence >= 999999) throw new Error("Reopen Epix Lockr to continue.");
    const id = ++sequence;
    const payload = { ...message, id, wrapper_nonce: nonce };
    for (const origin of origins) parent.postMessage(payload, origin);
    return id;
  }
  function cmd(command, params = {}) {
    return new Promise((resolve, reject) => {
      const id = send({ cmd: command, params });
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("No response from EpixNet. Refresh before retrying."));
      }, 120000);
      pending.set(id, result => {
        clearTimeout(timer);
        if (result?.error) reject(new Error(result.error));
        else resolve(result);
      });
    });
  }
  if (!nonce || parent === frame || !origins.length) {
    onClose("Open this xite through your EpixNet node.");
    return;
  }
  frame.addEventListener("message", ({ source, origin, data }) => {
    if (source !== parent || !origins.includes(origin) || !data) return;
    // Browsers without ancestorOrigins learn the exact alias on first reply.
    if (origins.length > 1) origins = [origin];
    switch (data.cmd) {
      case "response":
        pending.get(data.to)?.(data.result);
        pending.delete(data.to);
        break;
      case "ping": send({ cmd: "response", to: data.id, result: "pong" }); break;
      case "setSiteInfo":
        if (data.params?.event?.[0] === "cert_changed") onIdentity();
        break;
      case "wrapperReady": send({ cmd: "innerReady" }); break;
      case "wrapperOpenedWebsocket": onOpen(cmd, origin); break;
      case "wrapperClosedWebsocket":
        for (const callback of pending.values()) callback({ error: "Connection lost. Refresh to check your files." });
        pending.clear();
        onClose("Reconnecting to EpixNet…");
        break;
    }
  });
  send({ cmd: "innerReady" });
  send({ cmd: "wrapperSetViewport", params: "width=device-width, initial-scale=1" });
}

if (typeof module !== "undefined") module.exports = { connectLockr, wrapperOrigins };
