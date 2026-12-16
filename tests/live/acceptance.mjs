/**
 * Live acceptance: the built extension in Chromium against the real sites, with the real network.
 *
 * Every page is loaded twice in fresh profiles: once with Signal on, once with Signal off (the baseline), so what
 * Signal changed is measured against what the site sent, not assumed. For each page it records:
 *   - comments: read, hidden, softened, with the text and reason of each hidden one (for a person to check)
 *   - ads in the page: removed by Signal, and visible ad labels that remain (ads Signal did not identify)
 *   - ads on the network: requests the browser blocked with Signal's rules, by host, and the same hosts' requests
 *     in the baseline
 *   - site functions: video playback advances, a link to another video still navigates and is cleaned, more comments
 *     load on scroll, turning Signal off restores the page at once
 *
 * It starts Signal's instance (`feltkit dev`, temporary state), builds the extension against it, and signs in as the
 * dev user in each fresh profile; Signal is switched on or off through the instance, as the popup does.
 *
 *   node tests/live/acceptance.mjs youtube [url ...]
 *   node tests/live/acceptance.mjs reddit [url ...]       (Reddit refuses many datacenter addresses: run it at home)
 *
 * Writes docs/evidence/live/<site>-<time>.json and .txt. It does not assert: live pages change, so it reports.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, preparedExtension, rmrf, sleep, startInstance } from "../browser/harness.mjs";

const site = process.argv[2] ?? "youtube";
const DEFAULTS = {
  youtube: [
    "https://www.youtube.com/watch?v=aircAruvnKk",
    "https://www.youtube.com/watch?v=rfscVS0vtbw",
    "https://www.youtube.com/results?search_query=vpn",
    "https://www.youtube.com/results?search_query=best+laptop+2026",
    "https://www.youtube.com/",
  ],
  reddit: [
    "https://www.reddit.com/r/selfhosted/",
    "https://www.reddit.com/r/AskReddit/top/?t=day",
    "https://www.reddit.com/r/buildapc/",
  ],
};
const urls = process.argv.slice(3).length ? process.argv.slice(3) : DEFAULTS[site];
const instance = await startInstance();
const build = instance.build();
const extension = preparedExtension(build);
// One file per run, so a later run (or one the site refused) never replaces an earlier one's evidence.
const out = new URL(`../../docs/evidence/live/${site}-${new Date().toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-")}`, import.meta.url).pathname;
mkdirSync(new URL("../../docs/evidence/live/", import.meta.url).pathname, { recursive: true });

async function open(signalOn) {
  const profile = mkdtempSync(join(tmpdir(), "signal-live-"));
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: !process.env.HEADED,
    viewport: { width: 1280, height: 900 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, "--autoplay-policy=no-user-gesture-required"],
  });
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 15000 });
  for (let i = 0; i < 50 && !(await worker.evaluate(() => chrome.scripting.getRegisteredContentScripts())).length; i++) await sleep(100);
  // Sign in: the popup signs in as the dev user on first open.
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${new URL(worker.url()).host}/popup.html`);
  const session = () => worker.evaluate(() => chrome.storage.local.get(["feltkit.extension.session"]).then((r) => r["feltkit.extension.session"] ?? null));
  for (let i = 0; i < 100 && !(await session()); i++) await sleep(150);
  await popup.close();
  const token = await session();
  if (!token) throw new Error("the extension did not sign in to the instance");
  // Every profile is the same dev user: set Signal on or off for this run, on the instance.
  const setEnabled = async (enabled) => {
    const { schema: _s, corrections: _c, ...settings } = await instance.invoke(token, "preferences.get");
    await instance.invoke(token, "preferences.save", { settings: { ...settings, enabled } });
  };
  await setEnabled(signalOn);
  if (!signalOn) await worker.evaluate(() => chrome.declarativeNetRequest.updateEnabledRulesets({ disableRulesetIds: ["ads", "trackers"] }));
  /** As the popup does: change it on the instance, then tell the tab. */
  const toggle = async (page, enabled) => {
    await setEnabled(enabled);
    await worker.evaluate(async (url) => {
      const [tab] = await chrome.tabs.query({ url });
      if (tab) await chrome.tabs.sendMessage(tab.id, { type: "signal.preferencesChanged" }).catch(() => undefined);
    }, page.url());
  };
  return { context, worker, toggle, close: async () => (await context.close(), rmrf(profile)) };
}

