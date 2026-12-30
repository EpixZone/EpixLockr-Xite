"use strict";

// Keep the publisher and the browser on the same encoding and verification
// rules. The private decision batch arrives on stdin and never goes to disk.
const { randomBytes } = require("node:crypto");
const { readFileSync } = require("node:fs");
const Registry = require("../vendor/RemovalRegistry.js");

const policyId = "epix-xite-removal-v1";
const addressKey = address => Registry.targetKey(policyId, "address", address);

function check(ok, message = "Invalid removal snapshot or checkpoint") {
  if (!ok) throw new Error(message);
}

function restore(registry, prior) {
  const { config, snapshot } = prior;
  check(config && Object.keys(config).length === 3 && config.snapshot === "removals.json" &&
    config.policyId === policyId && registry.accept(snapshot, { trustedCheckpoint: config.checkpoint }).ok);
  check(registry.records.every(row => row.subjectKind === "address" && row.action === "remove"));
}

function publish({ authority, prior, addresses, decisions }) {
  const registry = new Registry({ policyId, authority });
  if (prior !== null) restore(registry, prior);
  const blocked = new Set(registry.records.map(row => row.removedKey));
  const keys = addresses.map(addressKey);
  check(!keys.some(key => blocked.has(key)), "Cannot list a previously removed Lockr");

  // The Python reader checks the exact field set and bounded removal reasons.
  // Keep old records immutable, including when the input mixes keys and addresses.
  const records = [...registry.records];
  for (const decision of decisions) {
    const removedKey = decision.removedKey ?? addressKey(decision.address);
    check(!blocked.has(removedKey), "Duplicate or previously removed target");
    blocked.add(removedKey);
    records.push({
      removedKey, policyId, subjectKind: "address", authority, action: "remove",
      reasonCode: decision.reasonCode, revision: 1, decisionId: "R-" + randomBytes(12).toString("hex")
    });
  }
  let snapshot = prior?.snapshot;
  if (!snapshot || decisions.length) {
    const previous = registry.checkpoint;
    snapshot = Registry.buildSnapshot({
      authority, policyId, records, sequence: (previous?.sequence ?? 0) + 1,
      issuedAt: Math.floor(Date.now() / 1000), expiresAt: previous?.expiresAt ?? 0
    });
    check(registry.accept(snapshot, { trustedCheckpoint: snapshot.checkpoint }).ok);
  }
  const config = { policyId, snapshot: "removals.json", checkpoint: snapshot.checkpoint };
  return { snapshot, config, active: keys.map(key => !blocked.has(key)) };
}

try {
  const request = JSON.parse(readFileSync(0, "utf8"));
  process.stdout.write(JSON.stringify(publish(request)));
} catch (error) {
  // Avoid reflecting JSON or input paths in release logs.
  const safe = ["Cannot list a previously removed Lockr", "Duplicate or previously removed target"];
  process.stderr.write(safe.includes(error.message) ? error.message : "Invalid removal snapshot or checkpoint");
  process.exitCode = 1;
}
