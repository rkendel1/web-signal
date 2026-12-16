/**
 * The page transformation engine: applies Signal's decisions to the live page, reversibly.
 *
 * It knows nothing about any site. Adapters say where things are (a unit's whole "slot" with its replies, the
 * unit's "own" parts without them, and whether it has replies); the policy says what to do (remove, collapse, dim);
 * this module does it and can undo it.
 *
 * How the page is changed, and why it is reversible:
 *   - Signal never moves, edits or deletes the site's nodes. It sets one attribute (data-signal-t) on the elements
 *     to transform, and inserts its own marker elements beside them. Undoing a transformation removes exactly those,
 *     so the original is back as it was, with its event handlers and the site's own state untouched.
 *   - Hiding is done by one stylesheet: `display:none` on transformed elements, so their space is reclaimed (not
 *     opacity or visibility, which keep the gap). "Show everything" flips one attribute on <html>, which disables
 *     the stylesheet's rules: instant, and nothing to recompute.
 *   - A unit with replies is never hidden whole: only its own parts are, so the discussion under it stays.
 *   - Consecutive collapsed units in the same list share one note ("3 comments tucked away"), so a run of noise
 *     costs one line, and that note restores the whole run.
 *   - When the site re-renders or recycles an element, reconcile() notices (the element left the page, or now holds
 *     a different item) and drops or re-applies the transformation.
 */

export type Transform = "remove" | "collapse" | "dim";

/** Where a unit is, as its adapter describes it. */
export interface Placement {
  /** The whole unit, replies included. */
  slot: HTMLElement;
  /** The unit's own parts (header, text, actions), without its replies. */
  own: HTMLElement[];
  /** Whether replies hang under it now (checked each time: replies load late). */
  hasReplies(): boolean;
  /** Whether the slot still shows this item; false when the site recycled the element for another one. */
  stillHolds?(): boolean;
}

export interface EntryInfo {
  /** "comment", "reply", "post", "ad": for counts and the restore list. */
  kind: string;
  /** Short and human: "Engagement bait", "Sponsored post". */
  reason: string;
  /** The first words, for the restore list. Local only. */
  excerpt: string;
  /** Signal-owned note for collapse/dim (built by the caller: it knows the decision). */
  mark?(): HTMLElement;
}

interface Entry {
  key: string;
  placement: Placement;
  transform: Transform;
  info: EntryInfo;
  revealed: boolean;
  /** Elements carrying data-signal-t. */
  targets: HTMLElement[];
  mark?: HTMLElement;
  at: number;
}

export interface RestoreListItem {
  key: string;
  kind: string;
  transform: Transform;
  reason: string;
  excerpt: string;
  revealed: boolean;
}

export const T_ATTR = "data-signal-t";
const SHOW_ALL = "data-signal-showall";
const RUN_ATTR = "data-signal-run";

export const TRANSFORM_STYLE = `
html:not([${SHOW_ALL}]) [${T_ATTR}="remove"],html:not([${SHOW_ALL}]) [${T_ATTR}="collapse"]{display:none!important}
html:not([${SHOW_ALL}]) [${T_ATTR}="dim"]{opacity:.42!important;transition:opacity .15s}
html:not([${SHOW_ALL}]) [${T_ATTR}="dim"]:hover{opacity:.95!important}
html[${SHOW_ALL}] [data-signal-mark][${RUN_ATTR}="member"],html:not([${SHOW_ALL}]) [data-signal-mark][${RUN_ATTR}="member"]{display:none!important}
html[${SHOW_ALL}] [${T_ATTR}]{outline:1px dashed rgba(47,111,102,.45);outline-offset:2px}
`;

export interface TransformerEvents {
  /** The person restored an item (one, a run, or by undo). */
  restored?(keys: string[], how: "item" | "section" | "undo"): void;
  /** Anything changed: counts, the list. */
  changed?(): void;
}

export class Transformer {
  private entries = new Map<string, Entry>();
  private bySlot = new WeakMap<HTMLElement, Entry>();
  /** Most recent transformations first, for undo. */
  private history: string[] = [];
  private showingAll = false;

  constructor(
    private readonly doc: Document,
    private readonly events: TransformerEvents = {},
  ) {}

