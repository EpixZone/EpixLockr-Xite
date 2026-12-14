"use strict";

// Only the parent wrapper owns the socket. Never replay a write after disconnect.
function connectFiles(onOpen, onClose) {
  const nonce = new URLSearchParams(location.search).get("wrapper_nonce");
  const pending = new Map();
  let sequence = 0;
  function send(message) {
    if (sequence >= 999999) throw new Error("Reopen Epix Files to continue.");
    const id = ++sequence;
    parent.postMessage({ ...message, id, wrapper_nonce: nonce }, "*");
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
  if (!nonce || parent === window) {
    onClose("Open this xite through your EpixNet node.");
    return;
  }
  addEventListener("message", ({ source, data }) => {
    if (source !== parent || !data) return;
    switch (data.cmd) {
      case "response":
        pending.get(data.to)?.(data.result);
        pending.delete(data.to);
        break;
      case "ping": send({ cmd: "response", to: data.id, result: "pong" }); break;
      case "wrapperReady": send({ cmd: "innerReady" }); break;
      case "wrapperOpenedWebsocket": onOpen(cmd); break;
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
