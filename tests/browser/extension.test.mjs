/**
 * Signal as it runs: its FeltDB instance (`feltkit dev`, temporary state), the extension built against it with
 * `feltkit target:browser-extension --surface popup --instance <it>`, loaded unpacked in Chromium, signed in as the
 * dev user from the popup.
 *
 * Reddit and YouTube are served from fixtures at their real origins, for repeatable runs offline; the instance is let
 * through; every other request is refused and recorded, so "nothing goes anywhere else" is checked, not assumed.
 * tests/live/ runs the same kind of checks against the live sites. The one change to the build is the site grant in
 * the manifest, which a person gives with the popup's button and automation cannot click.
 *
 *   npm run test:browser
 */
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ARTICLE_PARAGRAPHS, youtubeThreads } from "./fixtures.mjs";
import { ARTICLE_URL, launch, notifyPage, pageStatus, preparedExtension, REDDIT_URL, rmrf, sleep, startInstance, states, YOUTUBE_URL, YOUTUBE_URL_2 } from "./harness.mjs";

const profile = mkdtempSync(join(tmpdir(), "signal-profile-"));
let instance;
let build;
let extension;
let browser;
const allRefused = [];

before(async () => {
  instance = await startInstance();
  build = instance.build();
  extension = preparedExtension(build);
  browser = await launch({ extension, profile, instance: instance.origin });
  // Sign in: the popup signs in as the first dev user on first open (development), and the extension keeps the session.
  const popup = await browser.context.newPage();
  await popup.goto(`chrome-extension://${browser.id}/popup.html`);
  for (let i = 0; i < 100 && !(await browser.session()); i++) await sleep(150);
  assert.match(String(await browser.session()), /^fks_/, "signed in, with a bearer session kept by the extension");
  await popup.close();
});
// A test that fails before closing its tabs must not leave them for the next one: tabs are found by address.
afterEach(async () => {
  for (const p of browser?.context.pages() ?? []) if (/^https?:/.test(p.url())) await p.close().catch(() => undefined);
});
after(async () => {
  await browser?.close();
  await instance?.stop();
  for (const dir of [extension, build, profile]) if (dir) rmrf(dir);
});

/** The signed-in person's preferences, on the instance. */
const stored = async () => instance.invoke(await browser.session(), "preferences.get");
const call = async (capability, input) => instance.invoke(await browser.session(), capability, input);

const settle = async (page, ms = 2500) => {
  await page.waitForFunction(() => document.querySelectorAll("[data-eval]").length > 0 && [...document.querySelectorAll("[data-eval]")].every((e) => e.hasAttribute("data-signal-seen")), null, { timeout: 15000 });
  await sleep(ms);
};
const hiddenIds = (s) => s.filter((x) => x.hidden).map((x) => x.id).sort();
const goldFilter = (s) => s.filter((x) => x.gold === "filter").map((x) => x.id).sort();
const ads = (page) => page.$$eval("[data-ad]", (els) => Object.fromEntries(els.map((e) => [e.getAttribute("data-ad"), { state: e.getAttribute("data-signal-t"), rendered: e.getClientRects().length > 0 }])));
/** The line Signal adds above the comments, once it says what is expected (it is redrawn on the next animation frame). */
const summary = async (page, expected) => {
  const read = () => page.$eval("[data-signal-summary]", (h) => h.shadowRoot.querySelector(".text").textContent);
  for (let i = 0; i < 40 && !expected.test(await read()); i++) await sleep(50);
  return read();
};
const summaryButton = (page, name) => page.locator("[data-signal-summary]").locator("button", { hasText: name });

/**
 * The popup, opened as its own unfocused window so the fixture tab stays the last-focused window's active tab. A
 * person opens it from the window they are in: that window is focused first (an earlier popup may have had focus).
 */
async function openPopup(page) {
  if (page) await browser.worker.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url });
    await chrome.windows.update(tab.windowId, { focused: true });
    await chrome.tabs.update(tab.id, { active: true });
  }, page.url());
  const pagePromise = browser.context.waitForEvent("page");
  await browser.worker.evaluate(() => chrome.windows.create({ url: chrome.runtime.getURL("popup.html"), type: "popup", focused: false, width: 380, height: 700 }));
  const popup = await pagePromise;
  await popup.waitForSelector(".popup header");
  return popup;
}

