"use strict";

// The wrapper binds a fresh port to one editor draft. Everything about the
// owner, folders, file names and permissions stays on this side of that port.
const AttachmentPicker = (() => {
  const limit = 100;
  const changed = "The Lockr, folder or identity changed. Refresh and review the attachments again.";
  const cipher = typeof FileCrypto !== "undefined" ? FileCrypto : require("./vendor/crypto.js");
  const access = typeof Access !== "undefined" ? Access : require("./access.js");

  function check(ok, message = changed) {
    if (!ok) throw new Error(message);
  }

  function validFiles(files) {
    if (!Array.isArray(files) || files.length > limit) return false;
    for (const file of files) {
      if (!(file instanceof File) || !Number.isSafeInteger(file.size) || file.size < 1) return false;
    }
    return true;
  }

  // Accept the port and verify the manager in either order. A personal clone
  // must never advertise itself as the manager or serve a picker request.
  class Session {
    #state = "boot";
    #port;
    #manager;
    #caller;

    constructor(request, close) {
      this.request = request;
      this.close = close;
    }

    get caller() { return this.#caller; }
    get pending() { return this.#state === "pending"; }

    bind(caller, port) {
      if (this.#port || this.#state !== "boot" || !cipher.isLockrAddress(caller)) {
        port.postMessage({ type: "unavailable" });
        port.close();
        return;
      }
      this.#caller = caller;
      this.#port = port;
      port.onmessage = event => this.receive(event);
      port.onmessageerror = () => this.end("cancel");
      port.onclose = () => this.end();
      this.ready();
    }

    authorize(manager) {
      this.#manager = manager;
      this.ready();
    }

    ready() {
      if (this.#state !== "boot" || !this.#manager || !this.#port) return;
      this.#state = "waiting";
      this.#port.postMessage({ type: "ready" });
    }

    receive({data, ports}) {
      if (this.#state === "closed") return;
      if (ports?.length || !data || typeof data !== "object") return this.end("cancel");
      const count = Object.keys(data).length;
      if (count === 1 && data.type === "cancel") return this.end();
      if (count === 1 && data.type === "done" && this.#state === "sent") return this.end();
      if (count === 1 && data.type === "focus") return globalThis.focus?.();
      if (count !== 2 || data.type !== "request" || this.#state !== "waiting" || !validFiles(data.files)) {
        return this.end("cancel");
      }
      this.#state = "pending";
      this.request(data.files);
    }

    progress(done, total) {
      if (this.pending) this.#port.postMessage({ type: "progress", done, total });
    }

    send(lockr, entries, keepOpen) {
      check(this.pending && lockr.own && cipher.isLockrAddress(lockr.address));
      check(entries.length > 0 && entries.length <= limit);
      const current = new Set(lockr.catalog.files);
      const links = entries.map(entry => {
        check(current.has(entry) && typeof entry.id === "string" && /^[a-f0-9]{32}$/.test(entry.id));
        return "epix://" + lockr.address + "/?file=" + entry.id;
      });
      this.#state = keepOpen ? "waiting" : "sent";
      this.#port.postMessage({ type: "result", links, keepOpen });
    }

    end(type) {
      if (this.#state === "closed") return;
      this.#state = "closed";
      if (type) this.#port?.postMessage({ type });
      this.#port?.close();
      this.close();
    }
  }

  // Recheck the signed directory on disk as well as the current in-memory
  // selection. Only a successful upload in this batch can advance its revision.
  function snapshot({lockr, folder, type}) {
    check(lockr?.own);
    return { lockr, folder, type, raw: lockr.raw, signer: lockr.signer, xid: lockr.xid };
  }

  function matches(scope, {lockr, folder, type}) {
    return scope.lockr === lockr && lockr.own && scope.raw === lockr.raw && scope.signer === lockr.signer &&
      scope.xid === lockr.xid && scope.folder === folder && scope.type === type &&
      (type !== "encrypted" || (lockr.seed && lockr.activeAuthor === lockr.signer));
  }

  async function verify(scope, state, signal) {
    signal.throwIfAborted();
    check(matches(scope, state()));
    const { lockr } = scope;
    const site = await lockr.cmd("siteInfo");
    check(site.settings?.own === true && site.privatekey === true &&
      (site.content?.address || site.address) === lockr.address && site.auth_address === scope.signer &&
      (site.xid_directory || null) === scope.xid);
    if (scope.type === "encrypted") check(site.keyAccess !== false && lockr.usingXid);
    check(await lockr.readCatalog() === scope.raw && matches(scope, state()));
    signal.throwIfAborted();
  }

  const normalized = name => name.normalize("NFC").toLowerCase();

  function uniqueFile(file, names) {
    const dot = file.name.lastIndexOf(".");
    const stem = dot > 0 ? file.name.slice(0, dot) : file.name;
    const suffix = dot > 0 ? file.name.slice(dot) : "";
    let name = file.name;
    let n = 2;
    while (names.has(normalized(name))) name = stem + " (" + n++ + ")" + suffix;
    names.add(normalized(name));
    if (name === file.name) return file;
    return new File([file], name, { type: file.type, lastModified: file.lastModified });
  }

  function uploadDestination(scope, resolved, rules, detailsFor) {
    const { lockr, folder, type } = scope;
    const names = new Set();
    const encrypted = type === "encrypted";
    const tree = encrypted ? resolved : lockr.publicFolders();
    const path = tree.path(folder);
    const people = encrypted ? resolved.people({ folder, groups: [], people: [] }) : null;
    // Reuse names from the open folder. A paste must not synchronously
    // unlock thousands of encrypted file keys to find duplicate names.
    for (const entry of lockr.catalog.files) {
      if (!encrypted && entry.folder === folder) names.add(normalized(entry.name));
      if (encrypted && rules.get(entry.id)?.folder === folder) {
        const details = detailsFor(entry);
        if (details) names.add(normalized(details.name));
      }
    }
    return { path, people, names };
  }

  function reviewPlan(scope, items, destination, detailsFor) {
    const { lockr, type } = scope;
    const uploads = items.some(item => !item.entry);
    check(!uploads || destination, "Open the folder where you want to upload these files.");
    const encrypted = (uploads && type === "encrypted") || items.some(item => item.entry?.envelope);
    const policy = encrypted ? lockr.policy() : null;
    const resolved = policy && access.resolve(policy);
    const rules = new Map(policy?.files.map(rule => [rule.id, rule]));
    const target = uploads ? uploadDestination(scope, resolved, rules, detailsFor) : {};
    const plan = { scope, uploads, path: target.path, people: target.people, items: [] };
    const current = new Set(lockr.catalog.files);
    for (const item of items) {
      if (!item.entry) {
        plan.items.push({ item, file: uniqueFile(item.file, target.names) });
        continue;
      }
      const entry = item.entry;
      check(current.has(entry));
      const details = lockr.details(entry);
      const rule = rules.get(entry.id);
      check(!entry.envelope || rule, "Upgrade this older file in Manage access to review its readers.");
      plan.items.push({ item, details, people: rule && resolved.people(rule) });
    }
    return plan;
  }

  function create(ui) {
    const { root, node, group, button, state, render, panel, run, size, show, close, status } = ui;
    let items = [], automatic, active, owner, connected = true;
    const session = new Session(request, finish);
    const cancel = () => session.end("cancel");
    const count = () => items.length + (items.length === 1 ? " file" : " files");
    const readers = people => people ? "Encrypted · " + ui.grantSummary(people) : "Public · Anyone can download";
    const trail = path => path?.map(part => part.name).join(" / ") || "Top level";
    const caller = () => group("attach-address", node("small", "Requesting Xite"), node("code", session.caller));

    function finish() {
      connected = false;
      active?.abort();
      items = [];
      automatic = null;
      root.hidden = true;
      root.replaceChildren();
      close();
    }

    function invalidate() {
      automatic = null;
      active?.abort();
      items = items.filter(item => !item.entry);
    }

    function repaint() {
      if (state().lockr) render();
      else draw();
    }

    function request(files) {
      const allow = files.length && automatic && matches(automatic, state()) && state().lockr.usingXid &&
        !panel.open && !ui.busy();
      items = files.map(file => ({ file }));
      automatic = null;
      repaint();
      if (allow) void run(() => submit(plan(), true));
    }

    function add(files) {
      if (!session.pending || active || panel.open || ui.busy()) return;
      if (!validFiles(files) || items.length + files.length > limit) {
        return status("Choose up to 100 nonempty files at a time.", true);
      }
      items.push(...files.map(file => ({file})));
      draw();
    }

    function chooseFiles() {
      const input = Object.assign(node("input"), { type: "file", multiple: true, id: "attachment-files" });
      input.onchange = () => add(Array.from(input.files));
      const label = node("label", "Add files", "button attach-add");
      label.append(input);
      return label;
    }

    function toggle(entry) {
      const before = items.find(item => item.entry === entry);
      if (before) items.splice(items.indexOf(before), 1);
      else {
        check(items.length < limit, "Attach up to 100 files at a time.");
        if (entry.envelope && !state().lockr.seed) return ui.unlock(() => toggle(entry));
        state().lockr.details(entry);
        items.push({ entry });
      }
      if (panel.open) close();
      render();
    }

    function select(entry) {
      const picked = items.some(item => item.entry === entry);
      const control = button(picked ? "Selected" : "Select", () => toggle(entry), picked ? "primary" : "");
      control.setAttribute("aria-pressed", String(picked));
      control.disabled = !session.pending || !!active;
      return control;
    }

    function plan() {
      const location = state();
      check(session.pending && items.length);
      return reviewPlan(snapshot(location), items, location.destination, ui.detailsFor);
    }

    function remove(item) {
      items.splice(items.indexOf(item), 1);
      close();
      render();
    }

    function listItem(row) {
      const { item, file, details, people } = row;
      const info = node("div", null, "grow");
      info.append(node("bdi", file?.name || details.name));
      if (file) info.append(node("small", "Upload · " + size(file.size)));
      else info.append(node("small", trail(details.path) + " · " + readers(people)));
      if (item.error) info.append(node("small", item.error, "attach-error"));
      if (item.missingThumbnail) info.append(node("small", "Uploaded without a thumbnail.", "attach-error"));
      return group("attach-item", info, button("Remove", () => remove(item), "plain"));
    }

    async function thumbnailOption(batch) {
      const supported = batch.items.some(row => ui.supportedThumbnail(row.file));
      if (!supported || !await ui.canGenerateThumbnail()) return null;
      return ui.thumbnailChoice(batch.scope.type === "encrypted", true);
    }

    async function review() {
      const batch = plan();
      const { lockr } = batch.scope;
      const intro = group("attach-target", node("strong", ui.lockrName(lockr)), node("code", lockr.address),
        node("small", lockr.xid || "Local owner"));
      if (batch.uploads) intro.append(node("strong", "Upload to " + trail(batch.path)), node("p", readers(batch.people)));
      const controls = [caller(), intro, group("attach-list", ...batch.items.map(listItem)),
        node("small", "The editor receives file links only. Encrypted links keep their existing access requirements.")];
      const opt = Object.assign(node("input"), { type: "checkbox", checked: false });
      if (batch.uploads && lockr.usingXid) {
        const label = node("label", null, "choice");
        label.append(opt, node("span", "Automatically upload future files from this draft"));
        controls.push(group("attach-opt", label,
          node("small", "Allow this Xite to publish more files in this folder without asking again. Only allow a trusted editor. Close the picker to stop.")));
      }
      const thumbnail = await thumbnailOption(batch);
      if (!session.pending || !matches(batch.scope, state())) return;
      if (thumbnail) controls.push(thumbnail.label);
      const label = batch.uploads ? "Upload and attach" : "Attach links";
      controls.push(button(label, () => {
        // This consent belongs to the displayed files only. Automatic
        // follow-up batches are new plans and never inherit this flag.
        batch.thumbnails = thumbnail?.input.checked === true;
        return submit(batch, opt.checked);
      }, "primary"));
      show("Review attachments", ...controls);
    }

    function queueButtons(controls, lockr, destination) {
      const queued = items.some(item => !item.entry);
      const hint = destination ? "Drop or paste files here, or select existing files." :
        "Select files from your Lockr or open a folder to upload.";
      root.append(node("p", count() + " · " + hint));
      const retry = items.some(item => item.error);
      const reviewButton = button(retry ? "Review and retry" : "Review attachments", review, "primary");
      reviewButton.disabled = !lockr?.own || !items.length || (queued && !destination);
      controls.append(chooseFiles(), reviewButton);
      if (items.length) controls.append(button("Clear", () => { items = []; repaint(); }));
    }

    function draw() {
      if (!connected || active) return;
      const { lockr, destination } = state();
      if (owner !== lockr) invalidate();
      owner = lockr;
      if (automatic && !matches(automatic, state())) automatic = null;
      root.hidden = false;
      const heading = node("strong", automatic ? "Automatic uploads on" : "Attach files");
      const controls = group("actions");
      if (session.caller) root.replaceChildren(heading, caller());
      else root.replaceChildren(heading, node("small", "Waiting for the requesting editor…"));
      if (automatic && !session.pending) {
        root.append(node("p", "Return to the editor to continue. Future files from this draft go to " +
          ui.lockrName(lockr) + " / " + automatic.path + " · " + automatic.review));
        controls.append(button("Stop automatic uploads", cancel));
      } else {
        if (session.pending) queueButtons(controls, lockr, destination);
        controls.append(button("Cancel", cancel, "plain"));
      }
      root.append(controls);
    }

    function meter(batch, controller) {
      const text = node("strong", "Checking access…");
      const bar = node("progress");
      bar.setAttribute("aria-label", "Attachment progress");
      const stop = Object.assign(node("button", "Stop upload"), { type: "button" });
      stop.onclick = () => controller.abort();
      root.replaceChildren(text, caller(), bar, stop);
      root.scrollIntoView?.({ block: "nearest" });
      let lastPercent = -1;
      return (index, done, total, phase) => {
        const stages = { checking: "Checking", finishing: "Signing", thumbnail: "Creating thumbnail for" };
        const stage = stages[phase] || "Uploading";
        text.textContent = stage + " " + (index + 1) + " of " + count() + " · " + batch.items[index].file.name;
        bar.max = total;
        bar.value = done;
        stop.hidden = phase === "finishing";
        const percent = Math.floor(100 * (index + done / total) / batch.items.length);
        if (percent !== lastPercent) session.progress(percent, 100);
        lastPercent = percent;
      };
    }

    async function uploadRow(batch, index, report, signal) {
      const { lockr, folder, type } = batch.scope;
      const { file, item } = batch.items[index];
      const privateFile = type === "encrypted";
      await verify(batch.scope, state, signal);
      const options = { folder, signal };
      const requested = batch.thumbnails && ui.supportedThumbnail(file);
      if (requested) {
        report(index, 0, 1, "thumbnail");
        await ui.generateThumbnail(file, options);
        await verify(batch.scope, state, signal);
      }
      report(index, 0, 1, "uploading");
      const previous = lockr.catalog.files[0];
      await lockr.upload(file, privateFile ? [] : null, (done, total, phase) => {
        report(index, done, total, phase);
        if (phase === "finishing") return verify(batch.scope, state, signal);
      }, options);
      const entry = lockr.catalog.files[0];
      check(entry && entry !== previous && entry.size === file.size && !!entry.envelope === privateFile);
      item.entry = entry;
      item.missingThumbnail = requested && !ui.savedThumbnail(lockr, entry);
      if (privateFile) ui.rememberName(entry, lockr.details(entry));
      delete item.file;
      delete item.error;
      batch.scope.raw = lockr.raw;
    }

    async function process(batch, report, signal) {
      for (const [index, row] of batch.items.entries()) {
        if (!row.file) continue;
        signal.throwIfAborted();
        try {
          await uploadRow(batch, index, report, signal);
        } catch (error) {
          signal.throwIfAborted();
          row.item.error = error.message || "Upload failed";
        }
      }
      if (items.some(item => item.error)) throw new Error("Some uploads failed. Review and retry only the failed files.");
      await verify(batch.scope, state, signal);
    }

    function sendLinks(batch, keepOpen) {
      session.send(batch.scope.lockr, items.map(item => item.entry), keepOpen);
      items = [];
      if (keepOpen) automatic = { ...batch.scope, path: trail(batch.path), review: readers(batch.people) };
    }

    function thumbnailWarning(batch, keepOpen) {
      const missing = items.filter(item => item.missingThumbnail);
      const names = missing.map(item => node("bdi", batch.scope.lockr.details(item.entry).name));
      show("Uploaded without thumbnails",
        node("p", "The originals are saved. You can add thumbnails later from their previews."),
        group("attach-list thumbnail-warnings", ...names), caller(),
        button("Attach links", async () => {
          check(session.pending && batch.items.every((row, i) => items[i] === row.item));
          await verify(batch.scope, state, new AbortController().signal);
          sendLinks(batch, keepOpen);
          close();
          render();
        }, "primary"));
    }

    async function submit(batch, keepOpen) {
      const { lockr } = batch.scope;
      check(!active && session.pending && matches(batch.scope, state()));
      check(batch.items.length === items.length && batch.items.every((row, index) => row.item === items[index]));
      if (keepOpen) check(batch.uploads && lockr.usingXid);
      automatic = null;
      close();
      const controller = new AbortController();
      active = controller;
      try {
        await process(batch, meter(batch, controller), controller.signal);
        if (items.some(item => item.missingThumbnail)) thumbnailWarning(batch, keepOpen);
        else sendLinks(batch, keepOpen);
      } catch (error) {
        if (controller.signal.aborted) return "Upload stopped. Completed files stay in your Lockr.";
        throw error;
      } finally {
        active = null;
        if (connected) render();
      }
    }

    function ingest(event, data) {
      if (!data?.files?.length || !session.pending || panel.open) return;
      event.preventDefault();
      add(Array.from(data.files));
    }

    globalThis.addEventListener("paste", event => ingest(event, event.clipboardData));
    globalThis.addEventListener("dragover", event => {
      if (session.pending && event.dataTransfer?.types.includes("Files")) event.preventDefault();
    });
    globalThis.addEventListener("drop", event => ingest(event, event.dataTransfer));
    draw();
    return {
      bind: (callerAddress, port) => session.bind(callerAddress, port),
      authorize: manager => session.authorize(manager),
      unavailable: () => session.end("unavailable"),
      invalidate, select, draw, cancel
    };
  }

  return { create, Session };
})();

if (typeof module !== "undefined") module.exports = AttachmentPicker;
