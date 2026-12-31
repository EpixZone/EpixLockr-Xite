"use strict";

// Playback choices are references to other signed, public rows in the same
// folder. A visitor can resolve them from the open page without scanning a
// Lockr, fetching media, granting another source access or opening a key.
const LockrPlayback = (() => {
  const limit = 8;
  const captionBytes = 1024 * 1024;
  const kinds = ["captions", "sources"];
  const matches = (pattern, value) => typeof value === "string" && pattern.test(value);
  const record = item => item && typeof item === "object" && !Array.isArray(item);
  const exact = (item, keys) => record(item) && Object.keys(item).length === keys.length &&
    keys.every(key => Object.hasOwn(item, key));

  function video(file) {
    const files = typeof Files !== "undefined" ? Files : require("./library.js");
    return file && !Object.hasOwn(file, "envelope") && !Object.hasOwn(file, "sealed") && !/\.zip$/i.test(file.name) &&
      files.media(file.type, file.name).startsWith("video/");
  }

  function candidate(entry, file, kind) {
    if (!file || file.id === entry.id || (entry.folder ?? null) !== (file.folder ?? null) ||
        ["envelope", "sealed", "auxiliary", "path"].some(name => Object.hasOwn(file, name)) ||
        (file.object ?? file.id) === (entry.object ?? entry.id) ||
        ![3, 4].includes(file.layout) || !matches(/^[a-f0-9]{64}$/, file.sha512)) return false;
    if (kind === "sources") return video(file);
    return file.size > 0 && file.size <= captionBytes && matches(/\.vtt$/i, file.name) &&
      ["application/octet-stream", "text/vtt", "text/plain", ""].includes(file.type ?? "");
  }

  function check(ok, message) {
    if (!ok) throw new Error(message);
  }

  function validateTrack(item, captions, names) {
    const keys = captions ? ["id", "sha512", "label", "lang"] : ["id", "sha512", "label"];
    check(exact(item, keys) && matches(/^[a-f0-9]{32}$/, item.id), "Choose a file from this folder.");
    const { label } = item;
    check(typeof label === "string" && label && label.length <= 40 && label === label.trim() &&
      !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(label), "Use a short, single-line label.");
    check(!names.has(label.toLowerCase()), "Choose a different label for each option.");
    if (captions) {
      check(item.lang?.length <= 35 && matches(/^[a-z]{2,8}(?:-[a-z0-9]{1,8})*$/i, item.lang),
        "Enter a language code such as en or pt-BR.");
    }
  }

  function collectGroup(kind, group, { entry, files, used, strict }) {
    if (!Array.isArray(group) || group.length > limit) {
      check(!strict, "Choose up to eight options of each kind.");
      return [];
    }
    const rows = [];
    const names = new Set([kind === "captions" ? "off" : "original"]);
    for (const item of group) {
      try {
        validateTrack(item, kind === "captions", names);
        const file = files.get(item.id);
        check(candidate(entry, file, kind) && file.sha512 === item.sha512,
          "This choice changed. Choose a current public file in the same folder.");
        check(!used.has(item.id), "Choose each file only once.");
        rows.push({ ...item });
        names.add(item.label.toLowerCase());
        used.add(item.id);
      } catch (error) {
        // Stale optional choices cannot prevent the original from playing.
        if (strict) throw error;
      }
    }
    return rows;
  }

  function collect(entry, input, files, strict = false) {
    if (!video(entry) || !exact(input, kinds)) {
      check(!strict, "Choose a public video.");
      return { captions: [], sources: [] };
    }
    const context = { entry, files, used: new Set(), strict };
    return {
      captions: collectGroup("captions", input.captions, context),
      sources: collectGroup("sources", input.sources, context)
    };
  }

  function byId(catalog) {
    return new Map(catalog.files.map(file => [file.id, file]));
  }

  function withTracks(entry, tracks) {
    const { playback, ...file } = entry;
    if (tracks.captions.length || tracks.sources.length) file.playback = tracks;
    return file;
  }

  // Reconcile both ends on moves, encryption and deletion. Keep associations
  // intact when both files move together, and never edit an existing row.
  function prune(catalog) {
    if (!catalog.files.some(file => file.playback)) return;
    const files = byId(catalog);
    catalog.files = catalog.files.map(file => {
      if (!file.playback) return file;
      const tracks = collect(file, file.playback, files);
      const unchanged = kinds.every(key => tracks[key].length === file.playback[key]?.length);
      if (unchanged && (tracks.captions.length || tracks.sources.length)) return file;
      return withTracks(file, tracks);
    });
  }

  async function readCaption(lockr, file, signal) {
    signal?.throwIfAborted();
    const reader = lockr.openReader(file);
    signal?.addEventListener("abort", reader.close, { once: true });
    try {
      const bytes = await reader.read(0, file.size);
      reader.signal.throwIfAborted();
      const cipher = typeof FileCrypto !== "undefined" ? FileCrypto : require("./vendor/crypto.js");
      check(cipher.sha512(bytes) === file.sha512, "Subtitles changed. Reopen the video.");
      return bytes;
    } finally {
      signal?.removeEventListener("abort", reader.close);
      reader.close();
    }
  }

  async function prepare(lockr, entry, input, active) {
    const files = byId(lockr.catalog);
    const tracks = collect(entry, input, files, true);
    for (const track of tracks.captions) {
      const bytes = await readCaption(lockr, files.get(track.id));
      active();
      const helper = typeof EpixPlayback !== "undefined" ? EpixPlayback : require("./vendor/epix-playback.js");
      check(helper.validateVtt(bytes), "Choose a UTF-8 WebVTT file with timed cues and no styles.");
    }
    return withTracks(entry, tracks);
  }

  function choices(lockr, entry, open) {
    if (!entry.playback || !video(entry)) return {};
    const files = byId(lockr.catalog);
    const { captions, sources } = collect(entry, entry.playback, files);
    return {
      captions: captions.map(({ label, lang, id }) => ({
        label, lang, read: signal => readCaption(lockr, files.get(id), signal)
      })),
      sources: sources.map(({ label, id }) => ({
        label, open: (signal, fail) => open(files.get(id), signal, fail)
      }))
    };
  }

  function editorGroup(entry, files, kind, current, ui) {
    const { node, group, button, field, input } = ui;
    const captions = kind === "captions";
    const title = captions ? "Subtitles" : "Video quality";
    const available = [...files.values()].filter(file => candidate(entry, file, kind));
    const rows = new Map();
    const list = group("playback-group");
    const pick = node("select");
    const add = button(captions ? "Add subtitle" : "Add quality", () => {
      const selected = files.get(pick.value);
      if (!selected || rows.has(selected.id)) return;
      append({ id: selected.id, sha512: selected.sha512, label: "" });
      refresh();
    });

    function refresh() {
      const options = available.filter(file => !rows.has(file.id));
      pick.replaceChildren(...options.map(file => Object.assign(node("option", file.name), { value: file.id })));
      pick.disabled = add.disabled = !options.length || rows.size === limit;
    }

    function append(item) {
      const { id, sha512 } = item;
      const label = input(40, item.label);
      label.placeholder = captions ? "English" : "720p";
      const row = group("playback-row", node("strong", files.get(id).name),
        field(captions ? "Subtitle label" : "Quality label", label));
      const lang = input(35, item.lang || "");
      if (captions) {
        lang.placeholder = "en";
        row.append(field("Language code", lang));
      }
      row.append(button("Unlink", () => {
        rows.delete(id);
        row.remove();
        refresh();
      }, "plain"));
      list.append(row);
      rows.set(id, () => ({
        id, sha512, label: label.value.trim(), ...(captions && { lang: lang.value.trim() })
      }));
    }

    const section = group("playback-group", node("h3", title), list);
    if (available.length) {
      for (const item of current) append(item);
      refresh();
      section.append(field(captions ? "WebVTT file" : "Alternate video", pick), add);
    } else {
      const hint = captions ? "Upload a .vtt file up to 1 MiB in this folder." :
        "Upload another resolution of this video in this folder.";
      section.append(node("small", hint));
    }
    return { section, read: () => [...rows.values()].map(read => read()) };
  }

  function edit(lockr, entry, ui, save) {
    const { show, node, form } = ui;
    const files = byId(lockr.catalog);
    const current = collect(entry, entry.playback, files);
    const groups = kinds.map(kind => editorGroup(entry, files, kind, current[kind], ui));
    const submit = () => save({ captions: groups[0].read(), sources: groups[1].read() });
    show("Subtitles and quality", node("strong", entry.name),
      node("p", "Link public files in this folder. Use the same timeline for each version. Unlinking or encrypting the original leaves the other files public.", "note"),
      form("Save playback options", submit, ...groups.map(group => group.section)));
  }

  return { choices, edit, prepare, prune };
})();

if (typeof module !== "undefined") module.exports = LockrPlayback;
