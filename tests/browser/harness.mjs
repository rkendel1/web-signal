/** Loads the built extension in Chromium, with Reddit and YouTube served from fixtures and every other request refused. */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { articlePage, redditPage, youtubePage } from "./fixtures.mjs";

const require = createRequire(import.meta.url);
export const { chromium } = require("playwright");

export const REDDIT_URL = "https://www.reddit.com/r/selfhosted/comments/abc123/postgres/";
export const YOUTUBE_URL = "https://www.youtube.com/watch?v=aircAruvnKk";
export const YOUTUBE_URL_2 = "https://www.youtube.com/watch?v=sourdough01";
export const ARTICLE_URL = "https://news.example.org/2026/11/28/eastside-library-reopens";

/**
 * A copy of dist/extension whose manifest already holds the grant a person gives with "Allow on Reddit and YouTube":
 * automation cannot press the browser's permission prompt. Everything else is the build, byte for byte.
 */
export function preparedExtension(dist = new URL("../../dist/extension", import.meta.url).pathname) {
  const dir = mkdtempSync(join(tmpdir(), "signal-ext-"));
  cpSync(dist, dir, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  // news.example.org stands in for any other site, where a person opens the reading view from the popup (activeTab).
  manifest.host_permissions = ["https://www.reddit.com/*", "https://www.youtube.com/*", "https://news.example.org/*"];
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  return dir;
}

export async function launch({ extension, profile, offline = false }) {
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    viewport: { width: 1200, height: 900 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const refused = [];
  const served = [];
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    // The extension's own files load from the extension itself: not the network.
    if (url.protocol === "chrome-extension:") return route.continue();
    if (url.href.startsWith(REDDIT_URL)) return served.push(url.href), route.fulfill({ contentType: "text/html", body: redditPage() });
    if (url.href.startsWith("https://www.youtube.com/watch?v=aircAruvnKk")) return served.push(url.href), route.fulfill({ contentType: "text/html", body: youtubePage("t4", "aircAruvnKk") });
    if (url.href.startsWith("https://www.youtube.com/watch?v=sourdough01")) return served.push(url.href), route.fulfill({ contentType: "text/html", body: youtubePage("t6", "sourdough01") });
    if (url.href.startsWith(ARTICLE_URL)) return served.push(url.href), route.fulfill({ contentType: "text/html", body: articlePage() });
    if (url.host === "news.example.org") return route.fulfill({ status: 404, body: "" }); // its images: the page's own, not Signal's
    refused.push(url.href);
    return route.abort();
  });
  if (offline) await context.setOffline(true);
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 15000 });
  const id = new URL(worker.url()).host;
  // The service worker registers page.js for the granted sites; wait until it has.
  for (let i = 0; i < 50; i++) {
    const scripts = await worker.evaluate(() => chrome.scripting.getRegisteredContentScripts());
    if (scripts.length) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  return { context, worker, id, refused, served, close: () => context.close() };
}

/**
 * The state of every fixture comment: what Signal did with it (remove / collapse / dim / show), whether its text is
 * rendered, whether it takes up space, and whether one of Signal's notes is beside it.
 */
export async function states(page) {
  return page.$$eval("[data-eval]", (els) =>
    els.map((el) => {
      const T = "data-signal-t";
      const thread = el.id === "comment" ? el.closest("ytd-comment-thread-renderer") : null;
      const target = [el, thread, el.querySelector(':scope > div[slot="comment"]')].find((x) => x?.hasAttribute(T));
      const body = el.matches("shreddit-comment") ? el.querySelector(':scope > div[slot="comment"]') : el.querySelector("#content-text");
      const before = (target ?? el).previousElementSibling;
      return {
        id: el.getAttribute("data-eval"),
        gold: el.getAttribute("data-gold"),
        state: target?.getAttribute(T) ?? "show",
        hidden: ["remove", "collapse"].includes(target?.getAttribute(T)),
        visible: body ? body.getClientRects().length > 0 : null,
        height: Math.round((thread ?? el).getBoundingClientRect().height),
        seen: el.hasAttribute("data-signal-seen"),
        marked: Boolean(before?.hasAttribute("data-signal-mark")),
      };
    }),
  );
}

/** The page script's status, as the popup gets it. */
export const pageStatus = (browser, page) =>
  browser.worker.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url });
    return chrome.tabs.sendMessage(tab.id, { type: "signal.status" });
  }, page.url());

export const rmrf = (dir) => rmSync(dir, { recursive: true, force: true });
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