  installStyle(): void {
    if (this.doc.getElementById("signal-transform-style")) return;
    const style = this.doc.createElement("style");
    style.id = "signal-transform-style";
    style.textContent = TRANSFORM_STYLE;
    (this.doc.head ?? this.doc.documentElement).append(style);
  }

  /** Applies (or changes) a transformation. Idempotent: the same call twice changes nothing. */
  apply(key: string, placement: Placement, transform: Transform, info: EntryInfo): void {
    const existing = this.entries.get(key);
    if (existing && existing.placement.slot === placement.slot && existing.transform === transform && existing.targets.every((t) => t.getAttribute(T_ATTR) === (existing.revealed ? null : transform) || existing.revealed)) {
      existing.info = info;
      return;
    }
    if (existing) this.unapply(existing);
    const entry: Entry = { key, placement, transform, info, revealed: existing?.revealed ?? false, targets: [], at: existing?.at ?? Date.now() };
    this.entries.set(key, entry);
    this.bySlot.set(placement.slot, entry);
    if (!existing) this.history.unshift(key);
    if (this.history.length > 500) this.history.length = 500;
    this.render(entry);
    this.relayoutRuns();
    this.events.changed?.();
  }

  /** Puts a unit back exactly as it was and forgets it. */
  clear(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.unapply(entry);
    this.entries.delete(key);
    this.history = this.history.filter((k) => k !== key);
    this.relayoutRuns();
    this.events.changed?.();
  }

  /** Shows one item (it stays tracked, so it can be hidden again). */
  reveal(key: string, how: "item" | "section" | "undo" = "item"): boolean {
    const entry = this.entries.get(key);
    if (!entry || entry.revealed) return false;
    entry.revealed = true;
    this.render(entry);
    this.relayoutRuns();
    this.events.restored?.([key], how);
    this.events.changed?.();
    return true;
  }

  hideAgain(key: string): void {
    const entry = this.entries.get(key);
    if (!entry || !entry.revealed) return;
    entry.revealed = false;
    this.render(entry);
    this.relayoutRuns();
    this.events.changed?.();
  }

  /** Restores the most recent transformation still in effect. Returns its key. */
  undo(): string | null {
    for (const key of this.history) {
      const entry = this.entries.get(key);
      if (entry && !entry.revealed && entry.transform !== "dim") {
        this.reveal(key, "undo");
        return key;
      }
    }
    return null;
  }

  /** Temporarily shows everything Signal hid on this page, or hides it again. Nothing is recomputed. */
  showAll(on: boolean): void {
    this.showingAll = on;
    if (on) this.doc.documentElement.setAttribute(SHOW_ALL, "");
    else this.doc.documentElement.removeAttribute(SHOW_ALL);
    this.events.changed?.();
  }

  get showingEverything(): boolean {
    return this.showingAll;
  }

  /**
   * After the site changed the page: drop transformations whose element left or now holds something else, and put
   * back the attribute where the site's re-render removed it. Cheap: touches only transformed units.
   */
  reconcile(): string[] {
    const gone: string[] = [];
    for (const entry of this.entries.values()) {
      const { slot } = entry.placement;
      if (!slot.isConnected || (entry.placement.stillHolds && !entry.placement.stillHolds())) {
        gone.push(entry.key);
        continue;
      }
      // Replies can arrive after a unit was hidden whole: then only its own parts may stay hidden.
      const wantWhole = !entry.placement.hasReplies();
      const isWhole = entry.targets.length === 1 && entry.targets[0] === slot;
      if (wantWhole !== isWhole || entry.targets.some((t) => !entry.revealed && t.getAttribute(T_ATTR) !== entry.transform)) this.render(entry);
    }
    for (const key of gone) this.clear(key);
    if (!this.doc.getElementById("signal-transform-style")) this.installStyle();
    return gone;
  }

