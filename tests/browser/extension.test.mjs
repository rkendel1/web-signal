/**
 * Signal, built with `feltkit target:browser-extension --local --surface popup`, loaded unpacked in Chromium.
 *
 * Reddit and YouTube are served from fixtures at their real origins (the live sites block this environment); every
 * other request is refused and recorded, so "nothing is sent anywhere" is checked, not assumed. The one change to the
 * build is the site grant in the manifest, which a person gives with the popup's button and automation cannot click.
 *
 *   npm run build:extension && npm run test:browser
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { youtubeThreads } from "./fixtures.mjs";
import { launch, preparedExtension, REDDIT_URL, rmrf, sleep, states, YOUTUBE_URL, YOUTUBE_URL_2 } from "./harness.mjs";

const extension = preparedExtension();
const profile = mkdtempSync(join(tmpdir(), "signal-profile-"));
let browser;
const allRefused = [];

before(async () => {
  browser = await launch({ extension, profile });
});
after(async () => {
  await browser?.close();
  rmrf(extension);
  rmrf(profile);
});

const settle = async (page, ms = 2500) => {
  await page.waitForFunction(() => document.querySelectorAll("[data-eval]").length > 0 && [...document.querySelectorAll("[data-eval]")].every((e) => e.hasAttribute("data-signal-seen")), null, { timeout: 15000 });
  await sleep(ms);
};
const storage = () => browser.worker.evaluate(() => chrome.storage.local.get(["signal.preferences"]).then((r) => r["signal.preferences"] ?? null));

/** The popup, opened as its own unfocused window so the fixture tab stays the last-focused window's active tab. */
async function openPopup() {
  const pagePromise = browser.context.waitForEvent("page");
  await browser.worker.evaluate(() => chrome.windows.create({ url: chrome.runtime.getURL("popup.html"), type: "popup", focused: false, width: 380, height: 640 }));
  const popup = await pagePromise;
  await popup.waitForSelector(".popup header");
  return popup;
}

test("reddit: posts and comments are analyzed; low-value ones collapse; useful ones and the thread's shape stay", async () => {
  const page = await browser.context.newPage();
  await page.goto(REDDIT_URL);
  await settle(page);
  const s = await states(page);
  assert.equal(s.length, 12, "every comment, including the two that arrived after load");
  assert.ok(s.every((x) => x.seen), "all analyzed");
  for (const x of s.filter((x) => x.gold === "keep")) assert.equal(x.visible, true, `${x.id} (useful) is visible`);
  const collapsed = s.filter((x) => x.state === "collapse").map((x) => x.id).sort();
  assert.deepEqual(collapsed, ["t1-03", "t1-05", "t1-09", "t1-11"], "the low-value comments, incl. one loaded later");
  assert.ok(s.filter((x) => x.state === "collapse").every((x) => x.marked), "each collapsed comment has a marker");
  // A useful reply under a collapsed comment is still there, and still visible.
  const reply = await page.$eval('[data-eval="t1-04"]', (el) => ({ parent: el.parentElement.closest("shreddit-comment")?.getAttribute("data-eval"), visible: getComputedStyle(el.querySelector(':scope > div[slot="comment"]')).display !== "none" }));
  assert.deepEqual(reply, { parent: "t1-03", visible: true });
  // The post itself was analyzed (it is a unit too) and kept.
  assert.equal(await page.$eval("shreddit-post", (el) => el.getAttribute("data-signal-seen")), "reddit:t3_abc123");
  await page.close();
});

test("youtube: comments and replies are analyzed, including the batch loaded later; generic praise, bait, spam and copies collapse", async () => {
  const page = await browser.context.newPage();
  await page.goto(YOUTUBE_URL);
  await settle(page);
  const s = await states(page);
  assert.equal(s.length, 14);
  for (const x of s.filter((x) => x.gold === "keep")) assert.equal(x.visible, true, `${x.id} (useful) is visible`);
  assert.deepEqual(s.filter((x) => x.state === "collapse").map((x) => x.id).sort(), s.filter((x) => x.gold === "filter").map((x) => x.id).sort(), "exactly the gold low-value comments");
  const why = await page.$eval('[data-eval="t4-11"] [data-signal-mark]', (m) => m.shadowRoot.querySelector(".why").textContent);
  assert.match(why, /Signal tucked this away · (Repeats an earlier comment|Nearly repeats an earlier comment|Scam testimonial|Moves you off-platform)/);
  await page.close();
});

