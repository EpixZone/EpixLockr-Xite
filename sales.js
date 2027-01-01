"use strict";

// Amounts cross the wrapper as base-unit strings. Never round wallet input
// through Number or accept a silently truncated fractional amount.
const LockrSales = (() => {
  const maximum = (1n << 128n) - 1n;
  const account = /^0x[\da-f]{40}$/;
  const zero = "0x" + "0".repeat(40);
  const digest = /^[\da-f]{64}$/;
  const encoder = new TextEncoder();
  const cipher = typeof FileCrypto !== "undefined" ? FileCrypto : require("./vendor/crypto.js");
  const identity = typeof LockrIdentity === "undefined" ? require("./identity.js") : LockrIdentity;

  function check(ok, message = "Invalid sale details. Reopen the file.") {
    if (!ok) throw new Error(message);
  }

  function validPrice(value) {
    return typeof value === "string" && /^[1-9]\d{0,38}$/.test(value) && BigInt(value) <= maximum;
  }

  function format(price) {
    check(validPrice(price));
    const whole = price.slice(0, -18) || "0";
    const decimal = price.slice(-18).padStart(18, "0");
    let end = decimal.length;
    while (decimal[end - 1] === "0") end--;
    return whole + (end ? "." + decimal.slice(0, end) : "") + " EPIX";
  }

  function wallet(value) {
    return typeof value === "string" && account.test(value) && value !== zero;
  }

  function terms(amount, mode, destination) {
    const parts = /^(\d{1,21})(?:\.(\d{1,18}))?$/.exec(amount.trim());
    check(parts, "Enter an EPIX price with up to 18 decimal places.");
    const price = BigInt(parts[1] + (parts[2] || "").padEnd(18, "0")).toString();
    check(validPrice(price), "Enter a positive price within the supported range.");
    const payout = destination.trim().toLowerCase();
    check(!payout || wallet(payout), "Use a hex payout address or leave it blank for your wallet.");
    check(mode === "single" || mode === "unlimited", "Choose a purchase limit.");
    return { price, single: mode === "single", payout };
  }

  function validate(offer) {
    check(typeof offer?.id === "string" && /^0x[\da-f]{64}$/.test(offer.id) && validPrice(offer.price));
    check(wallet(offer.payout) && wallet(offer.seller) && wallet(offer.contract));
    check(typeof offer.single === "boolean" && typeof offer.closed === "boolean");
    check(Number.isSafeInteger(offer.count) && offer.count >= 0);
  }

  // Private metadata stays hidden at checkout. Verify the public proof
  // against this source now and recompute the exact revision after decryption.
  async function verify(cmd, address, entry, offer) {
    const { subject, proof } = offer;
    check(subject?.source === address && subject.scope === identity.creatorScope && subject.id === entry.id);
    check(typeof subject.revision === "string" && digest.test(subject.revision));
    check(entry.envelope && entry.sha512 === offer.digest, "The file changed. Do not pay for this offer.");
    check(proof?.kind !== "wallet" || proof.account === offer.seller, "The seller wallet differs from the creator.");
    if (offer.paid === true && proof?.kind === "xid") return identity.verifyReceipt(cmd, subject, proof);
    return identity.verifySubject(cmd, subject, proof);
  }

  const refresh = "Refresh the sales directory before removing or replacing a file.";
  const route = id => cipher.sha512(encoder.encode(id));

  const pageLimit = 512 * 1024;

  async function localSales(lockr, path, limit, expected) {
    const raw = await lockr.cmd("fileGet", {
      inner_path: "data/purchases/" + path, required: false, max_bytes: limit
    });
    check(typeof raw === "string" && raw.length > 0 && raw.length <= limit, refresh);
    const bytes = encoder.encode(raw);
    check(bytes.length <= limit, refresh);
    if (expected) check(bytes.length === expected.size && cipher.sha512(bytes) === expected.sha512, refresh);
    let record;
    try { record = JSON.parse(raw); }
    catch (cause) { throw new Error(refresh, { cause }); }
    check(record && typeof record === "object" && !Array.isArray(record), refresh);
    return record;
  }

  // Version 2 lists all leaf prefixes in one directory. They cannot overlap.
  function flatOffers(offers) {
    check(Array.isArray(offers) && offers.every(p => typeof p === "string" && /^[0-9a-f]{1,64}$/.test(p)), refresh);
    offers.sort();
    check(offers.every((p, i) => !i || !p.startsWith(offers[i - 1])), refresh);
    return new Map(offers.map(prefix => [prefix, null]));
  }

  function descriptor(entry) {
    check(Number.isSafeInteger(entry?.size) && entry.size > 0 && entry.size <= pageLimit, refresh);
    check(typeof entry.sha512 === "string" && digest.test(entry.sha512), refresh);
    check(typeof entry.b3 === "string" && digest.test(entry.b3) && Object.keys(entry).length === 3, refresh);
    return entry;
  }

  // A branch adds one hex digit. Never use an untrusted path for fileGet.
  function offerIndex(entries, parent = "") {
    check(entries && typeof entries === "object" && !Array.isArray(entries), refresh);
    const pages = new Map();
    for (const [name, entry] of Object.entries(entries)) {
      const prefix = parent ? /^pages\/o-([0-9a-f]{2,64})\.json$/.exec(name)?.[1] : name;
      check(prefix?.length === parent.length + 1 && prefix.startsWith(parent) && /^[0-9a-f]$/.test(prefix.at(-1)), refresh);
      pages.set(prefix, descriptor(entry));
    }
    check(!parent || pages.size > 0, refresh);
    return pages;
  }

  // Group an edit batch once per level so shared branches are read only once.
  function groupOffers(offers, batch) {
    const pages = new Map();
    const widths = [...new Set(Array.from(offers.keys(), prefix => prefix.length))];
    for (const item of batch) {
      const length = widths.find(size => offers.has(item.key.slice(0, size)));
      if (!length) continue;
      const prefix = item.key.slice(0, length);
      if (!pages.has(prefix)) pages.set(prefix, []);
      pages.get(prefix).push(item);
    }
    return pages;
  }

  function checkPage(rows, prefix) {
    const ids = Object.keys(rows);
    check(ids.length > 0 && ids.length <= 256, refresh);
    for (const id of ids) {
      const listing = rows[id];
      const offer = listing?.offer;
      check(typeof offer?.id === "string" && /^0x[0-9a-f]{64}$/.test(offer.id), refresh);
      check(route(id).startsWith(prefix) && (!offer.subject || offer.subject.id === id), refresh);
      check(Number.isSafeInteger(listing.next) && listing.next >= 0, refresh);
    }
  }

  // A manager cannot request purchaseInfo on behalf of another Xite.
  async function guardOffers(lockr, files, rows) {
    for (const file of files) {
      if (!Object.hasOwn(rows, file.id)) continue;
      check(!lockr.site.managedLockr, "This file has a sale. Open the personal Lockr directly to close the sale and make this change.");
      const sale = await lockr.saleInfo(file);
      const listing = rows[file.id];
      check(sale && sale.id === listing.offer?.id && sale.closed, "Close the sale before removing or replacing this file.");
      check(listing.next === sale.count, "Wait for delivery to all buyers before removing or replacing this file.");
    }
  }

  async function guardPages(lockr, offers, batch) {
    for (const [prefix, items] of groupOffers(offers, batch)) {
      const expected = offers.get(prefix);
      const rows = await localSales(lockr, "pages/o-" + prefix + ".json", pageLimit, expected);
      if (Object.hasOwn(rows, "epix_index")) {
        check(expected && rows.epix_index === 1 && Object.keys(rows).length === 2, refresh);
        await guardPages(lockr, offerIndex(rows.files_optional, prefix), items);
      } else {
        checkPage(rows, prefix);
        await guardOffers(lockr, items.map(item => item.file), rows);
      }
    }
  }

  async function guardChanges(lockr, entries, next) {
    if (entries === next) return;
    const retained = new Map(next.map(file => [file.id, file.sha512]));
    const retired = entries.filter(file => file.envelope && file.sha512 && retained.get(file.id) !== file.sha512);
    if (!retired.length) return;
    const directory = await localSales(lockr, "ledger.json", 8 * 1024 * 1024);
    if (!Object.hasOwn(directory, "version")) {
      // Older personal clones keyed the whole ledger by Lockr item ID.
      check(Object.keys(directory).every(id => /^[0-9a-f]{32}$/.test(id)), refresh);
      return guardOffers(lockr, retired, directory);
    }
    check([2, 3].includes(directory.version) && Object.keys(directory).length === 2, refresh);
    const offers = directory.version === 3 ? offerIndex(directory.offers) : flatOffers(directory.offers);
    if (offers.size) await guardPages(lockr, offers, retired.map(file => ({ file, key: route(file.id) })));
  }

  function purchaseLimit(single) {
    return single ? "One buyer" : "Unlimited buyers";
  }

  const fees = "Your wallet will ask for approval. Network fees apply.";
  const disclosure = "This publishes the creator signature, encrypted file digest and sale terms. The name is encrypted, but someone who guesses it can check their guess against the revision digest.";

  function seller(ui, lockr, entry, details) {
    const { show, input, form, node, group, field, button, copyField, active } = ui;

    async function manage() {
      const offer = await lockr.saleInfo(entry);
      if (!active()) return;
      if (offer) return existing(offer);
      if (!details.creator) return ui.sign(details);
      const creator = await lockr.verifyCreator(entry);
      if (!active()) return;
      const price = Object.assign(input(40), { inputMode: "decimal", placeholder: "0.00" });
      const payout = Object.assign(input(42), { required: false, placeholder: "Connected wallet" });
      const mode = node("select");
      for (const value of ["unlimited", "single"]) {
        mode.append(Object.assign(node("option", purchaseLimit(value === "single")), { value }));
      }
      show("Sell access", node("strong", details.name), node("small", "Verified creator · " + creator),
        form("Review sale", () => review(terms(price.value, mode.value, payout.value)),
          field("Price per buyer in EPIX", price), field("Purchase limit", mode),
          node("small", "One buyer closes the sale after the first payment. Later attempts revert. Existing readers keep access."),
          field("Payout address (optional)", payout)),
        node("small", "Each payment goes directly to the payout address. Buyers get access to this version."));
    }

    function review(chosen) {
      const sign = details.creator.kind === "wallet" ? "Use the wallet that signed the file." : "Keep the signing xID selected.";
      show("Review sale", node("strong", details.name),
        group("key-method", node("strong", format(chosen.price) + " · " + purchaseLimit(chosen.single)),
          node("small", "Payout"), node("code", chosen.payout || "Connected wallet")),
        node("p", disclosure),
        node("p", "Allow EVX to deliver access automatically. Keep EpixNet online. Close the sale before changing the file or revoking readers.", "note"),
        node("small", sign + " " + fees),
        group("actions", button("Create offer", async () => {
          const tx = await lockr.createOffer(entry, chosen);
          if (active()) show("Offer submitted", node("small", "Transaction"), node("code", tx.hash),
            button("View sale", manage, "primary"));
        }, "primary"), button("Back", manage)));
    }

    function existing(offer) {
      const link = Object.assign(input(1024, "epix://" + lockr.address + "/?file=" + entry.id), { readOnly: true });
      const actions = group("actions", button("Refresh sale", manage));
      if (!offer.closed) actions.append(copyField(link, "link", true), button("Close sale", async () => {
        const tx = await lockr.closeOffer(entry, offer);
        if (active()) show("Close submitted", node("code", tx.hash), button("View sale", manage, "primary"));
      }, "danger"));
      show(offer.closed ? "Sale closed" : "Sale open", node("strong", details.name),
        node("p", format(offer.price) + " · " + purchaseLimit(offer.single) + " · Purchases " + offer.count),
        node("small", "Payout"), node("code", offer.payout),
        ...(offer.closed ? [] : [field("Buyer link", link), node("small", "Closing stops new sales. Existing buyers keep access. " + fees)]),
        actions);
    }
    return manage();
  }

  function buyer(ui, lockr, entry) {
    const { node, button, show, group, size, active, opened } = ui;
    const recipient = lockr.directoryKey;
    const current = () => active() && recipient === lockr.directoryKey;
    let submitted;

    async function inspect() {
      const offer = await lockr.saleInfo(entry);
      check(offer, "This file is not shared with this key.");
      if (current()) await display(offer);
    }

    async function display(offer, viewing = current) {
      if (offer.paid && offer.delivery) {
        const details = await lockr.redeem(entry, offer);
        if (viewing()) opened(details);
      } else if (offer.paid || submitted) {
        waitForDelivery(offer);
      } else {
        checkout(offer);
      }
    }

    function checkout(offer) {
      const summary = group("key-method", node("strong", format(offer.price)),
        node("small", purchaseLimit(offer.single) + " · " + size(entry.size) + " encrypted"),
        node("strong", "Verified creator · " + offer.creator), node("small", "Payout"), node("code", offer.payout));
      if (offer.closed) return show("Sale closed", summary, node("small", "No further purchases are available."));
      show("Buy access", summary, node("small", "Encrypted file digest"), node("code", offer.digest),
        node("p", "Buy this version for " + lockr.xid + ". Your wallet address and linked public encryption key will be visible on chain."),
        node("p", "Payment is immediate. Delivery waits for the seller’s node. There is no automatic refund if delivery fails.", "note"),
        node("small", fees),
        button("Buy for " + format(offer.price), async () => {
          submitted = await lockr.buy(entry, offer);
          if (current()) waitForDelivery(offer);
        }, "primary"));
    }

    // Poll only the open dialog. A delayed receipt must never resend a payment.
    function waitForDelivery(initial) {
      const status = node("p", "", "note");
      status.setAttribute("role", "status");
      const describe = offer => {
        status.textContent = offer.paid ? "Paid. Waiting for the seller to deliver access…" : "Waiting for payment confirmation…";
      };
      describe(initial);
      show("Checking access", status, ...(submitted ? [node("small", "Transaction"), node("code", submitted.hash)] : []),
        node("small", "You can reopen this link with the same linked identity. Do not pay again."),
        button("Check again", inspect));
      const running = () => current() && status.isConnected;
      let attempts = 0;
      async function poll() {
        if (!running()) return;
        try {
          const offer = await lockr.saleInfo(entry);
          if (!running()) return;
          check(offer?.id === initial.id, "Sale changed. Reopen the file.");
          if (offer.paid && offer.delivery) return await display(offer, running);
          describe(offer);
        } catch {
          status.textContent = "Waiting for a verified delivery. Check your connection.";
        }
        if (++attempts < 52 && running()) ui.later(poll, attempts < 12 ? 5000 : 15000);
      }
      ui.later(poll, 5000);
    }
    return inspect();
  }

  return { validate, terms, format, verify, guardChanges, seller, buyer };
})();

if (typeof module !== "undefined") module.exports = LockrSales;
