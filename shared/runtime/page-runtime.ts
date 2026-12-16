/**
 * Signal inside a page: finds content with the platform's adapter, assesses it with the engine, decides with the
 * policy, and collapses or dims only what the decision says, beside a marker that explains it.
 *
 * Performance rules: nothing blocks rendering (work runs in idle time, in small slices); content near the viewport
 * goes first; each unit is assessed once (cached by id and text); DOM changes are batched; an engine that fails or is
 * slow leaves the content exactly as it was.
 */
import { heuristicEngine } from "../analysis/heuristic.ts";
import { hash } from "../analysis/text.ts";
import { decide, type Decision } from "../analysis/policy.ts";
import type { AnalysisEngine, AnalysisSession, Assessment } from "../analysis/types.ts";
import { adapterFor } from "../adapters/index.ts";
import { SEEN, type FoundUnit, type PlatformAdapter } from "../adapters/types.ts";
import { applyCorrection, siteState } from "../settings/preferences.ts";
import type { Preferences } from "../settings/schema.ts";
import { loadPreferences, onPreferencesChanged, updatePreferences } from "../settings/store.ts";
import { createMark } from "./mark.ts";

const STATE = "data-signal-state";
const ASSESS_TIMEOUT_MS = 300;
const SLICE_MS = 8;

interface Tracked {
  unit: FoundUnit;
  key: string;
  textHash: string;
  assessment?: Assessment;
  decision?: Decision;
  mark?: HTMLElement;
  revealed: boolean;
}

export interface PageStatus {
  platform: string | null;
  host: string;
  active: boolean;
  reason: string;
  intensity: string;
  pausedUntil?: number;
  analyzed: number;
  collapsed: number;
  dimmed: number;
  /** The most recent collapsed items on this page, for the popup's list. */
  hidden: Array<{ key: string; excerpt: string; reason: string }>;
  engine: string;
  /** Mean assessment time on this page, microseconds. */
  meanMicros: number;
}

export class PageRuntime {
  private prefs!: Preferences;
  private engine: AnalysisEngine;
  private sessions = new Map<string, AnalysisSession>();
  private tracked = new Map<string, Tracked>();
  /** Assessments by key+text, so a re-rendered unit is not assessed again. */
  private cache = new Map<string, Assessment>();
  private queue: Tracked[] = [];
  private near = new WeakSet<Element>();
  private scanTimer: ReturnType<typeof setTimeout> | null = null;
  private working = false;
  private threadId = "";
  private observer: MutationObserver | null = null;
  private visibility: IntersectionObserver | null = null;
  private pauseTimer: ReturnType<typeof setTimeout> | null = null;
  private timing = { total: 0, count: 0 };

  constructor(
    private readonly adapter: PlatformAdapter,
    private readonly doc: Document = document,
  ) {
    this.engine = heuristicEngine();
  }

  /** For a page script: the runtime for this page's platform, or null when Signal does not support it. */
  static forLocation(): PageRuntime | null {
    const adapter = adapterFor(new URL(location.href));
    return adapter ? new PageRuntime(adapter) : null;
  }

