/**
 * Fixture pages in Reddit's and YouTube's markup, filled from the held-out evaluation threads, for repeatable tests
 * offline (tests/live/ runs the same checks on the live sites). Served at the real origins (request routing).
 *
 * YouTube's markup follows the live site as checked on 2026-12-16: ytd-comment-thread-renderer >
 * ytd-comment-view-model#comment + div#replies > ytd-comment-replies-renderer (only when there are replies),
 * #content-text, comments inside ytd-item-section-renderer#sections > #contents. Its ad components (sidebar ad slot,
 * #player-ads) follow YouTube's component names; Reddit's (shreddit-comments-page-ad, shreddit-sidebar-ad) and its
 * comment markup follow Reddit's as known, unverified live (Reddit blocks the environment).
 */
import { readFileSync } from "node:fs";

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const paras = (text) => text.split(/\n+/).map((p) => `<p>${esc(p)}</p>`).join("");
const data = JSON.parse(readFileSync(new URL("../../eval/test.json", import.meta.url), "utf8"));
export const thread = (id) => data.threads.find((t) => t.id === id);

/** Reddit thread t1, with replies: a kept comment under a filtered one, a filtered reply under a kept one. */
export function redditPage() {
  const t = thread("t1");
  const by = Object.fromEntries(t.items.map((i) => [i.id, i]));
  const replies = { "t1-03": ["t1-04"], "t1-01": ["t1-09", "t1-12"] };
  const nested = new Set(Object.values(replies).flat());
  const comment = (id, depth, parent) =>
    `<shreddit-comment thingid="t1_${id.replace("-", "")}" author="user_${id.replace("-", "")}" depth="${depth}" postid="t3_abc123" ${parent ? `parentid="t1_${parent.replace("-", "")}"` : ""} data-gold="${by[id].label}" data-eval="${id}">
      <div slot="commentMeta"><a href="/user/x">user_${id}</a></div>
      <div slot="comment" id="t1_${id.replace("-", "")}-comment-rtjson-content">${paras(by[id].text)}</div>
      <div slot="actionRow"><button>Reply</button></div>
      ${(replies[id] ?? []).map((r) => comment(r, depth + 1, id)).join("")}
    </shreddit-comment>`;
  // A comment that names products and brands: ordinary content, not an ad.
  const brandComment = `<shreddit-comment thingid="t1_brand" author="user_brand" depth="0" postid="t3_abc123" data-gold="keep" data-eval="t1-brand">
      <div slot="commentMeta"><a href="/user/x">user_brand</a></div>
      <div slot="comment"><p>I moved from a Synology DS920+ to a used Dell OptiPlex 7060 running Proxmox. Postgres runs much better on the NVMe; the Synology's HDD array was the bottleneck at ~120 IOPS.</p></div>
      <div slot="actionRow"><button>Reply</button></div>
    </shreddit-comment>`;
  const top = t.items.filter((i) => !nested.has(i.id) && !["t1-10", "t1-11"].includes(i.id)).map((i) => comment(i.id, 0));
  top.splice(3, 0, `<shreddit-comments-page-ad data-ad="reddit-comments"><div class="promoted-label">Promoted</div><a href="https://ads.example/click">Try BrandCloud Postgres, 50% off</a></shreddit-comments-page-ad>`);
  top.splice(5, 0, brandComment);
  const later = ["t1-10", "t1-11"].map((id) => comment(id, 0));
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(t.title)} : r/selfhosted</title></head><body>
  <main>
    <shreddit-post id="t3_abc123" post-title="${esc(t.title)}" author="op_user" permalink="/r/selfhosted/comments/abc123/postgres/">
      <h1 slot="title">${esc(t.title)}</h1>
      <div slot="text-body"><p>${esc(t.body)}</p></div>
    </shreddit-post>
    <shreddit-comment-tree id="tree">${top.join("")}</shreddit-comment-tree>
  </main>
  <aside id="right-sidebar-container"><shreddit-sidebar-ad data-ad="reddit-sidebar"><span>Advertisement</span><a href="https://ads.example/2">Hosting deal</a></shreddit-sidebar-ad><div id="community-info">r/selfhosted: a place to share alternatives to popular online services.</div></aside>
  <script>
    // Like Reddit's "load more comments": more arrive after the page has rendered.
    const later = ${JSON.stringify(later)};
    setTimeout(() => later.forEach((html) => document.getElementById("tree").insertAdjacentHTML("beforeend", html)), 1500);
  </script></body></html>`;
}

/** YouTube comment threads (each an ytd-comment-thread-renderer), as HTML strings. */
export function youtubeThreads(threadId, videoId) {
  const t = thread(threadId);
  const by = Object.fromEntries(t.items.map((i) => [i.id, i]));
  const replies = { "t4-07": ["t4-08"], "t4-01": ["t4-14"] };
  const nested = new Set(Object.values(replies).flat());
  const view = (id, isThreadMain) =>
    `<ytd-comment-view-model ${isThreadMain ? 'id="comment"' : ""} class="style-scope" data-gold="${by[id].label}" data-eval="${id}">
      <div id="body"><div id="main">
        <div id="header"><a id="author-text" href="/@u${id}"><span>@user-${id}</span></a>
          <span id="published-time-text"><a href="/watch?v=${videoId}&amp;lc=Ugx${id.replace("-", "")}">2 days ago</a></span></div>
        <div id="expander"><yt-attributed-string id="content-text"><span>${esc(by[id].text)}</span></yt-attributed-string></div>
        <div id="toolbar"><button>Reply</button></div>
      </div></div>
    </ytd-comment-view-model>`;
  const threadHtml = (id) => `<ytd-comment-thread-renderer data-thread="${id}">${view(id, true)}${replies[id] ? `<div id="replies"><ytd-comment-replies-renderer><div id="contents">${replies[id].map((r) => view(r, false)).join("")}</div></ytd-comment-replies-renderer></div>` : ""}</ytd-comment-thread-renderer>`;
  return t.items.filter((i) => !nested.has(i.id)).map((i) => threadHtml(i.id));
}

/** YouTube watch page, comments arriving in two batches (YouTube loads them on scroll). */
export function youtubePage(threadId = "t4", videoId = "aircAruvnKk") {
  const t = thread(threadId);
  const top = youtubeThreads(threadId, videoId);
  const first = top.slice(0, 7);
  const second = top.slice(7);
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(t.title)} - YouTube</title></head><body>
  <ytd-app><ytd-watch-flexy>
    <ytd-watch-metadata><div id="title"><h1 class="ytd-watch-metadata"><yt-formatted-string>${esc(t.title)}</yt-formatted-string></h1></div></ytd-watch-metadata>
    <div id="player"><div id="movie_player" class="html5-video-player"><button id="play" onclick="this.dataset.clicked=Number(this.dataset.clicked||0)+1">Play</button><div class="ytp-ad-module"><ytd-ad-slot-renderer data-ad="in-player">player ad UI</ytd-ad-slot-renderer></div></div></div>
    <div id="player-ads" data-ad="player-ads"><ytd-player-legacy-desktop-watch-ads-renderer><div>Ad · Shop now</div></ytd-player-legacy-desktop-watch-ads-renderer></div>
    <ytd-comments id="comments"><ytd-item-section-renderer id="sections"><div id="header">Comments</div><div id="contents">${first.join("")}</div></ytd-item-section-renderer></ytd-comments>
    <ytd-watch-next-secondary-results-renderer id="related"><div id="items">
      <yt-lockup-view-model data-rec="1"><a href="/watch?v=rec1">Backpropagation, step by step</a></yt-lockup-view-model>
      <ytd-ad-slot-renderer data-ad="sidebar"><div>Sponsored · Learn AI in 30 days</div></ytd-ad-slot-renderer>
      <yt-lockup-view-model data-rec="2"><a href="/watch?v=rec2">Gradient descent, how neural networks learn</a></yt-lockup-view-model>
      <yt-lockup-view-model data-rec="3"><a href="/watch?v=rec3">Review: the Framework 13 laptop after a year</a></yt-lockup-view-model>
    </div></ytd-watch-next-secondary-results-renderer>
  </ytd-watch-flexy></ytd-app>
  <script>
    const more = ${JSON.stringify(second)};
    setTimeout(() => more.forEach((html) => document.querySelector("#comments #contents").insertAdjacentHTML("beforeend", html)), 1200);
  </script></body></html>`;
}

