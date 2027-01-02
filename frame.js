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

// The top-level picker works in embedded browsers that cannot present a
// chooser inside an isolated Xite. Only the selected File crosses the port.
function bindFilePicker(frame, origin, nonce, input, select, unavailable, multiple) {
  let pending;
  function fallback() {
    pending?.close();
    input.onclick = null;
    if (input.isConnected) unavailable();
  }
  input.onclick = event => {
    if (!event.isTrusted) return;
    pending?.close();
    const { port1, port2 } = new frame.MessageChannel();
    pending = port1;
    port1.onmessageerror = () => {
      if (port1 === pending) fallback();
    };
    port1.onmessage = ({ data }) => {
      port1.close();
      if (!input.isConnected || port1 !== pending || data?.file === null) return;
      if (multiple && Array.isArray(data?.files)) {
        if (!data.files.every(file => file instanceof frame.File)) return fallback();
        if (data.files.length) select(data.files);
        return;
      }
      if (!(data?.file instanceof frame.File)) return fallback();
      select(data.file);
    };
    try {
      const request = { cmd: "wrapperPickFile", wrapper_nonce: nonce };
      if (multiple) request.multiple = true;
      frame.parent.postMessage(request, origin, [port2]);
      event.preventDefault();
    } catch {
      fallback();
    }
  };
}

// Only the parent wrapper owns the socket. Never replay a write after disconnect.
function connectLockr(onOpen, onClose, frame = window, onIdentity = () => {}, onSite = () => {}, onPicker = null) {
  const { parent, location } = frame;
  const query = new URLSearchParams(location.search);
  const nonce = query.get("wrapper_nonce");
  let pickerReady = false, connected = false;
  let origins = wrapperOrigins(location);
  const pending = new Map();
  let sequence = 0;
  function send(message) {
    // A long transfer may span more than one million range requests. Never
    // reuse a pending ID or enter the range reserved for wrapper commands.
    if (pending.size >= 999999) throw new Error("Too many pending requests.");
    do { sequence = sequence % 999999 + 1; } while (pending.has(sequence));
    const id = sequence;
    const payload = { ...message, id, wrapper_nonce: nonce };
    for (const origin of origins) parent.postMessage(payload, origin);
    return id;
  }
  function cmd(command, params = {}) {
    return new Promise((resolve, reject) => {
      const id = send({ cmd: command, params });
      // Verifying an entire file on disk can take minutes. Do not race a
      // still-running commit with a retry. Disconnect still rejects it.
      const committing = command === "wrapperPurchase" || command === "siteSign" || command === "fileJoin" ||
        (command === "fileImport" && ["hash", "consume"].includes(params.action)) ||
        (command === "fileUpload" && ["begin", "finish"].includes(params.action));
      const timer = committing ? null : setTimeout(() => {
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
  // The wrapper updates this tab's history without sending a response.
  cmd.replaceState = state => send({ cmd: "wrapperReplaceState", params: [state, "", null] });
  if (!nonce || parent === frame || !origins.length) {
    onClose("Open this xite through your EpixNet node.");
    return;
  }
  function requestPicker(origin, supported) {
    if (!onPicker || !supported || pickerReady || connected || query.get("pick") !== "1") return;
    pickerReady = true;
    parent.postMessage({ cmd: "wrapperPickerReady", wrapper_nonce: nonce }, origin);
  }
  function acceptPicker(address, ports) {
    if (!pickerReady || ports?.length !== 1 || !(ports[0] instanceof frame.MessagePort)) return;
    if (typeof address !== "string" || !/^epix1[a-z0-9]{38}(?:[a-z0-9]{20})?$/.test(address)) return;
    connected = true;
    pickerReady = false;
    onPicker(address, ports[0]);
  }
  frame.addEventListener("message", ({ source, origin, data, ports }) => {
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
        onSite(data.params);
        if (data.params?.event?.[0] === "cert_changed") onIdentity();
        break;
      case "wrapperReady": send({ cmd: "innerReady" }); break;
      case "wrapperPicker": acceptPicker(data.address, ports); break;
      case "wrapperOpenedWebsocket":
        cmd.multipleFiles = data.multipleFiles === true;
        cmd.bindFilePicker = data.filePicker === true && frame.MessageChannel
          ? (input, select, unavailable, multiple = false) => bindFilePicker(frame, origin, nonce, input, select, unavailable,
            multiple && data.multipleFiles === true)
          : undefined;
        requestPicker(origin, data.xitePicker === true);
        onOpen(cmd, origin);
        break;
      case "wrapperClosedWebsocket":
        pickerReady = false;
        for (const callback of pending.values()) callback({ error: "Connection lost. Refresh to check your files." });
        pending.clear();
        onClose("Reconnecting to EpixNet…");
        break;
    }
  });
  send({ cmd: "innerReady" });
  send({ cmd: "wrapperSetViewport", params: "width=device-width, initial-scale=1" });
}

// Only the initial request may prompt. Poll the same download on this
// connection and keep optional dependencies out of startup.
async function requireXid(cmd, update, wait = () => new Promise(resolve => setTimeout(resolve, 1500))) {
  const address = "epix1xauthduuyn63k6kj54jzgp4l8nnjlhrsyaku8c";
  update("Checking the xID directory…");
  for (let step = 0; step <= 80; step++) {
    const reply = await cmd("xitePrerequisite", { address, download: step === 0 });
    if (reply?.address !== address) break;
    if (reply.status === "ready") return;
    if (reply.status === "declined") throw new Error("Epix Lockr needs xID. Try again to install it.");
    if (reply.status !== "downloading") break;
    update("Downloading xID from peers…");
    await wait();
  }
  throw new Error("Waiting for xID. Try again when a peer is online.");
}

if (typeof module !== "undefined") module.exports = { connectLockr, wrapperOrigins, requireXid };