test("reddit: low-value comments leave the layout, useful ones and the thread's shape stay, ads are removed, a product mention is not an ad", async () => {
  const page = await browser.context.newPage();
  await page.goto(REDDIT_URL);
  await settle(page);
  const s = await states(page);
  assert.equal(s.length, 13, "every comment, including the two that arrived after load");
  assert.ok(s.every((x) => x.seen), "all analyzed");
  for (const x of s.filter((x) => x.gold === "keep")) assert.equal(x.visible, true, `${x.id} (useful) is visible`);
  assert.deepEqual(hiddenIds(s), goldFilter(s), "exactly the low-value comments, incl. one loaded later");
  // Whitespace: a hidden comment without replies takes no space at all.
  for (const x of s.filter((x) => x.hidden && !["t1-03", "t1-01"].includes(x.id))) assert.equal(x.height, 0, `${x.id} takes no space`);
  // A useful reply under a hidden comment is still there, and still visible: only the parent's own parts are hidden.
  const reply = await page.$eval('[data-eval="t1-04"]', (el) => ({ parent: el.parentElement.closest("shreddit-comment")?.getAttribute("data-eval"), visible: el.querySelector(':scope > div[slot="comment"]').getClientRects().length > 0 }));
  assert.deepEqual(reply, { parent: "t1-03", visible: true });
  assert.equal(await page.$eval('[data-eval="t1-03"]', (el) => el.getAttribute("data-signal-t")), null, "the comment with a reply is not hidden whole");
  // Ads: the in-thread ad and the sidebar ad are out of the layout; the community info beside it is not.
  assert.deepEqual(await ads(page), { "reddit-comments": { state: "remove", rendered: false }, "reddit-sidebar": { state: "remove", rendered: false } });
  assert.equal(await page.$eval("#community-info", (el) => el.getClientRects().length > 0), true);
  assert.equal(s.find((x) => x.id === "t1-brand").state, "show", "naming Synology, Dell and Proxmox does not make a comment an ad");
  assert.equal(await page.$eval("shreddit-post", (el) => el.getAttribute("data-signal-seen")), "reddit:t3_abc123", "the post is a unit too");
  assert.match(await summary(page, /Signal tidied this page: 4 comments hidden, 2 ads removed\./), /Signal tidied this page: 4 comments hidden, 2 ads removed\./);
  await page.close();
});

test("youtube: comments, replies and late batches are cleaned; ads beside the player and in the sidebar go; the player and recommendations are untouched", async () => {
  const page = await browser.context.newPage();
  await page.goto(YOUTUBE_URL);
  await settle(page);
  const s = await states(page);
  assert.equal(s.length, 14);
  for (const x of s.filter((x) => x.gold === "keep")) assert.equal(x.visible, true, `${x.id} (useful) is visible`);
  assert.deepEqual(hiddenIds(s), goldFilter(s), "exactly the gold low-value comments");
  // t4-01 has a useful reply (t4-14): the comment's own part is hidden, the thread and the reply stay.
  assert.equal(s.find((x) => x.id === "t4-14").visible, true);
  assert.equal(await page.$eval('[data-thread="t4-01"]', (el) => el.getAttribute("data-signal-t")), null);
  for (const x of s.filter((x) => x.hidden && x.id !== "t4-01")) assert.equal(x.height, 0, `${x.id}'s thread takes no space`);
  const a = await ads(page);
  assert.deepEqual(a["player-ads"], { state: "remove", rendered: false });
  assert.deepEqual(a.sidebar, { state: "remove", rendered: false });
  assert.equal(a["in-player"].state, null, "nothing inside the player is touched");
  assert.equal(await page.$$eval("[data-rec]", (els) => els.filter((e) => e.getClientRects().length > 0 && !e.hasAttribute("data-signal-t")).length), 3, "recommendations stay, a product review included");
  await page.click("#play");
  assert.equal(await page.$eval("#play", (b) => b.dataset.clicked), "1", "the player's controls still work");
  await page.close();
});

