/**
 * Signal inside a page: finds content and ads with the platform's adapter, assesses content with the engine, decides
 * with the policy, and hands every change to the page to the transformation engine (shared/transform), which applies
 * it reversibly.
 *
 * Order of work on a page: the page renders untouched; ads the adapter recognises are removed first (no analysis
 * needed); then content near the viewport is analysed and cleaned, then the rest; then every later change the site
 * makes (infinite scroll, replies loading, single-page navigation) is handled the same way, incrementally.
 *
 * Performance rules: nothing blocks rendering (work runs in idle time, in small slices); a scan after DOM changes
 * looks only at units not yet taken in, never re-reads the page; each unit is assessed once (cached by id and text);
 * an engine that fails or is slow leaves the content exactly as it was.
 */
import { copyOf, type DiscussionContent } from "../reader/content.ts";
import { heuristicEngine } from "../analysis/heuristic.ts";
import { hash } from "../analysis/text.ts";
import { decide, type Decision } from "../analysis/policy.ts";
import type { AnalysisEngine, AnalysisSession, Assessment } from "../analysis/types.ts";
import { adapterFor } from "../adapters/index.ts";
import { AD_SEEN, SEEN, type FoundUnit, type PlatformAdapter } from "../adapters/types.ts";
import { applyCorrection, siteState } from "../settings/preferences.ts";
import type { CorrectionVerdict, Preferences } from "../settings/schema.ts";
import type { Account, CorrectionReport, PreferenceStore } from "../settings/store.ts";
import { Transformer, type RestoreListItem } from "../transform/transformer.ts";
import { createMark } from "./mark.ts";
import { createSummary } from "./summary.ts";

const ASSESS_TIMEOUT_MS = 300;
const SLICE_MS = 8;

interface Tracked {
  unit: FoundUnit;
  key: string;
  textHash: string;
  assessment?: Assessment;
  decision?: Decision;
}

export interface PageStatus {
  platform: string | null;
  host: string;
  active: boolean;
  reason: string;
  intensity: string;
  pausedUntil?: number;
  /** Ad filtering on this site. */
  ads: boolean;
  analyzed: number;
  removed: number;
  collapsed: number;
  dimmed: number;
  adsRemoved: number;
  showingAll: boolean;
  /** Whether Signal's reading view is open over the page (set by the page script). */
  reading?: boolean;
  /** What Signal changed on this page, most recent first. */
  changes: RestoreListItem[];
  engine: string;
  /** Whether these are the person's own preferences (signed in to the extension) or the defaults, and why. */
  account: Account;
  /** Feedback given on this page that could not be recorded (nobody signed in, or the instance did not answer). */
  unrecorded: number;
  /** Mean assessment time on this page, microseconds. */
  meanMicros: number;
  /** Work done: scans, units taken in, assessments, cache hits. */
  work: { scans: number; taken: number; assessed: number; cacheHits: number };
}

export class PageRuntime {
  private prefs!: Preferences;
  private account: Account = "unreachable";
  private unrecorded = 0;
  /** Reads of the preferences started, so only the latest one applies. */
  private reads = 0;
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
  private readonly transformer: Transformer;
  private adKeys = new Map<string, HTMLElement>();
  private summary = createSummary({ showAll: (on) => this.showAll(on), undo: () => void this.undo() });
  private summaryFrame = 0;
  private pendingFeedback: CorrectionReport[] = [];
  private feedbackTimer: ReturnType<typeof setTimeout> | null = null;
  /** Scans run, units taken in, assessments made: for the tests that check nothing is processed twice. */
  readonly stats = { scans: 0, taken: 0, assessed: 0, cacheHits: 0 };

  constructor(
    private readonly adapter: PlatformAdapter,
    private readonly store: PreferenceStore,
    private readonly doc: Document = document,
  ) {
    this.engine = heuristicEngine();
    this.transformer = new Transformer(doc, {
      restored: (keys, how) => this.recordRestores(keys, how),
      changed: () => this.scheduleSummary(),
    });
  }

