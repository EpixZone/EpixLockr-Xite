"use strict";

const FolderShares = (() => {
  const cipher = typeof FileCrypto !== "undefined" ? FileCrypto : require("./vendor/crypto.js");
  const acl = typeof Access !== "undefined" ? Access : require("./access.js");
  const MAX_BOXES = 4096;

  function check(ok, message = "Invalid private folder index.") {
    if (!ok) throw new Error(message);
  }

  // The owner index must use the same code-unit order on every device.
  function compareEncoded(a, b) {
    if (a === b) return 0;
    return a < b ? -1 : 1;
  }

  // Include empty shared folders and the paths of individual file grants.
  // A file grant exposes its path without extending access to its siblings.
  function grants(policy) {
    check(Array.isArray(policy?.folders) && policy.folders.length <= 100000);
    const view = acl.resolve(policy);
    const readers = new Map();
    for (const folder of policy.folders) {
      readers.set(folder.id, new Set(view.people(folder)));
    }
    for (const file of policy.files) {
      if (file.folder === null) continue;
      const audience = readers.get(file.folder);
      for (const author of view.people(file)) audience.add(author);
    }

    // The encrypted owner index follows policy order, then signer address.
    // Recompute this order from the previous policy before applying edits.
    const result = [];
    for (const [id, audience] of readers) {
      if (!audience.size) continue;
      check(result.length + audience.size <= MAX_BOXES, "Too many private folder shares.");
      const path = view.path(id);
      for (const author of [...audience].sort(compareEncoded)) {
        check(Object.hasOwn(policy.pins, author), "Missing private folder key pin.");
        result.push({ id, author, path });
      }
    }
    return result;
  }

  function previousBoxes(prior) {
    const previous = new Map();
    if (!prior) return previous;
    const { policy, boxes = [], slots = [] } = prior;
    check(Array.isArray(boxes) && Array.isArray(slots) && boxes.length <= MAX_BOXES &&
      slots.length === boxes.length);
    if (!boxes.length) return previous;
    const items = grants(policy);
    check(items.length === slots.length && new Set(slots).size === slots.length &&
      new Set(boxes).size === boxes.length);
    for (const [i, { id, author, path }] of items.entries()) {
      const slot = slots[i];
      check(Number.isInteger(slot) && slot >= 0 && slot < boxes.length);
      const box = boxes[slot];
      cipher.validateFolder(box);
      previous.set(id + author, { path, box });
    }
    return previous;
  }

  function seal(address, policy, fresh, prior = null) {
    check(cipher.isLockrAddress(address) && Array.isArray(fresh));
    const previous = previousBoxes(prior);
    const contacts = new Map(fresh.map(user => [user.author, user]));
    const items = grants(policy).map(({ id, author, path }) => {
      const saved = previous.get(id + author);
      const pin = policy.pins[author];
      if (saved && prior.policy.pins[author] === pin &&
          prior.policy.directory?.[author] === policy.directory?.[author] &&
          JSON.stringify(saved.path) === JSON.stringify(path)) {
        return saved.box;
      }
      const user = contacts.get(author);
      check(acl.matchesPin(policy, user) && cipher.fingerprint(user.key) === pin,
        "Check the pinned key for " + author + ".");
      return cipher.sealFolder(address, user, path);
    });

    // Fresh X-Wing encapsulations give a random order independent of grants.
    // Reusing the identical set keeps the public index byte-for-byte stable.
    const boxes = [...items].sort(compareEncoded);
    const positions = new Map(boxes.map((box, i) => [box, i]));
    check(positions.size === items.length);
    return { boxes, slots: items.map(box => positions.get(box)) };
  }

  function open(address, author, seed, boxes) {
    check(Array.isArray(boxes) && boxes.length <= MAX_BOXES);
    return mergePaths(boxes.map(box => cipher.openFolder(address, author, seed, box)));
  }

  async function openDirectory(boxes, openBoxes) {
    check(Array.isArray(boxes) && boxes.length <= MAX_BOXES);
    return mergePaths(await cipher.openDirectoryFolders(boxes, openBoxes));
  }

  function mergePaths(paths) {
    const folders = new Map();
    for (const path of paths) {
      if (!path) continue;
      let parent = null;
      for (const { id, name } of path) {
        const known = folders.get(id);
        check(!known || (known.name === name && known.parent === parent), "Conflicting private folder paths.");
        if (!known) folders.set(id, { id, name, parent });
        parent = id;
      }
    }
    return [...folders.values()];
  }

  return { seal, open, openDirectory, compareEncoded };
})();

if (typeof module !== "undefined") module.exports = FolderShares;
