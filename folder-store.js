"use strict";

// A visit needs the signed directory. Opening a folder or a file link opts in
// to one index. Only the owner loads every index, exclusively from local disk.
const FolderStore = (() => {
  const cipher = typeof FileCrypto !== "undefined" ? FileCrypto : require("./vendor/crypto.js");
  const acl = typeof Access !== "undefined" ? Access : require("./access.js");
  const encoder = new TextEncoder();
  const limit = 8 * 1024 * 1024;
  const id = value => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
  const root = "0".repeat(32);
  const page = token => "data/folders/" + token + ".json";
  const route = file => "data/lookup/" + file.slice(0, 2) + ".json";
  const owner = "data/permissions/owner.json";
  const groups = "data/permissions/groups.json";
  const paths = "data/permissions/paths.json";
  const indexFile = /^data\/(?:folders\/[0-9a-f]{32}|lookup\/[0-9a-f]{2}|permissions\/(?:owner|groups|paths))\.json$/;

  function check(ok, message = "Invalid folder index. Refresh this Lockr.") {
    if (!ok) throw new Error(message);
  }

  // Personal Lockrs already sign every opaque folder index as optional.
  // These reserved tokens are never listed in the visitor's directory.
  const policyLimit = 512 * 1024;
  const maxParts = 512;
  const partWidth = 128 * 1024;
  const maxCiphertext = 4 * Math.ceil((policyLimit + cipher.OVERHEAD) / 3);
  const policyPage = i => page(cipher.digest("lockr-owner-index-v2/" + i).slice(0, 32));
  const pageScope = (scope, i) => JSON.stringify(["owner-policy-page", scope, i]);
  const headerScope = scope => JSON.stringify(["owner-policy-index", scope]);

  function validBox(box) {
    return box?.v === 1 && typeof box.data === "string" && box.data.length <= maxCiphertext;
  }

  function checkAccess(access, indexed) {
    if (access?.v !== 2) return check(validBox(access));
    check(indexed && validBox(access.header) && Array.isArray(access.pages) &&
      access.pages.length > 0 && access.pages.length <= maxParts && access.pages.every(validBox));
  }

  // Keep file rows apart from the much smaller group and folder definitions.
  // Changing a group or appending a file leaves unrelated pages byte-identical.
  // Split unusually large rows or metadata on UTF-16 boundaries. JSON string
  // encoding escapes a split surrogate and joining restores the original text.
  function* slices(text) {
    for (let i = 0; i < text.length; i += partWidth) {
      yield { text: text.slice(i, i + partWidth), end: i + partWidth >= text.length };
    }
  }

  function* policyParts(policy) {
    const { files, ...metadata } = policy;
    yield* slices(JSON.stringify(metadata));
    for (let start = 0; start < files.length; start += 2048) {
      const rows = files.slice(start, start + 2048);
      yield* slices(JSON.stringify(rows));
    }
  }

  function sealPolicy(seed, scope, policy, previous) {
    if (policy.files.length <= 4096 && encoder.encode(JSON.stringify(policy)).length <= policyLimit) {
      return cipher.sealAccess(seed, scope, policy);
    }
    const pages = [];
    for (const part of policyParts(policy)) {
      const i = pages.length;
      check(i < maxParts, "The private access index is full.");
      const key = pageScope(scope, i);
      const old = previous?.v === 2 && previous.pages[i];
      const prior = old && cipher.openAccess(seed, key, old);
      pages.push(prior && prior.text === part.text && prior.end === part.end
        ? old : cipher.sealAccess(seed, key, part));
    }
    const hashes = pages.map(box => cipher.digest(box.data));
    const header = cipher.sealAccess(seed, headerScope(scope), hashes);
    return { v: 2, header, pages };
  }

  function* openParts(seed, scope, access) {
    const hashes = cipher.openAccess(seed, headerScope(scope), access.header);
    check(Array.isArray(hashes) && hashes.length === access.pages.length);
    let text = "";
    for (const [i, box] of access.pages.entries()) {
      check(hashes[i] === cipher.digest(box.data), "The private access index changed.");
      const part = cipher.openAccess(seed, pageScope(scope, i), box);
      check(typeof part.text === "string" && part.text.length > 0 &&
        part.text.length <= partWidth && typeof part.end === "boolean");
      text += part.text;
      if (part.end) {
        yield JSON.parse(text);
        text = "";
      }
    }
    check(!text);
  }

  function openPolicy(seed, scope, access) {
    checkAccess(access, true);
    if (access.v === 1) return cipher.openAccess(seed, scope, access);
    const files = [];
    let metadata;
    for (const data of openParts(seed, scope, access)) {
      if (!metadata) {
        check(data?.v === 1 && !Object.hasOwn(data, "files"));
        metadata = data;
      } else {
        check(Array.isArray(data) && data.length <= 2048 && files.length + data.length <= 100000);
        files.push(...data);
      }
    }
    check(metadata);
    return { ...metadata, files };
  }

  function writePolicy(docs, access, slots) {
    if (access.v === 1) return put(docs, owner, { version: 1, access, slots });
    checkAccess(access, true);
    for (const [i, box] of access.pages.entries()) {
      const path = policyPage(i);
      check(!docs.has(path));
      put(docs, path, box);
    }
    put(docs, owner, { version: 2, header: access.header, count: access.pages.length, slots });
  }

  async function readPolicy(store, data) {
    if (data.version === 1) {
      check(validBox(data.access));
      return data.access;
    }
    check(data.version === 2 && validBox(data.header) && Number.isInteger(data.count) &&
      data.count > 0 && data.count <= maxParts);
    const pages = [];
    for (let i = 0; i < data.count; i++) {
      const path = policyPage(i);
      check(!store.docs.has(path) && store.declarations[path]?.size <= maxCiphertext + 64);
      const box = JSON.parse(await store.read(path, true));
      check(validBox(box));
      pages.push(box);
    }
    return { v: 2, header: data.header, pages };
  }

  // A bulk rotation can retire both an object and its thumbnail per row.
  // Never make every visitor download that temporary cleanup journal.
  const cleanupPage = i => page(cipher.digest("lockr-cleanup-v1/" + i).slice(0, 32));
  const cleanupRows = 512;

  function writeCleanup(docs, directory) {
    if (!directory.retired || directory.retired.length <= cleanupRows) return;
    const { retired } = directory;
    delete directory.retired;
    directory.cleanupPages = Math.ceil(retired.length / cleanupRows);
    for (let i = 0; i < directory.cleanupPages; i++) {
      const path = cleanupPage(i);
      check(!docs.has(path));
      const start = i * cleanupRows;
      put(docs, path, { retired: retired.slice(start, start + cleanupRows) });
    }
  }

  async function readCleanup(store, catalog) {
    const count = catalog.cleanupPages;
    if (count === undefined) return;
    check(!catalog.retired && Number.isInteger(count) && count > 0 &&
      count <= Math.ceil(200000 / cleanupRows));
    delete catalog.cleanupPages;
    catalog.retired = [];
    for (let i = 0; i < count; i++) {
      const path = cleanupPage(i);
      check(!store.docs.has(path));
      const { retired } = JSON.parse(await store.read(path, true));
      check(Array.isArray(retired) && retired.length > 0 && retired.length <= cleanupRows &&
        (i === count - 1 || retired.length === cleanupRows));
      catalog.retired.push(...retired);
    }
  }

  function tokenFor(folder, type) {
    if (folder == null) return root;
    check(id(folder) && ["public", "encrypted"].includes(type));
    return cipher.digest(JSON.stringify(["lockr-folder", type, folder])).slice(0, 32);
  }

  // A page can contain thousands of rows for the same folder. Hash each
  // distinct ID once per pass, keeping public and encrypted tokens separate.
  function folderTokens(type) {
    const cache = new Map();
    return folder => {
      if (!cache.has(folder)) cache.set(folder, tokenFor(folder, type));
      return cache.get(folder);
    };
  }

  function validate(directory) {
    check(directory.indexed === true && directory.version === 1 && directory.files?.length === 0 &&
      !directory.access && !directory.memberships && Array.isArray(directory.pages) &&
      directory.pages.length <= 100000 && directory.pages.every(id) &&
      new Set(directory.pages).size === directory.pages.length);
  }

  async function read(cmd, declarations, path, local) {
    const info = declarations[path];
    check(indexFile.test(path) && Number.isSafeInteger(info?.size) && info.size > 0 && info.size <= limit);
    const options = { inner_path: path, max_bytes: info.size };
    if (!local) check(await cmd("fileNeed", options) === "ok", "Waiting for the folder index.");
    const raw = await cmd("fileGet", { ...options, required: false });
    check(typeof raw === "string" && raw.length <= info.size, "Folder data is unavailable on this node.");
    const bytes = encoder.encode(raw);
    check(bytes.length === info.size && cipher.sha512(bytes) === info.sha512,
      "The folder changed. Refresh before continuing.");
    return raw;
  }

  // Older readers strictly check the keys in encrypted rows. Keep the
  // owner's opaque cleanup handles beside the rows on disk, so those
  // readers can still open the files and ignore their optional previews.
  function pack(data) {
    if (!data.files.some(file => file.auxiliary)) return data;
    const auxiliary = {};
    const files = data.files.map(file => {
      if (!file.auxiliary) return file;
      const { auxiliary: handle, ...row } = file;
      check(row.envelope && id(row.id) && id(handle));
      auxiliary[row.id] = handle;
      return row;
    });
    return { ...data, files, auxiliary };
  }

  function unpack(data) {
    if (!data || !Object.hasOwn(data, "auxiliary")) return data;
    const { auxiliary, files } = data;
    check(Array.isArray(files) && auxiliary && typeof auxiliary === "object" && !Array.isArray(auxiliary));
    const rows = new Map(files.map(file => [file?.id, file]));
    for (const [name, handle] of Object.entries(auxiliary)) {
      const file = rows.get(name);
      check(file?.envelope && !Object.hasOwn(file, "auxiliary") && id(handle));
      file.auxiliary = handle;
    }
    delete data.auxiliary;
    return data;
  }

  function rows(raw) {
    const data = JSON.parse(raw);
    check(data.version === 1 && Array.isArray(data.files) && data.files.length <= 4096);
    return unpack(data).files;
  }

  function partition(files, ruleFolders, previous) {
    const pages = new Map(), routes = new Map(), tokens = new Map();
    const publicToken = folderTokens("public");
    const encryptedToken = folderTokens("encrypted");
    for (const entry of files) {
      let token = publicToken(entry.folder);
      if (entry.envelope) {
        token = ruleFolders?.has(entry.id) ? encryptedToken(ruleFolders.get(entry.id)) : previous.get(entry.id);
        check(token, "Unlock the owner's key before reorganizing encrypted files.");
      }
      tokens.set(entry.id, token);
      if (!pages.has(token)) pages.set(token, []);
      pages.get(token).push(entry);
      const path = route(entry.id);
      if (!routes.has(path)) routes.set(path, {});
      routes.get(path)[entry.id] = token;
    }
    return { pages, routes, tokens };
  }

  function put(docs, path, value) {
    const raw = JSON.stringify(value);
    check(encoder.encode(raw).length <= limit,
      "A folder index exceeds 8 MiB. Split the folder or reduce sharing.");
    docs.set(path, raw);
  }

  async function restoreDrafts(cmd, previous, changes, write) {
    let failed = false;
    for (const path of changes.reverse()) {
      try {
        if (previous.has(path)) await write(path, previous.get(path));
        else check(await cmd("fileDelete", [path]) === "ok");
      } catch { failed = true; }
    }
    check(!failed, "Some folder drafts remain. Inspect the unsigned changes.");
  }

  // Restore any changed drafts if an index write fails before the catalog
  // commit. Never remove unrelated optional objects or retry a signature.
  async function replace(cmd, previous, next, write, commit) {
    const changes = [];
    try {
      for (const [path, raw] of next) {
        if (raw === previous.get(path)) continue;
        await write(path, raw);
        changes.push(path);
      }
      await commit();
    } catch (error) {
      await restoreDrafts(cmd, previous, changes, write);
      throw error;
    }
  }

  class Store {
    loaded = new Set();
    tokens = new Map();
    docs = new Map();

    constructor(cmd, directory, declarations) {
      validate(directory);
      this.cmd = cmd;
      this.directory = directory;
      this.declarations = declarations;
      this.pages = new Set(directory.pages);
      for (const token of this.pages) check(declarations[page(token)]);
    }

    get unfiled() {
      return this.pages.has(root);
    }

    async read(path, local = false) {
      const raw = await read(this.cmd, this.declarations, path, local);
      if (local) this.docs.set(path, raw);
      return raw;
    }

    async load(token, local = false) {
      if (!this.pages.has(token) || this.loaded.has(token)) return [];
      const files = rows(await this.read(page(token), local));
      check(!this.loaded.has(token));
      const publicToken = folderTokens("public");
      for (const entry of files) {
        check(id(entry?.id) && !this.tokens.has(entry.id));
        if (!entry.envelope) check(token === publicToken(entry.folder));
        this.tokens.set(entry.id, token);
      }
      this.loaded.add(token);
      return files;
    }

    async locate(file) {
      check(id(file));
      if (this.tokens.has(file)) return this.tokens.get(file);
      if (!this.declarations[route(file)]) return null;
      const lookup = JSON.parse(await this.read(route(file)));
      check(lookup.version === 1);
      const token = lookup.locations?.[file];
      if (token == null) return null;
      check(id(token) && this.pages.has(token));
      return token;
    }

    async notices(kind, local = false) {
      const path = kind === "groups" ? groups : paths;
      if (!this.declarations[path]) return [];
      const data = JSON.parse(await this.read(path, local));
      check(data.version === 1 && Array.isArray(data.boxes));
      const validateBox = path === groups ? cipher.validateMembership : cipher.validateFolder;
      for (const box of data.boxes) validateBox(box);
      return data.boxes;
    }

    async openOwner() {
      const catalog = { ...this.directory, files: [] };
      for (const token of this.pages) catalog.files.push(...await this.load(token, true));
      if (this.directory.protected) {
        const data = JSON.parse(await this.read(owner, true));
        catalog.access = await readPolicy(this, data);
        this.slots = data.slots;
        this.boxes = await this.notices("paths", true);
        catalog.memberships = await this.notices("groups", true);
      }
      await readCleanup(this, catalog);
      // Links are derived from the verified folder indexes. Reject stale
      // routing data before it can become the basis for a new signature.
      const { routes } = partition(catalog.files, null, this.tokens);
      for (const [path, locations] of routes) {
        const data = JSON.parse(await this.read(path, true));
        check(data.version === 1 && Object.keys(data.locations).length === Object.keys(locations).length &&
          Object.keys(locations).every(file => data.locations[file] === locations[file]));
      }
      return catalog;
    }

    prepare(catalog, distribution) {
      const { files, access, memberships, ...directory } = catalog;
      const { pages, routes, tokens } = partition(files, distribution?.folders, this.tokens);
      const docs = new Map();
      for (const [token, entries] of pages) {
        acl.checkFolderSize(entries.length);
        put(docs, page(token), pack({ version: 1, files: entries }));
      }
      for (const [path, locations] of routes) put(docs, path, { version: 1, locations });
      const { boxes, slots } = distribution || this;
      if (access) {
        writePolicy(docs, access, slots);
        if (memberships?.length) put(docs, groups, { version: 1, boxes: memberships });
        if (boxes?.length) put(docs, paths, { version: 1, boxes });
      }
      writeCleanup(docs, directory);
      Object.assign(directory, { indexed: true, files: [], pages: [...pages.keys()],
        protected: !!access, revision: acl.id() });
      validate(directory);
      return { docs, tokens, directory, boxes, slots };
    }

    async checkDrafts(declarations) {
      const paths = Object.keys(declarations).filter(path => indexFile.test(path));
      check(paths.length === this.docs.size, "Folder indexes changed. Refresh before editing.");
      for (let start = 0; start < paths.length; start += 6) {
        await Promise.all(paths.slice(start, start + 6).map(async path => {
          const local = await read(this.cmd, declarations, path, true);
          check(local === this.docs.get(path), "Folder indexes changed. Refresh before editing.");
        }));
      }
    }

    async commit(next, write, commit) {
      await replace(this.cmd, this.docs, next.docs, write, commit);
      this.obsolete = [...this.docs.keys()].filter(path => !next.docs.has(path));
      Object.assign(this, next);
      this.pages = new Set(next.directory.pages);
      this.loaded = new Set(this.pages);
    }

    // Deleting an optional index edits the root manifest. Every child page
    // needs that root's valid signature until it has finished signing.
    async removeObsolete() {
      for (const path of this.obsolete || []) {
        check(await this.cmd("fileDelete", [path]) === "ok", "Could not remove an obsolete index.");
      }
      this.obsolete = [];
    }
  }

  return { Store, tokenFor, indexFile, read, rows, page, pack, unpack, sealPolicy, openPolicy, checkAccess };
})();

if (typeof module !== "undefined") module.exports = FolderStore;