/**
 * A news article page as many sites build one: navigation, a cookie banner, ads between paragraphs, a sidebar of
 * related links, a newsletter form and a footer around the article itself. Fictional site and text.
 */
export const ARTICLE_PARAGRAPHS = [
  "The Eastside branch library reopened on Saturday after an eighteen-month renovation that replaced its leaking roof, added a second-floor reading room and moved the children's section away from the busy street entrance.",
  "Library director Amara Okafor said the building had been closed since a storm in early 2025 damaged the original 1962 roof beyond repair. Contractors found that the steel trusses were sound, which allowed the city to keep the building's distinctive folded roofline rather than demolish it.",
  "The renovation cost 4.2 million, of which 1.1 million came from a state historic preservation grant. The remainder was drawn from a bond measure voters approved in 2023 for repairs to libraries, pools and recreation centres.",
  "Inside, the most visible change is light. Clerestory windows that had been boarded over since the 1980s were reopened, and the new reading room upstairs looks out over the park through a wall of glass facing north, which the architects chose so that readers would not have direct sun on their pages.",
  "Staff also rebuilt the branch's maker space. It now has two laser cutters, a recording booth and a small darkroom, and it will be open on weekday evenings for people who complete a one-hour safety session, which is free.",
  "Not everything is finished. The elevator is waiting on a part, so the second floor is reachable only by stairs until at least next month; staff will bring any book or item downstairs on request in the meantime.",
  "Opening hours return to the pre-closure schedule: ten to eight on weekdays and ten to five on Saturdays. The branch remains closed on Sundays, though Okafor said the library board will consider Sunday hours across the system in its spring budget.",
];
export function articlePage() {
  const body = ARTICLE_PARAGRAPHS.map((p, i) =>
    `<p>${esc(p).replace("state historic preservation grant", '<a href="/grants/historic-preservation">state historic preservation grant</a>')}</p>` +
    (i === 1 ? `<figure><img src="/img/eastside-roof.jpg" alt="The folded roof of the Eastside branch" width="800" height="450"><figcaption>The 1962 folded roof was kept.</figcaption></figure>` : "") +
    (i === 2 ? `<div class="ad-slot" data-fixture="ad"><span>Advertisement</span><a href="https://ads.example.net/click?id=9">Refinance today: rates from 3.9%</a></div>` : "") +
    (i === 5 ? `<p>Details are on the <a href="javascript:window.__pwned='link'">branch page</a><img src="/x.gif" onerror="window.__pwned='img'"> and in <span style="color:red" onclick="window.__pwned='click'">the annual report</span>.<iframe src="https://news.example.org/embed"></iframe></p>` : "") +
    (i === 4 ? `<aside class="inline-related"><h4>Read more</h4><a href="/news/pool-closures">Pools to close for summer repairs</a></aside>` : ""),
  ).join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Eastside library reopens with a new reading room | Riverside Gazette</title>
  <meta property="og:site_name" content="Riverside Gazette"><meta name="author" content="Lena Marsh">
  <meta property="article:published_time" content="2026-11-28T09:30:00Z"></head><body>
  <div id="cookie-banner" data-fixture="chrome">We use cookies. <button>Accept all</button></div>
  <header data-fixture="chrome"><nav><a href="/">Home</a> <a href="/news">News</a> <a href="/sports">Sports</a> <a href="/opinion">Opinion</a> <a href="/subscribe">Subscribe</a></nav></header>
  <div class="layout">
    <main><article>
      <h1>Eastside library reopens with a new reading room</h1>
      <p class="byline">By <a rel="author" href="/staff/lena-marsh">Lena Marsh</a> · <time datetime="2026-11-28T09:30:00Z">November 28, 2026</time></p>
      <div class="article-body">${body}</div>
    </article></main>
    <aside class="sidebar" data-fixture="chrome"><h3>Most read</h3><ol><li><a href="/a">Council delays vote on bike lanes</a></li><li><a href="/b">High school team wins regional final</a></li><li><a href="/c">Where to find the best dumplings downtown</a></li></ol>
      <div class="ad-slot" data-fixture="ad"><span>Advertisement</span><a href="https://ads.example.net/click?id=10">Hearing aids at half price</a></div></aside>
  </div>
  <form class="newsletter" data-fixture="chrome"><label>Get the morning briefing <input type="email"></label><button>Sign up</button></form>
  <footer data-fixture="chrome">© Riverside Gazette · <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a></footer>
  <script>window.__articleScriptRan = true;</script>
  </body></html>`;
}
