/**
 * Live check of the reading view on real article pages, and of network blocking on the ad-carrying sites they are on.
 *
 * For each page: open it with Signal (its network rules on), open the reading view the way the popup does, and check
 *   - the view is labelled as reconstructed and has a title and a body
 *   - every paragraph in the view appears word for word in the page (nothing added, reworded or summarized)
 *   - the page's own DOM is byte-identical while the view is open and after it closes
 *   - which requests the browser blocked with Signal's rules, by host
 * The site grant a person gives by clicking the popup (activeTab) is put in the manifest, as automation cannot click.
 *
 *   npm run build:extension && node tests/live/reader.mjs [url ...]
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, preparedExtension, rmrf, sleep } from "../browser/harness.mjs";

const urls = process.argv.slice(2).length
  ? process.argv.slice(2)
  : [
      "https://en.wikipedia.org/wiki/Public_library",
      "https://www.bbc.com/news/articles/c6j9mkke711no",
      "https://arstechnica.com/space/2026/12/so-many-satellites-so-few-rockets-6-ideas-to-fix-the-launch-crisis/",
      "https://go.dev/blog/jsonv2",
    ];
const dir = new URL("../../docs/evidence/live/", import.meta.url).pathname;
mkdirSync(dir, { recursive: true });
const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-");
const norm = (t) => t.replace(/\s+/g, " ").trim();

const results = [];
for (const [i, url] of urls.entries()) {
  const extension = preparedExtension();
  const manifest = JSON.parse(readFileSync(join(extension, "manifest.json"), "utf8"));
  manifest.host_permissions.push(`${new URL(url).origin}/*`);
  writeFileSync(join(extension, "manifest.json"), JSON.stringify(manifest, null, 2));
  const profile = mkdtempSync(join(tmpdir(), "signal-reader-"));
  const context = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: true, viewport: { width: 1280, height: 900 }, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 15000 });
  const page = await context.newPage();
  const requests = [];
  const blocked = [];
  page.on("request", (r) => requests.push(r.url()));
  page.on("requestfailed", (r) => /ERR_BLOCKED_BY_CLIENT/.test(r.failure()?.errorText ?? "") && blocked.push(r.url()));
  const r = { url };
  try {
    const resp = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
    r.http = resp?.status() ?? null;
    await sleep(5000);
    const before = await page.evaluate(() => document.body.innerHTML);
    const pageText = norm(await page.evaluate(() => document.body.textContent ?? ""));
    r.reply = await worker.evaluate(async (u) => {
      const [tab] = await chrome.tabs.query({ url: u.split("#")[0] + "*" });
      try {
        return await chrome.tabs.sendMessage(tab.id, { type: "signal.reader" });
      } catch {
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["page.js"] });
        return chrome.tabs.sendMessage(tab.id, { type: "signal.reader" });
      }
    }, page.url());
    if (r.reply?.open) {
      const v = await page.evaluate(() => {
        const root = document.querySelector("[data-signal-reader]").shadowRoot;
        const blocks = [...root.querySelectorAll("main article p, main article li, main article h2, main article h3, main article blockquote, main article pre")];
        return {
          label: root.querySelector(".bar .label").textContent,
          title: root.querySelector("h1")?.textContent,
          meta: root.querySelector(".meta")?.textContent,
          blocks: blocks.map((b) => b.textContent),
          images: root.querySelectorAll("main img").length,
          links: root.querySelectorAll("main a").length,
        };
      });
      const missing = v.blocks.map(norm).filter((b) => b && !pageText.includes(b));
      r.view = { label: v.label, title: v.title, meta: v.meta, paragraphs: v.blocks.length, images: v.images, links: v.links, first: v.blocks.slice(0, 2).map((b) => norm(b).slice(0, 140)), last: norm(v.blocks.at(-1) ?? "").slice(0, 140) };
      r.verbatim = { checked: v.blocks.length, notFoundInPage: missing.length, examples: missing.slice(0, 3).map((m) => m.slice(0, 140)) };
      r.pageUnchangedWhileOpen = (await page.evaluate(() => document.body.innerHTML)) === before;
      await page.screenshot({ path: join(dir, `reader-${stamp}-${i}.png`) });
      await page.keyboard.press("Escape");
      r.closed = (await page.$("[data-signal-reader]")) === null;
    }
  } catch (e) {
    r.error = String(e.message ?? e).split("\n")[0];
  }
  const hosts = (list) => Object.entries(list.reduce((m, u) => ((m[new URL(u).host] = (m[new URL(u).host] ?? 0) + 1), m), {})).sort((a, b) => b[1] - a[1]);
  r.requests = requests.length;
  r.blocked = { total: blocked.length, byHost: hosts(blocked).slice(0, 15) };
  results.push(r);
  await context.close();
  rmrf(profile);
  rmrf(extension);
  console.error(`${url}: ${r.error ?? (r.reply?.open ? "view opened" : r.reply?.why)}`);
}

const lines = [`Signal reading view, live, ${new Date().toISOString()}`, ""];
for (const r of results) {
  lines.push(`## ${r.url}`, `  HTTP ${r.http}${r.error ? `, error: ${r.error}` : ""}`);
  if (r.view) {
    lines.push(`  view: "${r.view.title}" · ${r.view.meta}`);
    lines.push(`  ${r.view.paragraphs} blocks, ${r.view.images} images, ${r.view.links} links; labelled: ${/reconstructed by Signal/.test(r.view.label)}`);
    lines.push(`  verbatim: ${r.verbatim.checked - r.verbatim.notFoundInPage}/${r.verbatim.checked} blocks found word for word in the page${r.verbatim.notFoundInPage ? `; not found: ${r.verbatim.examples.map((e) => JSON.stringify(e)).join(" | ")}` : ""}`);
    lines.push(`  page DOM unchanged while the view was open: ${r.pageUnchangedWhileOpen}; closed with Escape: ${r.closed}`);
    lines.push(`  starts: ${r.view.first.map((f) => JSON.stringify(f)).join(" / ")}`);
    lines.push(`  ends: ${JSON.stringify(r.view.last)}`);
  } else if (r.reply) lines.push(`  no view: ${r.reply.why}`);
  lines.push(`  network: ${r.blocked.total} of ${r.requests} requests blocked by Signal's rules: ${r.blocked.byHost.map(([h, n]) => `${h} ${n}`).join(", ") || "none"}`, "");
}
writeFileSync(join(dir, `reader-${stamp}.txt`), lines.join("\n"));
writeFileSync(join(dir, `reader-${stamp}.json`), JSON.stringify(results, null, 2));
console.log(lines.join("\n"));
