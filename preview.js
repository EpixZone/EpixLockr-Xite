"use strict";

const FilePreview = (() => {
  const CHANNEL = "epix-files/preview/1";
  const script = new URL("./preview-worker.js", location.href);
  let current;

  async function controlPage() {
    // Never install a worker on a shared gateway or on wrapper chrome.
    // A hybrid address fills the entire DNS label. Only legacy content
    // hosts carry the node's "epix-" prefix.
    const local = /^(?:epix-(epix1[a-z0-9]{38})|(epix1[a-z0-9]{58}))\.localhost$/.exec(location.hostname);
    const isolated = (local && FileCrypto.isLockrAddress(local[1] || local[2])) ||
      /^[a-z0-9-]+\.content\.epix$/.test(location.hostname);
    if (!isolated || !isSecureContext || self.origin !== location.origin || !navigator.serviceWorker) {
      throw new Error("Streaming needs an isolated EpixNet browser tab. Open this Lockr on your local node.");
    }
    const workers = navigator.serviceWorker;
    await workers.register(script, { updateViaCache: "none" });
    if (workers.controller?.scriptURL === script.href) return;
    await new Promise((resolve, reject) => {
      function finish() {
        clearTimeout(timer);
        workers.removeEventListener("controllerchange", finish);
        if (workers.controller?.scriptURL === script.href) resolve();
        else reject(new Error("Could not start streaming. Reopen this Lockr and try again."));
      }
      const timer = setTimeout(finish, 10000);
      workers.addEventListener("controllerchange", finish);
    });
  }

  // Limit playback prefetch even if the browser would otherwise read a whole
  // song. A fresh range (for example a seek or MP4 index) can always start.
  function bufferedAhead(player) {
    if (player.seeking || player.readyState < 3) return 0;
    for (let i = 0; i < player.buffered.length; i++) {
      if (player.buffered.start(i) <= player.currentTime && player.currentTime < player.buffered.end(i)) {
        return player.buffered.end(i) - player.currentTime;
      }
    }
    return 0;
  }

  // A paused player can stay buffered for longer than a worker request.
  // Poll only while playback is ahead, and stop as soon as the request ends.
  async function waitForPlayback(player, port, closed) {
    let nextPing = performance.now() + 15000;
    while (bufferedAhead(player) > 20) {
      await new Promise(resolve => setTimeout(resolve, 250));
      if (closed()) return;
      if (performance.now() >= nextPing) {
        port.postMessage("buffered");
        nextPing = performance.now() + 15000;
      }
    }
  }

  async function answer(event) {
    if (event.data?.channel !== CHANNEL || event.origin !== location.origin ||
        event.source !== navigator.serviceWorker.controller || event.source?.scriptURL !== script.href) return;
    const port = event.ports[0];
    if (!port) return;
    const active = current;
    let cancelled = false;
    const closed = () => cancelled || current !== active;
    port.onmessage = () => { cancelled = true; };
    try {
      if (!active || event.data.token !== active.token) return port.postMessage(null);
      const { reader, player, type } = active;
      const { range } = event.data;
      if (!range) return port.postMessage({ size: reader.size, type });
      const { start, end, first } = range;
      if (!first && player instanceof HTMLMediaElement) await waitForPlayback(player, port, closed);
      if (closed()) return port.postMessage(null);
      const bytes = await reader.read(start, end);
      if (closed()) {
        bytes.fill(0);
        return port.postMessage(null);
      }
      port.postMessage(bytes, [bytes.buffer]);
    } catch (error) {
      port.postMessage(null);
      if (active && !closed()) active.fail(error);
    } finally {
      port.close();
    }
  }
  if (self.origin !== "null" && "serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", answer);
  }

  function close() {
    current?.reader.close();
  }

  function open(lockr, entry, details, container) {
    close();
    const reader = lockr.openReader(entry);
    const { type, name } = details;
    const pdf = type === "application/pdf";
    const image = type.startsWith("image/");
    const elements = { application: "div", image: "img", audio: "audio", video: "video" };
    const player = document.createElement(elements[type.split("/")[0]]);
    const info = document.createElement("small");
    info.setAttribute("role", "status");
    info.textContent = pdf ? "Opening the first page…" : "Opening preview…";
    container.replaceChildren(player, info);
    const active = current = { reader, type, player, token: Access.id(), fail };
    function fail(error) {
      if (current !== active) return;
      close();
      info.textContent = error.message || "Could not open this file.";
      container.replaceChildren(info);
    }
    reader.signal.addEventListener("abort", () => {
      if (current === active) current = null;
      if (player instanceof HTMLMediaElement) {
        player.pause();
        player.removeAttribute("src");
        player.load();
      } else if (image) player.removeAttribute("src");
      container.replaceChildren();
    }, { once: true });

    if (pdf) {
      PdfViewer.open(player, reader, reader.signal, fail)
        .then(() => info.remove()).catch(fail);
      return reader.signal;
    }
    controlPage().then(async () => {
      if (current !== active) return;
      const url = new URL(".epix-preview/" + active.token, location.href);
      player.onerror = () => fail(new Error("Cannot preview this file. Check its format and that the chunks are available."));
      if (image) {
        player.alt = name;
        player.onload = () => info.remove();
        player.src = url.href;
        return;
      }
      player.controls = true;
      player.playsInline = true;
      player.setAttribute("controlslist", "nodownload");
      player.setAttribute("aria-label", name);
      player.onwaiting = () => { info.textContent = "Buffering…"; };
      player.onplaying = () => { info.textContent = entry.envelope ? "Streaming encrypted media" : "Streaming"; };
      player.onpause = () => { info.textContent = player.ended ? "Playback finished" : "Paused"; };
      player.src = url.href;
      try {
        await player.play();
      } catch (error) {
        if (error.name === "NotAllowedError") info.textContent = "Press play to start.";
        else if (error.name !== "AbortError") throw error;
      }
    }).catch(fail);
    return reader.signal;
  }
  return { open, close, controlPage };
})();
