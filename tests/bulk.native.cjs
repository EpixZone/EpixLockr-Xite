"use strict";

// Run through scale.native.py --bulk. The transport is local and offline.
// Use native signed folders, uploads, pin state, verified reads and ZIP export.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const verifyZip = require("./zip-verify.cjs");
const { createInterface } = require("node:readline");
const fs = require("node:fs");
const path = require("node:path");
const tools = process.env.EPIX_BROWSER_TEST_TOOLS;
const { chromium } = require(tools ? path.join(tools, "playwright") : "playwright");

async function bridge(node) {
  const stdout = createInterface({ input:node.stdout })[Symbol.asyncIterator]();
  async function receive() {
    for (;;) {
      const { value, done } = await stdout.next();
      assert.ok(!done, "Offline node exited");
      if (value.startsWith("reply:")) return JSON.parse(value.slice(6));
    }
  }
  const { address } = await receive();
  let previous = Promise.resolve();
  async function call(cmd, params = {}) {
    if (cmd === "sitePublish") return "ok";
    if (cmd === "xitePrerequisite") return { address:params.address, status:"ready" };
    if (cmd === "dirList") return [];
    const pending = previous.then(() => {
      node.stdin.write(JSON.stringify([cmd, params]) + "\n");
      return receive();
    });
    previous = pending;
    return pending;
  }
  return { address, call };
}

async function load(page, address, call) {
  const origin = "https://127.0.0.1:42222";
  const content = "https://" + address + ".localhost:42222";
  const frame = content + "/index.html?wrapper_nonce=fixture";
  const wrapper = `<!doctype html><style>iframe{position:fixed;inset:0;width:100%;height:100%;border:none}</style>
    <script>addEventListener("message",async e=>{
      if(e.origin!==${JSON.stringify(content)}||e.data.wrapper_nonce!=="fixture")return;
      const {cmd,params,id}=e.data;
      if(cmd==="innerReady") return e.source.postMessage({cmd:"wrapperOpenedWebsocket"},e.origin);
      if(cmd==="wrapperSetViewport") return;
      const result=await nodeCommand(cmd,params);
      e.source.postMessage({cmd:"response",to:id,result},e.origin);
    })</script><iframe src="${frame}"></iframe>`;
  await page.exposeFunction("nodeCommand",call);
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.fulfill({contentType:"text/html",body:wrapper});
    if (url.origin !== content || !/^\/(vendor\/)?[a-zA-Z0-9.-]+\.(js|html|css|svg)$/.test(url.pathname)) {
      return route.abort();
    }
    return route.fulfill({path:path.join(__dirname, "..",url.pathname)});
  });
  await page.goto(origin);
  return page.frameLocator("iframe");
}

// Native batch operations sign multiple manifests. Allow that work to
// finish without relaxing the timeouts for ordinary UI interactions.
async function waitForSignedBatch(frame) {
  await frame.getByRole("dialog").waitFor({ state:"hidden", timeout:90000 });
}

async function upload(frame, button) {
  await button("New public folder").click();
  await frame.getByLabel("Folder name").fill("Movies");
  await button("Create public folder").click();
  await button("Movies").click();
  const data = [
    ["Original.webm","video/webm","original"],
    ["Small.webm","video/webm","smaller"],
    ["English.vtt","text/vtt","WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nHello\n"]
  ];
  await frame.locator("#library").evaluate((target, data) => {
    const transfer = new DataTransfer();
    for (const [name, type, text] of data) transfer.items.add(new File([text], name, {type}));
    target.dispatchEvent(new DragEvent("drop",{dataTransfer:transfer,bubbles:true,cancelable:true}));
  },data);
  await frame.getByText(/3 files queued/).waitFor();
  await button("Upload public files").click();
  await waitForSignedBatch(frame);
  await button("Original.webm").waitFor();
  assert.equal(await frame.locator(".bulk-box").count(), 3);
}

