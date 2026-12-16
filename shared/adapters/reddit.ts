/**
 * Reddit: the current site (shreddit web components) and old.reddit.com.
 *
 * Selectors are from Reddit's markup as known when this was written; Reddit blocks the environment this was built in,
 * so they are verified against fixtures, not the live site. Each has a fallback, and a unit whose text cannot be found
 * is left alone: a changed page means Signal does nothing, never that it hides the wrong thing.
 */
import { hash } from "../analysis/text.ts";
import type { ContentItem } from "../analysis/types.ts";
import { blockText, SEEN, type FoundUnit, type PlatformAdapter } from "./types.ts";

const unseen = (selector: string) => selector.split(",").map((s) => `${s.trim()}:not([${SEEN}])`).join(",");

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
        found.push(unit(el, body, { id, kind: parent ? "reply" : "comment", author: el.getAttribute("data-author") ?? undefined, parentId: parent?.getAttribute("data-fullname") ?? undefined, threadId, context, parentBody: parent?.querySelector(":scope > .entry .usertext-body .md") }));
      }
      for (const el of doc.querySelectorAll<HTMLElement>(unseen(".thing.link"))) {
        const titleEl = el.querySelector<HTMLElement>("a.title");
        const id = el.getAttribute("data-fullname");
        if (!titleEl || !id) continue;
        found.push(unit(el, el.querySelector<HTMLElement>(".entry") ?? titleEl, { id, kind: "post", author: el.getAttribute("data-author") ?? undefined, threadId, context: {}, text: titleEl.textContent ?? "" }));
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
      found.push(unit(el, body, { id, kind: parent ? "reply" : "comment", author: el.getAttribute("author") ?? undefined, parentId, threadId, context, parentBody: parent?.querySelector(':scope > div[slot="comment"]') }));
    }
    // Posts in feeds and on their own page. Listings judge the title plus any visible text.
    for (const el of doc.querySelectorAll<HTMLElement>(unseen("shreddit-post"))) {
      const id = el.getAttribute("id") ?? el.getAttribute("thingid") ?? "";
      const postTitle = el.getAttribute("post-title") ?? el.querySelector("[slot='title']")?.textContent ?? "";
      const textBody = el.querySelector<HTMLElement>("[slot='text-body']");
      const text = [postTitle, textBody ? blockText(textBody, 3000) : ""].filter(Boolean).join("\n");
      if (!text.trim()) continue;
      const bodyEl = textBody ?? el.querySelector<HTMLElement>("[slot='title']") ?? el;
      found.push(unit(el, bodyEl, { id: id || `p_${hash(text)}`, kind: "post", author: el.getAttribute("author") ?? undefined, threadId: postIdFrom(url) ? threadId : `reddit:feed:${url.pathname}`, context: {}, text }));
    }
    return found;
  },
};

function unit(
  element: HTMLElement,
  body: HTMLElement,
  x: { id: string; kind: ContentItem["kind"]; author?: string; parentId?: string; threadId: string; context: ContentItem["context"]; parentBody?: Element | null; text?: string },
): FoundUnit {
  const text = x.text ?? blockText(body);
  const parentText = x.parentBody ? blockText(x.parentBody, 600) : undefined;
  return {
    element,
    body,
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
