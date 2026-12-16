/**
 * Signal's application running for real: its FeltDB instance (`feltkit dev`, state in a temporary directory), the
 * extension built against it (`feltkit target:browser-extension --instance`), loaded in Chromium, with Reddit and
 * YouTube served from fixtures, the instance let through, and every other request refused and recorded.
 */
import { execFileSync, spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { articlePage, redditPage, youtubePage } from "./fixtures.mjs";

const require = createRequire(import.meta.url);
export const { chromium } = require("playwright");

export const REDDIT_URL = "https://www.reddit.com/r/selfhosted/comments/abc123/postgres/";
export const YOUTUBE_URL = "https://www.youtube.com/watch?v=aircAruvnKk";
export const YOUTUBE_URL_2 = "https://www.youtube.com/watch?v=sourdough01";
export const ARTICLE_URL = "https://news.example.org/2026/11/28/eastside-library-reopens";

const root = new URL("../..", import.meta.url).pathname;
const cli = join(root, "node_modules/@feltdb/feltkit/bin/feltkit.js");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const rmrf = (dir) => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

const freePort = () =>
  new Promise((resolve) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

/**
 * Signal's backend: `feltkit dev` on a free port, its FeltDB state in a temporary directory (never the project's
 * .feltkit). Development mode, so the popup can sign in as the dev user from feltkit/app.ts.
 */
export async function startInstance() {
  const work = mkdtempSync(join(tmpdir(), "signal-instance-"));
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  // Its own environment: nothing inherited from a `feltkit test` run around these tests (FELTKIT_ENV=test, its state).
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("FELTKIT_") && k !== "NODE_TEST_CONTEXT"));
  Object.assign(env, { FELTKIT_STATE_DIR: join(work, "state"), FELTKIT_NO_REGISTRY: "1", NO_COLOR: "1" });
  const server = spawn(process.execPath, [cli, "dev", "--no-frontend", "--port", String(port), "--host", "127.0.0.1", "--cwd", root], { env, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  server.stdout.on("data", (d) => (output += d));
  server.stderr.on("data", (d) => (output += d));
  for (let i = 0; ; i++) {
    if (await fetch(`${origin}/_feltkit/health`).then((r) => r.ok, () => false)) break;
    if (server.exitCode !== null || i > 400) throw new Error(`the instance did not start: ${output}`);
    await sleep(150);
  }
  return {
    origin,
    /** Builds the extension against this instance, into a temporary directory. */
    build: (...args) => {
      const out = mkdtempSync(join(tmpdir(), "signal-build-"));
      execFileSync(process.execPath, [cli, "target:browser-extension", "--surface", "popup", "--instance", origin, "--out", out, "--no-zip", ...args], { cwd: root, env, stdio: "pipe" });
      return out;
    },
    /** Calls one of the application's capabilities as the holder of `token`, as the extension's service worker does. */
    invoke: async (token, capability, input = {}) => {
      const r = await fetch(`${origin}/api/capability/${encodeURIComponent(capability)}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ input }) });
      const body = await r.json();
      if (!r.ok) throw Object.assign(new Error(body?.error?.message ?? r.statusText), { code: body?.error?.code });
      return body.value;
    },
    stop: async () => {
      server.kill();
      await new Promise((r) => (server.exitCode !== null ? r() : server.once("exit", r)));
      rmrf(work);
    },
  };
}

/**
 * A copy of a build whose manifest also holds the grant a person gives with "Allow on Reddit and YouTube": automation
 * cannot press the browser's permission prompt. Everything else is the build, byte for byte (the instance stays its
 * one install-time grant).
 */
export function preparedExtension(dist = join(root, "dist/extension")) {
  const dir = mkdtempSync(join(tmpdir(), "signal-ext-"));
  cpSync(dist, dir, { recursive: true });
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  // news.example.org stands in for any other site, where a person opens the reading view from the popup (activeTab).
  manifest.host_permissions = [...(manifest.host_permissions ?? []), "https://www.reddit.com/*", "https://www.youtube.com/*", "https://news.example.org/*"];
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  return dir;
}

export async function launch({ extension, profile, instance, offline = false }) {
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    viewport: { width: 1200, height: 900 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const refused = [];
  const served = [];
  /** Requests to Signal's own instance (from extension pages; the service worker's are not routed by Playwright). */
  const toInstance = [];
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    // The extension's own files load from the extension itself: not the network.
    if (url.protocol === "chrome-extension:") return route.continue();
    if (instance && url.origin === instance) return toInstance.push({ path: url.pathname, body: route.request().postData() ?? "" }), route.continue();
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
  /** The bearer session the extension keeps for the signed-in person, or null. */
  const session = () => worker.evaluate(() => chrome.storage.local.get(["feltkit.extension.session"]).then((r) => r["feltkit.extension.session"] ?? null));
  return { context, worker, id, refused, served, toInstance, session, close: () => context.close() };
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

/** Tells the page script in this tab that the person's preferences changed (what the popup does after a change). */
export const notifyPage = (browser, page) =>
  browser.worker.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url });
    await chrome.tabs.sendMessage(tab.id, { type: "signal.preferencesChanged" });
  }, page.url());
