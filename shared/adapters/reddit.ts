/**
 * Reddit: the current site (shreddit web components) and old.reddit.com.
 *
 * Selectors are from Reddit's markup as known when this was written; Reddit blocks the environment this was built in
 * (HTTP 403 from Reddit itself), so they are verified against fixtures, not the live site. Each has a fallback, and a
 * unit whose text cannot be found is left alone: a changed page means Signal does nothing, never that it hides the
 * wrong thing. tests/live/acceptance.mjs checks them on the live site from a machine Reddit does not block.
 */
import { hash } from "../analysis/text.ts";
import type { ContentItem } from "../analysis/types.ts";
import type { Placement } from "../transform/transformer.ts";
import { AD_SEEN, blockText, unseen, type FoundAd, type FoundUnit, type PlatformAdapter } from "./types.ts";

/** Reddit's ad components (current site), and old Reddit's promoted links and ad frames. Unverified live (see above). */
const AD_COMPONENTS: Array<{ selector: string; label: string; container?: string }> = [
  { selector: "shreddit-ad-post", label: "Promoted post", container: "article" },
  { selector: "shreddit-comments-page-ad, shreddit-comment-tree-ad", label: "Ad in comments" },
  { selector: "shreddit-sidebar-ad, [data-testid='right-rail-ad'], #right-sidebar-container ad-event-tracker", label: "Sidebar ad" },
  { selector: "shreddit-dynamic-ad-link", label: "Promoted link" },
  { selector: "shreddit-post[promoted], shreddit-post[is-promoted]", label: "Promoted post", container: "article" },
  { selector: ".thing.promotedlink, .thing.promoted", label: "Promoted link" },
  { selector: "#ad_main, .ad-container, #siteTable_organic .promotedlink", label: "Ad" },
];

/** Children a Reddit comment owns (meta line, text, actions), as opposed to its replies. */
const SHREDDIT_OWN = ':scope > [slot="commentMeta"], :scope > div[slot="comment"], :scope > [slot="actionRow"], :scope > [slot="commentAvatar"]';

function postIdFrom(url: URL): string | null {
  return /\/comments\/([a-z0-9]+)/i.exec(url.pathname)?.[1] ?? null;
}

