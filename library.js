"use strict";

const Files = (() => {
  const CHUNK = 1024 * 1024;
  // Historical catalogs listed one root declaration per MiB. Bound only
  // that legacy wire format, especially when iterating untrusted cleanup lists.
  const LEGACY_PARTS = 256;
  const isObject = file => file.layout === 3 || file.layout === 4;
  const upgrade = "Update EpixNet to upload and resume this file.";
  // fileWrite carries base64 in a single wrapper request.
  const CATALOG_LIMIT = 8 * CHUNK;
  const MODERATION_LIMIT = 1024;
  const capacityError = "This update exceeds the 8 MiB catalog. Use another Lockr or reduce sharing.";
  const cipher = typeof FileCrypto !== "undefined" ? FileCrypto : require("./vendor/crypto.js");
  const acl = typeof Access !== "undefined" ? Access : require("./access.js");
  const storage = typeof FolderStore !== "undefined" ? FolderStore : require("./folder-store.js");
  const shares = typeof FolderShares !== "undefined" ? FolderShares : require("./folder-shares.js");
  const publicTree = typeof PublicFolders !== "undefined" ? PublicFolders : require("./public-folders.js");
  const objects = typeof ObjectStore !== "undefined" ? ObjectStore : require("./object-store.js");
  const playback = typeof LockrPlayback !== "undefined" ? LockrPlayback : require("./playback.js");
  const pictures = typeof ThumbnailStore !== "undefined" ? ThumbnailStore : require("./thumbnail-store.js");
  const identities = typeof LockrIdentity !== "undefined" ? LockrIdentity : require("./identity.js");
  const sales = typeof LockrSales !== "undefined" ? LockrSales : require("./sales.js");
  const { validLabel } = acl;
  const sealedLength = bytes => 4 * Math.ceil((bytes + cipher.OVERHEAD) / 3);
  const METADATA_LIMIT = sealedLength(4096);
  const CATALOG = "data/catalog.json";
  // Keep protocol names stable so earlier keys, backups and signed posts still work.
  const KEY_ROOM = "epix-files/1/x-wing";
  const COMMENT_ROOM = "epix-files/1/comment";
  // Linked signers and block lists use account addresses. Lockr addresses are
  // checked separately by the same decoder used for encrypted headers.
  const address = /^epix1[023456789acdefghjklmnpqrstuvwxyz]{38}$/;
  const fileId = /^[a-f0-9]{32}$/;
  const messageId = /^[a-f0-9]{64}$/;
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const extensions = {
    webm: "video/webm", mp4: "video/mp4", ogv: "video/ogg", mov: "video/quicktime",
    webp: "image/webp", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", avif: "image/avif",
    mp3: "audio/mpeg", m4a: "audio/mp4", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg",
    wav: "audio/wav", flac: "audio/flac", weba: "audio/webm", aac: "audio/aac", pdf: "application/pdf",
    zip: "application/zip"
  };
  const mediaTypes = new Set(Object.values(extensions));
  const aliases = new Map([["audio/mp3", "audio/mpeg"], ["audio/x-m4a", "audio/mp4"],
    ["audio/x-wav", "audio/wav"], ["audio/x-flac", "audio/flac"], ["audio/x-aac", "audio/aac"],
    ["application/x-zip-compressed", "application/zip"], ["application/x-zip", "application/zip"]]);
  function media(type, name = "") {
    // Older catalogs saved unsupported audio and documents as generic bytes.
    if (!type || type === "application/octet-stream") {
      const suffix = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase();
      if (Object.hasOwn(extensions, suffix)) return extensions[suffix];
    }
    return mediaTypes.has(type) ? type : aliases.get(type) || "application/octet-stream";
  }
  const matches = (pattern, value) => typeof value === "string" && pattern.test(value);
  const displayName = value => validLabel(value, 80) ? value : "Unknown identity";
  function selectedXid(site) {
    const name = site.xid_directory;
    return matches(address, site.auth_address) && identities.isName(name) ? name : null;
  }

  function accountLabel(name, xid) {
    if (xid?.status === "verified" && validLabel(xid.name, 80)) return xid.name + " (verified)";
    const label = displayName(name);
    return xid || /\.epix\b/i.test(label) ? label + " (unverified)" : label;
  }
  const chunkPath = (id, index) => "data/objects/" + id + "/" + index + ".bin";
  const chunks = size => Math.ceil(size / CHUNK);
  const skipReport = () => Promise.resolve();

  // Changes share one draft. Finish each write and progress callback before
  // asking for the next item so pause and cancel also stop reads.
  async function forEachInOrder(items, visit) {
    let index = 0;
    for await (const item of items) await visit(item, index++);
  }

  function* chunkPaths(objects) {
    for (const { id, count } of objects) {
      for (let index = 0; index < count; index++) yield chunkPath(id, index);
    }
  }

  async function* fileChunks(file) {
    for (let offset = 0; offset < file.size; offset += CHUNK) {
      yield file.slice(offset, offset + CHUNK).arrayBuffer();
    }
  }

  function check(ok, error = "Invalid Lockr data.") {
    if (!ok) throw new Error(error);
  }

  const changedIdentity = "xID changed. Refresh and unlock your key.";
  const changedBackup = "The saved file key changed. Refresh before continuing.";

  function keyFields(value, keys) {
    return value && typeof value === "object" && !Array.isArray(value) &&
      Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
  }

  function validBackup(backup) {
    if (!keyFields(backup, ["scope", "fingerprint", "locked"]) || !matches(fileId, backup.fingerprint)) return false;
    const { locked } = backup;
    if (locked?.v === 1) return keyFields(locked, ["v", "salt", "data"]);
    return locked?.v === 2 && keyFields(locked, ["v", "data"]);
  }

  function sameBackup(saved, expected) {
    return validBackup(saved) && validBackup(expected) && saved.scope === expected.scope &&
      saved.fingerprint === expected.fingerprint && saved.locked.v === expected.locked.v &&
      saved.locked.data === expected.locked.data && saved.locked.salt === expected.locked.salt;
  }

  function verifySeed(seed, fingerprint) {
    check(cipher.fingerprint(cipher.publicKey(seed)) === fingerprint, "Invalid key backup.");
  }

  function identityCiphertext(data) {
    // Keep a full exported backup below 4 KiB and never persist an echoed seed.
    check(typeof data === "string" && data.length > 44 && data.length <= 3072 &&
      btoa(atob(data)) === data, "Invalid xID key backup.");
    return data;
  }

  function encode(bytes) {
    let result = "";
    for (let i = 0; i < bytes.length; i += 8192) {
      result += String.fromCodePoint(...bytes.subarray(i, i + 8192));
    }
    return btoa(result);
  }
  function decode(base64) {
    check(typeof base64 === "string", "Missing file data.");
    const raw = atob(base64);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.codePointAt(i);
    return bytes;
  }
  function metadata(value) {
    check(validLabel(value?.name, 255) && !/[\\/]/u.test(value.name), "Invalid file name.");
    return { name: value.name, type: media(value.type, value.name) };
  }

  function thumbnailOf(entry) {
    return entry.envelope ? entry.auxiliary && { id: entry.auxiliary } : entry.thumbnail;
  }

  function thumbnailFields(entry, details, key, thumbnail) {
    if (!entry.envelope) {
      const { thumbnail: previous, ...fields } = entry;
      return thumbnail ? { ...fields, thumbnail } : fields;
    }
    const { auxiliary, ...fields } = entry;
    const updated = { ...details };
    if (thumbnail) {
      updated.thumbnail = thumbnail;
      // Keep just the opaque cleanup handle available to a locked owner.
      fields.auxiliary = thumbnail.id;
    } else delete updated.thumbnail;
    const bytes = encoder.encode(JSON.stringify(updated));
    try {
      fields.sealed = encode(cipher.encrypt(entry.envelope, key, -1, bytes));
      return fields;
    } finally { bytes.fill(0); }
  }

  function validateEncryptedEntry(entry, lockrAddress, access) {
    const box = cipher.validateEnvelope(entry.envelope);
    if (box.kind === "file-v2") check(access);
    check(box.hub === lockrAddress && box.id === entry.id && box.size === entry.size && matches(address, box.author));
    check(typeof entry.sealed === "string" && entry.sealed.length <= METADATA_LIMIT);
    check(!Object.hasOwn(entry, "name") && !Object.hasOwn(entry, "type") && !Object.hasOwn(entry, "playback"));
  }

  function registerId(ids, id) {
    check(matches(fileId, id) && !ids.has(id));
    ids.add(id);
  }

  function validateStorage(entry) {
    check(Number.isSafeInteger(entry.size) && entry.size > 0);
    if (isObject(entry)) {
      check(matches(messageId, entry.sha512));
      if (entry.layout === 3) check(!entry.envelope && !entry.object);
      objects.storedSize(entry);
    } else {
      check(entry.layout === undefined && chunks(entry.size) <= LEGACY_PARTS);
      if (entry.envelope) check(!Object.hasOwn(entry, "sha512"));
    }
  }

  function validateThumbnail(entry, ids) {
    check(entry.id !== thumbnailOf(entry)?.id);
    if (entry.envelope) {
      check(!Object.hasOwn(entry, "thumbnail"));
      if (Object.hasOwn(entry, "auxiliary")) registerId(ids, entry.auxiliary);
    } else {
      check(!Object.hasOwn(entry, "auxiliary"));
      if (Object.hasOwn(entry, "thumbnail")) registerId(ids, pictures.descriptor(entry.thumbnail, false).id);
    }
  }

  // A file keeps its ID when rotated, but its chunks move to a new object.
  // Never let cleanup target an object that is still in use.
  function validateCatalogFiles(catalog, lockrAddress, access) {
    const ids = new Set();
    const objectIds = new Set();
    for (const entry of catalog.files) {
      registerId(ids, entry?.id);
      registerId(objectIds, entry.object ?? entry.id);
      validateStorage(entry);
      validateThumbnail(entry, objectIds);
      check(Number.isSafeInteger(entry.created) && entry.created > 0 && entry.created < 8_640_000_000_000_000);
      if (Object.hasOwn(entry, "envelope")) {
        validateEncryptedEntry(entry, lockrAddress, access);
      } else {
        check(!Object.hasOwn(entry, "sealed"));
        metadata(entry);
      }
    }
    if (!Object.hasOwn(catalog, "retired")) return;
    check(Array.isArray(catalog.retired));
    for (const item of catalog.retired) {
      registerId(objectIds, item?.id);
      if (item.publicFile) check(item.count === 1 && objects.validPath(item.publicFile));
      check(Number.isSafeInteger(item.count) && item.count > 0 && item.count <= LEGACY_PARTS);
    }
  }

  // Never accept a path or an active content type from a peer. The signed
  // catalog supplies only IDs, sizes and short display fields.
  function parseCatalog(raw, lockrAddress) {
    check(typeof raw === "string" && encoder.encode(raw).length <= CATALOG_LIMIT, capacityError);
    return validateCatalog(storage.unpack(JSON.parse(raw)), lockrAddress);
  }

  function validateAccess(catalog) {
    if (Object.hasOwn(catalog, "access")) {
      storage.checkAccess(catalog.access, catalog.indexed);
    }
    const access = catalog.access || (catalog.indexed && catalog.protected);
    if (Object.hasOwn(catalog, "memberships")) {
      const list = catalog.memberships;
      check(access && Array.isArray(list) && new Set(list).size === list.length);
      for (const notice of list) cipher.validateMembership(notice);
    }
    return access;
  }

  function validateCatalog(catalog, lockrAddress) {
    check(catalog?.version === 1 && typeof catalog.comments === "boolean");
    if (Object.hasOwn(catalog, "requireCommentApproval")) check(typeof catalog.requireCommentApproval === "boolean");
    check(Array.isArray(catalog.files));
    check(catalog.name === "" || validLabel(catalog.name, 60));
    // Drop the retired public link list when an older catalog is upgraded.
    if (Object.hasOwn(catalog, "links")) delete catalog.links;
    for (const key of ["approved", "dismissed", "blocked"]) {
      const ids = catalog[key];
      const pattern = key === "blocked" ? address : messageId;
      check(Array.isArray(ids) && ids.length <= MODERATION_LIMIT && ids.every(id => matches(pattern, id)));
    }
    const access = validateAccess(catalog);
    validateCatalogFiles(catalog, lockrAddress, access);
    const tree = publicTree.index(catalog);
    const paths = new Set(objects.paths(catalog, tree).values());
    for (const entry of catalog.files) {
      const item = thumbnailOf(entry);
      if (item) {
        const name = pictures.path(item);
        check(!paths.has(name), "A file already uses this thumbnail path.");
        paths.add(name);
      }
    }
    for (const old of catalog.retired || []) check(!paths.has(old.publicFile));
    return catalog;
  }

  // Older catalogs require approval. A full dismissal list can already have
  // evicted hidden comments, so only an explicit approval may show them.
  function commentReview(catalog) {
    const full = catalog.dismissed.length >= MODERATION_LIMIT;
    return { required: full || catalog.requireCommentApproval !== false, full };
  }

  function publicComment(text, address, publicFiles) {
    let comment;
    try { comment = JSON.parse(text); } catch { return null; }
    if (comment?.hub !== address || !publicFiles.has(comment.file) || !validLabel(comment.text, 500)) return null;
    return comment;
  }

  function commentsFor(lockr, messages) {
    const { comments, blocked, dismissed, approved, files } = lockr.catalog;
    const { required } = commentReview(lockr.catalog);
    const visible = [];
    const pending = [];
    const publicFiles = new Set(files.filter(file => !file.envelope).map(file => file.id));
    for (const post of messages) {
      if (post.room !== COMMENT_ROOM || !matches(messageId, post.id) || !matches(address, post.author) ||
          blocked.includes(post.author)) continue;
      // The author controls the post ID. Bind the full verified public message.
      const digest = cipher.digest(JSON.stringify([lockr.address, post.author, post.id, post.room,
        post.display_name, post.sent_at, post.text]));
      if (dismissed.includes(digest)) continue;
      const comment = publicComment(post.text, lockr.address, publicFiles);
      if (!comment) continue;
      const item = { ...post, display_name: accountLabel(post.display_name, lockr.identities?.get(post.author)), digest,
        text: comment.text, file: comment.file };
      if (required && !approved.includes(digest)) {
        if (lockr.own) pending.push(item);
      } else if (comments) visible.push(item);
    }
    return { visible, pending };
  }

  // Dismissals accumulate for the life of the Lockr. Keep the newest, so a
  // flood of comments cannot end moderation. A dropped one only returns to
  // the owner's review list.
  function dismiss(catalog, digest) {
    return {
      approved: catalog.approved.filter(id => id !== digest),
      dismissed: [...catalog.dismissed.filter(id => id !== digest), digest].slice(-MODERATION_LIMIT)
    };
  }

  function passwordRequest(query) {
    if (!query.has("share")) return null;
    const file = query.get("file"), share = query.get("share");
    check(query.getAll("file").length === 1 && matches(fileId, file) &&
      query.getAll("share").length === 1 && cipher.validPasswordToken(share),
      "Invalid password link. Ask the sender for the complete link.");
    return { file, share };
  }

  function parseLink(value) {
    if (cipher.isLockrAddress(value)) return { address: value, file: null };
    const url = new URL(value);
    const file = url.searchParams.get("file");
    check(url.protocol === "epix:" && cipher.isLockrAddress(url.host) && (!file || matches(fileId, file)) &&
      !url.username && !url.password && ["", "/"].includes(url.pathname), "Enter a Lockr address or Epix Lockr link.");
    return { address: url.host, file, ...passwordRequest(url.searchParams) };
  }

  // Only consider announcements verified by the xID reader. Never take
  // the author's identity from the message text or a display name.
  function contacts(profiles, messages) {
    const byAuthor = new Map();
    for (const post of messages) {
      if (post.room !== KEY_ROOM || !matches(address, post.author)) continue;
      if (!byAuthor.has(post.author)) byAuthor.set(post.author, new Set());
      byAuthor.get(post.author).add(post.text);
    }
    return profiles.flatMap(({ author, display_name, own, xid }) => {
      const keys = byAuthor.get(author);
      if (own || xid?.status !== "verified" || !identities.isName(xid.name) || keys?.size !== 1) return [];
      const [key] = keys;
      return cipher.validPublicKey(key) ?
        [{ author, display_name: accountLabel(display_name, xid), key, fingerprint: cipher.fingerprint(key) }] : [];
    });
  }

  function samePin(before, after, author) {
    return before.pins[author] === after.pins[author] &&
      before.directory?.[author] === after.directory?.[author];
  }

  // A missing or malformed reply cannot supply any directory recipients.
  // Local announcements still work on nodes without directory support.
  async function directoryKeys(cmd, name, keys) {
    try {
      return await identities.directory(cmd, name, keys);
    } catch {
      return [];
    }
  }

  async function lookupContacts(cmd, name, signer, view, policy) {
    const local = contacts(view.profiles, view.public_messages)
      .filter(user => !policy.directory?.[user.author]);
    // Even conflicting local announcements count. Never bypass a conflict
    // or change an existing grant to a different key source.
    const announced = new Set(view.public_messages.filter(post => post.room === KEY_ROOM).map(post => post.author));
    function needsDirectory(author) {
      if (author === signer) return false;
      if (policy.pins[author]) return policy.directory?.[author] === name;
      return !announced.has(author);
    }
    if (view.keys && ![...view.keys].some(([author, active]) => active && needsDirectory(author))) return local;
    const readers = await directoryKeys(cmd, name, view.keys);
    return local.concat(readers.filter(user => needsDirectory(user.author)));
  }

  // Only consult the private names from the owner's authenticated policy.
  // Unavailable readers can be removed, but cannot receive new grants.
  async function pinnedContacts(cmd, policy, local) {
    if (!policy.directory) return local;
    const users = local.filter(user => !user.directory && !policy.directory[user.author]);
    for (const name of new Set(Object.values(policy.directory))) {
      const readers = await directoryKeys(cmd, name);
      for (const user of readers) {
        if (acl.matchesPin(policy, user)) users.push(user);
      }
    }
    return users;
  }

  // The mapping from group members to ciphertexts stays in the owner policy.
  // Public notices contain one padded group name each, in ciphertext order.
  function memberships(policy) {
    return policy.groups.flatMap(({ id, name, members }) =>
      members.map(author => ({ id, name, author })));
  }

  function privateIndex(before, slots, notices) {
    const index = new Map();
    if (!slots.length) return index;
    const previous = memberships(before);
    check(slots.length === previous.length && slots.length === notices.length &&
      new Set(slots).size === slots.length, "Invalid membership index.");
    previous.forEach(({ id, name, author }, i) => {
      const slot = slots[i];
      check(Number.isInteger(slot) && notices[slot], "Invalid membership notice.");
      index.set(id + author, { name, notice: notices[slot] });
    });
    return index;
  }

  // Hold cached reads and new node requests while checking signed updates.
  // Coalesce bursts, but never allow a late reply to override a newer change.
  function accessWatch(signal, verify, close) {
    let pending, changed;
    const stopped = new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
    async function review() {
      do {
        changed = false;
        let reason;
        try {
          reason = await verify();
        } catch {
          reason = new DOMException("Could not verify access. Refresh this Lockr.", "NetworkError");
        }
        if (signal.aborted) return;
        if (reason && !changed) close(reason);
      } while (changed && !signal.aborted);
      pending = null;
    }
    function update() {
      changed = true;
      pending ??= review();
    }
    async function ready(recheck = false) {
      if (recheck && !pending && !signal.aborted) update();
      // A newer review can start before this waiter resumes.
      for (let current = pending; current && !signal.aborted; current = pending) {
        await Promise.race([current, stopped]);
      }
      signal.throwIfAborted();
    }
    return { update, ready };
  }

  class Library {
    #readers = new Set();
    #watches = new Set();
    #updated = false;
    #lastNotice = 0;
    #retired = new WeakMap();
    #openedPages = new Map();
    #folderCache = new WeakMap();

    publicFolders() {
      if (!this.#folderCache.has(this.catalog)) {
        this.#folderCache.set(this.catalog, publicTree.index(this.catalog));
      }
      return this.#folderCache.get(this.catalog);
    }

    #lookups = new Set();
    #inboxPublication;

    #closeReaders() {
      this.#openedPages.clear();
      // An abort handler can open a new reader. Only close the original set.
      const openReaders = [...this.#readers];
      for (const close of openReaders) close();
    }

    constructor(cmd, identity = identities) {
      this.cmd = cmd;
      this.identity = identity;
      this.lock();
    }

    // A password link opens an isolated visitor view without owner policy,
    // user settings, signed announcements, group notices or xID lookups.
    #guestEntry;
    #guestKey;

    static async passwordGuest(cmd, id) {
      check(matches(fileId, id), "Invalid file link.");
      const site = await cmd("siteInfo");
      const address = site.content?.address || site.address;
      check(cipher.isLockrAddress(address) && !site.content?.lockr_manager, "Open the original Lockr link.");
      const visitor = new Library(cmd);
      visitor.address = address;
      visitor.site = site;
      visitor.own = false;
      await visitor.#refreshCatalog(address);
      const entry = await visitor.findFile(id);
      check(entry?.envelope, "This encrypted file is no longer available.");
      visitor.#guestEntry = entry;
      return { visitor, entry };
    }

    async unlockPasswordFile(token, password) {
      const entry = this.#guestEntry;
      check(entry && this.catalog.files.includes(entry), "Reopen the password link.");
      this.lock();
      const attempt = this.#unlockAttempt;
      const key = await cipher.openPasswordLink(entry, token, password);
      try {
        const { name, type, thumbnail } = this.metadata(entry, key);
        const current = await this.readCatalog();
        check(attempt === this.#unlockAttempt && this.raw === current, "This file changed. Reopen the link.");
        this.#guestKey = key;
        return thumbnail ? { name, type, thumbnail } : { name, type };
      } finally {
        if (this.#guestKey !== key) key.fill(0);
      }
    }

    async createPasswordLink(entry, password) {
      this.requireClean();
      const { catalog, seed } = this;
      const attempt = this.#unlockAttempt;
      check(this.own && seed && this.usingXid && entry?.envelope?.kind === "file-v2" &&
        entry.envelope.author === this.activeAuthor && catalog.files.includes(entry),
        "Unlock the owner key for this encrypted file.");
      await this.owner();
      await this.checkSelection();
      const key = this.fileKey(entry);
      try {
        this.metadata(entry, key);
        const token = await cipher.sealPasswordLink(entry, key, password);
        await this.checkSelection();
        await this.owner();
        const current = await this.readCatalog();
        check(attempt === this.#unlockAttempt && catalog === this.catalog && seed === this.seed &&
          this.raw === current, "This file changed. Refresh before sharing.");
        return "epix://" + this.address + "/?file=" + entry.id + "&share=" + token;
      } finally { key.fill(0); }
    }

    async refresh() {
      check(!this.#guestEntry, "Reopen the password link.");
      const site = await this.cmd("siteInfo");
      const canonical = site.content?.address || site.address;
      check(cipher.isLockrAddress(canonical) && (!this.address || this.address === canonical), "Reopen this Lockr.");
      if (this.xid !== selectedXid(site) || this.signer !== site.auth_address) this.lock();
      this.xid = selectedXid(site);
      this.signer = site.auth_address;
      this.address = canonical;
      this.parent = cipher.isLockrAddress(site.content?.cloned_from) ? site.content.cloned_from : null;
      this.own = site.settings?.own === true && site.privatekey === true;
      this.site = site;
      this.keyAccess = site.keyAccess !== false;
      if (!this.keyAccess && this.seed) this.lock();
      await this.#refreshCatalog(canonical);
      this.profile = null;
      this.backup = null;
      const view = await this.identity.read(this.cmd, this.address, site, this.#lookups);
      this.profile = view.profiles.find(person => this.isSelected(person));
      if (this.seed && (!this.usingXid || this.activeAuthor !== this.signer)) this.lock();
      this.identities = new Map(view.profiles.map(person => [person.author, person.xid]));
      this.messages = view.public_messages;
      this.truncated = view.truncated;
      this.contacts = contacts(view.profiles, this.messages);
      await this.restoreDirectoryContacts();
      if (this.usingXid && this.keyAccess) {
        const settings = await this.cmd("userGetSettings");
        this.backup = settings?.[this.setting] || null;
      }
      this.announcements = this.messages.filter(post => post.room === KEY_ROOM && post.author === this.profile?.author);
      if (this.seed) await this.discoverFolders();
    }

    async #refreshCatalog(canonical) {
      const snapshot = {};
      const raw = await this.readCatalog(snapshot);
      if (raw !== this.raw || this.loadedAsOwner !== this.own) {
        const directory = parseCatalog(raw, canonical);
        const store = directory.indexed ? new storage.Store(this.cmd, directory, snapshot.chunks) : null;
        const partial = !!(store && directory.windows);
        const catalog = store && this.own ? await store.openOwner(partial) : { ...directory };
        this.partial = partial;
        this.window = null;
        this.catalog = validateCatalog(catalog, canonical);
        this.store = store;
        this.loadedAsOwner = this.own;
        this.#updated = false;
        this.raw = raw;
        this.#folders = [];
        this.#closeReaders();
      }
    }

    #folders = [];

    get indexed() { return !!this.store; }
    get hasUnfiled() { return this.store?.unfiled === true; }

    async loadPage(token) {
      const store = this.store;
      if (!store || this.own || !token) return;
      const entries = await store.load(token);
      check(this.store === store, "The folder changed. Refresh and try again.");
      if (!entries.length) return;
      const catalog = { ...this.catalog, files: [...this.catalog.files, ...entries] };
      this.catalog = validateCatalog(catalog, this.address);
    }

    // A write must never sign just the visible rows and silently drop
    // the other folders. Keep a separate, fully verified edit snapshot.
    async completeCatalog() {
      if (!this.partial || !this.own) return;
      const previous = this.store;
      const store = new storage.Store(this.cmd, previous.directory, previous.declarations);
      const catalog = await store.openOwner();
      check(this.store === previous && this.own, "This Lockr changed. Reopen it before editing.");
      const known = new Map(this.catalog.files.map(file => [file.id, file]));
      if (catalog.access) catalog.access = this.catalog.access;
      catalog.files = catalog.files.map(file => known.get(file.id) || file);
      this.catalog = validateCatalog(catalog, this.address);
      this.store = store;
      this.partial = false;
      this.window = null;
    }

    async showWindow(view, folder, type, start = 0, length = 40, selected = []) {
      if (!this.partial) return;
      const { store, catalog, window: previous } = this;
      const directory = store.directory;
      const changed = "This Lockr changed. Reopen the folder.";
      const retained = new Map();
      if (selected.length) {
        check(previous?.view === view && previous.folder === folder && previous.type === type, changed);
        const current = new Set(catalog.files);
        for (const entry of selected) {
          check(current.has(entry), changed);
          retained.set(entry.id, entry);
        }
      }
      let files, count;
      if (view === "folder") {
        this.checkFolder(folder, type);
        const token = storage.tokenFor(folder, type);
        count = directory.windows[token]?.count ?? 0;
        files = await store.window(token, start, length, this.own);
      } else {
        check(this.own && ["all", "encrypted"].includes(view));
        count = view === "all" ? directory.total : directory.privateCount;
        files = await store.ordered(view, start, length);
      }
      check(this.store === store && this.catalog === catalog, changed);
      // Reuse the reviewed object when revisiting its page. Never carry
      // a selection forward to a different revision with the same ID.
      const rows = files.map(file => {
        const entry = retained.get(file.id);
        if (!entry) return file;
        check(JSON.stringify(entry) === JSON.stringify(file), changed);
        retained.delete(file.id);
        return entry;
      });
      this.catalog = validateCatalog({ ...catalog, files: [...rows, ...retained.values()] }, this.address);
      this.window = { view, folder, type, start, count, rows };
    }

    async searchFolder(folder, type) {
      check(!this.own && this.partial);
      this.checkFolder(folder, type);
      const source = this.store;
      const store = new storage.Store(this.cmd, source.directory, source.declarations);
      const files = await store.load(storage.tokenFor(folder, type));
      check(this.store === source, "Reopen this folder.");
      this.catalog = validateCatalog({ ...this.catalog, files }, this.address);
      this.window = null;
    }

    checkFolder(folder, type) {
      if (folder && type === "encrypted") {
        check(this.own || this.sharedFolders().some(f => f.id === folder), "Unlock this folder first.");
      } else if (folder) this.publicFolders().path(folder);
    }

    async loadFolder(folder, type) {
      if (!this.store) return;
      if (this.partial) return this.showWindow("folder", folder, type);
      this.checkFolder(folder, type);
      return this.loadPage(storage.tokenFor(folder, type));
    }

    async findFile(id) {
      check(matches(fileId, id));
      const known = this.catalog.files.find(file => file.id === id);
      if (known) return known;
      if (this.partial) {
        const store = this.store;
        const files = await store.find(id, this.own);
        check(this.store === store, "This Lockr changed. Reopen the link.");
        this.catalog = validateCatalog({ ...this.catalog, files }, this.address);
        this.window = null;
        return files[0];
      }
      if (this.store && !this.own) await this.loadPage(await this.store.locate(id));
      return this.catalog.files.find(file => file.id === id);
    }

    // Never put keys, decrypted names or paths in signed catalog objects.
    // A fresh unlock gets a fresh session, even for the same linked signer.
    #prepared;

    clearPreparedKeys() {
      if (this.#prepared) {
        for (const key of this.#prepared.paid) key.fill(0);
        this.#prepared.paid.clear();
      }
      this.#prepared = null;
    }

    #directoryReader() {
      const { address, signer, xid, directoryKey, seed } = this;
      if (!directoryKey || !seed || this.own) return null;
      check(this.usingXid && this.activeAuthor === signer, changedIdentity);
      const prior = this.#prepared;
      if (prior?.directoryKey === directoryKey && prior.seed === seed &&
          prior.address === address && prior.signer === signer && prior.xid === xid) return prior;
      const reader = { address, signer, xid, directoryKey, seed, files: new WeakMap(), paid: new Set() };
      reader.open = async boxes => {
        check(reader === this.#directoryReader(), changedIdentity);
        const values = await this.cmd("xidBoxOpen", { address, signer, boxes });
        check(reader === this.#directoryReader(), changedIdentity);
        return values;
      };
      this.#prepared = reader;
      return reader;
    }

    async loadGroups() {
      if (this.own || !this.seed) return;
      const { store } = this;
      const reader = this.#directoryReader();
      if (store && !this.catalog.memberships) {
        const notices = await store.notices("groups");
        if (store !== this.store || !this.seed || reader !== this.#directoryReader()) return;
        this.catalog.memberships = notices;
      }
      const boxes = this.catalog.memberships;
      if (!reader || !boxes || reader.groups === boxes) return;
      const names = await cipher.openDirectoryMemberships(boxes, reader.open);
      if (reader !== this.#directoryReader() || boxes !== this.catalog.memberships) return;
      reader.groups = boxes;
      reader.names = new Map(boxes.map((box, i) => [box, names[i]]));
    }

    sharedFolders() {
      if (!this.usingXid || !this.seed) return [];
      const reader = this.#directoryReader();
      if (!reader) return this.#folders;
      if (reader.store !== this.store || reader.paths !== this.store?.boxes) return [];
      return reader.folders ?? [];
    }

    async discoverFolders() {
      if (!this.store || this.own || !this.seed || !this.usingXid) return;
      const { store, activeAuthor, seed } = this;
      const reader = this.#directoryReader();
      if (reader?.store === store && reader.paths === store.boxes) return;
      const boxes = store.boxes ?? await store.notices("paths");
      if (store !== this.store || activeAuthor !== this.activeAuthor || seed !== this.seed ||
          reader !== this.#directoryReader()) return;
      store.boxes = boxes;
      if (!reader) {
        this.#folders = shares.open(this.address, activeAuthor, seed, boxes);
        return;
      }
      const folders = await shares.openDirectory(boxes, reader.open);
      if (reader !== this.#directoryReader() || store !== this.store || store.boxes !== boxes) return;
      reader.store = store;
      reader.paths = boxes;
      reader.folders = folders;
    }

    async readCatalog(snapshot, verified = false) {
      // fileNeed verifies local bytes or fetches the signed version. Never
      // replace an owner's draft by fetching over it.
      if (!this.own && !this.site?.settings?.own) {
        check(await this.cmd("fileNeed", [CATALOG]) === "ok", "Waiting for this Lockr.");
      }
      const manifest = verified
        ? await this.cmd("manifestGetVerified", { inner_path: "content.json", max_bytes: CATALOG_LIMIT })
        : await this.cmd("fileGet", ["content.json", false]);
      const root = JSON.parse(manifest);
      if (snapshot) {
        const bytes = encoder.encode(manifest);
        snapshot.manifestBytes = bytes.length;
        snapshot.sales = !!root.includes?.["data/purchases/content.json"];
        if (snapshot.captureRoot) snapshot.rootHash = cipher.sha512(bytes);
      }
      const declared = root?.files?.[CATALOG];
      check(root?.address === this.address && Number.isSafeInteger(declared?.size) &&
        declared.size > 0 && declared.size <= CATALOG_LIMIT, "Missing signed catalog.");
      const raw = await this.cmd("fileGet", [CATALOG, false]);
      const bytes = typeof raw === "string" && raw.length <= declared.size ? encoder.encode(raw) : null;
      check(bytes?.length === declared.size && cipher.sha512(bytes) === declared.sha512,
        "Catalog differs from the manifest. Check unsigned changes or refresh after syncing.");
      if (snapshot) snapshot.chunks = root.files_optional || {};
      return raw;
    }

    // Notifications are hints, including when they describe a child manifest.
    // A visitor can also have a stale file dialog with no reader open yet.
    siteChanged(info) {
      if (this.own || (info?.content?.address || info?.address) !== this.address) return;
      const [event, path] = Array.isArray(info.event) ? info.event : [];
      const modified = info.content?.modified;
      const newer = Number.isFinite(modified) && modified > this.#lastNotice &&
        modified > (this.site?.content?.modified ?? 0);
      const update = event === "updated" && info.update_applied !== false;
      if (!newer && !update && event !== "site_changed" &&
          !(event === "file_done" && path === "content.json")) return;
      if (newer) this.#lastNotice = modified;
      this.#updated = true;
      for (const watch of this.#watches) watch.update();
    }

    // Inspect just the signed lookup and folder page. A full refresh here
    // would also close unrelated streams and discard the current folder.
    async #currentFile(id) {
      const snapshot = {};
      const raw = await this.readCatalog(snapshot, true);
      const directory = parseCatalog(raw, this.address);
      if (!directory.indexed) return directory.files.find(file => file.id === id);
      const store = new storage.Store(this.cmd, directory, snapshot.chunks);
      const files = await store.find(id);
      validateCatalog({ ...directory, files }, this.address);
      return files.find(file => file.id === id);
    }

    // A seeder can stop serving before the new root reaches this node.
    // Keep checking the open dialog after the failed player has released
    // its reader. Never reopen a stream or retain decrypted chunks here.
    watchFailedPreview(entry, changed) {
      if (this.own || !entry.envelope || !this.catalog?.files.includes(entry)) return;
      const controller = new AbortController();
      const { signal } = controller;
      const stop = () => {
        this.#watches.delete(watch);
        this.#readers.delete(stop);
        controller.abort();
      };
      const watch = accessWatch(signal, () => this.#checkAccess(entry, signal), reason => {
        if (reason.name !== "NetworkError") this.#retired.set(entry, reason);
        stop();
        changed(reason);
      });
      this.#readers.add(stop);
      this.#watches.add(watch);
      // Close the gap between the failed range check and this subscription.
      watch.update();
      return stop;
    }

    async #checkAccess(entry, signal) {
      const current = await this.#currentFile(entry.id);
      signal.throwIfAborted();
      if (!current) return new DOMException("File removed", "NotFoundError");
      const replaced = (current.object ?? current.id) !== (entry.object ?? entry.id) ||
        current.sha512 !== entry.sha512 || current.layout !== entry.layout || current.size !== entry.size;
      const changed = new DOMException("File changed", "InvalidStateError");
      if (!current.envelope) return changed;
      if (!replaced && JSON.stringify(current.envelope) === JSON.stringify(entry.envelope)) return;
      // Removing someone else rotates the file for all remaining readers.
      // Only report revocation if this reader lost access to the new version.
      const revoked = new DOMException("Access revoked", "NotAllowedError");
      if (this.#guestEntry) return replaced ? revoked : undefined;
      await this.prepareKeys([current]);
      signal.throwIfAborted();
      let key;
      try { key = this.fileKey(current); }
      catch { return revoked; }
      try { this.metadata(current, key); }
      finally { key.fill(0); }
      if (replaced) return changed;
    }

    async clone() {
      const result = await this.cmd("siteClone", { address: this.address });
      check(cipher.isLockrAddress(result?.address), "Clone cancelled.");
      return result.address;
    }

    isSelected(person) {
      return !!this.xid && person?.own === true && person.author === this.signer &&
        person.xid?.name === this.xid && person.xid.status === "verified";
    }

    get usingXid() {
      return this.isSelected(this.profile);
    }

    get setting() {
      return "fileKey-" + this.signer;
    }

    get scope() {
      check(this.usingXid && this.keyAccess, "Select a verified xID on this Lockr first.");
      return JSON.stringify(["epix-files/1", this.address, this.signer]);
    }

    async checkSelection() {
      const site = await this.cmd("siteInfo");
      if (!this.usingXid || selectedXid(site) !== this.xid || site.auth_address !== this.signer ||
          (site.content?.address || site.address) !== this.address || site.keyAccess === false) {
        this.lock();
        throw new Error(changedIdentity);
      }
      return site;
    }

    publicPost(message) {
      check(this.usingXid, "Select a verified xID on this Lockr first.");
      return this.identity.post(this.cmd, this.address, this.site, message);
    }

    #unlockAttempt = 0;

    lock() {
      this.#inboxPublication = null;
      this.#unlockAttempt++;
      this.#guestKey?.fill(0);
      this.#guestKey = null;
      if (this.directoryKey) this.#lockDirectory();
      this.directoryKey = null;
      this.clearPreparedKeys();
      if (this.contacts) this.contacts = this.contacts.filter(user => !user.directory);
      this.seed = null;
      this.#folders = [];
      this.activeAuthor = null;
      this.#lookups.clear();
      this.#closeReaders();
    }

    #lockDirectory() {
      // Disconnecting the wrapper also drops its grant.
      void this.cmd("xidBoxLock", {}).catch(() => {});
    }

    async unlockDirectory() {
      check(!this.seed, "Lock the current key first.");
      check(!this.own || (!this.backup && !this.announcements.length),
        "Use your existing owner key or restore its backup.");
      const { address, signer, xid, scope } = this;
      const attempt = ++this.#unlockAttempt;
      const verify = async () => {
        const site = await this.#checkScope(scope, xid);
        const view = await this.identity.lookup(this.cmd, address, site, xid);
        await this.#checkScope(scope, xid);
        check(attempt === this.#unlockAttempt && view.profiles.some(person => this.isSelected(person)),
          "Select an active linked xID signer.");
      };
      await verify();
      const result = await this.cmd("xidBoxUnlock", { address, signer });
      try {
        await verify();
        check(cipher.validPublicKey(result?.encryption_key), "Invalid xID encryption key.");
        // This secret is local to this Lockr and signer. The node retains
        // the global private key and opens only boxes for this address.
        cipher.publicKey(result.scope_key);
        this.directoryKey = result;
        this.seed = result.scope_key;
        this.activeAuthor = signer;
        if (this.own && this.catalog.access) this.ownerAccess();
        await this.restoreDirectoryContacts();
        await this.discoverFolders();
        check(attempt === this.#unlockAttempt, changedIdentity);
      } catch (error) {
        if (attempt === this.#unlockAttempt) {
          if (!this.directoryKey) this.#lockDirectory();
          this.lock();
        } else if (!this.directoryKey) this.#lockDirectory();
        throw error;
      }
    }

    get identityKey() {
      return this.backup?.locked?.v === 2;
    }

    async #checkScope(scope, xid) {
      const site = await this.checkSelection();
      check(this.scope === scope && this.xid === xid, changedIdentity);
      return site;
    }

    async #writeBackup(fileKey, previous = null) {
      const { scope } = fileKey;
      const { xid, setting } = this;
      await this.#checkScope(scope, xid);
      const current = await this.cmd("userGetSettings");
      if (previous) check(previous === this.backup && sameBackup(current?.[setting], previous), changedBackup);
      else check(current?.[setting] == null, "A key already exists. Refresh and unlock it.");
      const site = await this.#checkScope(scope, xid);
      if (previous) {
        check(!site.managedLockr && !site.content?.lockr_manager, "Open the personal Lockr directly.");
      }
      const settings = { ...current, [setting]: fileKey };
      check(await this.cmd("userSetSettings", { settings }) === "ok", "Could not save the key.");
      const saved = (await this.cmd("userGetSettings"))?.[setting];
      await this.#checkScope(scope, xid);
      check(sameBackup(saved, fileKey), "Could not verify the saved key.");
      this.backup = saved;
    }

    async saveKey(locked, seed, scope) {
      const key = cipher.publicKey(seed);
      check(this.announcements.every(post => post.text === key), "This account has a different file key. Restore its backup.");
      await this.#writeBackup({ scope, locked, fingerprint: cipher.fingerprint(key) });
      this.seed = seed;
      this.activeAuthor = this.profile.author;
      return this.announceKey();
    }

    // A wrapper prompt can outlive a change of xID, signer or on-chain link.
    // Verify the selected directory and its signed history on both sides.
    async #verifyIdentity(scope, xid, fingerprint) {
      const site = await this.#checkScope(scope, xid);
      try {
        const view = await this.identity.lookup(this.cmd, this.address, site, xid);
        await this.#checkScope(scope, xid);
        check(view.profiles.some(person => this.isSelected(person)), "Select an active linked xID signer.");
        const own = view.public_messages.filter(post => post.room === KEY_ROOM && post.author === this.signer);
        check(own.every(post => cipher.fingerprint(post.text) === fingerprint),
          "This account has a different file key. Restore its backup.");
      } catch (error) {
        this.lock();
        throw error;
      }
    }

    async #identityCommand(command, value, scope, fingerprint) {
      const { xid, signer, address } = this;
      await this.#verifyIdentity(scope, xid, fingerprint);
      const result = await this.cmd(command, { address, key: "fileKey", signer, value });
      await this.#verifyIdentity(scope, xid, fingerprint);
      return result;
    }

    async #sealIdentity(seed, scope) {
      const fingerprint = cipher.fingerprint(cipher.publicKey(seed));
      const data = await this.#identityCommand("xidSeal", seed, scope, fingerprint);
      return { v: 2, data: identityCiphertext(data) };
    }

    async createIdentityKey() {
      check(!this.backup && !this.announcements.length, "Restore your existing key for this Lockr.");
      const scope = this.scope;
      const seed = cipher.newSeed();
      return this.saveKey(await this.#sealIdentity(seed, scope), seed, scope);
    }

    async unlockIdentity(backup = this.backup) {
      check(backup?.scope === this.scope, "This key belongs to another Lockr or identity.");
      const { backup: installed, xid } = this;
      check(!installed || installed === backup, "A key already exists here.");
      check(validBackup(backup) && backup.locked.v === 2, "Invalid xID key backup.");
      const { scope, fingerprint } = backup;
      const data = identityCiphertext(backup.locked.data);
      const seed = await this.#identityCommand("xidOpen", data, scope, fingerprint);
      verifySeed(seed, fingerprint);
      check(installed === this.backup, changedBackup);
      if (!installed) return this.saveKey({ v: 2, data }, seed, scope);
      const current = await this.cmd("userGetSettings");
      await this.#checkScope(scope, xid);
      check(backup === this.backup && sameBackup(current?.[this.setting], backup), changedBackup);
      this.seed = seed;
      this.activeAuthor = this.profile.author;
      await this.restoreDirectoryContacts();
      await this.discoverFolders();
    }

    async enableIdentityUnlock() {
      const { seed, backup, scope } = this;
      check(!this.site.managedLockr && !this.site.content?.lockr_manager, "Open the personal Lockr directly.");
      check(seed && this.activeAuthor === this.signer && backup?.locked?.v === 1 && backup.scope === scope,
        "Unlock the passphrase backup first.");
      verifySeed(seed, backup.fingerprint);
      const current = await this.cmd("userGetSettings");
      check(sameBackup(current?.[this.setting], backup), changedBackup);
      const locked = await this.#sealIdentity(seed, scope);
      check(seed === this.seed && backup === this.backup, changedBackup);
      await this.#writeBackup({ ...backup, locked }, backup);
      return "xID unlock enabled. Download the updated backup.";
    }

    async createKey(password) {
      check(!this.backup && !this.announcements.length, "Restore your existing key for this Lockr.");
      check(password.trim().length >= 14, "Choose a unique passphrase of at least 14 characters.");
      const seed = cipher.newSeed();
      const scope = this.scope;
      return this.saveKey(await cipher.lock(seed, password, scope), seed, scope);
    }

    async unlock(password, backup = this.backup) {
      check(backup?.scope === this.scope, "This key belongs to another Lockr or identity.");
      check(!this.identityKey, "Use xID unlock for this file key.");
      const seed = await cipher.unlock(backup.locked, password, this.scope);
      verifySeed(seed, backup.fingerprint);
      if (!this.backup) return this.saveKey(backup.locked, seed, backup.scope);
      await this.checkSelection();
      check(backup === this.backup && backup.scope === this.scope, "A key already exists here.");
      this.seed = seed;
      this.activeAuthor = this.profile.author;
      await this.restoreDirectoryContacts();
      await this.discoverFolders();
    }

    async announceKey() {
      check(!this.directoryKey, "EpixNet publishes directory keys automatically.");
      check(this.seed && this.profile?.author === this.activeAuthor, "Unlock your file key first.");
      const text = cipher.publicKey(this.seed);
      const post = await this.publicPost({ room: KEY_ROOM, text });
      await this.refresh();
      return post.publish.status === "local_only" ? "Key saved locally. Announce again when peers are online." : "Public key announced.";
    }

    async owner() {
      const site = await this.cmd("siteInfo");
      check(this.own && site.settings?.own === true && site.privatekey === true &&
        (site.content?.address || site.address) === this.address, "Lockr owner required.");
      return site;
    }

    async publish(report = skipReport) {
      await this.owner();
      if (this.catalog.retired) return this.finishCleanup(report);
      await report({ phase: "publishing" });
      try {
        const receipt = await this.cmd("sitePublish", {
          inner_path: "content.json", sign: false, publish_status: true
        });
        if (receipt?.queued === true) return "Signed locally. EpixNet will publish automatically when a peer is available.";
        if (receipt === "ok") return "Signed locally. Check the EpixNet notification for peer delivery.";
        check(receipt?.published === true && receipt.peers > 0);
        return "Published to a peer.";
      } catch {
        return "Signed locally. Use Publish again to retry.";
      }
    }

    checkManifest(snapshot, added) {
      // Legacy objects and the folder and link indexes still use the root.
      // Leave space for signatures and the old chunks during a rotation.
      if (!added) return;
      check(snapshot.manifestBytes + 320 * added + 16384 <= 8 * CHUNK,
        "The signed file list is full. Create another Lockr for these files.");
    }

    async distribution(catalog) {
      if (!catalog.access || catalog.access === this.catalog.access) return null;
      const { slots, boxes } = this.store;
      const scope = JSON.stringify(["folder-slots", this.scope]);
      const before = this.ownerAccess().policy;
      const prior = slots ? { policy: before, boxes, slots: cipher.openAccess(this.seed, scope, slots) } : null;
      const { slots: ignored, ...policy } = storage.openPolicy(this.seed, this.scope, catalog.access);
      acl.validate(policy, this.activeAuthor);
      const next = shares.seal(this.address, policy, await this.freshContacts(policy), prior);
      return {
        folders: new Map(policy.files.map(file => [file.id, file.folder])),
        slots: cipher.sealAccess(this.seed, scope, next.slots), boxes: next.boxes
      };
    }

    async writeCatalog(catalog, beforeWrite = skipReport) {
      await this.owner();
      validateCatalog(catalog, this.address);
      playback.prune(catalog);
      const next = this.store?.prepare(catalog, await this.distribution(catalog));
      const raw = JSON.stringify(next?.directory || storage.pack(catalog));
      parseCatalog(raw, this.address);
      const snapshot = {};
      check(await this.readCatalog(snapshot) === this.raw, "This Lockr changed. Refresh before editing.");
      if (snapshot.sales) await sales.guardChanges(this, this.catalog.files, catalog.files);
      if (next) {
        check(!this.partial, "Load the complete catalog before editing.");
        await this.store.checkDrafts(snapshot.chunks);
      }
      await beforeWrite();
      const write = async (path, text) => {
        check(await this.cmd("fileWrite", [path, encode(encoder.encode(text))]) === "ok", "Catalog write failed.");
      };
      const commit = () => write(CATALOG, raw);
      if (next) await this.store.commit(next, write, commit);
      else await commit();
      this.pending = raw;
    }

    async save(catalog, remove = null) {
      if (this.partial) {
        const visible = new Set(this.catalog.files.map(file => file.id));
        await this.completeCatalog();
        const unseen = this.catalog.files.filter(file => !visible.has(file.id));
        catalog = { ...catalog, files: [...catalog.files, ...unseen] };
      }
      this.requireClean();
      if (remove?.envelope?.kind === "file-v2" && this.seed) {
        const policy = this.policy();
        policy.files = policy.files.filter(rule => rule.id !== remove.id);
        catalog.access = this.sealPolicy(acl.pin(policy, []));
      }
      const picture = remove && thumbnailOf(remove);
      if (picture) catalog.retired = [pictures.retired(picture)];
      const edits = await this.movePublic(catalog, remove);
      if (remove && !isObject(remove)) {
        const paths = chunkPaths([{ id: remove.object ?? remove.id, count: chunks(remove.size) }]);
        await forEachInOrder(paths, async path => {
          check(await this.cmd("fileDelete", [path]) === "ok", "Check unfinished chunk removal.");
        });
      }
      return this.sign(catalog, true, edits);
    }

    async movePublic(catalog, remove) {
      if (!this.catalog.files.some(isObject)) {
        await this.writeCatalog(catalog);
        return [];
      }
      const previous = objects.paths(this.catalog, this.publicFolders());
      const next = objects.paths(catalog, publicTree.index(catalog));
      const moves = this.catalog.files.filter(file => previous.has(file.id) && next.get(file.id) !== previous.get(file.id));
      const sources = moves.map(file => previous.get(file.id));
      const copies = moves.filter(file => next.has(file.id));
      const affected = [...sources, ...copies.map(file => next.get(file.id))];
      await objects.checkPublic(this.cmd, affected, this.catalog, this.publicFolders());
      check(moves.every(file => next.has(file.id) || file === remove), "Remove one file at a time.");
      const written = [];
      try {
        await this.writeCatalog(catalog, async () => {
          await objects.prepare(this.cmd, this.address, copies.map(file => next.get(file.id)));
          for (const file of copies) {
            const target = next.get(file.id);
            await objects.join(this.cmd, target, [previous.get(file.id)], file.size, file.sha512);
            written.push(target);
          }
        });
      } catch (error) {
        for (const path of written) await this.cmd("fileDelete", [path]).catch(() => {});
        throw error;
      }
      for (const path of sources) check(await this.cmd("fileDelete", [path]) === "ok", "Check unfinished file removal.");
      return [...written, ...sources];
    }

    async sign(catalog, publish = true, edits = []) {
      if (edits.length) await objects.seal(this.cmd, this.address, edits, catalog, publicTree.index(catalog));
      await this.store?.removeObsolete();
      await objects.sign(this.cmd, "content.json", this.store && this.address);
      // A smaller replacement can drop windows, tree routing or cleanup
      // pages. Take those fields only from the newly signed directory.
      this.catalog = catalog;
      if (this.store) {
        const live = { ...catalog };
        for (const key of ["tree", "windows", "total", "privateCount", "cleanupPages"]) delete live[key];
        this.catalog = { ...live, ...this.store.directory, files: catalog.files };
        delete this.catalog.cleanupPages;
      }
      this.raw = this.pending || JSON.stringify(catalog);
      this.pending = null;
      this.#closeReaders();
      if (publish) return this.publish();
    }

    requireClean() {
      check(!this.catalog.retired, "Finish removing old chunks with Publish again in Manage Lockr.");
    }

    ownerAccess() {
      check(this.own, "Lockr owner required.");
      check(this.seed && this.activeAuthor === this.profile?.author, "Unlock your key on this Lockr first.");
      if (!this.catalog.access) return { slots: [], policy: acl.empty() };
      const { slots = [], ...policy } = storage.openPolicy(this.seed, this.scope, this.catalog.access);
      check(Array.isArray(slots) && slots.length === (this.catalog.memberships?.length || 0), "Invalid membership index.");
      return { slots, policy: acl.validate(policy, this.activeAuthor) };
    }

    sealPolicy(policy, slots = this.ownerAccess().slots) {
      const data = slots.length ? { ...policy, slots } : policy;
      if (!this.store) return cipher.sealAccess(this.seed, this.scope, data);
      return storage.sealPolicy(this.seed, this.scope, data, this.catalog.access);
    }

    async groupNotices(policy, fresh, report) {
      const { slots, policy: before } = this.ownerAccess();
      const old = privateIndex(before, slots, this.catalog.memberships || []);
      const users = new Map(fresh.map(c => [c.author, c]));
      const grants = memberships(policy);
      const items = [];
      for (const { id, name, author } of grants) {
        const previous = old.get(id + author);
        if (previous?.name === name && samePin(before, policy, author)) {
          items.push(previous.notice);
          continue;
        }
        const user = users.get(author);
        check(acl.matchesPin(policy, user), "Check the pinned key for " + author + ".");
        items.push(cipher.sealMembership(this.address, user, name));
        if (items.length % 8 === 0) await report({ phase: "checking" });
      }
      const notices = [...items].sort(shares.compareEncoded);
      const positions = new Map(notices.map((notice, i) => [notice, i]));
      return { access: this.sealPolicy(policy, items.map(item => positions.get(item))), memberships: notices };
    }

    // Readers only try their own key. A notice is informational and never
    // grants access to a file or to another member's notice.
    membershipName(notice) {
      check(this.usingXid && this.seed && this.activeAuthor === this.signer, "Unlock your file key first.");
      const reader = this.#directoryReader();
      if (!reader) return cipher.openMembership(this.address, this.activeAuthor, this.seed, notice);
      if (reader.groups !== this.catalog.memberships) return null;
      return reader.names?.get(notice) ?? null;
    }

    policy() {
      const { policy } = this.ownerAccess();
      if (this.partial) return policy;
      // The owner can take down a listing even if the file key is locked.
      // Reconcile such removals before using or saving the private policy.
      const files = this.catalog.files.filter(f => f.envelope?.kind === "file-v2");
      // Keep the stored order when the catalog prepends a new upload.
      // Reordering rules here would invalidate every encrypted page.
      const entries = new Map(files.map(file => [file.id, file]));
      const view = acl.resolve(policy);
      policy.files = policy.files.filter(rule => {
        const entry = entries.get(rule.id);
        if (!entry) return false;
        check(entry.envelope.author === this.activeAuthor &&
          entry.envelope.boxes.length === view.people(rule).length + 1, "File access policy mismatch.");
        return true;
      });
      check(policy.files.length === files.length, "File access policy mismatch.");
      return acl.pin(policy, []);
    }

    async restoreDirectoryContacts() {
      if (!this.own || !this.seed || !this.catalog?.access) return;
      let policy;
      try {
        policy = this.ownerAccess().policy;
      } catch {
        // A different owner key may be selected. Keep the public view usable.
        return;
      }
      if (!policy.directory) return;
      const { seed, catalog } = this;
      const users = await pinnedContacts(this.cmd, policy, this.contacts);
      await this.checkSelection();
      if (this.seed === seed && this.catalog === catalog) this.contacts = users;
    }

    async lookupXid(name) {
      check(this.own && this.seed && identities.isName(name), "Unlock your key and enter an xID.");
      const { seed, catalog } = this;
      const site = await this.checkSelection();
      const view = await this.identity.lookup(this.cmd, this.address, site, name);
      const { policy } = this.ownerAccess();
      const found = await lookupContacts(this.cmd, name, this.signer, view, policy);
      await this.checkSelection();
      check(this.seed === seed && this.catalog === catalog && this.activeAuthor === site.auth_address,
        "The Lockr or xID changed. Reopen this group.");
      check(found.length, "No verified file key is available for " + name + ". Check the xID directory and try again.");
      for (const user of found) {
        const known = this.contacts.find(c => c.author === user.author);
        check(!known || known.fingerprint === user.fingerprint, "Reader key changed. Refresh and verify the fingerprint.");
        check(!policy.pins[user.author] || acl.matchesPin(policy, user), "The reader's pinned key changed.");
      }
      if (found.some(user => !user.directory)) {
        this.#lookups.delete(name);
        this.#lookups.add(name);
        if (this.#lookups.size > 63) this.#lookups.delete(this.#lookups.values().next().value);
      }
      const updated = new Set(found.map(c => c.author));
      this.contacts = [...this.contacts.filter(c => !updated.has(c.author)), ...found];
      return found;
    }

    async freshContacts(policy = this.policy()) {
      const site = await this.checkSelection();
      const view = await this.identity.read(this.cmd, this.address, site, this.#lookups);
      const users = await pinnedContacts(this.cmd, policy, contacts(view.profiles, view.public_messages));
      await this.checkSelection();
      check(this.seed && this.activeAuthor === this.signer && view.profiles.some(p => this.isSelected(p)),
        "xID changed. Refresh and unlock your key.");
      return users;
    }

    recipients(policy, rule, fresh, view = acl.resolve(policy)) {
      const readers = [{ author: this.activeAuthor, key: cipher.publicKey(this.seed) }];
      const byAuthor = new Map(fresh.map(user => [user.author, user]));
      for (const author of view.people(rule)) {
        const user = byAuthor.get(author);
        check(acl.matchesPin(policy, user),
          "Missing or changed recipient key. Refresh and verify the fingerprint for " + author);
        readers.push({ author, key: user.key, ...(user.directory ? { directory: true } : {}) });
      }
      return readers;
    }

    // Only a new grant needs a new identity check here. A stale contact
    // with multiple grants must not block removing them one at a time.
    // recipients() also verifies everyone actually receiving a key.
    pinEdits(before, next, available) {
      const previous = new Map([...before.groups, ...before.folders, ...before.files]
        .map(item => [item.id, item.members ?? item.people]));
      const added = new Set();
      for (const item of [...next.groups, ...next.folders, ...next.files]) {
        for (const id of item.members ?? item.people) {
          if (!previous.get(item.id)?.includes(id)) added.add(id);
        }
      }
      const selected = available.filter(c => added.has(c.author));
      check(added.size === selected.length, "A new reader has no verified file key.");
      const draft = { ...next, pins: before.pins };
      if (before.directory) draft.directory = before.directory;
      else delete draft.directory;
      return acl.validate(acl.pin(draft, selected), this.activeAuthor);
    }

    previewAccess(next) {
      this.requireClean();
      const before = this.policy();
      // Rebuild pins from the saved policy and verified announcements. A
      // proposed edit cannot supply a replacement key for an existing grant.
      const policy = this.pinEdits(before, next, this.contacts);
      const rules = new Set(policy.files.map(rule => rule.id));
      check(before.files.every(old => rules.has(old.id)), "Missing file rule.");
      const entries = new Map(this.catalog.files.map(file => [file.id, file]));
      const count = memberships(policy).length;
      const access = this.store ? null : this.sealPolicy(policy, Array.from({ length: count }, (_, i) => i));
      // Preflight the expanded key boxes before a long batch. The exact
      // length of a changed encrypted path is only known after opening it.
      let minimum = this.store ? 0 : encoder.encode(JSON.stringify({ ...this.catalog, access, memberships: [] })).length;
      minimum += count * (cipher.MEMBERSHIP_SIZE + 3);
      let bytes = 0, units = 0;
      const changes = acl.changes(before, policy).map(change => {
        const entry = entries.get(change.id);
        check(entry, "Missing file.");
        if (entry.envelope?.kind === "file-v2") {
          const slot = entry.envelope.boxes[0].length + 3;
          minimum += slot * (change.added.length - change.removed.length);
          if (change.pathChanged) minimum -= entry.sealed.length;
        }
        if (entry.envelope?.kind !== "file-v2" || change.removed.length > 0) {
          bytes += entry.size;
          units += chunks(entry.size);
          return { ...change, mode: "rotate" };
        }
        units++;
        return { ...change, mode: change.added.length ? "grant" : "path" };
      });
      if (!this.store) check(minimum <= CATALOG_LIMIT, capacityError);
      return { raw: this.raw, policy, changes, bytes, units };
    }

    // Password links wrap the file key outside the catalog. Rotating only
    // this file invalidates every such link without editing xID grants.
    previewLinkReset(entry) {
      this.requireClean();
      check(entry?.envelope?.kind === "file-v2" && this.catalog.files.includes(entry),
        "Reopen a current encrypted file to reset its password links.");
      const policy = this.policy();
      const change = { id: entry.id, added: [], removed: [], pathChanged: false, mode: "rotate" };
      return { raw: this.raw, policy, resetLink: entry.id, changes: [change], bytes: entry.size, units: chunks(entry.size) };
    }

    async #rotateFile(entry, oldKey, replacement, key, batch, step) {
      const { object, envelope } = replacement;
      const target = batch.transfers.get(entry.id);
      const transfer = target && new objects.Transfer(this.cmd, target, object, objects.storedSize(replacement));
      try {
        if (transfer) await transfer.begin("{}");
        await forEachInOrder(this.readChunks(entry, batch.chunks), async (bytes, index) => {
          const plain = oldKey ? cipher.decrypt(entry.envelope, oldKey, index, bytes) : bytes;
          try {
            const data = cipher.encrypt(envelope, key, index, plain);
            if (transfer) {
              await transfer.append(data);
            } else {
              const path = chunkPath(object, index);
              check(await this.cmd("fileWrite", [path, encode(data)]) === "ok", "Replacement write failed.");
              batch.staged.push(path);
            }
            await step(plain.length);
          } finally { plain.fill(0); }
        });
        if (!transfer) return {};
        const sha512 = await transfer.finish();
        batch.staged.push(target);
        return { layout: 4, sha512 };
      } finally {
        if (transfer) {
          transfer.close();
          await transfer.cancel().catch(() => {});
        }
      }
    }

    async #rotateThumbnail(entry, details, oldKey, replacement, key, batch) {
      const previous = details.thumbnail;
      if (!previous) return;
      // A private preview follows the same key rotation as its file. Never
      // carry a public preview over when converting a file to private.
      const active = () => check(this.seed === batch.seed && this.catalog === batch.catalog, changedIdentity);
      batch.retired.push(pictures.retired(previous));
      let jpeg;
      try {
        jpeg = await pictures.read(this.cmd, previous, entry.envelope, oldKey, active);
        const item = await pictures.stage(this, jpeg, replacement.envelope, key);
        const path = pictures.path(item);
        batch.staged.push(path);
        batch.edits.push(path);
        details.thumbnail = item;
      } catch (error) {
        // A missing or corrupt optional image must not prevent revocation.
        pictures.checkFailure(error);
        delete details.thumbnail;
      } finally { jpeg?.fill(0); }
      active();
    }

    async updateEntry(entry, mode, rule, batch, step) {
      const { policy, view, fresh } = batch;
      const oldKey = this.fileKey(entry);
      let key = oldKey;
      try {
        const details = this.metadata(entry, oldKey);
        if (rule.folder) details.path = view.path(rule.folder);
        else delete details.path;
        const { id, created, size } = entry;
        await step(details.name);
        let { object, envelope } = entry;
        let storage = isObject(entry) ? { layout: entry.layout, sha512: entry.sha512 } : {};
        if (mode === "rotate") {
          // A fresh ciphertext has a new digest and needs a new signature.
          delete details.creator;
          const readers = this.recipients(policy, rule, fresh, view);
          ({ envelope, key } = cipher.sealV2({ hub: this.address, id, size, author: this.activeAuthor }, readers));
          object = batch.replacements.get(id);
          storage = await this.#rotateFile(entry, oldKey, { size, object, envelope }, key, batch,
            length => step(details.name, length));
        } else {
          if (mode === "grant") envelope = cipher.rewrap(envelope, key, this.recipients(policy, rule, fresh, view));
          await step(details.name, 0);
        }
        const replacement = { id, created, size, ...(object ? { object } : {}), ...storage, envelope };
        if (mode === "rotate") await this.#rotateThumbnail(entry, details, oldKey, replacement, key, batch);
        return thumbnailFields(replacement, details, key, details.thumbnail);
      } finally {
        key?.fill(0);
        oldKey?.fill(0);
      }
    }

    async applyAccess(plan, progress = () => {}, report = skipReport) {
      await this.completeCatalog();
      await report({ phase: "checking" });
      await this.owner();
      // Use one verified manifest for the whole batch. optionalFileInfo
      // otherwise scans the node's inventory once for every chunk.
      const snapshot = {};
      check(plan.raw === this.raw && this.raw === await this.readCatalog(snapshot), "This Lockr changed. Review access again.");
      const reset = Object.hasOwn(plan, "resetLink");
      const { policy, changes, units, bytes } = reset
        ? this.previewLinkReset(this.catalog.files.find(file => file.id === plan.resetLink))
        : this.previewAccess(plan.policy);
      check(Object.keys(policy.pins).every(id => samePin(policy, plan.policy, id)),
        "Recipient key changed. Review access again.");
      const fresh = await this.freshContacts(policy);
      const verified = this.pinEdits(this.policy(), policy, fresh);
      check(Object.keys(policy.pins).every(id => samePin(policy, verified, id)),
        "Recipient key changed. Refresh and check the fingerprint.");
      const replacements = new Map(changes.filter(item => item.mode === "rotate").map(item => [item.id, acl.id()]));
      const transfers = new Map();
      if (replacements.size && await this.#supportsUpload()) {
        for (const [id, object] of replacements) {
          transfers.set(id, objects.path(null, { layout: 4, object }));
        }
      } else if (replacements.size) {
        let parts = 0;
        for (const file of this.catalog.files) {
          if (!replacements.has(file.id)) continue;
          check(chunks(file.size) <= LEGACY_PARTS, upgrade);
          parts += chunks(file.size);
        }
        this.checkManifest(snapshot, parts);
      }
      const groups = reset ? {} : await this.groupNotices(policy, fresh, report);
      const catalog = { ...this.catalog, files: [...this.catalog.files], ...groups };
      const byId = new Map(catalog.files.map((file, index) => [file.id, index]));
      const rules = new Map(policy.files.map(rule => [rule.id, rule]));
      const retired = [], staged = [];
      const edits = [...transfers.values()];
      const batch = { policy, view: acl.resolve(policy), fresh, staged, chunks: snapshot.chunks, transfers, replacements,
        edits, retired, seed: this.seed, catalog: this.catalog };
      await objects.prepare(this.cmd, this.address, edits);
      let done = 0, processed = 0;
      try {
        await forEachInOrder(changes, async ({ id, mode }, position) => {
          const index = byId.get(id);
          const entry = catalog.files[index];
          catalog.files[index] = await this.updateEntry(entry, mode, rules.get(id), batch, async (name, length) => {
            if (length !== undefined) {
              processed += length;
              progress(++done, units);
            }
            await report({ phase: "working", mode, name, current: position + 1, files: changes.length,
              done, total: units, bytes, processed });
          });
          if (mode === "rotate") {
            retired.push(isObject(entry)
              ? { id: entry.object ?? id, count: 1, publicFile: objects.path(this.publicFolders(), entry) }
              : { id: entry.object ?? id, count: chunks(entry.size) });
          }
        });
        if (retired.length) catalog.retired = retired;
        await report({ phase: "verifying" });
        await this.writeCatalog(catalog, () => report({ phase: "saving" }));
      } catch (error) {
        let failed = false;
        await forEachInOrder(staged, async (path, index) => {
          await report({ phase: "rollback", done: index, total: staged.length });
          const result = await this.cmd("fileDelete", [path]).catch(() => null);
          if (result !== "ok") failed = true;
        });
        check(!failed, "Some temporary chunks remain. Inspect unsigned changes before signing.");
        throw error;
      }
      // Signing must precede deleting old copies. Once the catalog has been
      // written, keep the new chunks even if signing fails.
      await report({ phase: "signing" });
      await this.sign(catalog, false, edits);
      return this.publish(report);
    }

    async finishCleanup(report, publish = true) {
      await this.completeCatalog();
      check(this.raw === await this.readCatalog(), "This Lockr changed. Refresh before cleanup.");
      const { retired, ...clean } = this.catalog;
      // After a partial delete, optionalFileInfo can still describe the
      // previous signed generation. The draft tracks completed deletions.
      const draft = JSON.parse(await this.cmd("fileGet", ["content.json", false]));
      check(draft.files_optional, "Missing draft chunk declarations.");
      const total = retired.reduce((n, item) => n + item.count, 0);
      const edits = [];
      for (const item of retired.filter(file => file.publicFile)) {
        const path = item.publicFile;
        const name = objects.pageFor(path);
        const raw = await this.cmd("fileGet", { inner_path: name, required: false, max_bytes: CATALOG_LIMIT });
        const unit = JSON.parse(raw);
        const file = path.slice(path.lastIndexOf("/") + 1);
        if (unit.files_optional?.[file] || (unit.file_tree === 1 && !unit.file_tree_removed?.[file])) {
          check(await this.cmd("fileDelete", [path]) === "ok", "Check unfinished public file removal.");
        }
        edits.push(path);
      }
      await forEachInOrder(chunkPaths(retired.filter(file => !file.publicFile)), async (path, done) => {
        await report({ phase: "cleanup", done, total });
        if (Object.hasOwn(draft.files_optional, path)) {
          check(await this.cmd("fileDelete", [path]) === "ok",
            "Cleanup incomplete. Use Publish again in Manage Lockr.");
        }
      });
      await report({ phase: "signing" });
      await this.writeCatalog(clean);
      await this.sign(clean, false, edits);
      if (publish) return this.publish(report);
    }

    #preparePublicUpload(entry, details, options) {
      check(!options.groups?.length && !options.people?.length && !Object.hasOwn(options, "exclude"),
        "Only encrypted files can have private grants.");
      if (options.folder != null) {
        this.publicFolders().path(options.folder);
        entry.folder = options.folder;
      }
      Object.assign(entry, details);
    }

    #uploadPolicy(id, recipients, options) {
      check(this.seed && this.activeAuthor === this.profile?.author && Array.isArray(recipients),
        "Unlock your key and check the selected readers.");
      const people = recipients.map(contact => {
        check(this.contacts.includes(contact), "Unknown recipient. Refresh before sharing.");
        return contact.author;
      });
      const rule = { id, folder: options.folder ?? null, groups: structuredClone(options.groups ?? []), people };
      if (Object.hasOwn(options, "exclude")) rule.exclude = structuredClone(options.exclude);
      const next = this.policy();
      next.files.push(rule);
      const policy = acl.validate(acl.pin(next, recipients), this.activeAuthor);
      // Use the same validated snapshot for key wrapping and the owner's saved rule.
      return { policy, rule: policy.files.at(-1) };
    }

    async uploadPublic(catalog, entry, file, progress) {
      validateCatalog(catalog, this.address);
      entry.layout = 3;
      const target = objects.paths(catalog, this.publicFolders()).get(entry.id);
      await objects.checkPublic(this.cmd, [target], this.catalog, this.publicFolders());
      await objects.prepare(this.cmd, this.address, [target]);
      const parts = [];
      try {
        await forEachInOrder(fileChunks(file), async (buffer, index) => {
          const path = "data/staging/" + entry.id + "/" + index + ".bin";
          check(await this.cmd("fileWrite", [path, encode(new Uint8Array(buffer))]) === "ok", "File write failed.");
          parts.push(path);
          progress(parts.length, chunks(file.size));
        });
        entry.sha512 = await objects.join(this.cmd, target, parts, file.size);
      } finally {
        for (const path of parts) await this.cmd("fileDelete", [path]).catch(() => {});
      }
      try {
        await this.writeCatalog(catalog);
      } catch (error) {
        await this.cmd("fileDelete", [target]).catch(() => {});
        throw error;
      }
      return this.sign(catalog, true, [target]);
    }

    async #supportsUpload() {
      // Older nodes can still upload files in the historical layout. Never
      // retry a failed resumable transfer through that non-resumable path.
      try {
        return (await this.cmd("serverInfo"))?.file_upload === true;
      } catch (error) {
        if (/unknown|unsupported|unexpected command/i.test(error.message)) return false;
        throw error;
      }
    }

    #uploadDraft(entry, file, options, access) {
      // Keep upload locators separate from stable public links. Changing an
      // inherited grant, verified reader key or directory revision creates an
      // independent draft and cannot silently reuse another file's key.
      const rule = access?.rule;
      const sorted = items => items ? [...items].sort(shares.compareEncoded) : [];
      const upload = cipher.uploadId([
        this.address, this.signer, cipher.digest(this.raw), file.name, file.size, media(file.type, file.name),
        options.folder, sorted(rule?.people), sorted(rule?.groups), sorted(rule?.exclude?.people),
        sorted(rule?.exclude?.groups), access?.readers
      ], access?.seed);
      if (entry.envelope || !this.indexed || !objects.supportsName(file.name)) {
        entry.layout = 4;
        entry.object = upload;
      } else {
        entry.layout = 3;
      }
      const scope = JSON.stringify(["upload-envelope", upload]);
      const metadata = access ? JSON.stringify(cipher.sealAccess(access.seed, scope, entry.envelope)) : "{}";
      return { upload, scope, metadata, raw: this.raw };
    }

    #resumeKey(draft, saved, entry, catalog, access) {
      const { seed, rule, policy, readers, details } = access;
      const envelope = cipher.openAccess(seed, draft.scope, JSON.parse(saved));
      cipher.validateEnvelope(envelope);
      check(envelope.hub === this.address && envelope.size === entry.size && envelope.author === this.signer &&
        envelope.kind === "file-v2" && (envelope.boxes.length === 1 || envelope.boxes.length === readers.length),
        "Invalid upload envelope.");
      entry.envelope = envelope;
      entry.id = envelope.id;
      rule.id = envelope.id;
      catalog.access = this.sealPolicy(acl.validate(policy, this.activeAuthor));
      const key = cipher.recover(envelope, this.signer, seed);
      try {
        entry.sealed = encode(cipher.encrypt(envelope, key, -1, encoder.encode(JSON.stringify(details))));
        return key;
      } catch (error) {
        key.fill(0);
        throw error;
      }
    }

    // Only the owner box belongs in a checkpoint. The upload ID binds the
    // complete verified reader list. Prior full-width checkpoints also work.
    #transferKey(draft, saved, entry, catalog, access) {
      if (!access) {
        check(saved === draft.metadata, "Invalid public upload session.");
        return null;
      }
      const key = saved === draft.metadata ? access.key : this.#resumeKey(draft, saved, entry, catalog, access);
      try {
        if (entry.envelope.boxes.length < access.readers.length) {
          entry.envelope = cipher.rewrap(entry.envelope, key, access.readers);
        }
        return key;
      } catch (error) {
        key.fill(0);
        throw error;
      }
    }

    async #transferFile(transfer, file, progress, entry, key, active) {
      const total = chunks(file.size);
      await forEachInOrder(fileChunks(file), async (buffer, index) => {
        active();
        const plain = new Uint8Array(buffer);
        const resume = transfer.resuming;
        try {
          check(plain.length === Math.min(CHUNK, file.size - index * CHUNK), "Incomplete source file.");
          if (resume) {
            const stored = await transfer.read(plain.length + (key ? cipher.OVERHEAD : 0));
            active();
            const prior = key ? cipher.decrypt(entry.envelope, key, index, stored) : stored;
            try {
              check(plain.every((byte, i) => byte === prior[i]),
                "The selected file differs from this upload. Select the original or start over.");
            } finally { prior.fill(0); }
          } else {
            await transfer.append(key ? cipher.encrypt(entry.envelope, key, index, plain) : plain);
          }
        } finally { plain.fill(0); }
        await progress(index + 1, total, resume ? "checking" : "uploading");
        active();
      });
    }

    async #discardThumbnail(path) {
      if (!path) return;
      const status = await this.cmd("fileDelete", [path]).catch(() => null);
      check(status === "ok", "A thumbnail draft remains. Check your Lockr before signing.");
    }

    async #uploadThumbnail(entry, details, key, jpeg, edits) {
      if (!/^(image|video)\//.test(details.type)) return;
      let path;
      try {
        const item = await pictures.stage(this, jpeg, entry.envelope, key);
        path = pictures.path(item);
        Object.assign(entry, thumbnailFields(entry, details, key, item));
        edits.push(path);
      } catch (error) {
        pictures.checkFailure(error);
        // The user can add a thumbnail later. Keep the verified original
        // and let the upload UI report that the optional image is absent.
        await this.#discardThumbnail(path);
      }
    }

    #entrySession(entry) {
      const { catalog, seed } = this;
      const attempt = this.#unlockAttempt;
      check(catalog?.files.includes(entry), "This listing changed. Reopen the file.");
      return () => {
        check(catalog === this.catalog, "This listing changed. Reopen the file.");
        check(attempt === this.#unlockAttempt && seed === this.seed, changedIdentity);
      };
    }

    #creatorFile(entry) {
      check(isObject(entry), "Choose a file with a signed revision.");
      if (!entry.envelope) return entry;
      const { name, type, creator } = this.details(entry);
      return { ...entry, name, type, creator };
    }

    async verifyCreator(entry) {
      const active = this.#entrySession(entry);
      const creator = await identities.verifyCreator(this.cmd, this.address, this.#creatorFile(entry));
      await objects.open(this.cmd, objects.path(this.publicFolders(), entry), entry);
      const current = this.own ? await this.readCatalog() === this.raw :
        JSON.stringify(await this.#currentFile(entry.id)) === JSON.stringify(entry);
      check(current, "Reopen the current version of this file.");
      active();
      return creator;
    }

    async #saleTransaction(params) {
      const result = await this.cmd("wrapperPurchase", params);
      check(matches(/^0x[0-9a-fA-F]{64}$/, result?.hash),
        "No transaction receipt. Check your wallet before retrying.");
      return result;
    }

    // Only a direct, currently owned Lockr can hand an exact file key to
    // EpixNet. The guest receives neither the owner's seed nor the file key.
    async createOffer(entry, { price, single, payout }) {
      this.requireClean();
      check(this.own && entry.envelope && isObject(entry), "Choose an encrypted file you own.");
      const active = this.#entrySession(entry);
      await this.owner();
      const file = this.#creatorFile(entry);
      const proof = file.creator;
      check(proof?.v === 2, "Sign this file as creator before selling access.");
      if (proof.kind === "xid") {
        check(proof.xid === this.xid && proof.author === this.signer, "Use the linked xID that signed this file.");
      }
      await this.verifyCreator(entry);
      active();
      const approval = await this.cmd("evxRequest", {});
      check(approval?.granted === true && approval.mode === "enable", "Allow automatic delivery before creating a sale.");
      await this.checkSelection();
      await this.owner();
      await this.verifyCreator(entry);
      active();
      const subject = identities.creatorSubject(this.address, file);
      const key = this.fileKey(entry);
      try {
        return await this.#saleTransaction({ action: "create", subject, proof, digest: entry.sha512,
          secret: encode(key), price, payout, single });
      } finally { key.fill(0); }
    }

    #saleSessions = new WeakMap();

    async saleInfo(entry) {
      const active = this.#entrySession(entry);
      check(entry.envelope && isObject(entry), "Only encrypted files support sales.");
      const reader = this.#directoryReader();
      const query = { item: entry.id };
      if (!this.own) {
        check(reader, "Unlock your linked xID to check purchases.");
        query.recipient = reader.directoryKey.encryption_key;
      }
      const offer = await this.cmd("purchaseInfo", query);
      if (!offer) return null;
      const current = () => {
        active();
        check(reader === this.#directoryReader(), changedIdentity);
      };
      // Owners must be able to close a stale offer after a file replacement.
      sales.validate(offer);
      let creator;
      if (!this.own) {
        creator = await sales.verify(this.cmd, this.address, entry, offer);
        check(typeof offer.paid === "boolean");
      }
      current();
      const result = Object.freeze({ ...offer, creator });
      this.#saleSessions.set(result, { entry, current });
      return result;
    }

    async #checkOffer(entry, offer) {
      const session = this.#saleSessions.get(offer);
      check(session?.entry === entry, "Reopen the sale on this file.");
      session.current();
      await this.checkSelection();
      session.current();
      return session.current;
    }

    async closeOffer(entry, offer) {
      check(this.own && !offer.closed, "This sale is closed.");
      await this.owner();
      await this.#checkOffer(entry, offer);
      return this.#saleTransaction({ action: "close", item: entry.id, id: offer.id });
    }

    async buy(entry, offer) {
      check(!this.own && !offer.closed && !offer.paid, "This sale is closed or already paid.");
      const current = await this.#checkOffer(entry, offer);
      check(JSON.stringify(await this.#currentFile(entry.id)) === JSON.stringify(entry),
        "Reopen the current version of this file.");
      await objects.open(this.cmd, objects.path(this.publicFolders(), entry), entry);
      await sales.verify(this.cmd, this.address, entry, offer);
      current();
      return this.#saleTransaction({ action: "buy", item: entry.id, id: offer.id,
        recipient: this.directoryKey.encryption_key });
    }

    async redeem(entry, offer) {
      check(!this.own && offer.paid && offer.delivery, "Waiting for access.");
      const current = await this.#checkOffer(entry, offer);
      const reader = this.#directoryReader();
      const [value] = await reader.open([offer.delivery]);
      check(typeof value === "string" && value.length === 44, "Delivery belongs to another key.");
      const key = decode(value);
      try {
        check(key.length === 32);
        const details = this.metadata(entry, key);
        const file = { ...entry, name: details.name, type: details.type };
        const subject = identities.creatorSubject(this.address, file);
        check(subject.revision === offer.subject.revision, "The delivered file does not match this purchase.");
        await sales.verify(this.cmd, this.address, entry, offer);
        current();
        const digest = cipher.digest(JSON.stringify(entry.envelope));
        const grant = key.slice();
        reader.paid.add(grant);
        reader.files.set(entry.envelope, { digest, key: grant });
        return details;
      } finally { key.fill(0); }
    }

    #withCreator(entry, creator) {
      const key = this.fileKey(entry);
      try {
        const next = entry.envelope ? this.metadata(entry, key) : { ...entry };
        if (creator) next.creator = creator;
        else delete next.creator;
        return entry.envelope ? thumbnailFields(entry, next, key, next.thumbnail) : next;
      } finally { key?.fill(0); }
    }

    async setCreator(entry, kind) {
      await this.completeCatalog();
      this.requireClean();
      const active = this.#entrySession(entry);
      const site = this.site;
      const guard = async () => {
        const now = await this.owner();
        check(now.auth_address === site.auth_address && selectedXid(now) === this.xid, changedIdentity);
        active();
      };
      await guard();
      const file = this.#creatorFile(entry);
      check(kind === null ? file.creator !== undefined : file.creator === undefined,
        "Reopen the current version of this file.");
      let proof;
      if (kind !== null) {
        const path = objects.path(this.publicFolders(), entry);
        await objects.open(this.cmd, path, entry);
        await guard();
        proof = await identities.signCreator(this.cmd, this.address, site, file, kind);
        await objects.open(this.cmd, path, entry);
      }
      active();
      const catalog = { ...this.catalog, files: [...this.catalog.files] };
      catalog.files[catalog.files.indexOf(entry)] = this.#withCreator(entry, proof);
      await this.writeCatalog(catalog, guard);
      return this.sign(catalog);
    }

    async setPlayback(entry, tracks) {
      await this.completeCatalog();
      this.requireClean();
      const active = this.#entrySession(entry);
      await this.owner();
      active();
      const updated = await playback.prepare(this, entry, tracks, active);
      active();
      const catalog = { ...this.catalog, files: [...this.catalog.files] };
      catalog.files[catalog.files.indexOf(entry)] = updated;
      await this.writeCatalog(catalog, active);
      return this.sign(catalog);
    }

    async readThumbnail(entry) {
      const active = this.#entrySession(entry);
      if (this.#guestEntry) {
        check(entry === this.#guestEntry && this.#guestKey, "Unlock this file with its password.");
      }
      const key = this.#guestEntry ? this.#guestKey.slice() : this.fileKey(entry);
      try {
        const { thumbnail } = this.metadata(entry, key);
        check(thumbnail, "This file has no thumbnail.");
        return await pictures.read(this.cmd, thumbnail, entry.envelope, key, active);
      } finally { key?.fill(0); }
    }

    async setThumbnail(entry, jpeg) {
      await this.completeCatalog();
      this.requireClean();
      const active = this.#entrySession(entry);
      await this.owner();
      if (entry.envelope) await this.checkSelection();
      if (jpeg !== null) check(await this.#supportsUpload(), "Update EpixNet to add a thumbnail.");
      active();
      const key = this.fileKey(entry);
      const catalog = { ...this.catalog, files: [...this.catalog.files] };
      let item;
      try {
        const details = this.metadata(entry, key);
        check(jpeg === null ? details.thumbnail : /^(image|video)\//.test(details.type), "Select an image or video.");
        if (details.thumbnail) catalog.retired = [pictures.retired(details.thumbnail)];
        if (jpeg !== null) item = await pictures.stage(this, jpeg, entry.envelope, key);
        catalog.files[catalog.files.indexOf(entry)] = thumbnailFields(entry, details, key, item);
        if (entry.envelope) await this.checkSelection();
        active();
        await this.writeCatalog(catalog, active);
      } catch (error) {
        await this.#discardThumbnail(item && pictures.path(item));
        throw error;
      } finally { key?.fill(0); }
      return this.sign(catalog, true, item ? [pictures.path(item)] : []);
    }

    #uploadSigner(kind) {
      if (kind === undefined) return null;
      check(kind === "wallet" || kind === "xid", "Choose a signing method.");
      if (kind === "xid") check(this.usingXid, "Select a linked xID first.");
      return { kind, site: this.site };
    }

    async #checkUploadOwner(creator) {
      const current = await this.owner();
      if (!creator) return;
      const { site } = creator;
      check(current.auth_address === site.auth_address && selectedXid(current) === selectedXid(site),
        changedIdentity);
    }

    async #signUpload(creator, entry, sha512, access, key) {
      const details = access?.details || entry;
      const file = { ...entry, sha512, name: details.name, type: details.type };
      let proof;
      try {
        proof = await identities.signCreator(this.cmd, this.address, creator.site, file, creator.kind);
      } catch (error) {
        const timedOut = error.message?.startsWith("Signing timed out");
        if (!timedOut && error.message !== "cancelled") throw error;
        const reason = timedOut ? "Signing timed out." : "Signing cancelled.";
        throw new Error(reason + " This file wasn't published. Retry the upload or choose another signing option.");
      }
      // The thumbnail step also uses these details. Keep the proof inside
      // the encrypted metadata whether thumbnail creation succeeds or fails.
      details.creator = proof;
      if (access) entry.sealed = thumbnailFields(entry, details, key).sealed;
    }

    async #uploadObject(catalog, entry, file, progress, options, access, creator) {
      const draft = this.#uploadDraft(entry, file, options, access);
      const active = () => {
        options.signal?.throwIfAborted();
        check(this.raw === draft.raw, "This Lockr changed. Refresh before retrying.");
        if (access) check(this.seed === access.seed && this.activeAuthor === this.signer, changedIdentity);
      };
      active();
      const target = objects.paths(catalog, this.publicFolders()).get(entry.id);
      await objects.checkPublic(this.cmd, [target], this.catalog, this.publicFolders(), target);
      await objects.prepare(this.cmd, this.address, [target]);
      const edits = [target];
      const transfer = new objects.Transfer(this.cmd, target, draft.upload, objects.storedSize(entry));
      let key;
      try {
        active();
        const saved = await transfer.begin(draft.metadata, options.restart === true);
        active();
        key = this.#transferKey(draft, saved, entry, catalog, access);
        await this.#transferFile(transfer, file, progress, entry, key, active);
        const total = chunks(file.size);
        entry.sha512 = await transfer.finish(async digest => {
          if (creator) {
            await progress(total, total, "signing");
            active();
            await this.#signUpload(creator, entry, digest, access, key);
            active();
          }
          await progress(total, total, "finishing");
          active();
          await this.#checkUploadOwner(creator);
          if (access) {
            const { policy, rule } = access;
            this.recipients(policy, rule, await this.freshContacts(policy));
          }
          check(await this.readCatalog() === draft.raw, "This Lockr changed. Refresh before retrying.");
          active();
        });
        if (options.thumbnail) {
          active();
          await this.#uploadThumbnail(entry, access?.details || entry, key, options.thumbnail, edits);
        }
      } finally {
        key?.fill(0);
        transfer.close();
      }
      // Keep the completed session until the catalog commits. An interrupted
      // final reply can be retried without sending any payload again.
      try {
        active();
        await this.writeCatalog(catalog, async () => {
          if (creator) await this.#checkUploadOwner(creator);
          active();
        });
      } catch (error) {
        await this.#discardThumbnail(edits[1]);
        throw error;
      }
      const result = await this.sign(catalog, true, edits);
      await transfer.cancel().catch(() => {});
      return result;
    }

    #importDraft(selected) {
      const removing = new Set(selected.filter(change => change.entry).map(change => change.entry.id));
      const existing = this.catalog.files.filter(entry => !removing.has(entry.id));
      const incoming = selected.filter(change => change.row);
      const retired = [];
      const catalog = { ...this.catalog, files: existing };
      for (const { entry } of selected) {
        if (!entry) continue;
        const thumb = thumbnailOf(entry);
        if (thumb) retired.push(pictures.retired(thumb));
        if (entry.envelope) {
          check(entry.layout === 4);
          retired.push({ id: entry.object ?? entry.id, count: 1, publicFile: objects.path(null, entry) });
        }
      }
      if (retired.length) catalog.retired = retired;
      return { catalog, incoming, removing };
    }

    async #confirmMissing(folder, selected) {
      for (const item of selected) {
        if (item.row) continue;
        const inner_path = folder.path + "/" + item.name;
        check(await this.cmd("fileDelete", { inner_path, only_if_missing: true }) === "ok",
          "Check the missing file before signing.");
      }
    }

    // Explorer changes form a single reviewed folder update. Keep the public
    // payloads in place. Private inputs never enter the Xite unencrypted.
    async importFolder(plan, report, removeMissing = false) {
      const { folder, changes, verify } = plan;
      this.requireClean();
      check(this.store && folder.lockr === this && changes.length, "Reopen this folder.");
      await this.owner();
      await verify();
      const inbox = folder.encrypted ? changes.filter(change => change.row) : [];
      const selected = changes.filter(change => change.kind !== "Retry" && (change.row || removeMissing));
      if (!selected.length && inbox.length) return this.#publishInbox(folder, inbox, report);
      check(selected.length, "Select changes to publish.");
      const { catalog, incoming, removing } = this.#importDraft(selected);
      const staged = [];
      const edits = folder.encrypted ? [] : selected.map(change => folder.path + "/" + change.name);
      try {
        if (folder.encrypted) {
          await this.#importPrivate({ folder, incoming, removing, catalog, edits, staged, report });
        } else {
          await this.#importPublic(folder, incoming, catalog, report);
          await verify();
          await objects.prepare(this.cmd, this.address, edits);
        }
        await report(incoming.length, incoming.length, "finishing");
        await this.writeCatalog(catalog, verify);
      } catch (error) {
        // Roll back only new ciphertext objects. Never delete an Explorer input.
        for (const path of staged) await this.cmd("fileDelete", [path]).catch(() => null);
        throw error;
      }
      if (!folder.encrypted) await this.#confirmMissing(folder, selected);
      if (!inbox.length) return this.sign(catalog, true, edits);
      await this.sign(catalog, false, edits);
      if (this.catalog.retired) await this.finishCleanup(skipReport, false);
      return this.#publishInbox(folder, inbox, report);
    }

    // Verify what the owner can actually recover from the signed, locally
    // installed object. The upload key is already gone. Never fetch a remote
    // copy or retain a whole decrypted file in memory for this check.
    async #checkInboxCopy(entry, source, active, report) {
      const key = this.fileKey(entry);
      const digest = cipher.fileDigest();
      const total = chunks(entry.size);
      try {
        check(this.metadata(entry, key).name === source.name, "The encrypted filename changed.");
        for (let index = 0; index < total; index++) {
          active();
          const bytes = await this.readChunk(entry, index, undefined, active, null, true);
          const plain = cipher.decrypt(entry.envelope, key, index, bytes);
          try {
            check(plain.length === Math.min(CHUNK, entry.size - index * CHUNK));
            digest.update(plain);
          } finally { plain.fill(0); }
          await report(index + 1, total, "verifying", source.name);
        }
        return digest.finish();
      } finally {
        key?.fill(0);
        digest.destroy();
      }
    }

    async #publishInbox(folder, changes, report) {
      const catalog = this.catalog;
      const active = () => check(catalog === this.catalog && this.seed === folder.seed && this.own, changedIdentity);
      active();
      const entries = new Map(catalog.files.map(file => [file.id, file]));
      const rules = new Map(this.policy().files.filter(rule => rule.folder === folder.folder && rule.source?.consume)
        .map(rule => [rule.source.name, rule]));
      const request = { inner_path: folder.path, source: "inbox" };
      const verified = [];
      for (const { source, row } of changes) {
        const { name, revision, directory } = source;
        const rule = rules.get(name);
        const entry = entries.get(rule?.id);
        check(rule && rule.source.directory === directory && rule.source.revision === revision &&
          entry?.envelope && entry.layout === 4 && entry.size === row.size, "Check this import again.");
        const sha512 = await this.#checkInboxCopy(entry, source, active, report);
        const file = { ...request, name, revision };
        const original = await this.cmd("fileImport", { ...file, action: "hash" });
        check(sha512 === original?.sha512, "The decrypted copy differs from the original. The original was kept.");
        verified.push({ ...file, action: "consume", directory_id: directory, sha512,
          stored_path: objects.path(null, entry), stored_sha512: entry.sha512 });
      }

      await this.owner();
      const snapshot = { captureRoot: true };
      check(this.raw === await this.readCatalog(snapshot), "This Lockr changed. Review the folder again.");
      active();
      await report(0, 1, "publishing");
      this.#inboxPublication = null;
      const receipt = await this.cmd("sitePublish", {
        inner_path: "content.json", sign: false, publish_receipt: true
      }).catch(() => null);
      active();
      const job = { active, verified, sha512: snapshot.rootHash, path: folder.path };
      if (receipt?.queued === true && receipt.published === false &&
          receipt.peers === 0 && receipt.sha512 === job.sha512) {
        // The node owns the retry. Keep cleanup authority in this unlocked
        // session only. No timers hold the upload key or plaintext bytes.
        this.#inboxPublication = job;
        return "Originals kept. EpixNet will publish automatically when a peer is available.";
      }
      return this.#consumeInbox(job, receipt, report);
    }

    get waitingInbox() { return this.#inboxPublication?.path; }

    async checkInboxPublication() {
      const job = this.#inboxPublication;
      if (!job || job.checking) return;
      job.checking = true;
      try {
        job.active();
        const receipt = await this.cmd("sitePublishStatus", {
          inner_path: "content.json", sha512: job.sha512
        });
        if (this.#inboxPublication !== job) return;
        if (receipt?.queued === true && receipt.published === false && receipt.sha512 === job.sha512) return;
        await this.owner();
        job.active();
        if (this.#inboxPublication !== job) return;
        const message = await this.#consumeInbox(job, receipt, skipReport);
        if (this.#inboxPublication === job) this.#inboxPublication = null;
        return message;
      } catch {
        if (this.#inboxPublication === job) {
          this.#inboxPublication = null;
          throw new Error("Check the inbox for remaining originals and review them again.");
        }
      } finally {
        job.checking = false;
      }
    }

    async #consumeInbox(job, receipt, report) {
      const { active, verified, sha512 } = job;
      // Older nodes return "ok" even if no peer accepted the update.
      if (receipt?.published !== true || !Number.isSafeInteger(receipt.peers) ||
        receipt.peers < 1 || receipt.sha512 !== sha512) {
        throw new Error("Publication unconfirmed. Originals kept. Choose Review changes to retry.");
      }

      let kept = 0;
      for (const [i, file] of verified.entries()) {
        await report(i, verified.length, "consuming", file.name);
        active();
        // The node checks its own publication receipt and rechecks both
        // files. A new copy at the same name must survive this request.
        const reply = await this.cmd("fileImport", file).catch(() => null);
        if (reply?.consumed !== true) kept++;
      }
      if (kept) throw new Error("Published. Check the inbox for remaining originals and review them again.");
      return "Published and verified. Plaintext originals removed from the inbox.";
    }

    async #importPublic(folder, incoming, catalog, report) {
      const added = [];
      for (const { entry, row } of incoming) {
        await report(added.length, incoming.length, "files", row.name);
        const sha512 = await folder.hash(row);
        added.push({
          id: entry?.id ?? acl.id(), created: Date.now(), ...metadata(row),
          folder: folder.folder, size: row.size, layout: 3, sha512
        });
      }
      catalog.files = [...added, ...catalog.files];
      validateCatalog(catalog, this.address);
    }

    async #importPrivate({ folder, incoming, removing, catalog, edits, staged, report }) {
      const policy = this.policy();
      const byId = new Map(policy.files.map(rule => [rule.id, rule]));
      const rules = incoming.map(({ entry, source }) => {
        const previous = entry ? byId.get(entry.id) : null;
        // A replacement keeps its file-specific restrictions. New files
        // inherit exactly the same folder grants as a normal private upload.
        if (entry) check(previous?.folder === folder.folder && previous.source?.directory === source.directory);
        const base = previous || { id: acl.id(), folder: folder.folder, groups: [], people: [] };
        return { ...base, source };
      });
      policy.files = [...policy.files.filter(rule => !removing.has(rule.id)), ...rules];
      const next = acl.validate(acl.pin(policy, []), this.activeAuthor);
      catalog.access = this.sealPolicy(next);
      const view = acl.resolve(next);
      const fresh = await this.freshContacts(next);
      const entries = rules.map((rule, index) => ({
        id: rule.id, size: incoming[index].row.size, created: Date.now(), layout: 4, object: acl.id()
      }));
      for (const entry of entries) edits.push(objects.path(null, entry));
      await objects.prepare(this.cmd, this.address, edits);
      for (const [i, entry] of entries.entries()) {
        const file = folder.file(incoming[i].row);
        const rule = rules[i];
        const readers = this.recipients(next, rule, fresh, view);
        const details = { ...metadata(file), path: view.path(rule.folder) };
        const caption = file.name + " · " + (i + 1) + " of " + entries.length;
        const progress = (done, total) => report(done, total, "encrypting", caption);
        const transfer = new objects.Transfer(this.cmd, edits[i], entry.object, file.size + chunks(file.size) * cipher.OVERHEAD);
        const { key, envelope } = cipher.sealV2({
          hub: this.address, id: entry.id, size: entry.size, author: this.activeAuthor
        }, readers);
        try {
          entry.envelope = envelope;
          entry.sealed = encode(cipher.encrypt(envelope, key, -1, encoder.encode(JSON.stringify(details))));
          await transfer.begin("{}");
          await this.#transferFile(transfer, file, progress, entry, key, () => folder.active());
          entry.sha512 = await transfer.finish();
          staged.push(edits[i]);
        } finally {
          key.fill(0);
          transfer.close();
          await transfer.cancel().catch(() => {});
        }
      }
      catalog.files = [...entries, ...catalog.files];
      const verified = await this.freshContacts(next);
      for (const rule of rules) this.recipients(next, rule, verified, view);
    }


    async #checkUpload(file, recipients, options) {
      this.requireClean();
      const creator = this.#uploadSigner(options.creator);
      await this.#checkUploadOwner(creator);
      check(!this.store || options.folder, "Choose a folder before uploading.");
      check(Number.isSafeInteger(file?.size) && file.size > 0, "Choose a nonempty file.");
      options.signal?.throwIfAborted();
      const resumable = await this.#supportsUpload();
      if (!resumable) check(!creator && chunks(file.size) <= LEGACY_PARTS, upgrade);
      const snapshot = {};
      check(await this.readCatalog(snapshot) === this.raw, "This Lockr changed. Refresh before uploading.");
      // The older uploader exposes only passive formats under their real names.
      // New nodes keep unsupported extensions inside opaque binary objects.
      const named = this.indexed && recipients === null && objects.supportsName(file.name);
      if (this.indexed && recipients === null) check(objects.validName(file.name), "Choose a portable file name.");
      if (!named && !resumable) this.checkManifest(snapshot, chunks(file.size));
      return { resumable, named, creator };
    }

    async upload(file, recipients, progress, options = {}) {
      await this.completeCatalog();
      const { resumable, named, creator } = await this.#checkUpload(file, recipients, options);
      const id = acl.id();
      const entry = { id, created: Date.now(), size: file.size };
      const details = metadata(file);
      let key, access, written = 0;
      const catalog = { ...this.catalog, files: [entry, ...this.catalog.files] };
      try {
        // null is the only public mode. An empty array is private to the sender.
        if (recipients === null) {
          this.#preparePublicUpload(entry, details, options);
        } else {
          const { policy, rule } = this.#uploadPolicy(id, recipients, options);
          const readers = this.recipients(policy, rule, await this.freshContacts(policy));
          catalog.access = this.sealPolicy(policy);
          if (rule.folder) details.path = acl.path(policy, rule.folder);
          // Keep resumable metadata below the node's 512 KiB limit. V2
          // allows adding the readers without changing any encrypted bytes.
          const header = { hub: this.address, id, size: entry.size, author: this.activeAuthor };
          const sealed = cipher.sealV2(header, resumable ? [readers[0]] : readers);
          key = sealed.key;
          access = { policy, rule, readers, details, seed: this.seed, key };
          entry.envelope = sealed.envelope;
          entry.sealed = encode(cipher.encrypt(entry.envelope, key, -1, encoder.encode(JSON.stringify(details))));
        }
        if (resumable) return await this.#uploadObject(catalog, entry, file, progress, options, access, creator);
        if (named) return await this.uploadPublic(catalog, entry, file, progress);
        if (this.store) validateCatalog(catalog, this.address);
        else parseCatalog(JSON.stringify(catalog), this.address);
        await forEachInOrder(fileChunks(file), async (buffer, index) => {
          const bytes = new Uint8Array(buffer);
          const data = entry.envelope ? cipher.encrypt(entry.envelope, key, index, bytes) : bytes;
          check(await this.cmd("fileWrite", [chunkPath(id, index), encode(data)]) === "ok", "File write failed.");
          progress(++written, chunks(file.size));
        });
        await this.writeCatalog(catalog);
      } catch (error) {
        await forEachInOrder(chunkPaths([{ id, count: written }]), path =>
          this.cmd("fileDelete", [path]).catch(() => {}));
        throw error;
      } finally {
        key?.fill(0);
      }
      // Once the catalog refers to the chunks, a failed signature must leave
      // them together so the owner can inspect and retry the draft.
      return this.sign(catalog);
    }

    // Open each opaque envelope once while scanning a page. A negative result
    // is also cached. Owner boxes always use the Lockr-specific local seed.
    async prepareKeys(entries) {
      const reader = this.#directoryReader();
      if (!reader) return;
      const pending = new Map();
      for (const { envelope } of entries) {
        if (!envelope || envelope.author === reader.signer) continue;
        check(envelope.hub === reader.address);
        const digest = cipher.digest(JSON.stringify(envelope));
        if (reader.files.get(envelope)?.digest !== digest) pending.set(envelope, digest);
      }
      if (!pending.size) return;
      const envelopes = [...pending.keys()];
      const keys = await cipher.openDirectoryKeys(envelopes, reader.open);
      check(reader === this.#directoryReader(), changedIdentity);
      envelopes.forEach((envelope, i) => {
        reader.files.set(envelope, { digest: pending.get(envelope), key: keys[i] });
      });
    }

    fileKey(entry) {
      const { envelope } = entry;
      if (!envelope) return null;
      check(this.seed && this.activeAuthor === this.profile?.author, "Unlock your key on this Lockr first.");
      const reader = this.#directoryReader();
      if (!reader || envelope.author === reader.signer) return cipher.recover(envelope, this.activeAuthor, this.seed);
      const prepared = reader.files.get(envelope);
      check(prepared?.key && prepared.digest === cipher.digest(JSON.stringify(envelope)),
        "This file is not shared with this key, or the envelope is damaged.");
      return prepared.key.slice();
    }

    metadata(entry, key) {
      if (!entry.envelope) {
        const details = metadata(entry);
        if (entry.thumbnail) details.thumbnail = pictures.descriptor(entry.thumbnail, false);
        if (entry.folder) details.path = this.publicFolders().path(entry.folder);
        return details;
      }
      const raw = JSON.parse(decoder.decode(cipher.decrypt(entry.envelope, key, -1, decode(entry.sealed))));
      const details = metadata(raw);
      if (Object.hasOwn(raw, "creator")) details.creator = raw.creator;
      if (raw.thumbnail && entry.auxiliary) {
        details.thumbnail = pictures.descriptor(raw.thumbnail, true);
        check(details.thumbnail.id === entry.auxiliary);
      }
      if (raw.path) {
        check(Array.isArray(raw.path) && raw.path.length <= 8 &&
          raw.path.every(item => matches(fileId, item?.id) && validLabel(item.name, 60)));
        details.path = raw.path;
      }
      return details;
    }

    details(entry) {
      const key = this.fileKey(entry);
      try {
        return this.metadata(entry, key);
      } finally {
        key?.fill(0);
      }
    }

    async openPublic(entry, transfer) {
      const path = objects.path(this.publicFolders(), entry);
      if (!this.#openedPages.has(entry)) {
        const pending = objects.open(this.cmd, path, entry);
        this.#openedPages.set(entry, pending);
        pending.catch(() => this.#openedPages.delete(entry));
      }
      const downloaded = await this.#openedPages.get(entry);
      if (downloaded && transfer && !transfer.complete) transfer.verified(0);
      return path;
    }

    async peerReports(entry) {
      check(isObject(entry));
      const stored = objects.storedSize(entry);
      // Looking at diagnostics must not fetch a page or start playback.
      const inner_path = objects.path(this.publicFolders(), entry);
      const stats = await this.cmd("fileTransferStats", { inner_path });
      if (!Array.isArray(stats?.peers)) return [];
      return stats.peers.map(({ peer, availability }) => {
        const { size, have, map, age } = availability || {};
        const known = size === stored && Number.isSafeInteger(have) && have >= 0 && have <= size &&
          Number.isSafeInteger(age) && age >= 0 && age < 90 && typeof map === "string" && /^[hp.]{1,100}$/.test(map);
        return { peer, coverage: known ? { have, map, age, percent: Math.floor(100 * have / size) } : null };
      });
    }

    async publicRange(entry, offset, length, active, transfer, localOnly) {
      const inner_path = localOnly ? objects.path(null, entry) : await this.openPublic(entry, transfer);
      await active();
      transfer?.begin(0, offset);
      const mode = localOnly ? { local_only: true } : { mirror: true };
      const raw = await this.cmd("fileReadRange", { inner_path, offset, length, sha512: entry.sha512, ...mode });
      await active();
      check(typeof raw === "string", "File range unavailable.");
      const bytes = decode(raw);
      check(bytes.length === length, "Incomplete public file range.");
      return bytes;
    }

    async readChunk(entry, index, declarations, active = () => Promise.resolve(), transfer = null, localOnly = false) {
      check(Number.isSafeInteger(index) && index >= 0 && index < chunks(entry.size));
      const length = Math.min(CHUNK, entry.size - index * CHUNK);
      if (isObject(entry)) {
        const overhead = entry.envelope ? cipher.OVERHEAD : 0;
        const offset = index * (CHUNK + overhead);
        const stored = length + overhead;
        // Keep each verified node request within its 1 MiB window, even
        // when a full encrypted record includes an extra nonce and tag.
        if (stored <= CHUNK) return this.publicRange(entry, offset, stored, active, transfer, localOnly);
        const frame = new Uint8Array(stored);
        frame.set(await this.publicRange(entry, offset, CHUNK, active, transfer, localOnly));
        frame.set(await this.publicRange(entry, offset + CHUNK, stored - CHUNK, active, transfer, localOnly), CHUNK);
        return frame;
      }
      const inner_path = chunkPath(entry.object ?? entry.id, index);
      const limit = length + (entry.envelope ? cipher.OVERHEAD : 0);
      const info = declarations ? declarations[inner_path] : await this.cmd("optionalFileInfo", { inner_path });
      await active();
      check(info?.size === limit && matches(messageId, info.sha512), "Incorrect or missing chunk declaration.");
      const available = await this.cmd("fileNeed", { inner_path });
      await active();
      check(available === "ok", "File unavailable.");
      const raw = await this.cmd("fileGet", { inner_path, format: "base64", required: false });
      await active();
      const data = decode(raw);
      check(data.length === limit && cipher.sha512(data) === info.sha512, "Incomplete or changed chunk.");
      return data;
    }

    // The node reports stored bytes. A sealed single file includes the
    // per-record tags, while older files advertise each numbered part.
    #mediaTransfer(entry, signal, Transfer) {
      const request = (command, params) => this.cmd(command, params);
      if (isObject(entry)) {
        return new Transfer({ size: objects.storedSize(entry), path: objects.path(this.publicFolders(), entry),
          signal, request });
      }
      return new Transfer({ size: entry.size, path: "data/objects/" + (entry.object ?? entry.id) + "/",
        objects: new Array(chunks(entry.size)).fill("."), objectOverhead: entry.envelope ? cipher.OVERHEAD : 0,
        signal, request });
    }

    openReader(entry, Transfer) {
      const { catalog, activeAuthor, directoryKey } = this;
      check(catalog?.files.includes(entry), "This listing changed. Reopen the file.");
      if (this.#retired.has(entry)) throw this.#retired.get(entry);
      if (this.#guestEntry) {
        const key = this.#guestKey;
        check(key && entry === this.#guestEntry, "Unlock this file with its password.");
        return this.#rangeReader(entry, () => this.#guestKey === key, () => key.slice(), Transfer);
      }
      check(!entry.envelope || this.usingXid, "Select a verified xID on this Lockr first.");
      // Authenticate the metadata and reject non-readers before any chunk requests.
      this.details(entry);
      const authorized = () => !entry.envelope || (this.usingXid && this.seed &&
        this.activeAuthor === activeAuthor && this.directoryKey === directoryKey && this.profile?.author === activeAuthor);
      return this.#rangeReader(entry, authorized, () => this.fileKey(entry), Transfer);
    }

    #rangeReader(entry, authorized, keyForChunk, Transfer) {
      const { catalog } = this;
      const { size } = entry;
      const controller = new AbortController();
      const { signal } = controller;
      const cache = new Map();
      const watch = entry.envelope && !this.own
        ? accessWatch(signal, () => this.#checkAccess(entry, signal), reason => {
          if (reason.name !== "NetworkError") this.#retired.set(entry, reason);
          close(reason);
        }) : null;
      const close = reason => {
        this.#watches.delete(watch);
        this.#readers.delete(close);
        for (const bytes of cache.values()) bytes.fill(0);
        cache.clear();
        controller.abort(reason);
      };
      const active = () => {
        if (this.catalog !== catalog || !catalog.files.includes(entry) || !authorized()) close();
        signal.throwIfAborted();
      };
      active();
      const transfer = Transfer && this.#mediaTransfer(entry, signal, Transfer);
      this.#readers.add(close);
      if (watch) {
        this.#watches.add(watch);
        if (this.#updated) watch.update();
      }
      const ready = async (recheck = false) => {
        if (watch) await watch.ready(recheck);
        active();
      };

      const part = async index => {
        await ready();
        let bytes = cache.get(index);
        if (bytes) {
          cache.delete(index);
        } else {
          // The wrapper cannot cancel a command already sent. Reject immediately
          // and check active() after each reply to prevent any follow-up work.
          if (!isObject(entry)) transfer?.begin(index);
          const data = await new Promise((resolve, reject) => {
            const stop = () => reject(signal.reason);
            signal.addEventListener("abort", stop, { once: true });
            this.readChunk(entry, index, undefined, ready, transfer).then(resolve, reject)
              .finally(() => signal.removeEventListener("abort", stop));
          }).catch(async error => {
            // A node can retire a range before the update notification
            // arrives. Check the signed grant once, joining any current check.
            // A still-authorized reader gets the original transfer error.
            await ready(true);
            throw error;
          });
          await ready();
          if (cache.size === 2) {
            const oldest = cache.keys().next().value;
            cache.get(oldest).fill(0);
            cache.delete(oldest);
          }
          const key = keyForChunk();
          try {
            bytes = key ? cipher.decrypt(entry.envelope, key, index, data) : data;
            if (!isObject(entry)) transfer?.verified(index);
          } finally {
            key?.fill(0);
          }
        }
        cache.set(index, bytes);
        return bytes;
      };

      // Serialize overlapping requests. Each caller gets an independent buffer
      // that can be wiped or transferred without affecting cached chunks.
      let pending = Promise.resolve();
      const read = (start, end) => {
        const result = pending.then(async () => {
          await ready();
          check(Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 &&
            start < end && end <= size && end - start <= CHUNK, "Invalid file range.");
          transfer?.queue(start, end);
          if (isObject(entry) && !entry.envelope) return this.publicRange(entry, start, end - start, ready, transfer);
          const index = Math.floor(start / CHUNK);
          const first = await part(index);
          const split = (index + 1) * CHUNK;
          const second = end > split ? await part(index + 1) : null;
          await ready();
          const bytes = new Uint8Array(end - start);
          bytes.set(first.subarray(start % CHUNK, end - index * CHUNK));
          if (second) bytes.set(second.subarray(0, end - split), split - start);
          return bytes;
        });
        pending = result.then(() => {}, () => {});
        if (!transfer) return result;
        return result.then(async bytes => {
          await ready();
          transfer.served(start, end);
          return bytes;
        });
      };
      return { size, read, close, signal, transfer };
    }

    async *readChunks(entry, declarations) {
      for (let index = 0; index < chunks(entry.size); index++) {
        yield this.readChunk(entry, index, declarations);
      }
    }

    async #guestDownload(entry, progress) {
      const reader = this.openReader(entry);
      const parts = [];
      try {
        const { type } = this.metadata(entry, this.#guestKey);
        for (let start = 0; start < entry.size; start += CHUNK) {
          parts.push(await reader.read(start, Math.min(entry.size, start + CHUNK)));
          progress(parts.length, chunks(entry.size));
          reader.signal.throwIfAborted();
        }
        return new Blob(parts, { type });
      } finally {
        reader.close();
        for (const part of parts) part.fill(0);
      }
    }

    async download(entry, progress) {
      if (this.#guestEntry) return this.#guestDownload(entry, progress);
      if (isObject(entry) && !entry.envelope) {
        const inner_path = await this.openPublic(entry);
        check(await this.cmd("fileNeed", { inner_path }) === "ok", "File unavailable.");
      }
      const details = this.details(entry);
      const key = this.fileKey(entry);
      const parts = [];
      try {
        await forEachInOrder(this.readChunks(entry), (data, index) => {
          parts.push(key ? cipher.decrypt(entry.envelope, key, index, data) : data);
          progress(index + 1, chunks(entry.size));
        });
        return new Blob(parts, { type: details.type });
      } finally {
        key?.fill(0);
      }
    }
  }
  return { Library, selectedXid, commentReview, commentsFor, dismiss, parseCatalog, parseLink,
    passwordRequest, contacts, address, fileId, media, COMMENT_ROOM, KEY_ROOM };
})();

if (typeof module !== "undefined") module.exports = Files;