const status = (b, page) =>
  b.worker.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url });
    return tab ? chrome.tabs.sendMessage(tab.id, { type: "signal.status" }).catch(() => null) : null;
  }, page.url());

/** Visible ad labels left in the page: "Sponsored", "Ad", "Promoted" as a badge, not in a comment's text. */
const leftoverAds = (page) =>
  page.evaluate(() => {
    const LABEL = /^(sponsored|ad|ads|promoted|sponsored ·.*|ad ·.*)$/i;
    const found = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.textContent.trim();
      if (!LABEL.test(text)) continue;
      const el = n.parentElement;
      if (!el || !el.getClientRects().length || getComputedStyle(el).visibility === "hidden") continue;
      if (el.closest("#content-text, shreddit-comment [slot='comment'], #movie_player, .html5-video-player")) continue;
      const path = [];
      for (let e = el; e && e !== document.body && path.length < 8; e = e.parentElement) path.push(e.tagName.toLowerCase() + (e.id ? `#${e.id}` : ""));
      found.push({ label: text, path: path.reverse().join(" > ") });
    }
    return found;
  });

const removedAds = (page) =>
  page.$$eval('[data-signal-ad][data-signal-t="remove"]', (els) =>
    els.map((e) => ({ tag: e.tagName.toLowerCase(), label: e.getAttribute("data-signal-ad"), text: (e.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 120) })),
  );

async function scrollThrough(page, rounds = 10) {
  for (let i = 0; i < rounds; i++) {
    await page.mouse.wheel(0, 1400);
    await sleep(1000);
  }
}

