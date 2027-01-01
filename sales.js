"use strict";

// Amounts cross the wrapper as base-unit strings. Never round wallet input
// through Number or accept a silently truncated fractional amount.
const LockrSales = (() => {
  const maximum = (1n << 128n) - 1n;
  const account = /^0x[\da-f]{40}$/;
  const zero = "0x" + "0".repeat(40);
  const digest = /^[\da-f]{64}$/;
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

  // Check one local ledger per destructive edit, including Explorer batches.
  // Only an affected seller needs a chain lookup. A manager cannot request
  // purchaseInfo on behalf of a different Xite.
  async function guardChanges(lockr, entries, next) {
    if (entries === next) return;
    const retained = new Map(next.map(file => [file.id, file.sha512]));
    const retired = entries.filter(file => file.envelope && file.sha512 && retained.get(file.id) !== file.sha512);
    if (!retired.length) return;
    const raw = await lockr.cmd("fileGet", { inner_path: "data/purchases/ledger.json", required: false,
      max_bytes: 64 * 1024 * 1024 });
    check(typeof raw === "string" && raw.length > 0, "Refresh the sales directory before removing a file.");
    const ledger = JSON.parse(raw);
    check(ledger && typeof ledger === "object" && !Array.isArray(ledger));
    for (const file of retired) {
      if (!Object.hasOwn(ledger, file.id)) continue;
      check(!lockr.site.managedLockr, "This file has a sale. Open the personal Lockr directly to close the sale and make this change.");
      const sale = await lockr.saleInfo(file);
      const listing = ledger[file.id];
      check(sale && sale.id === listing.offer?.id && sale.closed, "Close the sale before removing or replacing this file.");
      check(listing.next === sale.count, "Wait for delivery to all buyers before removing or replacing this file.");
    }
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