test("a collapsed item can be explained, revealed and hidden again; the site's nodes are never removed", async () => {
  const page = await browser.context.newPage();
  await page.goto(YOUTUBE_URL);
  await settle(page);
  const id = (await states(page)).find((x) => x.state === "collapse" && x.marked && x.id !== "t4-01").id;
  const mark = page.locator(`[data-thread="${id}"] ~ [data-signal-mark], [data-signal-mark]:has(+ [data-thread="${id}"])`).first();
  await mark.locator("button", { hasText: "Why?" }).click();
  const panel = await mark.evaluate((m) => m.shadowRoot.querySelector(".panel").innerText);
  assert.match(panel, /Likely low-value/);
  assert.match(panel, /Confidence\s+(high|medium)/);
  await mark.locator(".row button", { hasText: /^Show$/ }).click();
  assert.equal((await states(page)).find((x) => x.id === id).visible, true, "revealed");
  await mark.locator(".panel button", { hasText: "Hide again" }).click();
  assert.equal((await states(page)).find((x) => x.id === id).visible, false, "hidden again");
  assert.equal(await page.$$eval("[data-eval]", (els) => els.length), 14, "every comment element is still in the page");
  await page.close();
});

test("show everything and undo, from the line Signal adds above the comments", async () => {
  const page = await browser.context.newPage();
  await page.goto(YOUTUBE_URL);
  await settle(page);
  const commentsHeight = () => page.$eval("ytd-comments", (el) => el.getBoundingClientRect().height);
  const cleaned = await commentsHeight();
  await summaryButton(page, "Show all").click();
  let s = await states(page);
  assert.ok(s.every((x) => x.visible), "every comment shows");
  assert.equal((await ads(page)).sidebar.rendered, true, "ads too");
  assert.match(await summary(page, /Showing everything Signal hid/), /Showing everything Signal hid/);
  const everything = await commentsHeight();
  assert.ok(everything > cleaned + 200, `the cleaned page is shorter: ${cleaned} px vs ${everything} px with everything`);
  await summaryButton(page, "Hide again").click();
  s = await states(page);
  assert.deepEqual(hiddenIds(s).filter((i) => !s.find((x) => x.id === i).visible), goldFilter(s), "hidden again, the same set");
  // Undo restores the most recent change; the next undo the one before.
  const before = (await pageStatus(browser, page)).changes.filter((c) => !c.revealed);
  await summaryButton(page, "Undo").click();
  const afterUndo = (await pageStatus(browser, page)).changes;
  assert.equal(afterUndo.find((c) => c.key === before[0].key).revealed, true);
  assert.equal(afterUndo.filter((c) => c.revealed).length, 1);
  await page.close();
});

test("consecutive collapsed comments share one note, and that note restores the run", async () => {
  const page = await browser.context.newPage();
  await page.goto(YOUTUBE_URL);
  await settle(page);
  // Make three neighbours collapse together: generic praise, posted in a row by the site (a late batch).
  await page.evaluate(() => {
    const t = (i, text) => `<ytd-comment-thread-renderer data-thread="run-${i}"><ytd-comment-view-model id="comment" data-eval="run-${i}" data-gold="filter"><div id="body"><div id="main"><div id="header"><a id="author-text" href="/@r${i}"><span>@r${i}</span></a><span id="published-time-text"><a href="/watch?v=aircAruvnKk&amp;lc=Ugxrun${i}">1 day ago</a></span></div><div id="expander"><yt-attributed-string id="content-text"><span>${text}</span></yt-attributed-string></div></div></div></ytd-comment-view-model></ytd-comment-thread-renderer>`;
    document.querySelector("#comments #contents").insertAdjacentHTML("beforeend", t(1, "Nice video, keep it up") + t(2, "Wonderful work as always") + t(3, "Very helpful video, thanks for sharing"));
  });
  await settle(page, 2000);
  const notes = await page.$$eval("[data-signal-mark]:not([data-signal-summary])", (ms) => ms.filter((m) => m.getClientRects().length > 0).map((m) => m.shadowRoot.querySelector(".why")?.textContent ?? ""));
  assert.ok(notes.includes("Signal tucked away 3 comments here"), `one note for the run: ${JSON.stringify(notes)}`);
  const run = page.locator("[data-signal-mark]", { has: page.locator("text=never") }).first();
  void run;
  await page.evaluate(() => [...document.querySelectorAll("[data-signal-mark]")].find((m) => m.shadowRoot?.querySelector(".why")?.textContent === "Signal tucked away 3 comments here").shadowRoot.querySelector(".row button:last-child").click());
  await sleep(200);
  const s = await states(page);
  assert.ok(["run-1", "run-2", "run-3"].every((id) => s.find((x) => x.id === id).visible), "the whole run is back");
  await page.close();
});

