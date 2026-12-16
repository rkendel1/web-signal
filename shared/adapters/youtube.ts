/**
 * YouTube: video comments and their replies on watch pages.
 *
 * YouTube is a single-page app: the thread is the `v` parameter, which changes without a page load. Comment markup
 * has two generations (ytd-comment-view-model, and the older ytd-comment-renderer); both are handled. Like the
 * Reddit adapter, these selectors are checked against fixtures, not the live site, and a unit whose text cannot be
 * found is left alone.
 */
import { hash } from "../analysis/text.ts";
import { blockText, SEEN, type FoundUnit, type PlatformAdapter } from "./types.ts";

const COMMENT = "ytd-comment-view-model, ytd-comment-renderer";

/** The comment id from its permalink (…&lc=<id>), when the page has one. */
function commentId(el: Element): string | null {
  const href = el.querySelector<HTMLAnchorElement>("#published-time-text a, a.yt-simple-endpoint[href*='lc=']")?.getAttribute("href") ?? "";
  return /[?&]lc=([\w.-]+)/.exec(href)?.[1] ?? null;
}

export const youtube: PlatformAdapter = {
  id: "youtube",
  label: "YouTube",
  origins: ["https://www.youtube.com"],
  matches: (url) => url.hostname === "www.youtube.com" || url.hostname === "youtube.com",

  threadId(_doc, url) {
    return `youtube:${url.searchParams.get("v") ?? url.pathname}`;
  },

  scan(doc, url) {
    if (url.pathname !== "/watch") return [];
    const threadId = youtube.threadId(doc, url);
    const title = doc.querySelector("ytd-watch-metadata h1 yt-formatted-string, h1.ytd-watch-metadata, #title h1")?.textContent?.trim() || doc.title.replace(/ - YouTube$/, "");
    const found: FoundUnit[] = [];
    for (const el of doc.querySelectorAll<HTMLElement>(COMMENT.split(",").map((s) => `${s.trim()}:not([${SEEN}])`).join(","))) {
      const body = el.querySelector<HTMLElement>("#content-text");
      if (!body) continue;
      const text = blockText(body);
      if (!text) continue;
      const author = el.querySelector("#author-text")?.textContent?.trim().replace(/^@/, "") || undefined;
      const replies = el.closest("ytd-comment-replies-renderer");
      const thread = el.closest("ytd-comment-thread-renderer");
      const parentEl = replies ? thread?.querySelector<HTMLElement>(`:scope > #comment, :scope > ytd-comment-view-model, :scope > ytd-comment-renderer`) : null;
      const parentText = parentEl?.querySelector("#content-text");
      // The collapsible part is the comment's text block, not the thread renderer (which holds the replies).
      const block = el.querySelector<HTMLElement>("#expander, #comment-content") ?? body;
      found.push({
        element: el,
        body: block,
        item: {
          id: commentId(el) ?? `yc_${hash(`${author ?? ""}:${text}`)}`,
          platform: "youtube",
          kind: replies ? "reply" : "comment",
          text,
          ...(author ? { author } : {}),
          ...(parentEl ? { parentId: commentId(parentEl) ?? undefined } : {}),
          threadId,
          context: { ...(title ? { title } : {}), ...(parentText ? { parentText: blockText(parentText, 600) } : {}) },
        },
      });
    }
    return found;
  },
};
