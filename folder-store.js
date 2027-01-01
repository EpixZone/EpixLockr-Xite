"use strict";

// A visit needs the signed directory. Opening a folder or a file link opts in
// to a bounded branch. Editing requires a complete, verified local snapshot.
const FolderStore = (() => {
  const cipher = typeof FileCrypto !== "undefined" ? FileCrypto : require("./vendor/crypto.js");
  const acl = typeof Access !== "undefined" ? Access : require("./access.js");
  const tree = typeof CatalogTree !== "undefined" ? CatalogTree : require("./catalog-tree.js");
  const encoder = new TextEncoder();
  const limit = 8 * 1024 * 1024;
  const id = value => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
  const root = "0".repeat(32);
  const page = token => "data/folders/" + token + ".json";
  const route = file => "data/lookup/" + file.slice(0, 2) + ".json";
  const owner = "data/permissions/owner.json";
  const groups = "data/permissions/groups.json";
  const paths = "data/permissions/paths.json";
  const indexFile = /^(?:pages\/lockr-[0-9a-f]{1,64}\.json|data\/(?:folders\/[0-9a-f]{32}|lookup\/[0-9a-f]{2}|permissions\/(?:owner|groups|paths))\.json)$/;

  function check(ok, message = "Invalid folder index. Refresh this Lockr.") {
    if (!ok) throw new Error(message);
  }

  // Personal Lockrs already sign every opaque folder index as optional.
  // These reserved tokens are never listed in the visitor's directory.
  const policyLimit = 512 * 1024;
  const policyRows = 2048;
  const policyFanout = 128;
  const partWidth = 128 * 1024;
  const maxCiphertext = 4 * Math.ceil((policyLimit + cipher.OVERHEAD) / 3);
  const policyPage = (level, i) => {
    const prefix = level ? "lockr-owner-branch-v3/" + level + "/" : "lockr-owner-index-v2/";
    return page(cipher.digest(prefix + i).slice(0, 32));
  };
  const pageScope = (scope, i) => JSON.stringify(["owner-policy-page", scope, i]);
  const branchScope = (scope, level, i) => JSON.stringify(["owner-policy-branch", scope, level, i]);
  const headerScope = (scope, version, count) => JSON.stringify(version === 2
    ? ["owner-policy-index", scope] : ["owner-policy-root", scope, count]);

  function validBox(box) {
    return box?.v === 1 && typeof box.data === "string" && box.data.length <= maxCiphertext;
  }

  // Derive all paths from the leaf count. A branch cannot direct the reader
  // to an arbitrary file, point back at itself, or choose its own depth.
  function policyWidths(version, count) {
    check(Number.isSafeInteger(count) && count > 0);
    const widths = [count];
    if (version === 2) return widths;
    check(version === 3 && count > policyFanout);
    while (count > policyFanout) {
      count = Math.ceil(count / policyFanout);
      widths.push(count);
    }
    return widths;
  }

  function checkAccess(access, indexed) {
    if (access?.v === 1) return check(validBox(access));
    check(indexed && validBox(access?.header) && Array.isArray(access.pages) && access.pages.every(validBox));
    const widths = policyWidths(access.v, access.pages.length);
    if (access.v === 2) return check(!Object.hasOwn(access, "branches"));
    check(Array.isArray(access.branches) && access.branches.length === widths.length - 1);
    for (const [i, layer] of access.branches.entries()) {
      check(Array.isArray(layer) && layer.length === widths[i + 1] && layer.every(validBox));
    }
  }

  // Keep file rows apart from the much smaller group and folder definitions.
  // Changing a group or appending a file leaves unrelated pages byte-identical.
  // Split unusually large rows or metadata on UTF-16 boundaries. JSON string
  // encoding escapes a split surrogate and joining restores the original text.
  function* policySlices(text) {
    for (let i = 0; i < text.length; i += partWidth) {
      yield { text: text.slice(i, i + partWidth), end: i + partWidth >= text.length };
    }
  }

  function* policyParts(policy) {
    const { files, ...metadata } = policy;
    yield* policySlices(JSON.stringify(metadata));
    for (let start = 0; start < files.length; start += policyRows) {
      const rows = files.slice(start, start + policyRows);
      yield* policySlices(JSON.stringify(rows));
    }
  }

  // Every branch authenticates an ordered list of child ciphertexts. Reuse
  // unchanged branches so edits only rewrite the path to the encrypted root.
  function sealLayer(seed, scope, children, level, previous) {
    const boxes = [];
    for (let start = 0; start < children.length; start += policyFanout) {
      const key = branchScope(scope, level, boxes.length);
      const old = previous?.[boxes.length];
      const hashes = children.slice(start, start + policyFanout).map(box => cipher.digest(box.data));
      const prior = old && cipher.openAccess(seed, key, old);
      boxes.push(prior && JSON.stringify(prior) === JSON.stringify(hashes)
        ? old : cipher.sealAccess(seed, key, hashes));
    }
    return boxes;
  }

  function sealPolicy(seed, scope, policy, previous) {
    if (policy.files.length <= policyRows && encoder.encode(JSON.stringify(policy)).length <= policyLimit) {
      return cipher.sealAccess(seed, scope, policy);
    }
    const pages = [];
    for (const part of policyParts(policy)) {
      const i = pages.length;
      const key = pageScope(scope, i);
      const old = previous?.pages?.[i];
      const prior = old && cipher.openAccess(seed, key, old);
      pages.push(prior && prior.text === part.text && prior.end === part.end
        ? old : cipher.sealAccess(seed, key, part));
    }
    const branches = [];
    let children = pages;
    while (children.length > policyFanout) {
      const level = branches.length;
      children = sealLayer(seed, scope, children, level, previous?.branches?.[level]);
      branches.push(children);
    }
    const v = branches.length ? 3 : 2;
    const hashes = children.map(box => cipher.digest(box.data));
    const header = cipher.sealAccess(seed, headerScope(scope, v, pages.length), hashes);
    return branches.length ? { v, header, pages, branches } : { v, header, pages };
  }

  function verifyHashes(boxes, hashes) {
    check(Array.isArray(hashes) && hashes.length === boxes.length);
    for (const [i, box] of boxes.entries()) {
      check(hashes[i] === cipher.digest(box.data), "The private access index changed.");
    }
  }

  function verifyPolicy(seed, scope, access) {
    const rootKey = headerScope(scope, access.v, access.pages.length);
    let hashes = cipher.openAccess(seed, rootKey, access.header);
    const branches = access.branches || [];
    for (let level = branches.length - 1; level >= 0; level--) {
      const boxes = branches[level];
      verifyHashes(boxes, hashes);
      hashes = boxes.flatMap((box, i) => {
        const children = cipher.openAccess(seed, branchScope(scope, level, i), box);
        check(Array.isArray(children) && children.length > 0 && children.length <= policyFanout);
        return children;
      });
    }
    verifyHashes(access.pages, hashes);
  }

  function* openParts(seed, scope, access) {
    verifyPolicy(seed, scope, access);
    let text = "";
    for (const [i, box] of access.pages.entries()) {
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
        check(Array.isArray(data) && data.length <= policyRows);
        files.push(...data);
      }
    }
    check(metadata);
    return { ...metadata, files };
  }

  function writePolicy(docs, access, slots) {
    if (access.v === 1) return put(docs, owner, { version: 1, access, slots });
    checkAccess(access, true);
    const layers = [access.pages, ...(access.branches || [])];
    for (const [level, boxes] of layers.entries()) {
      for (const [i, box] of boxes.entries()) {
        const path = policyPage(level, i);
        check(!docs.has(path));
        put(docs, path, box);
      }
    }
    put(docs, owner, { version: access.v, header: access.header, count: access.pages.length, slots });
  }

  async function readPolicy(store, data) {
    if (data.version === 1) {
      check(validBox(data.access));
      return data.access;
    }
    const { version: v, count, header } = data;
    check(validBox(header));
    const layers = [];
    for (const [level, width] of policyWidths(v, count).entries()) {
      const boxes = [];
      for (let i = 0; i < width; i++) {
        const path = policyPage(level, i);
        check(!store.docs.has(path) && (store.directory.tree || store.declarations[path]?.size <= maxCiphertext + 64));
        const box = JSON.parse(await store.read(path, true));
        check(validBox(box));
        boxes.push(box);
      }
      layers.push(boxes);
    }
    const [pages, ...branches] = layers;
    return v === 2 ? { v, header, pages } : { v, header, pages, branches };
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
    check(!catalog.retired && Number.isSafeInteger(count) && count > 0);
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
      directory.pages.every(id) &&
      new Set(directory.pages).size === directory.pages.length);
    check(!Object.hasOwn(directory, "tree") || directory.tree === 1);
    layout(directory);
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
    check(data.version === 1 && Array.isArray(data.files));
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
    check(!docs.has(path));
    docs.set(path, raw);
  }

  // Page numbers count from the oldest end. Prepending an upload changes
  // just the newest block and its route, even in a very large folder.
  const width = 160;
  const derived = (kind, key) => page(cipher.digest("lockr-" + kind + "/" + key).slice(0, 32));
  const block = (token, n) => n ? derived("files", token + "/" + n) : page(token);
  const lookupPath = prefix => prefix.length === 2 ? route(prefix) : derived("lookup", prefix);
  const timeline = (view, n) => derived("order", view + "/" + n);
  const validCount = n => Number.isSafeInteger(n) && n >= 0;

  function layout(directory) {
    const { windows, pages } = directory;
    if (!windows) return;
    check(Object.keys(windows).length === pages.length);
    let total = 0;
    for (const token of pages) {
      const spec = windows[token];
      check(validCount(spec?.count) && spec.count && validCount(spec.width) && spec.width && spec.width <= width);
      total += spec.count;
    }
    check(validCount(total) && total === directory.total && validCount(directory.privateCount) && directory.privateCount <= total);
  }

  function storeLookup(docs, prefix, locations) {
    const items = Object.entries(locations);
    if (items.length <= 1024) return put(docs, lookupPath(prefix), { version: 1, locations });
    check(prefix.length < 32);
    const groups = new Map();
    for (const [file, location] of items) {
      const key = file.slice(0, prefix.length + 1);
      if (!groups.has(key)) groups.set(key, {});
      groups.get(key)[file] = location;
    }
    put(docs, lookupPath(prefix), { version: 2, children: [...groups.keys()].sort((a, b) => a.localeCompare(b)) });
    for (const [key, values] of groups) storeLookup(docs, key, values);
  }

  function storeBlocks(docs, directory, token, entries, routes) {
    if (!directory.windows) return put(docs, page(token), pack({ version: 1, files: entries }));
    entries.sort((a, b) => b.created - a.created || a.id.localeCompare(b.id));
    // Rows can carry very different numbers of encrypted reader grants.
    // Shrink the block before writing if the serialized bytes would overflow.
    let size = width;
    while (size > 1 && !fits(entries, size)) size = Math.floor(size / 2);
    directory.windows[token] = { count: entries.length, width: size };
    for (let end = entries.length, n = 0; end > 0; end -= size, n++) {
      const files = entries.slice(Math.max(0, end - size), end);
      put(docs, block(token, n), pack({ version: 1, files }));
      for (const file of files) routes.get(route(file.id))[file.id] = [token, n];
    }
  }

  function fits(entries, size) {
    for (let end = entries.length; end > 0; end -= size) {
      const files = entries.slice(Math.max(0, end - size), end);
      if (encoder.encode(JSON.stringify(pack({ version: 1, files }))).length > limit) return false;
    }
    return true;
  }

  function orderPages(docs, view, files, routes) {
    for (let end = files.length, n = 0; end > 0; end -= width, n++) {
      const refs = files.slice(Math.max(0, end - width), end).map(({ id }) => [id, ...routes.get(route(id))[id]]);
      put(docs, timeline(view, n), { version: 1, refs });
    }
  }

  function listings(docs, directory, files, pages, routes) {
    delete directory.windows;
    delete directory.total;
    delete directory.privateCount;
    if (files.length > 1024 || [...pages.values()].some(rows => rows.length > width || !fits(rows, width))) {
      directory.windows = {};
      directory.total = files.length;
    }
    for (const [token, entries] of pages) storeBlocks(docs, directory, token, entries, routes);
    for (const [path, locations] of routes) storeLookup(docs, path.slice(-7, -5), Object.fromEntries(Object.entries(locations).sort(([a], [b]) => a.localeCompare(b))));
    if (!directory.windows) return;
    const ordered = files.slice().sort((a, b) => b.created - a.created || a.id.localeCompare(b.id));
    const encrypted = ordered.filter(row => row.envelope);
    directory.privateCount = encrypted.length;
    orderPages(docs, "all", ordered, routes);
    orderPages(docs, "encrypted", encrypted, routes);
  }

  function slices(start, length, count, size) {
    check(validCount(start) && validCount(length) && length <= width);
    const pieces = [];
    const stop = Math.min(start + length, count);
    while (start < stop) {
      const n = Math.floor((count - start - 1) / size);
      const end = count - n * size;
      const begin = Math.max(0, end - size);
      pieces.push({ n, from: start - begin, to: Math.min(stop, end) - begin });
      start = end;
    }
    return pieces;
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
      if (directory.tree) check(tree.exists(declarations));
      else for (const token of this.pages) check(declarations[page(token)]);
    }

    get unfiled() {
      return this.pages.has(root);
    }

    async physical(path, info, local) {
      if (local && this.docs.has(path)) return this.docs.get(path);
      const raw = await read(this.cmd, { [path]: info }, path, local);
      if (local) this.docs.set(path, raw);
      return raw;
    }

    async read(path, local = false, optional = false) {
      const raw = this.directory.tree === 1
        ? await tree.read(path, this.declarations, (name, info) => this.physical(name, info, local))
        : this.declarations[path] && await this.physical(path, this.declarations[path], local);
      check(optional || typeof raw === "string", "Missing signed folder index.");
      return raw;
    }

    async readBlock(token, n, local) {
      const spec = this.directory.windows?.[token];
      check(this.pages.has(token) && validCount(n) && (spec ? n * spec.width < spec.count : n === 0));
      const files = rows(await this.read(block(token, n), local));
      if (spec) check(files.length === Math.min(spec.width, spec.count - n * spec.width));
      const publicToken = folderTokens("public");
      const seen = new Set();
      for (const entry of files) {
        check(id(entry?.id) && !seen.has(entry.id));
        if (!entry.envelope) check(token === publicToken(entry.folder));
        seen.add(entry.id);
      }
      return files;
    }

    async window(token, start, length, local = false) {
      if (!this.pages.has(token)) return [];
      const spec = this.directory.windows?.[token];
      if (!spec) return (await this.readBlock(token, 0, local)).slice(start, start + length);
      const files = [];
      for (const { n, from, to } of slices(start, length, spec.count, spec.width)) {
        files.push(...(await this.readBlock(token, n, local)).slice(from, to));
      }
      return files;
    }

    async ordered(view, start, length) {
      const count = view === "all" ? this.directory.total : this.directory.privateCount;
      check(["all", "encrypted"].includes(view) && validCount(count));
      const blocks = new Map(), files = [];
      for (const { n, from, to } of slices(start, length, count, width)) {
        const { version, refs } = JSON.parse(await this.read(timeline(view, n), true));
        check(version === 1 && Array.isArray(refs) && refs.length === Math.min(width, count - n * width));
        for (const [file, token, index] of refs.slice(from, to)) {
          const path = block(token, index);
          if (!blocks.has(path)) blocks.set(path, await this.readBlock(token, index, true));
          const row = blocks.get(path).find(item => item.id === file);
          check(row && (view === "all" || row.envelope));
          files.push(row);
        }
      }
      return files;
    }

    async load(token, local = false) {
      if (!this.pages.has(token) || this.loaded.has(token)) return [];
      const spec = this.directory.windows?.[token];
      const files = [];
      let n = spec ? Math.ceil(spec.count / spec.width) : 1;
      while (n) {
        const rows = await this.readBlock(token, --n, local);
        for (const entry of rows) {
          check(!this.tokens.has(entry.id));
          this.tokens.set(entry.id, token);
          files.push(entry);
        }
      }
      this.loaded.add(token);
      return files;
    }

    async location(file, local) {
      check(id(file));
      for (let depth = 2; depth <= 32; depth++) {
        const prefix = file.slice(0, depth);
        const raw = await this.read(lookupPath(prefix), local, depth === 2);
        if (!raw) return null;
        const data = JSON.parse(raw);
        if (data.version === 2) {
          check(Array.isArray(data.children) && data.children.length <= 16);
          if (!data.children.includes(file.slice(0, depth + 1))) return null;
          continue;
        }
        check(data.version === 1);
        const value = data.locations?.[file];
        if (value == null) return null;
        const [token, n] = this.directory.windows ? value : [value, 0];
        check(id(token) && this.pages.has(token) && validCount(n));
        return { token, n };
      }
      check(false);
    }

    async locate(file) {
      check(id(file));
      return this.tokens.get(file) || (await this.location(file, false))?.token || null;
    }

    async find(file, local = false) {
      const location = await this.location(file, local);
      if (!location) return [];
      const files = await this.readBlock(location.token, location.n, local);
      const entry = files.find(row => row.id === file);
      check(entry);
      return [entry];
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

    async openOwner(lazy = false) {
      const catalog = { ...this.directory, files: [] };
      if (!lazy) {
        for (const token of this.pages) {
          for (const row of await this.load(token, true)) catalog.files.push(row);
        }
      }
      if (this.directory.protected) {
        const data = JSON.parse(await this.read(owner, true));
        catalog.access = await readPolicy(this, data);
        this.slots = data.slots;
        this.boxes = await this.notices("paths", true);
        catalog.memberships = await this.notices("groups", true);
      }
      await readCleanup(this, catalog);
      if (!lazy) await this.verifyLinks(catalog.files);
      return catalog;
    }

    // Regenerate routing from the verified file blocks. A stale link or
    // timeline must never become the basis for a new signature.
    async verifyLinks(files) {
      const { pages, routes } = partition(files, null, this.tokens);
      const expected = new Map();
      const header = {};
      if (this.directory.windows) listings(expected, header, files, pages, routes);
      if (!this.directory.windows) {
        for (const [path, locations] of routes) {
          const data = JSON.parse(await this.read(path, true));
          check(data.version === 1 && Object.keys(data.locations).length === Object.keys(locations).length &&
            Object.keys(locations).every(file => data.locations[file] === locations[file]));
        }
        return;
      }
      check(header.total === this.directory.total && header.privateCount === this.directory.privateCount);
      for (const [path, raw] of expected) check(raw === await this.read(path, true));
    }

    prepare(catalog, distribution) {
      const { files, access, memberships, ...directory } = catalog;
      const { pages, routes, tokens } = partition(files, distribution?.folders, this.tokens);
      const docs = new Map();
      listings(docs, directory, files, pages, routes);
      const { boxes, slots } = distribution || this;
      if (access) {
        writePolicy(docs, access, slots);
        if (memberships?.length) put(docs, groups, { version: 1, boxes: memberships });
        if (boxes?.length) put(docs, paths, { version: 1, boxes });
      }
      writeCleanup(docs, directory);
      Object.assign(directory, { indexed: true, files: [], pages: [...pages.keys()],
        protected: !!access, revision: acl.id() });
      tree.pack(docs, directory);
      validate(directory);
      return { docs, tokens, directory, boxes, slots };
    }

    async checkDrafts(declarations) {
      const direct = path => !tree.path.test(path) || path.length === "pages/lockr-0.json".length;
      const paths = [...this.docs.keys()];
      const changed = "Folder indexes changed. Refresh before editing.";
      check(Object.keys(declarations).filter(path => indexFile.test(path)).length === paths.filter(direct).length, changed);
      for (let start = 0; start < paths.length; start += 6) {
        await Promise.all(paths.slice(start, start + 6).map(async path => {
          const raw = this.docs.get(path);
          const bytes = encoder.encode(raw);
          const info = direct(path) ? declarations[path] : { size: bytes.length, sha512: cipher.sha512(bytes) };
          const local = await read(this.cmd, { [path]: info }, path, true);
          check(local === raw, changed);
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
