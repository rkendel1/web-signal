/**
 * The policy: an Assessment plus the person's preferences becomes a Decision. Engines measure; the policy decides.
 *
 * Categories are judged separately (policy decides from each one the person has switched on), and conservatively:
 * low confidence never removes anything, and only clear, confidently identified noise is removed outright.
 * "Removed" means taken out of the page's layout, never out of the page: every decision can be undone.
 */
import type { Category, ContentCategory, Intensity, Preferences } from "../settings/schema.ts";
import { combineValue } from "./heuristic.ts";
import type { Assessment, ContentItem } from "./types.ts";

export type Classification = "keep" | "review" | "filter";
/** show: untouched. dim: de-emphasized. collapse: out of the layout, behind a one-line note. remove: out of the layout. */
export type Action = "show" | "dim" | "collapse" | "remove";

export interface Decision {
  classification: Classification;
  action: Action;
  /** The category that decided it, when one did. */
  category?: ContentCategory;
  /** Why, in a sentence. */
  summary: string;
  /** The individual reasons (finding labels), most important first. */
  reasons: string[];
  /** What decided it: the engine's signals, or one of the person's own rules. */
  source: "signals" | "kept-item" | "allowed-author";
}

type Switches = Pick<Preferences, "categories">;

/** Thresholds per intensity. Strict filters more and collapses mixed items too. */
const THRESHOLDS: Record<Intensity, { noise: number; value: number; minConfidence: "low" | "medium" }> = {
  gentle: { noise: 0.6, value: 0.4, minConfidence: "medium" },
  balanced: { noise: 0.55, value: 0.42, minConfidence: "low" },
  strict: { noise: 0.45, value: 0.48, minConfidence: "low" },
};

/** Combines independent signals: 1 - Π(1 - w). */
const noisyOr = (weights: readonly number[]): number => 1 - weights.reduce((acc, w) => acc * (1 - Math.min(1, Math.max(0, w))), 1);

/** Which category a finding's rule belongs to. Value findings ("value.*") belong to none. */
export function categoryOfRule(rule: string): ContentCategory | null {
  if (rule.startsWith("bait.")) return "bait";
  if (rule.startsWith("spam.")) return "promotional";
  if (rule.startsWith("synthetic.")) return "ai";
  if (rule.startsWith("generic.")) return "generic";
  if (rule.startsWith("ritual.") || rule === "repetition.template") return "repetitive";
  if (rule === "repetition.near-duplicate") return "duplicates";
  return null;
}

/** How strongly each content category applies, 0..1, from the engine's findings and scores. */
export function categoryScores(a: Assessment): Record<ContentCategory, number> {
  const by = (c: ContentCategory) => noisyOr(a.findings.filter((f) => f.weight > 0 && categoryOfRule(f.rule) === c).map((f) => f.weight));
  const promotional = by("promotional");
  // Shouting and exclamation walls raise manipulation without a phrase rule: that is bait, not promotion.
  const bait = Math.max(by("bait"), promotional ? 0 : a.scores.manipulation);
  // A bare word or three with nothing specific. Off by default: "Rust" can be a whole answer.
  const lowSubstance = a.wordCount <= 3 && a.value < 0.34 && a.noise < 0.3 ? 0.7 : 0;
  return { bait, promotional, ai: a.scores.synthetic, generic: a.generic, repetitive: by("repetitive"), duplicates: by("duplicates"), lowSubstance };
}

/** The strongest category the person has switched on, and its score. */
function strongest(scores: Record<ContentCategory, number>, on: Record<Category, boolean>): { category?: ContentCategory; noise: number } {
  let best: { category?: ContentCategory; noise: number } = { noise: 0 };
  for (const [c, v] of Object.entries(scores) as Array<[ContentCategory, number]>) if (c !== "lowSubstance" && on[c] && v > best.noise) best = { category: c, noise: v };
  return best;
}

export function classify(a: Assessment, prefs: Switches, intensity: Intensity = "gentle"): Classification {
  return judge(a, prefs, intensity).classification;
}