test("a collapsed item can be revealed, explained, and hidden again; nothing is removed from the page", async () => {
  const page = await browser.context.newPage();
  await page.goto(YOUTUBE_URL);
  await settle(page);
  const mark = page.locator('[data-eval="t4-06"] [data-signal-mark]');
  await mark.locator("button", { hasText: "Why?" }).click();
  const panel = await mark.evaluate((m) => m.shadowRoot.querySelector(".panel").innerText);
  assert.match(panel, /Likely low-value/);
  assert.match(panel, /Engagement bait\s+high/);
  assert.match(panel, /Confidence\s+(high|medium)/);
  await mark.locator(".row button", { hasText: /^Show$/ }).click();
  assert.equal(await page.$eval('[data-eval="t4-06"] #expander', (el) => getComputedStyle(el).display !== "none"), true, "revealed");
  await mark.locator(".panel button", { hasText: "Hide again" }).click();
  assert.equal(await page.$eval('[data-eval="t4-06"] #expander', (el) => getComputedStyle(el).display), "none", "hidden again");
  assert.match(await page.$eval('[data-eval="t4-06"] #content-text', (el) => el.textContent), /Who's still watching/, "the text was never removed");
  await page.close();
});

test("corrections: 'wrongly filtered' shows the item, is stored locally, survives a reload, and a rule corrected twice is switched off", async () => {
  const page = await browser.context.newPage();
  await page.goto(YOUTUBE_URL);
  await settle(page);
  const correct = async (id) => {
    const mark = page.locator(`[data-eval="${id}"] [data-signal-mark]`);
    await mark.locator("button", { hasText: "Why?" }).click();
    await mark.locator("button", { hasText: "Wrongly filtered" }).click();
    await sleep(300);
  };
  await correct("t4-01"); // "Great video! 🔥": generic praise
  let prefs = await storage();
  assert.equal(prefs.corrections.length, 1);
  assert.equal(prefs.corrections[0].itemKey, "youtube:Ugxt401");
  assert.ok(prefs.keep.includes("youtube:Ugxt401"));
  assert.deepEqual(Object.keys(prefs.mutedRules), [], "one correction switches nothing off");
  await correct("t4-03"); // "Amazing content as always, keep it up!": generic praise again
  prefs = await storage();
  assert.ok(prefs.mutedRules["generic.praise"], "the second correction naming generic.praise switches it off, with a reason");
  assert.match(prefs.mutedRules["generic.praise"].reason, /You marked 2 items/);

  await page.reload();
  await settle(page);
  const s = await states(page);
  assert.equal(s.find((x) => x.id === "t4-01").visible, true, "the corrected item stays shown after reload");
  assert.equal(s.find((x) => x.id === "t4-02").visible, false, "'Great video!!' is still a repeat of t4-01, so repetition still tucks it away");
  assert.equal(s.find((x) => x.id === "t4-06").visible, false, "bait is unaffected by the generic-praise correction");

  // Undo: the rule back on.
  await browser.worker.evaluate(async () => {
    const r = await chrome.storage.local.get(["signal.preferences"]);
    const p = r["signal.preferences"];
    p.mutedRules = {};
    p.corrections = [];
    p.keep = [];
    await chrome.storage.local.set({ "signal.preferences": p });
  });
  await sleep(800);
  assert.equal((await states(page)).find((x) => x.id === "t4-01").visible, false, "restored rules apply at once, without a reload");
  await page.close();
});

test("popup: shows the site and counts; the master switch restores the page instantly; intensity and pause apply live", async () => {
  const page = await browser.context.newPage();
  await page.goto(YOUTUBE_URL);
  await settle(page);
  await page.bringToFront();
  const popup = await openPopup();
  await popup.waitForSelector(".stats", { timeout: 8000 });
  const stats = await popup.$$eval(".stats dd", (d) => d.map((x) => Number(x.textContent)));
  assert.equal(stats[0], 14, "read");
  assert.equal(stats[1], 8, "tucked away");
  assert.match(await popup.textContent(".site-line"), /Filtering YouTube/);
  assert.equal(await popup.locator(".hidden-list li").count(), 6, "the recent list (first six)");
  await popup.screenshot({ path: process.env.SIGNAL_SHOTS ? join(process.env.SIGNAL_SHOTS, "popup.png") : join(tmpdir(), "signal-popup.png") });

  // Off: everything back as the site sent it, at once.
  const t0 = Date.now();
  await popup.click('header [role="switch"]');
  await page.waitForFunction(() => !document.querySelector("[data-signal-state]") && !document.querySelector("[data-signal-mark]"), null, { timeout: 3000 });
  const restoreMs = Date.now() - t0;
  assert.ok(restoreMs < 1500, `restored in ${restoreMs} ms`);
  await popup.click('header [role="switch"]');
  await page.waitForFunction(() => document.querySelectorAll('[data-signal-state="collapse"]').length === 8, null, { timeout: 3000 });

  // Strict: mixed comments are dimmed too; the useful ones still show.
  await popup.click('.segmented button:has-text("Strict")');
  await sleep(600);
  const strict = await states(page);
  assert.ok(strict.filter((x) => x.gold === "keep").every((x) => x.state !== "collapse"), "strict never collapses a useful comment here");
  await popup.click('.segmented button:has-text("Gentle")');

  // Pause on this site.
  await popup.click('button:has-text("Pause here for an hour")');
  await page.waitForFunction(() => !document.querySelector("[data-signal-state]"), null, { timeout: 3000 });
  await popup.waitForSelector('button:has-text("Resume now")');
  await popup.click('button:has-text("Resume now")');
  await page.waitForFunction(() => document.querySelectorAll('[data-signal-state="collapse"]').length === 8, null, { timeout: 3000 });
  await popup.close();
  await page.close();
});

test("youtube navigation without a page load: the old video's decisions are cleared and the new video's comments analyzed", async () => {
  const page = await browser.context.newPage();
  await page.goto(YOUTUBE_URL);
  await settle(page);
  assert.ok((await states(page)).some((x) => x.state === "collapse"));
  // What YouTube does on navigation: pushState to the new video, replace the comments, fire yt-navigate-finish.
  await page.evaluate(({ url, html }) => {
    history.pushState({}, "", url);
    document.querySelector("#comments #contents").innerHTML = html;
    document.dispatchEvent(new Event("yt-navigate-finish"));
  }, { url: YOUTUBE_URL_2, html: youtubeThreads("t6", "sourdough01").join("") });
  await settle(page);
  const s = await states(page);
  assert.ok(s.length > 0 && s.every((x) => x.id.startsWith("t6-")), "only the new video's comments");
  assert.ok(s.every((x) => x.seen), "all analyzed");
  for (const x of s.filter((x) => x.gold === "keep")) assert.equal(x.visible, true, `${x.id} visible`);
  assert.deepEqual(s.filter((x) => x.state === "collapse").map((x) => x.id).sort(), s.filter((x) => x.gold === "filter").map((x) => x.id).sort());
  await page.close();
});

test("privacy: across every test, the extension made no request to any address", async () => {
  allRefused.push(...browser.refused);
  assert.deepEqual(allRefused, [], `refused requests: ${allRefused.join(", ")}`);
});

test("lifecycle: settings and corrections survive a browser restart and an upgrade to a new version (same extension ID)", async () => {
  await browser.worker.evaluate(async () => {
    const r = await chrome.storage.local.get(["signal.preferences"]);
    await chrome.storage.local.set({ "signal.preferences": { ...(r["signal.preferences"] ?? {}), intensity: "balanced", allowAuthors: ["youtube:user-t4-12"] } });
  });
  const id = browser.id;
  await browser.close();

  // Upgrade: build 0.1.1 from the same project (same extension/identity.json, so the same ID), load it in the same profile.
  execFileSync("npx", ["feltkit", "target:browser-extension", "--local", "--surface", "popup", "--version", "0.1.1", "--out", join(extension, "..", "signal-0.1.1"), "--no-zip"], { cwd: new URL("../..", import.meta.url).pathname, stdio: "pipe" });
  const upgraded = preparedExtension(join(extension, "..", "signal-0.1.1"));
  browser = await launch({ extension: upgraded, profile });
  assert.equal(browser.id, id, "same ID: the same extension, upgraded");
  assert.equal(await browser.worker.evaluate(() => chrome.runtime.getManifest().version), "0.1.1");
  const prefs = await storage();
  assert.equal(prefs.intensity, "balanced", "settings kept across restart and upgrade");
  assert.deepEqual(prefs.allowAuthors, ["youtube:user-t4-12"]);
  const page = await browser.context.newPage();
  await page.goto(YOUTUBE_URL);
  await settle(page);
  const s = await states(page);
  assert.equal(s.find((x) => x.id === "t4-12").visible, true, "an always-shown author's comment ('first') is shown");
  assert.equal(s.find((x) => x.id === "t4-06").visible, false, "filtering works after the upgrade");
  await page.close();
  rmrf(upgraded);
  rmrf(join(extension, "..", "signal-0.1.1"));
});

test("offline: with the browser's network switched off, Signal works exactly the same", async () => {
  await browser.context.setOffline(true);
  const page = await browser.context.newPage();
  await page.goto(REDDIT_URL);
  await settle(page);
  const s = await states(page);
  assert.deepEqual(s.filter((x) => x.state === "collapse").map((x) => x.id).sort(), ["t1-03", "t1-05", "t1-09", "t1-11"]);
  assert.deepEqual(browser.refused, []);
  await page.close();
  await browser.context.setOffline(false);
});
