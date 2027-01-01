"use strict";

// Keep the selection local to one view and one catalog revision. An entry
// reference, unlike a file ID, cannot silently follow a replaced file.
const BulkFiles = (() => {
  const objects = typeof ObjectStore !== "undefined" ? ObjectStore : require("./object-store.js");
  const changed = "The selection changed. Review the files again.";
  const batchLimit = 256;

  class Selection {
    entries = new Set();
    bytes = 0;
    privateCount = 0;

    update(entry, checked) {
      if (this.entries.has(entry) === checked) return;
      if (checked) this.entries.add(entry);
      else this.entries.delete(entry);
      this.bytes += checked ? entry.size : -entry.size;
      if (entry.envelope) this.privateCount += checked ? 1 : -1;
    }

    // A name search may lose results when placeholder names are decrypted.
    // Reconcile only on a new result list, never on ordinary page changes.
    retain(matches) {
      if (matches === this.results) return;
      this.results = matches;
      if (!this.entries.size) return;
      const visible = new Set(matches);
      for (const entry of this.entries) {
        if (!visible.has(entry)) this.update(entry, false);
      }
    }

    clear() {
      this.results = null;
      this.entries.clear();
      this.bytes = this.privateCount = 0;
    }

    bind(lockr, view, folder, type) {
      // A paged catalog replaces its visible array on every turn. The
      // signed store stays the same until the next verified reload.
      const snapshot = lockr.partial && lockr.window ? lockr.store : lockr.catalog.files;
      const context = [lockr, snapshot, lockr.raw, lockr.signer, lockr.activeAuthor, !!lockr.seed, view, folder, type];
      if (!this.context?.every((value, i) => value === context[i])) this.clear();
      this.context = context;
    }

    reset() {
      this.context = null;
      this.clear();
    }
  }

  function pathsFor(tree, entry) {
    if (entry.layout === 3 || entry.layout === 4) return [objects.path(tree, entry)];
    const id = entry.object ?? entry.id;
    const length = Math.ceil(entry.size / 1048576);
    if (entry.layout !== undefined || !/^[a-f0-9]{32}$/.test(id) || !Number.isSafeInteger(length) ||
        length < 1 || length > batchLimit) throw new Error("Invalid file layout.");
    return Array.from({ length }, (_, i) => "data/objects/" + id + "/" + i + ".bin");
  }

  // Send whole files in each request, even with the legacy chunked format.
  // Pinning uses the dashboard's retention list. It never changes sharing.
  async function pin({ lockr, entries, enable, signal, progress }) {
    const files = lockr.catalog.files;
    const known = new Set(files);
    if (!entries.length || entries.some(entry => !known.has(entry))) throw new Error(changed);
    const tree = lockr.publicFolders();
    let paths = [], count = 0, done = 0;
    async function flush() {
      signal.throwIfAborted();
      if (files !== lockr.catalog.files) throw new Error(changed);
      const result = await lockr.cmd(enable ? "optionalFilePin" : "optionalFileUnpin",
        { address: lockr.address, inner_path: paths });
      if (result !== "ok") throw new Error("EpixNet could not confirm the pin change.");
      done += count;
      paths = [];
      count = 0;
      progress(done, entries.length);
    }
    for (const entry of entries) {
      const parts = pathsFor(tree, entry);
      if (paths.length + parts.length > batchLimit) await flush();
      paths.push(...parts);
      count++;
    }
    await flush();
  }

  function pinBatch(batch, confirmed) {
    return (signal, report) => pin({
      ...batch, signal,
      progress(count, total) {
        confirmed(count);
        report(count, total, "files");
      }
    });
  }

  function create(ui) {
    const { node, group, button, show, size, fileCount, state, label } = ui;
    const selection = new Selection();
    let boxes = new Map(), toolbar, checkPage, matches;
    const summary = () => fileCount(selection.entries.size) + " selected · " + size(selection.bytes);
    function reset() {
      selection.reset();
      boxes.clear();
      toolbar = checkPage = matches = null;
    }

    function refresh() {
      const chosen = selection.entries;
      let visible = 0;
      for (const [entry, box] of boxes) {
        box.checked = chosen.has(entry);
        if (box.checked) visible++;
      }
      checkPage.disabled = boxes.size === 0;
      checkPage.checked = !checkPage.disabled && visible === boxes.size;
      checkPage.indeterminate = visible > 0 && visible < boxes.size;
      const controls = group("actions bulk-tools");
      const selectionText = node("strong", chosen.size ? summary() : "Select page", "bulk-count");
      selectionText.setAttribute("aria-live", "polite");
      const heading = node("label", null, "bulk-page");
      heading.append(checkPage, selectionText);
      toolbar.replaceChildren(heading, controls);
      if (matches.length > boxes.size && chosen.size < matches.length) {
        controls.append(button("Select all " + matches.length.toLocaleString("en-US"), () => {
          for (const entry of matches) selection.update(entry, true);
          refresh();
        }, "plain"));
      }
      if (!chosen.size) return;
      if (state().own && !selection.privateCount) controls.append(button("Move", () => ui.move([...chosen])));
      controls.append(button("Pin", () => reviewPins(true)), button("Unpin", () => reviewPins(false)),
        button("Download ZIP", reviewZip, "primary"),
        button("Clear", () => { selection.clear(); refresh(); }, "plain"));
    }

    function draw(body, all, retained = all) {
      matches = all;
      selection.retain(retained);
      toolbar = group("bulk-bar");
      toolbar.setAttribute("role", "group");
      toolbar.setAttribute("aria-label", "File selection");
      checkPage = Object.assign(node("input"), { type: "checkbox" });
      checkPage.setAttribute("aria-label", "Select files on this page");
      checkPage.onchange = () => {
        for (const entry of boxes.keys()) selection.update(entry, checkPage.checked);
        refresh();
      };
      body.append(toolbar);
      refresh();
    }

    function checkbox(entry, name) {
      const box = Object.assign(node("input", null, "bulk-box"), { type: "checkbox" });
      box.setAttribute("aria-label", "Select " + name);
      box.onchange = () => {
        selection.update(entry, box.checked);
        refresh();
      };
      boxes.set(entry, box);
      return box;
    }

    function bind(lockr, view, folder, type) {
      boxes = new Map();
      toolbar = checkPage = matches = null;
      selection.bind(lockr, view, folder, type);
    }

    function review() {
      const lockr = state();
      const entries = [...selection.entries];
      const files = lockr.catalog.files;
      const current = () => lockr === state() && files === lockr.catalog.files &&
        selection.entries.size === entries.length && entries.every(entry => selection.entries.has(entry));
      const list = group("bulk-list");
      for (const entry of entries.slice(0, 12)) {
        list.append(group("bulk-item", node("bdi", label(entry)), node("small", size(entry.size))));
      }
      if (entries.length > 12) list.append(node("small", "And " + fileCount(entries.length - 12) + " more"));
      return { lockr, entries, current, list };
    }

    function reviewPins(enable) {
      const { lockr, entries, current, list } = review();
      const verb = enable ? "Pin" : "Unpin";
      const explain = enable ?
        "Keep these files out of automatic cleanup on this device. Missing files will download only when opened." :
        "Allow automatic cleanup of these files. Your local copies stay in place for now.";
      const apply = button(verb + " selected files", async () => {
        if (!current()) throw new Error(changed);
        let done = 0;
        try {
          await ui.transfer(verb, pinBatch({ lockr, entries, enable }, count => { done = count; }));
        } catch (error) {
          if (!current()) return;
          const reason = error.name === "AbortError" ? "Stopped." : error.message;
          throw new Error(reason + " Confirmed " + done + " of " + fileCount(entries.length) + ".");
        }
        if (!current()) return;
        ui.finish();
        return (enable ? "Pinned " : "Unpinned ") + fileCount(done) + " on this device.";
      }, "primary");
      show(verb + " files", node("strong", summary()), list, node("p", explain),
        node("small", "Applies to this selection only. Sharing and Sync all Lockr stay unchanged."), apply);
    }

    function skippedFiles(skipped) {
      const list = group("bulk-list");
      const draw = page => {
        list.replaceChildren();
        const start = page * 20;
        for (const file of skipped.slice(start, start + 20)) {
          list.append(node("small", (file.name || "Encrypted file") + " · " + file.reason));
        }
        if (skipped.length > 20) list.append(ui.pager(page, 20, skipped.length, draw));
        list.scrollTop = 0;
      };
      draw(0);
      return list;
    }

    function reviewZip() {
      const { lockr, entries, current, list } = review();
      const check = Object.assign(node("input"), { type: "checkbox", checked: false });
      const consent = node("label", null, "choice");
      consent.append(check, node("span", "Include decrypted copies of encrypted files I can open"));
      const privateCount = selection.privateCount;
      const start = button("Download selected as ZIP", async () => {
        if (!current()) throw new Error(changed);
        if (privateCount === entries.length && !check.checked) throw new Error("Choose whether to include decrypted copies.");
        const includeDecrypted = privateCount > 0 && check.checked;
        const result = await ui.transfer("Download ZIP", (signal, progress) => LockrZip.save({
          lockr, entries, includeDecrypted, signal, progress, name: "Lockr files.zip", controlPage: FilePreview.controlPage
        })).catch(error => {
          if (error.name === "AbortError") return null;
          throw error;
        });
        if (!current()) return;
        if (!result) return "ZIP download cancelled.";
        const message = fileCount(result.count) + " included · " + size(result.bytes);
        if (!result.skipped.length) {
          ui.finish();
          return message;
        }
        show("ZIP summary", node("strong", result.count ? message : "No files could be included. No ZIP saved."),
          node("p", fileCount(result.skipped.length) + " skipped"), skippedFiles(result.skipped));
      }, "primary");
      const warnings = privateCount ? [node("p", "The ZIP is unencrypted. Encrypted files are skipped unless you opt in.", "note"), consent] : [];
      show("Download ZIP", node("strong", summary()), list,
        node("p", "This may fetch missing parts from peers. Keep this window open until the download finishes."),
        ...warnings, start);
    }

    return { bind, checkbox, draw, reset, selection };
  }

  return { create, pin, pathsFor, Selection };
})();

if (typeof module !== "undefined") module.exports = BulkFiles;
