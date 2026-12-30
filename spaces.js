"use strict";

// The manager holds no files or key backups of its own. A library's
// command handler keeps the same target for its whole lifetime, including any
// reads still finishing when the user switches Lockrs.
const Spaces = (() => {
  const cipher = typeof FileCrypto !== "undefined" ? FileCrypto : require("./vendor/crypto.js");
  const acl = typeof Access !== "undefined" ? Access : require("./access.js");
  const storage = typeof FolderStore !== "undefined" ? FolderStore : require("./folder-store.js");
  const objects = typeof ObjectStore !== "undefined" ? ObjectStore : require("./object-store.js");
  const policy = typeof IndexPolicy !== "undefined" ? IndexPolicy : require("./index-policy.js");
  const identity = typeof LockrIdentity !== "undefined" ? LockrIdentity : require("./identity.js");
  const PERSONAL = "EpixLockr";
  const DIRECTORY = "EpixLockrIndex";
  const INDEX_LIMIT = 256 * 1024;
  const SETTING = "fileKey";
  const USER_FILE = /^data\/users\/([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?\.epix)\/(data|content)\.json$/;
  const CHUNK = /^data\/objects\/[0-9a-f]{32}\/\d+\.bin$/;
  const encoder = new TextEncoder();

  function check(ok, message = "Invalid Lockr index.") {
    if (!ok) throw new Error(message);
  }

  function parseDirectory(raw) {
    check(typeof raw === "string" && raw.length <= INDEX_LIMIT && encoder.encode(raw).length <= INDEX_LIMIT);
    const data = JSON.parse(raw);
    check(data?.version === 1 && Object.keys(data).length === 2 &&
      Array.isArray(data.lockrs) && data.lockrs.length <= 1000);
    const seen = new Set();
    for (const item of data.lockrs) {
      check(cipher.isLockrAddress(item?.address) && acl.validLabel(item.name, 60) &&
        Object.keys(item).length === 2 && !seen.has(item.address));
      seen.add(item.address);
    }
    return data.lockrs;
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

  function scopedParams(address, command, params, xid) {
    const path = Array.isArray(params) ? params[0] : params?.inner_path;
    const chunk = typeof path === "string" && (CHUNK.test(path) || storage.indexFile.test(path));
    const catalog = path === "data/catalog.json";
    const root = path === "content.json";
    const page = objects.validPath(path, true);
    const named = objects.validPath(path);
    const staged = objects.staging.test(path);
    const user = typeof path === "string" && USER_FILE.exec(path);
    const data = user?.[2] === "data";
    const manifest = user?.[2] === "content";
    const self = user && user[1] === xid;
    const allowed = {
      dirList: path === "data/users" && params.stats === true,
      fileRules: manifest,
      fileGet: root || catalog || chunk || ((page || data || manifest) && params.required === false),
      fileNeed: chunk || page || named,
      fileReadRange: named,
      fileTransferStats: named,
      fileJoin: named && Array.isArray(params.parts) && params.parts.every(p => objects.staging.test(p) || objects.validPath(p)),
      optionalFileInfo: chunk || named,
      fileWrite: catalog || chunk || staged || (page && params[1] === objects.draft(address, path)) || (data && self),
      fileWriteSign: data && self && params.privatekey == null && typeof params.expected_base64 === "string",
      fileDelete: chunk || staged || named,
      siteSign: ((root || page) && params.privatekey === "stored" && params.keep_missing === true) ||
        (manifest && self && params.privatekey == null),
      sitePublish: (root || (manifest && self)) && params.sign === false,
    };
    check(allowed[command] === true, "Unsupported Lockr command or path.");
    const inner_path = mergedPath(PERSONAL, address, path);
    return Array.isArray(params) ? [inner_path, ...params.slice(1)] : { ...params, inner_path };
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
    constructor(call, site) {
      this.call = call;
      this.address = site.content.address;
      this.directory = site.content.lockr_directory;
      this.history = new policy.History(this.directory);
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
      for (const token of directory.pages) files.push(...await store.load(token, true));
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
      const cmd = policy.commands(this.call, address);
      const state = await policy.read(cmd, address, parseDirectory);
      const entries = await policy.project(state, this.history, this.call);
      this.moderation = { counts: state.counts, site: state.site, cmd };
      return entries;
    }

    ballot(item) {
      return this.moderation?.counts.get(policy.targetKey(item.address));
    }

    async checkListing(item) {
      const entries = await this.explore();
      check(entries?.some(current => current.address === item.address && current.name === item.name),
        "This listing is no longer available.");
    }

    async vote(item, reason) {
      const before = this.moderation?.site;
      check(before?.xid_directory && Object.hasOwn(policy.reasons, reason), "Select a linked xID first.");
      await this.checkListing(item);
      const { site, cmd } = this.moderation;
      check(site.xid_directory === before.xid_directory && site.auth_address === before.auth_address,
        "The selected xID changed. Check the account before voting.");
      check(!this.ballot(item)?.own, "This xID already voted on this listing.");
      return identity.vote(cmd, this.directory, site, { removedKey: policy.targetKey(item.address), reason });
    }
  }

  return { Manager, parseDirectory };
})();

if (typeof module !== "undefined") module.exports = Spaces;
