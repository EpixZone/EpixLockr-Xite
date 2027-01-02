"use strict";

// The manager holds no files or key backups of its own. A library's
// command handler keeps the same target for its whole lifetime, including any
// reads still finishing when the user switches Lockrs.
const Spaces = (() => {
  const cipher = typeof FileCrypto !== "undefined" ? FileCrypto : require("./vendor/crypto.js");
  const identities = typeof LockrIdentity !== "undefined" ? LockrIdentity : require("./identity.js");
  const acl = typeof Access !== "undefined" ? Access : require("./access.js");
  const storage = typeof FolderStore !== "undefined" ? FolderStore : require("./folder-store.js");
  const objects = typeof ObjectStore !== "undefined" ? ObjectStore : require("./object-store.js");
  const policy = typeof IndexPolicy !== "undefined" ? IndexPolicy : require("./index-policy.js");
  const catalogs = typeof PublicCatalog !== "undefined" ? PublicCatalog : require("./public-catalog.js");
  const { Library } = typeof Files !== "undefined" ? Files : require("./library.js");
  const PERSONAL = "EpixLockr";
  const DIRECTORY = "EpixLockrIndex";
  const SETTING = "fileKey";
  const USER_FILE = /^data\/users\/([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?\.epix)\/(data|content)\.json$/;
  const SALES = /^data\/purchases\/(?:ledger|pages\/o-[0-9a-f]{1,64})\.json$/;
  const CHUNK = /^data\/objects\/[0-9a-f]{32}\/\d+\.bin$/;
  const encoder = new TextEncoder();

  function check(ok, message = "Invalid Lockr index.") {
    if (!ok) throw new Error(message);
  }

  function permitted(site, type) {
    return site.settings?.permissions?.includes("Merger:" + type) === true;
  }

  function matches(site, address, type) {
    return cipher.isLockrAddress(address) && site?.address === address && site.content?.address === address &&
      site.content.merged_type === type && site.settings?.serving === true;
  }

  function owned(site, address) {
    return matches(site, address, PERSONAL) && site.settings.own === true && site.privatekey === true;
  }

  function mergedPath(type, address, path) {
    return "merged-" + type + "/" + address + "/" + path;
  }

  function validJoin(named, params) {
    return named && Array.isArray(params.parts) &&
      params.parts.every(path => objects.staging.test(path) || objects.validPath(path));
  }

  function validImport(path, params) {
    if (!objects.importFolder(path, params.source)) return false;
    if (["list", "prepare", "hash"].includes(params.action)) return true;
    if (params.source !== "inbox") return false;
    return params.action === "read" || (params.action === "consume" &&
      objects.validPath(params.stored_path) && params.stored_path.startsWith("data/public/objects/"));
  }

  function userScope(path, xid) {
    const user = typeof path === "string" && USER_FILE.exec(path);
    return { data: user?.[2] === "data", manifest: user?.[2] === "content", self: user && user[1] === xid };
  }

  function fileIndexDraft(path, params) {
    if (params?.draft !== true || typeof path !== "string") return false;
    const match = /^(data\/public\/.+)\/pages\/files-[0-9a-f]{1,64}\.json$/.exec(path);
    return !!match && objects.validPath(match[1] + "/content.json", true);
  }

  function scopedParams(address, command, params, xid) {
    const path = Array.isArray(params) ? params[0] : params?.inner_path;
    const chunk = typeof path === "string" && (CHUNK.test(path) || storage.indexFile.test(path));
    const sales = typeof path === "string" && SALES.test(path);
    const catalog = path === "data/catalog.json";
    const root = path === "content.json";
    const page = objects.validPath(path, true);
    const named = objects.validPath(path);
    const draft = fileIndexDraft(path, params);
    const staged = objects.staging.test(path);
    const { data, manifest, self } = userScope(path, xid);
    const allowed = {
      dirList: path === "data/users" && params.stats === true,
      fileRules: manifest,
      fileGet: root || catalog || chunk || ((page || draft || data || manifest || sales) && params.required === false),
      fileNeed: chunk || page || named,
      fileReadRange: named,
      fileImport: validImport(path, params),
      fileUpload: named && ["begin", "append", "read", "finish", "cancel"].includes(params.action),
      fileTransferStats: named || (typeof path === "string" && CHUNK.test(path)),
      fileJoin: validJoin(named, params),
      optionalFileInfo: chunk || named,
      fileWrite: catalog || chunk || staged || (page && params[1] === objects.draft(address, path)) || (data && self),
      fileWriteSign: data && self && params.privatekey == null && typeof params.expected_base64 === "string",
      fileDelete: chunk || staged || named,
      siteSign: ((root || page) && params.privatekey === "stored" && params.keep_missing === true) ||
        (manifest && self && params.privatekey == null),
      sitePublish: (root || (manifest && self)) && params.sign === false,
      sitePublishStatus: root && typeof params.sha512 === "string" && /^[0-9a-f]{64}$/u.test(params.sha512),
    };
    check(allowed[command] === true, "Unsupported Lockr command or path.");
    const inner_path = mergedPath(PERSONAL, address, path);
    return Array.isArray(params) ? [inner_path, ...params.slice(1)] : { ...params, inner_path };
  }

  function creatorParams(site, address, command, params) {
    const { subject, kind, xid, author } = params;
    check(subject?.source === address && subject.scope === identities.creatorScope &&
      Object.keys(subject).length === 4 && typeof subject.id === "string" && /^[a-f0-9]{32}$/.test(subject.id) &&
      typeof subject.revision === "string" && /^[a-f0-9]{64}$/.test(subject.revision), "Choose a file in this Lockr.");
    const count = Object.keys(params).length;
    if (command === "creatorVerify") {
      check(count === 2 && Object.hasOwn(params, "proof"));
      return { subject, proof: params.proof };
    }
    if (kind === "wallet") {
      check(count === 2);
      return { kind, subject };
    }
    check(count === 4 && kind === "xid" && identities.isName(xid) && xid === site.xid_directory &&
      cipher.isLockrAddress(author) && author.length === 43 && author === site.auth_address,
      "Choose the matching linked identity first.");
    return { kind, subject, xid, author };
  }

  function identityParams(site, address, params) {
    const signer = site.auth_address;
    check(site.keyAccess && site.xid_directory && cipher.isLockrAddress(signer) && signer.length === 43,
      "Choose a linked xID and allow access to this Lockr first.");
    check(params?.address === address && params.key === SETTING && params.signer === signer &&
      Object.keys(params).length === 4 && typeof params.value === "string" && params.value.length > 0 &&
      params.value.length <= 3072, "Invalid xID key request.");
    return { address, key: SETTING, signer, value: params.value };
  }

  class Manager {
    moderation = null;
    #fileSources = new WeakMap();
    #indexRead;

    constructor(call, site) {
      this.call = call;
      this.address = site.content.address;
      this.directory = site.content.lockr_directory;
      check(cipher.isLockrAddress(this.address) && site.content.lockr_manager === true &&
        !site.content.merged_type, "Invalid Lockr manager.");
    }

    async allow(type, request) {
      if (permitted(await this.call("siteInfo"), type)) return true;
      if (!request) return false;
      await this.call("wrapperPermissionAdd", ["Merger:" + type]);
      check(permitted(await this.call("siteInfo"), type), "Permission declined. You can reconnect at any time.");
      return true;
    }

    async mine() {
      if (!await this.allow(PERSONAL, false)) return null;
      const sites = await this.call("mergerSiteList", [true]);
      return Object.entries(sites).filter(([address, site]) =>
        address !== this.address && owned(site, address)).map(([, site]) => site);
    }

    // Read only locally held catalogs. A missing or unsigned draft must not
    // prevent access to the other spaces or cause a network fetch.
    async localCatalog(site) {
      if (!owned(site, site.address)) return null;
      const read = path => this.call("fileGet", [mergedPath(PERSONAL, site.address, path), false]);
      try {
        const root = JSON.parse(await read("content.json"));
        const file = root.files?.["data/catalog.json"];
        if (root.address !== site.address || !file || file.size > 8 * 1024 * 1024) return null;
        const raw = await read("data/catalog.json");
        if (typeof raw !== "string" || raw.length > file.size) return null;
        const bytes = encoder.encode(raw);
        if (bytes.length !== file.size || cipher.sha512(bytes) !== file.sha512) return null;
        return raw;
      } catch {
        return null;
      }
    }

    async localFiles(site, directory) {
      check(owned(site, site.address), "Owner required.");
      const local = (command, params) => this.call(command,
        scopedParams(site.address, command, params, site.xid_directory));
      const root = JSON.parse(await local("fileGet", ["content.json", false]));
      check(root.address === site.address, "Wrong Lockr.");
      const store = new storage.Store(local, directory, root.files_optional || {});
      const files = [];
      for (const token of directory.pages) {
        for (const row of await store.load(token, true)) files.push(row);
      }
      return files;
    }

    async localName(site) {
      try {
        const name = JSON.parse(await this.localCatalog(site))?.name;
        return acl.validLabel(name, 60) ? name : null;
      } catch {
        return null;
      }
    }

    async connect() {
      await this.allow(PERSONAL, true);
      return this.mine();
    }

    async owner(address) {
      const site = (await this.call("mergerSiteList", [true]))[address];
      check(address !== this.address && owned(site, address), "This Lockr is no longer available to manage.");
      return site;
    }

    async create() {
      await this.allow(PERSONAL, true);
      const result = await this.call("siteClone", { address: this.address, redirect: false });
      check(cipher.isLockrAddress(result?.address), "Clone cancelled.");
      const site = await this.owner(result.address);
      check(site.content.cloned_from === this.address, "Check the new Lockr in My Lockrs.");
      return site.address;
    }

    forOwner(address) {
      check(cipher.isLockrAddress(address) && address !== this.address, "Invalid Lockr address.");
      const setting = (action, value) => this.call("mergerSetting", {
        address, action, params: value === undefined ? { key: SETTING } : { key: SETTING, value }
      });
      let current;
      return async (command, params = {}) => {
        if (command === "siteInfo") {
          current = null;
          const site = await this.owner(address);
          // Reading signed public data needs no private setting access.
          const consent = site.xid_directory && await setting("status").catch(() => null);
          current = { ...site, keyAccess: consent?.granted === true };
          return { ...current, managedLockr: true };
        }
        check(current, "Open your Lockr first.");
        if (command === "fileWrite" && params[0] === "content.json") {
          const root = mergedPath(PERSONAL, address, "content.json");
          objects.checkEdit(address, await this.call("fileGet", [root, false]), params[1]);
          return this.call(command, [root, params[1]]);
        }
        const key = SETTING + "-" + current.auth_address;
        switch (command) {
          case "optionalFilePin":
          case "optionalFileUnpin": {
            // The pin API takes a target address and bare paths, unlike fileGet.
            const paths = params.inner_path;
            check(params.address === address && Array.isArray(paths) && paths.length > 0 && paths.length <= 256 &&
              paths.every(path => typeof path === "string" && (objects.validPath(path) || CHUNK.test(path))),
              "Select files in this Lockr to change their pins.");
            return this.call(command, { address, inner_path: paths });
          }
          case "optionalHelpAll":
            check(params.address === address && typeof params.value === "boolean", "Choose this Lockr to sync.");
            return this.call(command, { address, value: params.value });
          case "requestKeyAccess": return setting("request");
          case "userGetSettings": return { [key]: (await setting("getSetting")).value };
          case "userSetSettings":
            check(params.settings?.[key], "Choose the matching xID first.");
            return setting("createSetting", params.settings[key]);
          case "xidSeal":
          case "xidOpen":
            return this.call(command, identityParams(current, address, params));
          case "xidBoxUnlock":
          case "xidBoxOpen":
            check(current.keyAccess && current.xid_directory && params?.address === address &&
              current.auth_address === params.signer, "Choose the matching linked identity first.");
            return this.call(command, params);
          case "xidBoxLock": return this.call(command, {});
          case "wrapperCreatorSign":
          case "creatorVerify":
            return this.call(command, creatorParams(current, address, command, params));
          case "serverInfo":
          case "xidKeyLookup":
          case "xidResolveName":
          case "ecdsaVerify":
          case "ecdsaSign":
            return this.call(command, params);
          default:
            return this.call(command, scopedParams(address, command, params, current.xid_directory));
        }
      };
    }

    // Only the explicit "Add index" action may request this second permission
    // and enqueue a download. Never add the Lockrs mentioned by the directory.
    async explore(add = false) {
      const read = Symbol();
      this.#indexRead = read;
      this.moderation = null;
      const address = this.directory;
      check(cipher.isLockrAddress(address) && address !== this.address, "This manager has no index configured.");
      if (!await this.allow(DIRECTORY, add)) return null;
      const ready = async () => matches((await this.call("mergerSiteList", [true]))[address], address, DIRECTORY);
      if (!await ready()) {
        if (!add) return null;
        await this.call("mergerSiteAdd", [address]);
        let attempts = 0;
        while (!await ready()) {
          check(attempts < 20, "Still looking for the index. Try Refresh when a peer is available.");
          attempts++;
          await new Promise(resolve => setTimeout(resolve, 500));
        }
      }
      const result = await policy.read(this.call, address);
      check(this.#indexRead === read, "The index changed. Refresh to try again.");
      this.moderation = result;
      return result.entries;
    }

    async publishListing(address, name) {
      const before = this.moderation?.site;
      check(before?.xid_directory, "Select a linked xID first.");
      if (name !== null) await this.owner(address);
      await this.explore();
      policy.sameIdentity(before, this.moderation?.site);
      return this.moderation.publish(address, name);
    }

    ballot(item) {
      return this.moderation?.counts.get(policy.targetKey(item.address));
    }

    async checkListing(item) {
      const entries = await this.explore();
      check(entries?.some(current => current.address === item.address && current.name === item.name && current.xid === item.xid),
        "This listing is no longer available.");
    }

    fileBallot(file) {
      return this.moderation?.counts.get(policy.fileKey(file.address, file.id));
    }

    async #verifySource(source) {
      await this.checkListing(source.listing);
      policy.sameIdentity(source.site, this.moderation.site);
      check(this.moderation.itemVotes, "Update EpixNet to browse moderated files.");
    }

    // The index never receives a copy of the publisher's file list. Read
    // only a selected folder and apply both decisions before counting,
    // filtering by name, paging or handing a row to the UI.
    async browseFiles(item) {
      check(this.moderation?.itemVotes, "Update EpixNet to browse moderated files.");
      const source = { listing: { ...item }, site: this.moderation.site };
      await this.#verifySource(source);
      const catalog = await catalogs.open(this.call, source.listing.address);
      source.revision = catalog.revision;
      await this.#verifySource(source);
      return {
        folders: catalog.folders,
        modified: catalog.modified,
        hasUnfiled: catalog.hasUnfiled,
        // A signed window count controls reads only. Display counts are
        // always calculated from moderated public rows.
        count: catalog.count,
        files: async (folder = null, start = 0, length = 160) => {
          await this.#verifySource(source);
          const rows = await catalog.files(folder, start, length);
          await this.#verifySource(source);
          return this.#visibleFiles(source, rows);
        }
      };
    }

    async #visibleFiles(source, rows) {
      const { address, xid } = source.listing;
      const snapshot = this.moderation;
      const filter = [...snapshot.counts.values()].some(count => count.removed);
      const visible = [];
      for (const [index, row] of rows.entries()) {
        // Yield between batches of registry hashes in large folders.
        if (filter && index && index % 256 === 0) {
          await new Promise(resolve => setTimeout(resolve, 0));
          check(snapshot === this.moderation, "The index changed. Refresh to try again.");
        }
        if (filter && snapshot.counts.get(policy.fileKey(address, row.id))?.removed) continue;
        const file = Object.freeze({ address, xid, id: row.id, name: row.name,
          size: row.size, type: row.type, folder: row.folder });
        this.#fileSources.set(file, { source, preview: row.preview, claim: row.claim });
        visible.push(file);
      }
      return visible;
    }

    async checkFile(file) {
      const source = this.#fileSources.get(file)?.source;
      const unavailable = "This file is no longer available. Refresh the listing.";
      check(source, unavailable);
      await this.#verifySource(source);
      check(!this.fileBallot(file)?.removed, unavailable);
      // Re-open from the already granted source without another consent
      // prompt. A changed signed root invalidates the original selection.
      const current = await catalogs.open(this.call, file.address, false);
      check(current.revision === source.revision, unavailable);
      await this.#verifySource(source);
      check(!this.fileBallot(file)?.removed, unavailable);
      return current;
    }

    async fileCreator(file) {
      const claim = this.#fileSources.get(file)?.claim;
      if (!claim) return null;
      const creator = await identities.verifyCreator(this.call, file.address, claim);
      await this.checkFile(file);
      return creator;
    }

    canPreview(file) {
      return !!this.#fileSources.get(file)?.preview;
    }

    // Use the existing source grant and the normal verified range reader.
    // No owner session, lookup, thumbnail or companion file is available.
    async previewFile(file) {
      const current = await this.checkFile(file);
      const { preview } = this.#fileSources.get(file);
      check(preview, "Open this file in the source Lockr.");
      const { id, name, size, type, folder } = file;
      const entry = Object.freeze({ id, name, size, type, folder, ...preview });
      const reader = new Library((command, params) => {
        const pageRead = command === "fileNeed" && params.inner_path === page;
        const fileRead = ["optionalFileInfo", "fileReadRange", "fileTransferStats"].includes(command) && params.inner_path === path;
        check(pageRead || fileRead, "Invalid preview request.");
        return this.call(command, { ...params, inner_path: "cors-" + file.address + "/" + params.inner_path });
      });
      reader.catalog = { folders: current.folders, files: [entry] };
      const path = objects.path(reader.publicFolders(), entry);
      const page = objects.pageFor(path);
      return { entry, page, path, openReader: (item, transfer) => reader.openReader(item, transfer) };
    }

    async voteFile(file, reason) {
      check(Object.hasOwn(policy.reasons, reason), "Choose a vote.");
      await this.checkFile(file);
      return this.moderation.voteFile(file.address, file.id, reason);
    }

    async vote(item, reason) {
      const before = this.moderation?.site;
      check(before?.xid_directory && Object.hasOwn(policy.reasons, reason), "Select a linked xID first.");
      await this.checkListing(item);
      policy.sameIdentity(before, this.moderation.site);
      check(!this.ballot(item)?.own, "This xID already voted on this listing.");
      return this.moderation.vote(item.address, reason);
    }
  }

  return { Manager };
})();

if (typeof module !== "undefined") module.exports = Spaces;