  /** Forgets everything and restores the page (single-page navigation to another thread, or Signal switched off). */
  reset(): void {
    for (const entry of this.entries.values()) this.unapply(entry);
    this.entries.clear();
    this.history = [];
    this.showAll(false);
    this.events.changed?.();
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  transformOf(key: string): Transform | null {
    return this.entries.get(key)?.transform ?? null;
  }

  counts(): { removed: number; collapsed: number; dimmed: number; ads: number; revealed: number } {
    const c = { removed: 0, collapsed: 0, dimmed: 0, ads: 0, revealed: 0 };
    for (const e of this.entries.values()) {
      if (e.revealed) c.revealed++;
      else if (e.info.kind === "ad") c.ads++;
      else if (e.transform === "remove") c.removed++;
      else if (e.transform === "collapse") c.collapsed++;
      else c.dimmed++;
    }
    return c;
  }

  /** What Signal changed on this page, most recent first. */
  list(limit = 50): RestoreListItem[] {
    const out: RestoreListItem[] = [];
    for (const key of this.history) {
      const e = this.entries.get(key);
      if (!e || e.transform === "dim") continue;
      out.push({ key, kind: e.info.kind, transform: e.transform, reason: e.info.reason, excerpt: e.info.excerpt, revealed: e.revealed });
      if (out.length >= limit) break;
    }
    return out;
  }

  slotOf(key: string): HTMLElement | null {
    return this.entries.get(key)?.placement.slot ?? null;
  }

  // ── Internals ────────────────────────────────────────────────────────────────────────────────

  private render(entry: Entry): void {
    for (const t of entry.targets) t.removeAttribute(T_ATTR);
    const { slot, own } = entry.placement;
    // The whole unit when nothing hangs under it; otherwise only its own parts, so replies stay readable.
    entry.targets = entry.placement.hasReplies() ? own.filter((el) => el.isConnected) : [slot];
    if (!entry.revealed) for (const t of entry.targets) t.setAttribute(T_ATTR, entry.transform);
    const needsMark = entry.transform !== "remove" && entry.info.mark;
    if (needsMark && (!entry.mark || !entry.mark.isConnected)) {
      entry.mark?.remove();
      entry.mark = entry.info.mark!();
      const first = entry.targets[0];
      first?.parentElement?.insertBefore(entry.mark, first);
    } else if (needsMark && entry.mark && entry.targets[0] && entry.mark.nextElementSibling !== entry.targets[0]) {
      entry.targets[0].parentElement?.insertBefore(entry.mark, entry.targets[0]);
    }
    if (!needsMark && entry.mark) {
      entry.mark.remove();
      entry.mark = undefined;
    }
  }

  private unapply(entry: Entry): void {
    for (const t of entry.targets) t.removeAttribute(T_ATTR);
    entry.targets = [];
    entry.mark?.remove();
    entry.mark = undefined;
  }

  /**
   * Groups consecutive collapsed units (whole slots, next to each other in the same list) into runs. The first
   * unit's note speaks for the run; the others' notes are hidden. Removed units between them do not break a run.
   */
  private relayoutRuns(): void {
    const heads = new Map<Entry, Entry[]>();
    for (const entry of this.entries.values()) {
      if (!entry.mark) continue;
      entry.mark.removeAttribute(RUN_ATTR);
      if (entry.transform !== "collapse" || entry.revealed || entry.targets[0] !== entry.placement.slot) continue;
      // Walk back over Signal's own notes and removed units to the previous visible sibling.
      let prev = entry.placement.slot.previousElementSibling as HTMLElement | null;
      while (prev && (prev.hasAttribute("data-signal-mark") || prev.getAttribute(T_ATTR) === "remove")) prev = prev.previousElementSibling as HTMLElement | null;
      const before = prev ? this.bySlot.get(prev) : undefined;
      if (before && before.transform === "collapse" && !before.revealed && before.targets[0] === before.placement.slot && before.mark) {
        let head = before;
        for (const [h, members] of heads) if (h === before || members.includes(before)) head = h;
        heads.set(head, [...(heads.get(head) ?? []), entry]);
      } else heads.set(entry, heads.get(entry) ?? []);
    }
    for (const [head, members] of heads) {
      for (const m of members) m.mark?.setAttribute(RUN_ATTR, "member");
      head.mark?.dispatchEvent(new CustomEvent("signal-run", { detail: { count: members.length + 1, keys: [head.key, ...members.map((m) => m.key)] } }));
    }
  }

  /** Restores every unit in the run a note heads. */
  revealRun(keys: string[]): void {
    const shown = keys.filter((k) => {
      const e = this.entries.get(k);
      if (!e || e.revealed) return false;
      e.revealed = true;
      this.render(e);
      return true;
    });
    this.relayoutRuns();
    if (shown.length) this.events.restored?.(shown, "section");
    this.events.changed?.();
  }
}
