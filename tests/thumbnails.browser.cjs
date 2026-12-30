"use strict";

// EPIX_BROWSER_TEST_TOOLS=/path/to/node_modules node tests/thumbnails.browser.cjs
// All source pixels and video frames are synthesized in this browser.
const assert = require("node:assert/strict");
const path = require("node:path");
const tools = process.env.EPIX_BROWSER_TEST_TOOLS;
const { chromium } = require(tools ? path.join(tools, "playwright") : "playwright");

async function exercise() {
  function canvas(width, height) {
    const element = document.createElement("canvas");
    element.width = width;
    element.height = height;
    return element;
  }

  function paint(surface, color) {
    const ctx = surface.getContext("2d");
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, surface.width, surface.height);
  }

  async function inspect(bytes) {
    if (!Thumbnails.validate(bytes)) throw new Error("Rejected generated JPEG.");
    const image = await createImageBitmap(new Blob([bytes], {type: "image/jpeg"}));
    const ctx = canvas(1, 1).getContext("2d");
    ctx.drawImage(image, 0, 0, 1, 1);
    const [red, , blue] = ctx.getImageData(0, 0, 1, 1).data;
    const result = {
      dimensions: [image.width, image.height], size: bytes.length,
      red, blue
    };
    image.close();
    return result;
  }

  async function images() {
    const surface = canvas(240, 720);
    paint(surface, "#ff0000");
    const jpeg = await new Promise(resolve => surface.toBlob(resolve, "image/jpeg"));
    const tag = new TextEncoder().encode("Private test location");
    const header = Uint8Array.of(255, 254, 0, tag.length + 2);
    const file = new File([jpeg.slice(0, 2), header, tag, jpeg.slice(2)], "holiday.jpg");
    const thumb = await Thumbnails.generate(file);
    const preview = new Image();
    const src = URL.createObjectURL(file);
    try {
      preview.src = src;
      await preview.decode();
      const captured = await Thumbnails.capture(preview);
      return {
        generated: await inspect(thumb), captured: await inspect(captured),
        retained: preview.src === src && preview.complete,
        leaked: new TextDecoder().decode(thumb).includes("Private test location")
      };
    } finally {
      URL.revokeObjectURL(src);
    }
  }

  async function noise() {
    const surface = canvas(480, 480);
    const context = surface.getContext("2d");
    const pixels = context.createImageData(480, 480);
    for (let start = 0; start < pixels.data.length; start += 65536) {
      crypto.getRandomValues(pixels.data.subarray(start, start + 65536));
    }
    context.putImageData(pixels, 0, 0);
    const blob = await new Promise(resolve => surface.toBlob(resolve));
    return inspect(await Thumbnails.generate(new File([blob], "noise.png")));
  }

  async function movie() {
    const surface = canvas(720, 360);
    const stream = surface.captureStream(12);
    const chunks = [];
    const recorder = new MediaRecorder(stream, {mimeType: "video/webm;codecs=vp8"});
    recorder.ondataavailable = event => chunks.push(event.data);
    const finished = new Promise(resolve => { recorder.onstop = resolve; });
    try {
      recorder.start();
      for (let index = 0; index < 12; index++) {
        paint(surface, index < 6 ? "#ff0000" : "#0000ff");
        await new Promise(resolve => setTimeout(resolve, 90));
      }
      recorder.stop();
      await finished;
      return new File(chunks, "test.webm", {type: "video/webm"});
    } finally {
      for (const track of stream.getTracks()) track.stop();
    }
  }

  async function videos() {
    const file = await movie();
    const generated = await inspect(await Thumbnails.generate(file));
    const player = document.createElement("video");
    const src = URL.createObjectURL(file);
    try {
      const loaded = new Promise((resolve, reject) => {
        player.onloadedmetadata = resolve;
        player.onerror = () => reject(new Error("Unable to load synthetic video."));
      });
      player.src = src;
      await loaded;
      const sought = new Promise(resolve => { player.onseeked = resolve; });
      player.currentTime = player.duration * 0.8;
      await sought;
      const time = player.currentTime;
      const captured = await inspect(await Thumbnails.capture(player));
      return {generated, captured, retained: player.src === src && player.paused && player.currentTime === time};
    } finally {
      player.removeAttribute("src");
      player.load();
      URL.revokeObjectURL(src);
    }
  }

  return {images: await images(), noise: await noise(), videos: await videos()};
}

async function main() {
  const browser = await chromium.launch(process.env.EPIX_CHROMIUM
    ? {executablePath: process.env.EPIX_CHROMIUM} : {});
  try {
    const page = await browser.newPage();
    await page.addScriptTag({path: path.join(__dirname, "../thumbnails.js")});
    const {images, noise, videos} = await page.evaluate(exercise);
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
