"use strict";

const Access = (() => {
  const address = /^epix1[023456789acdefghjklmnpqrstuvwxyz]{38}$/;
  const hex = /^[a-f0-9]{32}$/;
  const matches = (pattern, value) => typeof value === "string" && pattern.test(value);
  const isName = value => matches(/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?\.epix$/, value);
  const record = value => Object.prototype.toString.call(value) === "[object Object]";
  const empty = () => ({ v: 1, groups: [], folders: [], files: [], pins: {} });
  const id = () => Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, "0")).join("");

  function check(ok, message = "Invalid access policy.") {
    if (!ok) throw new Error(message);
  }

  function fields(value, keys, ...optional) {
    check(record(value));
    const extra = optional.filter(key => Object.hasOwn(value, key)).length;
    check(Object.keys(value).length === keys.length + extra &&
      keys.every(key => Object.hasOwn(value, key)));
  }

  // Reject C0 controls, DEL, and bidirectional formatting and isolate controls.
  function validLabel(value, limit) {
    if (typeof value !== "string" || value.length > limit || !value.trim()) return false;
    for (const character of value) {
      const code = character.codePointAt(0);
      if (code < 0x20 || code === 0x7f) return false;
      if (code >= 0x202a && code <= 0x202e) return false;
      if (code >= 0x2066 && code <= 0x2069) return false;
    }
    return true;
  }

  function name(value) {
    check(validLabel(value, 60) && ![".", ".."].includes(value.trim()) && !/[\\/]/u.test(value),
      "Choose a valid group or folder name of up to 60 characters.");
  }

  function unique(list, pattern) {
    check(Array.isArray(list), "Invalid or duplicate grant.");
    const ids = new Set(list);
    check(ids.size === list.length, "Invalid or duplicate grant.");
    for (const item of list) check(matches(pattern, item), "Invalid signer or group ID.");
    return ids;
  }

  function limit(count) {
    check(count <= 7, "Share with at most seven people, including inherited access.");
  }

  function checkFolderSize(count) {
    check(count <= 4096, "This folder is full. Choose another folder or create one. Each holds up to 4,096 files.");
  }

  function checkFolderCounts(items) {
    if (items.length <= 4096) return;
    const counts = new Map();
    for (const item of items) {
      const folder = item.folder ?? null;
      const total = (counts.get(folder) || 0) + 1;
      checkFolderSize(total);
      counts.set(folder, total);
    }
  }

  // Only the owner can read these names. A pin without a directory name
  // refers to a key announced on this Lockr, as in older policies.
  function checkPins(policy) {
    check(record(policy.pins));
    for (const [author, fingerprint] of Object.entries(policy.pins)) {
      check(matches(address, author) && matches(hex, fingerprint), "Invalid key fingerprint pin.");
    }
    if (!Object.hasOwn(policy, "directory")) return;
    check(record(policy.directory));
    for (const [author, xid] of Object.entries(policy.directory)) {
      check(Object.hasOwn(policy.pins, author) && isName(xid), "Invalid xID directory pin.");
    }
  }

  // Resolve by ID regardless of display order. One namespace prevents a folder,
  // group or file from silently replacing another rule during an edit.
  function index(policy) {
    fields(policy, ["v", "groups", "folders", "files", "pins"], "directory");
    check(policy.v === 1);
    checkPins(policy);
    check(Array.isArray(policy.files) && policy.files.length <= 100000, "Too many file rules.");
    checkFolderCounts(policy.files);
    const ids = new Set();
    const authors = new Set();
    function collect(items, keys, ...optional) {
      check(Array.isArray(items));
      const byId = new Map();
      for (const item of items) {
        fields(item, keys, ...optional);
        check(matches(hex, item.id) && !ids.has(item.id), "Invalid or duplicate access ID.");
        ids.add(item.id);
        byId.set(item.id, item);
        if (Object.hasOwn(item, "name")) name(item.name);
        const direct = Object.hasOwn(item, "members") ? item.members : item.people;
        unique(direct, address);
        limit(direct.length);
        for (const author of direct) authors.add(author);
        if (Object.hasOwn(item, "groups")) unique(item.groups, hex);
      }
      return byId;
    }
    const groups = collect(policy.groups, ["id", "name", "members"]);
    const folders = collect(policy.folders, ["id", "name", "parent", "people", "groups"]);
    const files = collect(policy.files, ["id", "folder", "people", "groups"], "exclude", "source");
    // These receipts belong only to the owner's encrypted policy. They let
    // a device distinguish its own imports from files created elsewhere.
    for (const file of files.values()) {
      if (!Object.hasOwn(file, "source")) continue;
      const { source } = file;
      fields(source, ["directory", "name", "revision"], "consume");
      check(!Object.hasOwn(source, "consume") || source.consume === true, "Invalid inbox cleanup rule.");
      check(matches(/^[0-9a-f]{64}$/, source.directory) && matches(/^[0-9a-f]{64}$/, source.revision) &&
        validLabel(source.name, 255) && !/[\/]/u.test(source.name), "Invalid local import record.");
    }
    return { authors, groups, folders, files };
  }

  function ancestors(view, folderId) {
    const chain = [];
    while (folderId !== null) {
      const folder = view.folders.get(folderId);
      check(folder, "Unknown folder.");
      check(!chain.includes(folder), "A folder cannot contain itself.");
      check(chain.length < 8, "Folders can be nested up to eight levels.");
      chain.push(folder);
      folderId = folder.parent;
    }
    return chain.reverse();
  }

  function route(view, folderId) {
    return ancestors(view, folderId).map(({ id, name }) => ({ id, name }));
  }

  // Only files can opt out. A temporarily removed folder grant may return,
  // so keep its exception without treating it as a grant that needs a key pin.
  function exclusions(view, grant) {
    if (!Object.hasOwn(grant, "exclude")) return;
    check(Object.hasOwn(grant, "folder"));
    const { exclude } = grant;
    fields(exclude, ["people", "groups"]);
    const people = unique(exclude.people, address);
    const groups = unique(exclude.groups, hex);
    for (const id of groups) check(view.groups.has(id), "Unknown group.");
    return { people, groups };
  }

  // Filter grants before expanding memberships. Another group or a separate
  // file grant can still give the same reader access.
  function addReaders(view, recipients, grant, exclude) {
    for (const author of grant.people) {
      if (!exclude?.people.has(author)) recipients.add(author);
    }
    for (const id of grant.groups) {
      const group = view.groups.get(id);
      check(group, "Unknown group.");
      if (exclude?.groups.has(id)) continue;
      for (const author of group.members) recipients.add(author);
    }
    limit(recipients.size);
  }

  // Grant may be a draft file or folder that has not been added to the policy.
  function effective(view, grant) {
    const folder = Object.hasOwn(grant, "parent");
    check(folder !== Object.hasOwn(grant, "folder"));
    unique(grant.people, address);
    unique(grant.groups, hex);
    const chain = ancestors(view, folder ? grant.parent : grant.folder);
    if (folder) {
      check(chain.length < 8, "Folders can be nested up to eight levels.");
      check(!chain.some(item => item.id === grant.id), "A folder cannot contain itself.");
    }
    const recipients = new Set();
    const exclude = exclusions(view, grant);
    for (const item of chain) addReaders(view, recipients, item, exclude);
    addReaders(view, recipients, grant);
    return [...recipients].sort((a, b) => a.localeCompare(b, "en"));
  }

  function inspect(policy) {
    const view = index(policy);
    const recipients = new WeakMap();
    // An empty folder must also be safe for a future file to inherit.
    for (const folder of policy.folders) recipients.set(folder, effective(view, folder));
    for (const file of policy.files) recipients.set(file, effective(view, file));
    return { ...view, recipients };
  }

  // Take one snapshot per batch. Existing rules use their computed recipients.
  // Draft objects, even with an existing ID, use the snapshot's inheritance.
  function resolve(policy) {
    const { groups, folders, recipients } = inspect(policy);
    const snapshot = structuredClone({ groups, folders });
    return {
      people(grant) {
        const saved = recipients.get(grant);
        return saved ? [...saved] : effective(snapshot, grant);
      },
      inherited(folderId) {
        const people = new Set();
        const groups = new Set();
        for (const folder of ancestors(snapshot, folderId)) {
          for (const author of folder.people) people.add(author);
          for (const id of folder.groups) groups.add(id);
        }
        return { people: [...people], groups: [...groups] };
      },
      path(folderId) {
        return route(snapshot, folderId);
      }
    };
  }

  function validate(policy, ownerAuthor) {
    const { authors } = inspect(policy);
    check(matches(address, ownerAuthor), "Invalid owner signer.");
    check(!authors.has(ownerAuthor), "The owner already has access.");
    check(Object.keys(policy.pins).length === authors.size &&
      [...authors].every(author => Object.hasOwn(policy.pins, author)), "Missing or unused key pin.");
    return policy;
  }

  function matchesPin(policy, user) {
    if (!user || !Object.hasOwn(policy.pins, user.author) || policy.pins[user.author] !== user.fingerprint) return false;
    const source = policy.directory?.[user.author];
    return user.directory ? isName(source) && source === user.name : source === undefined;
  }

  function pin(policy, contacts) {
    const { authors } = inspect(policy);
    check(Array.isArray(contacts));
    const pins = {};
    const directory = {};
    for (const author of authors) {
      if (Object.hasOwn(policy.pins, author)) pins[author] = policy.pins[author];
      if (policy.directory?.[author]) directory[author] = policy.directory[author];
    }
    for (const user of contacts) {
      const { author, fingerprint } = user;
      if (!authors.has(author)) continue;
      check(matches(hex, fingerprint), "Invalid contact fingerprint.");
      check(!pins[author] || matchesPin({ pins, directory }, user), "A recipient's key changed. Verify the fingerprint.");
      pins[author] = fingerprint;
      if (user.directory) {
        check(isName(user.name), "Invalid xID directory pin.");
        directory[author] = user.name;
      }
    }
    check(Object.keys(pins).length === authors.size, "A recipient has no verified file key.");
    const result = { ...policy, pins, directory };
    if (!Object.keys(directory).length) delete result.directory;
    return structuredClone(result);
  }

  function changes(before, after) {
    const previous = inspect(before);
    const next = inspect(after);
    const result = [];
    for (const file of after.files) {
      const old = previous.files.get(file.id);
      const from = old ? previous.recipients.get(old) : [];
      const to = next.recipients.get(file);
      const added = to.filter(author => !from.includes(author));
      const removed = from.filter(author => !to.includes(author));
      // New rules need encrypted metadata even for a private file at the root.
      const pathChanged = !old ||
        JSON.stringify(route(previous, old.folder)) !== JSON.stringify(route(next, file.folder));
      if (pathChanged || added.length || removed.length) result.push({ id: file.id, added, removed, pathChanged });
    }
    return result;
  }

  const people = (policy, grant) => effective(index(policy), grant);
  const path = (policy, folderId) => route(index(policy), folderId);
  return { empty, id, isName, matchesPin, validLabel, checkFolderSize, checkFolderCounts,
    validate, resolve, people, path, changes, pin };
})();

if (typeof module !== "undefined") module.exports = Access;
