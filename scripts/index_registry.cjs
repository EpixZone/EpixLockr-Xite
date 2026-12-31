"use strict";

// One-time upgrade from the five-file directory. Extract commitments only
// after checking the entire snapshot against the verified root checkpoint.
const { readFileSync } = require("node:fs");
const Registry = require("../vendor/RemovalRegistry.js");

try {
  const { authority, config, snapshot } = JSON.parse(readFileSync(0, "utf8"));
  const policyId = "epix-xite-removal-v1";
  const registry = new Registry({ policyId, authority });
  if (config?.snapshot !== "removals.json" || config.policyId !== policyId ||
      !registry.accept(snapshot, { trustedCheckpoint: config.checkpoint }).ok ||
      !registry.records.every(row => row.subjectKind === "address" && row.action === "remove")) {
    throw new Error("Unverified legacy removal registry");
  }
  process.stdout.write(JSON.stringify(registry.records.map(row => row.removedKey)));
} catch {
  process.stderr.write("Invalid legacy removal registry.");
  process.exitCode = 1;
}
