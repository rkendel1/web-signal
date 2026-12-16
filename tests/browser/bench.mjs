/**
 * Browser overhead on a large page: 1,500 YouTube comments arriving in batches of 50 (as YouTube loads them while you
 * scroll), with and without Signal. Measures main-thread long tasks (> 50 ms, what makes a page feel janky), the time
 * until every comment is analyzed, and Signal's own mean time per assessment.
 *
 * The extension is built against a running instance and left signed out: the page script then cleans with the
 * defaults, which is what is measured (reading a person's preferences is one call when the page starts).
 *
 *   node tests/browser/bench.mjs [out.json]
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, preparedExtension, rmrf, sleep, startInstance } from "./harness.mjs";
import { thread, youtubeThreads } from "./fixtures.mjs";

const N = 1500;
const BATCH = 50;
// Every thread of the held-out set, YouTube-shaped, repeated with a numeric suffix so ids and texts differ.
const pool = ["t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8", "t9", "t10"].flatMap((t) => youtubeThreads(t, `bench${t}`));
const comments = Array.from({ length: N }, (_, i) => pool[i % pool.length].replaceAll('data-eval="', `data-eval="b${i}-`).replaceAll("lc=Ugx", `lc=Ugx${i}x`));
const page = `<!doctype html><html><head><meta charset="utf-8"><title>Bench - YouTube</title></head><body>
<ytd-watch-metadata><h1 class="ytd-watch-metadata"><yt-formatted-string>${thread("t4").title}</yt-formatted-string></h1></ytd-watch-metadata>
<ytd-comments id="comments"><div id="contents"></div></ytd-comments>
<script>
  window.__long = [];
  new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__long.push(e.duration))).observe({ type: "longtask", buffered: true });
  const all = ${JSON.stringify(comments)};
  let i = 0;
  window.__start = performance.now();
  const tick = () => {
    document.querySelector("#contents").insertAdjacentHTML("beforeend", all.slice(i, i + ${BATCH}).join(""));
    i += ${BATCH};
    if (i < all.length) setTimeout(tick, 100); else window.__inserted = performance.now();
  };
  setTimeout(tick, 100);
</script></body></html>`;

const instance = await startInstance();
const build = instance.build();

async function run(withExtension) {
  const ext = withExtension ? preparedExtension(build) : null;
  const profile = mkdtempSync(join(tmpdir(), "signal-bench-"));
  const context = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: true, args: ext ? [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] : [] });
  await context.route("**/*", (r) => (r.request().url().startsWith("chrome-extension:") ? r.continue() : r.request().url().startsWith("https://www.youtube.com/watch") ? r.fulfill({ contentType: "text/html", body: page }) : r.abort()));
  if (ext) {
    const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    for (let i = 0; i < 50 && !(await sw.evaluate(() => chrome.scripting.getRegisteredContentScripts())).length; i++) await sleep(100);
  }
  const p = await context.newPage();
  await p.goto("https://www.youtube.com/watch?v=bench");
  await p.waitForFunction(() => window.__inserted, null, { timeout: 120000 });
  let analyzedAt = null;
  if (ext) {
    await p.waitForFunction((n) => document.querySelectorAll("[data-signal-seen]").length >= n, N, { timeout: 120000, polling: 50 });
    analyzedAt = await p.evaluate(() => performance.now() - window.__start);
  }
  await sleep(1500);
  const r = await p.evaluate(() => ({ long: window.__long, insertedMs: window.__inserted - window.__start, units: document.querySelectorAll("ytd-comment-view-model").length, seen: document.querySelectorAll("[data-signal-seen]").length, collapsed: document.querySelectorAll('[data-signal-t="collapse"], [data-signal-t="remove"]').length, heapMB: performance.memory ? performance.memory.usedJSHeapSize / 1048576 : null }));
  let status = null;
  if (ext) {
    const sw = context.serviceWorkers()[0];
    status = await sw.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: "https://www.youtube.com/*" });
      return chrome.tabs.sendMessage(tab.id, { type: "signal.status" });
    });
  }
  await context.close();
  rmrf(profile);
  if (ext) rmrf(ext);
  const long = r.long;
  return {
    withExtension,
    comments: r.units,
    analyzed: r.seen,
    collapsed: r.collapsed,
    longTasks: long.length,
    longTaskTotalMs: Math.round(long.reduce((a, b) => a + b, 0)),
    longestTaskMs: Math.round(Math.max(0, ...long)),
    allInsertedMs: Math.round(r.insertedMs),
    allAnalyzedMs: analyzedAt === null ? null : Math.round(analyzedAt),
    meanAssessMicros: status?.meanMicros ?? null,
    pageHeapMB: r.heapMB && Math.round(r.heapMB * 10) / 10,
  };
}

const results = [];
for (let round = 0; round < 3; round++) for (const w of [false, true]) results.push(await run(w));
const summary = (w) => {
  const rs = results.filter((r) => r.withExtension === w);
  const med = (k) => rs.map((r) => r[k]).filter((v) => v !== null).sort((a, b) => a - b)[Math.floor(rs.length / 2)] ?? null;
  return { runs: rs.length, comments: rs[0].comments, analyzed: med("analyzed"), collapsed: med("collapsed"), longTasks: med("longTasks"), longTaskTotalMs: med("longTaskTotalMs"), longestTaskMs: med("longestTaskMs"), allInsertedMs: med("allInsertedMs"), allAnalyzedMs: med("allAnalyzedMs"), meanAssessMicros: med("meanAssessMicros") };
};
const report = { date: new Date().toISOString(), chromium: "headless (Playwright channel chromium)", comments: N, batch: BATCH, medianOf3: { without: summary(false), with: summary(true) }, runs: results };
console.log(JSON.stringify(report.medianOf3, null, 2));
if (process.argv[2]) writeFileSync(process.argv[2], JSON.stringify(report, null, 2));
rmrf(build);
await instance.stop();