test("the site recycles an element for another comment: Signal notices, puts it back, and judges the new comment", async () => {
  const page = await browser.context.newPage();
  await page.goto(YOUTUBE_URL);
  await settle(page);
  assert.equal((await states(page)).find((x) => x.id === "t4-06").hidden, true);
  // What YouTube does when it reuses a renderer: same element, new permalink and text.
  await page.evaluate(() => {
    const el = document.querySelector('[data-eval="t4-06"]');
    el.querySelector("#published-time-text a").setAttribute("href", "/watch?v=aircAruvnKk&lc=UgxRECYCLED");
    el.querySelector("#content-text span").textContent = "At 7:40 the sigmoid is replaced by ReLU in practice because its gradient does not vanish for positive inputs; the original 1989 LeCun paper used tanh.";
    el.setAttribute("data-gold", "keep");
    el.parentElement.appendChild(document.createElement("span")); // the mutation YouTube's re-render makes
  });
  await page.waitForFunction(() => document.querySelector('[data-eval="t4-06"]').getAttribute("data-signal-seen") === "youtube:UgxRECYCLED", null, { timeout: 5000 });
  await sleep(600);
  const x = (await states(page)).find((x) => x.id === "t4-06");
  assert.equal(x.visible, true, "the new, useful comment shows");
  assert.equal(x.state, "show");
  await page.close();
});

test("unchanged content is never processed twice: unrelated page changes cost no assessments", async () => {
  const page = await browser.context.newPage();
  await page.goto(YOUTUBE_URL);
  await settle(page);
  const before = (await pageStatus(browser, page)).work;
  for (let i = 0; i < 10; i++) {
    await page.evaluate((i) => document.body.insertAdjacentHTML("beforeend", `<div class="ticker">update ${i}</div>`), i);
    await sleep(120);
  }
  await sleep(800);
  const afterWork = (await pageStatus(browser, page)).work;
  assert.equal(afterWork.assessed, before.assessed, "no comment assessed again");
  assert.equal(afterWork.taken, before.taken, "no comment taken in again");
  assert.ok(afterWork.scans - before.scans <= 10, `mutations were batched into ${afterWork.scans - before.scans} scans`);
  await page.close();
});

test("corrections: 'wrongly filtered' shows the item and is kept; twice switches a rule off; 'right call' is recorded", async () => {
  const page = await browser.context.newPage();
  await page.goto(YOUTUBE_URL);
  await settle(page);
  assert.equal((await pageStatus(browser, page)).account, "signed-in", "the page has the person's own preferences, from the instance");
  const correct = async (id, button) => {
    await page.evaluate(({ id, button }) => {
      const el = document.querySelector(`[data-eval="${id}"]`);
      const thread = el.closest("ytd-comment-thread-renderer");
      const mark = [el.previousElementSibling, thread?.previousElementSibling].find((m) => m?.hasAttribute("data-signal-mark"));
      const root = mark.shadowRoot;
      root.querySelector(".panel").hidden = false;
      [...root.querySelectorAll(".panel button")].find((b) => b.textContent === button).click();
    }, { id, button });
    await sleep(300);
  };
  await correct("t4-01", "Wrongly filtered"); // "Great video! 🔥": generic praise
  let prefs = await stored();
  assert.equal(prefs.corrections.length, 1);
  assert.equal(prefs.corrections[0].itemKey, "youtube:Ugxt401");
  assert.ok(prefs.keep.includes("youtube:Ugxt401"));
  assert.deepEqual(Object.keys(prefs.mutedRules), [], "one correction switches nothing off");
  await correct("t4-03", "Wrongly filtered"); // "Amazing content as always, keep it up!": generic praise again
  prefs = await stored();
  assert.ok(prefs.mutedRules["generic.praise"], "the second correction naming generic.praise switches it off, with a reason");
  assert.match(prefs.mutedRules["generic.praise"].reason, /You marked 2 items/);
  await correct("t4-12", "Right call");
  prefs = await stored();
  assert.equal(prefs.corrections.find((c) => c.itemKey === "youtube:Ugxt412").verdict, "correctly-filtered");
  assert.ok(!prefs.keep.includes("youtube:Ugxt412"), "a right call keeps the item hidden");

  await page.reload();
  await settle(page);
  const s = await states(page);
  assert.equal(s.find((x) => x.id === "t4-01").visible, true, "the corrected item stays shown after reload");
  assert.equal(s.find((x) => x.id === "t4-02").visible, false, "'Great video!!' is still a repeat of t4-01, so it stays hidden");
  assert.equal(s.find((x) => x.id === "t4-06").visible, false, "bait is unaffected by the generic-praise correction");

  // Everything undone on the instance (as Settings would), and the page told so (as the popup does): it applies at once.
  await call("preferences.replace", { preferences: { ...(await stored()), mutedRules: {}, corrections: [], keep: [] } });
  await notifyPage(browser, page);
  await sleep(800);
  assert.equal((await states(page)).find((x) => x.id === "t4-01").visible, false, "restored rules apply at once, without a reload");
  assert.equal((await pageStatus(browser, page)).unrecorded, 0, "every piece of feedback reached the instance");
  await page.close();
});

