/**
 * Platform adapters: where content is on a page, and nothing about whether it is any good.
 *
 * An adapter finds content units, extracts their text and context, and names the element that holds the unit's
 * own text (the "body"). Signal collapses or dims only that body, never the unit's replies, so a thread keeps its
 * shape when one comment in it is filtered. Adding a platform means adding an adapter; the analysis and the policy
 * do not change.
 */
import type { ContentItem } from "../analysis/types.ts";

export interface FoundUnit {
  /** The whole unit (a comment with its replies, a post). Marked as seen. */
  element: HTMLElement;
  /** The element holding this unit's own text: what is collapsed or dimmed. Never contains replies. */
  body: HTMLElement;
  item: ContentItem;
}

export interface PlatformAdapter {
  /** "reddit", "youtube": prefixes item keys and author allow-list entries. */
  readonly id: string;
  /** Human name for the popup. */
  readonly label: string;
  /** The origins the person allows Signal on for this platform. */
  readonly origins: readonly string[];
  matches(url: URL): boolean;
  /** The discussion this page shows. Changes when a single-page app navigates. */
  threadId(doc: Document, url: URL): string;
  /** Units on the page that have text, not yet marked seen. Must be cheap: it runs after every batch of DOM changes. */
  scan(doc: Document, url: URL): FoundUnit[];
}

/** Text of an element with paragraph and line breaks kept, without forcing layout (no innerText). */
export function blockText(el: Element, limit = 6000): string {
  let out = "";
  const walk = (node: Node): void => {
    if (out.length > limit) return;
    if (node.nodeType === 3) {
      out += node.nodeValue ?? "";
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = (node as Element).tagName;
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "BUTTON" || tag === "svg" || (node as Element).hasAttribute("data-signal-mark")) return;
    if (tag === "IMG") {
      out += (node as HTMLImageElement).alt ?? ""; // YouTube renders emoji as <img alt="❤">
      return;
    }
    const block = /^(P|DIV|LI|BR|H[1-6]|BLOCKQUOTE|PRE|TR|UL|OL)$/.test(tag);
    if (block && out && !out.endsWith("\n")) out += "\n";
    if (tag === "LI") out += "- ";
    for (const child of node.childNodes) walk(child);
    if (block && !out.endsWith("\n")) out += "\n";
  };
  walk(el);
  return out.replace(/[ \t ]+/g, " ").replace(/\n\s*\n+/g, "\n").trim().slice(0, limit);
}

/** The attribute Signal sets on a unit it has taken in. */
export const SEEN = "data-signal-seen";
