/**
 * The analysis contract. Platform adapters produce ContentItems; an AnalysisEngine turns them into Assessments;
 * the policy (policy.ts) turns an Assessment plus the person's preferences into a Decision.
 *
 * Any engine (the built-in heuristics, a WASM model, an Unkernel guest) implements AnalysisEngine. Adapters and
 * policy never know which one ran.
 */

/** One piece of content on a page, as an adapter extracted it. */
export interface ContentItem {
  /** Stable per platform: a Reddit thing id, a YouTube comment id, or a hash of the text when the page has none. */
  id: string;
  platform: string;
  kind: "post" | "comment" | "reply";
  text: string;
  author?: string;
  parentId?: string;
  /** The discussion it belongs to (a Reddit post, a YouTube video). Repetition is judged within it. */
  threadId: string;
  context?: { title?: string; body?: string; parentText?: string };
}

/**
 * The quality dimensions, each 0..1 and kept separate.
 * Value dimensions, where higher is better: substance, originality, specificity, evidence, relevance.
 * Noise dimensions, where higher is worse: manipulation, synthetic, repetition.
 */
export type Dimension = "substance" | "originality" | "specificity" | "evidence" | "relevance" | "manipulation" | "synthetic" | "repetition";
export const VALUE_DIMENSIONS = ["substance", "originality", "specificity", "evidence", "relevance"] as const;
export const NOISE_DIMENSIONS = ["manipulation", "synthetic", "repetition"] as const;

/** A named observation behind a score. `rule` is stable, so a person's corrections can refer to it. */
export interface Finding {
  rule: string;
  /** Short, human-readable. */
  label: string;
  dimension: Dimension;
  /** Positive raises the dimension's score. */
  weight: number;
  /** The text that matched, when there is one. */
  match?: string;
}

export type Level = "low" | "medium" | "high";

export interface Assessment {
  itemId: string;
  scores: Record<Dimension, number>;
  /** Whether relevance could be judged (it needs a title or parent text). */
  relevanceKnown: boolean;
  /** Combined value and noise, 0..1, from the scores. Inputs to the policy, not verdicts. */
  value: number;
  noise: number;
  /** How completely the item is a generic reaction ("Great video!"), 0..1. Part of noise. */
  generic: number;
  /** How much the engine's signals can be trusted for this item (short or non-English text lowers it). */
  confidence: Level;
  findings: Finding[];
  /** The earlier item in the same thread this one nearly repeats. */
  duplicateOf?: string;
  /** Lowercased language guess: "en" or "other". */
  language: "en" | "other";
  wordCount: number;
  engine: { id: string; version: string };
}

/** A per-page analysis session: engines may remember earlier items (for repetition). */
export interface AnalysisSession {
  assess(items: readonly ContentItem[]): Promise<Assessment[]>;
}

/** What every engine implements. */
export interface AnalysisEngine {
  readonly id: string;
  readonly version: string;
  openSession(): AnalysisSession;
}
