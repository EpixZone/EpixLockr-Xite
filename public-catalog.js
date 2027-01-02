"use strict";

// Explore reads a signed public directory on demand. It has no owner session,
// decryption keys, lookup-table reader or route to the file contents.
const PublicCatalog = (() => {
  const cipher = typeof FileCrypto !== "undefined" ? FileCrypto : require("./vendor/crypto.js");
  const storage = typeof FolderStore !== "undefined" ? FolderStore : require("./folder-store.js");
  const tree = typeof PublicFolders !== "undefined" ? PublicFolders : require("./public-folders.js");
  const media = (typeof Files !== "undefined" ? Files : require("./library.js")).media;
  const directory = "data/catalog.json";
  const limit = 8 * 1024 * 1024;
  const encoder = new TextEncoder();
  const id = value => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
  const record = value => value && typeof value === "object" && !Array.isArray(value);

  function check(ok, message = "Invalid public Lockr directory.") {
    if (!ok) throw new Error(message);
  }

  function parse(raw) {
    try { return JSON.parse(raw); }
    catch { throw new Error("Unreadable public Lockr directory."); }
  }

  function title(value, maximum) {
    return typeof value === "string" && value.length <= maximum && !["", ".", ".."].includes(value.trim()) &&
      !/[\\/<>\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value);
  }

  function declaration(info) {
    check(record(info) && Number.isSafeInteger(info.size) && info.size > 0 && info.size <= limit);
    check(typeof info.sha512 === "string" && /^[0-9a-f]{64}$/.test(info.sha512));
    return { size: info.size, sha512: info.sha512 };
  }

  // max_bytes on a Cors root read asks EpixNet for the accepted, signed
  // manifest. Only the initial user action can bootstrap a missing Xite.
  async function manifest(call, address, requestGrant) {
    if (requestGrant) {
      check(await call("corsPermission", [address]) === "ok", "Access to this Lockr was not granted.");
    } else {
      const permissions = (await call("siteInfo"))?.settings?.permissions;
      check(Array.isArray(permissions) && permissions.includes("Cors:" + address), "No existing Lockr grant.");
    }
    const raw = await call("fileGet", {
      inner_path: "cors-" + address + "/content.json", max_bytes: limit, required: requestGrant
    });
    check(typeof raw === "string" && raw.length <= limit, "Signed Lockr manifest unavailable.");
    const bytes = encoder.encode(raw);
    check(bytes.length <= limit);
    const root = parse(raw);
    check(root?.address === address && !root.lockr_manager && (!root.merged_type || root.merged_type === "EpixLockr"));
    check(!Object.hasOwn(root, "inner_path") || root.inner_path === "content.json");
    check(record(root.files) && (!Object.hasOwn(root, "files_optional") || record(root.files_optional)));
    check(!Object.hasOwn(root.files_optional || {}, directory));
    return { root, revision: cipher.sha512(bytes) };
  }

  async function readDirectory(read, info, local) {
    const options = { inner_path: directory, max_bytes: info.size };
    if (!local) check(await read("fileNeed", options) === "ok", "Waiting for the public directory.");
    const raw = await read("fileGet", { ...options, required: false });
    check(typeof raw === "string" && raw.length <= info.size, "Public directory unavailable.");
    const bytes = encoder.encode(raw);
    check(bytes.length === info.size && cipher.sha512(bytes) === info.sha512, "The public directory changed. Reopen it.");
    const data = parse(raw);
    check(data?.version === 1 && Array.isArray(data.files) && data.files.length <= 100000);
    check(!Object.hasOwn(data, "indexed") || typeof data.indexed === "boolean");
    return data;
  }

  // Keep only the selected object's signed storage details for the viewer.
  // Never follow thumbnails, other tracks or paths supplied by the source.
  function previewStorage(entry, type) {
    if (!/^(?:audio\/|video\/|image\/|application\/pdf$)/.test(type)) return;
    if (typeof entry.sha512 !== "string" || !/^[0-9a-f]{64}$/.test(entry.sha512)) return;
    const { layout, sha512, object } = entry;
    if (layout === 3 && object === undefined) return { layout, sha512 };
    if (layout === 4 && (object === undefined || id(object))) return { layout, sha512, object: object ?? entry.id };
  }

  // A shared root page or a legacy catalog can contain encrypted entries
  // alongside public ones. Only public rows can provide preview metadata.
  function publicRows(entries, folders, selected) {
    const seen = new Set();
    const result = [];
    for (const entry of entries) {
      check(record(entry) && id(entry.id) && !seen.has(entry.id) && !folders.has(entry.id));
      seen.add(entry.id);
      if (["envelope", "sealed", "auxiliary"].some(key => Object.hasOwn(entry, key))) continue;
      const folder = entry.folder ?? null;
      check(folder === null || folders.has(folder));
      check(selected === undefined || folder === selected, "File listed in the wrong public folder.");
      check(!Object.hasOwn(entry, "path") && title(entry.name, 255));
      check(Number.isSafeInteger(entry.size) && entry.size > 0);
      const row = { id: entry.id, name: entry.name, size: entry.size, type: media(entry.type, entry.name), folder };
      if (Object.hasOwn(entry, "creator")) {
        row.claim = { id: row.id, name: row.name, size: row.size, type: entry.type, layout: entry.layout,
          sha512: entry.sha512, creator: entry.creator };
      }
      const preview = previewStorage(entry, row.type);
      if (preview) row.preview = Object.freeze(preview);
      result.push(row);
    }
    return result;
  }

  function legacy(data, folders) {
    const rows = publicRows(data.files, folders);
    return {
      hasUnfiled: rows.some(row => row.folder === null),
      async files(folder = null) {
        check(folder === null || folders.has(folder), "Unknown public folder.");
        return rows.filter(row => row.folder === folder).map(row => ({ ...row }));
      }
    };
  }

  function indexed(data, folders, root, read, local) {
    check(!data.files.length && !data.access && !data.memberships && Array.isArray(data.pages) && data.pages.length <= 100000);
    const declarations = Object.create(null);
    for (const token of data.pages) {
      check(id(token));
      const path = storage.page(token);
      check(!Object.hasOwn(declarations, path) && !Object.hasOwn(root.files, path));
      declarations[path] = declaration(root.files_optional?.[path]);
    }
    return {
      hasUnfiled: Object.hasOwn(declarations, storage.page(storage.tokenFor(null, "public"))),
      async files(folder = null) {
        check(folder === null || folders.has(folder), "Unknown public folder.");
        // A caller can select a public folder ID, never a signed page token.
        const path = storage.page(storage.tokenFor(folder, "public"));
        if (!Object.hasOwn(declarations, path)) return [];
        const raw = await storage.read(read, declarations, path, local);
        let rows;
        try { rows = storage.rows(raw); }
        catch { throw new Error("Invalid public folder listing."); }
        return publicRows(rows, folders, folder);
      }
    };
  }

  async function open(call, address, requestGrant = true) {
    check(cipher.isLockrAddress(address) && typeof requestGrant === "boolean", "Invalid Lockr address or grant option.");
    const { root, revision } = await manifest(call, address, requestGrant);
    const read = (command, options) => call(command, { ...options, inner_path: "cors-" + address + "/" + options.inner_path });
    const data = await readDirectory(read, declaration(root.files[directory]), !requestGrant);
    const folders = Object.hasOwn(data, "folders") ? data.folders : [];
    check(Array.isArray(folders) && folders.length <= 100000);
    tree.index({ folders, files: [] });
    const ids = new Set();
    for (const folder of folders) {
      check(title(folder.name, 60));
      ids.add(folder.id);
    }
    const listing = data.indexed ? indexed(data, ids, root, read, !requestGrant) : legacy(data, ids);
    return { folders, revision, modified: root.modified, ...listing };
  }

  return { open };
})();

if (typeof module !== "undefined") module.exports = PublicCatalog;
