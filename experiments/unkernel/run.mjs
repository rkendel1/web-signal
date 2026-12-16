/**
 * Unkernel feasibility experiment: boot Linux-on-WebAssembly (Debian, aarch64 user code emulated in wasm), provision
 * Node into it WITHOUT guest networking (the official linux-arm64 tarball, piped in on stdin), and run Signal's exact
 * classification workload there. Compare with the same bundle on the host.
 *
 *   node experiments/unkernel/run.mjs <unkernel-package-dir> <workload.mjs> <node-linux-arm64.tar.gz> <eval/test.json> [out.json]
 *
 * The guest has no network device: nothing it runs can send anything anywhere.
 */
import { execFileSync } from "node:child_process";
import { cpus } from "node:os";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [pkgDir, workload, nodeTarball, input, out] = process.argv.slice(2);
const { createKernel, fetchDistro } = await import(pathToFileURL(join(pkgDir, "dist", "node.mjs")).href);
const rss = () => Math.round(process.memoryUsage().rss / 1048576);
const since = (t) => Math.round(performance.now() - t);
const r = { date: new Date().toISOString(), unkernel: JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")).version, host: { node: process.version, cpus: cpus().length, cpu: cpus()[0]?.model } };

// Host baseline: the same bundle, the same input, three runs.
const host = [0, 1, 2].map(() => JSON.parse(execFileSync(process.execPath, [workload], { input: readFileSync(input) }).toString()));
r.hostBaseline = { coldMs: host.map((x) => x.coldMs), warmMicrosPerItem: host.map((x) => x.warmMicrosPerItem) };

let t = performance.now();
const distro = await fetchDistro("debian");
r.distroFetchMs = since(t); // a cached image is reused; first fetch downloads ~78 MB
r.rssBeforeBootMB = rss();
t = performance.now();
const vm = await createKernel({ distro, memoryMiB: 1536, cpus: 1 });
r.bootMs = since(t);
r.rssAfterBootMB = rss();
const sh = (cmd, opts = {}) => vm.exec("sh", ["-c", cmd], { user: "root", ...opts });

t = performance.now();
const unpack = await sh("mkdir -p /opt/node && tar -xzf - -C /opt/node --strip-components=1 && /opt/node/bin/node -e 'console.log(process.arch, process.version)'", { input: readFileSync(nodeTarball) });
r.provisionNodeMs = since(t);
r.guestNode = String(unpack.stdout).trim();
r.provisionStderr = String(unpack.stderr).trim().slice(0, 300);
if (unpack.exitCode !== 0) throw new Error(`provisioning failed: ${r.provisionStderr}`);

t = performance.now();
const hello = await sh("/opt/node/bin/node -e 0");
r.guestNodeStartMs = since(t);
r.guestNodeStartExit = hello.exitCode;

await sh("cat > /tmp/workload.mjs", { input: readFileSync(workload) });
r.guestRuns = [];
for (let i = 0; i < 3; i++) {
  t = performance.now();
  const g = await sh("/opt/node/bin/node /tmp/workload.mjs", { input: readFileSync(input) });
  const wall = since(t);
  const parsed = JSON.parse(String(g.stdout));
  r.guestRuns.push({ wallMs: wall, coldMs: parsed.coldMs, warmMicrosPerItem: parsed.warmMicrosPerItem });
  if (i === 0) r.sameDecisionsAsHost = JSON.stringify(parsed.decisions) === JSON.stringify(host[0].decisions);
}
// One comment, end to end through exec: the cost of calling into the guest per comment.
const one = Buffer.from(JSON.stringify({ threads: [{ id: "x", platform: "youtube", title: "t", body: "", items: [{ id: "x1", text: "Great video! 🔥" }] }] }));
r.singleItemExecMs = [];
for (let i = 0; i < 3; i++) {
  t = performance.now();
  await sh("/opt/node/bin/node /tmp/workload.mjs", { input: one });
  r.singleItemExecMs.push(since(t));
}
r.rssPeakMB = rss();
console.log(JSON.stringify(r, null, 2));
if (out) writeFileSync(out, JSON.stringify(r, null, 2));
process.exit(0);
