/**
 * What Signal's reading view shows, taken from the page as it is: never written, summarized or reworded by Signal.
 *
 * An article comes from Mozilla Readability run on a copy of the document (the page itself is not touched). A
 * discussion comes from the comments Signal already tracks on a Reddit thread, in page order with their nesting,
 * and with the ones Signal hid folded away under their reason.
 */
import { Readability } from "@mozilla/readability";
import { sanitizeInto } from "./sanitize.ts";

export interface ArticleContent {
  kind: "article";
  title: string;
  byline: string | null;
  site: string | null;
  published: string | null;
  source: string;
  /** Sanitized body, owned by the page's document; moved into the view's shadow root. */
  body: DocumentFragment;
  words: number;
}

export interface DiscussionComment {
  key: string;
  author: string | null;
  depth: number;
  body: DocumentFragment;
  /** Why Signal hid it ("Repeats an earlier comment"), or null when it is shown. */
  hidden: string | null;
  softened: boolean;
}

export interface DiscussionContent {
  kind: "discussion";
  title: string;
  source: string;
  post: { author: string | null; body: DocumentFragment | null } | null;
  comments: DiscussionComment[];
}

export type ReaderContent = ArticleContent | DiscussionContent;

/** The article on this page, or null when there is not one Signal can separate from the rest of the page. */
export function extractArticle(doc: Document): ArticleContent | null {
  const copy = doc.cloneNode(true) as Document;
  // Signal's own notes and anything it hid are not part of the article.
  for (const el of copy.querySelectorAll("[data-signal-mark], [data-signal-reader], [data-signal-ad]")) el.remove();
  const parsed = new Readability(copy, { charThreshold: 400 }).parse();
  if (!parsed?.content || (parsed.textContent ?? "").trim().split(/\s+/).length < 120) return null;
  const inert = new DOMParser().parseFromString(parsed.content, "text/html");
  const body = doc.createDocumentFragment();
  sanitizeInto(inert.body, body, doc.baseURI);
  return {
    kind: "article",
    title: (parsed.title ?? doc.title).trim(),
    byline: parsed.byline?.trim() || null,
    site: parsed.siteName?.trim() || null,
    published: parsed.publishedTime?.trim() || null,
    source: doc.location?.href ?? doc.baseURI,
    body,
    words: (parsed.textContent ?? "").trim().split(/\s+/).length,
  };
}

/** A clean copy of one element's content. */
export function copyOf(el: Element, doc: Document): DocumentFragment {
  const f = doc.createDocumentFragment();
  sanitizeInto(el, f, doc.baseURI);
  return f;
}
