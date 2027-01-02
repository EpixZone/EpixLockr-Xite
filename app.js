"use strict";

(() => {
  const $ = id => document.getElementById(id);
  const panel = $("panel");
  const notice = $("notice");
  const query = new URLSearchParams(location.search);
  const fileTypes = { audio: "Audio", video: "Video", image: "Images", pdf: "PDF", zip: "ZIP" };
  const previewLabels = { audio: "Play audio", video: "Play video", image: "View image", pdf: "Read PDF" };
  const views = { folder: "Folders", all: "All files", ...fileTypes, encrypted: "Encrypted" };
  let host, manager, accountXid, identityTimer, guest;
  let exploring = false, indexView, indexTimer, indexSearch = "";
  let library, cmd, busy = false, view = "folder", timer, linked = query.get("file");
  let bulk, dragged, dropQueue;
  let folderId = null, folderType = null, folderPage = 0;
  let unlocked, scanTimer, activity, dialogThumbnail, stopAccessWatch;
  const rowThumbnails = new Map();
  let filePage = 0, fileIndex, typesExpanded = false;
  const pageSize = 40;
  const icons = {
    groups: "M6 7a3 3 0 1 0 6 0 3 3 0 1 0-6 0M2 20a7 6 0 0 1 14 0M16 4a3 3 0 0 1 0 6M18 14q4 1 4 6",
    all: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
    file: "M5 3h9l5 5v13H5zM13 3v6h6M9 13h6M9 17h4",
    audio: "M9 17V5l11-2v12M9 9l11-2M9 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0M20 15a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
    pdf: "M5 3h9l5 5v13H5zM14 3v6h5M8 13h8M8 17h5",
    zip: "M5 3h10l4 4v14H5zM10 3v2h2v2h-2v2h2v2h-2v2M9 13h4v4H9z",
    chevron: "M9 6l6 6-6 6",
    video: "M3 5h18v14H3zM10 9l5 3-5 3z",
    image: "M3 3h18v18H3zM3 17l6-6 4 4 3-3 5 5M15 8h1",
    encrypted: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3",
    lockrs: "M10 4a2 2 0 1 0 4 0 2 2 0 1 0-4 0M2 18a2 2 0 1 0 4 0 2 2 0 1 0-4 0M18 18a2 2 0 1 0 4 0 2 2 0 1 0-4 0M11 6 5 16M13 6l6 10M6 18h12",
    folder: "M2 6h8l2 2h10v12H2zM2 11h20",
    lockr: "M18 13V4a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h5M9 6h5M9 9h5M8 18h2M13 16h9v6h-9zM15 16v-2a2.5 2.5 0 0 1 5 0v2",
    profile: "M8 8a4 4 0 1 0 8 0 4 4 0 1 0-8 0M4 21a8 7 0 0 1 16 0",
    moderation: "M12 2l8 3v6q0 7-8 11-8-4-8-11V5zM9 12l2 2 4-5",
    upload: "M12 3v13M6 9l6-6 6 6M4 15v6h16v-6",
    plus: "M5 12h14M12 5v14",
  };

  // All peer text goes through textContent. Only literal paths enter the SVG.
  function node(tag, text, style) {
    const element = document.createElement(tag);
    if (text != null) element.textContent = text;
    if (style) element.className = style;
    return element;
  }
  function group(style, ...items) {
    const div = node("div", null, style);
    div.append(...items);
    return div;
  }
  function icon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "icon");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", icons[name]);
    svg.append(path);
    return svg;
  }
  function button(text, action, style, symbol) {
    const b = node("button", null, style);
    b.type = "button";
    if (symbol) b.append(icon(symbol));
    b.append(node("span", text));
    b.onclick = () => run(action);
    return b;
  }
  function field(caption, input) {
    const label = node("label", caption);
    label.append(input);
    return label;
  }
  function input(maxLength, value = "") {
    return Object.assign(node("input"), { maxLength, value, required: true });
  }
  function form(label, submit, ...children) {
    const form = node("form");
    const save = node("button", label, "primary");
    form.append(...children, save);
    form.onsubmit = event => { event.preventDefault(); void run(submit); };
    return form;
  }
  function show(title, ...children) {
    discardPreview();
    $("panel-title").textContent = title;
    $("panel-body").replaceChildren(...children);
    panel.append(notice);
    if (!panel.open) panel.showModal();
    panel.scrollTop = 0;
  }
  function clearAccessWatch() {
    stopAccessWatch?.();
    stopAccessWatch = null;
  }
  function discardPreview() {
    clearAccessWatch();
    dropQueue = null;
    FilePreview.close();
    dialogThumbnail?.clear();
    dialogThumbnail = null;
  }
  function close() {
    if (indexView) {
      indexView.link?.removeAttribute("href");
      indexView.link = null;
      indexView.review = null;
    }
    discardPreview();
    guest?.lock();
    guest = null;
    $("panel-title").textContent = "Epix Lockr";
    $("panel-body").replaceChildren();
    panel.close();
    document.body.append(notice);
  }
  function status(text, error = false, hold = false) {
    clearTimeout(timer);
    notice.textContent = text;
    notice.className = error ? "error" : "";
    notice.hidden = !text;
    if (text && !hold) timer = setTimeout(() => notice.hidden = true, error ? 10000 : 5500);
  }
  async function run(action) {
    if (busy) return;
    busy = true;
    status("");
    const wait = setTimeout(() => {
      if (!activity && notice.hidden) status("Waiting for EpixNet…", false, true);
    }, 550);
    try {
      const result = await action();
      status(typeof result === "string" ? result : "");
    } catch (error) {
      status(error.message || "Could not finish. Refresh and retry.", true);
    } finally {
      clearTimeout(wait);
      busy = false;
    }
  }
  function transferMeter(stopLabel, stop) {
    const text = node("span", "Preparing…", "grow");
    const bar = node("progress");
    bar.setAttribute("aria-label", "File transfer");
    const control = Object.assign(node("button", stopLabel), { type: "button" });
    control.hidden = !stop;
    control.onclick = () => {
      control.disabled = true;
      control.textContent = "Stopping…";
      stop();
    };
    status("Preparing…", false, true);
    notice.replaceChildren(group("actions", text, control), bar);
    notice.scrollIntoView?.({ block: "nearest" });
    return (done, total, phase, caption = "") => {
      const prefix = caption ? caption + " · " : "";
      control.hidden = !stop || phase === "finishing" || phase === "signing";
      if (phase === "publishing") {
        bar.removeAttribute("value");
        text.textContent = "Waiting for a peer to confirm publication…";
        return;
      }
      if (phase === "encrypting" || phase === "verifying" || phase === "consuming") {
        bar.max = total;
        bar.value = done;
        const action = { encrypting: "Encrypting", verifying: "Verifying decryption", consuming: "Removing originals" };
        text.textContent = prefix + action[phase] + " · " + Math.floor(100 * done / total) + "%";
        return;
      }
      if (phase === "files") {
        bar.max = total;
        bar.value = done;
        text.textContent = prefix + countText(done) + " of " + fileCount(total);
        return;
      }
      if (phase === "signing") {
        bar.removeAttribute("value");
        text.replaceChildren(node("bdi", caption), node("span", " · Approve creator signature in EpixNet…"));
        notice.scrollIntoView?.({ block: "nearest" });
        return;
      }
      if (phase === "finishing") {
        bar.removeAttribute("value");
        text.textContent = prefix + "Verifying and signing…";
        return;
      }
      if (phase === "thumbnail") {
        text.textContent = prefix + "Creating thumbnail locally…";
        bar.removeAttribute("value");
        return;
      }
      const verb = { checking: "Checking saved data", uploading: "Uploading", download: "Downloading" }[phase];
      bar.max = total;
      bar.value = done;
      text.textContent = prefix + (verb || "Transferring") + " " + Math.floor(100 * done / total) +
        "% · " + size(done) + " of " + size(total);
    };
  }

  function size(bytes) {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1048576) return Math.ceil(bytes / 1024) + " KiB";
    return bytes < 1073741824 ? (bytes / 1048576).toFixed(1) + " MiB" : (bytes / 1073741824).toFixed(1) + " GiB";
  }
  function indexedVisitor(lockr) {
    return lockr.indexed && !lockr.own;
  }

  async function loadMemberships(next = view) {
    if (next === "groups" && !library.own && library.seed) await library.loadGroups();
  }

  async function select(next, folder = null, type = null) {
    const lockr = library;
    if (next === "folder" && (folder || type === "unfiled")) {
      await lockr.loadFolder(folder, folder ? type : null);
    }
    if (lockr.partial && (next === "all" || next === "encrypted")) {
      await lockr.showWindow(next, null, null);
    }
    if (lockr.partial && (next === "moderate" || Object.hasOwn(fileTypes, next))) {
      await lockr.completeCatalog();
    }
    if (next === "groups") await loadMemberships(next);
    if (lockr === library) showView(next, folder, type);
  }

  // Loading a folder can take time. Rendering an already loaded view is synchronous.
  function showView(next, folder = null, type = null) {
    filePage = folderPage = 0;
    folderId = folder;
    folderType = folder || type === "unfiled" ? type : null;
    view = next;
    if (next === "all" || Object.hasOwn(fileTypes, next)) typesExpanded = true;
    $("query").value = "";
    render();
  }
  function pageNumber(page, pages, open) {
    const value = Object.assign(node("input"), {
      type: "number", min: 1, max: pages, value: page + 1, inputMode: "numeric"
    });
    value.setAttribute("aria-label", "Page number");
    value.onchange = () => {
      const target = Number(value.value);
      if (Number.isInteger(target) && target >= 1 && target <= pages && target !== page + 1) {
        return run(() => open(target - 1));
      }
      value.value = page + 1;
    };
    value.onkeydown = event => {
      if (event.key === "Enter") value.blur();
    };
    const label = node("label", "Page", "page-number");
    label.append(value, node("span", "of " + countText(pages)));
    return label;
  }

  function pager(page, limit, count, open, label = fileCount(count), jump = false) {
    const previous = button("Previous", () => open(page - 1));
    const next = button("Next", () => open(page + 1));
    previous.disabled = page === 0;
    next.disabled = (page + 1) * limit >= count;
    const range = countText(page * limit + 1) + " to " + countText(Math.min(count, (page + 1) * limit));
    const controls = group("actions", previous);
    if (jump) controls.append(pageNumber(page, Math.ceil(count / limit), open));
    controls.append(next);
    return group("pager", node("small", range + " of " + label), controls);
  }

  function detailsFor(entry) {
    return library.seed && entry.envelope ? unlocked.get(entry) : null;
  }

  // Do not retain a key or reuse private results across unlock sessions.
  function syncNames(key) {
    if (!key) clearRowThumbnails();
    if (!!key === !!unlocked) return;
    unlocked = key ? new WeakMap() : null;
    fileIndex = null;
  }

  function scanName(entry) {
    const box = entry.envelope;
    if (box.boxes.length === 1 && box.author !== library.activeAuthor) return null;
    try { return library.details(entry); }
    catch { return null; }
  }

  // Resolve private labels in small batches. Viewing the library never
  // requires decrypting every file synchronously before the first paint.
  function scanNames(body, entries) {
    if (!library.seed) return;
    const queue = entries.filter(entry => !unlocked.has(entry));
    if (!queue.length) return;
    const bar = node("progress");
    bar.setAttribute("aria-label", "Reading encrypted file names");
    const caption = node("small");
    const total = entries.length;
    bar.max = total;
    const line = group("scan", caption, bar);
    body.append(line);
    let cursor = 0;
    function draw() {
      bar.value = total - queue.length + cursor;
      caption.textContent = "Reading encrypted names · " + countText(bar.value) + " of " + countText(total);
    }
    draw();
    const start = performance.now();
    const lockr = library;
    const key = lockr.seed;
    const current = () => line.isConnected && library === lockr && lockr.seed === key;
    async function batch() {
      if (!current()) return;
      if (panel.open || document.activeElement?.type === "number") { scanTimer = setTimeout(batch, 250); return; }
      const end = Math.min(cursor + 16, queue.length);
      try {
        await lockr.prepareKeys(queue.slice(cursor, end));
      } catch (error) {
        if (current()) line.replaceChildren(node("small", error.message));
        return;
      }
      if (!current()) return;
      const deadline = performance.now() + 14;
      do {
        const entry = queue[cursor++];
        rememberName(entry, scanName(entry));
      } while (cursor < end && performance.now() < deadline);
      draw();
      if (cursor === queue.length || performance.now() - start > 500) render();
      else scanTimer = setTimeout(batch, 0);
    }
    scanTimer = setTimeout(batch, 0);
    return true;
  }

  function lockrName(lockr) {
    return lockr.catalog.name || (lockr.own ? "My Lockr" : "Epix Lockr");
  }

  function fileNavigation(nav, tab) {
    const types = group("file-types");
    types.id = "file-types";
    types.setAttribute("role", "group");
    types.setAttribute("aria-label", "File types");
    for (const [key, title] of Object.entries(fileTypes)) types.append(tab(key, title, key));

    const toggle = node("button", null, "type-toggle");
    toggle.type = "button";
    toggle.setAttribute("aria-label", "File types");
    toggle.setAttribute("aria-controls", types.id);
    toggle.append(icon("chevron"));
    function expand(show) {
      typesExpanded = show;
      types.hidden = !show;
      toggle.setAttribute("aria-expanded", String(show));
    }
    toggle.onclick = () => expand(!typesExpanded);
    expand(typesExpanded);
    const all = tab("all", views.all, "all");
    nav.append(group("file-root", all, toggle), types);
  }

  function renderNavigation(lockr) {
    const nav = $("navigation");
    const tab = (key, text, symbol) => {
      const item = button(text, () => select(key), key === view ? "active" : "", symbol);
      if (key === view) item.setAttribute("aria-current", "page");
      return item;
    };
    if (manager) managerNav();
    else nav.replaceChildren();
    nav.append(node("div", "Library", "label"), tab("folder", views.folder, "folder"));
    if (!indexedVisitor(lockr)) {
      fileNavigation(nav, tab);
      nav.append(tab("encrypted", views.encrypted, "encrypted"));
    }
    $("account").replaceChildren(button(lockr.xid || "Select xID", profile, "", "profile"));
    if (picker) return;
    if (lockr.own) {
      nav.append(node("div", "Lockr", "label"));
      nav.append(tab("groups", "Groups", "groups"), button("Manage Lockr", () => manage(lockr), "", "lockr"), tab("moderate", "Moderation", "moderation"));
    }
    else nav.append(tab("groups", "My groups", "groups"));
  }

  function canUpload(lockr) {
    if (!lockr?.own || view !== "folder" || !folderId) return false;
    return folderType === "public" || (folderType === "encrypted" && !!lockr.seed);
  }

  function syncLabel(site) {
    if (!site.settings.autodownloadoptional) return "Sync all Lockr";
    if (site.settings.serving === false) return "Sync paused";
    const percent = site.optional_progress?.percent;
    if (Number.isFinite(percent)) return "Syncing " + Math.floor(percent) + "%";
    return site.optional_left > 0 ? "Sync pending" : "Sync on";
  }

  function renderSync(site) {
    const control = $("sync");
    const enabled = site?.settings?.autodownloadoptional;
    control.hidden = !!picker || typeof enabled !== "boolean";
    if (control.hidden) return;
    control.setAttribute("aria-pressed", String(enabled));
    control.textContent = syncLabel(site);
    const bytes = site.settings.size_optional;
    const total = bytes > 0 ? " (" + size(bytes) + " total)" : "";
    control.title = enabled
      ? "Stop automatic downloads. Files already downloaded keep their sharing settings."
      : "Download and help share all current and future files in this Lockr" + total;
  }

  // The manager also receives updates for other Lockrs. Each open
  // library checks its own address before acting on an update.
  function syncChanged(info) {
    (guest || library)?.siteChanged(info);
    if (exploring && indexChanged(info)) {
      invalidateIndex();
      clearTimeout(indexTimer);
      indexTimer = setTimeout(refreshIndex, 350);
    }
    if (!library?.site || info?.address !== library.address) return;
    if (typeof info.settings?.autodownloadoptional !== "boolean") return;
    const site = library.site;
    site.settings.autodownloadoptional = info.settings.autodownloadoptional;
    site.settings.serving = info.settings.serving;
    site.optional_progress = info.optional_progress;
    site.optional_left = info.optional_left;
    renderSync(site);
  }

  async function toggleSync() {
    const lockr = library;
    const value = !lockr.site.settings.autodownloadoptional;
    // EpixNet asks for consent before enabling. A successful stop returns false.
    const result = await lockr.cmd("optionalHelpAll", { address: lockr.address, value });
    if (lockr !== library) return;
    if (result !== value) throw new Error("Refresh to check this Lockr’s sync setting.");
    lockr.site.settings.autodownloadoptional = value;
    renderSync(lockr.site);
    return value
      ? "Sync is on for this Lockr. EpixNet will share downloads according to your file settings."
      : "Sync is off. Downloaded files keep their sharing settings.";
  }

  function renderToolbar(lockr) {
    renderSync(lockr.site);
    const actions = $("actions");
    actions.replaceChildren();
    if (!picker) {
      actions.append(button("Share Lockr", () => share(lockr)));
      if (manager) actions.append(lockrLink(lockr.address));
    }
    const search = $("query");
    const prompts = { folder: "Search this folder", groups: "Search groups" };
    search.placeholder = prompts[view] || "Search files";
    search.setAttribute("aria-label", search.placeholder);
    search.parentElement.hidden = view === "moderate";
    const groupTitle = lockr.own ? "Groups" : "My groups";
    const section = views[view] || (view === "groups" ? groupTitle : "Moderation");
    $("title").textContent = view === "all" || (view === "folder" && !folderType) ? lockrName(lockr) : section;
    const main = $("upload");
    main.hidden = !!picker || !canUpload(lockr);
    if (!main.hidden) main.replaceChildren(icon("upload"), node("span", "Upload"));
  }

  function render() {
    clearTimeout(scanTimer);
    clearRowThumbnails();
    const lockr = library;
    syncNames(lockr.seed);
    dragged = null;
    if (!picker) {
      bulk ??= fileSelection();
      bulk.bind(lockr, view, folderId, folderType);
    }
    if (fileIndex && fileIndex.files !== (currentWindow()?.rows ?? lockr.catalog.files)) fileIndex = null;
    renderNavigation(lockr);
    renderToolbar(lockr);
    picker?.draw();
    const body = $("body");
    body.replaceChildren();
    if (lockr.own && lockr.catalog.retired) body.append(group("note", node("p", "Some old file chunks still need cleanup."), button("Publish again", retryPublish)));
    if (lockr.truncated) body.append(node("p", "Only part of the signed account history was loaded.", "note"));
    if (view === "moderate" && lockr.own) return moderation(lockr, body);
    const text = $("query").value.toLowerCase().trim();
    if (view === "folder" || view === "groups") return renderAccess(lockr, body, text);
    renderFiles(lockr, body, text);
  }

  function renderAccess(lockr, body, text) {
    if (view !== "folder" || folderType) $("actions").replaceChildren();
    if (view === "folder") return folderList(body, text);
    if (!lockr.seed) return empty(body, "Unlock groups",
      "Use your file key on this Lockr to see encrypted names and access.",
      unlockLabel(lockr), () => unlockKey(render));
    return lockr.own ? groupList(body, text) : myGroups(lockr, body, text);
  }

  function fileCategory(details) {
    if (!details) return;
    const type = Files.media(details.type, details.name);
    if (type === "application/zip") return "zip";
    return type === "application/pdf" ? "pdf" : type.split("/")[0];
  }

  function rememberName(entry, details) {
    unlocked.set(entry, details);
    if (fileIndex) fileIndex.results = null;
  }

  function fileLabel(entry) {
    if (!entry.envelope) return entry.name;
    return detailsFor(entry)?.name || "Encrypted file · " + entry.id.slice(0, 6);
  }

  function fileItem(entry) {
    const category = entry.envelope ? "encrypted" : fileCategory(entry);
    return { entry, label: fileLabel(entry), kind: icons[category] ? category : "file" };
  }

  // Keep the signed order intact. The index holds references to entries only.
  function indexFiles(files) {
    const ordered = files.slice().sort((a, b) => b.created - a.created);
    return { files, ordered, encrypted: ordered.filter(entry => entry.envelope) };
  }

  function matchingFiles(index, text) {
    const source = view === "encrypted" ? index.encrypted : index.ordered;
    if (!text && (view === "all" || view === "encrypted")) return source;
    const prior = index.results;
    if (prior?.view === view && prior.text === text) return prior.matches;
    const byType = Object.hasOwn(fileTypes, view);
    const matches = source.filter(entry => {
      if (byType && fileCategory(entry.envelope ? detailsFor(entry) : entry) !== view) return false;
      return !text || fileLabel(entry).toLowerCase().includes(text);
    });
    index.results = { view, text, matches };
    return matches;
  }

  function currentWindow() {
    const page = library.window;
    return page?.view === view && page.folder === folderId && (view !== "folder" || folderType) &&
      !$("query").value.trim() ? page : null;
  }

  function filePageItems(entries) {
    if (currentWindow()) return entries;
    filePage = Math.min(filePage, Math.max(0, Math.ceil(entries.length / pageSize) - 1));
    return entries.slice(filePage * pageSize, (filePage + 1) * pageSize);
  }

  function renderFiles(lockr, body, text) {
    body.append(group("owner", node("span", lockr.own ? "Your Lockr" : "Lockr address", "tag"), node("code", lockr.address)));
    fileIndex ??= indexFiles(currentWindow()?.rows ?? lockr.catalog.files);
    const matches = matchingFiles(fileIndex, text);
    const visible = filePageItems(matches);
    // Only a name or type filter needs private metadata from other pages.
    const byType = Object.hasOwn(fileTypes, view);
    const scanAll = byType || !!text;
    const candidates = scanAll ? fileIndex.encrypted : visible.filter(entry => entry.envelope);
    const scanning = !fileIndex.namesComplete && scanNames(body, candidates);
    if (scanAll && lockr.seed && !scanning) fileIndex.namesComplete = true;
    if (matches.length) return fileRows(body, visible.map(fileItem), matches);
    bulk?.selection.clear();
    if (scanning) return;
    if (!lockr.seed && byType && fileIndex.encrypted.length) {
      return empty(body, "No matching public files", "Unlock your key to include encrypted files shared with you.",
        unlockLabel(lockr), () => unlockKey(render));
    }
    if (text || view !== "all") return empty(body, "No matching files", "Try another name or filter.", "All files", () => select("all"));
    if (lockr.own) return empty(body, "Your Lockr is ready", "Open or create a folder to add your first file.",
      "Browse folders", () => select("folder"));
    body.append(node("p", "No files to show yet.", "note"));
  }

  // Only an explicit click may read thumbnail bytes. A private descriptor
  // comes from unlocked metadata, never from the public listing.
  function hasThumbnail(entry, details) {
    return !!(entry.envelope ? details?.thumbnail : entry.thumbnail);
  }

  async function thumbnailBlob(lockr, entry, target) {
    const bytes = await lockr.readThumbnail(entry);
    try {
      if (!target.isConnected || (library !== lockr && guest !== lockr)) return;
      if (entry.envelope && lockr !== guest && !lockr.seed) return;
      return new Blob([bytes], { type: "image/jpeg" });
    } finally {
      bytes.fill(0);
    }
  }

  function clearRowThumbnails() {
    for (const thumb of rowThumbnails.values()) thumb.clear();
    rowThumbnails.clear();
  }

  function fileTile(entry, kind, label) {
    if (!hasThumbnail(entry, detailsFor(entry))) return group("tile " + kind, icon(kind));
    const image = Object.assign(node("img"), { alt: "", hidden: true });
    const tile = button("", toggle, "tile thumbnail " + kind, kind);
    tile.append(image);
    function describe(visible) {
      tile.title = visible ? "Hide thumbnail" : "Show thumbnail";
      tile.setAttribute("aria-label", tile.title + " for " + label);
      tile.setAttribute("aria-pressed", String(visible));
      image.hidden = !visible;
    }
    async function toggle() {
      if (rowThumbnails.has(entry)) return rowThumbnails.get(entry).clear();
      const blob = await thumbnailBlob(library, entry, tile);
      if (!blob || !tile.isConnected) return;
      const url = URL.createObjectURL(blob);
      function clear() {
        image.removeAttribute("src");
        URL.revokeObjectURL(url);
        rowThumbnails.delete(entry);
        describe(false);
      }
      rowThumbnails.set(entry, { blob, clear });
      describe(true);
      image.src = url;
    }
    describe(false);
    return tile;
  }

  async function bulkTransfer(action, start) {
    const controller = new AbortController();
    const task = activity = { cancel: () => controller.abort() };
    const controls = Array.from($("panel-body").querySelectorAll("button, input"));
    for (const control of controls) control.disabled = true;
    try {
      const report = transferMeter("Cancel", task.cancel);
      return await start(controller.signal, (done, total, phase) => report(done, total, phase || "download", action));
    } finally {
      if (activity === task) activity = null;
      for (const control of controls) control.disabled = false;
    }
  }

  function moveSelection(entries, target) {
    const lockr = library;
    const catalog = lockr.catalog;
    const destination = publicPicker(target ?? folderId);
    const apply = () => {
      if (lockr !== library || catalog !== lockr.catalog) throw new Error("Select the files again.");
      return savePublicFiles(lockr, new Set(entries.map(entry => entry.id)), destination);
    };
    show("Move public files", form("Move selected files", apply,
      node("strong", fileCount(entries.length) + " selected"), field("Public destination", destination),
      node("small", "The files stay public. Links keep working. Moving tracks out of a video’s folder detaches them.")));
  }

  function fileSelection() {
    return BulkFiles.create({
      node, group, button, show, size, fileCount, pager, label: fileLabel, state: () => library,
      transfer: bulkTransfer, move: moveSelection, finish() { bulk.reset(); close(); render(); }
    });
  }

  // Keep drags local. The browser carries only a marker, never a filename,
  // link or private grant. Dropping opens a review before the owner signs.
  function draggable(row, entry) {
    if (picker || !library.own || entry.envelope || view !== "folder") return;
    row.draggable = true;
    row.ondragstart = event => {
      if (busy || panel.open) return event.preventDefault();
      const { entries, privateCount } = bulk.selection;
      if (entries.has(entry) && privateCount) return event.preventDefault();
      dragged = entries.has(entry) ? [...entries] : [entry];
      event.dataTransfer.setData("application/x-lockr-selection", "move");
      event.dataTransfer.effectAllowed = "move";
    };
    row.ondragend = () => { dragged = null; };
  }

  function dropTarget(row, target) {
    if (picker || !library.own || !target) return;
    row.ondragover = event => {
      if (!dragged) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      row.classList.add("drop-target");
    };
    row.ondragleave = () => row.classList.remove("drop-target");
    row.ondrop = event => {
      if (!dragged) return;
      event.preventDefault();
      row.classList.remove("drop-target");
      const entries = dragged;
      dragged = null;
      void run(() => moveSelection(entries, target));
    };
  }

  function fileRow({ entry, label, kind }) {
    const open = () => openEntry(entry);
    const row = group(view === "folder" ? "row folder-file" : "row");
    if (!picker) row.append(bulk.checkbox(entry, label));
    draggable(row, entry);
    row.append(fileTile(entry, kind, label),
      group("grow", button(label, open, "row-title"), node("small", size(entry.size))),
      visibility(entry.envelope ? "encrypted" : "public"),
      node("small", new Date(entry.created).toLocaleDateString(), "date"),
      button(entry.envelope && !detailsFor(entry) ? "Unlock" : "Open", open));
    if (picker) row.append(picker.select(entry));
    else if (entry.envelope && library.own) row.append(button("Remove", () => removeFile(library, entry), "danger"));
    return row;
  }

  function fileRows(body, visible, matches) {
    const page = currentWindow();
    const count = page?.count ?? matches.length;
    const list = group("rows");
    for (const item of visible) list.append(fileRow(item));
    const flip = async next => {
      const lockr = library;
      if (page) {
        if (currentWindow() !== page) return;
        const selected = bulk ? [...bulk.selection.entries] : [];
        await lockr.showWindow(page.view, page.folder, page.type, next * pageSize, pageSize, selected);
        if (lockr !== library) return;
      }
      filePage = next;
      render();
      $("file-pager")?.scrollIntoView?.({ block: "nearest" });
    };
    if (count > pageSize) {
      const controls = pager(filePage, pageSize, count, flip, fileCount(count), true);
      controls.id = "file-pager";
      controls.setAttribute("aria-label", "File pages");
      controls.setAttribute("role", "group");
      body.append(controls);
    } else if (view !== "folder" || !library.own || $("query").value.trim()) body.append(node("small", fileCount(count)));
    if (!picker) bulk.draw(body, matches, page ? library.catalog.files : matches);
    body.append(list);
    if (count > pageSize) body.append(pager(filePage, pageSize, count, flip));
  }

  function empty(body, title, detail, action, fn) {
    body.append(group("empty", document.querySelector("#welcome .art").cloneNode(true),
      node("h2", title), node("p", detail), button(action, fn, "primary")));
  }

  function lockrLink(address) {
    const anchor = node("a", "Open Lockr", "button");
    anchor.href = "/" + address + "/";
    anchor.target = "_top";
    return anchor;
  }

  function copyField(value, label, primary = false) {
    return button("Copy " + label, async () => {
      try {
        await navigator.clipboard.writeText(value.value);
        return label === "link" ? "Link copied." : "Password copied. Send it separately.";
      } catch {
        value.focus();
        value.select();
        return "Use Copy or press Ctrl+C or ⌘C to copy the selected " + label + ".";
      }
    }, primary ? "primary" : "");
  }

  function share(lockr, entry) {
    const link = "epix://" + lockr.address + "/" + (entry ? "?file=" + entry.id : "");
    const value = Object.assign(input(1024, link), { readOnly: true });
    const body = [field("Epix Lockr link", value),
      node("small", entry?.envelope ? "Existing readers can open this link. Others can buy access if there is an open sale." :
        "Anyone can read public files in this Lockr."), copyField(value, "link", true)];
    if (lockr.own && entry?.envelope?.kind === "file-v2") {
      body.push(group("key-method", node("strong", "Share without an xID"),
        node("p", "Give someone access to this file with a link and a separate password."),
        group("actions", button("Create password link", () => createGuestLink(lockr, entry)),
          button("Reset password links", () => confirmLinkReset(lockr, entry), "danger"))));
    }
    if (lockr.own && entry?.envelope?.kind === "file-v1") {
      body.push(node("small", "Use Manage access to upgrade this older file before creating password links."));
    }
    show(entry ? "Share file" : "Share Lockr", ...body, node("small", "Open links in EpixNet. Keep a seeding node online."));
    value.select();
  }

  function revealPassword(...inputs) {
    const toggle = button("Show password", () => {
      const visible = inputs[0].type === "password";
      for (const field of inputs) field.type = visible ? "text" : "password";
      toggle.textContent = visible ? "Hide password" : "Show password";
    });
    return toggle;
  }

  function createGuestLink(lockr, entry) {
    const first = password(true), second = password(true);
    const generate = button("Generate password", () => {
      first.value = second.value = FileCrypto.newSharePassword();
      return "Password generated. You can copy it after creating the link.";
    });
    const editor = form("Create link", async () => {
      if (first.value !== second.value) throw new Error("The passwords differ.");
      const secret = first.value;
      status("Protecting the file key…", false, true);
      const link = await lockr.createPasswordLink(entry, secret);
      first.value = second.value = "";
      if (lockr === library && panel.open) guestLinkReady(link, secret);
    }, node("strong", lockr.details(entry).name),
    node("p", "Anyone with both the link and password can read this file, including its folder path."),
    group("actions", generate, revealPassword(first, second)),
    field("New password", first), field("Repeat password", second),
    node("small", "Use a unique password of at least 14 characters. Someone with the link can try guesses offline."));
    show("Create password link", editor, button("Back", () => share(lockr, entry)));
  }

  function guestLinkReady(link, secret) {
    const value = Object.assign(input(1024, link), { readOnly: true });
    const phrase = Object.assign(password(true), { value: secret, readOnly: true, autocomplete: "off" });
    show("Password link ready",
      node("p", "Send the link first. Send the password through a different channel."),
      field("File link", value), copyField(value, "link", true),
      field("File password", phrase), group("actions", copyField(phrase, "password"), revealPassword(phrase)),
      node("small", "Save both before closing. Lockr keeps no copy of this password. Creating another link leaves previous links active."),
      button("Done", close));
    value.select();
  }

  async function confirmLinkReset(lockr, entry) {
    if (lockr.partial) await lockr.completeCatalog();
    const plan = lockr.previewLinkReset(entry);
    show("Reset all password links?", node("strong", lockr.details(entry).name),
      node("p", "All password links for this file will stop working on the updated Lockr. Existing xID readers keep access."),
      node("p", "Re-encryption needs the original file and about " + size(plan.bytes) +
        " of extra space. Earlier copies can still be opened.", "note"),
      group("actions", button("Back", () => share(lockr, entry)),
        button("Reset all links", () => processAccess(plan), "danger")));
  }

  async function profile() {
    if (!library.xid) {
      return show("Use your xID", node("p", "Choose an xID in EpixNet to comment and share encrypted files."),
        button("Select xID", async () => {
          await chooseXid();
          if (library?.xid) return profile();
        }, "primary"));
    }
    const xid = library.xid;
    if (!library.usingXid) {
      return show("Verify your xID", node("p", "Could not verify the selected identity for " + xid +
        ". Check your connection and linked identities in EpixNet."),
        group("actions", button("Try again", async () => {
          await refresh();
          return profile();
        }, "primary"), button("Change xID", chooseXid)));
    }
    if (!library.keyAccess) {
      await cmd("requestKeyAccess");
      await refresh();
      if (!library.keyAccess || !library.usingXid || library.xid !== xid) {
        throw new Error("Open the personal Lockr directly or allow access to its encrypted key backup.");
      }
    }
    const items = [group("actions", node("strong", xid), button("Change xID", chooseXid)),
      node("code", library.profile.author), node("h3", "File encryption")];
    if (library.directoryKey) {
      items.push(node("p", "Unlocked with xID"), node("small", "Directory key fingerprint"),
        node("code", FileCrypto.fingerprint(library.directoryKey.encryption_key)),
        button("Lock", () => {
          library.lock();
          render();
          return profile();
        }));
    } else if (library.backup) {
      savedKeyControls(items);
      if (!library.own && !library.seed) {
        items.push(button("Unlock directory shares", () => unlockKey(profile, true)));
      }
    } else directoryControls(items);
    show("xID and encryption", ...items);
  }

  function directoryControls(items) {
    if (library.own && library.announcements.length) {
      items.push(node("p", "Restore this Lockr’s original owner key to manage encrypted files."));
    } else {
      items.push(node("p", "Use your linked identity across Lockrs. EpixNet keeps your private key on this device."),
        button("Unlock with xID", () => unlockKey(profile, true), "primary"));
      if (!library.announcements.length && !library.catalog.access) {
        items.push(button("Set up a separate Lockr key", chooseProtection));
      }
    }
    items.push(button("Restore key", restoreKey));
  }

  function unlockLabel(lockr) {
    if (!lockr.usingXid) return "Select xID";
    if (!lockr.backup && lockr.own && lockr.announcements.length) return "Restore key";
    return !lockr.backup || lockr.identityKey ? "Unlock with xID" : "Unlock key";
  }

  function savedKeyControls(items) {
    const method = library.identityKey ? "Linked xID" : "Passphrase";
    items.push(node("p", method + " · " + (library.seed ? "Unlocked" : "Locked")),
      node("small", "File key fingerprint"), node("code", library.backup.fingerprint));
    const actions = group("actions", button("Back up key", downloadKey));
    if (library.seed) {
      actions.append(button("Announce key", () => library.announceKey()), button("Lock", () => {
        library.lock();
        render();
        return profile();
      }));
    } else actions.append(button(unlockLabel(library), () => unlockKey(profile), "primary"));
    items.push(actions);
    if (library.identityKey) {
      items.push(node("small", "Keep a backup. Restoring it requires this exact linked identity on this Lockr."));
    } else if (manager) {
      items.push(node("small", "Open this Lockr directly to switch to xID unlock."), lockrLink(library.address));
    } else {
      items.push(button("Switch to xID unlock", () => library.seed ? switchProtection() : unlockKey(switchProtection)));
    }
  }

  const trust = "Only enter a unique passphrase on a Lockr you trust. This Xite can read unlocked keys and files.";
  const identityTrust = "EpixNet asks before unlocking with your linked identity. Only approve Xites you trust. The Xite receives the unlocked file key.";
  const announcement = "Your xID and public file key will be posted on this Lockr.";

  function password(newKey = false) {
    return Object.assign(input(256), { type: "password", autocomplete: newKey ? "new-password" : "current-password" });
  }

  async function finishKeySetup(result) {
    await loadMemberships();
    render();
    await profile();
    return result;
  }

  function chooseProtection() {
    show("Enable encryption",
      node("p", "Choose how to unlock files, folders and groups on this Lockr. " + announcement),
      group("key-method", node("strong", library.xid), node("code", library.signer),
        node("p", "No extra password. " + identityTrust),
        node("small", "Keep an encrypted backup and this exact linked identity for recovery."),
        button("Use linked xID", async () => finishKeySetup(await library.createIdentityKey()), "primary")),
      group("key-method", node("strong", "Separate passphrase"),
        node("p", "Require a passphrase in addition to selecting your linked xID."),
        button("Use passphrase", createProtectedKey)));
  }

  function switchProtection() {
    show("Switch to xID unlock?",
      node("strong", library.xid), node("code", library.signer), node("p", identityTrust, "note"),
      node("p", "This replaces the local passphrase backup. Your file key and sharing permissions stay the same."),
      node("small", "A copy of your old encrypted backup will download. Keep it with its passphrase until you have tested xID unlock."),
      group("actions", button("Cancel", profile), button("Back up and switch", async () => {
        downloadKey();
        await library.enableIdentityUnlock();
        return finishKeySetup("xID unlock enabled. Back up your updated key.");
      }, "primary")));
  }

  function createProtectedKey() {
    const phrase = password(true);
    const confirm = password(true);
    show("Create a passphrase", form("Create file key", async () => {
      if (phrase.value !== confirm.value) throw new Error("The passphrases differ.");
      return finishKeySetup(await library.createKey(phrase.value));
    }, node("p", trust, "note"), field("Passphrase", phrase), field("Repeat passphrase", confirm),
    node("small", "Use at least 14 characters. " + announcement + " Save your backup and passphrase separately.")));
  }

  function restoreKey() {
    const backup = Object.assign(node("input"), { type: "file", required: true, accept: ".json" });
    show("Restore file key", form("Continue", async () => {
      const file = backup.files[0];
      if (!file || file.size > 4096) throw new Error("Invalid backup.");
      const saved = JSON.parse(await file.text());
      if (saved?.locked?.v === 2) return finishKeySetup(await library.unlockIdentity(saved));
      if (saved?.locked?.v !== 1) throw new Error("Invalid backup.");
      const phrase = password();
      show("Restore file key", form("Restore", async () =>
        finishKeySetup(await library.unlock(phrase.value, saved)),
      node("p", trust, "note"), field("Passphrase", phrase)));
    }, node("p", "Choose a backup for this Lockr and linked identity. " + announcement),
    field("Encrypted backup", backup), node("small", identityTrust)));
  }

  function downloadKey() {
    const file = new Blob([JSON.stringify(library.backup)], { type: "application/json" });
    const anchor = node("a");
    anchor.href = URL.createObjectURL(file);
    anchor.download = "epix-lockr-key-" + library.address + ".json";
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(anchor.href), 30000);
  }

  async function unlockKey(next, directory = false) {
    if (!library.usingXid || !library.keyAccess) return profile();
    if (!library.backup && library.own && library.announcements.length) return profile();
    async function resume() {
      close();
      await loadMemberships();
      render();
      if (next !== render) return next();
    }
    if (directory || !library.backup) {
      await library.unlockDirectory();
      return resume();
    }
    if (library.identityKey) {
      await library.unlockIdentity();
      return resume();
    }
    const phrase = password();
    show("Unlock file key", form("Unlock key", async () => {
      await library.unlock(phrase.value);
      return resume();
    }, node("p", trust), field("Passphrase", phrase)));
  }

  async function retryPublish() {
    if (library.catalog.retired) return processAccess(null);
    const result = await library.publish();
    close();
    render();
    return result;
  }

  const reviewLimit = "The list of hidden and dismissed comments is full. Approval stays on to keep older hidden comments from reappearing.";

  function commentSettings(catalog) {
    const { required, full } = Files.commentReview(catalog);
    const enabled = Object.assign(node("input"), { type: "checkbox", checked: catalog.comments });
    const approval = Object.assign(node("input"), { type: "checkbox", checked: required, disabled: full });
    const visibility = node("label", null, "choice");
    visibility.append(enabled, node("span", "Show comments on public files"));
    const review = node("label", null, "choice");
    review.append(approval, node("span", "Require my approval before showing comments"));
    const hint = node("small");
    hint.setAttribute("aria-live", "polite");
    function describe() {
      if (full) hint.textContent = reviewLimit;
      else if (approval.checked) hint.textContent = "Only comments you approve can appear on your files.";
      else hint.textContent = "When comments are on, even comments awaiting review will appear immediately. Hidden comments and blocked authors stay hidden.";
    }
    approval.onchange = describe;
    describe();
    return {
      controls: group("", visibility, review, hint),
      value: () => ({ comments: enabled.checked, requireCommentApproval: approval.checked })
    };
  }

  function manage(lockr) {
    const title = input(60, lockrName(lockr));
    const comments = commentSettings(lockr.catalog);
    const used = new TextEncoder().encode(lockr.raw).length;
    const meter = node("progress");
    meter.max = 8 * 1048576;
    meter.value = used;
    meter.setAttribute("aria-label", "Catalog usage");
    show("Manage Lockr", form("Save changes", () => update(lockr, { name: title.value.trim(), ...comments.value() }),
      field("Lockr name", title), comments.controls),
      group("note", node("strong", "Catalog · " + size(used) + " of 8 MiB"), meter,
        node("small", fileCount(lockr.catalog.total ?? lockr.catalog.files.length) + " in this Lockr.")),
      node("small", "Your files, Lockr name and moderation decisions stay with this address. Only the owner can change them."),
      group("actions", button("Publish again", retryPublish)));
  }

  function readerName(author) {
    const user = library.contacts.find(c => c.author === author);
    // Isolate the name so its text direction cannot reorder the address suffix.
    return user ? "\u2068" + user.display_name + "\u2069 (" + author.slice(-7) + ")" : author;
  }

  function grantSummary(readers) {
    return readers.length ? "You and " + readers.map(readerName).join(", ") : "Only you";
  }

  function myGroups(lockr, body, text) {
    const { catalog, activeAuthor } = lockr;
    const notices = catalog.memberships || [];
    const list = group("rows");
    const progress = node("progress");
    progress.max = notices.length || 1;
    progress.setAttribute("aria-label", "Checking your memberships");
    body.append(node("p", "Only groups shared with your unlocked identity appear here. Member lists stay private."), progress);
    let index = 0;
    function stillViewing() {
      return progress.isConnected && library === lockr && catalog === lockr.catalog &&
        lockr.usingXid && activeAuthor === lockr.activeAuthor && lockr.seed;
    }
    function batch() {
      if (!stillViewing()) return;
      const stop = performance.now() + 14;
      while (index < notices.length && performance.now() < stop) {
        const name = lockr.membershipName(notices[index++]);
        if (name?.toLowerCase().includes(text)) {
          list.append(group("row", group("tile", icon("groups")), group("grow", node("strong", name),
            node("small", "Member · " + lockr.xid))));
          if (!list.isConnected) body.append(list);
        }
      }
      progress.value = index;
      if (index < notices.length) scanTimer = setTimeout(batch, 0);
      else {
        progress.remove();
        if (!list.childElementCount) body.append(node("p", text ? "No matching groups." :
          "No groups shared with this identity.", "note"));
      }
    }
    batch();
  }

  function groupList(body, text) {
    const policy = library.policy();
    $("actions").append(button("New group", () => editGroup(), "primary", "plus"));
    body.append(node("p", "Edit a group once to update every file and folder shared with it. Only you can see the member list."));
    const list = group("rows");
    const assignments = new Map();
    for (const rule of [...policy.files, ...policy.folders]) {
      for (const id of rule.groups) assignments.set(id, (assignments.get(id) || 0) + 1);
    }
    for (const item of policy.groups) {
      if (!item.name.toLowerCase().includes(text)) continue;
      const count = assignments.get(item.id) || 0;
      list.append(group("row", group("tile", icon("groups")), group("grow", node("strong", item.name),
        node("small", item.members.map(readerName).join(", ") || "No members"),
        node("small", count + (count === 1 ? " direct assignment" : " direct assignments"))),
        button("Edit group", () => editGroup(item.id))));
    }
    if (list.childElementCount) body.append(list);
    else body.append(node("p", text ? "No matching groups." : "Create a group to start sharing.", "note"));
  }

  function addPublicFile(files, entry) {
    if (folderType === "encrypted" || (entry.folder ?? null) !== folderId) return;
    files.push(fileItem(entry));
  }

  function addEncryptedFile(files, entry, discovered) {
    const details = detailsFor(entry);
    if (!details) return;
    let parent = null;
    for (const part of details.path || []) {
      discovered?.set(part.id, { ...part, parent });
      parent = part.id;
    }
    if (parent === folderId) files.push({ entry, label: details.name, kind: "encrypted" });
  }

  // Public and encrypted folders can share an ID. Only legacy readers
  // need to reconstruct the encrypted tree from individual file paths.
  function folderContents(policy, encrypted) {
    const files = [], candidates = [];
    if ((indexedVisitor(library) || library.partial) && !folderType) return { files, candidates };
    const parents = policy && new Map(policy.files.map(rule => [rule.id, rule.folder]));
    const discovered = policy || indexedVisitor(library) ? null : encrypted;
    for (const entry of currentWindow()?.rows ?? library.catalog.files) {
      if (!entry.envelope) {
        addPublicFile(files, entry);
        continue;
      }
      if (!library.seed || folderType === "public") continue;
      if (parents && (parents.get(entry.id) ?? null) !== folderId) continue;
      candidates.push(entry);
      addEncryptedFile(files, entry, discovered);
    }
    return { files, candidates };
  }

  function visibility(type) {
    return type === "public" ? node("span", "Public", "tag") : node("span", "Encrypted", "tag encrypted");
  }

  function folderTrail(body, folders, here) {
    const trail = [];
    for (let item = here; item && !trail.includes(item); item = folders.get(item.parent)) trail.unshift(item);
    if (here || folderType === "unfiled") {
      const crumbs = group("actions crumbs", button("All folders", () => select("folder"), "plain", "folder"));
      for (const item of trail) {
        crumbs.append(node("small", "/"), button(item.name, () => select("folder", item.id, folderType), "plain"));
      }
      if (here) crumbs.append(visibility(folderType));
      else crumbs.append(node("small", "/"), node("strong", "Unfiled"));
      body.append(crumbs);
    }
    return trail.length;
  }

  function folderHeader(body, folders, policy, resolved) {
    const here = folders.get(folderId);
    const depth = folderTrail(body, folders, here);
    if (!here && !library.seed) {
      body.append(group("note folder-lock", node("p", "Unlock your file key to see encrypted folders and files."),
        button(unlockLabel(library), () => unlockKey(render))));
    }
    if (!library.own) return;
    const actions = $("actions");
    if (folderType === "public") {
      actions.append(button("Edit public folder", () => editPublicFolder(here)));
      body.append(node("p", "Anyone can see this folder and download its files."));
    } else if (here && policy) {
      actions.append(button("Manage access", () => editFolder(here.id)));
      body.append(node("p", "Default readers for files in this folder and its subfolders · " + grantSummary(resolved.people(here))));
    }
    if (depth >= 8) return;
    if (folderType !== "encrypted") {
      actions.append(button("New public folder", () => editPublicFolder(), "", "plus"));
    }
    if (folderType !== "public" && (policy || !library.seed)) {
      const create = () => editFolder();
      actions.append(button("New encrypted folder", () => library.seed ? create() : unlockKey(create), "primary", "plus"));
    }
  }

  function matchingFolders(folders, text) {
    const matches = [];
    for (const [type, tree] of Object.entries(folders)) {
      if (folderType && type !== folderType) continue;
      for (const folder of tree.values()) {
        if (folder.parent === folderId && folder.name.toLowerCase().includes(text)) matches.push({ type, folder });
      }
    }
    return matches.sort((a, b) => a.folder.name.localeCompare(b.folder.name));
  }

  function subfolderRows(body, folders, text, resolved) {
    const matches = matchingFolders(folders, text);
    if (!matches.length) return false;
    folderPage = Math.min(folderPage, Math.ceil(matches.length / pageSize) - 1);
    if (matches.length > pageSize) {
      const flip = next => { folderPage = next; render(); };
      body.append(pager(folderPage, pageSize, matches.length, flip, countText(matches.length) + " folders"));
    }
    const list = group("rows");
    const start = folderPage * pageSize;
    for (const { type, folder } of matches.slice(start, start + pageSize)) {
      const open = () => select("folder", folder.id, type);
      const info = group("grow", button(folder.name, open, "row-title"));
      if (type === "encrypted" && resolved) info.append(node("small", grantSummary(resolved.people(folder))));
      const row = group("row folder-row", group(type === "public" ? "tile" : "tile encrypted", icon("folder")),
        info, visibility(type), button("Open", open));
      if (type === "public") dropTarget(row, folder.id);
      list.append(row);
    }
    body.append(list);
    return true;
  }

  function folderPolicy(body) {
    if (!library.own || !library.seed || folderType === "public") return null;
    try { return library.policy(); }
    catch {
      body.append(node("p", "Unlock the original file key to manage encrypted folders.", "note"));
      return null;
    }
  }

  function ownerFolderSummary(body, files, candidates, folders, policy) {
    const publicFiles = files.filter(item => !item.entry.envelope).map(item => item.entry);
    if (publicFiles.length && folders.public.size) {
      $("actions").append(button("Move public files", () => movePublicFiles(publicFiles)));
    }
    // Only the unlocked policy tells us which encrypted files are at root.
    const exact = folderType === "public" || policy || !library.catalog.files.some(file => file.envelope);
    const count = countText(currentWindow()?.count ?? (publicFiles.length + candidates.length));
    if (exact) body.append(node("small", count + " files directly in this folder.", "folder-count"));
    else if (!folderId) body.append(node("small", fileCount(publicFiles.length) + " visible at the top level.", "folder-count"));
  }

  function emptyFolderMessage(text) {
    if (text) return "No matches in this folder.";
    if (folderType) return "This folder is empty.";
    return library.own ? "Create a folder to upload your first file." : "No folders to show yet.";
  }

  // The node handles publishing even after this tab closes. A live owner
  // session can collect its receipt and finish the already approved cleanup.
  let inboxTimer;
  function watchPublication(lockr) {
    if (!lockr.waitingInbox || library !== lockr) return;
    clearTimeout(inboxTimer);
    inboxTimer = setTimeout(async () => {
      if (library !== lockr || !lockr.waitingInbox) return;
      if (!busy) {
        try {
          const message = await lockr.checkInboxPublication();
          if (message && library === lockr && !busy) status(message);
        } catch (error) {
          if (library === lockr && !busy) status(error.message, true);
        }
      }
      watchPublication(lockr);
    }, 4000);
  }

  function explorerChanges(changes) {
    const rows = group("rows explorer-list");
    const controls = group("public-pages");
    function draw(page) {
      const start = page * pageSize;
      rows.replaceChildren();
      for (const item of changes.slice(start, start + pageSize)) {
        const file = item.row || item.entry;
        rows.append(group("row", node("small", item.kind), node("strong", item.name, "grow"),
          node("small", file ? size(file.size) : "")));
      }
      rows.scrollTop = 0;
      if (changes.length > pageSize) controls.replaceChildren(pager(page, pageSize, changes.length, draw, fileCount(changes.length), true));
    }
    draw(0);
    return group("explorer-review", rows, controls);
  }

  const explorerReviews = new WeakMap();

  function reviewExplorer(plan, automatic = false) {
    if (!plan) throw new Error("The local folder is unavailable.");
    const { folder, changes } = plan;
    folder.active();
    if (folder.lockr !== library) throw new Error("Open the folder again.");
    const seen = explorerReviews.get(library) || new Map();
    const key = JSON.stringify([library.signer, folder.folder, folder.path]);
    if (!changes.length) {
      seen.delete(key);
      return "No local changes found.";
    }
    const revision = plan.revision ?? UploadQueue.FolderImport.fingerprint(changes);
    if (automatic && seen.get(key) === revision) return;
    showExplorerReview(plan);
    seen.set(key, revision);
    explorerReviews.set(library, seen);
  }

  function showExplorerReview(plan) {
    const { folder, changes } = plan;
    const missing = changes.filter(item => !item.row).length;
    const title = folder.encrypted ? "Encrypt, sign and publish" : "Sign and publish public files";
    const policy = folder.encrypted ? library.policy() : null;
    const index = policy ? Access.resolve(policy) : library.publicFolders();
    const trail = index.path(folder.folder).map(item => item.name).join(" / ");
    const details = [node("p", lockrName(library) + " / " + trail, "explorer-path"),
      node("strong", fileCount(changes.length) + " to review"), explorerChanges(changes)];
    if (policy) {
      const readers = index.people(policy.folders.find(f => f.id === folder.folder));
      details.push(node("p", "New files inherit folder access. " + grantSummary(readers) +
        ". Replacements keep their individual permissions."),
        node("p", "Lockr checks that it can decrypt these files and waits for a peer to confirm publication. Only then does it delete the plaintext originals from this inbox. If a check fails, review the files here to retry."));
    } else {
      details.push(node("p", "Anyone with the link can read these files. Each file downloads on demand."));
    }
    const confirm = Object.assign(node("input"), { type: "checkbox" });
    const approve = button("Sign & Publish", async () => {
      const lockr = folder.lockr;
      if (lockr !== library) throw new Error("Open the folder again.");
      approve.disabled = true;
      confirm.disabled = true;
      try {
        const report = transferMeter();
        const reviewed = plan.prepare ? await plan.prepare() : plan;
        const message = await lockr.importFolder(reviewed, report, confirm.checked);
        watchPublication(lockr);
        return message;
      } finally {
        close();
        render();
      }
    }, "primary");
    if (missing) {
      details.push(node("p", "A missing local copy can still be shared by peers. Leave this unchecked to keep its listing."),
        group("choice", field("Confirm removal of " + fileCount(missing) + " from this Lockr", confirm)));
      approve.disabled = missing === changes.length;
      confirm.onchange = () => { approve.disabled = missing === changes.length && !confirm.checked; };
    }
    show(title, ...details, group("actions", approve, button("Cancel", close)));
  }

  async function explorerPath(folder) {
    const path = await folder.prepare();
    const location = node("code", path, "explorer-path");
    const instructions = folder.encrypted
      ? "This inbox is outside your Xite. Lockr removes the plaintext copies after checking decryption and receiving confirmation from a peer. Keep a backup elsewhere if needed."
      : "Only put public files here. Use Upload for other formats or for private files.";
    show("Explorer folder", node("p", "Open this path inside your EpixNet profile folder."), location,
      node("p", instructions, "note"),
      node("p", "Copy files here, then return to this folder in Lockr to review changes. " +
        (folder.encrypted ? "Remove published files in Lockr." : "Removing a local file also requires confirmation.")),
      group("actions", button("Copy path", async () => {
        await navigator.clipboard.writeText(path);
        return "Path copied.";
      }), button("Check now", async () => reviewExplorer(await folder.scan(true)), "primary")));
  }

  async function canImport(lockr) {
    try { return (await lockr.cmd("serverInfo"))?.file_import === true; }
    catch { return false; }
  }

  function canPromptExplorer(area, lockr) {
    return area.isConnected && library === lockr && !busy && !panel.open && !document.hidden;
  }

  async function scanExplorer(area, folder, overview, update) {
    const plan = await folder.preview(overview);
    if (!canPromptExplorer(area, folder.lockr)) return;
    update(plan?.changes.length || 0);
    if (plan) reviewExplorer(plan, true);
  }

  function localChangeLabel(count) {
    return countText(count) + " local change" + (count === 1 ? "" : "s");
  }

  function updateExplorerBanner(banner, review, count, pending, last) {
    const state = count + "/" + pending;
    if (state === last) return last;
    banner.replaceChildren();
    if (pending) banner.append(node("small", "Waiting for a peer. EpixNet will retry automatically."));
    if (count) banner.append(node("strong", localChangeLabel(count)), review);
    return state;
  }

  // Tie polling to the current view. A detached panel or an identity
  // change cannot display results belonging to the previous owner.
  async function watchExplorer(body, policy) {
    const lockr = library, id = folderId, encrypted = folderType === "encrypted";
    if (!lockr.indexed || lockr.catalog.retired) return;
    const strip = group("explorer");
    const banner = group("actions");
    banner.setAttribute("role", "status");
    body.append(strip);
    let folder;
    try {
      if (!await canImport(lockr) || !strip.isConnected) return;
      folder = new UploadQueue.FolderImport(lockr, id, encrypted, policy);
    } catch { return; }
    strip.append(button("Explorer folder", () => explorerPath(folder), "plain", "folder"), banner);
    const review = button("Review changes", async () => reviewExplorer(await folder.preview()), "primary");
    let last;
    async function scan() {
      if (!strip.isConnected || library !== lockr) return;
      if (canPromptExplorer(strip, lockr)) {
        try {
          await scanExplorer(strip, folder, false, count => {
            const pending = lockr.waitingInbox === folder.path;
            last = updateExplorerBanner(banner, review, count, pending, last);
          });
        } catch (error) {
          last = null;
          banner.replaceChildren(node("small", error.message));
        }
      }
      if (strip.isConnected) setTimeout(scan, 4500);
    }
    setTimeout(scan, 200);
  }

  function updateOverviewNotice(area, notices, { name, watch }, count) {
    const previous = notices.get(watch);
    if (count === (previous?.count || 0)) return;
    previous?.row.remove();
    notices.delete(watch);
    if (count) {
      const open = () => select("folder", watch.folder, watch.encrypted ? "encrypted" : "public");
      const label = name + " · " + localChangeLabel(count);
      const row = group("explorer", node("strong", label), button("Open folder", open, "plain", "folder"));
      notices.set(watch, { count, row });
      area.append(row);
    }
    area.hidden = !notices.size;
  }

  // Walk the overview one folder at a time. Never poll in the
  // background or when the owner is already reviewing an operation.
  async function watchOverview(body, policy) {
    const lockr = library;
    if (!lockr.own || !lockr.indexed || lockr.catalog.retired) return;
    const area = node("div");
    area.hidden = true;
    body.append(area);
    if (!await canImport(lockr) || !area.isConnected) return;
    const folders = UploadQueue.FolderImport.overview(lockr, policy);
    if (!folders.length) return;
    const notices = new Map();
    let i = 0;
    async function scan() {
      if (!area.isConnected || library !== lockr) return;
      if (canPromptExplorer(area, lockr)) {
        const current = folders[i];
        i = (i + 1) % folders.length;
        // A failed scan cannot establish that a file went missing.
        const update = count => updateOverviewNotice(area, notices, current, count);
        await scanExplorer(area, current.watch, true, update).catch(() => update(0));
      }
      if (area.isConnected) setTimeout(scan, i ? 200 : 4500);
    }
    setTimeout(scan, 200);
  }

  function folderList(body, text) {
    const policy = folderPolicy(body);
    const privateFolders = indexedVisitor(library) && library.seed ? library.sharedFolders() : policy?.folders || [];
    const folders = {
      public: new Map((library.catalog.folders || []).map(folder => [folder.id, folder])),
      encrypted: new Map(privateFolders.map(folder => [folder.id, folder]))
    };
    const { files, candidates } = folderContents(policy, folders.encrypted);
    const tree = folders[folderType] || folders.public;
    if (folderId && !tree.has(folderId)) return showView("folder");
    const resolved = policy && Access.resolve(policy);
    folderHeader(body, tree, policy, resolved);
    if (!picker && !folderType) void watchOverview(body, policy);
    if (!picker && canUpload(library)) {
      void watchExplorer(body, policy);
      body.append(node("small", "Drop files here or choose Upload. Review the queue before sharing.", "drop-hint"));
    }
    const unfiled = (indexedVisitor(library) || library.partial) && library.hasUnfiled && !folderType;
    if (unfiled) $("actions").append(button("Unfiled", () => select("folder", null, "unfiled"), "", "file"));
    if (library.own) ownerFolderSummary(body, files, candidates, folders, policy);
    const hasFolders = subfolderRows(body, folders, text, resolved);
    const scanning = scanNames(body, candidates);
    const items = files.filter(item => item.label.toLowerCase().includes(text));
    if (items.length || currentWindow()?.count > pageSize) {
      items.sort((a, b) => b.entry.created - a.entry.created);
      return fileRows(body, filePageItems(items), items.map(item => item.entry));
    }
    bulk?.selection.clear();
    if (hasFolders || scanning || (unfiled && !text)) return;
    body.append(node("p", emptyFolderMessage(text), "note"));
  }

  function folderPicker(folders, index, current, exclude) {
    const select = node("select");
    select.add(new Option("No folder", ""));
    for (const item of folders) {
      const path = index.path(item.id);
      if (exclude && (path.length >= 8 || path.some(f => f.id === exclude))) continue;
      select.add(new Option(path.map(f => f.name).join(" / "), item.id));
    }
    select.value = current || "";
    return select;
  }

  function peoplePicker(selected) {
    return RecipientPicker.create(library, selected);
  }

  const verifyKeys = "Compare each signing address and key fingerprint with the reader before sharing.";
  function grantPicker(policy, rule, mode = "file") {
    const folder = mode === "folder";
    const index = Access.resolve(policy);
    const location = folder ? "parent" : "folder";
    const excludeFolder = folder ? rule.id : null;
    const destination = mode === "upload" ? null :
      folderPicker(policy.folders, index, rule[location], excludeFolder);
    const people = peoplePicker(rule.people);
    const grants = RecipientPicker.grants(policy.groups, rule, readerName);
    const parentInfo = node("small");
    const summary = node("p", null, "note");
    summary.setAttribute("aria-live", "polite");
    const content = group("grants");
    if (destination) content.append(field(folder ? "Encrypted parent folder" : "Encrypted folder", destination));
    content.append(parentInfo, grants.list, node("strong", "Direct readers"), people.list, node("small", verifyKeys), summary);

    function target() {
      return destination ? destination.value || null : rule.folder;
    }
    function value() {
      const draft = { ...rule, [location]: target(), people: people.values() };
      delete draft.exclude;
      return { ...draft, ...grants.values() };
    }
    function updateFolder() {
      const id = target();
      const parent = folder && policy.folders.find(item => item.id === id);
      parentInfo.hidden = !parent;
      if (parent) parentInfo.textContent = "Inherited access · " + grantSummary(index.people(parent)) + ". Edit the parent folder to change it.";
      grants.setFolder(folder ? null : index.inherited(id));
    }
    function updateSummary() {
      try { summary.textContent = "Can read · " + grantSummary(index.people(value())); }
      catch (error) { summary.textContent = error.message; }
    }
    if (destination) destination.onchange = updateFolder;
    content.onchange = updateSummary;
    updateFolder();
    updateSummary();
    return { content, value };
  }

  const countText = n => n.toLocaleString("en-US");
  const fileCount = n => countText(n) + (n === 1 ? " file" : " files");
  const clock = ms => {
    const seconds = Math.floor(ms / 1000);
    const minutes = Math.floor(seconds / 60);
    if (minutes >= 60) return Math.floor(minutes / 60) + "h " + minutes % 60 + "m";
    if (minutes >= 1) return minutes + "m " + seconds % 60 + "s";
    return seconds + "s";
  };
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));

  const activityLabels = {
    checking: "Checking access and keys", verifying: "Verifying the catalog",
    saving: "Saving changes", signing: "Signing the catalog",
    rollback: "Removing temporary chunks", cleanup: "Removing old chunks",
    publishing: "Publishing to peers", grant: "Updating file keys",
    rotate: "Re-encrypting files", path: "Updating folder paths"
  };

  function activityStage(phase) {
    if (["checking", "working", "rollback"].includes(phase)) return 0;
    if (phase === "publishing") return 2;
    return 1;
  }

  function activityInfo({ phase, total, done }, plan) {
    if (total) return countText(done) + " of " + countText(total) + " chunks removed";
    if (phase === "publishing") return "Signed locally. Waiting for the node to respond.";
    if (phase === "signing") return "EpixNet is checking and signing the updated files.";
    if (plan?.changes.length) return fileCount(plan.changes.length) + " in this update";
    return "Updating this Lockr";
  }

  function fileVolume({ bytes, processed, mode }) {
    if (bytes) return size(processed) + " of " + size(bytes) + " to encrypt";
    if (mode === "grant") return "Updating access without rewriting file data";
    return "Updating encrypted metadata";
  }

  function warnBeforeLeaving(event) {
    event.preventDefault();
    event.returnValue = "";
  }

  // These controls stay responsive while run() holds the editing lock. The
  // library awaits report() at every chunk and before committing a new catalog.
  function startActivity(plan) {
    const card = $("activity").content.firstElementChild.cloneNode(true);
    const get = name => card.querySelector("." + name);
    const bar = card.querySelector("progress");
    const pause = get("pause"), cancel = get("cancel");
    const start = performance.now();
    let frame = { phase: "checking" }, lastPaint = 0, workStart = 0;
    let paused = 0, pausedTime = 0, resume, cancelling = false;
    const stoppable = () => !!plan && ["checking", "working"].includes(frame.phase);

    function advice(pending) {
      if (paused) return "Changes are on hold. Keep this tab open to resume.";
      if (pending || frame.phase === "rollback") return "Cleaning up before returning to your review.";
      if (stoppable()) return "Keep this tab open. You can pause or cancel before saving.";
      return "Keep this tab open while EpixNet finishes.";
    }

    function paintFile(elapsed, pending) {
      const { name, current, files, done, total } = frame;
      get("filename").textContent = name;
      get("file-count").textContent = "File " + countText(current) + " of " + countText(files);
      get("volume").textContent = fileVolume(frame);
      const active = elapsed - workStart;
      if (!paused && !pending && active >= 3000 && done >= 3 && done < total) {
        const remaining = Math.max(1000, active * (total - done) / done);
        get("eta").textContent = "About " + clock(remaining) + " left in this step";
      }
    }

    function paintProgress() {
      const { total, done, phase } = frame;
      if (total) {
        bar.max = total;
        bar.value = done;
        get("percent").textContent = Math.floor(done / total * 100) + "%";
      } else {
        bar.removeAttribute("value");
        get("percent").textContent = "";
      }
      const stage = activityStage(phase);
      for (const [index, el] of [...card.querySelectorAll(".stage")].entries()) {
        el.classList.toggle("current", index === stage);
        el.classList.toggle("complete", index < stage);
      }
    }

    function paint() {
      const pending = stoppable() && cancelling;
      const elapsed = (paused || performance.now()) - start - pausedTime;
      get("elapsed").textContent = clock(elapsed) + " elapsed";
      let label = activityLabels[frame.mode || frame.phase];
      if (pending) label = "Cancelling…";
      else if (paused) label = "Paused";
      if (get("phase").textContent !== label) get("phase").textContent = label;
      get("job-actions").hidden = !stoppable() || cancelling;
      get("advice").textContent = advice(pending);

      const working = frame.phase === "working";
      get("eta").textContent = "";
      get("job-file").hidden = !working;
      if (working) paintFile(elapsed, pending);
      get("job-info").hidden = working;
      get("job-info").textContent = activityInfo(frame, plan);
      paintProgress();
      lastPaint = performance.now();
    }

    function unpause() {
      if (paused) pausedTime += performance.now() - paused;
      paused = 0;
      pause.textContent = "Pause";
      resume?.();
      resume = null;
    }
    pause.onclick = () => {
      if (!stoppable() || cancelling) return;
      if (paused) unpause();
      else {
        paused = performance.now();
        pause.textContent = "Resume";
      }
      paint();
    };
    cancel.onclick = () => {
      if (!stoppable()) return;
      cancelling = true;
      unpause();
      paint();
    };
    addEventListener("beforeunload", warnBeforeLeaving);
    const timer = setInterval(paint, 1000);
    $("close").hidden = true;
    status("");
    show(plan ? "Updating access" : "Finishing changes", card);
    paint();
    return {
      cancel: cancel.onclick,
      async report(next) {
        const changed = frame.phase !== next.phase;
        if (next.phase === "working" && changed) workStart = performance.now() - start - pausedTime;
        // A cancel requested during the last write still stops the commit.
        if (cancelling && next.phase !== "rollback") throw new DOMException("Cancelled", "AbortError");
        frame = next;
        if (changed || performance.now() - lastPaint >= 40 || next.done === next.total) {
          paint();
          await tick();
        }
        if (paused) await new Promise(resolve => { resume = resolve; });
        if (cancelling && next.phase !== "rollback") throw new DOMException("Cancelled", "AbortError");
      },
      finish() {
        clearInterval(timer);
        removeEventListener("beforeunload", warnBeforeLeaving);
        $("close").hidden = false;
      }
    };
  }

  async function processAccess(plan) {
    const lockr = library;
    const review = [...$("panel-body").children];
    const task = activity = startActivity(plan);
    try {
      const result = plan ? await lockr.applyAccess(plan, undefined, task.report) : await lockr.publish(task.report);
      if (lockr !== library || !panel.open) return;
      close();
      render();
      return (plan?.changes.length ? fileCount(plan.changes.length) + " updated. " : "") + result;
    } catch (error) {
      if (lockr !== library || !panel.open) return;
      if (plan && lockr.raw === plan.raw) show("Review access", ...review);
      else { close(); render(); }
      if (error.name === "AbortError") return "Cancelled. File permissions are unchanged.";
      throw error;
    } finally {
      task.finish();
      activity = null;
    }
  }

  async function reviewAccess(next, title) {
    if (library.partial) await library.completeCatalog();
    const plan = library.previewAccess(next);
    const view = Access.resolve(plan.policy);
    const files = new Map(plan.policy.files.map(rule => [rule.id, rule]));
    const entries = new Map(library.catalog.files.map(entry => [entry.id, entry]));
    const people = new Set();
    const count = plan.changes.length;
    let rotate = 0;
    for (const change of plan.changes) {
      if (change.mode === "rotate") rotate++;
      for (const id of [...change.removed, ...view.people(files.get(change.id))]) people.add(id);
    }
    const previous = [...$("panel-body").children];
    const previousTitle = $("panel-title").textContent;
    const items = group("review");
    const pages = group("");
    const pageSize = 10;
    function draw(page) {
      const start = page * pageSize;
      items.replaceChildren();
      for (const change of plan.changes.slice(start, start + pageSize)) {
        const entry = entries.get(change.id);
        const name = (detailsFor(entry) || library.details(entry)).name;
        const card = group("change", node("strong", name));
        if (!entry.envelope) card.append(node("small", "Encrypt the public file. Earlier public copies remain available."));
        else if (entry.envelope.kind !== "file-v2") card.append(node("small", "Replace all previous grants on this older file."));
        for (const [label, authors] of [["Gain access", change.added], ["Lose access", change.removed]]) {
          if (authors.length) card.append(node("small", label + " · " + authors.map(readerName).join(", ")));
        }
        const file = files.get(change.id);
        if (change.pathChanged) {
          card.append(node("small", "Folder · " + (view.path(file.folder).map(f => f.name).join(" / ") || "No folder")));
        }
        card.append(node("small", "Can read after this change · " + grantSummary(view.people(file))));
        items.append(card);
      }
      items.scrollTop = 0;
      if (count > pageSize) pages.replaceChildren(pager(page, pageSize, count, draw));
    }
    draw(0);
    const content = [node("strong", title), node("p", count ? fileCount(count) + " will change." :
      "No existing file needs an update. Other grants still apply.")];
    if (count) content.push(group("", items, pages));
    if (plan.changes.some(change => change.pathChanged)) {
      content.push(node("small", "Each reader can see the full folder path of their shared file."));
    }
    if (people.size) {
      const identities = node("details");
      identities.append(node("summary", "Check affected readers"));
      for (const id of people) identities.append(node("small", readerName(id)), node("code", id), node("code", plan.policy.pins[id]));
      content.push(identities);
    }
    if (rotate) content.push(node("p", "Re-encrypting " + fileCount(rotate) + " needs the original data and about " +
      size(plan.bytes) + " of extra space. Password links stop working for re-encrypted files. Earlier copies still work.", "note"));
    else if (count) content.push(node("p", "Only keys or folder paths will change. File data stays in place.", "note"));
    content.push(group("actions", button("Back", () => show(previousTitle, ...previous)),
      button("Apply changes", () => processAccess(plan), "primary")));
    show("Review access", ...content);
  }

  function editGroup(id) {
    const policy = library.policy();
    const item = policy.groups.find(g => g.id === id) || { id: Access.id(), members: [] };
    const name = input(60, item.name);
    const people = peoplePicker(item.members);
    const editor = form("Review changes", () => {
      const next = structuredClone(policy);
      const updated = { ...item, name: name.value.trim(), members: people.values() };
      if (next.groups.some(g => g.id !== id && g.name === updated.name)) throw new Error("Choose a different group name.");
      next.groups = [...next.groups.filter(g => g.id !== id), updated];
      return reviewAccess(next, (id ? "Update " : "Create ") + updated.name);
    }, field("Group name", name), node("strong", "Members"), people.list,
      node("small", "Members can see the group name. Only you can see the roster. " + verifyKeys));
    show(id ? "Edit group" : "New group", editor);
    if (id) $("panel-body").append(button("Delete group", () => {
      const next = structuredClone(policy);
      next.groups = next.groups.filter(g => g.id !== id);
      for (const grant of [...next.folders, ...next.files]) {
        grant.groups = grant.groups.filter(groupId => groupId !== id);
        if (!grant.exclude) continue;
        grant.exclude.groups = grant.exclude.groups.filter(groupId => groupId !== id);
        if (!grant.exclude.groups.length && !grant.exclude.people.length) delete grant.exclude;
      }
      return reviewAccess(next, "Delete " + item.name + " from all files and folders");
    }, "danger"));
  }

  function publicPicker(current, exclude) {
    return folderPicker(library.catalog.folders || [], library.publicFolders(), current, exclude);
  }

  function editPublicFolder(existing) {
    const lockr = library;
    const folders = lockr.catalog.folders || [];
    const folder = existing || { id: Access.id(), parent: folderId };
    const name = input(60, folder.name);
    const parent = publicPicker(folder.parent, folder.id);
    const editor = form(existing ? "Save changes" : "Create public folder", () => {
      const updated = { id: folder.id, name: name.value.trim(), parent: parent.value || null };
      if (folders.some(f => f.id !== updated.id && f.name === updated.name && f.parent === updated.parent)) {
        throw new Error("A public folder with that name already exists here.");
      }
      return update(lockr, { folders: [...folders.filter(f => f.id !== updated.id), updated] });
    }, field("Folder name", name), field("Public parent folder", parent),
      node("small", "Anyone can see the name and location of this folder."));
    show(existing ? "Edit public folder" : "New public folder", editor);
    if (!existing) return;
    const used = folders.some(f => f.parent === folder.id) || lockr.catalog.files.some(f => f.folder === folder.id);
    if (used) $("panel-body").append(node("small", "Move the files and subfolders out before deleting this folder."));
    else $("panel-body").append(button("Delete empty folder", () => {
      show("Delete public folder?", node("p", folder.name), button("Delete folder", () =>
        updatePublicLocation(lockr, { folders: folders.filter(f => f.id !== folder.id) }, folder.parent), "danger"));
    }, "danger"));
  }

  async function updatePublicLocation(lockr, changes, folder) {
    const result = await lockr.save({ ...lockr.catalog, ...changes });
    close();
    await select("folder", folder, "public");
    return result;
  }

  function savePublicFiles(lockr, chosen, destination, name) {
    if (!chosen.size) throw new Error("Select at least one public file.");
    const folder = destination.value || null;
    if (name === undefined && !lockr.catalog.files.some(entry => chosen.has(entry.id) && (entry.folder ?? null) !== folder)) {
      throw new Error("Choose a different public destination.");
    }
    const files = lockr.catalog.files.map(entry => {
      if (entry.envelope || !chosen.has(entry.id)) return entry;
      const moved = { ...entry, folder, name: name ?? entry.name };
      if (moved.name !== entry.name) delete moved.creator;
      return moved;
    });
    return updatePublicLocation(lockr, { files }, folder);
  }

  function editPublicFile(lockr, entry) {
    const destination = publicPicker(entry.folder);
    const name = input(255, entry.name);
    const save = () => savePublicFiles(lockr, new Set([entry.id]), destination, name.value.trim());
    show("Move or rename public file", form("Save changes", save,
      field("File name", name), field("Public folder", destination),
      ...(entry.creator ? [node("small", "Renaming clears the creator signature. Moving keeps it.")] : []),
      node("small", "This file stays public. To restrict future access, choose Encrypt file instead.")));
  }

  function movePublicFiles(entries) {
    const lockr = library;
    const destination = publicPicker(folderId);
    const selected = new Set();
    const search = Object.assign(node("input"), { type: "search", value: $("query").value, placeholder: "Search by name" });
    const count = node("small");
    const options = group("choices");
    const pages = group("");
    function filtered() {
      const text = search.value.trim().toLowerCase();
      return entries.filter(file => file.name.toLowerCase().includes(text));
    }
    function draw(page = 0) {
      const matches = filtered();
      count.textContent = fileCount(selected.size) + " selected";
      options.replaceChildren();
      if (!matches.length) options.append(node("small", "No matches in this folder."));
      for (const file of matches.slice(page * pageSize, (page + 1) * pageSize)) {
        const box = Object.assign(node("input"), { type: "checkbox", checked: selected.has(file.id) });
        box.onchange = () => {
          if (box.checked) selected.add(file.id);
          else selected.delete(file.id);
          count.textContent = fileCount(selected.size) + " selected";
        };
        const row = node("label", null, "choice");
        row.append(box, group("grow", node("strong", file.name), node("small", size(file.size))));
        options.append(row);
      }
      pages.replaceChildren();
      if (matches.length > pageSize) pages.append(pager(page, pageSize, matches.length, draw));
    }
    const all = button("Select all matches", () => {
      for (const file of filtered()) selected.add(file.id);
      draw();
    }, "plain");
    const clear = button("Clear", () => { selected.clear(); draw(); }, "plain");
    search.oninput = () => draw();
    draw();
    show("Move public files", form("Move selected files", () => savePublicFiles(lockr, selected, destination),
      field("Files in this folder", search), group("actions", all, clear, count), options, pages,
      field("Public destination", destination), node("small", "These files stay public.")));
  }

  function editFolder(id) {
    const policy = library.policy();
    const folder = policy.folders.find(f => f.id === id) || { id: Access.id(), parent: folderId, people: [], groups: [] };
    const name = input(60, folder.name);
    const picker = grantPicker(policy, folder, "folder");
    const editor = form("Review changes", () => {
      const next = structuredClone(policy);
      const updated = { ...picker.value(), name: name.value.trim() };
      if (next.folders.some(f => f.id !== id && f.name === updated.name && f.parent === updated.parent)) {
        throw new Error("A folder with that name already exists here.");
      }
      next.folders = [...next.folders.filter(f => f.id !== id), updated];
      return reviewAccess(next, (id ? "Update folder · " : "Create folder · ") + updated.name);
    }, field("Folder name", name), picker.content);
    show(id ? "Manage encrypted folder" : "New encrypted folder", editor);
    if (id && !policy.files.some(f => f.folder === id) && !policy.folders.some(f => f.parent === id)) {
      const folders = policy.folders.filter(f => f.id !== id);
      $("panel-body").append(button("Delete empty folder",
        () => reviewAccess({ ...policy, folders }, "Delete " + folder.name), "danger"));
    }
  }

  function editFile(entry) {
    const policy = library.policy();
    const existing = policy.files.find(f => f.id === entry.id);
    const picker = grantPicker(policy, existing || { id: entry.id, folder: null, people: [], groups: [] });
    const name = library.details(entry).name;
    const editor = form("Review changes", () => {
      const files = [...policy.files.filter(f => f.id !== entry.id), picker.value()];
      return reviewAccess({ ...policy, files }, "Update access to " + name);
    }, node("strong", name), picker.content);
    if (!existing) editor.prepend(node("p", entry.envelope ?
      "This older file has no saved reader list. Select everyone who should keep access. The file will be encrypted again." :
      "Encrypting this file cannot recall public copies or comments. Related subtitles and other resolutions stay public as separate files.", "note"));
    show("Manage file access", editor);
  }

  function supportedThumbnail(file) {
    return !!file && typeof Thumbnails !== "undefined" && Thumbnails.supports(file);
  }

  async function canGenerateThumbnail() {
    if (typeof Thumbnails === "undefined") return false;
    try { return (await host("serverInfo"))?.file_upload === true; }
    catch { return false; }
  }

  function thumbnailChoice(encrypted, batch = false) {
    const input = Object.assign(node("input"), { type: "checkbox", checked: false });
    const title = batch ? "Create thumbnails for these images and videos" : "Create a thumbnail";
    const access = encrypted ? "Encrypted for the same readers as the file." : "Anyone can see the thumbnail.";
    const label = node("label", null, "choice thumbnail-choice");
    label.append(input, group("", node("span", title), node("small", "Created on this device. " + access)));
    return { input, label };
  }

  // Generation is optional. Pausing during a decode must stop the upload
  // even when a browser reports a codec failure instead of AbortError.
  async function generateThumbnail(file, options) {
    const { signal } = options;
    signal.throwIfAborted();
    try {
      options.thumbnail = await Thumbnails.generate(file, signal);
    } catch {
      delete options.thumbnail;
    }
    signal.throwIfAborted();
  }

  function savedThumbnail(lockr, entry) {
    if (!entry) return false;
    try { return hasThumbnail(entry, entry.envelope && lockr.details(entry)); }
    catch { return false; }
  }

  function uploadCreator(lockr, isPublic) {
    const { xid, signer, usingXid } = lockr;
    const choice = Object.assign(node("select"), { name: "creator", autocomplete: "off" });
    const add = (label, value) => choice.append(Object.assign(node("option", label), { value }));
    add("No creator signature", "");
    if (usingXid) add("xID · " + xid, "xid");
    add("Wallet address", "wallet");
    choice.value = "";
    const help = node("small", "Optional. You can also sign a file after uploading it.");
    help.id = "upload-creator-help";
    help.setAttribute("aria-live", "polite");
    choice.setAttribute("aria-describedby", help.id);
    choice.onchange = () => {
      if (!choice.value) {
        help.textContent = "Queued files will have no creator signature.";
        return;
      }
      const identity = choice.value === "xid" ? "xID" : "wallet address";
      const visibility = isPublic ? "Your " + identity + " and signature will be public."
        : "Your " + identity + " and signature stay encrypted with the file details. Readers can see them.";
      help.textContent = visibility + " Approve each queued file in EpixNet. No gas fees.";
    };
    function check(kind) {
      const valid = kind === "wallet" || (kind === "xid" && usingXid && lockr.usingXid);
      if (!valid || lockr.signer !== signer || lockr.xid !== xid) {
        throw new Error("The signing identity changed. Reopen the folder and choose a signer again.");
      }
    }
    return { content: group("upload-zone", field("Sign as creator", choice), help), choice, check };
  }

  async function uploadSelected(context, file, recipients, options, requested, report) {
    const { lockr, creator } = context;
    if (requested) {
      report(0, file.size, "thumbnail");
      await generateThumbnail(file, options);
    }
    if (options.creator) creator.check(options.creator);
    const message = await lockr.upload(file, recipients, (count, total, phase) => {
      report(Math.min(count * 1048576, file.size), file.size, phase || "uploading");
    }, options);
    const missing = requested && !savedThumbnail(lockr, lockr.catalog.files[0]);
    const warning = missing ? "Original uploaded without a thumbnail. You can add one later from the preview." : "";
    return { message, warning };
  }

  function queueReport(report, queue, file) {
    if (queue.files.length === 1) {
      return (done, total, phase) => report(done, total, phase, phase === "signing" ? file.name : "");
    }
    const caption = file.name + " · " + (queue.completed + 1) + " of " + queue.files.length;
    return (done, _, phase) => report(queue.bytes + done, queue.total, phase, caption);
  }

  function uploadResult(queue) {
    const result = queue.last || "";
    if (queue.files.length === 1) return queue.warnings.length ? queue.warnings[0] + " " + result : result;
    const summary = fileCount(queue.completed) + " uploaded · " + size(queue.bytes);
    if (queue.warnings.length) {
      const list = group("bulk-list");
      for (const warning of queue.warnings) list.append(node("small", warning));
      show("Upload summary", node("strong", summary), list);
    }
    return summary + ". " + result;
  }

  function sendBatch(context, choices, transfer) {
    const { lockr, queue, grants, resumable } = context;
    const { signal, discard, ready, report, thumbnails } = transfer;
    return queue.run(signal, file => {
      if (!ready()) throw new Error("The destination changed. Reopen this folder.");
      const options = { ...choices };
      if (resumable) Object.assign(options, { signal, restart: discard });
      const recipients = grants ? choices.people.map(author => lockr.contacts.find(user => user.author === author)) : null;
      const progress = queueReport(report, queue, file);
      progress(0, file.size, "uploading");
      return uploadSelected(context, file, recipients, options, thumbnails && supportedThumbnail(file), progress);
    });
  }

  function stoppedUpload(context, error, aborted) {
    const { queue, list, editor } = context;
    list.draw();
    if (queue.completed) render();
    editor.lastElementChild.textContent = aborted ? "Resume upload" : "Retry upload";
    if (!aborted) throw error;
    return "Paused. Resume here or reselect the remaining files with the same settings later.";
  }

  async function submitQueue(context) {
    const { lockr, queue, grants, editor, thumbnail, restart, resumable, type } = context;
    const ready = () => library === lockr && canUpload(lockr) && folderId === queue.folder && folderType === type;
    if (!ready()) throw new Error("Reopen the destination folder.");
    const choices = grants ? grants.value() : { folder: queue.folder };
    if (context.creator?.choice.value) choices.creator = context.creator.choice.value;
    const discard = restart.checked === true;
    const thumbnails = !thumbnail.label.hidden && thumbnail.input.checked;
    const controls = Array.from(editor.elements).filter(control => !control.disabled);
    const paused = new AbortController();
    const task = activity = { cancel: () => paused.abort() };
    const report = transferMeter("Pause", resumable || queue.files.length > 1 ? task.cancel : null);
    for (const control of controls) control.disabled = true;
    restart.checked = false;
    try {
      await sendBatch(context, choices, { signal: paused.signal, discard, ready, report, thumbnails });
    } catch (error) {
      if (!ready()) return;
      return stoppedUpload(context, error, paused.signal.aborted);
    } finally {
      if (activity === task) activity = null;
      for (const control of controls) control.disabled = false;
    }
    if (!ready()) return;
    close();
    await select("folder", queue.folder, type);
    return uploadResult(queue);
  }

  async function upload(initial = []) {
    const lockr = library;
    if (!canUpload(lockr) || picker) return;
    const folder = folderId;
    const type = folderType;
    const isPublic = type === "public";
    const resumable = (await host("serverInfo"))?.file_upload === true;
    if (lockr !== library || !canUpload(lockr) || folder !== folderId || type !== folderType) return;
    await lockr.completeCatalog?.();
    const queue = new UploadQueue.Queue(lockr, folder, !isPublic);
    const thumbnail = thumbnailChoice(!isPublic, true);
    thumbnail.label.hidden = true;
    const list = UploadQueue.create({ node, group, field, host, size, fileCount, pager, supportedThumbnail },
      queue, initial, thumbnail, resumable);
    const policy = isPublic ? null : lockr.policy();
    const grants = isPublic ? null : grantPicker(policy, { folder, groups: [], people: [] }, "upload");
    const folders = isPublic ? lockr.catalog.folders : policy.folders;
    const name = folders.find(item => item.id === folder).name;
    const note = isPublic ? "Anyone can see these names and download the files. Use unique names in this folder." :
      "Each queued file uses the readers below. File size, sender and recipient count are public.";
    const fields = [list.section, node("small", note), thumbnail.label];
    const creator = resumable ? uploadCreator(lockr, isPublic) : null;
    if (creator) fields.push(creator.content);
    if (grants) fields.push(grants.content);
    const restart = Object.assign(node("input"), { type: "checkbox" });
    if (resumable) {
      const label = node("label", null, "choice");
      label.append(restart, node("span", "Start over and discard saved progress for queued files"));
      fields.push(node("small", "Completed files stay uploaded. Resume within 7 days with the same " +
        "files, folder and sharing settings. If you reopen this dialog, choose a signer again."), label);
    } else fields.push(node("small", "Update EpixNet for resumable uploads and files over 256 MiB."));
    const editor = form(isPublic ? "Upload public files" : "Upload encrypted files", () =>
      submitQueue({ lockr, queue, grants, editor, list, thumbnail, restart, resumable, type, creator }), ...fields);
    show("Upload to " + name, editor);
    dropQueue = files => {
      if (queue.completed) throw new Error("Finish this queue before adding more files.");
      list.append(files);
    };
  }

  function bindDrops() {
    const local = event => Array.from(event.dataTransfer?.types || []).includes("Files");
    const allowed = () => !picker && !busy && canUpload(library) && (!panel.open || dropQueue);
    const surface = () => panel.open ? panel : $("library");
    addEventListener("dragover", event => {
      if (!local(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = allowed() ? "copy" : "none";
      if (allowed()) surface().classList.add("drop-ready");
    });
    addEventListener("dragleave", event => {
      if (!event.relatedTarget) surface().classList.remove("drop-ready");
    });
    addEventListener("drop", event => {
      if (!local(event)) return;
      event.preventDefault();
      surface().classList.remove("drop-ready");
      if (!allowed()) return;
      void run(() => {
        const files = UploadQueue.dropped(event.dataTransfer);
        return dropQueue ? dropQueue(files) : upload(files);
      });
    });
  }

  async function openEntry(entry) {
    const open = () => filePanel(library, entry);
    if (entry.envelope && !library.seed) return unlockKey(open);
    return open();
  }
  async function update(lockr, changes, remove) {
    const result = await library.save({ ...lockr.catalog, ...changes }, remove);
    close();
    render();
    return result;
  }
  function removeFile(lockr, entry) {
    show("Remove file?", node("p", "This removes the listing and chunks from your Lockr. Peers may keep earlier copies."),
      button("Remove file", () => update(lockr, { files: lockr.catalog.files.filter(f => f.id !== entry.id) }, entry), "danger"));
  }

  function saleUI(lockr, entry) {
    const { seed, signer } = lockr;
    return {
      node, group, button, show, size, form, field, input, copyField,
      active: () => lockr === library && seed === lockr.seed && signer === lockr.signer,
      sign: details => confirmCreator(lockr, entry, details, true),
      later: (callback, delay) => setTimeout(callback, delay),
      opened(details) {
        rememberName(entry, details);
        viewFile(lockr, entry, details);
      }
    };
  }

  function saleControl(lockr, entry, details) {
    if (manager) {
      const link = new URL("/" + lockr.address + "/", $("home").href);
      link.searchParams.set("file", entry.id);
      return Object.assign(node("a", "Open Lockr to sell access", "button"), { href: link.href, target: "_top" });
    }
    return button("Sell access", () => LockrSales.seller(saleUI(lockr, entry), lockr, entry, details));
  }

  function checkPurchase(lockr, entry) {
    if (!lockr.directoryKey) {
      show("Check purchases", node("p", "This file is not shared with your current key. Unlock your xID to check for an offer or a previous purchase."),
        button("Use linked xID", () => {
          lockr.lock();
          syncNames(null);
          return unlockKey(() => filePanel(lockr, entry), true);
        }, "primary"));
      return;
    }
    return LockrSales.buyer(saleUI(lockr, entry), lockr, entry);
  }

  async function filePanel(lockr, entry) {
    await lockr.prepareKeys([entry]);
    if (lockr !== library) return;
    let details;
    try { details = lockr.details(entry); }
    catch (error) {
      if (manager || lockr.own || !entry.envelope || ![3, 4].includes(entry.layout)) throw error;
      return checkPurchase(lockr, entry);
    }
    viewFile(lockr, entry, details);
  }

  async function updateThumbnail(lockr, entry, bytes) {
    if (lockr !== library || !lockr.own) throw new Error("Reopen the file in your Lockr.");
    const result = await lockr.setThumbnail(entry, bytes);
    if (lockr === library) {
      unlocked?.delete(entry);
      close();
      render();
    }
    return result;
  }

  function captureControl(lockr, entry, player, signal, image, replace) {
    const source = image ? "image" : "paused frame";
    const caption = replace ? "Replace thumbnail with " + source : "Use " + source + " as thumbnail";
    const ready = () => image ? player.complete && player.naturalWidth > 0 :
      player.paused && !player.seeking && player.readyState >= 2;
    const capture = button(caption, async () => {
      if (!ready() || signal.aborted) throw new Error("Wait for the image or pause on a loaded frame.");
      const bytes = await Thumbnails.capture(player, signal);
      signal.throwIfAborted();
      return updateThumbnail(lockr, entry, bytes);
    });
    const access = entry.envelope ? "Only this file’s readers can see its thumbnail." : "This thumbnail will be public.";
    const controls = group("capture-thumbnail", capture, node("small", access));
    const update = () => {
      capture.disabled = !ready();
      if (!image) capture.textContent = capture.disabled ? "Pause to use this frame" : caption;
    };
    for (const event of ["load", "loadeddata", "play", "pause", "seeking", "seeked"]) {
      player.addEventListener(event, update, { signal });
    }
    update();
    signal.addEventListener("abort", () => controls.remove(), { once: true });
    return controls;
  }

  function thumbnailPanel(lockr, entry, details, content) {
    const available = hasThumbnail(entry, details);
    const owner = !picker && lockr.own && lockr !== guest;
    const photo = Object.assign(node("img", null, "file-thumbnail"), { hidden: true, alt: "Thumbnail for " + details.name });
    const toggle = button("Show thumbnail", async () => {
      if (url) return clear();
      const blob = await thumbnailBlob(lockr, entry, photo);
      if (blob && dialogThumbnail === view) display(blob);
    });
    let url;
    function clear() {
      photo.hidden = true;
      if (!url) return;
      photo.removeAttribute("src");
      URL.revokeObjectURL(url);
      url = null;
      toggle.textContent = "Show thumbnail";
    }
    function display(blob) {
      url = URL.createObjectURL(blob);
      photo.src = url;
      photo.hidden = false;
      toggle.textContent = "Hide thumbnail";
    }
    function mount(actions) {
      dialogThumbnail = view;
      if (!available) return;
      actions.append(toggle);
      if (owner) actions.append(button("Remove thumbnail", () => updateThumbnail(lockr, entry, null)));
      const row = rowThumbnails.get(entry);
      if (row) {
        display(row.blob);
        row.clear();
      }
    }
    async function watch(signal) {
      const player = content.querySelector("video, img");
      const kind = fileCategory(details);
      if (url && kind === "video") player.poster = url;
      photo.hidden = true;
      toggle.hidden = true;
      signal.addEventListener("abort", () => {
        if (kind === "video") player.removeAttribute("poster");
        toggle.hidden = false;
        photo.hidden = !url;
      }, { once: true });
      if (!owner || !["image", "video"].includes(kind)) return;
      if (await canGenerateThumbnail() && !signal.aborted && dialogThumbnail === view) {
        content.append(captureControl(lockr, entry, player, signal, kind === "image", available));
      }
    }
    const view = { photo, mount, clear, watch };
    return view;
  }

  function previewStopped(lockr, reason) {
    if (!reason || reason.name === "AbortError") return;
    const title = reason.name === "NetworkError" ? "Access check failed" : reason.message;
    const message = reason.name === "NotAllowedError"
      ? "This file is no longer shared with you."
      : "Reopen the file to check the latest version.";
    show(title, node("p", message, "note"), button("Close", close, "primary"));
    if (lockr === guest) lockr.lock();
    else if (lockr === library && !busy) void run(refresh);
  }

  function fileActions(lockr, entry, details, content, thumbnail, peers) {
    const actions = group("actions");
    const action = previewLabels[fileCategory(details)];
    if (action) {
      let opened;
      const toggle = button(action, () => {
        if (opened && !opened.aborted) return FilePreview.close();
        clearAccessWatch();
        opened = FilePreview.open(lockr, entry, details, content, () => {
          if (dialogThumbnail !== thumbnail || !entry.envelope || lockr.own) return;
          stopAccessWatch = lockr.watchFailedPreview(entry, reason => previewStopped(lockr, reason));
        });
        toggle.textContent = "Close preview";
        // The player samples the active rendition. Stop the file-level
        // panel while its transfer controls are available.
        if (peers && content.querySelector(".epix-playback")) {
          peers.open = false;
          peers.hidden = true;
        }
        opened.addEventListener("abort", () => {
          toggle.textContent = action;
          if (peers) peers.hidden = false;
          previewStopped(lockr, opened.reason);
        }, { once: true });
        return thumbnail.watch(opened);
      }, "primary");
      actions.append(toggle);
    }
    actions.append(button("Download", async () => {
      FilePreview.close();
      const reader = lockr.openReader(entry);
      const task = activity = { cancel: () => reader.close() };
      const report = transferMeter("Cancel", task.cancel);
      try {
        await EpixSave.saveFile({
          reader, name: details.name, controlPage: FilePreview.controlPage,
          progress: (done, total) => report(done, total, "download")
        });
        return "Sent to your browser’s downloads.";
      } catch (error) {
        if (error.name === "AbortError") return "Download cancelled.";
        throw error;
      } finally {
        reader.close();
        if (activity === task) activity = null;
      }
    }, action ? "" : "primary"));
    return actions;
  }

  function coverageRow({ peer, coverage }, label) {
    const row = group("peer-row");
    const title = node("strong", label);
    if (coverage) {
      const { have, percent, age, map } = coverage;
      const strip = group("peer-map");
      strip.setAttribute("aria-hidden", "true");
      for (const cell of map) strip.append(node("i", null, cell === "." ? "" : cell));
      row.append(group("peer-summary", title, node("small", percent + "% · " + size(have) + " · " + age + "s ago")), strip);
    } else row.append(group("peer-summary", title, node("small", "Coverage unknown")));
    return row;
  }

  function peerPanel(lockr, entry) {
    const panel = node("details", null, "peer-panel");
    const rows = group("peer-list");
    panel.append(node("summary", "Peer availability"), rows);
    const names = new Map();
    let generation = 0;
    const active = id => id === generation && panel.isConnected && panel.open;
    async function poll(id) {
      if (!active(id)) return;
      try {
        const reports = await lockr.peerReports(entry);
        if (!active(id)) return;
        const items = reports.map(report => {
          if (!names.has(report.peer)) names.set(report.peer, "Peer " + (names.size + 1));
          return coverageRow(report, names.get(report.peer));
        });
        const help = items.length ? "Reported parts from start to end. Dark green is complete, light green is partial and gray is missing." :
          "No recent reports. Start a preview or download to check peers for this file.";
        rows.replaceChildren(...items, node("small", help));
      } catch {
        if (active(id)) rows.replaceChildren(node("small", "Peer reports unavailable."));
      }
      if (active(id)) setTimeout(() => poll(id), 2500);
    }
    panel.addEventListener("toggle", () => poll(++generation));
    return panel;
  }

  function editPlayback(lockr, entry) {
    const controls = { show, node, group, button, form, field, input };
    return LockrPlayback.edit(lockr, entry, controls, async tracks => {
      if (library !== lockr) throw new Error("Reopen this video in your Lockr.");
      const result = await lockr.setPlayback(entry, tracks);
      close();
      render();
      return result;
    });
  }

  function appendOwnerActions(actions, lockr, entry, details) {
    const edit = () => editFile(entry);
    if (!entry.envelope && [3, 4].includes(entry.layout) && entry.folder && fileCategory(details) === "video") {
      actions.append(button("Subtitles and quality", () => editPlayback(lockr, entry)));
    }
    if (!entry.envelope) actions.append(button("Move or rename", () => editPublicFile(lockr, entry)));
    actions.append(button(entry.envelope ? "Manage access" : "Encrypt file", () => lockr.seed ? edit() : unlockKey(edit)),
      button("Remove", () => removeFile(lockr, entry), "danger"));
  }

  function creatorStatus(verify) {
    const status = node("small", "Checking creator signature…", "creator-status");
    status.setAttribute("role", "status");
    verify().then(creator => {
      if (!creator) {
        status.textContent = "No creator signature";
        return;
      }
      status.replaceChildren(icon("moderation"), node("strong", "Verified creator · " + creator));
      const signer = creator.includes(".") ? "xID" : "wallet";
      status.title = "This " + signer + " signed this file revision. Check usage rights separately.";
    }).catch(() => { status.textContent = "Creator unverified. Reopen the file to check again."; });
    return status;
  }

  function confirmCreator(lockr, entry, details, sign) {
    const audience = entry.envelope
      ? "Your xID or wallet address and signature stay encrypted with the file details. Readers can see them."
      : "Your xID or wallet address and signature will be public. Anyone can check them against this revision.";
    const description = sign ? audience :
      "This removes the signature from the current file. Earlier copies and any sale listing may still show it.";
    const { xid, signer } = lockr;
    const submit = async kind => {
      if (library !== lockr || xid !== lockr.xid || signer !== lockr.signer) {
        throw new Error("Reopen the file in your Lockr.");
      }
      const result = await lockr.setCreator(entry, kind);
      if (library === lockr) {
        close();
        render();
      }
      return result;
    };
    const actions = group("actions");
    if (sign) {
      actions.append(lockr.usingXid ? button("Sign as " + xid, () => submit("xid"), "primary")
        : button("Select xID to sign", profile));
      actions.append(button("Sign with wallet", () => submit("wallet")));
    } else actions.append(button("Remove signature", () => submit(null), "danger"));
    actions.append(button("Cancel", () => filePanel(lockr, entry)));
    show(sign ? "Sign as creator?" : "Remove creator signature?", node("strong", details.name),
      node("small", size(entry.size) + " · File digest"), node("code", entry.sha512),
      node("p", description), ...(sign ? [node("small", "Signing a message costs no gas. Check the signer in EpixNet.")] : []),
      actions);
  }

  function creatorPanel(lockr, entry, details) {
    if (picker || ![3, 4].includes(entry.layout)) return [];
    const present = (entry.envelope ? details : entry).creator !== undefined;
    const status = present ? creatorStatus(() => lockr.verifyCreator(entry)) : node("small", "No creator signature");
    const row = group("actions creator", status);
    if (lockr.own && entry.envelope) row.append(saleControl(lockr, entry, details));
    if (lockr.own && present) {
      row.append(button("Remove signature", () => confirmCreator(lockr, entry, details, false), "plain"));
    } else if (lockr.own) {
      row.append(button("Sign as creator", () => confirmCreator(lockr, entry, details, true), "plain"));
    }
    return [row];
  }

  function viewFile(lockr, entry, details) {
    const title = details.name;
    const peers = lockr !== guest && [3, 4].includes(entry.layout) ? peerPanel(lockr, entry) : null;
    const content = group("preview");
    const thumbnail = thumbnailPanel(lockr, entry, details, content);
    const actions = fileActions(lockr, entry, details, content, thumbnail, peers);
    if (lockr === guest) {
      actions.append(button("Lock file", close));
      show(title, node("p", size(entry.size) + " · Shared with a password"), thumbnail.photo, content, actions,
        node("small", "Closing this window locks the file. Downloads you save will remain on this device."));
      thumbnail.mount(actions);
      return;
    }
    if (picker) actions.append(picker.select(entry));
    else actions.append(button("Share", () => share(lockr, entry)));
    if (!picker && lockr.own) appendOwnerActions(actions, lockr, entry, details);
    show(title, node("p", lockrName(lockr) + " · " + size(entry.size) + (entry.envelope ? " · Encrypted" : " · Public")),
      node("code", lockr.address), ...creatorPanel(lockr, entry, details), ...(details.path?.length ? [button(details.path.map(f => f.name).join(" / "), () => {
        if (entry.envelope) rememberName(entry, details);
        close();
        return select("folder", details.path.at(-1).id, entry.envelope ? "encrypted" : "public");
      }, "plain", "folder")] : []), thumbnail.photo, content, actions, ...(peers ? [peers] : []));
    thumbnail.mount(actions);
    if (!picker && !entry.envelope && lockr.catalog.comments) showComments(lockr, entry);
  }

  function showComments(lockr, entry) {
    const feedback = group("", node("h3", "Comments"));
    const { visible } = Files.commentsFor(lockr, lockr.messages);
    const posts = visible.filter(item => item.file === entry.id);
    for (const item of posts) feedback.append(comment(lockr, item, true));
    if (!posts.length) feedback.append(node("small", "No comments yet."));
    $("panel-body").append(feedback);
    if (!lockr.usingXid) $("panel-body").append(button("Use xID to comment", profile));
    else if (!lockr.catalog.blocked.includes(lockr.profile.author)) $("panel-body").append(commentForm(lockr, entry));
  }

  function commentForm(lockr, entry) {
    const text = input(500);
    const { required } = Files.commentReview(lockr.catalog);
    const policy = required ? "The owner reviews comments before they appear here." :
      "Comments appear here without review. The owner can hide them later.";
    return form(required ? "Submit comment" : "Post comment", async () => {
      const value = text.value.trim();
      if (!value) throw new Error("Type a comment first.");
      const post = await lockr.publicPost({
        room: Files.COMMENT_ROOM, text: JSON.stringify({ hub: lockr.address, file: entry.id, text: value })
      });
      close();
      await refresh();
      if (post.publish.status === "local_only") return "Comment saved locally. Waiting for peers.";
      return required ? "Submitted for review." : "Comment posted.";
    }, field("Public comment", text), node("small", "Your xID and signed comment are public immediately. " + policy));
  }

  function comment(lockr, item, visible) {
    const card = group("comment", node("strong", item.display_name), node("code", item.author), node("p", item.text));
    if (lockr.own) {
      const catalog = lockr.catalog;
      const controls = group("actions");
      if (!visible) controls.append(button("Approve", () => update(lockr, { approved: [...catalog.approved, item.digest] }), "primary"));
      controls.append(button(visible ? "Hide" : "Dismiss", () => update(lockr, Files.dismiss(catalog, item.digest))));
      if (!item.own) controls.append(button("Block author", () => update(lockr, {
        blocked: [...catalog.blocked, item.author]
      }), "danger"));
      card.append(controls);
    }
    return card;
  }
  function moderation(lockr, body) {
    $("actions").replaceChildren(button("Manage Lockr", () => manage(lockr)));
    const { required, full } = Files.commentReview(lockr.catalog);
    const { pending, visible } = Files.commentsFor(lockr, lockr.messages);
    if (!lockr.catalog.comments) body.append(node("p", "Comments are disabled.", "note"));
    else body.append(node("p", required ? "Only approved comments appear on your public files." :
      "Comments appear on your public files without review. You can hide them here."));
    if (full) body.append(node("p", reviewLimit, "note"));
    body.append(node("p", "Blocking an author hides comments from that signing address across your Lockr. The signed posts remain public."));
    const sections = [];
    if (required) sections.push(["Awaiting review", pending]);
    if (lockr.catalog.comments) sections.push([required ? "Approved" : "Visible comments", visible]);
    for (const [title, posts] of sections) {
      body.append(node("h3", title + " (" + posts.length + ")"));
      for (const post of posts) {
        const file = lockr.catalog.files.find(item => item.id === post.file);
        body.append(node("small", file.name), comment(lockr, post, posts === visible));
      }
    }
    body.append(node("h3", "Blocked authors (" + lockr.catalog.blocked.length + ")"));
    for (const author of lockr.catalog.blocked) {
      body.append(group("row", node("code", author, "grow"), button("Unblock", () => update(lockr, {
        blocked: lockr.catalog.blocked.filter(key => key !== author)
      }))));
    }
  }

  async function refresh() {
    const previous = library.catalog;
    await library.refresh();
    if (library.partial && previous !== library.catalog && ["all", "encrypted"].includes(view)) {
      return select(view);
    }
    if ((indexedVisitor(library) || library.partial) && view === "folder" && previous !== library.catalog && folderType) {
      if (!folderId) return select("folder");
      const privateFolders = () => library.own ? library.policy().folders : library.sharedFolders();
      const folders = folderType === "public" ? library.catalog.folders : library.seed && privateFolders();
      if (!folders?.some(folder => folder.id === folderId)) return select("folder");
      await library.loadFolder(folderId, folderType);
    }
    if (view === "moderate" && !library.own) return select("folder");
    await loadMemberships();
    render();
  }

  function clearSpace() {
    bulk?.reset();
    dragged = null;
    clearTimeout(scanTimer);
    clearTimeout(indexTimer);
    exploring = false;
    close();
    indexView = null;
    library?.lock();
    library = null;
    fileIndex = null;
    typesExpanded = false;
    cmd = host;
    syncNames(null);
    view = "folder";
    folderId = null;
    folderType = null;
    filePage = folderPage = 0;
    $("query").value = "";
  }

  function managerNav(active) {
    const nav = $("navigation");
    nav.replaceChildren(button("My Lockrs", myLockrs, active === "mine" ? "active" : "", "lockr"));
    if (!picker) nav.append(button("Explore Lockrs", explore, active === "explore" ? "active" : "", "lockrs"));
  }

  function managerPage(active, title, ...actions) {
    if (library && !picker) host.replaceState?.(null);
    clearSpace();
    picker?.draw();
    exploring = active === "explore";
    if (exploring) indexView = {};
    else indexSearch = "";
    managerNav(active);
    $("welcome").hidden = $("toolbar").hidden = true;
    $("library").hidden = false;
    $("title").textContent = title;
    $("actions").replaceChildren(...actions);
    $("account").replaceChildren(button(accountXid || "Select xID", chooseXid, "", "profile"));
    $("body").replaceChildren();
    return $("body");
  }

  function openFileLink() {
    const value = input(1024);
    value.placeholder = "epix://…";
    show("Open a file link", form("Continue", () => {
      let link;
      try { link = Files.parseLink(value.value.trim()); }
      catch { throw new Error("Paste the complete epix:// file link."); }
      if (!link.file) throw new Error("Choose a link to a single file.");
      const target = new URL("/" + link.address + "/", $("home").href);
      target.searchParams.set("file", link.file);
      if (link.share) target.searchParams.set("share", link.share);
      const open = Object.assign(node("a", "Open file", "button primary"), { href: target.href, target: "_top" });
      show("Open shared file", node("small", "Source Lockr"), node("code", link.address),
        node("p", link.share ? "The source Lockr will ask for the file password." : "The source Lockr will check access."), open);
    }, field("Epix Lockr link", value), node("small", "Paste the link only. Keep the password separate.")));
  }

  async function restoreManagedLockr(sites) {
    if (picker || !host.replaceState) return false;
    const state = await host("wrapperGetState").catch(() => null);
    if (!state?.managedLockr || !sites.some(site => site.address === state.managedLockr)) return false;
    try {
      await openSpace(state.managedLockr);
      return true;
    } catch {
      host.replaceState(null);
      return false;
    }
  }

  async function myLockrs(restore = false) {
    const actions = picker ? [] : [button("Open file link", openFileLink)];
    const body = managerPage("mine", "My Lockrs", ...actions, button("Refresh", myLockrs));
    const sites = await manager.mine();
    if (!sites) {
      return empty(body, "Your own space on EpixNet",
        "Connect to manage Lockrs you own on this node. Your files stay in separate Xites. Exploring other Lockrs is optional.",
        "Connect my Lockrs", async () => { await manager.connect(); await myLockrs(); });
    }
    if (!sites.length) return empty(body, "Create your first Lockr",
      "Each Lockr has its own address, files and sharing settings. Creating one keeps it out of the public index.",
      "Create Lockr", createLockr);
    if (restore && await restoreManagedLockr(sites)) return;
    $("actions").append(button("Browse folders", browseFolders, "", "folder"),
      button("Create Lockr", createLockr, "primary", "plus"));
    body.append(node("p", "Only Lockrs you own on this node appear here."));
    const list = group("rows");
    for (const site of sites) {
      const address = site.address;
      const open = () => openSpace(address);
      const title = button(site.content.title || "My Lockr", open, "row-title");
      list.append(group("row", group("tile", icon("lockr")),
        group("grow", title, node("code", address)), button("Manage", open, "primary")));
      void manager.localName(site).then(name => {
        if (name && title.isConnected) title.querySelector("span").textContent = name;
      });
    }
    body.append(list);
  }

  function folderResult(item) {
    const open = async () => {
      await openSpace(item.address);
      if (item.id && !library.catalog.folders?.some(f => f.id === item.id)) {
        throw new Error("That folder changed. Refresh to see the latest folders.");
      }
      await select("folder", item.id, item.id ? "public" : null);
    };
    const title = button(item.title, open, "row-title");
    const files = fileCount(item.publicNames.length);
    const encrypted = item.encrypted ? " · " + countText(item.encrypted) + " encrypted in this Lockr" : "";
    return group("row", group("tile", icon("folder")), group("grow", title,
      node("small", item.name + " · " + files + " here" + encrypted),
      node("code", item.address)), button("Open", open));
  }

  async function browseFolders() {
    const sites = await manager.mine();
    if (!sites?.length) return myLockrs();
    const body = managerPage("mine", "Browse folders", button("Refresh", browseFolders));
    const search = input(255);
    search.type = "search";
    search.placeholder = "Search Lockrs, public folders and file names";
    search.setAttribute("aria-label", search.placeholder);
    const detail = node("small");
    const bar = node("progress");
    bar.max = sites.length;
    bar.setAttribute("aria-label", "Reading local catalogs");
    const list = group("rows"), controls = group("actions");
    body.append(node("p", "Open a folder to organize files. Unlock encrypted folders inside their Lockr."),
      search, detail, bar, list, controls);
    const index = new OwnedFolders.Collection();
    let results = [];
    function draw(page) {
      const start = page * pageSize;
      list.replaceChildren(...results.slice(start, start + pageSize).map(folderResult));
      if (!results.length) list.append(node("p", "No matching folders.", "row"));
      controls.replaceChildren();
      if (results.length > pageSize) {
        controls.append(button("Previous", () => draw(page - 1)),
          node("small", countText(start + 1) + " to " + countText(start + list.childElementCount) +
            " of " + countText(results.length) + " folders"), button("Next", () => draw(page + 1)));
        controls.firstElementChild.disabled = page === 0;
        controls.lastElementChild.disabled = start + pageSize >= results.length;
      }
    }
    search.oninput = () => { results = index.search(search.value); draw(0); };
    const active = () => bar.isConnected;
    const progress = (done, total) => {
      bar.value = done;
      detail.textContent = fileCount(index.count) + " across " + done + " of " + total + " Lockrs" +
        (index.skipped ? " · " + index.skipped + " catalogs unavailable" : "");
      if (done === total) bar.hidden = true;
      if (done === total || done === 1 || done % 10 === 0) search.oninput();
    };
    void index.scan(manager, sites, active, progress).catch(error => {
      if (active()) detail.textContent = error.message;
    });
  }

  async function createLockr() {
    status("Creating your personal Lockr…", false, true);
    await openSpace(await manager.create());
  }

  async function openSpace(address) {
    const next = new Files.Library(manager.forOwner(address));
    await next.refresh();
    clearSpace();
    library = next;
    cmd = library.cmd;
    $("toolbar").hidden = false;
    render();
    if (!picker) host.replaceState?.({ managedLockr: address });
  }

  function indexChanged(info) {
    const event = info?.event?.[0];
    if (indexView?.source && info?.address === indexView.source.address) {
      if (event === "updated") {
        const modified = info.content?.modified;
        return Number.isFinite(modified) && Number.isFinite(indexView.modified) && modified !== indexView.modified;
      }
      const preview = indexView.preview;
      // Completing the selected page or range must not close its own viewer.
      if (preview && event === "file_done" && [preview.page, preview.path].includes(info.event[1])) return false;
    }
    // A policy signed by another peer arrives as a root update. Ignore
    // unrelated sync events so an open listing form keeps its draft.
    if (event === "updated" || !event) {
      if (info?.address !== manager.directory) return false;
      const policy = info.content?.settings?.communityIndex;
      return policy && (policy.moderation ?? true) !== votingOn();
    }
    if (!["community_index", "file_done", "file_deleted", "site_changed"].includes(event)) return false;
    if (info.address === manager.directory) return true;
    // A metadata request can itself complete a file on the remote Lockr.
    // Its result still passes the manager's verification before rendering.
    if (!indexView?.source || info.address !== indexView.source.address) return false;
    return !indexView.loading || event !== "file_done";
  }

  // Detach results and confirmation links immediately. The next peer update
  // may arrive while an earlier read or vote is still outstanding.
  function invalidateIndex() {
    close();
    indexView = null;
    $("title").textContent = "Explore Lockrs";
    $("actions").replaceChildren(button("Refresh", explore));
    $("body").replaceChildren(node("small", "Checking the index…"));
  }

  function refreshIndex() {
    if (!exploring) return;
    if (busy) indexTimer = setTimeout(refreshIndex, 350);
    else void run(explore);
  }

  function votingOn() {
    return manager.moderation?.moderation !== false;
  }

  function manageIndexVoting(scope) {
    const index = manager.moderation;
    if (scope !== indexView || !index?.canSetModeration) return;
    const enable = !votingOn();
    const action = enable ? "Turn on voting" : "Turn off voting";
    const note = enable ?
      "Verified xIDs can vote again. Existing votes still count." :
      "Pause new votes on Lockrs and files in this index. Previous removals stay blocked. Listings and withdrawals still work.";
    show("Community voting", node("code", manager.directory), node("p", note),
      node("small", "This signs the index policy with your local owner key and publishes it to peers."),
      button(action, async () => {
        if (scope !== indexView || manager.moderation !== index) return;
        let published;
        try {
          published = await index.setModeration(enable);
        } finally {
          if (scope === indexView) await explore();
        }
        if (!published) return "Voting setting signed locally. Publish the index again to reach peers.";
        return enable ? "Community voting turned on." : "Community voting turned off.";
      }, "primary"));
  }

  function votingInfo(body, scope) {
    const note = votingOn() ?
      "Community voting is on. Each verified xID gets one vote per Lockr. Explore automatically hides a listing when at least " +
        IndexPolicy.minimum + " xIDs vote to remove it and they account for at least " + IndexPolicy.percent + "% of all votes on that listing." :
      "Community voting is off for this index. Previous removals stay blocked.";
    body.append(node("p", note, "note"));
    if (manager.moderation.canSetModeration) {
      $("actions").append(button("Manage voting", () => manageIndexVoting(scope), "", "moderation"));
    }
  }

  function voteSummary(ballot) {
    if (!votingOn()) return [];
    if (!ballot) return [node("small", "No votes yet")];
    const { remove, total } = ballot;
    return [node("small", remove + " to remove · " + (total - remove) + " to keep",
      remove >= 2 ? "flagged" : "")];
  }

  async function verifyIndex(scope, check) {
    if (scope !== indexView) return false;
    try {
      await check();
      return scope === indexView;
    } catch (error) {
      if (scope !== indexView) return false;
      await explore();
      throw error;
    }
  }

  async function reviewListing(scope, item, action) {
    if (!await verifyIndex(scope, () => manager.checkListing(item))) return;
    scope.refresh();
    const ballot = manager.ballot(item);
    const details = group("listing-details", node("strong", item.name), node("code", item.address), ...voteSummary(ballot));
    if (action === "browse") {
      if (!manager.moderation.itemVotes) return explore();
      scope.review = item;
      return show("Browse public files", details,
        node("p", "Allow Epix Lockr to read this source’s signed public catalog and the listings of folders you open? EpixNet may ask for read access."),
        node("p", "Browsing names does not download files or thumbnails.", "note"),
        button("View public folders", () => {
          if (scope === indexView && scope.review === item) return browsePublicFiles(item);
        }, "primary", "folder"));
    }
    if (action === "open") {
      const warning = votingOn() && ballot?.remove >= 2
        ? "Several people have reported this Lockr. Only continue if you trust the source."
        : "Opening this Lockr visits a separate Xite.";
      scope.link = lockrLink(item.address);
      return show("Open Lockr", details, node("p", warning, "note"), scope.link);
    }
    const xid = Files.selectedXid(manager.moderation.site);
    if (!votingOn() || !xid || ballot?.own) return explore();
    show("Vote on this listing", details,
      node("p", "Your xID, vote and the hash of this address will be public. You can vote once per Lockr. Your vote is final.", "note"),
      voteForm(scope, xid, reason => manager.vote(item, reason)));
  }

  function voteForm(scope, xid, submit) {
    const choice = node("select");
    choice.required = true;
    choice.append(Object.assign(node("option", "Choose a vote"), { value: "" }));
    for (const [value, label] of Object.entries(IndexPolicy.reasons)) {
      const text = value === "keep" ? label : "Remove · " + label;
      choice.append(Object.assign(node("option", text), { value }));
    }
    scope.review = choice;
    return form("Submit vote", async () => {
      if (scope !== indexView || scope.review !== choice) return;
      try {
        await submit(choice.value);
      } finally {
        if (scope === indexView) await explore();
      }
      return "Vote signed. EpixNet will sync it with peers.";
    }, field("Vote as " + xid, choice));
  }

  function voteButtons(ballot, label, review, select = chooseXid) {
    if (!votingOn()) return [];
    if (ballot?.own) return [node("small", "You voted · " + IndexPolicy.reasons[ballot.own])];
    if (!Files.selectedXid(manager.moderation.site)) return [button("Select xID to vote", select, "", "moderation")];
    return [button(label, review, "", "moderation")];
  }

  function listingRow(scope, item) {
    const ballot = manager.ballot(item);
    const signedIn = Files.selectedXid(manager.moderation.site);
    const vote = voteButtons(ballot, "Vote", () => reviewListing(scope, item, "vote"));
    const details = group("grow listing-details", node("strong", item.name), node("code", item.address));
    if (item.xid) details.append(node("small", "Listed by " + item.xid));
    details.append(...voteSummary(ballot));
    const actions = group("actions", ...vote);
    if (manager.moderation.itemVotes === true) {
      actions.append(button("Browse public files", () => reviewListing(scope, item, "browse"), "", "folder"));
    }
    actions.append(button("Open Lockr", () => reviewListing(scope, item, "open")));
    if (signedIn && signedIn === item.xid) actions.append(button("Withdraw", () => withdrawListing(item)));
    return group("row listing", group("tile", icon("lockr")), details, actions);
  }

  function listingPages(catalog, folder) {
    const count = catalog.count?.(folder) ?? 0;
    let offset = 0;
    return {
      get more() { return offset < count; },
      async read() {
        const rows = await catalog.files(folder, offset, 160);
        offset += 160;
        return rows;
      }
    };
  }

  async function browsePublicFiles(item, catalog, folder = null) {
    const body = managerPage("explore", "Public files", button("Back to Explore", explore));
    const scope = indexView;
    scope.source = item;
    scope.loading = true;
    body.append(node("p", "Verifying public listings…"));
    let files, pages;
    const verified = await verifyIndex(scope, async () => {
      catalog ??= await manager.browseFiles(item);
      if (scope !== indexView) return;
      pages = listingPages(catalog, folder);
      files = await pages.read();
    });
    if (!verified) return;
    scope.loading = false;
    scope.modified = catalog.modified;
    if (manager.moderation?.itemVotes !== true) return explore();
    const navigate = id => {
      if (scope === indexView) return browsePublicFiles(item, catalog, id);
    };
    const folders = catalog.folders.filter(child => child.parent === folder);
    const source = group("listing-details public-source", node("strong", item.name), node("code", item.address));
    if (!votingOn()) source.append(node("small", "Community voting is off for this index."));
    body.replaceChildren(source, publicPath(catalog.folders, folder, navigate));
    publicResults(body, scope, folders, files, navigate, pages);
  }

  function publicPath(folders, folder, navigate) {
    const path = [{ id: null, name: "All folders" }];
    if (folder !== null) {
      const byId = new Map(folders.map(item => [item.id, item]));
      const chain = [];
      for (let current = byId.get(folder); current; current = byId.get(current.parent)) {
        chain.unshift(current);
      }
      path.push(...chain);
    }
    const crumbs = group("actions crumbs");
    for (const { id, name } of path) {
      if (id !== null) crumbs.append(icon("chevron"));
      crumbs.append(id === folder ? node("strong", name) : button(name, () => navigate(id), "plain"));
    }
    return crumbs;
  }

  // An unpublished or removed row never contributes to a displayed count.
  function publicPager(page, count, draw, load, searching) {
    const previous = button("Previous", () => draw(page - 1));
    previous.disabled = page === 0;
    const loaded = (page + 1) * pageSize < count;
    const label = searching && !loaded ? "Search more" : "Next";
    const next = button(label, loaded ? () => draw(page + 1) : () => load(Math.floor(count / pageSize)));
    const start = page * pageSize;
    const range = count ? countText(start + 1) + " to " + countText(Math.min(count, start + pageSize)) + " of " : "";
    return group("pager", node("small", range + countText(count) + " loaded items"),
      group("actions", previous, next));
  }

  // Scope search and pagination to the single verified folder. No download
  // URLs, thumbnail requests or original file handles exist in these rows.
  function publicResults(body, scope, folders, files, navigate, pages) {
    const search = input(255);
    search.type = "search";
    search.placeholder = "Folder or file name";
    const list = group("rows");
    const controls = group("public-pages");
    const items = [...folders, ...files];
    const removed = new Set();
    for (const [key, ballot] of manager.moderation.counts) {
      if (ballot.removed) removed.add(key);
    }
    let page = 0;
    const unchanged = () => {
      for (const [key, ballot] of manager.moderation.counts) {
        if (ballot.removed && !removed.has(key)) return false;
      }
      return true;
    };
    async function load(target) {
      if (scope !== indexView || !pages.more) return;
      const query = search.value;
      scope.loading = true;
      let next;
      if (!await verifyIndex(scope, async () => { next = await pages.read(); })) return;
      scope.loading = false;
      if (manager.moderation?.itemVotes !== true || !unchanged()) return explore();
      items.push(...next);
      draw(query === search.value ? target : 0);
    }
    function draw(nextPage) {
      if (scope !== indexView || manager.moderation?.itemVotes !== true) return;
      const text = search.value.trim().toLowerCase();
      const matches = text ? items.filter(item => item.name.toLowerCase().includes(text)) : items;
      page = Math.max(0, Math.min(nextPage, Math.ceil(matches.length / pageSize) - 1));
      const start = page * pageSize;
      list.replaceChildren();
      for (const item of matches.slice(start, start + pageSize)) {
        list.append(item.address ? publicFileRow(scope, item) : publicFolderRow(item, navigate));
      }
      if (!matches.length) {
        const empty = text ? "No matches in this folder." : "No public listings here.";
        list.append(node("p", pages.more ? "No matching public listings on the loaded pages." : empty, "row"));
      }
      controls.replaceChildren();
      if (pages.more) {
        controls.append(publicPager(page, matches.length, draw, load, !!text));
      } else if (matches.length > pageSize) {
        controls.append(pager(page, pageSize, matches.length, draw, countText(matches.length) + " items", true));
      }
    }
    search.oninput = () => draw(0);
    scope.refresh = () => {
      // Checking one file can reveal a new removal elsewhere. Drop the
      // view on any new removal to avoid rehashing thousands of file IDs.
      if (!unchanged()) return false;
      draw(page);
      return true;
    };
    body.append(field(pages.more ? "Search loaded names" : "Search this folder", search), list, controls);
    draw(0);
  }

  function publicFolderRow(folder, navigate) {
    const open = button(folder.name, () => navigate(folder.id), "row-title");
    return group("row", group("tile", icon("folder")), group("grow", open, node("small", "Public folder")));
  }

  function publicFileRow(scope, file) {
    const ballot = manager.fileBallot(file);
    const { kind } = fileItem(file);
    const details = group("grow listing-details", node("strong", file.name), node("small", size(file.size)), ...voteSummary(ballot));
    const actions = group("actions", button("Open file", () => reviewFile(scope, file)));
    return group("row listing", group("tile " + kind, icon(kind)), details, actions);
  }

  function previewPublicFile(scope, file, content) {
    const label = previewLabels[fileCategory(file)];
    const toggle = button(label, async () => {
      if (scope !== indexView || scope.review !== file) return;
      if (scope.preview) return FilePreview.close();
      let preview;
      if (!await verifyIndex(scope, async () => { preview = await manager.previewFile(file); })) return;
      if (!scope.refresh()) return explore();
      const signal = FilePreview.open(preview, preview.entry, file, content);
      scope.preview = preview;
      toggle.textContent = "Close preview";
      signal.addEventListener("abort", () => {
        scope.preview = null;
        toggle.textContent = label;
      }, { once: true });
    });
    return toggle;
  }

  function publicFileDialog(scope, file, ballot, details) {
    scope.review = file;
    const url = new URL("/" + file.address + "/", $("home").href);
    url.searchParams.set("file", file.id);
    scope.link = Object.assign(node("a", "Open in Lockr", "button primary"),
      { href: url.href, target: "_blank", rel: "noopener noreferrer" });
    const warning = votingOn() && ballot?.remove >= 2 ? "Several people have reported this file. " : "";
    const content = group("preview");
    const actions = group("actions");
    if (manager.canPreview(file)) actions.append(previewPublicFile(scope, file, content));
    actions.append(scope.link, ...voteButtons(ballot, "Vote on file", () => reviewFile(scope, file, true), () => {
      if (scope !== indexView || scope.review !== file) return;
      close();
      return chooseXid();
    }));
    show("Open public file", details, creatorStatus(() => manager.fileCreator(file)), node("p", warning +
      "Only continue if you trust this source. Open in Lockr visits the source in a new tab.", "note"), content, actions);
  }

  async function reviewFile(scope, file, vote = false) {
    if (vote && scope.review !== file) return;
    if (vote) close();
    if (!await verifyIndex(scope, () => manager.checkFile(file))) return;
    const ballot = manager.fileBallot(file);
    if (manager.moderation?.itemVotes !== true || ballot?.removed || !scope.refresh()) return explore();
    const details = group("listing-details", node("strong", file.name), node("small", size(file.size) + " · " + scope.source.name),
      node("code", file.address), node("code", file.id), ...voteSummary(ballot));
    if (!vote) return publicFileDialog(scope, file, ballot, details);
    const xid = Files.selectedXid(manager.moderation.site);
    if (!votingOn() || !xid || ballot?.own) return;
    show("Vote on this file", details,
      node("p", "Your xID, vote and a hash of the source address and file ID will be public. You can vote once per file. Your vote is final.", "note"),
      node("p", "Explore hides this file when at least " + IndexPolicy.minimum + " xIDs vote to remove it and they account for at least " +
        IndexPolicy.percent + "% of votes on this file. It stays in the source Lockr."),
      voteForm(scope, xid, reason => manager.voteFile(file, reason)));
  }

  function withdrawListing(item) {
    show("Withdraw listing", node("strong", item.name), node("code", item.address),
      node("p", "This removes your submission from Explore. Your Lockr and its files stay online. Other people’s submissions are separate."),
      button("Withdraw listing", async () => {
        try {
          await manager.publishListing(item.address, null);
        } finally {
          await explore();
        }
        return "Listing withdrawn.";
      }, "danger"));
  }

  async function publishListing() {
    const xid = Files.selectedXid(manager.moderation.site);
    if (!xid) return chooseXid();
    const sites = await manager.mine();
    if (!sites?.length) {
      return show("List a Lockr", node("p", "Connect or create a personal Lockr before listing it."),
        button("My Lockrs", myLockrs));
    }
    const target = node("select");
    const name = input(60);
    const address = node("code");
    for (const site of sites) {
      const title = site.content.title || "My Lockr";
      target.append(Object.assign(node("option", title + " · " + site.address.slice(-8)), { value: site.address }));
    }
    target.onchange = () => {
      address.textContent = target.value;
      const existing = manager.moderation.entries.find(item => item.xid === xid && item.address === target.value);
      name.value = existing?.name || "";
    };
    target.onchange();
    show("List a Lockr", form("Publish listing", async () => {
      try {
        await manager.publishListing(target.value, name.value.trim());
      } finally {
        await explore();
      }
      return "Listing signed. EpixNet will sync it with peers.";
    }, field("Your Lockr", target), address, field("Public listing name", name),
    node("p", "Your xID " + xid + ", the name and the address will be public. This updates any listing you already submitted for this Lockr.", "note")));
  }

  async function explore(add = false) {
    const body = managerPage("explore", "Explore Lockrs", button("Refresh", explore));
    const scope = indexView;
    const intro = node("p", "The optional index lists public Lockr names and addresses. You choose which sources to visit.");
    body.append(intro);
    if (add) status("Finding peers for the Lockr index…", false, true);
    let entries;
    try {
      entries = await manager.explore(add);
    } catch (error) {
      if (scope !== indexView) return;
      body.append(node("p", "Listings are hidden until EpixNet can verify the index and its votes. Try Refresh when sync finishes.", "note"));
      throw error;
    }
    if (scope !== indexView) return;
    if (!entries) {
      return empty(body, "Add the Lockr index?",
        "This downloads a separate directory. It won’t add your Lockrs to the list or download anyone’s files.",
        "Add index", () => explore(true));
    }
    $("actions").append(button("List a Lockr", publishListing, "primary", "plus"));
    body.append(group("owner", node("span", "Index", "tag"), node("code", manager.directory)));
    votingInfo(body, scope);
    if (!entries.length) return body.append(node("p", "No Lockrs to show."));
    const search = input(100, indexSearch);
    search.type = "search";
    search.placeholder = "Search by name or address";
    const list = group("rows");
    function filter() {
      if (scope !== indexView || !manager.moderation) return;
      indexSearch = search.value;
      const text = indexSearch.toLowerCase().trim();
      list.replaceChildren();
      for (const item of manager.moderation.entries) {
        if (!(item.name + " " + item.address).toLowerCase().includes(text)) continue;
        list.append(listingRow(scope, item));
      }
      if (!list.childElementCount) list.append(node("p", "No matching Lockrs.", "row"));
    }
    scope.refresh = filter;
    search.oninput = filter;
    body.append(field("Search index", search), list);
    filter();
  }

  async function chooseXid() {
    await host("certXid", {});
    clearTimeout(identityTimer);
    accountXid = Files.selectedXid(await host("siteInfo"));
    if (exploring) return explore();
    if (!library) return myLockrs();
    close();
    await refresh();
  }

  async function openGuest({ file, share }) {
    document.querySelector("#welcome h1").textContent = "Password-protected file";
    $("hint").textContent = "Checking the signed file listing…";
    const source = host;
    const { visitor, entry } = await Files.Library.passwordGuest(source, file);
    if (source !== host) return;
    guest = visitor;
    $("hint").textContent = "You only need the password from the sender.";
    $("connect").textContent = "Unlock file";
    $("connect").hidden = false;
    const phrase = Object.assign(password(), { autocomplete: "off", autofocus: true, spellcheck: false });
    const editor = form("Unlock file", async () => {
      status("Unlocking file…", false, true);
      const pending = visitor.unlockPasswordFile(share, phrase.value);
      phrase.value = "";
      const details = await pending;
      if (guest === visitor && panel.open) viewFile(visitor, entry, details);
      else visitor.lock();
    }, node("p", "Enter the file password from the sender. No xID is needed."),
    field("File password", phrase), group("actions", revealPassword(phrase)),
    node("small", "Only enter the password for this file. Never enter your wallet password or recovery phrase."),
    node("code", visitor.address));
    show("Unlock shared file", editor);
    phrase.focus();
  }

  async function start() {
    try {
      $("connect").hidden = true;
      const request = Files.passwordRequest(query);
      if (request) return await openGuest(request);
      // Verify the provider before signaling readiness. The editor can stage
      // files while the user approves xID or connects their personal Lockrs.
      if (picker) {
        manager = new Spaces.Manager(host, await host("siteInfo"));
        picker.authorize(manager);
      }
      await requireXid(host, message => { $("hint").textContent = message; });
      const site = await host("siteInfo");
      accountXid = Files.selectedXid(site);
      if (site.content?.lockr_manager === true) {
        manager = new Spaces.Manager(host, site);
        await myLockrs(true);
        return;
      }
      if (picker) throw new Error("Open the attachment picker from the main Epix Lockr Xite.");
      manager = null;
      cmd = host;
      library = new Files.Library(cmd);
      await refresh();
    } catch (error) {
      picker?.unavailable();
      $("hint").textContent = error.message;
      $("connect").hidden = false;
      return;
    }
    $("welcome").hidden = true;
    $("library").hidden = $("toolbar").hidden = false;
    if (Files.fileId.test(linked)) {
      const id = linked;
      linked = null;
      await openLinkedFile(id);
    }
  }

  async function openLinkedFile(id) {
    const file = await library.findFile(id);
    if (!file) throw new Error("This file is no longer listed.");
    if (!file.envelope || library.usingXid) return openEntry(file);
    show("Encrypted file", node("p", "Use your linked xID to open this file or check for a purchase."),
      button("Use xID", async () => {
        await chooseXid();
        return openLinkedFile(id);
      }, "primary"));
  }

  function identityChanged() {
    if (query.has("share")) return;
    picker?.invalidate();
    bulk?.reset();
    if (exploring) invalidateIndex();
    clearTimeout(identityTimer);
    activity?.cancel();
    library?.lock();
    fileIndex = null;
    syncNames(null);
    discardPreview();
    if (busy) {
      identityTimer = setTimeout(identityChanged, 150);
      return;
    }
    void run(async () => {
      accountXid = Files.selectedXid(await host("siteInfo"));
      if (library) {
        close();
        await refresh();
      } else if (exploring) {
        await explore();
      } else if (manager) {
        $("account").replaceChildren(button(accountXid || "Select xID", chooseXid, "", "profile"));
      }
    });
  }

  function reset(message) {
    picker?.unavailable();
    host = null;
    clearTimeout(identityTimer);
    activity?.cancel();
    clearSpace();
    manager = null;
    $("toolbar").hidden = $("library").hidden = true;
    for (const id of ["navigation", "account", "body", "actions"]) $(id).replaceChildren();
    $("title").textContent = "Epix Lockr";
    $("welcome").hidden = $("connect").hidden = false;
    $("connect").disabled = true;
    $("hint").textContent = message;
  }
  $("query").oninput = () => {
    bulk?.reset();
    filePage = folderPage = 0;
    if (!library?.partial || (view === "folder" && !folderType) || view === "groups") {
      if (library) render();
      return;
    }
    return run(async () => {
      if (!$("query").value.trim()) await library.showWindow(view, folderId, folderType);
      else if (library.own) await library.completeCatalog();
      else await library.searchFolder(folderId, folderType);
      render();
    });
  };
  $("connect").onclick = () => run(start);
  $("refresh").onclick = () => run(refresh);
  $("sync").onclick = () => run(toggleSync);
  $("upload").onclick = () => run(upload);
  $("close").onclick = () => { if (!busy) { close(); status(""); } };
  panel.oncancel = event => { event.preventDefault(); $("close").click(); };
  const picking = query.get("pick") === "1" && !query.has("file") && !query.has("share");
  const picker = picking ? AttachmentPicker.create({
    root: $("attachments"), panel, node, group, button, show, close, run, size, render, status,
    busy: () => busy, lockrName, grantSummary, detailsFor, rememberName, unlock: unlockKey,
    supportedThumbnail, canGenerateThumbnail, thumbnailChoice, generateThumbnail, savedThumbnail,
    state: () => ({ lockr: library, folder: folderId, type: folderType, destination: canUpload(library) })
  }) : null;
  if (!picker) bindDrops();
  addEventListener("pagehide", () => {
    bulk?.reset();
    picker?.cancel();
    activity?.cancel();
    library?.lock();
    close();
    if (library?.catalog) render();
  });
  connectLockr((call, origin) => {
    // The content iframe can have a different host from the node wrapper.
    const home = $("home");
    home.href = new URL(home.pathname, origin).href;
    host = call;
    $("connect").disabled = false;
    void run(start);
  }, reset, window, identityChanged, syncChanged, picker?.bind);
})();