test("popup: counts, show everything, undo, per-site ads switch (page and network), master switch, intensity and pause", async () => {
  const page = await browser.context.newPage();
  await page.goto(YOUTUBE_URL);
  await settle(page);
  await page.bringToFront();
  const popup = await openPopup(page);
  await popup.waitForSelector(".stats", { timeout: 8000 });
  const stats = await popup.$$eval(".stats dd", (d) => d.map((x) => Number(x.textContent)));
  assert.deepEqual(stats, [14, 8, 3], "read, hidden, ads");
  assert.match(await popup.textContent(".site-line"), /Filtering YouTube/);
  assert.equal(await popup.locator(".hidden-list li").count(), 6, "the recent list (first six)");
  await popup.screenshot({ path: process.env.SIGNAL_SHOTS ? join(process.env.SIGNAL_SHOTS, "popup.png") : join(tmpdir(), "signal-popup.png") });

  await popup.click('button:has-text("Show everything")');
  await page.waitForFunction(() => document.documentElement.hasAttribute("data-signal-showall"), null, { timeout: 3000 });
  await popup.click('button:has-text("Hide again")');
  await page.waitForFunction(() => !document.documentElement.hasAttribute("data-signal-showall"), null, { timeout: 3000 });

  // Ads off on this site: the page's ads come back and the browser lets the site's requests through.
  await popup.click('[aria-label="Remove ads on www.youtube.com"]');
  await page.waitForFunction(() => document.querySelector('[data-ad="sidebar"]').getClientRects().length > 0, null, { timeout: 3000 });
  assert.equal((await states(page)).filter((x) => x.hidden).length, 8, "comments are still cleaned");
  const dynamic = await browser.worker.evaluate(() => chrome.declarativeNetRequest.getDynamicRules());
  assert.deepEqual(dynamic.map((r) => [r.action.type, r.condition.requestDomains]), [["allowAllRequests", ["www.youtube.com"]]]);
  await popup.click('[aria-label="Remove ads on www.youtube.com"]');
  await page.waitForFunction(() => document.querySelector('[data-ad="sidebar"]').getClientRects().length === 0, null, { timeout: 3000 });
  assert.deepEqual(await browser.worker.evaluate(() => chrome.declarativeNetRequest.getDynamicRules()), []);

  // Off: everything back as the site sent it, at once.
  const t0 = Date.now();
  await popup.click('header [role="switch"]');
  await page.waitForFunction(() => !document.querySelector("[data-signal-t]") && ![...document.querySelectorAll("[data-signal-mark]")].some((m) => m.getClientRects().length > 0), null, { timeout: 3000 });
  const restoreMs = Date.now() - t0;
  assert.ok(restoreMs < 1500, `restored in ${restoreMs} ms`);
  assert.deepEqual(await browser.worker.evaluate(() => chrome.declarativeNetRequest.getEnabledRulesets()), [], "network blocking off too");
  await popup.click('header [role="switch"]');
  await page.waitForFunction(() => document.querySelectorAll("[data-signal-t]").length >= 10, null, { timeout: 3000 });
  const rulesetsOn = async () => {
    for (let i = 0; i < 30; i++) {
      const on = (await browser.worker.evaluate(() => chrome.declarativeNetRequest.getEnabledRulesets())).sort();
      if (on.length === 2) return on;
      await sleep(100);
    }
    return [];
  };
  assert.deepEqual(await rulesetsOn(), ["ads", "trackers"], "network blocking back on");

  await popup.click('.segmented button:has-text("Strict")');
  await sleep(600);
  assert.ok((await states(page)).filter((x) => x.gold === "keep").every((x) => !x.hidden), "strict never hides a useful comment here");
  await popup.click('.segmented button:has-text("Gentle")');

  await popup.click('button:has-text("Pause here for an hour")');
  await page.waitForFunction(() => !document.querySelector("[data-signal-t]"), null, { timeout: 3000 });
  await popup.waitForSelector('button:has-text("Resume now")');
  await popup.click('button:has-text("Resume now")');
  await page.waitForFunction(() => document.querySelectorAll("[data-signal-t]").length >= 10, null, { timeout: 3000 });
  await popup.close();
  await page.close();
});

