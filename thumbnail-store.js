"use strict";

// Only the small descriptor belongs in a folder page. Each image uses an
// independently signed optional object, including on legacy file layouts.
const ThumbnailStore = (() => {
  const cipher = typeof FileCrypto !== "undefined" ? FileCrypto : require("./vendor/crypto.js");
  const images = typeof Thumbnails !== "undefined" ? Thumbnails : require("./thumbnails.js");
  const objects = typeof ObjectStore !== "undefined" ? ObjectStore : require("./object-store.js");
  const access = typeof Access !== "undefined" ? Access : require("./access.js");
  const limit = 48 * 1024;

  function check(ok) {
    if (!ok) throw new Error("Invalid or incomplete thumbnail.");
  }

  function descriptor(value, encrypted) {
    const extra = encrypted ? cipher.OVERHEAD : 0;
    check(value && typeof value === "object" && Object.keys(value).length === 3);
    const {id, size, sha512} = value;
    check(typeof id === "string" && /^[a-f0-9]{32}$/.test(id));
    check(Number.isSafeInteger(size) && size > extra && size <= limit + extra);
    check(typeof sha512 === "string" && /^[a-f0-9]{64}$/.test(sha512));
    return {id, size, sha512};
  }

  const path = item => objects.path(null, {layout: 4, object: item.id});
  const retired = item => ({id: item.id, count: 1, publicFile: path(item)});

  async function read(cmd, value, envelope, key, active) {
    const item = descriptor(value, !!envelope);
    const inner_path = path(item);
    active();
    await objects.open(cmd, inner_path, item);
    active();
    const raw = await cmd("fileReadRange", {
      inner_path, offset: 0, length: item.size, sha512: item.sha512, mirror: true
    });
    active();
    check(typeof raw === "string" && raw.length === 4 * Math.ceil(item.size / 3));
    const data = Uint8Array.from(atob(raw), char => char.codePointAt(0));
    check(data.length === item.size && cipher.sha512(data) === item.sha512);
    const jpeg = envelope ? cipher.openThumbnail(envelope, key, item.id, data) : data;
    try {
      images.validate(jpeg);
      return jpeg;
    } catch (error) {
      jpeg.fill(0);
      throw error;
    }
  }

  class UnconfirmedThumbnail extends Error {}

  function checkFailure(error) {
    if (error instanceof UnconfirmedThumbnail || error?.name === "AbortError") throw error;
  }

  async function install(transfer, cmd, inner) {
    try {
      return await transfer.finish();
    } catch (error) {
      // The node may have installed the object and lost its reply. Only
      // this session could have created the freshly reserved destination.
      const status = await cmd("fileDelete", [inner]).catch(reason =>
        reason.message === "Delete error: file does not exist" ? "ok" : null);
      if (status !== "ok") {
        throw new UnconfirmedThumbnail("Check the unsigned thumbnail draft before signing.", {cause: error});
      }
      throw error;
    }
  }

  async function stage(library, jpeg, envelope, key) {
    images.validate(jpeg);
    const id = access.id();
    const data = envelope ? cipher.sealThumbnail(envelope, key, id, jpeg) : jpeg;
    const inner = path({id});
    const {cmd, address} = library;
    await objects.prepare(cmd, address, [inner]);
    const transfer = new objects.Transfer(cmd, inner, id, data.length);
    try {
      await transfer.begin("{}");
      await transfer.append(data);
      const sha512 = await install(transfer, cmd, inner);
      return {id, size: data.length, sha512};
    } finally {
      transfer.close();
      await transfer.cancel().catch(() => {});
    }
  }

  return {descriptor, path, retired, read, stage, checkFailure};
})();

if (typeof module !== "undefined") module.exports = ThumbnailStore;
