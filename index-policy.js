"use strict";

// EpixNet verifies the signed directory policy, active linked signers and
// removal evidence. The manager never reads legacy listing or voter files.
const IndexPolicy = (() => {
  const Registry = typeof RemovalRegistry !== "undefined" ? RemovalRegistry : require("./vendor/RemovalRegistry.js");
  const cipher = typeof FileCrypto !== "undefined" ? FileCrypto : require("./vendor/crypto.js");
  const acl = typeof Access !== "undefined" ? Access : require("./access.js");
  const reasons = Object.freeze({ malware: "Malware", abuse: "Abuse or exploitation", scam: "Scam or phishing", keep: "Keep listed" });
  const targetKey = address => Registry.targetKey("epix-xite-removal-v1", "address", address);
  const minimum = 10;
  const percent = 75;

  function check(ok, message = "Could not verify the Lockr index. Update EpixNet and try again.") {
    if (!ok) throw new Error(message);
  }

  // The immutable ID follows a file through moves and renames. A different
  // source with the same ID is independent. EpixNet binds the signed vote
  // to this particular directory.
  function fileKey(address, itemId) {
    check(cipher.isLockrAddress(address) && typeof itemId === "string" && /^[a-f0-9]{32}$/.test(itemId));
    return Registry.targetKey("epix-xite-removal-v1", "item", { address, itemId });
  }

  function project(result, own) {
    check(result?.version === 1 && result.minimum === minimum && result.percent === percent &&
      Array.isArray(result.entries) && result.entries.length <= 8192 && result.counts &&
      typeof result.counts === "object" && !Array.isArray(result.counts));
    const { moderation = true, canSetModeration = false } = result;
    check(typeof moderation === "boolean" && typeof canSetModeration === "boolean");
    const counts = new Map(Object.entries(result.counts));
    for (const [key, count] of counts) {
      check(/^[0-9a-f]{64}$/.test(key) && Number.isSafeInteger(count?.total) && count.total >= 0 &&
        Number.isSafeInteger(count.remove) && count.remove >= 0 && count.remove <= count.total &&
        (count.own === null || Object.hasOwn(reasons, count.own)) && typeof count.removed === "boolean");
      check(count.removed || count.remove < minimum || count.remove * 100 < count.total * percent);
    }
    const visible = new Map();
    for (const item of result.entries) {
      if (item?.slot !== "listing") continue;
      const { address, xid, key, value } = item;
      check(cipher.isLockrAddress(address) && targetKey(address) === key);
      if (counts.get(key)?.removed || !acl.isName(xid) || !acl.validLabel(value?.name, 60)) continue;
      if (!visible.has(key) || xid === own) visible.set(key, { address, name: value.name, xid });
    }
    return { entries: [...visible.values()], counts, moderation, canSetModeration, itemVotes: result.itemVotes === true };
  }

  async function siteFor(call, address) {
    const site = (await call("mergerSiteList", [true]))[address];
    check(site?.address === address && site.content?.address === address &&
      site.content.merged_type === "EpixLockrIndex" && site.settings?.serving === true);
    return site;
  }

  function sameIdentity(before, current) {
    check(before && current && before.xid_directory === current.xid_directory &&
      before.auth_address === current.auth_address && before.cert_user_id === current.cert_user_id,
      "The selected xID changed. Refresh to retry.");
  }

  async function setVoting(call, address, inner_path, state, enabled) {
    check(state.canSetModeration && enabled === !state.moderation, "Only the index owner can change voting.");
    await siteFor(call, address);
    const saved = await call("communityIndexSetModeration", { inner_path, enabled, expected: state.moderation });
    check(saved === "ok", "Could not confirm the voting setting. Refresh the index.");
    try {
      return await call("sitePublish", { inner_path, sign: false }) === "ok";
    } catch {
      return false;
    }
  }

  async function read(call, address) {
    check(cipher.isLockrAddress(address));
    const inner_path = "merged-EpixLockrIndex/" + address + "/content.json";
    const site = await siteFor(call, address);
    const result = await call("communityIndexList", { inner_path });
    sameIdentity(site, await siteFor(call, address));
    const state = project(result, site.xid_directory);

    async function write(command, params) {
      check(acl.isName(site.xid_directory) && cipher.isLockrAddress(site.auth_address), "Select a linked xID first.");
      sameIdentity(site, await siteFor(call, address));
      const saved = await call(command, { inner_path, ...params });
      check(saved === "ok", "Could not confirm this change. Refresh to check the index.");
    }
    return {
      ...state, site,
      setModeration(enabled) {
        return setVoting(call, address, inner_path, state, enabled);
      },
      vote(target, reason) {
        check(state.moderation, "Community voting is off for this index.");
        check(Object.hasOwn(reasons, reason) && state.entries.some(item => item.address === target));
        return write("communityIndexVote", { address: target, reason });
      },
      voteFile(address, itemId, reason) {
        check(state.moderation, "Community voting is off for this index.");
        check(state.itemVotes && Object.hasOwn(reasons, reason));
        check(state.entries.some(item => item.address === address), "This listing is no longer available.");
        const ballot = state.counts.get(fileKey(address, itemId));
        check(!ballot?.removed, "This file is no longer listed.");
        check(!ballot?.own, "This xID already voted on this file.");
        return write("communityIndexVote", { address, itemId, reason });
      },
      publish(target, name) {
        check(cipher.isLockrAddress(target) && (name === null || acl.validLabel(name, 60)));
        check(!state.counts.get(targetKey(target))?.removed, "This address is no longer listed.");
        return write("communityIndexPut", { address: target, slot: "listing", value: name === null ? null : { name } });
      }
    };
  }

  return { targetKey, fileKey, minimum, percent, reasons, read, project, sameIdentity };
})();

if (typeof module !== "undefined") module.exports = IndexPolicy;
