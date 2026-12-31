"use strict";

const Thumbnails = (() => {
  const maxBytes = 48 * 1024;
  const maxSide = 480;
  const word = (bytes, at) => bytes[at] * 256 + bytes[at + 1];

  function check(ok) {
    if (!ok) throw new Error("Invalid JPEG thumbnail.");
  }

  // JPEG scan data escapes literal FF bytes and may include restart markers.
  // Stop at the next real marker, including another scan in a progressive JPEG.
  function scanEnd(bytes, start) {
    let pos = bytes.indexOf(255, start);
    while (pos !== -1) {
      const code = bytes[pos + 1];
      if (code !== 0 && (code < 0xd0 || code > 0xd7)) break;
      pos = bytes.indexOf(255, pos + 2);
    }
    check(pos > start);
    return pos;
  }

  function frame(bytes, at, size) {
    const height = word(bytes, at + 5);
    const width = word(bytes, at + 7);
    const count = bytes[at + 9];
    check(width > 0 && width <= maxSide && height > 0 && height <= maxSide);
    check(bytes[at + 4] === 8 && (count === 1 || count === 3) && size === 8 + count * 3);
    return count;
  }

  function segmentEnd(bytes, at, state) {
    const marker = bytes[at + 1];
    const size = word(bytes, at + 2);
    const end = at + 2 + size;
    check(bytes[at] === 255 && size > 2 && end <= bytes.length - 2);
    if (marker === 0xc0 || marker === 0xc2) {
      check(!state.channels);
      state.channels = frame(bytes, at, size);
    } else if (marker === 0xda) {
      const count = bytes[at + 4];
      check(count > 0 && count <= state.channels && size === 6 + count * 2);
      state.scanned = true;
      return scanEnd(bytes, end);
    } else {
      // Quantization and Huffman tables, restart interval, or metadata.
      check(marker === 0xdb || marker === 0xc4 || marker === 0xdd || metadata(marker));
    }
    return end;
  }

  function metadata(marker) {
    return (marker >= 0xe0 && marker <= 0xef) || marker === 0xfe;
  }

  // Only a fresh canvas encoding may be normalized. Never repair or change
  // bytes from storage before deciding whether to display them.
  function jpeg(bytes, strip) {
    check(bytes instanceof Uint8Array && bytes.length <= maxBytes);
    check(word(bytes, 0) === 0xffd8 && word(bytes, bytes.length - 2) === 0xffd9);
    const state = {channels: 0, scanned: false};
    let at = 2, written = 2;
    while (at < bytes.length - 2) {
      const end = segmentEnd(bytes, at, state);
      if (metadata(bytes[at + 1])) {
        check(strip);
      } else if (strip) {
        bytes.copyWithin(written, at, end);
        written += end - at;
      }
      at = end;
    }
    check(state.scanned && at === bytes.length - 2);
    if (!strip) return bytes;
    bytes.set([255, 217], written);
    return bytes.slice(0, written + 2);
  }

  function validate(bytes) {
    jpeg(bytes, false);
    return true;
  }

  const jpegType = "image/jpeg";
  const formats = new Map([
    ["png", "image/png"], ["jpg", jpegType], ["jpeg", jpegType], ["webp", "image/webp"],
    ["gif", "image/gif"], ["avif", "image/avif"], ["mp4", "video/mp4"],
    ["webm", "video/webm"], ["ogv", "video/ogg"], ["mov", "video/quicktime"]
  ]);
  const allowed = new Set(formats.values());

  // Eligibility alone never opens a file or starts a decoder.
  function format(file) {
    if (!file || file.size === 0) return null;
    const type = typeof file.type === "string" ? file.type.toLowerCase().split(";", 1)[0].trim() : "";
    const name = typeof file.name === "string" ? file.name.toLowerCase() : "";
    const suffix = name.slice(name.lastIndexOf(".") + 1);
    const inferred = name.includes(".") && formats.get(suffix);
    if (!type || type === "application/octet-stream") return inferred;
    return allowed.has(type) && (!name.includes(".") || inferred === type) ? type : null;
  }

  const supports = file => Boolean(format(file));

  function wait(signal, start) {
    signal.throwIfAborted();
    const {promise, resolve, reject} = Promise.withResolvers();
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, {once: true});
    try {
      start(resolve, reject);
    } catch (error) {
      reject(error);
    }
    return promise.finally(() => signal.removeEventListener("abort", abort));
  }

  // Only one active native decoder and canvas encoder, even if a caller
  // starts a whole selection at once. A cancelled waiter never skips its
  // predecessor or delays the cancellation notification.
  let previous = Promise.resolve();
  async function schedule(signal, operation) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) abort();
    signal?.addEventListener("abort", abort, {once: true});
    const next = Promise.withResolvers();
    const prior = previous;
    previous = next.promise;
    let timer;
    try {
      await wait(controller.signal, resolve => prior.then(resolve));
      controller.signal.throwIfAborted();
      timer = setTimeout(() => controller.abort(
        new DOMException("Thumbnail generation timed out.", "TimeoutError")
      ), 15000);
      return await operation(controller.signal);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      next.resolve(prior);
    }
  }

  async function ready(media, event, signal, start) {
    try {
      await wait(signal, (resolve, reject) => {
        media[event] = resolve;
        media.onerror = () => reject(new Error("Could not decode the selected file."));
        start();
      });
    } finally {
      media[event] = media.onerror = null;
    }
  }

  async function seek(video, source, signal) {
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";
    await ready(video, "onloadedmetadata", signal, () => { video.src = source; });
    // Locally recorded WebM streams can have no duration. Use their first
    // frame instead of scanning a potentially very large file for the end.
    if (Number.isFinite(video.duration) && video.duration > 0) {
      const time = Math.min(video.duration / 10, 10);
      await ready(video, "onseeked", signal, () => { video.currentTime = time; });
    }
    if (video.readyState < 2) {
      await ready(video, "onloadeddata", signal, () => { video.preload = "auto"; });
    }
  }

  function draw(source, width, height, limit) {
    const scale = Math.min(1, limit / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext("2d", {alpha: false});
    if (!context) throw new Error("Canvas is unavailable.");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingQuality = "high";
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  function snapshot(media) {
    if (media instanceof HTMLImageElement && media.complete && media.naturalWidth && media.naturalHeight) {
      return draw(media, media.naturalWidth, media.naturalHeight, maxSide);
    }
    if (media instanceof HTMLVideoElement && media.readyState >= 2 && media.videoWidth && media.videoHeight) {
      return draw(media, media.videoWidth, media.videoHeight, maxSide);
    }
    throw new Error("Load an image or video frame before capturing a thumbnail.");
  }

  async function encode(canvas, quality, signal) {
    const blob = await wait(signal, resolve => canvas.toBlob(resolve, jpegType, quality));
    if (blob?.type !== jpegType) throw new Error("JPEG encoding is unavailable.");
    if (blob.size > maxBytes) return null;
    const buffer = await wait(signal, (resolve, reject) => blob.arrayBuffer().then(resolve, reject));
    signal.throwIfAborted();
    return jpeg(new Uint8Array(buffer), true);
  }

  async function render(media, signal) {
    signal.throwIfAborted();
    // Freeze a single frame. Retrying with a smaller canvas must not select
    // a different instant from a playing video.
    const original = snapshot(media);
    try {
      for (const [side, quality] of [[maxSide, 0.82], [maxSide, 0.64], [320, 0.64], [240, 0.55]]) {
        const canvas = side === maxSide ? original : draw(original, original.width, original.height, side);
        try {
          const bytes = await encode(canvas, quality, signal);
          if (bytes) return bytes;
        } finally {
          if (canvas !== original) canvas.width = canvas.height = 0;
        }
      }
      throw new Error("The thumbnail could not fit in 48 KiB.");
    } finally {
      original.width = original.height = 0;
    }
  }

  async function decode(file, type, signal) {
    const video = type.startsWith("video/");
    const media = document.createElement(video ? "video" : "img");
    const source = URL.createObjectURL(file.slice(0, file.size, type));
    try {
      if (video) await seek(media, source, signal);
      else await ready(media, "onload", signal, () => { media.src = source; });
      return await render(media, signal);
    } finally {
      URL.revokeObjectURL(source);
      media.removeAttribute("src");
      if (video) media.load();
    }
  }

  async function generate(file, signal) {
    const type = format(file);
    if (!type || !(file instanceof Blob)) throw new Error("Unsupported thumbnail source.");
    return schedule(signal, active => decode(file, type, active));
  }

  // Capturing a preview borrows its frame without seeking, pausing, or
  // releasing its URL. Only the preview owns that media element.
  const capture = (element, signal) => schedule(signal, active => render(element, active));

  return {supports, generate, capture, validate};
})();

if (typeof module !== "undefined") module.exports = Thumbnails;