function judge(a: Assessment, prefs: Switches, intensity: Intensity): { classification: Classification; category?: ContentCategory } {
  const s = a.scores;
  const on = prefs.categories;
  const scores = categoryScores(a);
  const { category, noise } = strongest(scores, on);
  // Switching off a category that lowers originality (copies, templates, formulas) also stops it lowering value.
  const value = on.generic && on.duplicates && on.repetitive && on.ai ? a.value : combineValue({ ...s, originality: Math.max(s.originality, 0.8) }, a.relevanceKnown);
  const t = THRESHOLDS[intensity];
  if (noise >= t.noise && value < t.value) return { classification: "filter", category };
  // Promotion, scams and bait stay filtered even when they carry a few specifics ($12,000, a phone number).
  const pushy = Math.max(on.promotional ? scores.promotional : 0, on.bait ? scores.bait : 0);
  if (pushy >= 0.8 && value < 0.6) return { classification: "filter", category: on.promotional && scores.promotional >= scores.bait ? "promotional" : "bait" };
  // Heavily formulaic and nothing concrete: content words alone do not make it substantive.
  if (on.ai && s.synthetic >= 0.85 && s.specificity < 0.4 && value < 0.65) return { classification: "filter", category: "ai" };
  if (on.lowSubstance && scores.lowSubstance >= 0.7) return { classification: "filter", category: "lowSubstance" };
  if (value >= t.value && noise < t.noise) return { classification: "keep" };
  if (value >= 0.55) return { classification: "keep" };
  return { classification: "review", ...(category ? { category } : {}) };
}

const ACTIONS: Record<Intensity, Record<Classification, Action>> = {
  gentle: { keep: "show", review: "show", filter: "collapse" },
  balanced: { keep: "show", review: "dim", filter: "collapse" },
  strict: { keep: "show", review: "collapse", filter: "collapse" },
};

/** Categories whose confident matches are removed outright rather than collapsed behind a note. */
const REMOVABLE: ReadonlySet<ContentCategory> = new Set(["bait", "promotional", "repetitive", "duplicates", "ai"]);

export function decide(item: Pick<ContentItem, "id" | "platform" | "author">, a: Assessment, prefs: Preferences, intensity: Intensity = prefs.intensity): Decision {
  const key = `${item.platform}:${item.id}`;
  if (prefs.keep.includes(key)) return { classification: "keep", action: "show", summary: "You marked this as useful.", reasons: [], source: "kept-item" };
  if (item.author && prefs.allowAuthors.includes(`${item.platform}:${item.author}`)) return { classification: "keep", action: "show", summary: `You always show ${item.author}.`, reasons: [], source: "allowed-author" };

  const { classification, category } = judge(a, prefs, intensity);
  let action = ACTIONS[intensity][classification];
  // Unsure about a filter: de-emphasize rather than collapse.
  if (action === "collapse" && classification === "filter" && a.confidence === "low" && THRESHOLDS[intensity].minConfidence === "medium") action = "dim";
  // Strict collapses mixed items only when something counted against them; merely short ones are dimmed.
  if (action === "collapse" && classification === "review" && a.noise < 0.3) action = "dim";
  // Clear, confident noise of a removable kind leaves the layout entirely: high confidence, or medium when strict.
  if (action === "collapse" && classification === "filter" && category && REMOVABLE.has(category) && (a.confidence === "high" || (intensity === "strict" && a.confidence === "medium"))) action = "remove";
  const reasons = reasonsFor(a, prefs);
  return { classification, action, ...(category ? { category } : {}), summary: summarize(classification, reasons), reasons, source: "signals" };
}

/** Negative findings first (strongest first), then positive ones; categories the person switched off are left out. */
export function reasonsFor(a: Assessment, prefs: Switches): string[] {
  const off = (rule: string): boolean => {
    const c = categoryOfRule(rule);
    return c !== null && !prefs.categories[c];
  };
  const negative = a.findings.filter((f) => !f.rule.startsWith("value.") && !off(f.rule)).sort((x, y) => y.weight - x.weight);
  const positive = a.findings.filter((f) => f.rule.startsWith("value.")).sort((x, y) => y.weight - x.weight);
  return [...new Set([...negative, ...positive].map((f) => f.label))];
}

function summarize(c: Classification, reasons: string[]): string {
  const top = reasons.slice(0, 2).join("; ").toLowerCase();
  if (c === "filter") return top ? `Likely low-value: ${top}.` : "Likely low-value.";
  if (c === "review") return top ? `Mixed: ${top}.` : "Too little to judge.";
  return top ? `Looks useful: ${top}.` : "Looks fine.";
}