  /** For a page script: the runtime for this page's platform, or null when Signal does not support it. */
  static forLocation(store: PreferenceStore): PageRuntime | null {
    const adapter = adapterFor(new URL(location.href));
    return adapter ? new PageRuntime(adapter, store) : null;
  }

  async start(): Promise<void> {
    const loaded = await this.store.load();
    this.prefs = loaded.prefs;
    this.account = loaded.account;
    this.setEngine();
    // A page script cannot hold a live query: it reads again when the popup says something changed, and when the
    // person comes back to the tab (a change made elsewhere: another tab, another device, Settings).
    this.doc.addEventListener("visibilitychange", () => {
      if (this.doc.visibilityState === "visible") void this.refreshPreferences();
    });
    this.transformer.installStyle();
    this.visibility = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) this.near.add(e.target);
    }, { rootMargin: "1200px 0px" });
    this.observer = new MutationObserver((records) => {
      // Signal's own changes (attributes, its notes) do not need a scan.
      if (records.every((r) => [...r.addedNodes, ...r.removedNodes].every((n) => n.nodeType === 1 && ((n as Element).hasAttribute?.("data-signal-mark") || (n as Element).hasAttribute?.("data-signal-reader"))))) return;
      this.scheduleScan();
    });
    this.observer.observe(this.doc.documentElement, { childList: true, subtree: true });
    // Single-page apps (YouTube) change the thread without a load.
    this.doc.addEventListener("yt-navigate-finish", () => this.scheduleScan(0));
    this.armPauseTimer();
    this.scheduleScan(0);
  }

  status(): PageStatus {
    const site = siteState(this.prefs, location.host);
    const counts = this.transformer.counts();
    return {
      platform: this.adapter.label,
      host: location.host,
      active: site.active,
      reason: site.reason,
      intensity: site.intensity,
      ...(site.pausedUntil ? { pausedUntil: site.pausedUntil } : {}),
      ads: site.ads,
      analyzed: [...this.tracked.values()].filter((t) => t.assessment).length,
      removed: counts.removed,
      collapsed: counts.collapsed,
      dimmed: counts.dimmed,
      adsRemoved: counts.ads,
      showingAll: this.transformer.showingEverything,
      changes: this.transformer.list(40),
      engine: `${this.engine.id}@${this.engine.version}`,
      account: this.account,
      unrecorded: this.unrecorded,
      meanMicros: this.timing.count ? Math.round((this.timing.total / this.timing.count) * 1000) : 0,
      work: { ...this.stats },
    };
  }

  /** Reads the person's preferences from the instance again and applies any change. */
  async refreshPreferences(): Promise<void> {
    const n = ++this.reads;
    const loaded = await this.store.load();
    // Reads can overlap (after feedback, on a message from the popup, on coming back to the tab): only the one
    // started last may apply, or an older answer could undo a newer change.
    if (n !== this.reads) return;
    this.account = loaded.account;
    // An instance that did not answer is not a reason to drop the preferences this page already has.
    if (loaded.account === "unreachable") return;
    // Nothing changed: leave the page alone (a re-render would also disturb what the person is doing on it).
    if (JSON.stringify(loaded.prefs) === JSON.stringify(this.prefs)) return;
    this.onPreferences(loaded.prefs);
  }

  /** Shows one item Signal hid, and scrolls to it (from the popup's list). */
  reveal(key: string): boolean {
    const slot = this.transformer.slotOf(key);
    const shown = this.transformer.reveal(key);
    slot?.scrollIntoView({ block: "center", behavior: "smooth" });
    return shown;
  }

  /** Temporarily shows everything Signal hid on this page (or hides it again). Not stored: a reload cleans again. */
  showAll(on: boolean): boolean {
    this.transformer.showAll(on);
    return on;
  }

  /** Restores the most recent transformation. */
  undo(): string | null {
    const key = this.transformer.undo();
    if (key) this.transformer.slotOf(key)?.scrollIntoView({ block: "center", behavior: "smooth" });
    return key;
  }

  /**
   * The discussion on this page as Signal tracks it, for the reading view: in page order, nested as on the page, each
   * comment's own content copied (never reworded), and the ones Signal hid marked with the reason. Null when this page
   * is not a single discussion (a feed, or a video page, which is cleaned in place so the player keeps working).
   */
  discussion(): DiscussionContent | null {
    if (this.adapter.id !== "reddit") return null;
    const units = [...this.tracked.values()].filter((t) => t.unit.element.isConnected);
    const post = units.find((t) => t.unit.item.kind === "post" && t.unit.placement.hasReplies());
    const comments = units.filter((t) => t.unit.item.kind === "comment" || t.unit.item.kind === "reply");
    if (!post || !comments.length) return null;
    comments.sort((a, b) => (a.unit.element.compareDocumentPosition(b.unit.element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    const elements = new Set(comments.map((t) => t.unit.element));
    const depthOf = (el: Element): number => {
      let d = 0;
      for (let p = el.parentElement; p; p = p.parentElement) if (elements.has(p as HTMLElement)) d++;
      return d;
    };
    const postBody = post.unit.placement.own[0];
    return {
      kind: "discussion",
      title: post.unit.item.text.split("\n")[0] || document.title,
      source: location.href,
      post: { author: post.unit.item.author ?? null, body: postBody ? copyOf(postBody, this.doc) : null },
      comments: comments.map((t) => {
        const transform = this.transformer.transformOf(t.key);
        const hidden = transform === "remove" || transform === "collapse";
        return {
          key: t.key,
          author: t.unit.item.author ?? null,
          depth: depthOf(t.unit.element),
          body: copyOf(t.unit.body, this.doc),
          hidden: hidden ? (t.decision?.reasons[0] ?? t.decision?.summary ?? "low value") : null,
          softened: transform === "dim",
        };
      }),
    };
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
    this.stats.scans++;
    const url = new URL(location.href);
    const thread = this.adapter.threadId(this.doc, url);
    if (thread !== this.threadId) {
      if (this.threadId) this.resetPage();
      this.threadId = thread;
    }
    const site = siteState(this.prefs, location.host);
    if (!site.active) return;
    // The site re-rendered or recycled elements: put transformations right before looking for new content.
    for (const key of this.transformer.reconcile()) this.forget(key);
    this.verifyNear();
    if (site.ads) this.removeAds(url);
    let units: FoundUnit[];
    try {
      units = this.adapter.scan(this.doc, url);
    } catch {
      units = []; // a page Signal does not understand is left alone
    }
    for (const unit of units) {
      if (!unit.item.text.trim()) continue; // not rendered yet: looked at again on the next scan
      const key = `${unit.item.platform}:${unit.item.id}`;
      unit.element.setAttribute(SEEN, key);
      this.stats.taken++;
      const existing = this.tracked.get(key);
      if (existing) {
        // The site re-rendered this unit: carry the decision over to the new element.
        existing.unit = unit;
        this.visibility?.observe(unit.placement.slot);
        this.render(existing);
        continue;
      }
      const t: Tracked = { unit, key, textHash: hash(unit.item.text) };
      this.tracked.set(key, t);
      this.visibility?.observe(unit.placement.slot);
      this.queue.push(t);
    }
    this.mountSummary(url);
    this.pump();
  }

  /** Units near the viewport that the site recycled for other content: taken in again. Cheap, and bounded. */
  private verifyNear(): void {
    for (const t of this.tracked.values()) {
      const { placement, element } = t.unit;
      if (!placement.stillHolds || !this.near.has(placement.slot) || !element.isConnected) continue;
      if (!placement.stillHolds()) this.forget(t.key);
    }
  }

  private forget(key: string): void {
    const t = this.tracked.get(key);
    this.transformer.clear(key);
    if (!t) return;
    if (t.unit.element.getAttribute(SEEN) === key) t.unit.element.removeAttribute(SEEN);
    this.tracked.delete(key);
    this.scheduleScan(0);
  }

  private removeAds(url: URL): void {
    if (!this.adapter.ads) return;
    let ads;
    try {
      ads = this.adapter.ads(this.doc, url);
    } catch {
      return;
    }
    for (const ad of ads) {
      this.adKeys.set(ad.key, ad.element);
      this.transformer.apply(ad.key, { slot: ad.element, own: [ad.element], hasReplies: () => false }, "remove", { kind: "ad", reason: ad.label, excerpt: ad.label });
    }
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
    this.queue.sort((a, b) => Number(this.near.has(b.unit.placement.slot)) - Number(this.near.has(a.unit.placement.slot)));
    while (this.queue.length && performance.now() - started < SLICE_MS) {
      const t = this.queue.shift()!;
      if (this.tracked.get(t.key) !== t) continue;
      const cached = this.cache.get(`${t.key}:${t.textHash}`);
      if (cached) {
        t.assessment = cached;
        this.stats.cacheHits++;
      } else {
        const t0 = performance.now();
        const result = await this.assess(t);
        if (!result) continue; // unavailable or too slow: the content stays as it was
        this.timing.total += performance.now() - t0;
        this.timing.count++;
        this.stats.assessed++;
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
      return await Promise.race([session.assess([t.unit.item]).then((r) => r[0] ?? null), timeout]);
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
    const action = t.decision && siteState(this.prefs, location.host).active ? t.decision.action : "show";
    const { placement } = t.unit;
    // Nothing of its own to hide (a post on its own page with no text): leave it.
    if (action === "show" || (placement.hasReplies() && !placement.own.length)) {
      this.transformer.clear(t.key);
      return;
    }
    const decision = t.decision!;
    const assessment = t.assessment!;
    this.transformer.apply(t.key, placement, action, {
      kind: t.unit.item.kind,
      reason: decision.reasons[0] ?? decision.summary,
      excerpt: t.unit.item.text.slice(0, 90),
      mark: () =>
        createMark(decision, assessment, {
          reveal: () => this.transformer.reveal(t.key),
          hideAgain: () => this.transformer.hideAgain(t.key),
          revealRun: (keys) => this.transformer.revealRun(keys),
          useful: () => void this.correct(t, "useful"),
          wronglyFiltered: () => void this.correct(t, "wrongly-filtered"),
          correctlyFiltered: () => void this.correct(t, "correctly-filtered"),
          ...(t.unit.item.author ? { alwaysShowAuthor: () => void this.allowAuthor(t) } : {}),
        }, t.unit.item.author),
    });
  }

  private rulesOf(t: Tracked | undefined): string[] {
    return (t?.assessment?.findings ?? []).filter((f) => !f.rule.startsWith("value.")).map((f) => f.rule);
  }

  private report(t: Tracked, verdict: CorrectionVerdict): CorrectionReport {
    return { itemKey: t.key, verdict, rules: this.rulesOf(t), site: location.host, excerpt: t.unit.item.text.slice(0, 80) };
  }

  /**
   * Feedback takes effect on this page at once (the same rule the instance applies), and is then recorded on the
   * instance, whose answer is what the page keeps. If it cannot be recorded, the page says so in its status.
   */
  private async correct(t: Tracked, verdict: "useful" | "wrongly-filtered" | "correctly-filtered"): Promise<void> {
    if (verdict !== "correctly-filtered") this.transformer.reveal(t.key);
    const report = this.report(t, verdict);
    this.onPreferences(applyCorrection(this.prefs, { ...report, at: Date.now() }).prefs);
    await this.send([report]);
  }

  /** Restores are recorded too (Settings shows them); they change nothing by themselves. Batched. */
  private recordRestores(keys: string[], _how: string): void {
    for (const key of keys) {
      const t = this.tracked.get(key);
      if (!t) continue; // ads: nothing to learn from
      this.pendingFeedback.push(this.report(t, "restored"));
    }
    if (this.feedbackTimer || !this.pendingFeedback.length) return;
    this.feedbackTimer = setTimeout(() => {
      this.feedbackTimer = null;
      void this.send(this.pendingFeedback.splice(0));
    }, 1000);
  }

  private async send(items: CorrectionReport[]): Promise<void> {
    if (!items.length) return;
    try {
      await this.store.record(items);
      this.account = "signed-in";
      await this.refreshPreferences();
    } catch (error) {
      this.account = this.store.accountOf(error);
      this.unrecorded += items.length;
    }
  }

  private async allowAuthor(t: Tracked): Promise<void> {
    const entry = `${t.unit.item.platform}:${t.unit.item.author}`;
    if (!this.prefs.allowAuthors.includes(entry)) this.onPreferences({ ...this.prefs, allowAuthors: [...this.prefs.allowAuthors, entry] });
    try {
      this.onPreferences(await this.store.allowAuthor(entry));
      this.account = "signed-in";
    } catch (error) {
      this.account = this.store.accountOf(error);
      this.unrecorded += 1;
    }
  }

  // ── The summary line ───────────────────────────────────────────────────────

  private mountSummary(url: URL): void {
    if (this.summary.host.isConnected) return;
    const anchor = this.adapter.summaryAnchor?.(this.doc, url);
    anchor?.parentElement?.insertBefore(this.summary.host, anchor);
    this.scheduleSummary();
  }

  private scheduleSummary(): void {
    if (this.summaryFrame) return;
    this.summaryFrame = requestAnimationFrame(() => {
      this.summaryFrame = 0;
      this.summary.update(this.transformer.counts(), this.transformer.showingEverything);
    });
  }

  // ── Preferences and lifecycle ─────────────────────────────────────────────

  private setEngine(): void {
    this.engine = heuristicEngine({ mutedRules: new Set(Object.keys(this.prefs.mutedRules)) });
    this.sessions.clear();
  }

  private onPreferences(prefs: Preferences): void {
    const mutedChanged = Object.keys(prefs.mutedRules).sort().join() !== Object.keys(this.prefs.mutedRules).sort().join();
    const wasAds = siteState(this.prefs, location.host).ads;
    this.prefs = prefs;
    this.armPauseTimer();
    const site = siteState(prefs, location.host);
    if (!site.active) {
      // Off, paused or disabled here: the page goes back exactly as it was, at once.
      this.transformer.reset();
      this.clearAds();
      return;
    }
    if (wasAds && !site.ads) this.clearAds();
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
    this.scheduleScan(0);
  }

  private clearAds(): void {
    for (const [key, el] of this.adKeys) {
      this.transformer.clear(key);
      el.removeAttribute(AD_SEEN);
    }
    for (const el of this.doc.querySelectorAll(`[${AD_SEEN}]`)) el.removeAttribute(AD_SEEN);
    this.adKeys.clear();
  }

  /** A pause ends by itself: wake up when it does. */
  private armPauseTimer(): void {
    if (this.pauseTimer) clearTimeout(this.pauseTimer);
    const until = siteState(this.prefs, location.host).pausedUntil;
    if (until) this.pauseTimer = setTimeout(() => this.onPreferences(this.prefs), Math.max(0, until - Date.now()) + 50);
  }

  /** A new thread in a single-page app: forget the old one and put its content back exactly as it was. */
  private resetPage(): void {
    this.transformer.reset();
    for (const t of this.tracked.values()) {
      t.unit.element.removeAttribute(SEEN);
      this.visibility?.unobserve(t.unit.placement.slot);
    }
    this.clearAds();
    this.tracked.clear();
    this.queue = [];
    this.sessions.clear();
    this.summary.host.remove();
  }
}
