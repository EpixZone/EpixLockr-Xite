"use strict";

// Keep a small, in-memory directory of owned Lockrs. The manager discards
// each catalog after indexing its public names. No file bytes or keys needed.
const OwnedFolders = (() => {
  const folders = typeof PublicFolders !== "undefined" ? PublicFolders : require("./public-folders.js");
  const files = typeof Files !== "undefined" ? Files : require("./library.js");

  function summarize(address, catalog) {
    const tree = folders.index(catalog);
    const name = catalog.name || "My Lockr";
    const rows = new Map();
    function add(id, title) {
      rows.set(id, { address, id, name, title, publicNames: [], encrypted: 0 });
    }
    add(null, "Root");
    for (const folder of catalog.folders || []) {
      add(folder.id, tree.path(folder.id).map(part => part.name).join(" / "));
    }
    for (const entry of catalog.files) {
      if (entry.envelope) rows.get(null).encrypted++;
      else rows.get(entry.folder ?? null).publicNames.push(entry.name.toLowerCase());
    }
    return [...rows.values()];
  }

  class Collection {
    rows = [];
    count = 0;
    skipped = 0;

    async scan(manager, sites, active, progress) {
      for (const [i, site] of sites.entries()) {
        if (!active()) return;
        const raw = await manager.localCatalog(site);
        if (!active()) return;
        try {
          const catalog = files.parseCatalog(raw, site.address);
          if (catalog.indexed) catalog.files = await manager.localFiles(site, catalog);
          if (!active()) return;
          for (const row of summarize(site.address, catalog)) this.rows.push(row);
          this.count += catalog.files.length;
        } catch {
          this.skipped++;
        }
        progress(i + 1, sites.length);
      }
    }

    search(input) {
      const text = input.toLowerCase().trim();
      if (!text) return this.rows;
      return this.rows.filter(row => row.name.toLowerCase().includes(text) ||
        row.address.includes(text) || row.title.toLowerCase().includes(text) ||
        row.publicNames.some(name => name.includes(text)));
    }
  }

  return { Collection };
})();

if (typeof module !== "undefined") module.exports = OwnedFolders;
