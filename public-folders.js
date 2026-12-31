"use strict";

const PublicFolders = (() => {
  const encryptedFields = new Set(["id", "object", "size", "created", "envelope", "sealed", "layout", "sha512", "auxiliary"]);
  const isId = value => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
  const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);

  function check(ok, message) {
    if (!ok) throw new Error(message);
  }

  function siblingKey(parent, name) {
    check(typeof name === "string" && name.length <= 60 && !["", ".", ".."].includes(name.trim()) &&
      !/[\\/\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(name),
      "Choose a valid public folder name of up to 60 characters.");
    return (parent ?? "") + "/" + name.trim().toLowerCase().normalize("NFC");
  }

  function collect(folders) {
    check(Array.isArray(folders), "Invalid public folder list.");
    const byId = new Map();
    const names = new Set();
    for (const folder of folders) {
      check(isRecord(folder) && Object.keys(folder).length === 3 &&
        ["id", "parent", "name"].every(key => Object.hasOwn(folder, key)), "Invalid public folder.");
      const { id, name, parent } = folder;
      check(isId(id) && !byId.has(id), "Invalid or duplicate public folder ID.");
      check(parent === null || isId(parent), "Invalid public folder parent.");
      const key = siblingKey(parent, name);
      check(!names.has(key), "A public folder with that name already exists here.");
      names.add(key);
      byId.set(id, { id, name, parent });
    }
    return byId;
  }

  // Stop after eight lookups even for an untrusted hierarchy. The catalog
  // can list children first, so validate all routes after collecting IDs.
  function ancestors(byId, id) {
    const chain = [];
    while (id !== null) {
      check(chain.length < 8, "Public folders can be nested up to eight levels.");
      const folder = byId.get(id);
      check(folder, "Unknown public folder.");
      check(!chain.includes(folder), "A public folder cannot contain itself.");
      chain.push(folder);
      id = folder.parent;
    }
    return chain.reverse();
  }

  function validateFiles(files, folders) {
    const ids = new Set();
    for (const file of files) {
      check(isRecord(file) && isId(file.id) && !folders.has(file.id) && !ids.has(file.id),
        "Invalid or duplicate file or public folder ID.");
      ids.add(file.id);
      if (Object.hasOwn(file, "envelope") || Object.hasOwn(file, "sealed")) {
        check(Object.keys(file).every(key => encryptedFields.has(key)) &&
          (!Object.hasOwn(file, "auxiliary") || isId(file.auxiliary)),
          "Encrypted files cannot expose a public folder or plaintext metadata.");
      } else {
        check(!Object.hasOwn(file, "path"), "Public files must use a folder ID.");
        if (Object.hasOwn(file, "folder")) {
          check(file.folder === null || folders.has(file.folder), "Unknown public folder.");
        }
      }
    }
  }

  function index(catalog) {
    check(isRecord(catalog) && Array.isArray(catalog.files), "Invalid public file list.");
    const folders = collect(Object.hasOwn(catalog, "folders") ? catalog.folders : []);
    for (const id of folders.keys()) ancestors(folders, id);
    validateFiles(catalog.files, folders);
    return {
      path(folderId = null) {
        return ancestors(folders, folderId).map(({ id, name }) => ({ id, name }));
      }
    };
  }

  return { index };
})();

if (typeof module !== "undefined") module.exports = PublicFolders;
