/**
 * The marker Signal places beside content it collapsed or dimmed: a quiet one-line note that opens into why, with
 * the person's controls. It lives in a shadow root, so the page's styles cannot reach it and it cannot reach them.
 */
import type { Decision } from "../analysis/policy.ts";
import type { Assessment, Dimension } from "../analysis/types.ts";

export interface MarkHandlers {
  reveal(): void;
  hideAgain(): void;
  /** Shows every unit in the run this note speaks for (consecutive collapsed comments). */
  revealRun(keys: string[]): void;
  useful(): void;
  wronglyFiltered(): void;
  correctlyFiltered(): void;
  alwaysShowAuthor?(): void;
}

const GLYPH = `<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M1 8c1.6 0 1.6-4 3.2-4s1.6 8 3.2 8 1.6-4 3.2-4H15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`;

const STYLE = `
:host{all:initial;display:block;margin:2px 0 4px;font:12.5px/1.45 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color-scheme:light dark;--ink:#3b4a47;--soft:#6c7a77;--line:#d9e1df;--bg:#f4f7f6;--accent:#2f6f66}
@media (prefers-color-scheme:dark){:host{--ink:#d6e2df;--soft:#93a5a1;--line:#33413e;--bg:#1d2624;--accent:#7cc4b8}}
:host([data-inline]){display:inline-block;margin:0 6px 0 0;vertical-align:baseline}
.row{display:flex;align-items:center;gap:8px;padding:3px 10px;border:1px solid var(--line);border-radius:999px;background:var(--bg);color:var(--soft);width:max-content;max-width:100%;box-sizing:border-box}
.row svg{color:var(--accent);flex:none}
.why{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:360px}
button{all:unset;cursor:pointer;color:var(--accent);font-weight:600;border-radius:6px;padding:1px 4px}
button:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
button.quiet{color:var(--soft);font-weight:500}
.dot{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:50%;color:var(--accent);background:var(--bg);border:1px solid var(--line);padding:0}
.panel{margin-top:6px;padding:10px 12px;border:1px solid var(--line);border-radius:12px;background:var(--bg);color:var(--ink);max-width:460px;box-sizing:border-box}
.panel p{margin:0 0 8px}
.bars{display:grid;grid-template-columns:auto 1fr;gap:3px 10px;margin:0 0 10px;color:var(--soft)}
.bars span:nth-child(2n){color:var(--ink)}
.actions{display:flex;flex-wrap:wrap;gap:6px 12px}
.note{color:var(--soft)}
`;

const VALUE_WORDS: Partial<Record<Dimension, string>> = { substance: "Substance", specificity: "Specific detail", evidence: "Reasons or evidence", originality: "Originality", relevance: "On topic" };
const NOISE_WORDS: Partial<Record<Dimension, string>> = { manipulation: "Engagement bait", synthetic: "Formulaic writing", repetition: "Repetition" };
/** Words, not numbers: these are signals, not measurements. */
const level = (n: number): string => (n >= 0.66 ? "high" : n >= 0.33 ? "some" : "low");

export function createMark(decision: Decision, assessment: Assessment, handlers: MarkHandlers, author?: string): HTMLElement {
  const host = document.createElement("span");
  host.setAttribute("data-signal-mark", "");
  if (decision.action === "dim") host.setAttribute("data-inline", "");
  const root = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = STYLE;
  root.append(style);

  const panel = document.createElement("div");
  panel.className = "panel";
  panel.hidden = true;
  panel.setAttribute("role", "region");
  panel.setAttribute("aria-label", "Why Signal filtered this");

  const summary = document.createElement("p");
  summary.textContent = decision.summary;
  const bars = document.createElement("div");
  bars.className = "bars";
  const add = (label: string, value: string) => {
    const a = document.createElement("span");
    a.textContent = label;
    const b = document.createElement("span");
    b.textContent = value;
    bars.append(a, b);
  };
  for (const [d, label] of Object.entries(VALUE_WORDS)) if (d !== "relevance" || assessment.relevanceKnown) add(label!, level(assessment.scores[d as Dimension]));
  for (const [d, label] of Object.entries(NOISE_WORDS)) add(label!, level(assessment.scores[d as Dimension]));
  add("Confidence", assessment.confidence);

  const actions = document.createElement("div");
  actions.className = "actions";
  const note = document.createElement("p");
  note.className = "note";
  note.hidden = true;
  const button = (text: string, onClick: () => void, quiet = false) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = text;
    if (quiet) b.className = "quiet";
    b.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick();
    });
    return b;
  };
  let revealed = false;
  const showButton = button(decision.action === "collapse" ? "Show anyway" : "Show clearly", () => {
    revealed = !revealed;
    showButton.textContent = revealed ? "Hide again" : decision.action === "collapse" ? "Show anyway" : "Show clearly";
    (revealed ? handlers.reveal : handlers.hideAgain)();
  });
  const thanks = (text: string) => {
    note.textContent = text;
    note.hidden = false;
    actions.hidden = true;
  };
  actions.append(
    showButton,
    button("Mark as useful", () => (handlers.useful(), thanks("Thanks. Signal will always show this one.")), true),
    button("Wrongly filtered", () => (handlers.wronglyFiltered(), thanks("Noted. Signal will show this, and rules you correct twice are switched off (see Settings).")), true),
    button("Right call", () => (handlers.correctlyFiltered(), thanks("Noted. The rules that caught this will stay on.")), true),
  );
  if (author && handlers.alwaysShowAuthor) actions.append(button(`Always show ${author}`, () => (handlers.alwaysShowAuthor!(), thanks(`Signal will always show ${author}.`)), true));
  panel.append(summary, bars, actions, note);

  if (decision.action === "collapse") {
    const row = document.createElement("div");
    row.className = "row";
    row.innerHTML = GLYPH;
    const why = document.createElement("span");
    why.className = "why";
    const single = `Signal tucked this away${decision.reasons[0] ? ` · ${decision.reasons[0]}` : ""}`;
    why.textContent = single;
    let run: string[] = [];
    const toggle = button("Why?", () => {
      panel.hidden = !panel.hidden;
      toggle.setAttribute("aria-expanded", String(!panel.hidden));
    }, true);
    toggle.setAttribute("aria-expanded", "false");
    row.append(why, toggle, button("Show", () => {
      if (run.length > 1) return handlers.revealRun(run);
      revealed = true;
      showButton.textContent = "Hide again";
      handlers.reveal();
    }));
    // The transformation engine tells the first note of a run how many consecutive comments it speaks for.
    host.addEventListener("signal-run", (e) => {
      const detail = (e as CustomEvent<{ count: number; keys: string[] }>).detail;
      run = detail.keys;
      why.textContent = detail.count > 1 ? `Signal tucked away ${detail.count} comments here` : single;
      toggle.hidden = detail.count > 1;
    });
    root.append(row, panel);
  } else {
    const dot = button("", () => {
      panel.hidden = !panel.hidden;
      dot.setAttribute("aria-expanded", String(!panel.hidden));
    });
    dot.className = "dot";
    dot.innerHTML = GLYPH;
    dot.title = `Signal softened this: ${decision.reasons[0] ?? decision.summary}`;
    dot.setAttribute("aria-label", dot.title);
    dot.setAttribute("aria-expanded", "false");
    root.append(dot, panel);
  }
  return host;
}
