"use strict";

// EPIX_BROWSER_TEST_TOOLS=/path/to/node_modules node tests/thumbnails.browser.cjs
// All source pixels and video frames are synthesized in this browser.
const assert = require("node:assert/strict");
const path = require("node:path");
const tools = process.env.EPIX_BROWSER_TEST_TOOLS;
const { chromium } = require(tools ? path.join(tools, "playwright") : "playwright");

async function main() {
  const browser = await chromium.launch(process.env.EPIX_CHROMIUM
    ? {executablePath: process.env.EPIX_CHROMIUM} : {});
  try {
    const page = await browser.newPage();
    await page.addScriptTag({path: path.join(__dirname, "../thumbnails.js")});
    await page.addScriptTag({path: path.join(__dirname, "thumbnail-media.js")});
    const {images, noise, videos} = await page.evaluate(async () => ({
      images: await window.images(), noise: await window.noise(), videos: await window.videos()
    }));
    assert.equal(images.leaked, false);
    assert.equal(images.retained && videos.retained, true);
    assert.ok(videos.generated.red > 200 && videos.generated.blue < 50);
    assert.ok(videos.captured.blue > 200 && videos.captured.red < 50);
    assert.deepEqual(images.generated.dimensions, [160, 480]);
    assert.deepEqual(images.captured.dimensions, [160, 480]);
    assert.deepEqual(videos.generated.dimensions, [480, 240]);
    assert.deepEqual(videos.captured.dimensions, [480, 240]);
    for (const item of [images.generated, images.captured, videos.generated, videos.captured, noise]) {
      assert.ok(item.size > 0 && item.size <= 48 * 1024);
      assert.ok(item.dimensions.every(side => side > 0 && side <= 480));
    }
    console.log("Chromium passed image re-encoding, noisy images, video seeking and current-frame capture.");
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
