/**
 * The one line Signal adds at the top of a discussion: how much it cleaned, and the two ways back (show everything,
 * undo the last). Quiet by design: no numbers about scores, no dashboard. Lives in a shadow root.
 */
export interface SummaryHandlers {
  showAll(on: boolean): void;
  undo(): void;
}

export interface SummaryCounts {
  removed: number;
  collapsed: number;
  dimmed: number;
  ads: number;
}

const STYLE = `
:host{all:initial;display:block;margin:8px 0 12px;font:13px/1.45 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color-scheme:light dark;--ink:#3b4a47;--soft:#6c7a77;--line:#d9e1df;--bg:#f4f7f6;--accent:#2f6f66}
@media (prefers-color-scheme:dark){:host{--ink:#d6e2df;--soft:#93a5a1;--line:#33413e;--bg:#1d2624;--accent:#7cc4b8}}
:host([hidden]){display:none}
.bar{display:flex;align-items:center;flex-wrap:wrap;gap:4px 12px;padding:6px 12px;border:1px solid var(--line);border-radius:10px;background:var(--bg);color:var(--soft)}
.bar svg{color:var(--accent);flex:none}
.text{color:var(--ink)}
button{all:unset;cursor:pointer;color:var(--accent);font-weight:600;border-radius:6px;padding:1px 4px}
button:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
button[hidden]{display:none}
`;
const GLYPH = `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M1 8c1.6 0 1.6-4 3.2-4s1.6 8 3.2 8 1.6-4 3.2-4H15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function describe(c: SummaryCounts): string {
  const parts: string[] = [];
  const hidden = c.removed + c.collapsed;
  if (hidden) parts.push(`${plural(hidden, "comment")} hidden`);
  if (c.ads) parts.push(`${plural(c.ads, "ad")} removed`);
  if (c.dimmed) parts.push(`${c.dimmed} softened`);
  return parts.length ? `Signal tidied this page: ${parts.join(", ")}.` : "";
}

export function createSummary(handlers: SummaryHandlers): { host: HTMLElement; update(c: SummaryCounts, showingAll: boolean): void } {
  const host = document.createElement("div");
  host.setAttribute("data-signal-mark", "");
  host.setAttribute("data-signal-summary", "");
  host.hidden = true;
  const root = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = STYLE;
  const bar = document.createElement("div");
  bar.className = "bar";
  bar.setAttribute("role", "status");
  bar.innerHTML = GLYPH;
  const text = document.createElement("span");
  text.className = "text";
  const make = (label: string, onClick: () => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick();
    });
    return b;
  };
  let showing = false;
  const toggle = make("Show all", () => handlers.showAll(!showing));
  const undo = make("Undo", () => handlers.undo());
  bar.append(text, toggle, undo);
  root.append(style, bar);
  return {
    host,
    update(c, showingAll) {
      showing = showingAll;
      const line = describe(c);
      host.hidden = !line && !showingAll;
      text.textContent = showingAll ? "Showing everything Signal hid on this page." : line;
      toggle.textContent = showingAll ? "Hide again" : "Show all";
      undo.hidden = showingAll || c.removed + c.collapsed + c.ads === 0;
    },
  };
}