async function visit(url, signalOn) {
  const b = await open(signalOn);
  const page = await b.context.newPage();
  const requests = [];
  const blocked = [];
  page.on("request", (r) => requests.push(r.url()));
  page.on("requestfailed", (r) => {
    if (/ERR_BLOCKED_BY_CLIENT/.test(r.failure()?.errorText ?? "")) blocked.push(r.url());
  });
  const r = { url, signal: signalOn ? "on" : "off" };
  try {
    const resp = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
    r.http = resp?.status() ?? null;
    r.title = await page.title();
    if (r.http === 429 || r.http === 403 || /google\.com\/sorry/.test(page.url())) {
      // The site refused this address (rate limit or captcha). Recorded as such; not worked around.
      r.refusedBySite = `HTTP ${r.http} at ${page.url().slice(0, 60)}`;
      throw new Error(`refused by the site: ${r.refusedBySite}`);
    }
    await sleep(5000);
    // Playback: the player's time advances (muted autoplay) with and without network blocking.
    if (/\/watch\?/.test(url)) {
      const t0 = await page.evaluate(() => {
        const v = document.querySelector("video");
        if (!v) return null;
        v.muted = true;
        void v.play().catch(() => undefined);
        return v.currentTime;
      });
      await sleep(4000);
      const t1 = await page.evaluate(() => document.querySelector("video")?.currentTime ?? null);
      const diag = await page.evaluate(() => {
        const v = document.querySelector("video");
        // YouTube's own statement of whether it will play this video to this browser.
        const ps = document.querySelector("#movie_player")?.getPlayerResponse?.()?.playabilityStatus ?? window.ytInitialPlayerResponse?.playabilityStatus;
        const refused = ps && ps.status !== "OK" ? `${ps.status}: ${ps.reason ?? ""}` : false;
        return v ? { refusedBySite: refused, readyState: v.readyState, paused: v.paused, error: v.error?.message ?? v.error?.code ?? null, src: (v.currentSrc || "").slice(0, 40), vp9: v.canPlayType('video/webm; codecs="vp9"'), h264: v.canPlayType('video/mp4; codecs="avc1.42E01E"') } : null;
      });
      r.playback = { video: t0 !== null, from: t0, to: t1, advanced: t0 !== null && t1 > t0, ...diag };
      r.playerAd = await page.evaluate(() => !!document.querySelector(".ad-showing, .ytp-ad-player-overlay, .ytp-ad-text"));
    }
    await scrollThrough(page, 6);
    const s1 = signalOn ? await status(b, page) : null;
    await scrollThrough(page, 6);
    await sleep(2500);
    const s = signalOn ? await status(b, page) : null;
    r.page = await page.evaluate(() => ({
      comments: document.querySelectorAll("ytd-comment-view-model, ytd-comment-renderer, shreddit-comment, .thing.comment").length,
      posts: document.querySelectorAll("shreddit-post, ytd-video-renderer, ytd-rich-item-renderer, ytd-compact-video-renderer, yt-lockup-view-model").length,
    }));
    r.leftoverAds = await leftoverAds(page);
    if (signalOn && s) {
      r.status = { analyzed: s.analyzed, removed: s.removed, collapsed: s.collapsed, dimmed: s.dimmed, adsRemoved: s.adsRemoved, meanMicros: s.meanMicros, work: s.work, engine: s.engine };
      r.moreOnScroll = s1 ? s.analyzed - s1.analyzed : null;
      r.hidden = s.changes.map((c) => ({ kind: `${c.transform} ${c.kind}`, reason: c.reason, text: c.excerpt }));
      r.removedAds = await removedAds(page);
      // Off: everything back, at once.
      const t = Date.now();
      await b.toggle(page, false);
      await page.waitForFunction(() => !document.querySelector("[data-signal-t]"), null, { timeout: 5000 }).catch(() => undefined);
      r.offRestoreMs = (await page.evaluate(() => !document.querySelector("[data-signal-t]"))) ? Date.now() - t : "not restored in 5 s";
      await b.toggle(page, true);
      await sleep(1500);
      // Navigation inside the site: follow a link to another video or thread, and check it is cleaned too.
      const link = await page.evaluate(() => {
        const here = new URL(location.href).searchParams.get("v");
        const all = [...document.querySelectorAll("a#thumbnail[href^='/watch'], yt-lockup-view-model a[href^='/watch'], a[href^='/watch'], shreddit-post a[slot='full-post-link'], a[data-click-id='body']")];
        // Another video or thread, not a timestamp link back to this one.
        const a = all.find((a) => a.getClientRects().length && new URL(a.href).searchParams.get("v") !== here);
        return a?.getAttribute("href") ?? null;
      });
      if (link) {
        await page.click(`a[href="${link}"]`, { timeout: 5000 }).catch(() => page.goto(new URL(link, url).href));
        await sleep(6000);
        await scrollThrough(page, 6);
        await sleep(2000);
        const n = await status(b, page);
        r.navigation = { to: page.url(), analyzed: n?.analyzed ?? null, hidden: n ? n.removed + n.collapsed : null, adsRemoved: n?.adsRemoved ?? null, changes: n?.changes.map((c) => ({ kind: `${c.transform} ${c.kind}`, reason: c.reason, text: c.excerpt })) ?? [] };
      }
    }
    await page.screenshot({ path: `${out}-${signalOn ? "on" : "off"}-${urls.indexOf(url)}.png` });
  } catch (e) {
    r.error = String(e.message ?? e).split("\n")[0];
  }
  r.requests = requests.length;
  const hosts = (list) => Object.entries(list.reduce((m, u) => ((m[new URL(u).host] = (m[new URL(u).host] ?? 0) + 1), m), {})).sort((a, b) => b[1] - a[1]);
  r.blocked = { total: blocked.length, byHost: hosts(blocked), sample: [...new Set(blocked.map((u) => u.split("?")[0]))].slice(0, 12) };
  r.requestHosts = hosts(requests).slice(0, 25);
  await b.close();
  return r;
}