  async start(): Promise<void> {
    this.prefs = await loadPreferences();
    this.setEngine();
    onPreferencesChanged((prefs) => this.onPreferences(prefs));
    this.installStyle();
    this.visibility = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) this.near.add(e.target);
    }, { rootMargin: "1200px 0px" });
    this.observer = new MutationObserver(() => this.scheduleScan());
    this.observer.observe(this.doc.documentElement, { childList: true, subtree: true });
    // Single-page apps (YouTube) change the thread without a load.
    this.doc.addEventListener("yt-navigate-finish", () => this.scheduleScan(0));
    this.armPauseTimer();
    this.scheduleScan(0);
  }

  status(): PageStatus {
    const site = siteState(this.prefs, location.host);
    const all = [...this.tracked.values()];
    return {
      platform: this.adapter.label,
      host: location.host,
      active: site.active,
      reason: site.reason,
      intensity: site.intensity,
      ...(site.pausedUntil ? { pausedUntil: site.pausedUntil } : {}),
      analyzed: all.filter((t) => t.assessment).length,
      collapsed: all.filter((t) => t.decision?.action === "collapse").length,
      dimmed: all.filter((t) => t.decision?.action === "dim").length,
      hidden: all
        .filter((t) => t.decision?.action === "collapse")
        .slice(-25)
        .reverse()
        .map((t) => ({ key: t.key, excerpt: t.unit.item.text.slice(0, 90), reason: t.decision!.reasons[0] ?? t.decision!.summary })),
      engine: `${this.engine.id}@${this.engine.version}`,
      meanMicros: this.timing.count ? Math.round((this.timing.total / this.timing.count) * 1000) : 0,
    };
  }

  /** Shows a collapsed item and scrolls to it (from the popup's list). */
  reveal(key: string): boolean {
    const t = this.tracked.get(key);
    if (!t) return false;
    t.revealed = true;
    this.render(t);
    t.unit.element.scrollIntoView({ block: "center", behavior: "smooth" });
    return true;
  }

  // ── Scanning ───────────────────────────────────────────────────────────────

  private scheduleScan(delay = 200): void {
    if (this.scanTimer) return;
    this.scanTimer = setTimeout(() => {
      this.scanTimer = null;
      this.scan();
    }, delay);
  }

  private scan(): void {
    const url = new URL(location.href);
    const thread = this.adapter.threadId(this.doc, url);
    if (thread !== this.threadId) {
      if (this.threadId) this.resetPage();
      this.threadId = thread;
    }
    if (!siteState(this.prefs, location.host).active) return;
    let units: FoundUnit[];
    try {
      units = this.adapter.scan(this.doc, url);
    } catch {
      return; // a page Signal does not understand is left alone
    }
    for (const unit of units) {
      if (!unit.item.text.trim()) continue; // not rendered yet: looked at again on the next scan
      const key = `${unit.item.platform}:${unit.item.id}`;
      unit.element.setAttribute(SEEN, key);
      const existing = this.tracked.get(key);
      if (existing && existing.unit.element !== unit.element) {
        // The site re-rendered this unit: carry the decision over to the new element.
        existing.mark?.remove();
        existing.unit = unit;
        existing.mark = undefined;
        this.render(existing);
        continue;
      }
      const t: Tracked = { unit, key, textHash: hash(unit.item.text), revealed: false };
      this.tracked.set(key, t);
      this.visibility?.observe(unit.element);
      this.queue.push(t);
    }
    this.pump();
  }

  /** Works through the queue in idle time, near-viewport units first, a few milliseconds at a time. */
  private pump(): void {
    if (this.working || !this.queue.length) return;
    this.working = true;
    const idle = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => void }).requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 16));
    idle(() => void this.slice().finally(() => {
      this.working = false;
      if (this.queue.length) this.pump();
    }), { timeout: 500 });
  }

  private async slice(): Promise<void> {
    const started = performance.now();
    // Near-viewport first; IntersectionObserver reports shortly after observe(), so a fresh unit may not be marked yet.
    this.queue.sort((a, b) => Number(this.near.has(b.unit.element)) - Number(this.near.has(a.unit.element)));
    while (this.queue.length && performance.now() - started < SLICE_MS) {
      const t = this.queue.shift()!;
      if (!this.tracked.has(t.key)) continue;
      const cached = this.cache.get(`${t.key}:${t.textHash}`);
      if (cached) t.assessment = cached;
      else {
        const t0 = performance.now();
        const result = await this.assess(t);
        if (!result) continue; // unavailable or too slow: the content stays as it was
        this.timing.total += performance.now() - t0;
        this.timing.count++;
        t.assessment = result;
        this.cache.set(`${t.key}:${t.textHash}`, result);
      }
      this.decideAndRender(t);
    }
  }

  private async assess(t: Tracked): Promise<Assessment | null> {
    let session = this.sessions.get(t.unit.item.threadId);
    if (!session) this.sessions.set(t.unit.item.threadId, (session = this.engine.openSession()));
    try {
      const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), ASSESS_TIMEOUT_MS));
      const result = await Promise.race([session.assess([t.unit.item]).then((r) => r[0] ?? null), timeout]);
      return result;
    } catch {
      return null;
    }
  }

  // ── Deciding and rendering ─────────────────────────────────────────────────

  private decideAndRender(t: Tracked): void {
    if (!t.assessment) return;
    const site = siteState(this.prefs, location.host);
    t.decision = site.active ? decide(t.unit.item, t.assessment, this.prefs, site.intensity) : undefined;
    this.render(t);
  }

  private render(t: Tracked): void {
    const { body, element } = t.unit;
    const action = t.decision && siteState(this.prefs, location.host).active ? t.decision.action : "show";
    const wanted = action === "show" ? null : t.revealed ? "revealed" : action;
    if (wanted === null || wanted === "revealed") body.removeAttribute(STATE);
    else body.setAttribute(STATE, wanted);
    if (action === "show") {
      t.mark?.remove();
      t.mark = undefined;
      return;
    }
    if (!t.mark || !t.mark.isConnected) {
      t.mark?.remove();
      t.mark = createMark(t.decision!, t.assessment!, {
        reveal: () => ((t.revealed = true), body.removeAttribute(STATE)),
        hideAgain: () => ((t.revealed = false), body.setAttribute(STATE, action)),
        useful: () => void this.correct(t, "useful"),
        wronglyFiltered: () => void this.correct(t, "wrongly-filtered"),
        ...(t.unit.item.author ? { alwaysShowAuthor: () => void this.allowAuthor(t) } : {}),
      }, t.unit.item.author);
      body.parentElement?.insertBefore(t.mark, body);
    }
    void element;
  }

  private async correct(t: Tracked, verdict: "useful" | "wrongly-filtered"): Promise<void> {
    t.revealed = true;
    t.unit.body.removeAttribute(STATE);
    const rules = (t.assessment?.findings ?? []).filter((f) => !f.rule.startsWith("value.")).map((f) => f.rule);
    await updatePreferences((prefs) => applyCorrection(prefs, { itemKey: t.key, verdict, rules, site: location.host, excerpt: t.unit.item.text.slice(0, 80) }).prefs);
  }

  private async allowAuthor(t: Tracked): Promise<void> {
    const entry = `${t.unit.item.platform}:${t.unit.item.author}`;
    await updatePreferences((prefs) => (prefs.allowAuthors.includes(entry) ? prefs : { ...prefs, allowAuthors: [...prefs.allowAuthors, entry] }));
  }

  // ── Preferences and lifecycle ─────────────────────────────────────────────

  private setEngine(): void {
    this.engine = heuristicEngine({ mutedRules: new Set(Object.keys(this.prefs.mutedRules)) });
    this.sessions.clear();
  }

  private onPreferences(prefs: Preferences): void {
    const mutedChanged = Object.keys(prefs.mutedRules).sort().join() !== Object.keys(this.prefs.mutedRules).sort().join();
    this.prefs = prefs;
    this.armPauseTimer();
    if (mutedChanged) {
      // A rule switched off changes the assessments themselves: assess again (cheap).
      this.setEngine();
      this.cache.clear();
      for (const t of this.tracked.values()) {
        t.assessment = undefined;
        this.queue.push(t);
      }
      this.pump();
    }
    for (const t of this.tracked.values()) this.decideAndRender(t);
    if (siteState(prefs, location.host).active) this.scheduleScan(0);
  }

  /** A pause ends by itself: wake up when it does. */
  private armPauseTimer(): void {
    if (this.pauseTimer) clearTimeout(this.pauseTimer);
    const until = siteState(this.prefs, location.host).pausedUntil;
    if (until) this.pauseTimer = setTimeout(() => this.onPreferences(this.prefs), Math.max(0, until - Date.now()) + 50);
  }

  /** A new thread in a single-page app: forget the old one and put its content back exactly as it was. */
  private resetPage(): void {
    for (const t of this.tracked.values()) {
      t.mark?.remove();
      t.unit.body.removeAttribute(STATE);
      t.unit.element.removeAttribute(SEEN);
      this.visibility?.unobserve(t.unit.element);
    }
    this.tracked.clear();
    this.queue = [];
    this.sessions.clear();
  }

  private installStyle(): void {
    if (this.doc.getElementById("signal-style")) return;
    const style = this.doc.createElement("style");
    style.id = "signal-style";
    style.textContent = `[${STATE}="collapse"]{display:none!important}[${STATE}="dim"]{opacity:.45!important;transition:opacity .15s}[${STATE}="dim"]:hover{opacity:.95!important}`;
    (this.doc.head ?? this.doc.documentElement).append(style);
  }
}