async function selectTracks(frame, button) {
  await button("Original.webm").click();
  await button("Subtitles and quality").click();
  await button("Add subtitle").click();
  await frame.getByLabel("Subtitle label").fill("English");
  await frame.getByLabel("Language code").fill("en");
  await button("Add quality").click();
  await frame.getByLabel("Quality label").fill("360p");
  await button("Save playback options").click();
  await frame.getByRole("dialog").waitFor({state:"hidden"});
  await button("Refresh").click();
  await button("Original.webm").click();
  await button("Subtitles and quality").click();
  assert.equal(await frame.getByLabel("Quality label").inputValue(),"360p");
  assert.equal(await frame.getByLabel("Language code").inputValue(),"en");
  await button("Close").click();
}

async function manage(page, frame, button, call) {
  const all = frame.getByLabel("Select files on this page");
  for (const choice of ["Pin","Unpin"]) {
    await all.check();
    await button(choice).click();
    await button(choice + " selected files").click();
    await frame.getByRole("dialog").waitFor({state:"hidden"});
    for (const name of ["Small.webm","Original.webm"]) {
      const info = await call("optionalFileInfo", {inner_path:"data/public/Movies/" + name});
      assert.equal(!!info.is_pinned,choice==="Pin");
    }
  }
  await page.setViewportSize({width:390,height:850});
  await frame.getByLabel("Select Original.webm").check();
  await frame.getByLabel("Select English.vtt").check();
  assert.ok(await frame.locator("body").evaluate(el=>el.scrollWidth<=el.clientWidth));
  await button("Download ZIP").click();
  const download = page.waitForEvent("download");
  await button("Download selected as ZIP").click();
  const saved = await download;
  assert.equal(await saved.failure(),null);
  const archive = await saved.path();
  verifyZip(archive, [
    "import sys,zipfile","with zipfile.ZipFile(sys.argv[1]) as z:",
    " assert sorted(z.namelist()) == ['English.vtt','Original.webm']",
    " assert z.read('Original.webm')==b'original' and b'Hello' in z.read('English.vtt')",
    " assert z.testzip() is None"
  ].join("\n"));
}

// Moving every file out of a folder retires its index. Check child signatures
// and the linked tracks again after a reload from the new signed directory.
async function moveFolderContents(page, frame, button) {
  await page.setViewportSize({ width:1280, height:850 });
  await frame.getByRole("dialog").waitFor({ state:"hidden" });
  await button("New public folder").click();
  await frame.getByLabel("Folder name").fill("Archive");
  await button("Create public folder").click();
  const target = frame.locator(".folder-row").filter({ hasText:"Archive" });
  await target.waitFor();
  await frame.getByLabel("Select files on this page").check();
  await frame.locator(".folder-file").filter({ hasText:"Original.webm" }).dragTo(target);
  await button("Move selected files").waitFor();
  const chosen = frame.getByLabel("Public destination").locator("option:checked");
  assert.match(await chosen.innerText(), /Archive/);
  await button("Move selected files").click();
  await waitForSignedBatch(frame);
  assert.equal(await frame.locator(".bulk-box").count(), 3);
  await button("Refresh").click();
  await button("Original.webm").click();
  await button("Subtitles and quality").click();
  assert.equal(await frame.getByLabel("Quality label").inputValue(), "360p");
  assert.equal(await frame.getByLabel("Language code").inputValue(), "en");
}

async function main() {
  const child = spawn(path.resolve(process.platform==="win32"?"upload_native.exe":"upload_native"),[],
    {stdio:["pipe","pipe","inherit"]});
  const browser = await chromium.launch();
  const page = await browser.newPage({acceptDownloads:true, viewport:{width:1280,height:840}});
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  try {
    const {address, call} = await bridge(child);
    const frame = await load(page,address,call);
    const button = name => frame.getByRole("button",{name,exact:true});
    await upload(frame,button);
    await selectTracks(frame,button);
    await manage(page,frame,button,call);
    await moveFolderContents(page,frame,button);
    assert.deepEqual(errors,[]);
    console.log("Chromium and EpixNet passed batch drop, signed quality and captions, pin, unpin, mobile ZIP selection and drag to subfolder.");
  } catch (error) {
    console.error(errors,await page.frameLocator("iframe").locator("body").innerText({timeout:1000}).catch(()=>""));
    throw error;
  } finally {
    child.stdin.end();
    await browser.close();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
