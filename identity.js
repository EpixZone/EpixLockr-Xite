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
  const KEY = "epix-files/1/x-wing";
  const COMMENT = "epix-files/1/comment";
  const changed = "The selected xID or Lockr changed. Refresh and try again.";
  const { isName } = acl;
  const isSigner = value => cipher.isLockrAddress(value) && value.length === 43;
  const cert = name => name.slice(0, -5) + "@xid.epix";
  const path = name => USERS + "/" + name + "/";

  function check(ok, message = "Invalid signed xID data.") {
    if (!ok) throw new Error(message);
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

  function validateText(address, room, text) {
    check(typeof text === "string" && text.length <= 4096 && encoder.encode(text).length <= 4096);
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

  async function verify(cmd, address, name, item) {
    check(typeof item.signature === "string" && /^[A-Za-z0-9+/]{87}=$/.test(item.signature));
    const valid = await cmd("ecdsaVerify", [payload(address, name, item), item.author, item.signature]);
    check(valid === true, "The xID signature did not match.");
  }

  async function verifyHistory(cmd, address, name, messages, keys) {
    const seen = new Set();
    for (const item of messages) {
      check(fields(item, ["author", "id", "room", "text", "sent_at", "signature"]) && keys.has(item.author));
      check(typeof item.id === "string" && /^[a-f0-9]{64}$/.test(item.id) && !seen.has(item.id));
      check(Number.isSafeInteger(item.sent_at) && item.sent_at > 0);
      seen.add(item.id);
      await verify(cmd, address, name, item);
      validateText(address, item.room, item.text);
    }
  }

  async function rulesFor(cmd, name) {
    const rules = await cmd("fileRules", [path(name) + "content.json"]);
    const issuers = rules?.cert_signers?.["xid.epix"];
    check(rules?.user_address === name && !rules.cert_signers_pattern &&
      Array.isArray(issuers) && issuers.length === 1 && issuers[0] === "chain" &&
      Array.isArray(rules.signers) && rules.signers.includes(name), "Check the Lockr's xID directory rules.");
  }

  function local(cmd, inner_path) {
    return cmd("fileGet", { inner_path, required: false, max_bytes: MAX_BYTES });
  }

  // Never sign over a missing file, an unsigned draft, or another app's data.
  async function documentFor(cmd, address, name, budget) {
    await rulesFor(cmd, name);
    const manifest = path(name) + "content.json";
    const root = await local(cmd, manifest);
    const raw = await local(cmd, path(name) + "data.json");
    if (root === null && raw === null) return { raw, messages: [] };
    check(typeof root === "string" && typeof raw === "string" && raw.length <= MAX_BYTES);
    const content = JSON.parse(root);
    const file = content?.files?.["data.json"];
    check(content?.address === address && content.inner_path === manifest &&
      content.cert_auth_type === "xid" && content.cert_user_id === cert(name) &&
      fields(content.files, ["data.json"]) && file?.size <= MAX_BYTES);
    const bytes = encoder.encode(raw);
    check(bytes.length === file.size && cipher.sha512(bytes) === file.sha512,
      "The xID data differs from its manifest. Refresh before posting.");
    const data = JSON.parse(raw);
    check(fields(data, ["version", "lockr", "xid", "messages"]) && data.version === 1 &&
      data.lockr === address && data.xid === name && Array.isArray(data.messages));
    check(data.messages.length <= MAX_MESSAGES && data.messages.length <= budget.messages && bytes.length <= budget.bytes);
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

  async function directoryNames(cmd, own, priority) {
    const names = new Set(own ? [own.name] : []);
    for (const name of priority) {
      if (isName(name) && names.size < MAX_DIRECTORIES) names.add(name);
    }
    const entries = await cmd("dirList", { inner_path: USERS, stats: true });
    check(Array.isArray(entries), "Could not list xID directories.");
    for (const entry of entries) {
      if (entry?.is_dir !== true || !isName(entry.name)) continue;
      if (names.size >= MAX_DIRECTORIES && !names.has(entry.name)) {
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

  async function post(cmd, address, site, { room, text }) {
    const own = selected(site, address);
    check(own, "Select a linked xID first.");
    const { name, author } = own;
    async function current() {
      const now = selected(await cmd("siteInfo"), address);
      check(now?.name === name && now.author === author, changed);
    }
    validateText(address, room, text);
    const budget = { messages: MAX_MESSAGES, bytes: MAX_BYTES };
    const { raw, messages } = await documentFor(cmd, address, name, budget);
    check(messages.length < MAX_MESSAGES, "This xID directory is full.");
    const keys = await linkedKeys(cmd, name);
    check(keys.get(author), "Select an active xID signer.");
    await verifyHistory(cmd, address, name, messages, keys);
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

  // A creator signs one revision, independently of anyone listing the file.
  // Never pass private names or types to the signing or verification command.
  const creatorScope = "epix-lockr-file-v1";
  const invalidProof = "The file signature did not match.";

  function validateRevision(address, file) {
    check(cipher.isLockrAddress(address) && [3, 4].includes(file.layout));
    check(typeof file.id === "string" && /^[a-f0-9]{32}$/.test(file.id));
    check(typeof file.sha512 === "string" && /^[a-f0-9]{64}$/.test(file.sha512));
    check(Number.isSafeInteger(file.size) && file.size > 0 && acl.validLabel(file.name, 255));
    check(file.type === undefined || (typeof file.type === "string" && file.type.length <= 160));
  }

  function creatorSubject(address, file) {
    validateRevision(address, file);
    const revision = cipher.digest(JSON.stringify([file.envelope ? "private" : "public",
      file.sha512, file.size, file.name, file.type || ""]));
    return { source: address, scope: creatorScope, id: file.id, revision };
  }

  // Only existing v1 xID proofs use this format. Never retry an invalid v2 proof as v1.
  function legacyPayload(address, file, { xid, author }) {
    validateRevision(address, file);
    const revision = [1, address, file.id, file.sha512, file.size];
    const labels = [file.name, file.type || ""];
    if (file.envelope) {
      return JSON.stringify(["Epix Lockr private file creator", ...revision,
        cipher.digest(JSON.stringify(labels)), xid, author]);
    }
    return JSON.stringify(["Epix Lockr file creator", ...revision, ...labels, xid, author]);
  }

  function checkXidProof({ xid, author, signature }) {
    check(isName(xid) && isSigner(author) && typeof signature === "string" &&
      /^[A-Za-z0-9+/]{87}=$/.test(signature) && btoa(atob(signature)) === signature, invalidProof);
  }

  async function verifyLegacyCreator(cmd, address, file, proof) {
    check(fields(proof, ["v", "xid", "author", "signature"]), invalidProof);
    checkXidProof(proof);
    const { xid, author, signature } = proof;
    const data = legacyPayload(address, file, proof);
    check(await cmd("ecdsaVerify", [data, author, signature]) === true, invalidProof);
    check((await linkedKeys(cmd, xid)).get(author), "The creator needs an active linked identity.");
    return xid;
  }

  function creatorLabel(proof) {
    check(proof?.v === 2, invalidProof);
    if (proof.kind === "wallet") {
      check(fields(proof, ["v", "kind", "account", "signature"]), invalidProof);
      const { account, signature } = proof;
      check(typeof account === "string" && /^0x[0-9a-f]{40}$/.test(account) && account !== "0x" + "0".repeat(40),
        invalidProof);
      check(typeof signature === "string" && /^0x[0-9a-f]{130}$/.test(signature), invalidProof);
      return account;
    }
    check(proof.kind === "xid" && fields(proof, ["v", "kind", "xid", "author", "signature"]), invalidProof);
    checkXidProof(proof);
    return proof.xid;
  }

  async function verifySubject(cmd, subject, proof) {
    const label = creatorLabel(proof);
    check(await cmd("creatorVerify", { subject, proof }) === true, invalidProof);
    return label;
  }

  // A paid delivery is already bound to the finalized order and the buyer's
  // own linked key. Verify the historical signer without requiring that the
  // creator still uses it. Never present this as a current xID badge.
  async function verifyReceipt(cmd, subject, proof) {
    const { source, scope, id, revision } = subject;
    creatorLabel(proof);
    const { xid, author, signature } = proof;
    const message = ["EpixNet creator proof v2", "Source: " + source, "Scope: " + scope,
      "Item: " + id, "Revision SHA-256: " + revision, "xID: " + xid, "Signer: " + author].join("\n");
    check(await cmd("ecdsaVerify", [message, author, signature]) === true, invalidProof);
  }

  async function verifyCreator(cmd, address, file) {
    const proof = file.creator;
    if (proof?.v === 1) return verifyLegacyCreator(cmd, address, file, proof);
    return verifySubject(cmd, creatorSubject(address, file), proof);
  }

  async function signCreator(cmd, address, site, file, kind) {
    check(kind === "xid" || kind === "wallet", "Choose a signing method.");
    const request = { kind, subject: creatorSubject(address, file) };
    const own = selected(site, address);
    if (kind === "xid") {
      check(own, "Select a linked xID first.");
      request.xid = own.name;
      request.author = own.author;
    }
    async function current() {
      const now = selected(await cmd("siteInfo"), address);
      check(now?.name === own?.name && now?.author === own?.author, changed);
    }
    await current();
    const proof = await cmd("wrapperCreatorSign", request);
    check(proof?.kind === kind && proof.v === 2, "Signing cancelled or unavailable.");
    if (kind === "xid") check(proof.xid === own.name && proof.author === own.author, changed);
    await verifyCreator(cmd, address, { ...file, creator: proof });
    await current();
    return proof;
  }

  return { read, post, isName, lookup, directory, creatorScope, creatorSubject, verifySubject, verifyReceipt, verifyCreator, signCreator };
})();

if (typeof module !== "undefined") module.exports = LockrIdentity;