const norm = (t) => t.replace(/\s+/g, " ").trim();
const readerView = (page) =>
  page.evaluate(() => {
    const host = document.querySelector("[data-signal-reader]");
    if (!host) return null;
    const r = host.shadowRoot;
    return {
      kind: host.getAttribute("data-signal-reader"),
      label: r.querySelector(".bar .label").textContent,
      title: r.querySelector("h1")?.textContent,
      meta: r.querySelector(".meta")?.textContent,
      text: r.querySelector("main").textContent,
      links: [...r.querySelectorAll("main a")].map((a) => a.getAttribute("href")),
      images: [...r.querySelectorAll("main img")].map((i) => i.getAttribute("src")),
      unsafe: r.querySelectorAll("main script, main form, main input, main iframe, main [onclick], main [style]:not(.c):not(details)").length,
      comments: [...r.querySelectorAll("main .c")].map((c) => ({ key: c.dataset.key, hidden: c.tagName === "DETAILS", open: c.open === true, indent: parseInt(c.style.marginLeft) || 0, text: c.textContent })),
    };
  });

test("reading view, any site: the article alone, verbatim, labelled as reconstructed; the page itself is untouched", async () => {
  const page = await browser.context.newPage();
  await page.goto(ARTICLE_URL);
  await sleep(800);
  await page.evaluate(() => (window.__pwned = null)); // the page's own hostile markup has run in the page by now
  const original = await page.evaluate(() => document.body.innerHTML);
  await page.bringToFront();
  const popup = await openPopup(page);
  await popup.waitForSelector('.reader button:has-text("Reading view")', { timeout: 8000 });
  assert.match(await popup.textContent(".site"), /Signal cleans Reddit and YouTube/);
  await popup.click('.reader button:has-text("Reading view")');
  await page.waitForSelector("[data-signal-reader]", { timeout: 5000 });
  const v = await readerView(page);
  assert.equal(v.kind, "article");
  assert.match(v.label, /reconstructed by Signal from this page, nothing added or reworded/);
  assert.equal(v.title, "Eastside library reopens with a new reading room");
  assert.match(v.meta, /Lena Marsh/);
  assert.match(v.meta, /Riverside Gazette/);
  for (const p of ARTICLE_PARAGRAPHS) assert.ok(norm(v.text).includes(norm(p)), `paragraph kept word for word: ${p.slice(0, 40)}`);
  assert.ok(v.links.includes("https://news.example.org/grants/historic-preservation"), "links kept, made absolute");
  assert.ok(v.images.includes("https://news.example.org/img/eastside-roof.jpg"), "images kept");
  for (const chrome of ["Advertisement", "Refinance today", "Most read", "Sign up", "We use cookies", "Hearing aids"]) assert.ok(!v.text.includes(chrome), `left out: ${chrome}`);
  assert.equal(v.unsafe, 0, "no scripts, forms, frames, handlers or inline styles copied");
  assert.ok(v.text.includes("the annual report"), "hostile markup's text is kept");
  assert.ok(v.links.every((h) => /^https:\/\//.test(h)), `only http(s) links: ${v.links.join(" ")}`);
  assert.equal(await page.evaluate(() => [...document.querySelector("[data-signal-reader]").shadowRoot.querySelectorAll("*")].some((e) => [...e.attributes].some((a) => a.name.startsWith("on")))), false, "no event handlers");
  assert.equal(await page.evaluate(() => window.__pwned ?? null), null, "nothing in the page's content ran in the view");
  assert.equal(await page.evaluate(() => document.body.innerHTML), original, "the page underneath is exactly as it was");
  // (After the comparison: Playwright's screenshot itself sets style="" on inputs to hide the caret.)
  await page.screenshot({ path: process.env.SIGNAL_SHOTS ? join(process.env.SIGNAL_SHOTS, "reader-article.png") : join(tmpdir(), "signal-reader-article.png") });
  await page.keyboard.press("Escape");
  assert.equal(await page.$("[data-signal-reader]"), null, "Escape returns to the original");
  await popup.close();
  await page.close();
});

test("discussion view on a Reddit thread: the thread's nesting, low-value comments folded under their reason, no ads", async () => {
  const page = await browser.context.newPage();
  await page.goto(REDDIT_URL);
  await settle(page);
  const ids = await page.$$eval("shreddit-comment[data-eval]", (els) => Object.fromEntries(els.map((e) => [e.getAttribute("data-eval"), `reddit:${e.getAttribute("thingid")}`])));
  const s = await states(page);
  await page.bringToFront();
  const popup = await openPopup(page);
  await popup.click('.reader button:has-text("Reading view")');
  await page.waitForSelector('[data-signal-reader="discussion"]', { timeout: 5000 });
  const v = await readerView(page);
  assert.match(v.label, /Discussion view · reconstructed by Signal/);
  assert.equal(v.comments.length, Object.keys(ids).length, "every comment, in the page's order");
  const byId = Object.fromEntries(Object.entries(ids).map(([id, key]) => [id, v.comments.find((c) => c.key === key)]));
  for (const x of s.filter((x) => x.id in ids)) {
    assert.equal(byId[x.id].hidden, x.hidden, `${x.id}: folded in the view exactly when hidden on the page`);
    if (x.hidden) assert.match(byId[x.id].text, /hidden by Signal \(/);
    assert.equal(byId[x.id].open, false);
  }
  assert.ok(byId["t1-04"].indent > byId["t1-03"].indent, "a reply is indented under its parent");
  assert.ok(!/Promoted|Sponsored/.test(v.text), "the ads are not in the view");
  await page.screenshot({ path: process.env.SIGNAL_SHOTS ? join(process.env.SIGNAL_SHOTS, "reader-discussion.png") : join(tmpdir(), "signal-reader-discussion.png") });
  await page.evaluate(() => [...document.querySelector("[data-signal-reader]").shadowRoot.querySelectorAll("button")].find((b) => b.textContent === "Back to the original").click());
  assert.equal(await page.$("[data-signal-reader]"), null);
  assert.equal((await states(page)).filter((x) => x.hidden).length, s.filter((x) => x.hidden).length, "the cleaned page is as it was");
  await popup.close();
  await page.close();
});

test("no reading view on YouTube: the page is cleaned in place so the player keeps working", async () => {
  const page = await browser.context.newPage();
  await page.goto(YOUTUBE_URL);
  await settle(page, 500);
  await page.bringToFront();
  const popup = await openPopup(page);
  await popup.waitForSelector(".stats", { timeout: 8000 });
  assert.equal(await popup.locator(".reader button").count(), 0);
  await popup.close();
  await page.close();
});

test("network rules: EasyList and EasyPrivacy are enabled; ad and tracker requests match, the sites' own content does not", async () => {
  const outcome = await browser.worker.evaluate(async () => {
    const m = async (url, initiator, type) => (await chrome.declarativeNetRequest.testMatchOutcome({ url, initiator, type, tabId: -1 })).matchedRules.map((r) => r.rulesetId);
    return {
      rulesets: (await chrome.declarativeNetRequest.getEnabledRulesets()).sort(),
      adsense: await m("https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js", "https://example.org", "script"),
      doubleclick: await m("https://googleads.g.doubleclick.net/pagead/id", "https://www.youtube.com", "xmlhttprequest"),
      analytics: await m("https://www.google-analytics.com/analytics.js", "https://example.org", "script"),
      video: await m("https://rr1---sn-abc.googlevideo.com/videoplayback?x=1", "https://www.youtube.com", "media"),
      api: await m("https://www.youtube.com/youtubei/v1/next", "https://www.youtube.com", "xmlhttprequest"),
      reddit: await m("https://www.reddit.com/svc/shreddit/comments/x", "https://www.reddit.com", "xmlhttprequest"),
    };
  });
  assert.deepEqual(outcome.rulesets, ["ads", "trackers"]);
  assert.deepEqual(outcome.adsense, ["ads"]);
  assert.deepEqual(outcome.doubleclick, ["ads"]);
  assert.deepEqual(outcome.analytics, ["trackers"]);
  assert.deepEqual([outcome.video, outcome.api, outcome.reddit], [[], [], []]);
});

test("youtube navigation without a page load: the old video's changes are undone and the new video's comments cleaned", async () => {
  const page = await browser.context.newPage();
  await page.goto(YOUTUBE_URL);
  await settle(page);
  assert.ok((await states(page)).some((x) => x.hidden));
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
  assert.deepEqual(hiddenIds(s), goldFilter(s));
  await page.close();
});

test("privacy: across every test, the extension made no request to any address but Signal's own instance", async () => {
  allRefused.push(...browser.refused);
  assert.deepEqual(allRefused, [], `refused requests: ${allRefused.join(", ")}`);
  assert.ok(browser.toInstance.length > 0, "the popup talked to the instance");
  for (const r of browser.toInstance) assert.match(r.path, /^\/(api|appport)\//, `only the application's API: ${r.path}`);
  // Page content stays in the page: what the instance holds is settings and feedback, each with at most 80 characters.
  const prefs = await stored();
  for (const c of prefs.corrections) assert.ok(c.excerpt.length <= 80);
});

test("lifecycle: settings survive a browser restart and an upgrade to a new version (same extension ID)", async () => {
  const { schema: _s, corrections: _c, ...settings } = await stored();
  await call("preferences.save", { settings: { ...settings, intensity: "balanced", allowAuthors: ["youtube:user-t4-12"] } });
  const id = browser.id;
  const session = await browser.session();
  await browser.close();
  const next = instance.build("--version", "0.1.1");
  const upgraded = preparedExtension(next);
  browser = await launch({ extension: upgraded, profile, instance: instance.origin });
  assert.equal(browser.id, id, "same ID: the same extension, upgraded");
  assert.equal(await browser.worker.evaluate(() => chrome.runtime.getManifest().version), "0.1.1");
  assert.equal(await browser.session(), session, "still signed in, with the same session");
  const prefs = await stored();
  assert.equal(prefs.intensity, "balanced", "settings kept across restart and upgrade");
  assert.deepEqual(prefs.allowAuthors, ["youtube:user-t4-12"]);
  const page = await browser.context.newPage();
  await page.goto(YOUTUBE_URL);
  await settle(page);
  const s = await states(page);
  assert.equal(s.find((x) => x.id === "t4-12").visible, true, "an always-shown author's comment ('first') is shown");
  assert.equal(s.find((x) => x.id === "t4-06").visible, false, "cleaning works after the upgrade");
  await page.close();
  rmrf(upgraded);
  rmrf(next);
});

test("offline: with the browser's network switched off (the instance too), Signal still cleans, with the defaults, and says why", async () => {
  await browser.context.setOffline(true);
  const page = await browser.context.newPage();
  await page.goto(REDDIT_URL);
  await settle(page);
  const s = await states(page);
  assert.deepEqual(hiddenIds(s), goldFilter(s));
  assert.equal((await pageStatus(browser, page)).account, "unreachable");
  assert.deepEqual(browser.refused, []);
  await page.close();
  await browser.context.setOffline(false);
});
