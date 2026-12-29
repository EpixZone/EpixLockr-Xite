"use strict";

// The manager holds no files, profiles or key backups of its own. A library's
// command handler keeps the same target for its whole lifetime, including any
// reads still finishing when the user switches Lockrs.
const Spaces = (() => {
  const cipher = typeof FileCrypto !== "undefined" ? FileCrypto : require("./vendor/crypto.js");
  const acl = typeof Access !== "undefined" ? Access : require("./access.js");
  const PERSONAL = "EpixLockr";
  const DIRECTORY = "EpixLockrIndex";
  const INDEX_LIMIT = 256 * 1024;
  const PROFILE_KEY = "fileKey";
  const CHUNK = /^data\/objects\/[0-9a-f]{32}\/[0-9]+\.bin$/;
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

  function scopedParams(address, command, params) {
    const path = Array.isArray(params) ? params[0] : params?.inner_path;
    const chunk = typeof path === "string" && CHUNK.test(path);
    const catalog = path === "data/catalog.json";
    const root = path === "content.json";
    const allowed = {
      fileGet: root || catalog || chunk,
      fileNeed: chunk,
      optionalFileInfo: chunk,
      fileWrite: catalog || chunk,
      fileDelete: chunk,
      siteSign: root && params.privatekey === "stored" && params.keep_missing === true,
      sitePublish: root && params.sign === false,
    };
    check(allowed[command] === true, "Unsupported Lockr command or path.");
    const inner_path = mergedPath(PERSONAL, address, path);
    return Array.isArray(params) ? [inner_path, ...params.slice(1)] : { ...params, inner_path };
  }

  class Manager {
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

    // Read only locally held names. A missing or unsigned draft must not
    // prevent access to the other spaces or cause a network fetch.
    async localName(site) {
      if (!owned(site, site.address)) return null;
      const read = path => this.call("fileGet", [mergedPath(PERSONAL, site.address, path), false]);
      try {
        const root = JSON.parse(await read("content.json"));
        const file = root.files?.["data/catalog.json"];
        if (root.address !== site.address || !file || file.size > 8 * 1024 * 1024) return null;
        const raw = await read("data/catalog.json");
        if (typeof raw !== "string" || cipher.sha512(encoder.encode(raw)) !== file.sha512) return null;
        const name = JSON.parse(raw).name;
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
      const profile = (action, params = {}) => this.call("mergerProfile", { address, action, params });
      let active = false;
      return async (command, params = {}) => {
        if (command === "siteInfo") {
          active = false;
          const site = await this.owner(address);
          // Older nodes can still manage public files. A standalone profile
          // permission never counts as permission for the manager.
          const consent = await profile("status", { key: PROFILE_KEY }).catch(() => null);
          const permissions = consent?.granted ? ["LOCAL_PROFILE"] : [];
          active = true;
          return { ...site, settings: { ...site.settings, permissions } };
        }
        check(active, "Open your Lockr first.");
        if (command === "wrapperPermissionAdd" && params[0] === "LOCAL_PROFILE") {
          return profile("request", { key: PROFILE_KEY });
        }
        if (["localProfileList", "localProfileUseXid", "localProfilePublicPost"].includes(command)) {
          return profile(command, params);
        }
        if (command === "userGetSettings") {
          const saved = await profile("getSetting", { key: PROFILE_KEY });
          return { fileKey: saved.value };
        }
        if (command === "userSetSettings") {
          return profile("createSetting", { key: PROFILE_KEY, value: params.settings.fileKey });
        }
        return this.call(command, scopedParams(address, command, params));
      };
    }

    // Only the explicit "Add index" action may request this second permission
    // and enqueue a download. Never add the Lockrs mentioned by the directory.
    async explore(add = false) {
      const address = this.directory;
      check(cipher.isLockrAddress(address) && address !== this.address, "This manager has no index configured.");
      if (!await this.allow(DIRECTORY, add)) return null;
      const ready = async () => matches((await this.call("mergerSiteList", [true]))[address], address, DIRECTORY);
      if (!await ready()) {
        if (!add) return null;
        await this.call("mergerSiteAdd", [address]);
        for (let attempt = 0; !await ready(); attempt++) {
          check(attempt < 20, "Still looking for the index. Try Refresh when a peer is available.");
          await new Promise(resolve => setTimeout(resolve, 500));
        }
      }
      const read = path => this.call("fileGet", [mergedPath(DIRECTORY, address, path), false]);
      const root = JSON.parse(await read("content.json"));
      const file = root?.files?.["lockrs.json"];
      check(root?.address === address && root.merged_type === DIRECTORY && Number.isSafeInteger(file?.size) &&
        file.size > 0 && file.size <= INDEX_LIMIT, "Waiting for a signed Lockr index. Try Refresh.");
      const raw = await read("lockrs.json");
      check(typeof raw === "string" && raw.length <= file.size, "Index download incomplete. Try Refresh.");
      const bytes = encoder.encode(raw);
      check(bytes.length === file.size && cipher.sha512(bytes) === file.sha512, "Index changed. Try Refresh.");
      return parseDirectory(raw);
    }
  }

  return { Manager, parseDirectory };
})();

if (typeof module !== "undefined") module.exports = Spaces;
