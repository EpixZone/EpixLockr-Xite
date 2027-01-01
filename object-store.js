"use strict";

// The signed catalog supplies IDs and labels only. Derive portable paths from
// the validated folder tree, never from a path supplied by a post or peer.
const ObjectStore = (() => {
  const cipher = typeof FileCrypto !== "undefined" ? FileCrypto : require("./vendor/crypto.js");
  const encoder = new TextEncoder();
  const limit = 8 * 1024 * 1024;
  const root = "content.json";
  const base = "data/public/";
  const staging = /^data\/staging\/[0-9a-f]{32}\/\d{1,3}\.bin$/;
  const passive = new Set([
    "png", "jpg", "jpeg", "webp", "avif", "gif", "bmp", "tif", "tiff", "ico", "heic", "heif",
    "mp3", "m4a", "aac", "ogg", "oga", "opus", "wav", "flac", "webm", "mp4", "m4v", "mov", "ogv", "mkv", "avi",
    "pdf", "zip", "7z", "tar", "gz", "bz2", "xz", "rar", "txt", "md", "csv", "tsv", "bin"
  ]);
  const optional = "^[^/]+$";
  // Loose files in a new folder must never become required root files.
  // Only its separately signed child manifest can publish public payloads.
  const ignore = "^data/(?:staging|public)/.*$";
  const hash = /^[a-f0-9]{64}$/;
  const key = name => name.normalize("NFC").toLowerCase();

  function check(ok, message = "Check the signed folder listings before editing this Lockr.") {
    if (!ok) throw new Error(message);
  }

  function validName(name) {
    return typeof name === "string" && name.length > 0 && name === name.trim() && !name.startsWith(".") &&
      !/[. ]$|[\\/:*?"<>|\u0000-\u001f\u007f-\u009f\u061c\u200c-\u200f\u2028-\u202e\u2066-\u206f\ufeff\ud800-\udfff]/u.test(name) &&
      !/^(con|prn|aux|nul|conin\$|conout\$|git~1|com[1-9]|lpt[1-9])(\.|$)/i.test(name) && key(name) !== root &&
      encoder.encode(name).length <= 255;
  }

  function supportsName(name) {
    const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1];
    return passive.has(extension?.toLowerCase());
  }

  function validPath(path, page = false) {
    if (typeof path !== "string" || !path.startsWith(base) || encoder.encode(path).length > 2048) return false;
    const parts = path.slice(base.length).split("/");
    const name = parts.pop();
    return parts.length <= 8 && parts.every(validName) &&
      (page ? name === root : validName(name) && supportsName(name));
  }

  function importFolder(path, source) {
    if (source === "inbox") return /^imports\/[0-9a-f]{32}$/.test(path);
    return source === "public" && typeof path === "string" && path.startsWith(base) &&
      !/^objects(?:\/|$)/i.test(path.slice(base.length)) && validPath(path + "/" + root, true);
  }

  function storedSize(entry) {
    const extra = entry.envelope ? Math.ceil(entry.size / (1024 * 1024)) * cipher.OVERHEAD : 0;
    const size = entry.size + extra;
    check(Number.isSafeInteger(size) && size > 0, "Invalid file size.");
    return size;
  }

  function path(tree, entry) {
    if (entry.layout === 4) {
      const object = entry.object ?? entry.id;
      check(typeof object === "string" && /^[0-9a-f]{32}$/.test(object));
      return base + "objects/" + object.slice(0, 2) + "/" + object + ".bin";
    }
    const names = tree.path(entry.folder).map(folder => folder.name);
    const result = base + [...names, entry.name].join("/");
    check(!entry.envelope && validPath(result), "Choose a supported file with a portable file and folder name.");
    return result;
  }

  function paths(catalog, tree) {
    const locations = new Map(), used = new Set();
    for (const folder of catalog.folders || []) {
      used.add(key(base + tree.path(folder.id).map(part => part.name).join("/")));
    }
    for (const file of catalog.files) {
      if (file.layout !== 3 && file.layout !== 4) continue;
      const destination = path(tree, file);
      const token = key(destination);
      check(!used.has(token), "A file or folder already uses that name. Rename it or choose a different folder.");
      used.add(token);
      locations.set(file.id, destination);
    }
    return locations;
  }

  function pageFor(file) {
    check(validPath(file));
    return file.slice(0, file.lastIndexOf("/") + 1) + root;
  }

  function encoded(value) {
    const bytes = encoder.encode(JSON.stringify(value));
    check(bytes.length <= limit, "The signed folder directory is full.");
    return toBase64(bytes);
  }

  function toBase64(bytes) {
    if (bytes.toBase64) return bytes.toBase64();
    let text = "";
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCodePoint(...bytes.subarray(i, i + 8192));
    return btoa(text);
  }

  function draft(address, inner_path) {
    check(validPath(inner_path, true));
    return encoded({ address, inner_path, optional, files: {}, files_optional: {} });
  }

  function grant(site) {
    const rules = { signers_required: 1, includes_allowed: false, files_allowed: "^$",
      files_allowed_optional: optional, optional_page: true };
    if (site.epix_publisher) rules.hybrid_owner = true;
    return rules;
  }

  // Whitelist the exact changes allowed to a managed clone's root.
  function edit(site, additions, pins) {
    const includes = { ...site.includes };
    for (const name of additions) {
      check(validPath(name, true) && !Object.hasOwn(includes, name));
      includes[name] = grant(site);
    }
    for (const [name, digest] of pins) {
      check(validPath(name, true) && includes[name]?.optional_page && hash.test(digest));
      includes[name] = { ...includes[name], page_sha512: digest };
    }
    const after = { ...site, includes, optional_tree: 1 };
    if (!site.ignore?.includes(ignore)) after.ignore = site.ignore ? ignore + "|(?:" + site.ignore + ")" : ignore;
    return encoded(after);
  }

  function checkEdit(address, original, payload) {
    const site = JSON.parse(original);
    const next = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(
      Uint8Array.from(atob(payload), c => c.codePointAt(0))));
    const additions = [], pins = [];
    for (const [name, rules] of Object.entries(next.includes)) {
      const prior = site.includes?.[name];
      if (!prior) additions.push(name);
      if (rules.page_sha512 !== prior?.page_sha512) pins.push([name, rules.page_sha512]);
    }
    check(site.address === address && edit(site, additions, pins) === payload);
  }

  async function sign(cmd, inner_path, address) {
    // Upgrade existing clones on their next approved edit, even if no
    // child page is touched. Loose files must never enter a root signature.
    if (inner_path === root && address) {
      const site = await readRoot(cmd, address);
      if (!site.ignore?.includes(ignore) || site.optional_tree !== 1) check(await cmd("fileWrite", [root, edit(site, [], [])]) === "ok");
    }
    const signed = await cmd("siteSign", { inner_path, privatekey: "stored", keep_missing: true });
    check(signed === "ok", "Signing failed. Check the drafts in your Lockr.");
  }

  async function readRoot(cmd, address) {
    const site = JSON.parse(await cmd("fileGet", [root, false]));
    check(site.address === address && !site.lockr_manager);
    return site;
  }

  // Register only occupied folders. Every page is a direct owner include,
  // even for nested folders. Its authority never extends to a subfolder.
  async function prepare(cmd, address, destinations) {
    const pages = new Set(destinations.map(pageFor));
    if (!pages.size) return;
    const site = await readRoot(cmd, address);
    const fresh = [];
    for (const name of pages) {
      const rules = site.includes?.[name];
      const raw = await cmd("fileGet", { inner_path: name, required: false, max_bytes: limit });
      if (rules) {
        check(Object.entries(grant(site)).every(([k, v]) => rules[k] === v));
        check(raw && JSON.parse(raw).optional === optional);
        if (rules.page_sha512) check(cipher.sha512(encoder.encode(raw)) === rules.page_sha512);
      } else {
        check(!raw, "A local folder draft already exists. Check it before continuing.");
        fresh.push(name);
      }
    }
    if (!fresh.length) return;
    const payload = edit(site, fresh, []);
    check(await cmd("fileWrite", [root, payload]) === "ok");
    await sign(cmd, root);
    for (const name of fresh) {
      check(await cmd("fileWrite", [name, draft(address, name)]) === "ok");
      await sign(cmd, name);
    }
  }

  const review = "Review local changes in the public folder before publishing.";

  // A page signature covers every direct file, including copies made while
  // an upload was running. Never pin an unreviewed name or file version.
  function approvedFiles(files, catalog, tree) {
    const folders = new Set(files.map(file => file.slice(0, file.lastIndexOf("/")))
      .filter(folder => importFolder(folder, "public")));
    const entries = new Map();
    if (folders.size) {
      for (const entry of catalog.files) {
        if (entry.layout === 3) entries.set(path(tree, entry), entry);
      }
    }
    return { folders, entries };
  }

  const listingSize = 4096;
  const incomplete = "The folder listing is incomplete or changed. Review it again.";

  function checkPage(page, first, offset) {
    check(page?.exists === true && page.directory_id === first.directory_id &&
      page.manifest_modified === first.manifest_modified && page.total === first.total &&
      page.offset === offset && Array.isArray(page.files), incomplete);
    const count = Math.min(listingSize, first.total - offset);
    const more = offset + count < first.total;
    check(page.files.length === count && (more ? typeof page.next === "string" && hash.test(page.next) : page.next === null), incomplete);
  }

  function checkRow(row, names) {
    check(validName(row?.name) && !names.has(row.name) && typeof row.revision === "string" &&
      hash.test(row.revision) && typeof row.partial === "boolean" && Number.isSafeInteger(row.modified), incomplete);
    check(Number.isSafeInteger(row.size) && row.size > 0, "Check for empty files in the Explorer folder.");
    names.add(row.name);
  }

  // Only a complete snapshot can authorize a signature or suggest removals.
  // Read all continuations before handing any rows to the calling code.
  async function fileListing(read) {
    const first = await read({ page_size: listingSize });
    if (first?.exists === false) {
      check(first.total === 0 && first.offset === 0 && first.next === null &&
        Array.isArray(first.files) && !first.files.length, incomplete);
      return null;
    }
    check(typeof first?.directory_id === "string" && hash.test(first.directory_id) &&
      Number.isSafeInteger(first.total) && first.total >= 0 &&
      (first.manifest_modified === null || Number.isSafeInteger(first.manifest_modified)), incomplete);
    const files = [], names = new Set(), cursors = new Set();
    let page = first;
    for (;;) {
      checkPage(page, first, files.length);
      for (const row of page.files) {
        checkRow(row, names);
        files.push(row);
      }
      if (page.next === null) return { files, directory_id: first.directory_id, manifest_modified: first.manifest_modified };
      check(!cursors.has(page.next), incomplete);
      cursors.add(page.next);
      page = await read({ page_size: listingSize, cursor: page.next });
    }
  }

  async function checkPublic(cmd, files, catalog, tree, resuming) {
    const { folders, entries } = approvedFiles(files, catalog, tree);
    if (!folders.size || !(await cmd("serverInfo"))?.file_import) return;
    for (const inner_path of folders) {
      const args = { inner_path, source: "public" };
      const snapshot = await fileListing(fields => cmd("fileImport", { ...args, action: "list", ...fields }));
      if (!snapshot) continue;
      for (const { name, size, modified, partial, revision } of snapshot.files) {
        // fileUpload itself refuses occupied targets unless it can
        // verify a completed receipt and the caller replays the bytes.
        const filename = inner_path + "/" + name;
        if (partial || filename === resuming) continue;
        const entry = entries.get(filename);
        check(entry?.size === size, review);
        if (modified >= snapshot.manifest_modified) {
          const got = await cmd("fileImport", { ...args, action: "hash", name, revision });
          check(got.sha512 === entry.sha512, review);
        }
      }
    }
  }

  function checkListing(folder, entries, files) {
    for (const [file, info] of Object.entries(files)) {
      const entry = entries.get(folder + "/" + file);
      check(entry && entry.size === info.size && entry.sha512 === info.sha512, review);
    }
  }

  // Inspect the exact pages signed by the child before pinning it. The old
  // parent remains authoritative on the network until this succeeds.
  async function reviewListing(cmd, folder, entries, manifest) {
    check(!Object.keys(manifest.files || {}).length, review);
    const files = manifest.files_optional || {};
    if (manifest.file_tree !== 1) return checkListing(folder, entries, files);
    const pending = [[files, ""]];
    while (pending.length) {
      const [children, prefix] = pending.pop();
      check(Object.keys(children).length <= 16, review);
      for (const [name, info] of Object.entries(children)) {
        const digits = /^pages\/files-([0-9a-f]{1,64})\.json$/.exec(name)?.[1];
        check(digits && digits.slice(0, -1) === prefix && Number.isSafeInteger(info.size) &&
          info.size > 0 && info.size <= 524288, review);
        const raw = await cmd("fileGet", { inner_path: folder + "/" + name, required: false,
          draft: true, max_bytes: info.size });
        const bytes = encoder.encode(raw);
        check(bytes.length === info.size && cipher.sha512(bytes) === info.sha512, review);
        const node = JSON.parse(raw);
        if (node.epix_index === 1) pending.push([node.files_optional, digits]);
        else checkListing(folder, entries, node);
      }
    }
  }

  async function seal(cmd, address, files, catalog, tree) {
    const pages = new Set(files.map(pageFor));
    if (!pages.size) return;
    const { folders, entries } = approvedFiles(files, catalog, tree);
    const pins = [];
    for (const name of pages) {
      await sign(cmd, name);
      const raw = await cmd("fileGet", { inner_path: name, required: false, max_bytes: limit });
      check(raw && encoder.encode(raw).length <= limit);
      const folder = name.slice(0, name.lastIndexOf("/"));
      if (folders.has(folder)) await reviewListing(cmd, folder, entries, JSON.parse(raw));
      pins.push([name, cipher.sha512(encoder.encode(raw))]);
    }
    const site = await readRoot(cmd, address);
    check(await cmd("fileWrite", [root, edit(site, [], pins)]) === "ok");
    // Publishing the pinned root advertises all changed pages. Readers
    // request just the page governing the file they actually open.
  }

  async function join(cmd, destination, parts, size, sha512) {
    const params = { inner_path: destination, parts, size };
    if (sha512) params.sha512 = sha512;
    const result = await cmd("fileJoin", params);
    check(result?.size === size && hash.test(result.sha512) && (!sha512 || result.sha512 === sha512),
      "Could not assemble the public file.");
    return result.sha512;
  }

  async function open(cmd, file, entry) {
    check(await cmd("fileNeed", { inner_path: pageFor(file) }) === "ok", "Waiting for the signed folder listing.");
    const info = await cmd("optionalFileInfo", { inner_path: file, need_proof: true });
    check(info?.sha512 === entry.sha512 && info.size === storedSize(entry), "The file changed. Refresh before continuing.");
    return info.is_downloaded === true;
  }

  // Rebuild the digest from the actual staged bytes. The caller checks each
  // resumed part against the selected file before appending anything new.
  class Transfer {
    #digest = cipher.fileDigest();
    #offset = 0;
    #available = 0;

    constructor(cmd, inner_path, upload_id, size) {
      check(validPath(inner_path) && /^[0-9a-f]{32}$/.test(upload_id));
      this.size = size;
      this.request = (action, args) => cmd("fileUpload", { inner_path, upload_id, action, ...args });
    }

    get resuming() { return this.#offset < this.#available; }

    async begin(metadata, restart = false) {
      const state = await this.request("begin", { size: this.size, metadata });
      check(state?.size === this.size && Number.isSafeInteger(state.offset) &&
        state.offset >= 0 && state.offset <= this.size && typeof state.metadata === "string",
        "Invalid upload session. Start over with the original file.");
      if (restart && (state.offset || state.metadata !== metadata)) {
        // Cancelling an installed object discards its resumable receipt but
        // leaves the destination occupied. Keep that recovery path intact.
        check(!state.sha512, "The transfer already finished. Resume to verify and sign it.");
        await this.cancel();
        return this.begin(metadata);
      }
      this.#available = state.offset;
      return state.metadata;
    }

    async read(length) {
      const offset = this.#offset;
      check(offset + length <= this.#available, "Incomplete staged chunk. Start the upload over.");
      const data = await this.request("read", { offset, length });
      check(typeof data?.content_base64 === "string" && data.content_base64.length === 4 * Math.ceil(length / 3),
        "Cannot read the staged chunk.");
      const raw = atob(data.content_base64);
      check(raw.length === length, "Incomplete staged data.");
      const bytes = new Uint8Array(length);
      for (let i = 0; i < length; i++) bytes[i] = raw.codePointAt(i);
      this.#digest.update(bytes);
      this.#offset += length;
      return bytes;
    }

    async append(data) {
      const offset = this.#offset;
      check(!this.resuming && offset + data.length <= this.size);
      const state = await this.request("append", { offset, content_base64: toBase64(data) });
      check(state?.size === this.size && state.offset === offset + data.length, "Upload interrupted. Reselect the file to resume.");
      this.#digest.update(data);
      this.#offset = state.offset;
    }

    async finish(beforeInstall) {
      check(this.#offset === this.size, "The upload is incomplete.");
      const sha512 = this.#digest.finish();
      // Let the owner approve the exact bytes while they are still staged.
      // A rejected approval leaves the same resumable session untouched.
      if (beforeInstall) await beforeInstall(sha512);
      const done = await this.request("finish", { sha512 });
      check(done?.sha512 === sha512 && done.size === this.size && done.offset === this.size,
        "The stored file failed verification. Check the upload before retrying.");
      return sha512;
    }

    async cancel() {
      check(await this.request("cancel") === "ok", "Could not discard the upload session.");
    }

    close() {
      this.#digest.destroy();
    }
  }

  return { Transfer, importFolder, storedSize, validName, supportsName, validPath, paths, path, pageFor,
    prepare, fileListing, checkPublic, seal, sign, join, open, staging, draft, checkEdit };
})();

if (typeof module !== "undefined") module.exports = ObjectStore;
