"use strict";

const {test} = require("node:test");
const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const {readFileSync} = require("node:fs");
const path = require("node:path");

const template = require("../content.json");
const release = require("../scripts/starter/content.json");

test("only the viewer and its PDF.js dependencies are exported by the signed starter", () => {
  const files = ["pdf-viewer.js", "vendor/pdf.js", "vendor/pdf-worker.js"];
  assert.deepEqual(template.shared_assets, files);
  assert.deepEqual(release.shared_assets, files);
  for (const file of files) {
    const bytes = readFileSync(path.join(__dirname, "..", file));
    assert.equal(createHash("sha512").update(bytes).digest("hex").slice(0, 64), release.files[file].sha512);
    assert.equal(release.files[file].size, bytes.length);
  }
});
