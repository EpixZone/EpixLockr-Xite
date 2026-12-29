"use strict";

(() => {
  const $ = id => document.getElementById(id);
  const panel = $("panel");
  const notice = $("notice");
  const query = new URLSearchParams(location.search);
  const views = { all: "All files", folder: "Folders", audio: "Audio", video: "Videos", image: "Images", pdf: "PDFs", encrypted: "Encrypted", lockrs: "Recommendations" };
  let host, manager, accountXid, identityTimer;
  let library, cmd, busy = false, view = "all", timer, preview, linked = query.get("file");
  let folderId = null, unlocked = new WeakMap(), scanTimer, activity;
  let filePage = 0;
  const pageSize = 40;
  const icons = {
    groups: "M6 7a3 3 0 1 0 6 0 3 3 0 1 0-6 0M2 20a7 6 0 0 1 14 0M16 4a3 3 0 0 1 0 6M18 14q4 1 4 6",
    all: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
    file: "M5 3h9l5 5v13H5zM13 3v6h6M9 13h6M9 17h4",
    audio: "M9 17V5l11-2v12M9 9l11-2M9 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0M20 15a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
    pdf: "M5 3h9l5 5v13H5zM14 3v6h5M8 13h8M8 17h5",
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
  function discardPreview() {
    FilePreview.close();
    if (preview) URL.revokeObjectURL(preview);
    preview = null;
  }
  function close() {
    discardPreview();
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
  function progress(count, total) {
    const label = count === total ? "Finishing…" : "Transferring " + Math.round(count / total * 100) + "%";
    status(label, false, true);
    const bar = node("progress");
    bar.setAttribute("aria-label", "File transfer");
    bar.max = total;
    bar.value = count;
    notice.append(bar);
  }

  function size(bytes) {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1048576) return Math.ceil(bytes / 1024) + " KiB";
    return bytes < 1073741824 ? (bytes / 1048576).toFixed(1) + " MiB" : (bytes / 1073741824).toFixed(1) + " GiB";
  }
  function select(next, folder = null) {
    filePage = 0;
    folderId = folder;
    view = next;
    $("query").value = "";
    render();
  }
  function pager(page, limit, count, open) {
    const previous = button("Previous", () => open(page - 1));
    const next = button("Next", () => open(page + 1));
    previous.disabled = page === 0;
    next.disabled = (page + 1) * limit >= count;
    const range = countText(page * limit + 1) + " to " + countText(Math.min(count, (page + 1) * limit));
    return group("pager", node("small", range + " of " + fileCount(count)), group("actions", previous, next));
  }

  function detailsFor(entry) {
    return library.seed && entry.envelope ? unlocked.get(entry) : null;
  }

  // Resolve private labels in small batches. Viewing the library never
  // requires decrypting every file synchronously before the first paint.
  function scanNames(body, entries, visible) {
    if (!library.seed) return;
    const pending = entries.filter(entry => entry.envelope && !unlocked.has(entry));
    if (!pending.length) return;
    const queue = [...new Set([...visible.filter(entry => entry.envelope && !unlocked.has(entry)), ...pending])];
    const bar = node("progress");
    bar.setAttribute("aria-label", "Reading encrypted file names");
    const caption = node("small");
    const total = entries.filter(entry => entry.envelope).length;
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
    function batch() {
      if (!line.isConnected || !library.seed) return;
      if (panel.open) { scanTimer = setTimeout(batch, 250); return; }
      const deadline = performance.now() + 14;
      do {
        const entry = queue[cursor++];
        const box = entry.envelope;
        if (box.boxes.length === 1 && box.author !== library.activeAuthor) unlocked.set(entry, null);
        else {
          try { unlocked.set(entry, library.details(entry)); }
          catch { unlocked.set(entry, null); }
        }
      } while (cursor < queue.length && performance.now() < deadline);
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

  function renderNavigation(lockr) {
    const nav = $("navigation");
    const tab = (key, text, symbol) => button(text, () => select(key), key === view ? "active" : "", symbol);
    if (manager) managerNav();
    else nav.replaceChildren();
    nav.append(node("div", "Library", "label"));
    for (const [key, title] of Object.entries(views)) nav.append(tab(key, title, key));
    if (lockr.own) {
      nav.append(node("div", "Lockr", "label"));
      nav.append(tab("groups", "Groups", "groups"), button("Manage Lockr", () => manage(lockr), "", "lockr"), tab("moderate", "Moderation", "moderation"));
    }
    $("account").replaceChildren(button(lockr.xid || "Select xID", profile, "", "profile"));
  }

  function renderToolbar(lockr) {
    const actions = $("actions");
    actions.replaceChildren(button("Share Lockr", () => share(lockr)));
    if (manager) actions.append(lockrLink(lockr.address));
    else if (lockr.own) actions.append(button("Clone this Lockr", clone));
    const search = $("query");
    const prompts = { lockrs: "Search Lockrs", folder: "Search this folder", groups: "Search groups" };
    search.placeholder = prompts[view] || "Search files";
    search.setAttribute("aria-label", search.placeholder);
    search.parentElement.hidden = view === "moderate";
    const section = views[view] || (view === "groups" ? "Groups" : "Moderation");
    $("title").textContent = view === "all" ? lockrName(lockr) : section;
    const main = $("upload");
    main.hidden = !lockr.own && !lockr.catalog.files.length && view === "all" && !$("query").value;
    main.replaceChildren(icon(lockr.own ? "upload" : "plus"), node("span", lockr.own ? "Upload" : "Clone"));
  }

  function render() {
    clearTimeout(scanTimer);
    const lockr = library;
    if (!lockr.seed) unlocked = new WeakMap();
    renderNavigation(lockr);
    renderToolbar(lockr);
    const body = $("body");
    body.replaceChildren();
    if (lockr.own && lockr.catalog.retired) body.append(group("note", node("p", "Some old file chunks still need cleanup."), button("Publish again", retryPublish)));
    if (lockr.truncated) body.append(node("p", "Only part of the signed account history was loaded.", "note"));
    if (view === "moderate" && lockr.own) return moderation(lockr, body);
    const text = $("query").value.toLowerCase().trim();
    if (view === "lockrs") return discover(body, text);
    if (view === "folder" || view === "groups") return renderAccess(lockr, body, text);
    renderFiles(lockr, body, text);
  }

  function renderAccess(lockr, body, text) {
    $("actions").replaceChildren();
    if (!lockr.seed) return empty(body, "Unlock " + (view === "groups" ? "groups" : "folders"),
      "Use your file key on this Lockr to see encrypted names and access.",
      lockr.backup ? "Unlock key" : "Set up encryption", () => unlockKey(render));
    if (view === "groups") return groupList(body, text);
    return folderList(body, text);
  }

  function fileCategory(type) {
    return type === "application/pdf" ? "pdf" : type?.split("/")[0];
  }

  function matchingFiles(files, text) {
    const items = [];
    for (const entry of files) {
      const details = detailsFor(entry);
      const type = entry.envelope ? details?.type : Files.media(entry.type, entry.name);
      const category = fileCategory(type);
      const fileIcon = icons[category] ? category : "file";
      const kind = entry.envelope ? "encrypted" : fileIcon;
      if (view !== "all" && view !== kind && view !== category) continue;
      const label = entry.envelope ? details?.name || "Encrypted file · " + entry.id.slice(0, 6) : entry.name;
      if (label.toLowerCase().includes(text)) items.push({ entry, label, kind });
    }
    return items;
  }

  function filePageItems(items) {
    items.sort((a, b) => b.entry.created - a.entry.created);
    filePage = Math.min(filePage, Math.max(0, Math.ceil(items.length / pageSize) - 1));
    return items.slice(filePage * pageSize, (filePage + 1) * pageSize);
  }

  function renderFiles(lockr, body, text) {
    body.append(group("owner", node("span", lockr.own ? "Your Lockr" : "Lockr address", "tag"), node("code", lockr.address)));
    const items = matchingFiles(lockr.catalog.files, text);
    const visible = filePageItems(items);
    const scanning = scanNames(body, lockr.catalog.files, visible.map(item => item.entry));
    if (items.length) return fileRows(body, items);
    if (scanning) return;
    if (!lockr.seed && ["audio", "video", "pdf", "image"].includes(view) && lockr.catalog.files.some(f => f.envelope)) {
      return empty(body, "No matching public files", "Unlock your key to include encrypted files shared with you.",
        lockr.backup ? "Unlock key" : "Set up encryption", () => unlockKey(render));
    }
    if (text || view !== "all") return empty(body, "No matching files", "Try another name or filter.", "All files", () => select("all"));
    if (lockr.own) return empty(body, "Your Lockr is ready", "Upload your first file or choose Manage Lockr to set a name.",
      "Upload a file", upload);
    return empty(body, "Create your own Lockr", "Clone this xite to get your own address and an empty library. You control uploads, sharing and comments.",
      "Clone to get started", clone);
  }

  function fileRows(body, items) {
    const list = group("rows");
    const start = filePage * pageSize;
    for (const { entry, label, kind } of items.slice(start, start + pageSize)) {
      const open = () => openEntry(entry);
      const row = group("row", group("tile " + kind, icon(kind)),
        group("grow", button(label, open, "row-title"), node("small", size(entry.size))),
        node("span", entry.envelope ? "Encrypted" : "Public", "tag"),
        node("small", new Date(entry.created).toLocaleDateString(), "date"),
        button(entry.envelope && !detailsFor(entry) ? "Unlock" : "Open", open));
      if (entry.envelope && library.own) row.append(button("Remove", () => removeFile(library, entry), "danger"));
      list.append(row);
    }
    const flip = next => { filePage = next; render(); };
    body.append(items.length > pageSize ? pager(filePage, pageSize, items.length, flip) :
      node("small", fileCount(items.length)), list);
  }

  function empty(body, title, detail, action, fn) {
    body.append(group("empty", document.querySelector("#welcome .art").cloneNode(true),
      node("h2", title), node("p", detail), button(action, fn, "primary")));
  }

  async function clone() {
    const address = await library.clone();
    return "Opening your new Lockr at " + address;
  }

  function lockrLink(address, file) {
    const anchor = node("a", "Open Lockr", "button");
    anchor.href = "/" + address + "/" + (file ? "?file=" + file : "");
    anchor.target = "_top";
    return anchor;
  }

  function discover(body, text) {
    const { links } = library.catalog;
    $("actions").replaceChildren(button("Open link", () => {
      const entry = input(1024);
      show("Open a Lockr", form("Check link", () => {
        const target = Files.parseLink(entry.value.trim());
        show("Open this Lockr?", node("code", target.address), node("p", "Each Lockr runs its own code. Only unlock keys on a Lockr you trust."),
          lockrLink(target.address, target.file));
      }, field("Lockr address or epix:// link", entry)));
    }));
    if (library.own) $("actions").append(button("Add Lockr", addLockr));
    body.append(node("p", "The owner chooses the Lockrs listed here. Following a link opens a separate xite."));
    const list = group("rows");
    for (const item of links) {
      if (!(item.name + " " + item.address).toLowerCase().includes(text)) continue;
      const row = group("row", group("grow", node("strong", item.name), node("code", item.address)), lockrLink(item.address));
      if (library.own) row.append(button("Unlist", () => update(library, { links: links.filter(link => link !== item) })));
      list.append(row);
    }
    if (library.parent && !links.some(link => link.address === library.parent) && !text) {
      list.append(group("row", group("grow", node("strong", "Cloned from"), node("code", library.parent)), lockrLink(library.parent)));
    }
    body.append(list.childElementCount ? list : node("p", "No Lockrs listed.", "note"));
  }

  function addLockr() {
    const name = input(60);
    const entry = input(1024);
    show("Recommend a Lockr", form("Add to Discover", () => {
      const { address } = Files.parseLink(entry.value.trim());
      const links = library.catalog.links;
      if (address === library.address || links.some(link => link.address === address)) throw new Error("Choose a different Lockr.");
      return update(library, { links: [...links, { address, name: name.value.trim() }] });
    }, field("Lockr name", name), field("Lockr address or link", entry), node("small", "This recommendation will be public.")));
  }
  function share(lockr, entry) {
    const link = "epix://" + lockr.address + "/" + (entry ? "?file=" + entry.id : "");
    const value = Object.assign(input(1024, link), { readOnly: true });
    show(entry ? "Share file" : "Share Lockr", field("Epix Lockr link", value),
      node("p", "Open this link in EpixNet. Keep a seeding node online."),
      node("small", entry?.envelope ? "Only authorized readers can decrypt this file. Sharing a link does not grant access." :
        "Anyone can read public files in this Lockr."),
      button("Copy link", async () => {
        try {
          await navigator.clipboard.writeText(link);
          return "Link copied.";
        } catch {
          value.focus();
          value.select();
          return "Use Copy or press Ctrl+C or ⌘C to copy the selected link.";
        }
      }, "primary"));
    value.select();
  }

  async function enableProfiles() {
    if (!library.granted) {
      await cmd("wrapperPermissionAdd", ["LOCAL_PROFILE"]);
      await refresh();
      if (!library.granted) throw new Error("Allow account access to use this feature.");
    }
  }

  async function profile() {
    if (!library.xid) {
      return show("Use your xID", node("p", "Choose an xID in EpixNet to comment and share encrypted files."),
        button("Select xID", async () => {
          await chooseXid();
          if (library?.xid) return profile();
        }, "primary"));
    }
    await enableProfiles();
    const xid = library.xid;
    if (!xid) return;
    if (library.profile?.xid && library.profile.xid.name !== xid) {
      return show("Switch xID", node("p", "This Lockr uses " + library.profile.xid.name + " for encrypted files and comments."),
        button("Select xID", chooseXid, "primary"));
    }
    if (!library.usingXid) {
      return show("Use " + xid + " on this Lockr?", node("code", library.address),
        node("p", "Your xID will be publicly linked to your comments and sharing key here. Your private keys stay on this node."),
        group("actions", button("Use " + xid, async () => {
          const result = await cmd("localProfileUseXid", { xid });
          await refresh();
          if (!library.usingXid) throw new Error("Check your selected xID and refresh.");
          await profile();
          return result.publish.status === "local_only" ? "xID linked locally. Waiting for peers." : "xID linked.";
        }, "primary"), button("Change xID", chooseXid)));
    }
    const items = [group("actions", node("strong", xid), button("Change xID", chooseXid)),
      node("code", library.profile.author), node("h3", "File encryption")];
    if (library.backup) {
      items.push(node("p", "Your key fingerprint"), node("code", library.backup.fingerprint));
      const actions = group("actions", button("Back up key", downloadKey));
      if (library.seed) {
        actions.append(button("Announce key", () => library.announceKey()), button("Lock", () => {
          library.lock();
          render();
          return profile();
        }));
      } else actions.append(button("Unlock key", () => unlockKey(profile), "primary"));
      items.push(actions);
    } else {
      const actions = group("actions");
      if (!library.announcements.length) actions.append(button("Enable encryption", () => setKey(false), "primary"));
      else items.push(node("p", "Your public key is registered. Restore the matching backup on this node."));
      actions.append(button("Restore key", () => setKey(true)));
      items.push(actions);
    }
    show("xID and encryption", ...items);
  }

  const trust = "Only enter a unique passphrase on a Lockr you trust. This xite can read unlocked keys and files.";
  function password(newKey = false) {
    return Object.assign(input(256), { type: "password", autocomplete: newKey ? "new-password" : "current-password" });
  }
  function setKey(restore) {
    const phrase = password(!restore);
    const confirm = password(true);
    const backup = Object.assign(node("input"), { type: "file", required: true, accept: ".json" });
    const fields = [field("Passphrase", phrase)];
    if (restore) fields.unshift(field("Encrypted backup", backup));
    else fields.push(field("Repeat passphrase", confirm));
    show(restore ? "Restore file key" : "Enable encryption", form(restore ? "Restore" : "Create file key", async () => {
      let result;
      if (restore) {
        const file = backup.files[0];
        if (file.size > 4096) throw new Error("Invalid backup.");
        result = await library.unlock(phrase.value, JSON.parse(await file.text()));
      } else {
        if (phrase.value !== confirm.value) throw new Error("The passphrases differ.");
        result = await library.createKey(phrase.value);
      }
      render();
      await profile();
      return result;
    }, node("p", trust, "note"), ...fields, node("small", restore ?
      "Select the original xID on this Lockr first. Only the public key will be posted." :
      "Use at least 14 characters. Your public key will be posted on this Lockr. Save an encrypted backup and keep your passphrase safe.")));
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

  async function unlockKey(next) {
    if (!library.usingXid || !library.backup) return profile();
    const phrase = password();
    show("Unlock file key", form("Unlock key", async () => {
      await library.unlock(phrase.value);
      close();
      render();
      if (next !== render) return next();
    }, node("p", trust), field("Passphrase", phrase)));
  }

  async function retryPublish() {
    if (library.catalog.retired) return processAccess(null);
    const result = await library.publish();
    close();
    render();
    return result;
  }

  function manage(lockr) {
    const title = input(60, lockrName(lockr));
    const enabled = Object.assign(node("input"), { type: "checkbox", checked: lockr.catalog.comments });
    const used = new TextEncoder().encode(lockr.raw).length;
    const meter = node("progress");
    meter.max = 8 * 1048576;
    meter.value = used;
    meter.setAttribute("aria-label", "Catalog usage");
    show("Manage Lockr", form("Save changes", () => update(lockr, { name: title.value.trim(), comments: enabled.checked }),
      field("Lockr name", title), group("choice", enabled, node("span", "Show approved comments on public files"))),
      group("note", node("strong", "Catalog · " + size(used) + " of 8 MiB"), meter,
        node("small", countText(lockr.catalog.files.length) + " of 4,096 files. Each reader adds a key copy per shared file. File data is stored separately.")),
      node("small", "Your files, Lockr name and moderation decisions stay with this address. New clones start empty."),
      group("actions", button("Publish again", retryPublish)));
  }

  function readerName(author) {
    const user = library.contacts.find(c => c.author === author);
    // Isolate the name so its text direction cannot reorder the address suffix.
    return user ? "\u2068" + user.display_name + "\u2069 (" + author.slice(-7) + ")" : author;
  }

  function grantSummary(policy, rule, resolved) {
    const readers = resolved ? resolved.people(rule) : Access.people(policy, rule);
    return readers.length ? "You and " + readers.map(readerName).join(", ") : "Only you";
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

  // Owners can filter by folder before decrypting names. Readers discover
  // folders only from the paths in files shared with them.
  function folderContents(policy, folders) {
    const parents = policy && new Map(policy.files.map(rule => [rule.id, rule.folder]));
    const files = [];
    const candidates = [];
    for (const entry of library.catalog.files) {
      if (!entry.envelope) continue;
      if (parents && (parents.get(entry.id) ?? null) !== folderId) continue;
      candidates.push(entry);
      const details = detailsFor(entry);
      if (!details) continue;
      let parent = null;
      for (const part of details.path || []) {
        if (!policy) folders.set(part.id, { ...part, parent });
        parent = part.id;
      }
      files.push({ entry, label: details.name, kind: "encrypted", parent });
    }
    return { files, candidates };
  }

  function folderHeader(body, folders, policy, resolved) {
    const here = folders.get(folderId);
    const trail = [];
    for (let item = here; item && !trail.includes(item); item = folders.get(item.parent)) trail.unshift(item);
    const crumbs = group("actions crumbs", button("All folders", () => select("folder"), "plain", "folder"));
    for (const item of trail) crumbs.append(node("small", "/"), button(item.name, () => select("folder", item.id), "plain"));
    body.append(crumbs);
    if (!policy) return;
    if (here) $("actions").append(button("Manage access", () => editFolder(here.id)));
    if (trail.length < 8) $("actions").append(button("New folder", () => editFolder(), "primary", "plus"));
    body.append(node("p", here ? "Readers here and in subfolders · " + grantSummary(policy, here, resolved) :
      "Encrypted files inherit access from every folder above them. Use Manage access on a file to move it here."));
  }

  function subfolderRows(folders, text, policy, resolved) {
    const list = group("rows");
    for (const folder of folders.values()) {
      if (folder.parent !== folderId || !folder.name.toLowerCase().includes(text)) continue;
      const open = () => select("folder", folder.id);
      const info = group("grow", button(folder.name, open, "row-title"));
      if (policy) info.append(node("small", grantSummary(policy, folder, resolved)));
      list.append(group("row", group("tile", icon("folder")), info, button("Open", open)));
    }
    return list;
  }

  function folderList(body, text) {
    const policy = library.own ? library.policy() : null;
    const resolved = policy && Access.resolve(policy);
    const folders = new Map(policy?.folders.map(folder => [folder.id, folder]));
    if (policy && !folders.has(folderId)) folderId = null;
    const { files, candidates } = folderContents(policy, folders);
    if (!folders.has(folderId)) folderId = null;

    folderHeader(body, folders, policy, resolved);
    const list = subfolderRows(folders, text, policy, resolved);
    if (list.childElementCount) body.append(list);
    const scanning = scanNames(body, candidates, []);
    const items = files.filter(item => item.parent === folderId && item.label.toLowerCase().includes(text));
    if (items.length) {
      filePageItems(items);
      return fileRows(body, items);
    }
    if (list.childElementCount || scanning) return;
    const emptyMessage = policy ? "This folder is empty." : "No encrypted files are shared with this key.";
    body.append(node("p", text ? "No matches in this folder." : emptyMessage, "note"));
  }

  function folderPicker(policy, current, exclude) {
    const select = node("select");
    select.add(new Option("No folder", ""));
    const resolved = Access.resolve(policy);
    for (const item of policy.folders) {
      const path = resolved.path(item.id);
      if (!path.some(f => f.id === exclude)) select.add(new Option(path.map(f => f.name).join(" / "), item.id));
    }
    select.value = current || "";
    return select;
  }

  function choices(options, selected) {
    const list = group("choices");
    for (const [id, label, ...lines] of options) {
      const item = node("label", null, "choice");
      item.append(Object.assign(node("input"), { type: "checkbox", value: id, checked: selected.includes(id) }),
        group("grow", node("strong", label), ...lines.map(line => node("code", line))));
      list.append(item);
    }
    return { list, values: () => [...list.querySelectorAll(":checked")].map(el => el.value) };
  }

  function peoplePicker(selected) {
    const options = library.contacts.map(c => [c.author, c.display_name, c.author, c.fingerprint]);
    for (const id of selected) {
      if (!options.some(([author]) => author === id)) options.push([id, "Key unavailable", id]);
    }
    const picker = choices(options, selected);
    if (!options.length) picker.list.append(node("small", "Ask readers to enable encryption on this Lockr, then refresh after syncing."));
    return picker;
  }

  const verifyKeys = "Compare each signing address and key fingerprint with the reader before sharing. Up to seven readers can have access.";
  function grantPicker(policy, rule, folder = false) {
    const destination = folderPicker(policy, folder ? rule.parent : rule.folder, folder ? rule.id : null);
    const people = peoplePicker(rule.people);
    const groups = choices(policy.groups.map(g => [g.id, g.name, g.members.map(readerName).join(", ") || "No members"]), rule.groups);
    const inherited = node("small");
    const summary = node("p", null, "note");
    const content = group("grants", field(folder ? "Parent folder" : "Folder", destination), inherited);
    if (policy.groups.length) content.append(node("strong", "Groups"), groups.list);
    content.append(node("strong", "Direct readers"), people.list, node("small", verifyKeys), summary);
    function value() {
      return { ...rule, [folder ? "parent" : "folder"]: destination.value || null,
        people: people.values(), groups: groups.values() };
    }
    function updateSummary() {
      const parent = policy.folders.find(f => f.id === destination.value);
      inherited.hidden = !parent;
      if (parent) inherited.textContent = "Inherited access · " + grantSummary(policy, parent) + ". Edit the parent folder to change it.";
      try { summary.textContent = "Can read · " + grantSummary(policy, value()); }
      catch (error) { summary.textContent = error.message; }
    }
    content.onchange = updateSummary;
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

  function reviewAccess(next, title) {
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
        card.append(node("small", "Can read after this change · " + grantSummary(plan.policy, file, view)));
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
      size(plan.bytes) + " of extra space. Anyone with an earlier copy may keep it.", "note"));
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
      reviewAccess(next, (id ? "Update " : "Create ") + updated.name);
    }, field("Group name", name), node("strong", "Members"), people.list, node("small", verifyKeys));
    show(id ? "Edit group" : "New group", editor);
    if (id) $("panel-body").append(button("Delete group", () => {
      const next = structuredClone(policy);
      next.groups = next.groups.filter(g => g.id !== id);
      for (const grant of [...next.folders, ...next.files]) grant.groups = grant.groups.filter(g => g !== id);
      reviewAccess(next, "Delete " + item.name + " from all files and folders");
    }, "danger"));
  }

  function editFolder(id) {
    const policy = library.policy();
    const folder = policy.folders.find(f => f.id === id) || { id: Access.id(), parent: folderId, people: [], groups: [] };
    const name = input(60, folder.name);
    const picker = grantPicker(policy, folder, true);
    const editor = form("Review changes", () => {
      const next = structuredClone(policy);
      const updated = { ...picker.value(), name: name.value.trim() };
      if (next.folders.some(f => f.id !== id && f.name === updated.name && f.parent === updated.parent)) {
        throw new Error("A folder with that name already exists here.");
      }
      next.folders = [...next.folders.filter(f => f.id !== id), updated];
      reviewAccess(next, (id ? "Update folder · " : "Create folder · ") + updated.name);
    }, field("Folder name", name), picker.content);
    show(id ? "Manage folder access" : "New folder", editor);
    if (id && !policy.files.some(f => f.folder === id) && !policy.folders.some(f => f.parent === id)) {
      $("panel-body").append(button("Delete empty folder", () => {
        reviewAccess({ ...policy, folders: policy.folders.filter(f => f.id !== id) }, "Delete " + folder.name);
      }, "danger"));
    }
  }

  function editFile(entry) {
    const policy = library.policy();
    const existing = policy.files.find(f => f.id === entry.id);
    const picker = grantPicker(policy, existing || { id: entry.id, folder: null, people: [], groups: [] });
    const name = library.details(entry).name;
    const editor = form("Review changes", () => {
      const files = [...policy.files.filter(f => f.id !== entry.id), picker.value()];
      reviewAccess({ ...policy, files }, "Update access to " + name);
    }, node("strong", name), picker.content);
    if (!existing) editor.prepend(node("p", entry.envelope ?
      "This older file has no saved reader list. Select everyone who should keep access. The file will be encrypted again." :
      "Encrypting this file cannot recall public copies or comments already shared.", "note"));
    show("Manage file access", editor);
  }

  function upload() {
    const lockr = library;
    const destination = view === "folder" ? folderId : null;
    const file = Object.assign(node("input"), { type: "file", required: true });
    const access = node("select");
    if (!destination) access.add(new Option("Encrypted · only me", "self"));
    access.add(new Option("Encrypted · folder, groups or people", "shared"));
    if (!destination) access.add(new Option("Public · everyone", "public"));
    const sharing = group("");
    let picker;
    const note = node("small");
    const enable = button(lockr.backup ? "Unlock key" : "Set up encryption", () => unlockKey(upload), "primary");
    const fileField = field("File · up to 256 MiB", file);
    const editor = form("Upload file", async () => {
      const options = access.value === "shared" ? picker.value() : { folder: null, groups: [], people: [] };
      if (access.value === "shared" && !options.folder && !options.groups.length && !options.people.length) {
        throw new Error("Choose a folder, group or reader.");
      }
      const recipients = access.value === "public" ? null :
        options.people.map(author => library.contacts.find(user => user.author === author));
      const result = await library.upload(file.files[0], recipients, progress, options);
      close();
      if (options.folder) select("folder", options.folder);
      else select("all");
      return result;
    }, field("Access", access), note, enable, sharing, fileField);
    access.onchange = () => {
      const isPublic = access.value === "public";
      const ready = isPublic || !!library.seed;
      enable.hidden = ready;
      fileField.hidden = editor.lastElementChild.hidden = !ready;
      sharing.hidden = access.value !== "shared" || !ready;
      if (!sharing.hidden && !picker) {
        picker = grantPicker(lockr.policy(), { folder: destination, groups: [], people: [] });
        sharing.append(picker.content);
      }
      note.textContent = isPublic ? "Anyone can download this file, including its original name." :
        "X-Wing encrypts a file key for each reader. Size, sender and recipient count are public.";
    };
    access.onchange();
    show("Upload to " + lockrName(lockr), editor);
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

  async function filePanel(lockr, entry) {
    const details = await library.details(entry);
    const title = details.name;
    const actions = group("actions");
    const content = group("preview");
    const action = { audio: "Play audio", video: "Play video", image: "View image", pdf: "Read PDF" }[fileCategory(details.type)];
    if (action) {
      let opened;
      const toggle = button(action, () => {
        if (opened && !opened.aborted) return FilePreview.close();
        opened = FilePreview.open(lockr, entry, details, content);
        toggle.textContent = "Close preview";
        opened.addEventListener("abort", () => { toggle.textContent = action; }, { once: true });
      }, "primary");
      actions.append(toggle);
    }
    // Only an explicit download assembles a complete plaintext Blob.
    actions.append(button("Download", async () => {
      const anchor = node("a");
      anchor.download = title;
      if (!preview) preview = URL.createObjectURL(await lockr.download(entry, progress));
      anchor.href = preview;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
    }, action ? "" : "primary"), button("Share", () => share(lockr, entry)));
    if (lockr.own) {
      const edit = () => editFile(entry);
      actions.append(button(entry.envelope ? "Manage access" : "Encrypt file", () => lockr.seed ? edit() : unlockKey(edit)),
        button("Remove", () => removeFile(lockr, entry), "danger"));
    }
    show(title, node("p", lockrName(lockr) + " · " + size(entry.size) + (entry.envelope ? " · Encrypted" : " · Public")),
      node("code", lockr.address), ...(details.path ? [button(details.path.map(f => f.name).join(" / "),
        () => { close(); select("folder", details.path.at(-1).id); }, "plain", "folder")] : []), content, actions);
    if (!entry.envelope && lockr.catalog.comments) showComments(lockr, entry);
  }

  function showComments(lockr, entry) {
    const feedback = group("", node("h3", "Comments"));
    const { visible } = Files.commentsFor(lockr, lockr.messages);
    const posts = visible.filter(item => item.file === entry.id);
    for (const item of posts) feedback.append(comment(lockr, item, true));
    if (!lockr.granted) {
      feedback.append(button("Load signed comments", async () => {
        await enableProfiles();
        await filePanel(library, entry);
      }));
    } else if (!posts.length) feedback.append(node("small", "No approved comments yet."));
    $("panel-body").append(feedback);
    if (!lockr.usingXid) $("panel-body").append(button("Use xID to comment", profile));
    else if (!lockr.catalog.blocked.includes(lockr.profile.author)) $("panel-body").append(commentForm(lockr, entry));
  }

  function commentForm(lockr, entry) {
    const text = input(500);
    return form("Submit comment", async () => {
      const value = text.value.trim();
      if (!value) throw new Error("Type a comment first.");
      const post = await cmd("localProfilePublicPost", {
        room: Files.COMMENT_ROOM, text: JSON.stringify({ hub: lockr.address, file: entry.id, text: value })
      });
      close();
      await refresh();
      return post.publish.status === "local_only" ? "Comment saved locally. Waiting for peers." : "Submitted for review.";
    }, field("Public comment", text), node("small", "Your signed comment is public immediately. The Lockr owner chooses which comments appear here."));
  }

  function comment(lockr, item, approved) {
    const card = group("comment", node("strong", item.display_name), node("code", item.author), node("p", item.text));
    if (lockr.own) {
      const catalog = lockr.catalog;
      const controls = group("actions");
      if (!approved) controls.append(button("Approve", () => update(lockr, { approved: [...catalog.approved, item.digest] }), "primary"));
      controls.append(button(approved ? "Hide" : "Dismiss", () => update(lockr, Files.dismiss(catalog, item.digest))));
      if (!item.own) controls.append(button("Block author", () => update(lockr, {
        blocked: [...catalog.blocked, item.author]
      }), "danger"));
      card.append(controls);
    }
    return card;
  }
  function moderation(lockr, body) {
    $("actions").replaceChildren(button("Manage Lockr", () => manage(lockr)));
    if (!lockr.granted) return body.append(button("Load signed comments", enableProfiles, "primary"));
    const { pending, visible } = Files.commentsFor(lockr, library.messages);
    body.append(node("p", "Only approved comments appear on your public files. Blocking an author hides their comments across your Lockr. The underlying signed posts remain public."));
    if (!lockr.catalog.comments) body.append(node("p", "Comments are disabled.", "note"));
    for (const [title, posts] of [["Awaiting review", pending], ["Approved", visible]]) {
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
    await library.refresh();
    if (["groups", "moderate"].includes(view) && !library.own) view = "all";
    render();
  }

  function clearSpace() {
    clearTimeout(scanTimer);
    close();
    library?.lock();
    library = null;
    cmd = host;
    unlocked = new WeakMap();
    view = "all";
    folderId = null;
    filePage = 0;
    $("query").value = "";
  }

  function managerNav(active) {
    const nav = $("navigation");
    nav.replaceChildren(button("My Lockrs", myLockrs, active === "mine" ? "active" : "", "lockr"),
      button("Explore Lockrs", explore, active === "explore" ? "active" : "", "lockrs"));
  }

  function managerPage(active, title, ...actions) {
    clearSpace();
    managerNav(active);
    $("welcome").hidden = $("toolbar").hidden = true;
    $("library").hidden = false;
    $("title").textContent = title;
    $("actions").replaceChildren(...actions);
    $("account").replaceChildren(button(accountXid || "Select xID", chooseXid, "", "profile"));
    $("body").replaceChildren();
    return $("body");
  }

  async function myLockrs() {
    const sites = await manager.mine();
    const body = managerPage("mine", "My Lockrs", button("Refresh", myLockrs));
    if (!sites) {
      return empty(body, "Your own space on EpixNet",
        "Connect to manage Lockrs you own on this node. Your files stay in separate Xites. Exploring other Lockrs is optional.",
        "Connect my Lockrs", async () => { await manager.connect(); await myLockrs(); });
    }
    if (!sites.length) return empty(body, "Create your first Lockr",
      "Each Lockr has its own address, files and sharing settings. Creating one keeps it out of the public index.",
      "Create Lockr", createLockr);
    $("actions").append(button("Create Lockr", createLockr, "primary", "plus"));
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
  }

  async function explore(add = false) {
    const body = managerPage("explore", "Explore Lockrs", button("Refresh", explore));
    const intro = node("p", "The optional index lists public Lockr names and addresses. Only opening a listing visits its Xite.");
    body.append(intro);
    if (add) status("Finding peers for the Lockr index…", false, true);
    const entries = await manager.explore(add);
    if (!entries) {
      return empty(body, "Add the Lockr index?",
        "This downloads a separate directory. It won’t add your Lockrs to the list or download anyone’s files.",
        "Add index", () => explore(true));
    }
    body.append(group("owner", node("span", "Index", "tag"), node("code", manager.directory)));
    if (!entries.length) return body.append(node("p", "No Lockrs listed yet.", "note"));
    const search = input(100);
    search.type = "search";
    search.placeholder = "Search by name or address";
    const list = group("rows");
    function filter() {
      const text = search.value.toLowerCase().trim();
      list.replaceChildren();
      for (const item of entries) {
        if (!(item.name + " " + item.address).toLowerCase().includes(text)) continue;
        list.append(group("row", group("tile", icon("lockr")),
          group("grow", node("strong", item.name), node("code", item.address)), lockrLink(item.address)));
      }
      if (!list.childElementCount) list.append(node("p", "No matching Lockrs.", "row"));
    }
    search.oninput = filter;
    body.append(field("Search index", search), list);
    filter();
  }

  async function chooseXid() {
    await host("certXid", {});
    clearTimeout(identityTimer);
    accountXid = Files.selectedXid(await host("siteInfo"));
    if (!library) return myLockrs();
    close();
    await refresh();
  }

  async function start() {
    try {
      const site = await host("siteInfo");
      accountXid = Files.selectedXid(site);
      if (site.content?.lockr_manager === true) {
        manager = new Spaces.Manager(host, site);
        await myLockrs();
        return;
      }
      manager = null;
      cmd = host;
      library = new Files.Library(cmd);
      await refresh();
    } catch (error) {
      $("hint").textContent = error.message;
      $("connect").hidden = false;
      return;
    }
    $("welcome").hidden = true;
    $("library").hidden = $("toolbar").hidden = false;
    if (Files.fileId.test(linked)) {
      const file = library.catalog.files.find(entry => entry.id === linked);
      linked = null;
      if (!file) throw new Error("This file is no longer listed.");
      if (file.envelope && !library.backup) {
        show("Encrypted file", node("p", "This link does not grant access. Use the xID chosen by the sender on this Lockr."),
          button("Use xID", profile, "primary"));
      } else await openEntry(file);
    }
  }

  function identityChanged() {
    clearTimeout(identityTimer);
    activity?.cancel();
    library?.lock();
    unlocked = new WeakMap();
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
      } else if (manager) {
        $("account").replaceChildren(button(accountXid || "Select xID", chooseXid, "", "profile"));
      }
    });
  }

  function reset(message) {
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
  $("query").oninput = () => { filePage = 0; if (library) render(); };
  $("connect").onclick = () => run(start);
  $("refresh").onclick = () => run(refresh);
  $("upload").onclick = () => run(library.own ? upload : clone);
  $("close").onclick = () => { if (!busy) { close(); status(""); } };
  panel.oncancel = event => { event.preventDefault(); $("close").click(); };
  addEventListener("pagehide", () => { activity?.cancel(); library?.lock(); close(); if (library?.catalog) render(); });
  connectLockr((call, origin) => {
    // The content iframe can have a different host from the node wrapper.
    const home = $("home");
    home.href = new URL(home.pathname, origin).href;
    host = call;
    $("connect").disabled = false;
    void run(start);
  }, reset, window, identityChanged);
})();
