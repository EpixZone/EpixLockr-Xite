"use strict";

// The serving node never needs the directory signing key. Its admin socket
// is only used for local reads.
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { parseArgs } = require("node:util");
const { parseDirectory } = require("../spaces.js");
const { isLockrAddress, sha512 } = require("../vendor/crypto.js");
const policy = require("../index-policy.js");

function ensure(value, message) {
  if (!value) throw new Error(message);
}

function adminPath(node) {
  const direct = path.join(node, "admin.sock");
  const socket = fs.existsSync(direct) ? direct : fs.readFileSync(direct + ".path", "utf8").trim();
  const file = fs.lstatSync(socket);
  ensure(file.isSocket() && file.uid === process.getuid() && !(file.mode & 0o077), "Check the local admin socket.");
  return socket;
}

function request(socket, xite, cmd, params) {
  return new Promise((resolve, reject) => {
    const stream = net.createConnection(socket);
    const failed = () => {
      stream.destroy();
      reject(new Error("Index node unavailable."));
    };
    let reply = "";
    stream.setTimeout(120000, failed).setEncoding("utf8");
    stream.once("error", failed).once("end", failed);
    stream.once("connect", () => stream.write(JSON.stringify({ xite, cmd, params }) + "\n"));
    stream.on("data", chunk => {
      reply += chunk;
      if (reply.length > 8 * 1024 * 1024) return failed();
      if (!reply.endsWith("\n")) return;
      stream.destroy();
      try {
        const data = JSON.parse(reply);
        if (!Object.hasOwn(data, "result") || data.error) return failed();
        resolve(data.result);
      } catch {
        failed();
      }
    });
  });
}

function nodeReader(node, address) {
  const socket = adminPath(node);
  const reads = new Set(["siteInfo", "siteBadFiles", "dirList", "fileRules", "fileGet",
    "manifestGetVerified", "ecdsaVerify", "xidResolveName"]);
  return (command, params = {}) => {
    ensure(reads.has(command), "Only index reads are allowed.");
    if (command === "fileGet" && params.inner_path.endsWith("/content.json")) command = "manifestGetVerified";
    return request(socket, address, command, params);
  };
}

async function scan(read, address) {
  const state = await policy.read(read, address, parseDirectory);
  const missing = await read("siteBadFiles");
  ensure(Array.isArray(missing) && missing.length === 0, "Index is still syncing.");
  return { address, rootSha512: state.rootSha512, removedKeys: policy.communityKeys(state).sort() };
}

// A second complete scan reduces the risk of settling during a partial
// sync. Readers hide qualifying listings without waiting for this worker.
class Publisher {
  async tick(read, address, release) {
    const before = this.candidate;
    this.candidate = undefined;
    const report = await scan(read, address);
    const pending = release.pending(report.rootSha512);
    if (!pending) {
      if (!report.removedKeys.length) return "No changes.";
      this.candidate = JSON.stringify(report);
      if (this.candidate !== before) return "Confirming the vote on the next scan.";
      release.sign(report);
      this.candidate = undefined;
    }
    const expected = release.deliver(report.rootSha512);
    const root = await read("manifestGetVerified", { inner_path: "content.json", max_bytes: 1024 * 1024 });
    ensure(typeof root === "string" && sha512(Buffer.from(root)) === expected, "Waiting for the signed update.");
    return "Verified the new signed directory.";
  }
}

function runScript(script, args, input) {
  const proc = spawnSync("python3", [path.join(__dirname, script), ...args],
    { input, stdio: ["pipe", "ignore", "ignore"], timeout: 300000 });
  ensure(proc.status === 0, script + " failed.");
}

function releases({ server, author, output, node, port, address }) {
  // Use the input root as the pending release ID across retries and restarts.
  const directory = digest => path.join(output, digest);
  return {
    pending: digest => fs.existsSync(path.join(directory(digest), address + ".zip")),
    sign(report) {
      runScript("build_index.py", ["--community-stdin", "--server", server, "--data-dir", author,
        "--output-dir", directory(report.rootSha512)], JSON.stringify(report));
    },
    deliver(digest) {
      const dir = directory(digest);
      const root = fs.readFileSync(path.join(dir, address, "content.json"));
      ensure(root.equals(fs.readFileSync(path.join(author, "data", address, "content.json"))),
        "Pending release does not match the signer.");
      runScript("deliver_index.py", ["--server", server, "--release-dir", dir, "--address", address,
        "--node-dir", node, "--peer-port", port]);
      return sha512(root);
    }
  };
}

function config() {
  const str = { type: "string" };
  const { values } = parseArgs({ options: { "node-dir": str, "data-dir": str, "output-dir": str,
    "peer-port": str, address: str, server: str } });
  const { address, "peer-port": port } = values;
  const server = fs.realpathSync(values.server);
  ensure(fs.statSync(server).isFile(), "Use the path to epix-server.");
  fs.accessSync(server, fs.constants.X_OK);
  ensure(isLockrAddress(address) && /^[1-9]\d{0,4}$/.test(port) && Number(port) <= 65535, "Invalid index or port.");
  const paths = ["node-dir", "data-dir", "output-dir"].map(name => fs.realpathSync(values[name]));
  const project = path.resolve(__dirname, "..");
  for (const dir of paths) {
    ensure(dir !== path.parse(dir).root && fs.statSync(dir).isDirectory() && paths.filter(other =>
      other === dir || dir.startsWith(other + path.sep)).length === 1, "Use separate directories.");
    ensure(dir !== project && !dir.startsWith(project + path.sep), "Keep profiles outside the project.");
  }
  const [node, author, output] = paths;
  for (const dir of [author, output]) {
    const info = fs.statSync(dir);
    ensure(info.uid === process.getuid() && !(info.mode & 0o022), "Use a private profile and release queue.");
  }
  fs.accessSync(path.join(author, "data", address, "content.json"), fs.constants.R_OK);
  ensure(!fs.existsSync(path.join(author, "admin.sock")), "Use a dedicated signing profile.");
  return { node, author, output, address, port, server };
}

async function main() {
  process.umask(0o077);
  const options = config();
  const publisher = new Publisher();
  const release = releases(options);
  for (;;) {
    try {
      const read = nodeReader(options.node, options.address);
      const result = await publisher.tick(read, options.address, release);
      if (result !== "No changes.") console.log(result);
    } catch {
      // Keep peer-controlled strings and user paths out of service logs.
      publisher.candidate = undefined;
      console.error("Index verification or publication failed. Retrying in one minute.");
    }
    await delay(60000);
  }
}

if (require.main === module) main().catch(() => {
  console.error("Check the index address, node port and private profile paths. See README.md.");
  process.exitCode = 1;
});

module.exports = { Publisher, nodeReader, releases, scan };
