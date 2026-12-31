"use strict";

const { execFileSync } = require("node:child_process");
const { isAbsolute } = require("node:path");

// Check archives with an independent reader in an isolated interpreter.
module.exports = function verifyZip(archive, checks) {
  const python = process.env.EPIX_TEST_PYTHON || "/usr/bin/python3";
  if (!isAbsolute(python)) throw new Error("Set EPIX_TEST_PYTHON to an absolute Python 3 path.");
  execFileSync(python, ["-I", "-c", checks, archive]);
};
