"use strict";

// The index is optional. Policy reads and writes never target a listed Xite.
const IndexPolicy = (() => {
  const Registry = typeof RemovalRegistry !== "undefined" ? RemovalRegistry : require("./vendor/RemovalRegistry.js");
  const cipher = typeof FileCrypto !== "undefined" ? FileCrypto : require("./vendor/crypto.js");
  const identity = typeof LockrIdentity !== "undefined" ? LockrIdentity : require("./identity.js");
  const policyId = "epix-xite-removal-v1";
  const type = "EpixLockrIndex";
  const reasons = Object.freeze({ malware: "Malware", abuse: "Abuse or exploitation", scam: "Scam or phishing", keep: "Keep listed" });
  const hash = /^[0-9a-f]{64}$/;
  const minimum = 10;
  const percent = 75;
  const encoder = new TextEncoder();
  const targetKey = address => Registry.targetKey(policyId, "address", address);

  function check(ok, message = "Could not verify index moderation. Refresh to try again.") {
    if (!ok) throw new Error(message);
  }

  // Ballots are signed for the index and the canonical address commitment.
  // Count a verified xID once even when it uses multiple linked identities.
  function tally(votes, own) {
    const totals = new Map();
    for (const { name, removedKey, reason } of votes) {
      if (!identity.isName(name) || !Object.hasOwn(reasons, reason) || !hash.test(removedKey)) continue;
      if (!totals.has(removedKey)) totals.set(removedKey, new Map());
      const voters = totals.get(removedKey);
      if (!voters.has(name)) voters.set(name, reason);
    }
    const counts = new Map();
    for (const [key, voters] of totals) {
      let remove = 0;
      for (const reason of voters.values()) if (reason !== "keep") remove++;
      const total = voters.size;
      counts.set(key, { remove, total, own: voters.get(own),
        removed: remove >= minimum && 100 * remove >= percent * total });
    }
    return counts;
  }

  // Require the signed, complete registry even when no one has reported a
  // listing. Only the verified index manifest supplies its checkpoint.
  function registryFor(root, raw) {
    const config = root.settings?.removals;
    check(config?.policyId === policyId && config.snapshot === "removals.json");
    const registry = new Registry({ policyId, authority: root.address });
    check(registry.accept(raw, { trustedCheckpoint: config.checkpoint }).ok);
    check(registry.records.every(record => record.subjectKind === "address" && record.action === "remove"));
    return registry;
  }

  function validateFloor(floor, checkpoint) {
    if (floor === undefined) return [];
    check(Number.isSafeInteger(floor?.sequence) && floor.sequence >= 1 && hash.test(floor.root));
    check(floor.sequence < checkpoint.sequence ||
      (floor.sequence === checkpoint.sequence && floor.root === checkpoint.root), "The index is out of date. Refresh to retry.");
    check(Array.isArray(floor.keys) && floor.keys.length <= Registry.MAX_RECORDS &&
      floor.keys.every(key => typeof key === "string" && hash.test(key)));
    return floor.keys;
  }

  // Persist only hashes and a rollback floor. A local preference can hide a
  // listing here but can never serve as proof to another peer or publisher.
  class History {
    constructor(address) {
      this.key = "lockrModeration_" + address;
    }

    async remember(call, checkpoint, decisions) {
      const storage = await call("wrapperGetLocalStorage", []) ?? {};
      check(typeof storage === "object" && !Array.isArray(storage));
      const prior = storage[this.key];
      const keys = new Set([...validateFloor(this.last, checkpoint), ...validateFloor(prior, checkpoint), ...decisions]);
      check(keys.size <= Registry.MAX_RECORDS);
      const floor = { sequence: checkpoint.sequence, root: checkpoint.root, keys: [...keys].sort() };
      if (JSON.stringify(floor) !== JSON.stringify(prior)) {
        await call("wrapperSetLocalStorage", { ...storage, [this.key]: floor });
      }
      this.last = floor;
      return keys;
    }
  }

  function requireIndex(site, address) {
    check(site?.address === address && site.content?.address === address &&
      site.content.merged_type === type && site.settings?.serving === true, "Reconnect to the signed Lockr index.");
    return site;
  }

  async function readRoot(cmd, address) {
    const raw = await cmd("manifestGetVerified", { inner_path: "content.json", max_bytes: 1024 * 1024 });
    check(typeof raw === "string", "Update EpixNet to verify the Lockr index.");
    const root = JSON.parse(raw);
    check(root?.address === address && root.merged_type === type && root.includes?.["data/users/content.json"]);
    return { raw, root };
  }

  async function readSigned(cmd, root, inner_path, max) {
    const file = root.files?.[inner_path];
    check(Number.isSafeInteger(file?.size) && file.size > 0 && file.size <= max && hash.test(file.sha512));
    const raw = await cmd("fileGet", { inner_path, required: false, max_bytes: file.size });
    check(typeof raw === "string" && raw.length <= file.size);
    const bytes = encoder.encode(raw);
    check(bytes.length === file.size && cipher.sha512(bytes) === file.sha512, "Index changed. Try Refresh.");
    return raw;
  }

  async function read(cmd, address, parseDirectory) {
    const site = requireIndex(await cmd("siteInfo"), address);
    const { raw, root } = await readRoot(cmd, address);
    const snapshot = await readSigned(cmd, root, "removals.json", Registry.MAX_BYTES);
    const registry = registryFor(root, snapshot);
    const listings = await readSigned(cmd, root, "lockrs.json", 256 * 1024);
    check(root.settings.lockrsSha512 === root.files["lockrs.json"].sha512);
    const entries = parseDirectory(listings);
    const { votes, truncated } = await identity.readVotes(cmd, address, site);
    // A missing voter file can change the denominator. Do not settle a
    // removal, or expose a potentially removed listing, from a partial scan.
    check(!truncated, "Waiting for the index votes to sync and verify. Refresh to retry.");
    check((await readRoot(cmd, address)).raw === raw, "Index changed. Try Refresh.");
    const current = requireIndex(await cmd("siteInfo"), address);
    check(current.xid_directory === site.xid_directory && current.auth_address === site.auth_address &&
      current.cert_user_id === site.cert_user_id,
      "The selected xID changed. Refresh to retry.");
    return { site, root, rootSha512: cipher.sha512(encoder.encode(raw)), registry, entries,
      counts: tally(votes, site.xid_directory) };
  }

  function communityKeys({ entries, counts }) {
    return entries.map(item => targetKey(item.address)).filter(key => counts.get(key)?.removed);
  }

  async function project(state, history, call) {
    const { registry, entries } = state;
    const decisions = registry.records.map(item => item.removedKey).concat(communityKeys(state));
    const hidden = await history.remember(call, registry.checkpoint, decisions);
    return entries.filter(item => !hidden.has(targetKey(item.address)));
  }

  // Delegate only the signed index and voter paths. The reporting dialog
  // has no access to an owner's signing key, the catalog or personal files.
  function commands(call, address) {
    const prefix = "merged-" + type + "/" + address + "/";
    let signer;
    return async (command, params = {}) => {
      if (command === "siteInfo") {
        signer = null;
        const site = requireIndex((await call("mergerSiteList", [true]))[address], address);
        signer = identity.indexSigner(site, address);
        return site;
      }
      if (command === "ecdsaSign") {
        check(Array.isArray(params) && params.length === 1 &&
          identity.votePayload(address, signer, params[0]), "Unsupported index operation.");
        return call(command, params);
      }
      if (["ecdsaVerify", "xidResolveName"].includes(command)) return call(command, params);
      const path = Array.isArray(params) ? params[0] : params.inner_path;
      const user = /^data\/users\/([a-z0-9-]+\.epix)\/(content|data)\.json$/.exec(path);
      const self = user && user[1] === signer?.name;
      const data = user?.[2] === "data";
      const manifest = user?.[2] === "content";
      const allowed = {
        manifestGetVerified: path === "content.json",
        dirList: path === "data/users" && params.stats === true,
        fileRules: manifest,
        fileGet: params.required === false && (data || manifest || path === "lockrs.json" || path === "removals.json"),
        fileWrite: self && data && Array.isArray(params),
        fileWriteSign: self && data && params.privatekey == null && typeof params.expected_base64 === "string",
        siteSign: self && manifest && params.privatekey == null,
        sitePublish: self && manifest && params.sign === false
      };
      check(allowed[command] === true, "Unsupported index operation.");
      const inner_path = prefix + path;
      if (manifest && command === "fileGet") {
        return call("manifestGetVerified", { inner_path, max_bytes: params.max_bytes });
      }
      return call(command, Array.isArray(params) ? [inner_path, ...params.slice(1)] : { ...params, inner_path });
    };
  }

  return { targetKey, minimum, percent, reasons, tally, History, commands, read, project, registryFor, communityKeys };
})();

if (typeof module !== "undefined") module.exports = IndexPolicy;
