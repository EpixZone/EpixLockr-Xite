"use strict";

// Run manually with a writable test directory on a drive with 5 GiB free.
// node --max-old-space-size=96 tests/bulk-zip-large.cjs <test-directory>
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const LockrZip = require("../bulk-zip.js");

test("ZIP64 streams across 4 GiB, preserves the next offset and skips an unavailable peer", async t => {
  assert.ok(process.argv[2], "Supply a directory for the archive test.");
  const dir = fs.mkdtempSync(path.join(process.argv[2], "large-zip-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const output = path.join(dir, "test.zip");
  const fd = fs.openSync(output, "wx");
  let offset = 0;
  global.window = { top: global, self: global };
  Object.defineProperty(global, "navigator", { value: { userActivation: { isActive: true } }, configurable: true });
  global.showSaveFilePicker = async () => ({
    createWritable: async () => ({
      async write(bytes) { offset += fs.writeSync(fd, bytes); },
      async close() { fs.closeSync(fd); },
      async abort() { fs.closeSync(fd); }
    })
  });
  const big = 2 ** 32 + 117;
  const entries = [
    { name: "Photo.jpg", size: 17 },
    { name: "Large.bin", size: big },
    { name: "Offline.txt", size: 100 },
    { name: "Photo.jpg", size: 3 }
  ];
  let bytesRead = 0;
  const lockr = {
    catalog: { files: entries },
    details: entry => entry,
    openReader(entry) {
      const stop = new AbortController();
      let previous = 0;
      return {
        size: entry.size, signal: stop.signal, close: () => stop.abort(),
        async read(start, end) {
          if (entry.name === "Offline.txt") throw new Error("Unavailable");
          assert.equal(start, previous);
          assert.ok(end <= entry.size && end - start <= 1048576);
          bytesRead += end - start;
          previous = end;
          return new Uint8Array(end - start).fill(entry.size & 255);
        }
      };
    }
  };
  const result = await LockrZip.save({ entries, lockr });
  assert.equal(result.count, 3);
  assert.equal(result.bytes, big + 20);
  assert.equal(bytesRead, result.bytes);
  assert.deepEqual(result.skipped.map(x => x.name), ["Offline.txt"]);
  assert.ok(offset > big && offset < big + 1024);
  const verify = spawnSync("python3", ["-c", `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'r') as z:
    assert z.namelist() == ['Photo.jpg', 'Large.bin', 'Photo (2).jpg']
    assert z.getinfo('Large.bin').file_size == (1 << 32) + 117
    assert z.getinfo('Photo (2).jpg').header_offset > (1 << 32)
    assert z.read('Photo.jpg') == bytes([17]) * 17
    assert z.read('Photo (2).jpg') == bytes([3]) * 3
    assert z.testzip() is None
`, output], { encoding: "utf8" });
  assert.equal(verify.status, 0, verify.stderr);
});
