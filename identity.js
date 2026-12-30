"use strict";

// A directory can be signed by its owner or a moderator. Bind every public
// message to the actual xID signer, even when several keys share a directory.
const LockrIdentity = (() => {
  const cipher = typeof FileCrypto !== "undefined" ? FileCrypto : require("./vendor/crypto.js");
  const acl = typeof Access !== "undefined" ? Access : require("./access.js");
  const encoder = new TextEncoder();
  const USERS = "data/users";
  const MAX_BYTES = 1024 * 1024;
  const MAX_MESSAGES = 256;
  const MAX_DIRECTORIES = 64;
  const MAX_VOTERS = 2048;
  const MAX_VOTES = 65_536;
  const VOTE_BATCH = 8;
  const KEY = "epix-files/1/x-wing";
  const COMMENT = "epix-files/1/comment";
  const REPORT = "epix-lockr-index/1/report";
  const changed = "The selected xID or Lockr changed. Refresh and try again.";
  const { isName } = acl;
  const isSigner = value => cipher.isLockrAddress(value) && value.length === 43;
  const cert = name => name.slice(0, -5) + "@xid.epix";
  const path = name => USERS + "/" + name + "/";

  // Bad public records can be discarded. A failed node request leaves
  // the result incomplete even if the other records are valid.
  class InvalidRecord extends Error {}

  function check(ok, message = "Invalid signed xID data.") {
    if (!ok) throw new InvalidRecord(message);
  }

  function fields(value, names) {
    return value && typeof value === "object" && Object.keys(value).length === names.length &&
      names.every(key => Object.hasOwn(value, key));
  }

  function selected(site, address) {
    check(cipher.isLockrAddress(address) && (site.content?.address || site.address) === address, changed);
    const { xid_directory: name, auth_address: author } = site;
    if (isName(name) && isSigner(author) && site.cert_user_id === cert(name)) return { name, author };
    return null;
  }

  function indexSigner(site, address) {
    check(site?.content?.merged_type === "EpixLockrIndex" && site.content.address === address &&
      site.address === address, "Choose the Lockr index before reporting.");
    return selected(site, address);
  }

  function lockrSigner(site, address) {
    check(site?.content?.merged_type !== "EpixLockrIndex", "Use index voting for this Xite.");
    return selected(site, address);
  }

  async function linkedKeys(cmd, name) {
    const snapshot = await cmd("xidResolveName", [name]);
    check(!snapshot?.error && snapshot?.name + "." + snapshot?.tld === name &&
      Array.isArray(snapshot.identities) && snapshot.identities.length <= 64, "Could not verify " + name + ".");
    const keys = new Map();
    for (const entry of snapshot.identities) {
      check(isSigner(entry?.address) && !keys.has(entry.address));
      keys.set(entry.address, entry.active === true && entry.revoked_at === 0 && entry.revoked_at_time === 0);
    }
    return keys;
  }

  function reportText(report) {
    check(fields(report, ["removedKey", "reason"]) && typeof report.removedKey === "string" &&
      /^[a-f0-9]{64}$/.test(report.removedKey) && ["malware", "abuse", "scam", "keep"].includes(report.reason),
      "Choose a valid report and reason.");
    return JSON.stringify({ removedKey: report.removedKey, reason: report.reason });
  }

  function validateText(address, room, text, index) {
    check(typeof text === "string" && text.length <= 4096 && encoder.encode(text).length <= 4096);
    if (index) {
      check(room === REPORT, "Unknown Lockr index message type.");
      const report = JSON.parse(text);
      check(reportText(report) === text);
      return report;
    }
    if (room === KEY) return check(cipher.validPublicKey(text), "Invalid file key.");
    check(room === COMMENT, "Unknown Lockr message type.");
    const item = JSON.parse(text);
    check(fields(item, ["hub", "file", "text"]) && item.hub === address && typeof item.file === "string" &&
      /^[a-f0-9]{32}$/.test(item.file) && acl.validLabel(item.text, 500), "Invalid Lockr comment.");
  }

  function payload(address, name, message) {
    const { author, id, room, text, sent_at } = message;
    return JSON.stringify(["Epix Lockr public message", 1, address, name, author, id, room, text, sent_at]);
  }

  function votePayload(address, voter, value) {
    if (!voter || typeof value !== "string" || value.length > 1024) return false;
    try {
      const [, , , , author, id, room, text, sent_at] = JSON.parse(value);
      const item = { author, id, room, text, sent_at, signature: null };
      inspect(address, item, new Set(), true);
      return author === voter.author && payload(address, voter.name, item) === value;
    } catch {
      return false;
    }
  }

  async function verify(cmd, address, name, item) {
    check(typeof item.signature === "string" && /^[A-Za-z0-9+/]{87}=$/.test(item.signature));
    const valid = await cmd("ecdsaVerify", [payload(address, name, item), item.author, item.signature]);
    if (typeof valid !== "boolean") throw new Error("Could not check the xID signature.");
    check(valid === true, "The xID signature did not match.");
  }

  function inspect(address, item, seen, index) {
    check(fields(item, ["author", "id", "room", "text", "sent_at", "signature"]) && isSigner(item.author));
    check(typeof item.id === "string" && /^[a-f0-9]{64}$/.test(item.id) && !seen.has(item.id));
    check(Number.isSafeInteger(item.sent_at) && item.sent_at > 0);
    return validateText(address, item.room, item.text, index);
  }

  async function verifyHistory(cmd, address, name, messages, keys, index = false) {
    const seen = new Set();
    const reports = new Set();
    for (const item of messages) {
      const report = inspect(address, item, seen, index);
      check(keys.has(item.author));
      await verify(cmd, address, name, item);
      seen.add(item.id);
      if (index) {
        check(!reports.has(report.removedKey), "Duplicate xID report.");
        reports.add(report.removedKey);
      }
    }
    return reports;
  }

  async function rulesFor(cmd, name) {
    const rules = await cmd("fileRules", [path(name) + "content.json"]);
    if (!rules?.user_address || rules.error) throw new Error("The xID directory rules are unavailable.");
    const issuers = rules?.cert_signers?.["xid.epix"];
    check(rules?.user_address === name && !rules.cert_signers_pattern &&
      Array.isArray(issuers) && issuers.length === 1 && issuers[0] === "chain" &&
      Array.isArray(rules.signers) && rules.signers.includes(name), "Check the Lockr's xID directory rules.");
  }

  function local(cmd, inner_path) {
    return cmd("fileGet", { inner_path, required: false, max_bytes: MAX_BYTES });
  }

  function declaration(root, address, name, manifest) {
    if (typeof root !== "string") throw new Error("The xID manifest is unavailable.");
    check(root.length <= MAX_BYTES);
    const content = JSON.parse(root);
    const file = content?.files?.["data.json"];
    check(content?.address === address && content.inner_path === manifest &&
      content.cert_auth_type === "xid" && content.cert_user_id === cert(name) &&
      fields(content.files, ["data.json"]) && Number.isSafeInteger(file?.size) && file.size > 0 &&
      file.size <= MAX_BYTES && typeof file.sha512 === "string" && /^[a-f0-9]{64}$/.test(file.sha512));
    return file;
  }

  // The index adapter reads manifests through manifestGetVerified. A null
  // response means no signed voter exists. Never make that assumption when
  // writing, where a leftover unsigned draft must prevent replacement.
  async function documentFor(cmd, address, name, budget, voter = false) {
    const manifest = path(name) + "content.json";
    const root = await local(cmd, manifest);
    if (voter && root === null) return { raw: null, messages: [] };
    const file = root === null ? null : declaration(root, address, name, manifest);
    await rulesFor(cmd, name);
    const raw = await local(cmd, path(name) + "data.json");
    if (root === null && raw === null) return { raw, messages: [] };
    if (!file || typeof raw !== "string") throw new Error("The xID data is incomplete.");
    check(raw.length <= MAX_BYTES);
    const bytes = encoder.encode(raw);
    if (bytes.length !== file.size || cipher.sha512(bytes) !== file.sha512) {
      throw new Error("The xID data differs from its manifest. Refresh before posting.");
    }
    const data = JSON.parse(raw);
    check(fields(data, ["version", "lockr", "xid", "messages"]) && data.version === 1 &&
      data.lockr === address && data.xid === name && Array.isArray(data.messages));
    check(data.messages.length <= MAX_MESSAGES);
    if (data.messages.length > budget.messages || bytes.length > budget.bytes) throw new Error("The xID scan limit was reached.");
    budget.messages -= data.messages.length;
    budget.bytes -= bytes.length;
    return { raw, messages: data.messages };
  }

  function append(view, name, own, keys, messages) {
    const authors = new Set();
    if (own?.name === name && keys.get(own.author)) authors.add(own.author);
    for (const { id, room, text, author, sent_at } of messages) {
      if (!keys.get(author)) continue;
      authors.add(author);
      view.public_messages.push({ id, room, text, author, display_name: name, sent_at, own: author === own?.author });
    }
    for (const author of authors) {
      view.profiles.push({ author, display_name: name, own: author === own?.author, xid: { name, status: "verified" } });
    }
  }

  async function lookup(cmd, address, site, name) {
    check(isName(name), "Enter a valid xID.");
    const own = selected(site, address);
    let keys;
    try {
      keys = await linkedKeys(cmd, name);
    } catch (error) {
      if (error.message === "name not found: " + name) throw new Error("No registered xID named " + name + ".");
      throw new Error("Could not verify " + name + ". Try again after reconnecting.");
    }
    check([...keys.values()].some(Boolean), "This xID has no active linked identities.");
    const { messages } = await documentFor(cmd, address, name, { messages: MAX_MESSAGES, bytes: MAX_BYTES });
    await verifyHistory(cmd, address, name, messages, keys);
    const view = { profiles: [], public_messages: [], keys };
    append(view, name, own, keys, messages);
    return view;
  }

  // EpixNet verifies the signed directory record. Also require an active
  // signer in the matching xID snapshot and reject the entire reply on conflict.
  async function directory(cmd, name, keys) {
    check(isName(name), "Enter a valid xID.");
    const reply = await cmd("xidKeyLookup", { name });
    check(fields(reply, ["name", "identities"]) && reply.name === name &&
      Array.isArray(reply.identities) && reply.identities.length <= 64);
    const active = keys ?? await linkedKeys(cmd, name);
    const found = new Map();
    for (const entry of reply.identities) {
      check(fields(entry, ["address", "encryption_key"]));
      const { address: author, encryption_key: key } = entry;
      check(isSigner(author) && active.get(author) && !found.has(author) && cipher.validPublicKey(key));
      found.set(author, { author, name, key, directory: true, fingerprint: cipher.fingerprint(key),
        display_name: name + " (verified)" });
    }
    return [...found.values()];
  }

  async function directoryNames(cmd, own, priority, limit = MAX_DIRECTORIES) {
    const names = new Set(own ? [own.name] : []);
    for (const name of priority) {
      if (isName(name) && names.size < limit) names.add(name);
    }
    const entries = await cmd("dirList", { inner_path: USERS, stats: true });
    check(Array.isArray(entries), "Could not list xID directories.");
    for (const entry of entries) {
      if (entry?.is_dir !== true || !isName(entry.name)) continue;
      if (names.size >= limit && !names.has(entry.name)) {
        return { names, truncated: true };
      }
      names.add(entry.name);
    }
    return { names, truncated: false };
  }

  async function read(cmd, address, site, priority = []) {
    const own = selected(site, address);
    const { names, truncated } = await directoryNames(cmd, own, priority);
    const view = { profiles: [], public_messages: [], truncated };
    const budget = { messages: 512, bytes: 8 * MAX_BYTES };
    for (const name of names) {
      try {
        const { messages } = await documentFor(cmd, address, name, budget);
        if (!messages.length && name !== own?.name) continue;
        const keys = await linkedKeys(cmd, name);
        await verifyHistory(cmd, address, name, messages, keys);
        append(view, name, own, keys, messages);
      } catch {
        // Exclude the whole directory. A partial history can hide a conflicting key.
        view.truncated = true;
      }
    }
    return view;
  }

  function malformed(error) {
    return error instanceof InvalidRecord || error instanceof SyntaxError;
  }

  // A report stands on its own signature. Only verified reports can
  // reserve an ID or a ballot, even if a bad row appears before them.
  async function voterHistory(cmd, address, name) {
    const result = { votes: [], truncated: false };
    let document;
    try {
      document = await documentFor(cmd, address, name, { bytes: MAX_BYTES, messages: MAX_MESSAGES }, true);
    } catch (error) {
      result.truncated = !malformed(error);
      return result;
    }
    let keys;
    const seen = new Set(), voted = new Set();
    for (const item of document.messages) {
      try {
        const { removedKey, reason } = inspect(address, item, seen, true);
        const { author, id, sent_at, signature } = item;
        if (voted.has(removedKey)) continue;
        await verify(cmd, address, name, item);
        // No chain lookup for malformed, unsigned or forged records.
        keys ??= await linkedKeys(cmd, name).catch(() => null);
        if (!keys) return { votes: [], truncated: true };
        if (!keys.get(author)) continue;
        seen.add(id);
        voted.add(removedKey);
        result.votes.push({ name, author, removedKey, reason, sent_at, id, signature });
      } catch (error) {
        if (!malformed(error)) result.truncated = true;
      }
    }
    return result;
  }

  async function readVotes(cmd, address, site) {
    indexSigner(site, address);
    const directories = await directoryNames(cmd, null, [], MAX_VOTERS).catch(() => null);
    if (!directories) return { votes: [], truncated: true };
    const names = [...directories.names];
    const result = { votes: [], truncated: directories.truncated };
    // Raw directories are released after each batch. Count only verified
    // ballots toward the result limit, so junk rows cannot exhaust it.
    for (let start = 0; start < names.length; start += VOTE_BATCH) {
      const batch = names.slice(start, start + VOTE_BATCH);
      const records = await Promise.all(batch.map(name => voterHistory(cmd, address, name)));
      for (const record of records) {
        if (result.votes.length + record.votes.length > MAX_VOTES) return { votes: result.votes, truncated: true };
        result.votes.push(...record.votes);
        if (record.truncated) result.truncated = true;
      }
    }
    return result;
  }

  function encode(raw) {
    const bytes = encoder.encode(raw);
    check(bytes.length <= MAX_BYTES, "This xID directory is full.");
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) {
      binary += String.fromCodePoint(...bytes.subarray(i, i + 8192));
    }
    return btoa(binary);
  }

  async function save(cmd, name, previous, raw, current) {
    const inner_path = path(name) + "data.json";
    const manifest = path(name) + "content.json";
    const content_base64 = encode(raw);
    if (previous !== null) {
      await current();
      const result = await cmd("fileWriteSign", { inner_path, content_base64, expected_base64: encode(previous) });
      check(result === "ok", "Could not update this xID. Refresh before retrying.");
      return;
    }
    // EpixNet's atomic replacement requires an existing file. On first use
    // recheck the draft on both sides of the write before signing it.
    check(await local(cmd, inner_path) === null && await local(cmd, manifest) === null, changed);
    await current();
    check(await cmd("fileWrite", [inner_path, content_base64]) === "ok", "Could not write xID data.");
    check(await local(cmd, inner_path) === raw && await local(cmd, manifest) === null, changed);
    await current();
    check(await cmd("siteSign", { inner_path: manifest, privatekey: null }) === "ok", "Could not sign xID data.");
  }

  async function publishMessage(cmd, address, site, { room, text }, index) {
    const signer = index ? indexSigner : lockrSigner;
    const own = signer(site, address);
    check(own, "Select a linked xID first.");
    const { name, author } = own;
    async function current() {
      const now = signer(await cmd("siteInfo"), address);
      check(now?.name === name && now.author === author, changed);
    }
    const report = validateText(address, room, text, index);
    const budget = { messages: MAX_MESSAGES, bytes: MAX_BYTES };
    const { raw, messages } = await documentFor(cmd, address, name, budget);
    check(messages.length < MAX_MESSAGES, "This xID directory is full.");
    const keys = await linkedKeys(cmd, name);
    check(keys.get(author), "Select an active xID signer.");
    const reports = await verifyHistory(cmd, address, name, messages, keys, index);
    if (index) check(!reports.has(report.removedKey), "This xID already voted on this listing.");
    const item = { author, id: acl.id() + acl.id(), room, text, sent_at: Math.floor(Date.now() / 1000) };
    await current();
    item.signature = await cmd("ecdsaSign", [payload(address, name, item)]);
    await verify(cmd, address, name, item);
    messages.push(item);
    await save(cmd, name, raw, JSON.stringify({ version: 1, lockr: address, xid: name, messages }), current);
    await current();
    const result = await cmd("sitePublish", { inner_path: path(name) + "content.json", sign: false }).catch(() => null);
    return { publish: { status: result === "ok" ? "published" : "local_only" } };
  }

  async function post(cmd, address, site, message) {
    return publishMessage(cmd, address, site, message, false);
  }

  async function vote(cmd, address, site, report) {
    const message = { room: REPORT, text: reportText(report) };
    return publishMessage(cmd, address, site, message, true);
  }

  return { read, post, readVotes, vote, indexSigner, votePayload, isName, lookup, directory };
})();

if (typeof module !== "undefined") module.exports = LockrIdentity;
