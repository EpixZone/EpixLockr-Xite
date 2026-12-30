"use strict";

// EPIX_BROWSER_TEST_TOOLS=/path/to/node_modules node tests/bulk-zip.browser.cjs
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const { createServer } = require("node:http");
const path = require("node:path");
const { hybrid } = require("./lockrs.cjs");
const tools = process.env.EPIX_BROWSER_TEST_TOOLS;
const { chromium } = require(tools ? path.join(tools, "playwright") : "playwright");

const scripts = ["bulk-zip.js", "vendor/crypto.js", "preview.js"];
const server = createServer((request, response) => {
  if (request.url === "/") {
    response.setHeader("Content-Type", "text/html");
    const src = "http://" + hybrid + ".localhost:" + server.address().port + "/inner";
    return response.end('<iframe sandbox="allow-same-origin allow-scripts allow-downloads" src="' + src + '"></iframe>');
  }
  if (request.url === "/inner") {
    response.setHeader("Content-Type", "text/html");
    return response.end(scripts.map(src => '<script src="/' + src + '"></script>').join("") + "<button>Download</button>");
  }
  const file = request.url.substring(1);
  if (scripts.includes(file) || file === "preview-worker.js") {
    response.setHeader("Content-Type", "text/javascript");
    return response.end(readFileSync(path.join(__dirname, "..", file)));
  }
  response.writeHead(404).end();
});

async function run() {
  const browser = await chromium.launch(process.env.EPIX_CHROMIUM ? { executablePath: process.env.EPIX_CHROMIUM } : {});
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const page = await browser.newPage({ acceptDownloads: true });
    await page.goto("http://127.0.0.1:" + server.address().port + "/");
    const frame = page.frames().find(item => item.url().includes(hybrid));
    await frame.evaluate(() => {
      const entries = [
        { name: "Archive.jpg", size: 21 },
        { name: "Offline.bin", size: 31 },
        { name: "Video.bin", size: 17 * 1024 * 1024 + 13 },
        { name: "Archive.jpg", size: 22 }
      ];
      const lockr = {
        catalog: { files: entries },
        details: entry => entry,
        openReader(entry) {
          const stop = new AbortController();
          return {
            signal: stop.signal, size: entry.size, close: () => stop.abort(),
            async read(start, end) {
              if (entry.name === "Offline.bin") throw new Error("Unavailable");
              return new Uint8Array(end - start).fill(entry.size % 256);
            }
          };
        }
      };
      document.querySelector("button").onclick = () => {
        window.saving = LockrZip.save({ lockr, entries, controlPage: FilePreview.controlPage });
      };
    });
    const download = page.waitForEvent("download", { timeout: 22000 });
    await frame.getByRole("button").click();
    const [result, file] = await Promise.all([frame.evaluate(() => window.saving), download]);
    assert.equal(result.count, 3);
    assert.equal(result.skipped[0].name, "Offline.bin");
    assert.equal(file.suggestedFilename(), "Lockr files.zip");
    assert.equal(await file.failure(), null);
    const verify = spawnSync("python3", ["-c", `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'r') as z:
    assert z.namelist() == ['Archive.jpg', 'Video.bin', 'Archive (2).jpg']
    assert z.read('Archive.jpg') == bytes([21]) * 21
    assert z.read('Archive (2).jpg') == bytes([22]) * 22
    assert z.getinfo('Video.bin').file_size == 17 * 1024 * 1024 + 13
    assert z.testzip() is None
`, await file.path()], { encoding: "utf8" });
    assert.equal(verify.status, 0, verify.stderr);
    console.log("Streaming ZIP passed in an isolated Chromium iframe with the real preview worker.");
  } finally {
    server.close();
    await browser.close();
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
