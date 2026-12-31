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

  const reconnecting = "Waiting for a peer. Playback will retry automatically…";

  function finishMediaWait(session, request) {
    session.waiting.delete(request);
    if (!session.waiting.size && session.info.textContent === reconnecting) session.info.textContent = "";
  }

  // Keep the same worker response and playback position. Only retry a
  // missing verified range, never a changed file or failed access check.
  // Sleeping outside reader.read leaves its serial queue free for seeks.
  async function readMedia(session, reader, { start, end }, request) {
    let delay = 500;
    let deadline;
    try {
      while (!request.closed()) {
        try {
          return await reader.read(start, end);
        } catch (error) {
          if (error?.message !== "Verified file range unavailable") throw error;
          if (request.closed()) return;
          deadline ??= performance.now() + 90000;
          if (performance.now() + delay >= deadline) throw error;
          session.waiting.add(request);
          session.info.textContent = reconnecting;
          await request.wait(delay);
          if (performance.now() >= deadline) throw error;
          delay = Math.min(5000, delay * 2);
        }
      }
    } finally {
      finishMediaWait(session, request);
    }
  }

  function rangeRequest(session, active, port) {
    let cancelled = false, wake;
    function closed() {
      return cancelled || !active || current !== session || active.reader.signal.aborted ||
        active.player.src !== active.src;
    }
    function cancel() {
      cancelled = true;
      wake?.();
    }
    port.onmessage = cancel;
    function wait(delay) {
      const { signal } = active.reader;
      return new Promise(resolve => {
        function resume() {
          clearTimeout(timer);
          signal.removeEventListener("abort", resume);
          wake = null;
          // Renew the worker timeout before another node read.
          if (!closed()) port.postMessage("buffered");
          resolve();
        }
        const timer = setTimeout(resume, delay);
        wake = resume;
        signal.addEventListener("abort", resume, { once: true });
      });
    }
    return { cancel, closed, wait };
  }

  async function answer(event) {
    if (event.data?.channel !== CHANNEL || event.origin !== location.origin ||
        event.source !== navigator.serviceWorker.controller || event.source?.scriptURL !== script.href) return;
    const port = event.ports[0];
    if (!port) return;
    const session = current;
    const token = event.data.token;
    const active = session?.token === token ? session : session?.alternates.get(token);
    const request = rangeRequest(session, active, port);
    const { closed } = request;
    try {
      if (closed()) return port.postMessage(null);
      const { reader, player, type } = active;
      const { range } = event.data;
      if (!range) return port.postMessage({ size: reader.size, type });
      const { start, end, first } = range;
      if (!first && player instanceof HTMLMediaElement) await waitForPlayback(player, port, closed);
      if (closed()) return port.postMessage(null);
      const bytes = player instanceof HTMLMediaElement
        ? await readMedia(session, reader, range, request)
        : await reader.read(start, end);
      if (closed()) {
        bytes?.fill(0);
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

  // A variant gets its own capability, range reader and lifetime. Keep the
  // original reader available for fallback, but only serve the selected URL.
  function mediaSource(reader, type, player, fail) {
    const token = Access.id();
    const src = new URL(".epix-preview/" + token, location.href).href;
    return { reader, type, player, token, src, fail };
  }

  async function alternate(lockr, session, file, signal, fail) {
    signal.throwIfAborted();
    await lockr.openPublic(file);
    signal.throwIfAborted();
    session.reader.signal.throwIfAborted();
    const { type } = lockr.details(file);
    const reader = lockr.openReader(file, EpixPlayback.MediaTransfer);
    const source = mediaSource(reader, type, session.player, fail);
    session.alternates.set(source.token, source);
    signal.addEventListener("abort", reader.close, { once: true });
    reader.signal.addEventListener("abort", () => {
      session.alternates.delete(source.token);
      signal.removeEventListener("abort", reader.close);
    }, { once: true });
    return { src: source.src, close: reader.close, entry: file, transfer: reader.transfer };
  }

  function attachControls(lockr, entry, session, container) {
    const { player, reader, fail } = session;
    // A clone with an older viewer bundle can still use native playback.
    if (typeof EpixPlayback === "undefined") return;
    const controls = document.createElement("div");
    controls.className = "ep-track-options";
    const notice = document.createElement("small");
    notice.className = "ep-track-notice";
    notice.setAttribute("role", "status");
    notice.hidden = true;
    const options = LockrPlayback.choices(lockr, entry, (file, signal, error) =>
      alternate(lockr, session, file, signal, error));
    if (options.captions?.length || options.sources?.length) {
      const shell = container.querySelector(".epix-playback") || container;
      shell.append(controls, notice);
    }
    const onSource = file => {
      for (const request of session.waiting) request.cancel();
      if (!reader.signal.aborted) EpixPlayback.switchTransfer?.(player, file.transfer);
      container.dispatchEvent(new CustomEvent("playbacksource", { detail: file.entry || entry }));
    };
    if (options.sources?.length) reader.signal.addEventListener("abort", () => onSource({}), { once: true });
    const attached = EpixPlayback.attach({
      ...options, player, signal: reader.signal, container: controls, onError: fail, onSource,
      onStatus(message) {
        notice.textContent = message;
        notice.hidden = !message;
      }
    });
    session.fail = attached.fail;
  }

  function open(lockr, entry, details, container, onFailure) {
    close();
    const { type, name } = details;
    const pdf = type === "application/pdf";
    const image = type.startsWith("image/");
    const styled = !pdf && !image && typeof EpixPlayback !== "undefined" && EpixPlayback.mountPlayback;
    const reader = lockr.openReader(entry, styled ? EpixPlayback.MediaTransfer : undefined);
    const info = document.createElement("small");
    info.setAttribute("role", "status");
    info.textContent = pdf ? "Opening the first page…" : "Opening preview…";
    let player;
    try {
      if (styled) {
        player = EpixPlayback.mountPlayback(container, type, reader.transfer);
        container.append(info);
      } else {
        const elements = { application: "div", image: "img", audio: "audio", video: "video" };
        player = document.createElement(elements[type.split("/")[0]]);
        container.replaceChildren(player, info);
      }
    } catch (error) {
      reader.close();
      container.replaceChildren();
      throw error;
    }
    const active = current = {
      ...mediaSource(reader, type, player, fail), alternates: new Map(), waiting: new Set(), info
    };
    function fail(error) {
      if (current !== active) return;
      close();
      info.textContent = error.message || "Could not open this file.";
      container.replaceChildren(info);
      onFailure?.();
    }
    reader.signal.addEventListener("abort", () => {
      if (current === active) current = null;
      for (const source of active.alternates.values()) source.reader.close();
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
      player.onerror = () => fail(new Error("Cannot preview this file. Check its format and that the chunks are available."));
      if (image) {
        player.alt = name;
        player.onload = () => info.remove();
        player.src = active.src;
        return;
      }
      if (!styled) player.controls = true;
      player.playsInline = true;
      player.setAttribute("controlslist", "nodownload");
      player.setAttribute("aria-label", name);
      info.textContent = "";
      player.onplaying = () => { info.textContent = ""; };
      player.src = active.src;
      attachControls(lockr, entry, active, container);
      try {
        await player.play();
      } catch (error) {
        if (error.name === "NotAllowedError") info.textContent = "Press play to start.";
        else if (error.name !== "AbortError") active.fail(error);
      }
    }).catch(fail);
    return reader.signal;
  }
  return { open, close, controlPage };
})();
