"use strict";

const RecipientPicker = (() => {
  const identity = typeof LockrIdentity !== "undefined" ? LockrIdentity : require("./identity.js");

  function element(tag, style, text) {
    const node = document.createElement(tag);
    if (style) node.className = style;
    if (text) node.textContent = text;
    return node;
  }

  function button(text, action, style) {
    return Object.assign(element("button", style, text), { type: "button", onclick: action });
  }

  function canonical(value) {
    const label = value.trim().replace(/^@/, "").replace(/\.$/, "").toLowerCase();
    const name = label.endsWith(".epix") ? label : label + ".epix";
    return identity.isName(name) ? name : null;
  }

  function details(author, contact) {
    const info = element("span", "grow");
    info.append(element("strong", "", contact?.display_name || "Key unavailable"), element("code", "", author));
    if (contact) {
      const source = contact.directory ? "xID directory" : "This Lockr";
      info.append(element("code", "", source + " · Fingerprint · " + contact.fingerprint));
    }
    return info;
  }

  // Typing filters local contacts. An explicit search checks the xID and its keys.
  function suggestions(library, value, search) {
    const prefix = value.trim().replace(/^@/, "").toLowerCase();
    const names = new Set();
    for (const contact of library.contacts) {
      const name = contact.display_name.replace(/ \(verified\)$/, "");
      if (identity.isName(name) && name.startsWith(prefix)) names.add(name);
      if (names.size === 5) break;
    }
    return Array.from(names, name => button(name, () => search(name), "plain"));
  }

  function create(library, selected = []) {
    const members = new Set(selected);
    const contacts = new Map(library.contacts.map(contact => [contact.author, contact]));
    const list = element("div", "grants");
    const chosen = element("div", "review");
    const controls = element("div", "search");
    const field = Object.assign(element("input"), {
      type: "search", placeholder: "@name or name.epix", autocapitalize: "none",
      autocomplete: "off", spellcheck: false, enterKeyHint: "search"
    });
    field.setAttribute("aria-label", "Find a reader by xID");
    const find = button("Look up", () => search(field.value));
    const hint = element("small");
    hint.setAttribute("role", "status");
    const options = element("div");
    controls.append(field, find);
    list.append(chosen, controls, hint, options);
    let request = 0;
    const boxes = new Map();

    function remove(author) {
      members.delete(author);
      const box = boxes.get(author);
      if (box) box.checked = false;
      renderMembers();
      list.dispatchEvent(new Event("change", { bubbles: true }));
      field.focus();
    }

    function renderMembers() {
      chosen.replaceChildren();
      for (const author of members) {
        const row = element("div", "choice");
        const action = button("Remove", () => remove(author), "plain");
        action.setAttribute("aria-label", "Remove signer " + author);
        row.append(details(author, contacts.get(author)), action);
        chosen.append(row);
      }
    }

    function option(contact) {
      const { author } = contact;
      contacts.set(author, contact);
      const row = element("label", "choice");
      const box = Object.assign(element("input"), { type: "checkbox", value: author, checked: members.has(author) });
      boxes.set(author, box);
      box.onchange = () => {
        if (box.checked) members.add(author);
        else members.delete(author);
        renderMembers();
      };
      row.append(box, details(author, contact));
      return row;
    }

    function suggest() {
      request++;
      find.disabled = false;
      boxes.clear();
      const matches = suggestions(library, field.value, search);
      hint.textContent = matches.length ? "Known xIDs" : "Look up an xID to see available signing keys.";
      options.className = "actions";
      options.hidden = !matches.length;
      options.replaceChildren(...matches);
    }

    async function search(value) {
      const name = canonical(value);
      const pending = ++request;
      boxes.clear();
      options.replaceChildren();
      options.hidden = true;
      if (!name) {
        hint.textContent = "Enter one xID, such as @alice or alice.epix.";
        field.focus();
        return;
      }
      field.value = name;
      find.disabled = true;
      hint.textContent = "Checking " + name + "…";
      try {
        const matches = await library.lookupXid(name);
        if (pending !== request) return;
        if (!matches.length) {
          hint.textContent = "No file key is available for " + name + ".";
          return;
        }
        hint.textContent = matches.length === 1 ? "Select this signer to grant access." :
          "This xID has multiple signers. Select each one that should have access.";
        options.className = "choices";
        options.hidden = false;
        options.replaceChildren(...matches.map(option));
        renderMembers();
      } catch (error) {
        if (pending === request) hint.textContent = error.message || "Could not verify this xID. Try again.";
      } finally {
        if (pending === request) find.disabled = false;
      }
    }

    field.oninput = suggest;
    field.onkeydown = event => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      if (!find.disabled) void search(field.value);
    };
    renderMembers();
    suggest();
    return { list, values: () => [...members] };
  }

  function grantOption(id, label, detail, entries, inherited = false) {
    const row = element("label", "choice");
    // Inherited checkboxes track exceptions. Direct ones track selections.
    const checked = inherited ? !entries.has(id) : entries.has(id);
    const box = Object.assign(element("input"), { type: "checkbox", value: id, checked });
    box.onchange = () => {
      const included = inherited ? !box.checked : box.checked;
      if (included) entries.add(id);
      else entries.delete(id);
    };
    const info = element("span", "grow");
    info.append(element("strong", "", label), element("small", "", detail));
    row.append(box, info);
    return row;
  }

  // An inherited check follows the folder. Only an unchecked grant adds a
  // file exception. Keep separate direct grants intact when moving a file.
  function grants(groups, rule, readerName) {
    const list = element("div", "grants");
    const direct = new Set(rule.groups);
    const skipGroups = new Set(rule.exclude?.groups);
    const skipPeople = new Set(rule.exclude?.people);

    function setFolder(inherited) {
      list.replaceChildren();
      const fromFolder = new Set(inherited?.groups);
      const inheritedRows = element("div", "choices");
      const directRows = element("div", "choices");
      for (const { id, name, members } of groups) {
        const detail = members.map(readerName).join(", ") || "No members";
        if (fromFolder.has(id)) {
          inheritedRows.append(grantOption(id, "Group · " + name, detail, skipGroups, true));
          if (!direct.has(id)) continue;
        }
        directRows.append(grantOption(id, name, detail, direct));
      }
      for (const author of inherited?.people || []) {
        inheritedRows.append(grantOption(author, readerName(author), author, skipPeople, true));
      }
      if (inheritedRows.children.length) {
        const section = element("div", "inherited");
        section.append(element("strong", "", "Inherited from folder"),
          element("small", "", "Uncheck a group or reader for this file only. Other grants still apply."), inheritedRows);
        list.append(section);
      }
      if (directRows.children.length) {
        list.append(element("strong", "", inherited ? "Direct groups" : "Groups"), directRows);
      }
      list.hidden = !list.children.length;
    }

    function values() {
      const result = { groups: [...direct] };
      if (skipGroups.size || skipPeople.size) {
        result.exclude = { groups: [...skipGroups], people: [...skipPeople] };
      }
      return result;
    }
    return { list, setFolder, values };
  }

  return { create, grants };
})();

if (typeof module !== "undefined") module.exports = RecipientPicker;
