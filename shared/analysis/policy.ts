/**
 * The policy: an Assessment plus the person's preferences becomes a Decision. Engines measure; the policy decides.
 * Conservative by default: at the default intensity only confident "filter" items are collapsed, and nothing is
 * ever removed from the page.
 */
import type { Preferences, Intensity } from "../settings/schema.ts";
import { combineValue } from "./heuristic.ts";
import type { Assessment, ContentItem } from "./types.ts";

export type Classification = "keep" | "review" | "filter";
export type Action = "show" | "dim" | "collapse";

export interface Decision {
  classification: Classification;
  action: Action;
  /** Why, in a sentence. */
  summary: string;
  /** The individual reasons (finding labels), most important first. */
  reasons: string[];
  /** What decided it: the engine's signals, or one of the person's own rules. */
  source: "signals" | "kept-item" | "allowed-author";
}

/** Thresholds per intensity. Strict filters more and collapses mixed items too. */
const THRESHOLDS: Record<Intensity, { noise: number; value: number; minConfidence: "low" | "medium" }> = {
  gentle: { noise: 0.6, value: 0.4, minConfidence: "medium" },
  balanced: { noise: 0.55, value: 0.42, minConfidence: "low" },
  strict: { noise: 0.45, value: 0.48, minConfidence: "low" },
};

export function classify(a: Assessment, prefs: Pick<Preferences, "signals">, intensity: Intensity = "gentle"): Classification {
  const s = a.scores;
  const on = prefs.signals;
  const noise = Math.max(on.manipulation ? s.manipulation : 0, on.synthetic ? s.synthetic : 0, on.repetition ? s.repetition : 0, on.generic ? a.generic : 0);
  // Switching a signal off also stops it lowering originality.
  const value = on.generic && on.repetition && on.synthetic ? a.value : combineValue({ ...s, originality: Math.max(s.originality, 0.8) }, a.relevanceKnown);
  const t = THRESHOLDS[intensity];
  if (noise >= t.noise && value < t.value) return "filter";
  // Promotion and scams stay filtered even when they carry a few specifics ($12,000, a phone number).
  if (on.manipulation && s.manipulation >= 0.8 && value < 0.6) return "filter";
  // Heavily formulaic and nothing concrete: content words alone do not make it substantive.
  if (on.synthetic && s.synthetic >= 0.85 && s.specificity < 0.4 && value < 0.65) return "filter";
  if (value >= t.value && noise < t.noise) return "keep";
  if (value >= 0.55) return "keep";
  return "review";
}

const ACTIONS: Record<Intensity, Record<Classification, Action>> = {
  gentle: { keep: "show", review: "show", filter: "collapse" },
  balanced: { keep: "show", review: "dim", filter: "collapse" },
  strict: { keep: "show", review: "collapse", filter: "collapse" },
};

export function decide(item: Pick<ContentItem, "id" | "platform" | "author">, a: Assessment, prefs: Preferences, intensity: Intensity = prefs.intensity): Decision {
  const key = `${item.platform}:${item.id}`;
  if (prefs.keep.includes(key)) return { classification: "keep", action: "show", summary: "You marked this as useful.", reasons: [], source: "kept-item" };
  if (item.author && prefs.allowAuthors.includes(`${item.platform}:${item.author}`)) return { classification: "keep", action: "show", summary: `You always show ${item.author}.`, reasons: [], source: "allowed-author" };

  const classification = classify(a, prefs, intensity);
  let action = ACTIONS[intensity][classification];
  // Unsure about a filter: de-emphasize rather than collapse.
  if (action === "collapse" && classification === "filter" && a.confidence === "low" && THRESHOLDS[intensity].minConfidence === "medium") action = "dim";
  // Strict collapses mixed items only when something counted against them; merely short ones are dimmed.
  if (action === "collapse" && classification === "review" && a.noise < 0.3) action = "dim";
  const reasons = reasonsFor(a, prefs);
  return { classification, action, summary: summarize(classification, reasons), reasons, source: "signals" };
}

/** Negative findings first (strongest first), then positive ones; signals the person switched off are left out. */
export function reasonsFor(a: Assessment, prefs: Pick<Preferences, "signals">): string[] {
  const off = (rule: string): boolean =>
    (!prefs.signals.manipulation && /^(bait|spam)\./.test(rule)) || (!prefs.signals.synthetic && rule.startsWith("synthetic.")) || (!prefs.signals.repetition && rule.startsWith("repetition.")) || (!prefs.signals.generic && rule.startsWith("generic."));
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
