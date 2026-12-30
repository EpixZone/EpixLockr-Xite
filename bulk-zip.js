"use strict";

// A sequential ZIP writer. Only the central directory and the current
// verified range are retained. No decrypted file is staged on the node.
const LockrZip = (() => {
  const step = 1024 * 1024;
  const max32 = 0xffffffff;
  const max16 = 0xffff;
  const encoder = new TextEncoder();
  const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
    return value;
  });

  function checksum(crc, bytes) {
    for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 255];
    return crc;
  }

  function basename(input) {
    // Export a flat list. Avoid path traversal, hidden names, device names,
    // control characters and collisions on case-insensitive file systems.
    let name = input.normalize("NFC").replace(/[\\/:*?"<>|\p{Cc}\p{Cf}\p{Cs}]/gu, "_").trim();
    while (name.startsWith(".")) name = name.slice(1).trimStart();
    while (name.endsWith(".")) name = name.slice(0, -1).trimEnd();
    if (/^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])$/iu.test(name.split(".")[0].trim())) name = "_" + name;
    return name || "file";
  }

  function fit(text, limit) {
    if (encoder.encode(text).length <= limit) return text;
    let result = "";
    for (const character of text) {
      limit -= encoder.encode(character).length;
      if (limit < 0) break;
      result += character;
    }
    return result;
  }

  function uniqueName(names, name) {
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : "";
    const stem = fit(name.slice(0, name.length - ext.length), 235 - encoder.encode(ext).length).trimEnd();
    const key = (stem + ext).toLowerCase();
    let number = names.get(key) || 1;
    let candidate = stem + ext;
    while (names.has(candidate.toLowerCase())) candidate = stem + " (" + (++number) + ")" + ext;
    names.set(key, number);
    names.set(candidate.toLowerCase(), 1);
    return encoder.encode(candidate);
  }

  function addZip64(data, at, values) {
    data.setUint16(at, 1, true); // ZIP64 extended information
    data.setUint16(at + 2, values.length * 8, true);
    values.forEach((value, i) => data.setBigUint64(at + 4 + i * 8, BigInt(value), true));
  }

  // UTF-8 names, stored payloads and a trailing CRC descriptor allow one
  // pass even when a browser download cannot seek back to patch a header.
  function header({ name, size, offset, crc }, central) {
    const large = size >= max32;
    const distant = central && offset >= max32;
    const values = large ? [size, size] : [];
    if (distant) values.push(offset);
    const extra = values.length ? 4 + 8 * values.length : 0;
    const fixed = central ? 46 : 30;
    const data = new DataView(new ArrayBuffer(fixed + name.length + extra));
    const version = large || offset >= max32 ? 45 : 20;
    const start = central ? 6 : 4;
    data.setUint32(0, central ? 0x02014b50 : 0x04034b50, true);
    if (central) data.setUint16(4, version, true);
    data.setUint16(start, version, true);
    data.setUint16(start + 2, 0x0808, true);
    data.setUint16(start + 8, 0x21, true); // Minimum DOS date, no local clock.
    data.setUint32(start + 10, central ? crc : 0, true);
    const length = central || large ? Math.min(max32, size) : 0;
    data.setUint32(start + 14, length, true);
    data.setUint32(start + 18, length, true);
    data.setUint16(start + 22, name.length, true);
    data.setUint16(start + 24, extra, true);
    if (central) data.setUint32(42, Math.min(max32, offset), true);
    const bytes = new Uint8Array(data.buffer);
    bytes.set(name, fixed);
    if (extra) addZip64(data, fixed + name.length, values);
    return bytes;
  }

  function descriptor({ size, crc }) {
    const large = size >= max32;
    const data = new DataView(new ArrayBuffer(large ? 24 : 16));
    data.setUint32(0, 0x08074b50, true);
    data.setUint32(4, crc, true);
    if (large) {
      data.setBigUint64(8, BigInt(size), true);
      data.setBigUint64(16, BigInt(size), true);
    } else {
      data.setUint32(8, size, true);
      data.setUint32(12, size, true);
    }
    return new Uint8Array(data.buffer);
  }

  function trailer(count, start, size) {
    const at = count >= max16 || start >= max32 || size >= max32 ? 76 : 0;
    const data = new DataView(new ArrayBuffer(at + 22));
    if (at) {
      data.setUint32(0, 0x06064b50, true);
      data.setBigUint64(4, 44n, true);
      data.setUint16(12, 45, true);
      data.setUint16(14, 45, true);
      data.setBigUint64(24, BigInt(count), true);
      data.setBigUint64(32, BigInt(count), true);
      data.setBigUint64(40, BigInt(size), true);
      data.setBigUint64(48, BigInt(start), true);
      data.setUint32(56, 0x07064b50, true);
      data.setBigUint64(64, BigInt(start + size), true);
      data.setUint32(72, 1, true);
    }
    data.setUint32(at, 0x06054b50, true);
    data.setUint16(at + 8, Math.min(count, max16), true);
    data.setUint16(at + 10, Math.min(count, max16), true);
    data.setUint32(at + 12, Math.min(size, max32), true);
    data.setUint32(at + 16, Math.min(start, max32), true);
    return new Uint8Array(data.buffer);
  }

  function active(job) {
    job.signal.throwIfAborted();
    const { lockr } = job;
    if (lockr.catalog !== job.catalog || lockr.catalog?.files !== job.files ||
        (job.includeDecrypted && (lockr.activeAuthor !== job.author || lockr.seed !== job.seed))) {
      throw new Error("The Lockr changed. Select the files again.");
    }
  }

  async function read(job, reader, offset) {
    active(job);
    const end = Math.min(offset + step, reader.size);
    const bytes = await reader.read(offset, end);
    active(job);
    reader.signal.throwIfAborted();
    if (!(bytes instanceof Uint8Array) || bytes.length !== end - offset) throw new Error("Incomplete range.");
    // The worker receives a transferred buffer, never unrelated bytes
    // from a larger backing array.
    return bytes.byteLength === bytes.buffer.byteLength ? bytes : new Uint8Array(bytes);
  }

  function report(job) {
    const { bytes } = job.result;
    if (job.total && (bytes === job.total || Date.now() >= job.reportAt)) {
      job.reportAt = Date.now() + 40;
      job.progress(bytes, job.total, "download");
    }
  }

  function skip(job, entry, name, reason) {
    job.total -= entry.size;
    job.result.skipped.push({ id: entry.id, name, reason });
    report(job);
  }

  // Do not commit a local header until we have actually received the
  // first range. A missing file must not turn into an empty ZIP entry.
  async function prepare(job, entry) {
    active(job);
    if (entry.envelope && !job.includeDecrypted) {
      return skip(job, entry, "Encrypted file", "Decrypted export was not selected.");
    }
    let reader, name = entry.envelope ? "Encrypted file" : "File";
    try {
      if (entry.envelope) {
        // A page selection can outrun the background encrypted-name scan.
        await job.lockr.prepareKeys([entry]);
        active(job);
      }
      name = basename(job.lockr.details(entry).name);
      reader = job.lockr.openReader(entry);
      job.signal.addEventListener("abort", reader.close, { once: true });
      if (reader.size !== entry.size) throw new Error("File size changed.");
      const first = await read(job, reader, 0);
      return { reader, first, name };
    } catch (error) {
      if (reader) release(job, reader);
      active(job);
      if (error.name === "AbortError") throw error;
      return skip(job, entry, name, "Unavailable or locked.");
    }
  }

  function release(job, reader) {
    job.signal.removeEventListener("abort", reader.close);
    reader.close();
  }

  async function* payload(job, file, record) {
    let crc = max32;
    let offset = 0;
    while (offset < record.size) {
      let bytes;
      try {
        bytes = offset ? await read(job, file.reader, offset) : file.first;
      } catch (error) {
        active(job);
        if (error.name === "AbortError") throw error;
        throw new Error("ZIP stopped while reading “" + file.name + "”. Retry without this file.", { cause: error });
      }
      file.first = null;
      crc = checksum(crc, bytes);
      offset += bytes.length;
      job.result.bytes += bytes.length;
      yield bytes;
      report(job);
    }
    record.crc = crc ^ max32;
  }

  async function* archive(job) {
    const names = new Map(), index = [];
    let offset = 0;
    for (const [position, entry] of job.entries.entries()) {
      // Even a run of locked files with no pending network requests
      // must leave time for the Cancel button and repainting.
      if (position && position % 64 === 0) await new Promise(resolve => setTimeout(resolve, 0));
      const file = await prepare(job, entry);
      if (!file) continue;
      try {
        const record = { name: uniqueName(names, file.name), size: entry.size, offset };
        const local = header(record, false);
        yield local;
        yield* payload(job, file, record);
        const end = descriptor(record);
        offset += local.length + record.size + end.length;
        index.push(header(record, true));
        job.result.count++;
        yield end;
      } finally {
        release(job, file.reader);
      }
    }
    if (!index.length) return;
    const length = index.reduce((sum, item) => sum + item.length, 0);
    yield* index;
    yield trailer(index.length, offset, length);
  }

  // Batch small headers and directory records to avoid a browser round
  // trip for every filename. Keep full-size payload ranges independent.
  async function* blocks(job) {
    const buffer = new Uint8Array(65536);
    let used = 0;
    for await (const bytes of archive(job)) {
      active(job);
      if (used && used + bytes.length > buffer.length) {
        yield buffer.slice(0, used);
        used = 0;
      }
      if (bytes.length >= buffer.length) yield bytes;
      else {
        buffer.set(bytes, used);
        used += bytes.length;
      }
    }
    if (used) yield buffer.slice(0, used);
  }

  function browserDownload(job, chunks, first) {
    const token = crypto.randomUUID().replaceAll("-", "");
    const frame = document.createElement("iframe");
    frame.hidden = true;
    const { port1: port, port2 } = new MessageChannel();
    return new Promise((resolve, reject) => {
      let cursor = 0, pending = false, ended = false, closed = false;
      let timer = setTimeout(timeout, 15000);
      function finish(error) {
        if (closed) return;
        closed = true;
        clearTimeout(timer);
        job.signal.removeEventListener("abort", abort);
        if (error) {
          port.postMessage("cancel");
          job.controller.abort(error);
        }
        port.close();
        frame.remove();
        if (error) reject(error);
        else resolve();
      }
      function timeout() { finish(new Error("ZIP download timed out. Reopen this Lockr and try again.")); }
      function abort() { finish(job.signal.reason); }
      job.signal.addEventListener("abort", abort, { once: true });
      port.onmessageerror = timeout;
      port.onmessage = async ({ data }) => {
        if (closed) return;
        clearTimeout(timer);
        timer = setTimeout(timeout, 135000);
        try {
          if (data === "ready" && !frame.src) {
            frame.src = new URL(".epix-save/" + token, location.href).href;
            document.body.append(frame);
            return;
          }
          if (ended && data === "done") return finish();
          if (data === "cancel") return finish(new DOMException("Download cancelled.", "AbortError"));
          if (!frame.src || ended || pending || data !== cursor) throw new Error("ZIP download interrupted.");
          pending = true;
          const next = first || await chunks.next();
          first = null;
          active(job);
          if (next.done) {
            ended = true;
            port.postMessage("done");
          } else {
            const bytes = next.value;
            cursor += bytes.length;
            port.postMessage(bytes, [bytes.buffer]);
          }
          pending = false;
        } catch (error) {
          finish(error);
        }
      };
      try {
        navigator.serviceWorker.controller.postMessage({
          channel: "epix-files/zip/1", token, name: job.name
        }, [port2]);
      } catch (error) {
        finish(error);
      }
    });
  }

  async function saveSmall(job, chunks) {
    const parts = [];
    for await (const bytes of chunks) parts.push(bytes);
    active(job);
    if (!parts.length) return;
    const url = URL.createObjectURL(new Blob(parts, { type: "application/zip" }));
    const link = document.createElement("a");
    link.download = job.name;
    link.href = url;
    document.body.append(link);
    try {
      link.click();
    } finally {
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    }
  }

  async function saveToDisk(job, chunks) {
    const file = await globalThis.showSaveFilePicker({ suggestedName: job.name });
    active(job);
    const output = await file.createWritable();
    try {
      for await (const bytes of chunks) await output.write(bytes);
      active(job);
      if (job.result.count) await output.close();
      else await output.abort();
    } catch (error) {
      await output.abort().catch(() => {});
      throw error;
    }
  }

  async function download(job, chunks, controlPage) {
    // An upper bound for both headers, descriptors and the end records.
    if (job.total + job.entries.length * 1024 + 128 <= 16 * step) return saveSmall(job, chunks);
    if (window.top === window.self && globalThis.navigator?.userActivation?.isActive &&
        typeof globalThis.showSaveFilePicker === "function") return saveToDisk(job, chunks);
    await controlPage();
    active(job);
    const first = await chunks.next();
    if (first.done) return;
    active(job);
    return browserDownload(job, chunks, first);
  }

  async function save({ lockr, entries, includeDecrypted = false, signal, controlPage,
    name = "Lockr files.zip", progress = () => {} }) {
    const files = Array.from(entries);
    const total = files.reduce((sum, { size }) => sum + size, 0);
    if (!files.length || files.some(({ size }) => !Number.isSafeInteger(size) || size <= 0) ||
        !Number.isSafeInteger(total + files.length * 1024 + 128)) throw new Error("Invalid ZIP selection.");
    const current = new Set(lockr.catalog.files);
    if (files.some(entry => !current.has(entry))) throw new Error("The selection changed. Select the files again.");
    const controller = new AbortController();
    const job = {
      lockr, catalog: lockr.catalog, files: lockr.catalog?.files, author: lockr.activeAuthor, seed: lockr.seed,
      entries: files, includeDecrypted: includeDecrypted === true,
      controller, signal: controller.signal, total, progress, reportAt: 0, result: { count: 0, skipped: [], bytes: 0 },
      name: fit(basename(name).replace(/\.zip$/i, ""), 235) + ".zip"
    };
    const chunks = blocks(job);
    const stop = () => controller.abort(signal.reason);
    signal?.throwIfAborted();
    signal?.addEventListener("abort", stop, { once: true });
    try {
      await download(job, chunks, controlPage);
      active(job);
      return job.result;
    } finally {
      signal?.removeEventListener("abort", stop);
      controller.abort();
      await chunks.return();
    }
  }

  return { save };
})();

if (typeof module !== "undefined") module.exports = LockrZip;
