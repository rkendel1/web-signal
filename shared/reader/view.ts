/**
 * Signal's reading view: a layer over the page, in its own shadow root, that the person opens and closes. The page
 * underneath is not changed, so closing the view returns exactly to where they were. The view says on every screen
 * that it was reconstructed by Signal from the page, and links to the original.
 */
import type { ArticleContent, DiscussionContent, ReaderContent } from "./content.ts";

export const READER_ATTR = "data-signal-reader";

const STYLE = `
:host { all: initial; position: fixed; inset: 0; z-index: 2147483647; display: block; }
.scroll { position: absolute; inset: 0; overflow: auto; overscroll-behavior: contain; background: #fbfaf7; color: #1d1d1b;
  font: 18px/1.65 Charter, "Iowan Old Style", Georgia, serif; }
.bar { position: sticky; top: 0; display: flex; gap: 12px; align-items: center; padding: 10px 20px; background: #eef3f0;
  border-bottom: 1px solid #d6e0da; font: 13px/1.4 system-ui, sans-serif; color: #2f4a3f; z-index: 1; }
.bar .label { flex: 1; }
.bar .label b { font-weight: 600; }
.bar a { color: inherit; }
button { font: 13px system-ui, sans-serif; padding: 6px 12px; border-radius: 8px; border: 1px solid #b9cbc1; background: #fff; color: #23392f; cursor: pointer; }
button:focus-visible { outline: 2px solid #2f6b55; outline-offset: 2px; }
main { max-width: 680px; margin: 0 auto; padding: 32px 20px 96px; }
h1 { font-size: 1.9em; line-height: 1.2; margin: 0 0 .4em; }
.meta { font: 14px/1.5 system-ui, sans-serif; color: #5d655f; margin-bottom: 2em; }
img, picture { max-width: 100%; height: auto; }
figure { margin: 1.5em 0; }
figcaption { font-size: .8em; color: #5d655f; }
pre { overflow: auto; background: #f1efe9; padding: 12px; font-size: .8em; }
code { font-size: .9em; }
blockquote { margin: 1em 0; padding-left: 1em; border-left: 3px solid #d6dcd8; color: #444; }
a { color: #23624c; }
table { border-collapse: collapse; font-size: .85em; } td, th { border: 1px solid #ddd; padding: 4px 8px; }
.post { margin-bottom: 1.5em; padding-bottom: 1em; border-bottom: 1px solid #e3e3de; }
.c { border-left: 2px solid #e1e5e2; padding: 2px 0 2px 12px; margin: 10px 0; font-size: .92em; }
.who { font: 13px/1.4 system-ui, sans-serif; color: #5d655f; margin-bottom: 2px; }
.soft { opacity: .6; }
details.c > summary { cursor: pointer; font: 13px/1.4 system-ui, sans-serif; color: #6b736d; list-style: none; }
details.c > summary::before { content: "▸ "; } details.c[open] > summary::before { content: "▾ "; }
.c p:first-child { margin-top: 0; } .c p:last-child { margin-bottom: 0; }
@media (prefers-color-scheme: dark) {
  .scroll { background: #1b1d1c; color: #e7e6e1; }
  .bar { background: #24302b; border-color: #34443c; color: #cfe0d6; }
  button { background: #2b332f; color: #e1ece6; border-color: #46584f; }
  .meta, .who, figcaption, details.c > summary { color: #a3aaa5; }
  a { color: #8fd0b5; } pre { background: #262826; } .c { border-color: #3a403c; } blockquote { color: #c9c9c4; }
}
`;

function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] {
  const e = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}

function article(doc: Document, c: ArticleContent): HTMLElement {
  const main = el(doc, "main");
  main.append(el(doc, "h1", {}, c.title));
  const meta = [c.byline, c.site, c.published ? new Date(c.published).toString() !== "Invalid Date" ? new Date(c.published).toLocaleDateString() : c.published : null, `${c.words.toLocaleString()} words`].filter(Boolean);
  main.append(el(doc, "div", { class: "meta" }, meta.join(" · ")));
  const body = el(doc, "article");
  body.append(c.body);
  main.append(body);
  return main;
}

function discussion(doc: Document, c: DiscussionContent): HTMLElement {
  const main = el(doc, "main");
  main.append(el(doc, "h1", {}, c.title));
  const hidden = c.comments.filter((x) => x.hidden).length;
  main.append(el(doc, "div", { class: "meta" }, `${c.comments.length} comments shown as the page has them${hidden ? `, ${hidden} folded away by Signal (open any to read it)` : ""}`));
  if (c.post) {
    const post = el(doc, "div", { class: "post" });
    if (c.post.author) post.append(el(doc, "div", { class: "who" }, `Posted by ${c.post.author}`));
    if (c.post.body) post.append(c.post.body);
    main.append(post);
  }
  for (const x of c.comments) {
    const box = x.hidden ? el(doc, "details", { class: "c" }) : el(doc, "div", { class: x.softened ? "c soft" : "c" });
    box.style.marginLeft = `${Math.min(x.depth, 8) * 18}px`;
    box.dataset.key = x.key;
    if (x.hidden) box.append(el(doc, "summary", {}, `${x.author ?? "Comment"}: hidden by Signal (${x.hidden})`));
    else box.append(el(doc, "div", { class: "who" }, x.author ?? ""));
    const body = el(doc, "div");
    body.append(x.body);
    box.append(body);
    main.append(box);
  }
  return main;
}

export class ReaderView {
  private host: HTMLElement | null = null;
  private onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") this.close();
  };

  get open(): boolean {
    return this.host !== null;
  }

  show(content: ReaderContent): void {
    this.close();
    const doc = document;
    const host = el(doc, "div", { [READER_ATTR]: content.kind, role: "dialog", "aria-modal": "true", "aria-label": `Reading view: ${content.title}` });
    const root = host.attachShadow({ mode: "open" });
    const style = el(doc, "style", {}, STYLE);
    const scroll = el(doc, "div", { class: "scroll" });
    const bar = el(doc, "div", { class: "bar" });
    const label = el(doc, "div", { class: "label" });
    label.append(el(doc, "b", {}, content.kind === "article" ? "Reading view" : "Discussion view"), doc.createTextNode(" · reconstructed by Signal from this page, nothing added or reworded · "));
    const src = el(doc, "a", { href: content.source }, new URL(content.source).host);
    label.append(src);
    const back = el(doc, "button", { type: "button" }, "Back to the original");
    back.addEventListener("click", () => this.close());
    bar.append(label, back);
    scroll.append(bar, content.kind === "article" ? article(doc, content) : discussion(doc, content));
    root.append(style, scroll);
    doc.documentElement.append(host);
    this.host = host;
    doc.addEventListener("keydown", this.onKey, true);
    back.focus();
  }

  close(): void {
    this.host?.remove();
    this.host = null;
    document.removeEventListener("keydown", this.onKey, true);
  }
}
