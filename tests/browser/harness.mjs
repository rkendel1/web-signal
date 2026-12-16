/** Loads the built extension in Chromium, with Reddit and YouTube served from fixtures and every other request refused. */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redditPage, youtubePage } from "./fixtures.mjs";

const require = createRequire(import.meta.url);
export const { chromium } = require("playwright");

export const REDDIT_URL = "https://www.reddit.com/r/selfhosted/comments/abc123/postgres/";
export const YOUTUBE_URL = "https://www.youtube.com/watch?v=aircAruvnKk";
export const YOUTUBE_URL_2 = "https://www.youtube.com/watch?v=sourdough01";

/**
 * A copy of dist/extension whose manifest already holds the grant a person gives with "Allow on Reddit and YouTube":
 * automation cannot press the browser's permission prompt. Everything else is the build, byte for byte.
 */
export function preparedExtension(dist = new URL("../../dist/extension", import.meta.url).pathname) {
  const dir = mkdtempSync(join(tmpdir(), "signal-ext-"));
  cpSync(dist, dir, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  manifest.host_permissions = ["https://www.reddit.com/*", "https://www.youtube.com/*"];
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

/** The state of every fixture comment: what Signal did with its body, and whether a marker is beside it. */
export async function states(page) {
  return page.$$eval("[data-eval]", (els) =>
    els.map((el) => {
      const body = el.matches("shreddit-comment") ? el.querySelector(':scope > div[slot="comment"]') : el.querySelector("#expander");
      return { id: el.getAttribute("data-eval"), gold: el.getAttribute("data-gold"), state: body?.getAttribute("data-signal-state") ?? "show", visible: body ? getComputedStyle(body).display !== "none" : null, seen: el.hasAttribute("data-signal-seen"), marked: Boolean(body?.previousElementSibling?.hasAttribute("data-signal-mark")) };
    }),
  );
}

export const rmrf = (dir) => rmSync(dir, { recursive: true, force: true });
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
