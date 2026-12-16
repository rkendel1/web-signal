/**
 * Copies page content into Signal's reading view through an allowlist: text, structure, links and images survive;
 * scripts, frames, forms, event handlers, styles and javascript: URLs do not. The source page is never modified.
 */
const KEEP = new Set([
  "a", "abbr", "b", "blockquote", "br", "caption", "cite", "code", "dd", "del", "details", "dfn", "div", "dl", "dt", "em",
  "figcaption", "figure", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "ins", "kbd", "li", "mark", "ol", "p",
  "picture", "pre", "q", "s", "samp", "section", "small", "source", "span", "strong", "sub", "summary", "sup", "table",
  "tbody", "td", "tfoot", "th", "thead", "time", "tr", "u", "ul",
]);
/** Dropped with everything inside them. */
const DROP = new Set(["script", "style", "noscript", "template", "iframe", "frame", "object", "embed", "form", "input", "button", "select", "textarea", "svg", "math", "canvas", "video", "audio", "link", "meta", "base"]);
const ATTRS: Record<string, string[]> = {
  a: ["href", "title"],
  img: ["src", "srcset", "alt", "title", "width", "height"],
  source: ["srcset", "type", "media"],
  td: ["colspan", "rowspan"],
  th: ["colspan", "rowspan", "scope"],
  time: ["datetime"],
  ol: ["start"],
  blockquote: ["cite"],
};

/** An absolute http(s) URL, or null: no javascript:, data: or other schemes. */
export function safeUrl(value: string, base: string): string | null {
  try {
    const u = new URL(value.trim(), base);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

function safeSrcset(value: string, base: string): string | null {
  const parts = value.split(",").map((p) => {
    const [url, ...rest] = p.trim().split(/\s+/);
    const abs = url ? safeUrl(url, base) : null;
    return abs ? [abs, ...rest].join(" ") : null;
  });
  return parts.every(Boolean) ? parts.join(", ") : null;
}

/** A clean copy of `source`'s children, owned by `into`'s document, with URLs made absolute against `base`. */
export function sanitizeInto(source: Node, into: Node, base: string): void {
  const doc = into.ownerDocument ?? (into as Document);
  for (const child of source.childNodes) {
    if (child.nodeType === 3) {
      into.appendChild(doc.createTextNode(child.nodeValue ?? ""));
      continue;
    }
    if (child.nodeType !== 1) continue;
    const el = child as Element;
    const tag = el.tagName.toLowerCase();
    if (DROP.has(tag) || el.hasAttribute("data-signal-mark")) continue;
    if (!KEEP.has(tag)) {
      sanitizeInto(el, into, base); // unknown wrappers (custom elements, <font>): keep their content, not the tag
      continue;
    }
    const copy = doc.createElement(tag);
    for (const name of ATTRS[tag] ?? []) {
      const v = el.getAttribute(name);
      if (v === null) continue;
      if (name === "href" || name === "src" || name === "cite") {
        const abs = safeUrl(v, base);
        if (abs) copy.setAttribute(name, abs);
      } else if (name === "srcset") {
        const s = safeSrcset(v, base);
        if (s) copy.setAttribute(name, s);
      } else copy.setAttribute(name, v);
    }
    if (tag === "a" && copy.hasAttribute("href")) copy.setAttribute("rel", "noopener noreferrer");
    if (tag === "img" && !copy.hasAttribute("src") && !copy.hasAttribute("srcset")) continue;
    sanitizeInto(el, copy, base);
    into.appendChild(copy);
  }
}
