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

  // Only scan an owner’s directories. Private inputs are outside the
  // Xite. Never infer a private file's source from its display name.
  class FolderImport {
    seen = new Map();

    constructor(lockr, folder, encrypted, policy, index) {
      if (!lockr.own || !lockr.indexed || !folder) throw new Error(changed);
      this.lockr = lockr;
      this.folder = folder;
      this.encrypted = encrypted;
      this.catalog = lockr.catalog;
      this.seed = encrypted ? lockr.seed : null;
      if (encrypted) {
        if (!this.seed || !(index ? index.allowed.has(folder) : policy?.folders.some(item => item.id === folder))) {
          throw new Error(changed);
        }
        this.rules = index ? index.private.get(folder) || [] : policy.files.filter(rule => rule.folder === folder && rule.source);
        this.entries = index?.entries;
        this.path = "imports/" + folder;
        this.source = "inbox";
      } else {
        this.path = "data/public/" + lockr.publicFolders().path(folder).map(item => item.name).join("/");
        this.source = "public";
        this.files = index ? index.public.get(folder) || [] : this.catalog.files.filter(item => item.folder === folder && item.layout === 3);
      }
      if (!objects.importFolder(this.path, this.source)) throw new Error("Choose a portable folder name for Explorer.");
    }

    // Build one index for the overview, even with 100,000 files. Each
    // scan visits one directory and keeps only that folder's revisions.
    static overview(lockr, policy) {
      const index = { public: new Map(), private: new Map(), entries: new Map(), allowed: new Set() };
      const add = (map, item) => {
        if (!map.has(item.folder)) map.set(item.folder, []);
        map.get(item.folder).push(item);
      };
      for (const file of lockr.catalog.files) {
        if (file.layout === 3) add(index.public, file);
        if (file.envelope) index.entries.set(file.id, file);
      }
      for (const rule of policy?.files || []) if (rule.source) add(index.private, rule);
      const folders = [];
      for (const folder of [...lockr.catalog.folders, ...(policy?.folders || [])]) {
        const encrypted = Object.hasOwn(folder, "groups");
        if (encrypted) index.allowed.add(folder.id);
        try {
          folders.push({ name: folder.name, watch: new FolderImport(lockr, folder.id, encrypted, policy, index) });
        } catch { /* Some folders can only be managed through Upload. */ }
      }
      return folders;
    }

    active() {
      const { lockr } = this;
      if (!lockr.own || this.catalog !== lockr.catalog || (this.encrypted && this.seed !== lockr.seed)) {
        throw new Error(changed);
      }
    }

    async request(action, fields = {}) {
      this.active();
      const result = await this.lockr.cmd("fileImport", { inner_path: this.path, source: this.source, action, ...fields });
      this.active();
      return result;
    }

    async prepare() {
      return (await this.request("prepare")).directory;
    }

    async hash({ name, revision }) {
      return (await this.request("hash", { name, revision })).sha512;
    }

    file({ name, revision, size }) {
      const slice = (offset, end) => ({
        arrayBuffer: async () => {
          const length = Math.min(end, size) - offset;
          const data = atob(await this.request("read", { name, revision, offset, length }));
          if (data.length !== length) throw new Error("Incomplete local file.");
          const bytes = new Uint8Array(length);
          for (let i = 0; i < length; i++) bytes[i] = data.codePointAt(i);
          return bytes.buffer;
        }
      });
      return { name, size, slice };
    }

    async #publicChanged(row, entry, manifestModified, verifyAll) {
      const { name, revision } = row;
      const prior = this.seen.get(name);
      const inspect = verifyAll || (prior ? prior.revision !== revision : row.modified >= manifestModified);
      let different = row.size !== entry.size;
      if (!different) different = inspect ? await this.hash(row) !== entry.sha512 : prior?.different;
      this.seen.set(name, { revision, different });
      return different;
    }

    async publicChanges(list, verifyAll) {
      const existing = new Map(this.files.map(entry => [entry.name, entry]));
      const changes = [];
      for (const row of list.files) {
        const { name, partial } = row;
        const entry = existing.get(name);
        existing.delete(name);
        if (partial) continue;
        if (!objects.supportsName(name)) throw new Error("Move “" + name + "” out of this folder and use Upload for this file type.");
        if (!entry) {
          changes.push({ kind: "New", name, row });
          continue;
        }
        if (await this.#publicChanged(row, entry, list.manifest_modified, verifyAll)) {
          changes.push({ kind: "Modified", name, row, entry });
        }
      }
      // Optional files can also be missing after eviction.
      if (list.manifest_modified != null) {
        for (const [name, entry] of existing) changes.push({ kind: "Missing", name, entry });
      }
      return changes;
    }

    static #privateChangeKind(rule, revision) {
      if (rule?.source.revision !== revision) return rule ? "Modified" : "New";
      // A previous import may have signed locally without reaching a peer.
      // A retry verifies the existing object and never creates a duplicate.
      return rule.source.consume ? "Retry" : null;
    }

    privateChanges(list) {
      const existing = new Map();
      const entries = this.entries || new Map(this.catalog.files.map(entry => [entry.id, entry]));
      for (const rule of this.rules) {
        if (rule.source.directory === list.directory_id) existing.set(rule.source.name, rule);
      }
      const changes = [];
      for (const row of list.files) {
        const { name, revision } = row;
        const rule = existing.get(name);
        existing.delete(name);
        if (row.partial) continue;
        const kind = FolderImport.#privateChangeKind(rule, revision);
        if (!kind) continue;
        const source = { name, revision, directory: list.directory_id, consume: true };
        changes.push({ kind, name, row, source, entry: entries.get(rule?.id) });
      }
      // A consumed inbox is expected to be empty. Only older, persistent
      // source folders use an absent original to suggest a removal.
      for (const [name, rule] of existing) {
        if (!rule.source.consume) changes.push({ kind: "Missing", name, entry: entries.get(rule.id) });
      }
      return changes;
    }

    async scan(verifyAll = false) {
      const list = await this.request("list");
      if (!list?.exists) return null;
      for (const row of list.files) {
        if (!objects.validName(row.name) || !Number.isSafeInteger(row.size) || row.size <= 0) {
          throw new Error("Check for empty files or unsupported names in the Explorer folder.");
        }
      }
      const changes = this.encrypted ? this.privateChanges(list) : await this.publicChanges(list, verifyAll);
      const verify = async () => {
        const current = await this.request("list");
        if (!current.exists || current.directory_id !== list.directory_id ||
          JSON.stringify(current.files) !== JSON.stringify(list.files)) {
          throw new Error("Files changed during review. Check the folder again.");
        }
      };
      return { folder: this, changes, verify };
    }
  }


  return { Queue, create, dropped, FolderImport };
})();
if (typeof module !== "undefined") module.exports = UploadQueue;
