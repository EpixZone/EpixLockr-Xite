"use strict";

const Files = (() => {
  const CHUNK = 1024 * 1024;
  const MAX_BYTES = 256 * CHUNK;
  // fileWrite carries base64 in a single wrapper request.
  const CATALOG_LIMIT = 8 * CHUNK;
  const MAX_FILES = 4096;
  const MODERATION_LIMIT = 1024;
  const capacityError = "This update exceeds the 8 MiB catalog or 4,096 files. Split the library across Lockrs or reduce sharing.";
  const cipher = typeof FileCrypto !== "undefined" ? FileCrypto : require("./vendor/crypto.js");
  const acl = typeof Access !== "undefined" ? Access : require("./access.js");
  const { validLabel } = acl;
  const sealedLength = bytes => 4 * Math.ceil((bytes + cipher.OVERHEAD) / 3);
  const ACCESS_LIMIT = sealedLength(512 * 1024);
  const METADATA_LIMIT = sealedLength(4096);
  const CATALOG = "data/catalog.json";
  // Keep protocol names stable so earlier keys, backups and signed posts still work.
  const KEY_ROOM = "epix-files/1/x-wing";
  const COMMENT_ROOM = "epix-files/1/comment";
  // Local profile authors and block lists use accounts. Lockr addresses are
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
    wav: "audio/wav", flac: "audio/flac", weba: "audio/webm", aac: "audio/aac", pdf: "application/pdf"
  };
  const mediaTypes = new Set(Object.values(extensions));
  const aliases = new Map([["audio/mp3", "audio/mpeg"], ["audio/x-m4a", "audio/mp4"],
    ["audio/x-wav", "audio/wav"], ["audio/x-flac", "audio/flac"], ["audio/x-aac", "audio/aac"]]);
  function media(type, name = "") {
    // Older catalogs saved unsupported audio and documents as generic bytes.
    if (!type || type === "application/octet-stream") {
      const suffix = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase();
      if (Object.hasOwn(extensions, suffix)) return extensions[suffix];
    }
    return mediaTypes.has(type) ? type : aliases.get(type) || "application/octet-stream";
  }
  const matches = (pattern, value) => typeof value === "string" && pattern.test(value);
  // The node only rejects control characters in a profile name. Hold names
  // from other profiles to the rule for every other label shown here.
  const displayName = value => validLabel(value, 80) ? value : "Unnamed profile";
  function selectedXid(site) {
    const name = site.xid_directory;
    return matches(address, site.auth_address) && validLabel(name, 80) && name.endsWith(".epix") ? name : null;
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
  function encode(bytes) {
    let result = "";
    for (let i = 0; i < bytes.length; i += 8192) {
      result += String.fromCodePoint(...bytes.subarray(i, i + 8192));
    }
    return btoa(result);
  }
  function decode(base64) {
    check(typeof base64 === "string", "Missing file data.");
    return Uint8Array.from(atob(base64), char => char.codePointAt(0));
  }
  function metadata(value) {
    check(validLabel(value?.name, 255) && !/[\\/]/u.test(value.name), "Invalid file name.");
    return { name: value.name, type: media(value.type, value.name) };
  }

  function validateEncryptedEntry(entry, lockrAddress, access) {
    const box = cipher.validateEnvelope(entry.envelope);
    if (box.kind === "file-v2") check(access);
    check(box.hub === lockrAddress && box.id === entry.id && box.size === entry.size && matches(address, box.author));
    check(typeof entry.sealed === "string" && entry.sealed.length <= METADATA_LIMIT);
    check(!Object.hasOwn(entry, "name") && !Object.hasOwn(entry, "type"));
  }

  function registerId(ids, id) {
    check(matches(fileId, id) && !ids.has(id));
    ids.add(id);
  }

  // A file keeps its ID when rotated, but its chunks move to a new object.
  // Never let cleanup target an object that is still in use.
  function validateCatalogFiles(catalog, lockrAddress) {
    const ids = new Set();
    const objects = new Set();
    for (const entry of catalog.files) {
      registerId(ids, entry?.id);
      registerId(objects, entry.object ?? entry.id);
      check(Number.isSafeInteger(entry.size) && entry.size > 0 && entry.size <= MAX_BYTES);
      check(Number.isSafeInteger(entry.created) && entry.created > 0 && entry.created < 8_640_000_000_000_000);
      if (Object.hasOwn(entry, "envelope")) {
        validateEncryptedEntry(entry, lockrAddress, catalog.access);
      } else {
        check(!Object.hasOwn(entry, "sealed"));
        metadata(entry);
      }
    }
    if (!Object.hasOwn(catalog, "retired")) return;
    check(Array.isArray(catalog.retired) && catalog.retired.length <= MAX_FILES);
    for (const item of catalog.retired) {
      registerId(objects, item?.id);
      check(Number.isSafeInteger(item.count) && item.count > 0 && item.count <= chunks(MAX_BYTES));
    }
  }

  // Never accept a path or an active content type from a peer. The signed
  // catalog supplies only IDs, sizes and short display fields.
  function parseCatalog(raw, lockrAddress) {
    check(typeof raw === "string" && encoder.encode(raw).length <= CATALOG_LIMIT, capacityError);
    const catalog = JSON.parse(raw);
    check(catalog?.version === 1 && typeof catalog.comments === "boolean");
    check(Array.isArray(catalog.files) && catalog.files.length <= MAX_FILES, capacityError);
    check(catalog.name === "" || validLabel(catalog.name, 60));
    check(Array.isArray(catalog.links) && catalog.links.length <= 64 &&
      catalog.links.every(item => cipher.isLockrAddress(item?.address) && validLabel(item.name, 60)));
    for (const key of ["approved", "dismissed", "blocked"]) {
      const ids = catalog[key];
      const pattern = key === "blocked" ? address : messageId;
      check(Array.isArray(ids) && ids.length <= MODERATION_LIMIT && ids.every(id => matches(pattern, id)));
    }
    if (Object.hasOwn(catalog, "access")) {
      check(catalog.access?.v === 1 && typeof catalog.access.data === "string" && catalog.access.data.length <= ACCESS_LIMIT);
    }
    validateCatalogFiles(catalog, lockrAddress);
    return catalog;
  }

  function commentsFor(lockr, messages) {
    const { comments, blocked, dismissed, approved, files } = lockr.catalog;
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
      let comment;
      try { comment = JSON.parse(post.text); } catch { continue; }
      if (comment?.hub !== lockr.address || !publicFiles.has(comment.file) || !validLabel(comment.text, 500)) continue;
      const item = { ...post, display_name: accountLabel(post.display_name, lockr.identities?.get(post.author)), digest,
        text: comment.text, file: comment.file };
      if (comments && approved.includes(digest)) visible.push(item);
      else if (lockr.own && !approved.includes(digest)) pending.push(item);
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

  function parseLink(value) {
    if (cipher.isLockrAddress(value)) return { address: value, file: null };
    const url = new URL(value);
    const file = url.searchParams.get("file");
    check(url.protocol === "epix:" && cipher.isLockrAddress(url.host) && (!file || matches(fileId, file)) &&
      !url.username && !url.password && ["", "/"].includes(url.pathname), "Enter a Lockr address or Epix Lockr link.");
    return { address: url.host, file };
  }

  // Only consider signed key announcements from localProfileList. Never take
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
      if (own || xid?.status === "revoked" || keys?.size !== 1) return [];
      const [key] = keys;
      return cipher.validPublicKey(key) ?
        [{ author, display_name: accountLabel(display_name, xid), key, fingerprint: cipher.fingerprint(key) }] : [];
    });
  }

  class Library {
    #readers = new Set();

    #closeReaders() {
      // An abort handler can open a new reader. Only close the original set.
      const openReaders = [...this.#readers];
      for (const close of openReaders) close();
    }

    constructor(cmd) {
      this.cmd = cmd;
      this.lock();
    }

    async refresh() {
      const site = await this.cmd("siteInfo");
      const canonical = site.content?.address || site.address;
      check(cipher.isLockrAddress(canonical) && (!this.address || this.address === canonical), "Reopen this Lockr.");
      if (this.xid !== selectedXid(site) || this.signer !== site.auth_address) this.lock();
      this.xid = selectedXid(site);
      this.signer = site.auth_address;
      this.address = canonical;
      this.parent = cipher.isLockrAddress(site.content?.cloned_from) ? site.content.cloned_from : null;
      this.own = site.settings?.own === true && site.privatekey === true;
      this.granted = site.settings?.permissions?.includes("LOCAL_PROFILE") === true;
      if (!this.granted && this.seed) this.lock();
      const raw = await this.readCatalog();
      if (raw !== this.raw) {
        this.catalog = parseCatalog(raw, canonical);
        this.#closeReaders();
      }
      this.raw = raw;
      const view = this.granted ? await this.cmd("localProfileList") : null;
      const previousAuthor = this.profile?.author;
      this.profile = view?.profiles.find(person => person.own);
      if (previousAuthor !== this.profile?.author || (this.seed && this.activeAuthor !== this.profile?.author) ||
        (this.xid && !this.usingXid)) this.lock();
      this.identities = new Map((view?.profiles || []).map(person => [person.author, person.xid]));
      this.messages = view?.public_messages || [];
      this.truncated = view?.truncated;
      this.contacts = contacts(view?.profiles || [], this.messages);
      const settings = this.profile ? await this.cmd("userGetSettings") : null;
      this.backup = settings?.fileKey || null;
      this.announcements = this.messages.filter(post => post.room === KEY_ROOM && post.author === this.profile?.author);
    }

    async readCatalog(snapshot) {
      // fileNeed verifies local bytes or fetches the signed version. Never
      // replace an owner's draft by fetching over it.
      if (!this.own) check(await this.cmd("fileNeed", [CATALOG]) === "ok", "Waiting for this Lockr.");
      const root = JSON.parse(await this.cmd("fileGet", ["content.json", false]));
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

    async clone() {
      const result = await this.cmd("siteClone", { address: this.address });
      check(cipher.isLockrAddress(result?.address), "Clone cancelled.");
      return result.address;
    }

    get usingXid() {
      return !!this.xid && this.profile?.xid?.name === this.xid && this.profile.xid.status !== "revoked" &&
        this.profile.signed_profile?.xid?.author === this.signer;
    }

    get scope() {
      check(this.profile?.author, "Use your xID on this Lockr first.");
      return JSON.stringify(["epix-files/1", this.address, this.profile.author]);
    }

    lock() {
      this.seed = null;
      this.activeAuthor = null;
      this.#closeReaders();
    }

    async saveKey(locked, seed) {
      const scope = this.scope;
      const key = cipher.publicKey(seed);
      check(this.announcements.every(post => post.text === key), "This account has a different file key. Restore its backup.");
      const current = await this.cmd("userGetSettings");
      check(!current?.fileKey, "A key already exists. Refresh and unlock it.");
      const fileKey = { scope, locked, fingerprint: cipher.fingerprint(key) };
      check(await this.cmd("userSetSettings", { settings: { ...current, fileKey } }) === "ok", "Could not save the key.");
      const saved = (await this.cmd("userGetSettings")).fileKey;
      check(saved?.scope === scope && saved.fingerprint === fileKey.fingerprint &&
        saved.locked?.data === locked.data && saved.locked?.salt === locked.salt, "Could not verify the saved key.");
      this.backup = saved;
      this.seed = seed;
      this.activeAuthor = this.profile.author;
      return this.announceKey();
    }

    async createKey(password) {
      check(!this.backup && !this.announcements.length, "Restore your existing key for this Lockr.");
      check(password.trim().length >= 14, "Choose a unique passphrase of at least 14 characters.");
      const seed = cipher.newSeed();
      return this.saveKey(await cipher.lock(seed, password, this.scope), seed);
    }

    async unlock(password, backup = this.backup) {
      check(backup?.scope === this.scope, "This key belongs to another Lockr or profile.");
      const seed = await cipher.unlock(backup.locked, password, this.scope);
      check(cipher.fingerprint(cipher.publicKey(seed)) === backup.fingerprint, "Invalid key backup.");
      if (!this.backup) return this.saveKey(backup.locked, seed);
      check(backup === this.backup, "A key already exists here.");
      this.seed = seed;
      this.activeAuthor = this.profile.author;
    }

    async announceKey() {
      check(this.seed && this.profile?.author === this.activeAuthor, "Unlock your file key first.");
      const text = cipher.publicKey(this.seed);
      const post = await this.cmd("localProfilePublicPost", { room: KEY_ROOM, text });
      await this.refresh();
      return post.publish.status === "local_only" ? "Key saved locally. Announce again when peers are online." : "Public key announced.";
    }

    async owner() {
      const site = await this.cmd("siteInfo");
      check(this.own && site.settings?.own === true && site.privatekey === true &&
        (site.content?.address || site.address) === this.address, "Lockr owner required.");
    }

    async publish(report = skipReport) {
      await this.owner();
      if (this.catalog.retired) return this.finishCleanup(report);
      await report({ phase: "publishing" });
      try {
        check(await this.cmd("sitePublish", { inner_path: "content.json", sign: false }) === "ok");
        return "Signed locally. Check the EpixNet notification for peer delivery.";
      } catch {
        return "Signed locally. Use Publish again to retry.";
      }
    }

    async writeCatalog(catalog, beforeWrite = skipReport) {
      await this.owner();
      const raw = JSON.stringify(catalog);
      parseCatalog(raw, this.address);
      check(await this.readCatalog() === this.raw, "This Lockr changed. Refresh before editing.");
      await beforeWrite();
      check(await this.cmd("fileWrite", [CATALOG, encode(encoder.encode(raw))]) === "ok", "Catalog write failed.");
    }

    async save(catalog, remove = null) {
      this.requireClean();
      if (remove?.envelope?.kind === "file-v2" && this.seed) {
        const policy = this.policy();
        policy.files = policy.files.filter(rule => rule.id !== remove.id);
        catalog.access = cipher.sealAccess(this.seed, this.scope, acl.pin(policy, []));
      }
      await this.writeCatalog(catalog);
      if (remove) {
        const paths = chunkPaths([{ id: remove.object ?? remove.id, count: chunks(remove.size) }]);
        await forEachInOrder(paths, async path => {
          check(await this.cmd("fileDelete", [path]) === "ok", "Check unfinished chunk removal.");
        });
      }
      return this.sign(catalog);
    }

    async sign(catalog, publish = true) {
      check(await this.cmd("siteSign", {
        inner_path: "content.json", privatekey: "stored", keep_missing: true
      }) === "ok", "Signing failed. Check the drafts in your Lockr.");
      this.catalog = catalog;
      this.raw = JSON.stringify(catalog);
      this.#closeReaders();
      if (publish) return this.publish();
    }

    requireClean() {
      check(!this.catalog.retired, "Finish removing old chunks with Publish again in Manage Lockr.");
    }

    policy() {
      check(this.own, "Lockr owner required.");
      check(this.seed && this.activeAuthor === this.profile?.author, "Unlock your key on this Lockr first.");
      if (!this.catalog.access) return acl.empty();
      const policy = acl.validate(cipher.openAccess(this.seed, this.scope, this.catalog.access), this.activeAuthor);
      // The owner can take down a listing even if the file key is locked.
      // Reconcile such removals before using or saving the private policy.
      const files = this.catalog.files.filter(f => f.envelope?.kind === "file-v2");
      const rules = new Map(policy.files.map(f => [f.id, f]));
      const view = acl.resolve(policy);
      policy.files = files.map(entry => {
        const rule = rules.get(entry.id);
        check(rule && entry.envelope.author === this.activeAuthor &&
          entry.envelope.boxes.length === view.people(rule).length + 1, "File access policy mismatch.");
        return rule;
      });
      return acl.pin(policy, []);
    }

    async freshContacts() {
      const view = await this.cmd("localProfileList");
      check(this.seed && view.profiles.some(p => p.own && p.author === this.activeAuthor),
        "Profile changed. Refresh and unlock your key.");
      return contacts(view.profiles, view.public_messages);
    }

    recipients(policy, rule, fresh, view = acl.resolve(policy)) {
      const readers = [{ author: this.activeAuthor, key: cipher.publicKey(this.seed) }];
      for (const author of view.people(rule)) {
        const user = fresh.find(c => c.author === author);
        check(user && user.fingerprint === policy.pins[author],
          "Missing or changed recipient key. Refresh and verify the fingerprint for " + author);
        readers.push({ author, key: user.key });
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
      return acl.validate(acl.pin({ ...next, pins: before.pins }, selected), this.activeAuthor);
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
      const access = cipher.sealAccess(this.seed, this.scope, policy);
      // Preflight the expanded key boxes before a long batch. The exact
      // length of a changed encrypted path is only known after opening it.
      let minimum = encoder.encode(JSON.stringify({ ...this.catalog, access })).length;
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
      check(minimum <= CATALOG_LIMIT, capacityError);
      return { raw: this.raw, policy, changes, bytes, units, access };
    }

    async updateEntry(entry, mode, rule, batch, step) {
      const { policy, view, fresh, staged } = batch;
      const oldKey = this.fileKey(entry);
      let key = oldKey;
      try {
        const details = this.metadata(entry, oldKey);
        if (rule.folder) details.path = view.path(rule.folder);
        else delete details.path;
        const { id, created, size } = entry;
        await step(details.name);
        let { object, envelope } = entry;
        if (mode === "rotate") {
          const readers = this.recipients(policy, rule, fresh, view);
          ({ envelope, key } = cipher.sealV2({ hub: this.address, id, size, author: this.activeAuthor }, readers));
          object = acl.id();
          await forEachInOrder(this.readChunks(entry, batch.chunks), async (bytes, index) => {
            const plain = oldKey ? cipher.decrypt(entry.envelope, oldKey, index, bytes) : bytes;
            const data = cipher.encrypt(envelope, key, index, plain);
            const path = chunkPath(object, index);
            check(await this.cmd("fileWrite", [path, encode(data)]) === "ok", "Replacement write failed.");
            staged.push(path);
            await step(details.name, plain.length);
          });
        } else {
          if (mode === "grant") envelope = cipher.rewrap(envelope, key, this.recipients(policy, rule, fresh, view));
          await step(details.name, 0);
        }
        const sealed = encode(cipher.encrypt(envelope, key, -1, encoder.encode(JSON.stringify(details))));
        return { id, created, size, ...(object ? { object } : {}), envelope, sealed };
      } finally {
        key?.fill(0);
        oldKey?.fill(0);
      }
    }

    async applyAccess(plan, progress = () => {}, report = skipReport) {
      await report({ phase: "checking" });
      await this.owner();
      // Use one verified manifest for the whole batch. optionalFileInfo
      // otherwise scans the node's inventory once for every chunk.
      const snapshot = {};
      check(plan.raw === this.raw && this.raw === await this.readCatalog(snapshot), "This Lockr changed. Review access again.");
      const { policy, changes, units, bytes, access } = this.previewAccess(plan.policy);
      check(Object.keys(policy.pins).every(id => policy.pins[id] === plan.policy.pins[id]),
        "Recipient key changed. Review access again.");
      const fresh = await this.freshContacts();
      const verified = this.pinEdits(this.policy(), policy, fresh);
      check(Object.keys(policy.pins).every(id => policy.pins[id] === verified.pins[id]),
        "Recipient key changed. Refresh and check the fingerprint.");
      const catalog = { ...this.catalog, files: [...this.catalog.files], access };
      const byId = new Map(catalog.files.map((file, index) => [file.id, index]));
      const rules = new Map(policy.files.map(rule => [rule.id, rule]));
      const retired = [], staged = [];
      const batch = { policy, view: acl.resolve(policy), fresh, staged, chunks: snapshot.chunks };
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
          if (mode === "rotate") retired.push({ id: entry.object ?? id, count: chunks(entry.size) });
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
      await this.sign(catalog, false);
      return this.publish(report);
    }

    async finishCleanup(report) {
      check(this.raw === await this.readCatalog(), "This Lockr changed. Refresh before cleanup.");
      const { retired, ...clean } = this.catalog;
      // After a partial delete, optionalFileInfo can still describe the
      // previous signed generation. The draft tracks completed deletions.
      const draft = JSON.parse(await this.cmd("fileGet", ["content.json", false]));
      check(draft.files_optional, "Missing draft chunk declarations.");
      const total = retired.reduce((n, item) => n + item.count, 0);
      await forEachInOrder(chunkPaths(retired), async (path, done) => {
        await report({ phase: "cleanup", done, total });
        if (Object.hasOwn(draft.files_optional, path)) {
          check(await this.cmd("fileDelete", [path]) === "ok",
            "Cleanup incomplete. Use Publish again in Manage Lockr.");
        }
      });
      await report({ phase: "signing" });
      await this.writeCatalog(clean);
      await this.sign(clean, false);
      return this.publish(report);
    }

    async upload(file, recipients, progress, options = {}) {
      this.requireClean();
      await this.owner();
      check(file?.size > 0 && file.size <= MAX_BYTES, "Choose a nonempty file up to 256 MiB.");
      check(await this.readCatalog() === this.raw, "This Lockr changed. Refresh before uploading.");
      const id = acl.id();
      const entry = { id, created: Date.now(), size: file.size };
      const details = metadata(file);
      let key, written = 0;
      const catalog = { ...this.catalog, files: [entry, ...this.catalog.files] };
      try {
        // null is the only public mode. An empty array is private to the sender.
        if (recipients === null) {
          check(!options.folder && !options.groups?.length, "Folder files must be encrypted.");
          Object.assign(entry, details);
        } else {
          check(this.seed && this.activeAuthor === this.profile?.author && Array.isArray(recipients) &&
            recipients.length <= 7, "Unlock your key and select up to seven people.");
          const rule = { id, folder: options.folder ?? null, groups: options.groups ?? [],
            people: recipients.map(contact => {
              check(this.contacts.includes(contact), "Unknown recipient. Refresh before sharing.");
              return contact.author;
            }) };
          const next = this.policy();
          next.files.push(rule);
          const policy = acl.validate(acl.pin(next, recipients), this.activeAuthor);
          const readers = this.recipients(policy, rule, await this.freshContacts());
          catalog.access = cipher.sealAccess(this.seed, this.scope, policy);
          if (rule.folder) details.path = acl.path(policy, rule.folder);
          const sealed = cipher.sealV2({ hub: this.address, id, size: entry.size, author: this.activeAuthor }, readers);
          key = sealed.key;
          entry.envelope = sealed.envelope;
          entry.sealed = encode(cipher.encrypt(entry.envelope, key, -1, encoder.encode(JSON.stringify(details))));
        }
        parseCatalog(JSON.stringify(catalog), this.address);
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

    fileKey(entry) {
      if (!entry.envelope) return null;
      check(this.seed && this.activeAuthor === this.profile?.author, "Unlock your key on this Lockr first.");
      return cipher.recover(entry.envelope, this.activeAuthor, this.seed);
    }

    metadata(entry, key) {
      if (!entry.envelope) return metadata(entry);
      const raw = JSON.parse(decoder.decode(cipher.decrypt(entry.envelope, key, -1, decode(entry.sealed))));
      const details = metadata(raw);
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

    async readChunk(entry, index, declarations, active = () => {}) {
      const inner_path = chunkPath(entry.object ?? entry.id, index);
      const length = Math.min(CHUNK, entry.size - index * CHUNK);
      const limit = length + (entry.envelope ? cipher.OVERHEAD : 0);
      const info = declarations ? declarations[inner_path] : await this.cmd("optionalFileInfo", { inner_path });
      active();
      check(info?.size === limit && matches(messageId, info.sha512), "Incorrect or missing chunk declaration.");
      const available = await this.cmd("fileNeed", { inner_path });
      active();
      check(available === "ok", "File unavailable.");
      const raw = await this.cmd("fileGet", { inner_path, format: "base64", required: false });
      active();
      const data = decode(raw);
      check(data.length === limit && cipher.sha512(data) === info.sha512, "Incomplete or changed chunk.");
      return data;
    }

    openReader(entry) {
      const { catalog, activeAuthor } = this;
      check(catalog?.files.includes(entry), "This listing changed. Reopen the file.");
      check(!entry.envelope || this.granted, "Allow xID access on this Lockr first.");
      // Authenticate the metadata and reject non-readers before any chunk requests.
      this.details(entry);
      const { size } = entry;
      const controller = new AbortController();
      const { signal } = controller;
      const cache = new Map();
      const close = () => {
        this.#readers.delete(close);
        for (const bytes of cache.values()) bytes.fill(0);
        cache.clear();
        controller.abort();
      };
      const active = () => {
        if (this.catalog !== catalog || !catalog.files.includes(entry) ||
            (entry.envelope && (!this.granted || !this.seed || this.activeAuthor !== activeAuthor ||
              this.profile?.author !== activeAuthor))) close();
        signal.throwIfAborted();
      };
      active();
      this.#readers.add(close);

      const part = async index => {
        active();
        let bytes = cache.get(index);
        if (bytes) {
          cache.delete(index);
        } else {
          // The wrapper cannot cancel a command already sent. Reject immediately
          // and check active() after each reply to prevent any follow-up work.
          const data = await new Promise((resolve, reject) => {
            const stop = () => reject(new DOMException("Preview closed", "AbortError"));
            signal.addEventListener("abort", stop, { once: true });
            this.readChunk(entry, index, undefined, active).then(resolve, reject)
              .finally(() => signal.removeEventListener("abort", stop));
          });
          active();
          if (cache.size === 2) {
            const oldest = cache.keys().next().value;
            cache.get(oldest).fill(0);
            cache.delete(oldest);
          }
          const key = this.fileKey(entry);
          try {
            bytes = key ? cipher.decrypt(entry.envelope, key, index, data) : data;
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
          active();
          check(Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 &&
            start < end && end <= size && end - start <= CHUNK, "Invalid file range.");
          const index = Math.floor(start / CHUNK);
          const first = await part(index);
          const split = (index + 1) * CHUNK;
          const second = end > split ? await part(index + 1) : null;
          active();
          const bytes = new Uint8Array(end - start);
          bytes.set(first.subarray(start % CHUNK, end - index * CHUNK));
          if (second) bytes.set(second.subarray(0, end - split), split - start);
          return bytes;
        });
        pending = result.then(() => {}, () => {});
        return result;
      };
      return { size, read, close, signal };
    }

    async *readChunks(entry, declarations) {
      for (let index = 0; index < chunks(entry.size); index++) {
        yield this.readChunk(entry, index, declarations);
      }
    }

    async download(entry, progress) {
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
  return { Library, selectedXid, commentsFor, dismiss, parseCatalog, parseLink, contacts, address, fileId, media, COMMENT_ROOM, KEY_ROOM };
})();

if (typeof module !== "undefined") module.exports = Files;