export const reddit: PlatformAdapter = {
  id: "reddit",
  label: "Reddit",
  origins: ["https://www.reddit.com", "https://old.reddit.com", "https://new.reddit.com"],
  matches: (url) => /(^|\.)reddit\.com$/.test(url.hostname),

  threadId(_doc, url) {
    const post = postIdFrom(url);
    return post ? `reddit:t3_${post}` : `reddit:${url.pathname.replace(/\/+$/, "") || "/"}`;
  },

  scan(doc, url) {
    const found: FoundUnit[] = [];
    const threadId = reddit.threadId(doc, url);
    const isOld = url.hostname.startsWith("old.");
    const title = isOld ? doc.querySelector(".thing.link a.title")?.textContent?.trim() : (doc.querySelector("shreddit-post")?.getAttribute("post-title") ?? doc.querySelector("shreddit-post [slot='title']")?.textContent?.trim());
    const postBodyEl = isOld ? doc.querySelector(".thing.link .expando .md") : doc.querySelector("shreddit-post [slot='text-body']");
    const context = { ...(title ? { title } : {}), ...(postBodyEl && postIdFrom(url) ? { body: blockText(postBodyEl, 1500) } : {}) };

    if (isOld) {
      for (const el of doc.querySelectorAll<HTMLElement>(unseen(".thing.comment"))) {
        const body = el.querySelector<HTMLElement>(":scope > .entry .usertext-body .md");
        const id = el.getAttribute("data-fullname");
        if (!body || !id) continue;
        const parent = el.parentElement?.closest<HTMLElement>(".thing.comment");
        const own = [...el.querySelectorAll<HTMLElement>(":scope > .entry, :scope > .midcol")];
        found.push(unit(el, body, placed(el, own.length ? own : [body], () => Boolean(el.querySelector(":scope > .child .thing.comment"))), { id, kind: parent ? "reply" : "comment", author: el.getAttribute("data-author") ?? undefined, parentId: parent?.getAttribute("data-fullname") ?? undefined, threadId, context, parentBody: parent?.querySelector(":scope > .entry .usertext-body .md") }));
      }
      for (const el of doc.querySelectorAll<HTMLElement>(unseen(".thing.link"))) {
        const titleEl = el.querySelector<HTMLElement>("a.title");
        const id = el.getAttribute("data-fullname");
        if (!titleEl || !id) continue;
        if (el.matches(".promotedlink, .promoted")) continue; // an ad, handled by ads()
        const onItsPage = Boolean(postIdFrom(url));
        const bodyEl = el.querySelector<HTMLElement>(".entry") ?? titleEl;
        // On its own page the post is the thread's root: only its text may be tucked away, never the discussion.
        const expando = el.querySelector<HTMLElement>(".expando");
        found.push(unit(el, bodyEl, onItsPage ? placed(el, expando ? [expando] : [], () => true) : placed(el, [el], () => false), { id, kind: "post", author: el.getAttribute("data-author") ?? undefined, threadId, context: {}, text: titleEl.textContent ?? "" }));
      }
      return found.filter(Boolean);
    }

    // Current Reddit: <shreddit-comment thingid author depth parentid> with its own text in div[slot="comment"].
    for (const el of doc.querySelectorAll<HTMLElement>(unseen("shreddit-comment"))) {
      const id = el.getAttribute("thingid");
      const body = el.querySelector<HTMLElement>(':scope > div[slot="comment"]') ?? (id ? el.querySelector<HTMLElement>(`#${CSS.escape(id)}-comment-rtjson-content`) : null);
      if (!id || !body) continue;
      const parentId = el.getAttribute("parentid") ?? undefined;
      const parent = el.parentElement?.closest<HTMLElement>("shreddit-comment");
      const own = [...el.querySelectorAll<HTMLElement>(SHREDDIT_OWN)];
      found.push(unit(el, body, placed(el, own.length ? own : [body], () => Boolean(el.querySelector("shreddit-comment"))), { id, kind: parent ? "reply" : "comment", author: el.getAttribute("author") ?? undefined, parentId, threadId, context, parentBody: parent?.querySelector(':scope > div[slot="comment"]') }));
    }
    // Posts in feeds and on their own page. Listings judge the title plus any visible text.
    for (const el of doc.querySelectorAll<HTMLElement>(unseen("shreddit-post"))) {
      const id = el.getAttribute("id") ?? el.getAttribute("thingid") ?? "";
      const postTitle = el.getAttribute("post-title") ?? el.querySelector("[slot='title']")?.textContent ?? "";
      const textBody = el.querySelector<HTMLElement>("[slot='text-body']");
      const text = [postTitle, textBody ? blockText(textBody, 3000) : ""].filter(Boolean).join("\n");
      if (!text.trim()) continue;
      if (el.matches("[promoted], [is-promoted]")) continue; // an ad, handled by ads()
      const bodyEl = textBody ?? el.querySelector<HTMLElement>("[slot='title']") ?? el;
      // On its own page the post is the thread's root: only its text body may be tucked away. In a feed, the whole
      // post card (and its <article> wrapper) leaves the layout.
      const onItsPage = Boolean(postIdFrom(url));
      const card = el.closest<HTMLElement>("article") ?? el;
      found.push(unit(el, bodyEl, onItsPage ? placed(el, textBody ? [textBody] : [], () => true) : placed(card, [card], () => false), { id: id || `p_${hash(text)}`, kind: "post", author: el.getAttribute("author") ?? undefined, threadId: postIdFrom(url) ? threadId : `reddit:feed:${url.pathname}`, context: {}, text }));
    }
    return found;
  },

  ads(doc) {
    const found: FoundAd[] = [];
    for (const { selector, label, container } of AD_COMPONENTS) {
      for (const el of doc.querySelectorAll<HTMLElement>(unseen(selector, AD_SEEN))) {
        el.setAttribute(AD_SEEN, "");
        const target = (container ? el.closest<HTMLElement>(container) : null) ?? el;
        if (target !== el && target.hasAttribute(AD_SEEN)) continue;
        target.setAttribute(AD_SEEN, "");
        found.push({ element: target, key: `ad:reddit:${label}:${el.getAttribute("id") ?? el.getAttribute("data-fullname") ?? hash((el.textContent ?? "").slice(0, 300) + found.length)}`, label });
      }
    }
    return found;
  },

  summaryAnchor(doc, url) {
    if (!postIdFrom(url)) return null;
    return doc.querySelector("shreddit-comment-tree") ?? doc.querySelector(".commentarea > .sitetable.nestedlisting");
  },
};

function placed(slot: HTMLElement, own: HTMLElement[], hasReplies: () => boolean): Placement {
  return { slot, own, hasReplies };
}

function unit(
  element: HTMLElement,
  body: HTMLElement,
  placement: Placement,
  x: { id: string; kind: ContentItem["kind"]; author?: string; parentId?: string; threadId: string; context: ContentItem["context"]; parentBody?: Element | null; text?: string },
): FoundUnit {
  const text = x.text ?? blockText(body);
  const parentText = x.parentBody ? blockText(x.parentBody, 600) : undefined;
  return {
    element,
    body,
    placement,
    item: {
      id: x.id,
      platform: "reddit",
      kind: x.kind,
      text,
      ...(x.author ? { author: x.author } : {}),
      ...(x.parentId ? { parentId: x.parentId } : {}),
      threadId: x.threadId,
      context: { ...x.context, ...(parentText ? { parentText } : {}) },
    },
  };
}
