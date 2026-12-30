"use strict";

// Files stay in the browser. Commit one at a time so only the current
// transfer needs a buffer, and a retry never replays completed uploads.
const UploadQueue = (() => {
  const access = typeof Access !== "undefined" ? Access : require("./access.js");
  const objects = typeof ObjectStore !== "undefined" ? ObjectStore : require("./object-store.js");
  const key = name => name.normalize("NFC").toLowerCase();
  const changed = "The Lockr, folder or xID changed. Choose the files again.";

  function publicNames(catalog, here, folder) {
    const names = new Set(here.map(item => key(item.name)));
    for (const child of catalog.folders || []) {
      if (child.parent === folder) names.add(key(child.name));
    }
    return names;
  }

  function checkPublic(file, names, indexed) {
    if (indexed && !objects.validName(file.name)) throw new Error("Choose a portable file name for “" + file.name + "”.");
    const name = key(file.name);
    if (names.has(name)) throw new Error("“" + file.name + "” conflicts with a file, folder or queued item. Rename or remove the duplicate.");
    names.add(name);
  }

  function validate(lockr, folder, encrypted, files) {
    if (!files.length) throw new Error("Choose a file first.");
    const existing = lockr.catalog.files;
    if (existing.length + files.length > 100000) throw new Error("This Lockr can hold 100,000 files.");
    const siblings = encrypted ? lockr.policy().files : existing.filter(entry => !entry.envelope);
    const here = siblings.filter(item => item.folder === folder);
    access.checkFolderSize(here.length + files.length);
    const names = encrypted ? null : publicNames(lockr.catalog, here, folder);
    for (const file of files) {
      if (!Number.isSafeInteger(file.size) || file.size < 1) throw new Error("Choose a nonempty file. Check “" + file.name + "”.");
      if (names) checkPublic(file, names, lockr.indexed);
    }
  }

  class Queue {
    files = [];
    completed = 0;
    bytes = 0;
    warnings = [];

    constructor(lockr, folder, encrypted) {
      this.lockr = lockr;
      this.folder = folder;
      this.encrypted = encrypted;
      this.raw = lockr.raw;
      this.signer = lockr.signer;
    }

    pending() { return this.files.slice(this.completed); }

    check() {
      const { lockr, folder, encrypted } = this;
      if (!lockr.own || lockr.raw !== this.raw || lockr.signer !== this.signer || (encrypted && !lockr.seed)) {
        throw new Error(changed);
      }
      validate(lockr, folder, encrypted, this.pending());
    }

    async run(signal, send) {
      this.check();
      this.total = this.files.reduce((sum, file) => sum + file.size, 0);
      while (this.completed < this.files.length) {
        signal.throwIfAborted();
        const file = this.files[this.completed];
        const result = await send(file, this.completed);
        this.raw = this.lockr.raw;
        this.completed++;
        this.bytes += file.size;
        if (result.warning) this.warnings.push(file.name + " · " + result.warning);
        this.last = result.message;
      }
    }
  }

  // Old wrappers still return a single File. Preserve that flow and offer a
  // multiple input on platforms where the wrapper chooser is unavailable.
  function picker(ui, filesChanged) {
    const { node, group, field, host } = ui;
    const native = Object.assign(node("input"), { type: "file", multiple: true });
    native.onchange = () => {
      if (native.files.length) filesChanged(Array.from(native.files));
      native.value = "";
    };
    const content = group("actions");
    const fallback = () => content.replaceChildren(field("Choose files", native));
    if (host.bindFilePicker) {
      const choose = Object.assign(node("button", host.multipleFiles ? "Choose files" : "Choose file"), { type: "button" });
      host.bindFilePicker(choose, data => filesChanged(Array.isArray(data) ? data : [data]), fallback, true);
      content.append(choose);
    } else fallback();
    return content;
  }

  function create(ui, queue, initial, thumbnail, resumable) {
    const { group, node, size, fileCount, supportedThumbnail } = ui;
    const summary = node("small", "No files chosen");
    summary.setAttribute("aria-live", "polite");
    const rows = group("bulk-list");
    const section = group("upload-zone");
    const pick = picker(ui, append);
    section.append(pick, summary, rows);
    let page = 0;
    function change() {
      thumbnail.input.checked = false;
      thumbnail.label.hidden = !resumable || !queue.pending().some(supportedThumbnail);
      page = 0;
      draw();
    }
    function append(files) {
      if (queue.completed) return;
      queue.files = queue.files.concat(files);
      change();
    }
    function item(file, index) {
      const row = group("bulk-item", node("bdi", file.name), node("small", size(file.size)));
      const remove = Object.assign(node("button", "Remove", "plain"), { type: "button" });
      remove.setAttribute("aria-label", "Remove " + file.name + " from upload");
      remove.onclick = () => {
        queue.files.splice(index, 1);
        change();
      };
      row.append(remove);
      return row;
    }
    function draw() {
      const pending = queue.pending();
      page = Math.min(page, Math.max(0, Math.ceil(pending.length / 20) - 1));
      const prefix = queue.completed ? fileCount(queue.completed) + " uploaded · " : "";
      const bytes = pending.reduce((sum, file) => sum + file.size, 0);
      summary.textContent = prefix + fileCount(pending.length) + " queued · " + size(bytes);
      pick.hidden = queue.completed > 0;
      rows.replaceChildren();
      const start = page * 20;
      for (const [i, file] of pending.slice(start, start + 20).entries()) {
        rows.append(item(file, queue.completed + start + i));
      }
      if (pending.length > 20) rows.append(ui.pager(page, 20, pending.length, next => { page = next; draw(); }));
      rows.hidden = !pending.length;
    }
    if (initial.length) append(initial);
    else rows.hidden = true;
    return { section, draw, append };
  }

  function dropped(transfer) {
    const items = Array.from(transfer.items || []);
    if (items.some(item => item.webkitGetAsEntry?.()?.isDirectory)) {
      throw new Error("Drop files only. Open or create their destination folder first.");
    }
    const files = Array.from(transfer.files || []);
    if (!files.length) throw new Error("Drop local files to upload.");
    return files;
  }

  return { Queue, create, dropped };
})();
if (typeof module !== "undefined") module.exports = UploadQueue;
