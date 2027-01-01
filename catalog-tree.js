"use strict";

// EpixNet signs at most sixteen first-level optional pages. Each deeper
// descriptor belongs to the canonical epix_index in its immediate parent.
const CatalogTree = (() => {
  const cipher = typeof FileCrypto !== "undefined" ? FileCrypto : require("./vendor/crypto.js");
  const encoder = new TextEncoder();
  const pageLimit = 512 * 1024;
  const documentLimit = 8 * 1024 * 1024;
  const directLimit = 1024;
  const digits = "0123456789abcdef";
  const path = /^pages\/lockr-[0-9a-f]{1,64}\.json$/;
  const hash = /^[0-9a-f]{64}$/;
  const physical = prefix => "pages/lockr-" + prefix + ".json";
  const keyFor = (name, i) => i ? name + "#" + i : name;
  const index = children => JSON.stringify({ epix_index: 1, files_optional: children });
  const leaf = (key, count, text) => JSON.stringify({ [key]: { count, text } });

  function check(ok) {
    if (!ok) throw new Error("Invalid signed Lockr page. Refresh this Lockr.");
  }

  function exists(declarations) {
    for (const digit of digits) {
      if (Object.hasOwn(declarations, physical(digit))) return true;
    }
    return false;
  }

  // Reserve space for the key, count and JSON framing. EpixNet parses even
  // leaf pages as UTF-8 JSON, so never split a character across two pages.
  function split(text) {
    if (text.length <= pageLimit && encoder.encode(JSON.stringify(text)).length <= pageLimit - 256) {
      return [text];
    }
    let middle = Math.floor(text.length / 2);
    if (text.codePointAt(middle - 1) > 0xffff) middle++;
    return [...split(text.slice(0, middle)), ...split(text.slice(middle))];
  }

  function fragments(name, raw) {
    check(typeof name === "string" && name.length <= 128 && !name.includes("#"));
    check(typeof raw === "string" && raw.length > 0 && encoder.encode(raw).length <= documentLimit);
    const parts = split(raw);
    return parts.map((text, i) => {
      const key = keyFor(name, i);
      return { route: cipher.digest(key), raw: leaf(key, parts.length, text) };
    });
  }

  function describe(raw) {
    const bytes = encoder.encode(raw);
    check(bytes.length <= pageLimit);
    return { b3: cipher.blake3(bytes), sha512: cipher.sha512(bytes), size: bytes.length };
  }

  // One document fragment per leaf keeps unrelated metadata off a visitor's
  // download path. A full digest collision fails before replacing any files.
  function writeLevel(pages, rows, prefix) {
    check(prefix.length < 64);
    const buckets = new Map();
    for (const row of rows) {
      const digit = row.route[prefix.length];
      if (!buckets.has(digit)) buckets.set(digit, []);
      buckets.get(digit).push(row);
    }
    const children = {};
    for (const digit of digits) {
      const bucket = buckets.get(digit);
      if (!bucket) continue;
      const next = prefix + digit;
      const name = physical(next);
      const raw = bucket.length === 1 ? bucket[0].raw : writeLevel(pages, bucket, next);
      pages.set(name, raw);
      if (prefix) children[name] = describe(raw);
    }
    return index(children);
  }

  function pack(docs, directory) {
    if (docs.size <= directLimit) {
      delete directory.tree;
      return;
    }
    const rows = [];
    const pages = new Map();
    for (const [name, raw] of docs) {
      if (name.startsWith("data/permissions/")) pages.set(name, raw);
      else rows.push(...fragments(name, raw));
    }
    writeLevel(pages, rows, "");
    docs.clear();
    for (const [name, raw] of pages) docs.set(name, raw);
    directory.tree = 1;
  }

  function descriptor(info) {
    check(info && Object.keys(info).length === 3 && typeof info.b3 === "string" && hash.test(info.b3) &&
      typeof info.sha512 === "string" && hash.test(info.sha512) && Number.isSafeInteger(info.size) &&
      info.size > 0 && info.size <= pageLimit);
    return { b3: info.b3, sha512: info.sha512, size: info.size };
  }

  // Re-encode in EpixNet's sorted, whitespace-free format. This rejects
  // duplicate keys, extra fields and children outside the current branch.
  function childrenOf(raw, entries, prefix) {
    check(prefix.length < 64 && entries && typeof entries === "object");
    const children = {};
    for (const digit of digits) {
      const name = physical(prefix + digit);
      if (Object.hasOwn(entries, name)) children[name] = descriptor(entries[name]);
    }
    check(Object.keys(children).length > 0 && index(children) === raw);
    return children;
  }

  function fragment(raw, data, key, prefix) {
    const [name] = Object.keys(data);
    check(name && cipher.digest(name).startsWith(prefix));
    const { count, text } = data[name];
    check(Number.isInteger(count) && count > 0 && count <= 256 &&
      typeof text === "string" && text.length > 0 && leaf(name, count, text) === raw);
    return name === key ? { count, text } : null;
  }

  async function seek(key, declarations, readRaw) {
    const route = cipher.digest(key);
    let table = declarations;
    for (let depth = 1; depth <= route.length; depth++) {
      const prefix = route.slice(0, depth);
      const name = physical(prefix);
      if (!Object.hasOwn(table, name)) return null;
      const info = descriptor(table[name]);
      const raw = await readRaw(name, info);
      check(typeof raw === "string" && raw.length <= info.size && cipher.blake3(encoder.encode(raw)) === info.b3);
      const data = JSON.parse(raw);
      if (data.epix_index !== 1) return fragment(raw, data, key, prefix);
      table = childrenOf(raw, data.files_optional, prefix);
    }
    throw new Error("Invalid Lockr page depth.");
  }

  // readRaw verifies the signed SHA-512 and byte length of each physical
  // file. An absent logical key is distinct from a missing signed fragment.
  async function read(name, declarations, readRaw) {
    if (Object.hasOwn(declarations, name)) return readRaw(name, declarations[name]);
    const first = await seek(name, declarations, readRaw);
    if (!first) return null;
    const parts = [first.text];
    let length = first.text.length;
    for (let i = 1; i < first.count; i++) {
      const part = await seek(keyFor(name, i), declarations, readRaw);
      check(part?.count === first.count);
      length += part.text.length;
      check(length <= documentLimit);
      parts.push(part.text);
    }
    const raw = parts.join("");
    check(encoder.encode(raw).length <= documentLimit);
    return raw;
  }

  return { pack, read, exists, path };
})();

if (typeof module !== "undefined") module.exports = CatalogTree;