const results = [];
for (const url of urls) {
  const on = await visit(url, true);
  const off = await visit(url, false);
  // Ad hosts as the site requests them without Signal, for comparison with what Signal blocked.
  const blockedHosts = new Set(on.blocked.byHost.map(([h]) => h));
  off.sameHostsUnblocked = off.requestHosts.filter(([h]) => blockedHosts.has(h));
  results.push({ url, on, off });
  console.error(`${url}: on ${on.http ?? on.error}, off ${off.http ?? off.error}`);
}
rmrf(extension);
rmrf(build);
await instance.stop();

writeFileSync(`${out}.json`, JSON.stringify({ site, when: new Date().toISOString(), results }, null, 2));
const lines = [`Signal live acceptance, ${site}, ${new Date().toISOString()}`, ""];
for (const { url, on, off } of results) {
  lines.push(`## ${url}`);
  if (on.error) lines.push(`  error with Signal on: ${on.error}`);
  if (off.error) lines.push(`  error with Signal off (baseline): ${off.error}`);
  lines.push(`  HTTP ${on.http}, "${on.title}"`);
  if (on.status) {
    const st = on.status;
    lines.push(`  comments/posts read ${st.analyzed}: removed ${st.removed}, collapsed ${st.collapsed}, softened ${st.dimmed}; +${on.moreOnScroll} read on the second scroll`);
    lines.push(`  ads removed from the page ${st.adsRemoved}; ad labels still visible ${on.leftoverAds.length} (Signal off: ${off.leftoverAds?.length ?? "?"})`);
    for (const a of on.removedAds) lines.push(`    removed ad <${a.tag}> ${a.label}: ${a.text || "(no text)"}`);
    for (const a of on.leftoverAds) lines.push(`    not identified: "${a.label}" at ${a.path}`);
    lines.push(`  network: ${on.blocked.total} requests blocked of ${on.requests}: ${on.blocked.byHost.map(([h, n]) => `${h} ${n}`).join(", ") || "none"}`);
    for (const u of on.blocked.sample) lines.push(`    blocked: ${u}`);
    lines.push(`    Signal off, the same hosts: ${off.sameHostsUnblocked.map(([h, n]) => `${h} ${n}`).join(", ") || "none requested"}`);
    if (on.playback?.refusedBySite || off.playback?.refusedBySite) lines.push(`  playback: NOT TESTED, YouTube refused to play to this browser; Signal on: "${on.playback ? on.playback.refusedBySite || "playable" : "page not loaded"}", Signal off: "${off.playback ? off.playback.refusedBySite || "playable" : "page not loaded"}"`);
    else if (on.playback) lines.push(`  playback with Signal: ${on.playback.advanced ? "advances" : "DOES NOT ADVANCE"} (${on.playback.from} → ${on.playback.to}, readyState ${on.playback.readyState}, error ${on.playback.error}); without: ${off.playback?.advanced ? "advances" : "does not advance"} (readyState ${off.playback?.readyState}, error ${off.playback?.error}); in-player ad showing: ${on.playerAd} (off: ${off.playerAd})`);
    lines.push(`  Signal off restores the page in ${on.offRestoreMs} ms`);
    if (on.navigation) {
      lines.push(`  followed a link to ${on.navigation.to}: read ${on.navigation.analyzed}, hidden ${on.navigation.hidden}, ads removed ${on.navigation.adsRemoved}`);
      for (const h of on.navigation.changes) lines.push(`    [${h.kind}] ${h.reason} | ${h.text}`);
    }
    lines.push(`  time per item ${st.meanMicros} µs; scans ${st.work.scans}, taken ${st.work.taken}, assessed ${st.work.assessed}`);
    lines.push("  hidden (for review):");
    for (const h of on.hidden) lines.push(`    [${h.kind}] ${h.reason} | ${h.text}`);
  }
  lines.push("");
}
writeFileSync(`${out}.txt`, lines.join("\n"));
console.log(lines.join("\n"));
