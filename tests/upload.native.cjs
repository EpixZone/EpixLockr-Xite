"use strict";

// Run through scale.native.py --uploads. Simulate publication offline while
// exercising the actual owner, upload, signing and range commands on disk.
const {spawn} = require("node:child_process");
const {createInterface} = require("node:readline");
const {once} = require("node:events");
const assert = require("node:assert/strict");
const {Library} = require("../library.js");
const objects = require("../object-store.js");
const cipher = require("../vendor/crypto.js");
const {id} = require("../access.js");
const makeThumbnail = require("./thumbnail-fixture.cjs");

const step = 1024 * 1024;
const blocks = process.env.LOCKR_LARGE_TEST ? 256 : 2;
const seed = cipher.newSeed();
const folder = {id:id(), parent:null, name:"Movies"};
const hidden = {id:id(), parent:null, name:"Private", people:[], groups:[]};
const file = {
  name:"test.mp4", size:blocks * step + 37, type:"video/mp4",
  slice(start,end) {
    assert.ok(end - start <= step);
    return new Blob([Buffer.alloc(Math.min(this.size,end) - start, (start / step) % 251)]);
  }
};
const identity = {
  async read(cmd, address, site) {
    return {profiles:[{own:true, author:site.auth_address, xid:{status:"verified",name:site.xid_directory}}],
      public_messages:[],truncated:false};
  }
};

async function start(address) {
  const child = spawn(process.platform === "win32" ? String.raw`.\upload_native.exe` : "./upload_native",
    address ? [address] : [], {stdio:["pipe","pipe","inherit"]});
  const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
  async function receive() {
    for (;;) {
      const reply = await lines.next();
      assert.ok(!reply.done,"Node stopped");
      if (reply.value.startsWith("reply:")) return JSON.parse(reply.value.slice(6));
    }
  }
  const hello = await receive();
  if (address) assert.equal(hello.address,address);
  let pending = Promise.resolve();
  const sent = [], reads = [];
  function command(name, params = {}) {
    if (name === "sitePublish") return Promise.resolve("ok");
    if (name === "fileUpload" && params.action === "append") sent.push(params.offset);
    if (name === "fileReadRange") reads.push(params.offset);
    const run = pending.then(async () => {
      child.stdin.write(JSON.stringify([name,params]) + "\n");
      const reply = await receive();
      if (reply?.error) throw new Error(name + " " + reply.error);
      return reply;
    });
    pending = run.catch(() => {});
    return run;
  }
  const library = new Library(command,identity);
  try {
    assert.equal((await command("serverInfo")).file_upload,true);
    await library.refresh();
    assert.ok(library.own && library.usingXid);
    library.seed = seed;
    library.activeAuthor = library.signer;
    return {library, command, sent, reads, async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child,"exit");
      child.stdin.end();
      assert.equal((await exited)[0],0);
    }};
  } catch (err) {
    child.kill();
    throw err;
  }
}

async function run() {
  let node = await start();
  try {
    const address = node.library.address;
    await node.library.save({...node.library.catalog,folders:[folder]});
    const policy = node.library.policy();
    policy.folders.push(hidden);
    await node.library.applyAccess(node.library.previewAccess(policy));
    for (const encrypted of [false,true]) {
      const signal = new AbortController();
      const destination = encrypted ? hidden.id : folder.id;
      const recipients = encrypted ? [] : null;
      const slice = step + (encrypted ? cipher.OVERHEAD : 0);
      await assert.rejects(node.library.upload(file, recipients, count => {
        if (count === 1) signal.abort();
      }, {folder:destination,signal:signal.signal}), {name:"AbortError"});
      assert.deepEqual(node.sent,[0]);
      await node.stop();
      node = await start(address);
      const stages = [];
      await node.library.upload(file,recipients,(_count,_total,phase) => stages.push(phase), {folder:destination});
      assert.equal(stages[0],"checking");
      assert.equal(node.sent.length,blocks);
      assert.equal(node.sent[0],slice);
      const entry = node.library.catalog.files[0];
      const path = objects.path(node.library.publicFolders(),entry);
      const page = JSON.parse(await node.command("fileGet",[objects.pageFor(path),false]));
      const info = page.files_optional[path.split("/").pop()];
      assert.equal(info.size,file.size + (blocks + 1) * (slice - step));
      assert.match(info.b3,/^[a-f0-9]{64}$/);
      assert.equal(info.sha512,entry.sha512);
      const reader = node.library.openReader(entry);
      const offset = blocks * step;
      const end = await reader.read(offset - 1,offset + 2);
      assert.deepEqual(end,Uint8Array.of((blocks-1)%251,blocks%251,blocks%251));
      assert.ok(node.reads.length > 0 && node.reads.every(start => start >= (blocks-1)*slice));
      reader.close();
      assert.equal(node.library.details(entry).thumbnail, undefined);
      await node.library.setThumbnail(entry, makeThumbnail());
      const [published] = node.library.catalog.files;
      const item = node.library.details(published).thumbnail;
      assert.equal(item.size, makeThumbnail().length + (encrypted ? cipher.OVERHEAD : 0));
      assert.equal(!!published.thumbnail, !encrypted);
      node.reads.length = 0;
      assert.deepEqual(await node.library.readThumbnail(published), makeThumbnail());
      assert.deepEqual(node.reads, [0]);
      await node.library.setThumbnail(published, null);
      assert.equal(node.library.details(node.library.catalog.files[0]).thumbnail, undefined);
      console.log(encrypted ? "Encrypted" : "Public",file.size,"bytes with process restart, signed page, tail seek and opt-in thumbnail passed");
      node.sent.length = node.reads.length = 0;
    }
  } finally {
    await node.stop();
  }
}
module.exports = { start };
if (require.main === module) run().catch(error => {console.error(error);process.exitCode=1;});
