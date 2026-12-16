/**
 * YouTube: comments and replies on watch pages, and the ads YouTube places in pages (feeds, search, the watch
 * sidebar).
 *
 * Checked against the live site on 2026-12-16 (headless Chromium, signed out): a top-level comment is
 * ytd-comment-thread-renderer > ytd-comment-view-model#comment, with ytd-comment-replies-renderer present only when
 * the comment has replies; text in #content-text. YouTube is a single-page app: the thread is the `v` parameter,
 * which changes without a page load, and it recycles elements, so each unit can say whether it still holds the
 * comment it was taken in as.
 *
 * Ads are found by YouTube's own ad components, never by what a video or comment says. The player's own ad UI is
 * left alone: Signal does not touch the player.
 */
import { hash } from "../analysis/text.ts";
import { AD_SEEN, blockText, SEEN, unseen, type FoundAd, type FoundUnit, type PlatformAdapter } from "./types.ts";

const COMMENT = "ytd-comment-view-model, ytd-comment-renderer";

/**
 * YouTube's ad components, and the element whose removal leaves no gap. Gathered from YouTube's markup; on the live
 * watch page checked here only #player-ads and the ads engagement panel were present (no ad was served), so the
 * feed and search ones are unverified until a page that serves them is seen.
 */
const AD_COMPONENTS: Array<{ selector: string; label: string; container?: string }> = [
  { selector: "ytd-ad-slot-renderer", label: "Ad slot", container: "ytd-rich-item-renderer, ytd-reel-video-renderer" },
  { selector: "ytd-in-feed-ad-layout-renderer", label: "In-feed ad", container: "ytd-rich-item-renderer, ytd-ad-slot-renderer" },
  { selector: "ytd-promoted-sparkles-web-renderer, ytd-promoted-video-renderer, ytd-compact-promoted-video-renderer", label: "Promoted video" },
  { selector: "ytd-display-ad-renderer, ytd-search-pyv-renderer", label: "Display ad" },
  { selector: "ytd-banner-promo-renderer, ytd-statement-banner-renderer, ytd-brand-video-singleton-renderer, ytd-brand-video-shelf-renderer", label: "Promotional banner", container: "ytd-rich-section-renderer" },
  { selector: "ytd-companion-slot-renderer, ytd-action-companion-ad-renderer, ytd-player-legacy-desktop-watch-ads-renderer", label: "Companion ad" },
  { selector: "feed-ad-metadata-view-model, ad-badge-view-model", label: "Sponsored video", container: "ytd-rich-item-renderer, ytd-compact-video-renderer, yt-lockup-view-model" },
];

/** The comment id from its permalink (…&lc=<id>), when the page has one. */
function commentId(el: Element): string | null {
  const href = el.querySelector<HTMLAnchorElement>("#published-time-text a, a.yt-simple-endpoint[href*='lc=']")?.getAttribute("href") ?? "";
  return /[?&]lc=([\w.-]+)/.exec(href)?.[1] ?? null;
}

const textOf = (el: Element): string => {
  const body = el.querySelector("#content-text");
  return body ? blockText(body) : "";
};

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
    for (const el of doc.querySelectorAll<HTMLElement>(unseen(COMMENT))) {
      const body = el.querySelector<HTMLElement>("#content-text");
      if (!body) continue;
      const text = blockText(body);
      if (!text) continue;
      const author = el.querySelector("#author-text")?.textContent?.trim().replace(/^@/, "") || undefined;
      const replies = el.closest("ytd-comment-replies-renderer");
      const thread = el.closest<HTMLElement>("ytd-comment-thread-renderer");
      const parentEl = replies ? thread?.querySelector<HTMLElement>(`:scope > #comment, :scope > ytd-comment-view-model, :scope > ytd-comment-renderer`) : null;
      const parentText = parentEl?.querySelector("#content-text");
      const id = commentId(el) ?? `yc_${hash(`${author ?? ""}:${text}`)}`;
      // A top-level comment's slot is its thread (comment + replies); a reply's slot is itself.
      const slot = !replies && thread ? thread : el;
      found.push({
        element: el,
        body: el.querySelector<HTMLElement>("#expander, #comment-content") ?? body,
        placement: {
          slot,
          own: [el],
          hasReplies: () => slot !== el && Boolean(slot.querySelector("ytd-comment-replies-renderer")),
          // Recycled for another comment: its permalink id (or its text) is no longer this one's.
          stillHolds: () => {
            const now = commentId(el);
            return now ? now === id : `yc_${hash(`${el.querySelector("#author-text")?.textContent?.trim().replace(/^@/, "") ?? ""}:${textOf(el)}`)}` === id;
          },
        },
        item: {
          id,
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

  ads(doc) {
    const found: FoundAd[] = [];
    for (const { selector, label, container } of AD_COMPONENTS) {
      for (const el of doc.querySelectorAll<HTMLElement>(unseen(selector, AD_SEEN))) {
        el.setAttribute(AD_SEEN, "");
        // Never anything inside the player: its ad UI belongs to playback.
        if (el.closest("#movie_player, .html5-video-player")) continue;
        const target = (container ? el.closest<HTMLElement>(container) : null) ?? el;
        if (target.hasAttribute(AD_SEEN) && target !== el) continue;
        target.setAttribute(AD_SEEN, "");
        found.push({ element: target, key: `ad:youtube:${label}:${hash(target.tagName + (target.id || "") + found.length + (target.textContent ?? "").slice(0, 200))}`, label });
      }
    }
    // The ads panel is on every watch page, hidden; it is an ad only once YouTube expands it to show one.
    const panel = doc.querySelector<HTMLElement>(`ytd-engagement-panel-section-list-renderer[target-id='engagement-panel-ads'][visibility='ENGAGEMENT_PANEL_VISIBILITY_EXPANDED']:not([${AD_SEEN}])`);
    if (panel) {
      panel.setAttribute(AD_SEEN, "");
      found.push({ element: panel, key: "ad:youtube:ads-panel", label: "Ad panel" });
    }
    // The watch page's ad container next to the player: removed only while it holds something.
    const playerAds = doc.querySelector<HTMLElement>(`#player-ads:not([${AD_SEEN}])`);
    if (playerAds && playerAds.childElementCount > 0) {
      playerAds.setAttribute(AD_SEEN, "");
      found.push({ element: playerAds, key: "ad:youtube:player-ads", label: "Ad beside the video" });
    }
    return found;
  },

  summaryAnchor(doc, url) {
    if (url.pathname !== "/watch") return null;
    return doc.querySelector("ytd-comments#comments ytd-item-section-renderer#sections > #contents") ?? doc.querySelector("ytd-comments#comments");
  },
};
