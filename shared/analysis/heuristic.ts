/**
 * The built-in engine: deterministic heuristics, no model, no network. Runs in the page script in well under a
 * millisecond per comment. It is the default engine and the baseline every other engine is measured against.
 */
import { EXPERIENCE, GENERIC, MANIPULATION, REASONING, RITUAL, STRUCTURE, SYNTHETIC, type PhraseRule } from "./lexicon.ts";
import { clamp01, contentWords, EMOJI, emojiCount, jaccard, language, normalize, saturate, shingles, specifics, stem, words } from "./text.ts";
import type { AnalysisEngine, AnalysisSession, Assessment, ContentItem, Dimension, Finding, Level } from "./types.ts";

export const HEURISTIC_ENGINE_ID = "signal.heuristic";
export const HEURISTIC_ENGINE_VERSION = "1.1.0";

export interface HeuristicOptions {
  /** Rule ids the person has switched off (by correcting them): they no longer count. */
  mutedRules?: ReadonlySet<string>;
}

/** Combines independent signals: 1 - Π(1 - w). */
const noisyOr = (weights: readonly number[]): number => 1 - weights.reduce((acc, w) => acc * (1 - clamp01(w)), 1);

interface Seen {
  id: string;
  norm: string;
  shingles: Set<string>;
  words: number;
}

export interface Repeat {
  of: string;
  similarity: number;
  /** "copy": nearly the same text; "template": the same opening as at least two earlier comments (bot templates). */
  kind?: "copy" | "template";
}

/** Words that open a comment; five of them shared by three comments is a template, not a coincidence. */
const OPENING = 5;
/** A leading reply mention ("@name ") is addressing, not content. */
export const stripMentions = (text: string): string => text.replace(/^[\s\u200b\u200c\u200d\ufeff]*(?:@[\p{L}\p{N}_.\-]+[\s:,\u200b]*)+/u, "").trim();

/** Earlier items per thread, for repetition. Bounded so long pages stay cheap. */
export class DuplicateIndex {
  private readonly threads = new Map<string, Seen[]>();
  private readonly openings = new Map<string, Map<string, string[]>>();
  private readonly limit: number;
  constructor(limit = 600) {
    this.limit = limit;
  }

  /** The earlier item this text nearly repeats, and how closely; then remembers it. */
  check(item: ContentItem): Repeat | null {
    const norm = normalize(stripMentions(item.text));
    const list = this.threads.get(item.threadId) ?? [];
    this.threads.set(item.threadId, list);
    if (list.some((s) => s.id === item.id)) return null;
    const wc = norm ? norm.split(" ").length : 0;
    const sh = shingles(norm);
    let best: Repeat | null = null;
    if (norm) {
      for (const seen of list) {
        let sim = 0;
        if (seen.norm === norm) sim = 1;
        else if (wc >= 4 && seen.words >= 4 && Math.min(wc, seen.words) / Math.max(wc, seen.words) > 0.6) sim = jaccard(sh, seen.shingles);
        if (sim >= 0.7 && (!best || sim > best.similarity)) best = { of: seen.id, similarity: sim };
      }
    }
    list.push({ id: item.id, norm, shingles: sh, words: wc });
    if (list.length > this.limit) list.shift();
    if (best) return { ...best, kind: "copy" };
    // Templates: the same first words as two earlier comments in the thread, with a different ending.
    const head = norm.split(" ");
    if (head.length >= OPENING + 2) {
      const key = head.slice(0, OPENING).join(" ");
      const byThread = this.openings.get(item.threadId) ?? new Map<string, string[]>();
      this.openings.set(item.threadId, byThread);
      const earlier = byThread.get(key) ?? [];
      byThread.set(key, [...earlier, item.id].slice(-20));
      if (earlier.length >= 2) return { of: earlier[0]!, similarity: 0.75, kind: "template" };
    }
    return null;
  }
}

function matchRules(text: string, rules: readonly PhraseRule[], muted: ReadonlySet<string>, findings: Finding[]): { covered: string; hits: number } {
  let covered = text;
  let hits = 0;
  for (const rule of rules) {
    if (muted.has(rule.id)) continue;
    rule.pattern.lastIndex = 0;
    const matches = [...text.matchAll(rule.pattern)];
    if (!matches.length) continue;
    if (rule.covers) covered = covered.replace(rule.pattern, " ");
    if (rule.weight <= 0.15) continue; // filler: removed before measuring content, not worth reporting
    hits++;
    const existing = findings.find((f) => f.rule === rule.id);
    if (existing) existing.weight = Math.min(1, existing.weight + rule.weight * 0.25);
    else findings.push({ rule: rule.id, label: rule.label, dimension: rule.dimension, weight: rule.weight * (1 + 0.25 * Math.min(matches.length - 1, 2)), match: matches[0]![0].trim() });
  }
  return { covered, hits };
}

/** Assesses one item. `duplicate` comes from the session's DuplicateIndex. */
export function assessItem(item: ContentItem, duplicate: Repeat | null, options: HeuristicOptions = {}): Assessment {
  const muted = options.mutedRules ?? new Set<string>();
  const text = stripMentions(item.text.slice(0, 5000));
  const allWords = words(text);
  const lang = language(text, allWords);
  const findings: Finding[] = [];

  // 1. Formulaic phrases: found, reported, and removed so what is left can be measured.
  const generic = matchRules(text, GENERIC, muted, findings);
  const manip = matchRules(generic.covered, MANIPULATION, muted, findings);
  const synth = matchRules(manip.covered, SYNTHETIC, muted, findings);
  const ritual = matchRules(synth.covered, RITUAL, muted, findings);
  // A year is a ritual only alongside another ("recommended in 2026", "who's watching in 2026"), or as nearly the
  // whole comment: "the 2024 release fixed it" is not.
  const yearIdx = findings.findIndex((f) => f.rule === "ritual.year");
  if (yearIdx >= 0 && !findings.some((f) => (f.dimension === "manipulation" || f.dimension === "repetition") && f.rule !== "ritual.year") && allWords.length > 6) findings.splice(yearIdx, 1);
  let residual = ritual.covered.replace(EMOJI, " ");
  const shortPraise = /^\s*(?:so\s+|such\s+an?\s+|very\s+|really\s+)?(?:nice|great|awesome|amazing|cool|beautiful|lovely|brilliant|excellent|fantastic|perfect|wonderful|gorgeous|epic|insane|sick|fire|love|loved)\b/i;
  if (!muted.has("generic.praise") && allWords.length <= 5 && shortPraise.test(text) && !/\?/.test(text) && !findings.some((f) => f.rule === "generic.praise")) {
    findings.push({ rule: "generic.praise", label: "Generic praise", dimension: "originality", weight: 0.5, match: text.trim().slice(0, 40) });
    residual = residual.replace(shortPraise, " ").replace(/\b(?:though|tho|man|bro|dude|lol|haha|wow|omg|af|tbh)\b/gi, " ");
  }
  const totalContent = contentWords(allWords);
  const residualContent = [...new Set(contentWords(words(residual)))];
  // A check-in and nothing else ("21 years later", "recommended on 3 Sept"): the ritual is the whole comment.
  if (ritual.hits && residualContent.length <= 1 && !muted.has("ritual.nothing-else")) findings.push({ rule: "ritual.nothing-else", label: "Only a check-in", dimension: "repetition", weight: 0.65 });

  // 2. Value dimensions.
  const sp = specifics(residual, lang);
  const topic = `${item.context?.title ?? ""} ${item.context?.body ?? ""}`.toLowerCase();
  if (topic.trim()) sp.properNouns = sp.properNouns.filter((n) => !topic.includes(n.toLowerCase()));
  const specCount = new Set(sp.numbers).size + 1.5 * new Set(sp.code).size + 0.7 * new Set(sp.properNouns).size + new Set(sp.links).size + 1.5 * new Set(sp.timestamps).size + 0.5 * sp.quoted.length;
  const specificity = saturate(specCount, 1.5);
  if (specificity >= 0.5) findings.push({ rule: "value.specific", label: "Specific details (numbers, names, code)", dimension: "specificity", weight: specificity });

  const experience = (residual.match(EXPERIENCE) ?? []).length;
  const question = /\?/.test(residual) && residualContent.length >= 3;
  let substance = saturate(residualContent.length, 6);
  if (experience) substance += 0.15;
  if (question) substance += 0.1;
  substance = clamp01(substance);
  if (experience) findings.push({ rule: "value.experience", label: "First-hand experience", dimension: "substance", weight: 0.15 });
  if (question) findings.push({ rule: "value.question", label: "Asks a specific question", dimension: "substance", weight: 0.1 });

  const reasoning = (residual.match(REASONING) ?? []).length;
  const evidence = saturate(reasoning + 0.5 * sp.numbers.length + sp.links.length + (sp.properNouns.length >= 2 ? 0.5 : 0), 2);
  if (reasoning) findings.push({ rule: "value.reasoning", label: "Gives reasons or evidence", dimension: "evidence", weight: evidence });

  const contextText = [item.context?.title, item.context?.body, item.context?.parentText].filter(Boolean).join(" ");
  const relevanceKnown = contextText.trim().length > 0;
  let relevance = 0.5;
  if (relevanceKnown) {
    const ctx = new Set(contentWords(words(contextText)).map(stem));
    const mine = new Set(residualContent.map(stem));
    let overlap = 0;
    for (const s of mine) if (ctx.has(s)) overlap++;
    relevance = mine.size ? clamp01((overlap / Math.min(mine.size, 8)) * 1.5) : 0;
  }

  // 3. Noise dimensions.
  const weightsOf = (d: Dimension) => findings.filter((f) => f.dimension === d && f.weight > 0).map((f) => f.weight);
  const capsLetters = (text.match(/\p{Lu}/gu) ?? []).length;
  const letters = (text.match(/\p{L}/gu) ?? []).length;
  const manipulationExtra: number[] = [];
  if (letters >= 20 && capsLetters / letters > 0.5) manipulationExtra.push(0.3);
  if ((text.match(/!/g) ?? []).length >= 4) manipulationExtra.push(0.15);
  const manipulation = noisyOr([...weightsOf("manipulation"), ...manipulationExtra]);

  const structural: number[] = [];
  const emojiBullets = (text.match(STRUCTURE.emojiBullets) ?? []).length;
  const boldHeaders = (text.match(STRUCTURE.boldHeaders) ?? []).length;
  if (emojiBullets >= 2) structural.push(0.4), findings.push({ rule: "synthetic.emoji-bullets", label: "Emoji-bullet list", dimension: "synthetic", weight: 0.4 });
  if (boldHeaders >= 2 && specificity < 0.5) structural.push(0.35), findings.push({ rule: "synthetic.bold-list", label: "Templated list with nothing specific", dimension: "synthetic", weight: 0.35 });
  const syntheticHits = weightsOf("synthetic").length;
  if (syntheticHits && STRUCTURE.signoffEmoji.test(text.trim())) structural.push(0.2);
  // Long, polished, nothing concrete: the shape of content-free writing.
  const genericHits = findings.filter((f) => f.rule.startsWith("generic.")).length;
  if (allWords.length >= 25 && specificity < 0.25 && evidence < 0.3 && !experience && (genericHits || syntheticHits)) {
    structural.push(0.35);
    findings.push({ rule: "synthetic.polished-empty", label: "Long and polished, but says nothing specific", dimension: "synthetic", weight: 0.35 });
  }
  const synthetic = noisyOr([...weightsOf("synthetic"), ...structural]);

  const copy = duplicate && duplicate.kind !== "template" ? clamp01(duplicate.similarity * 0.95) : 0;
  if (copy) findings.push({ rule: "repetition.near-duplicate", label: duplicate!.similarity === 1 ? "Repeats an earlier comment" : "Nearly repeats an earlier comment", dimension: "repetition", weight: copy });
  if (duplicate?.kind === "template" && !muted.has("repetition.template")) findings.push({ rule: "repetition.template", label: "Same template as other comments here", dimension: "repetition", weight: 0.6 });
  // Rituals and templates repeat a thought; copies repeat the text.
  const repetition = noisyOr(weightsOf("repetition"));

  // Generic: what is left after removing the formulas. Nothing left means nothing was said.
  const genericOnly = genericHits > 0 || (totalContent.length === 0 && emojiCount(text) > 0) ? (residualContent.length === 0 ? 0.8 : residualContent.length === 1 ? 0.65 : residualContent.length === 2 ? 0.4 : 0) : 0;
  if (genericOnly >= 0.4) findings.push({ rule: "generic.nothing-else", label: "Nothing beyond a generic reaction", dimension: "originality", weight: genericOnly });
  const genericShare = totalContent.length ? 1 - Math.min(1, residualContent.length / totalContent.length) : genericOnly ? 1 : 0;
  const originality = clamp01(1 - genericShare * 0.7 - repetition * 0.8 - synthetic * 0.3);

  const scores: Record<Dimension, number> = { substance, originality, specificity, evidence, relevance, manipulation, synthetic, repetition };
  const value = combineValue(scores, relevanceKnown);
  const noise = Math.max(manipulation, synthetic, repetition, genericOnly);

  return {
    itemId: item.id,
    scores: round(scores),
    relevanceKnown,
    value: r2(value),
    noise: r2(noise),
    generic: r2(genericOnly),
    confidence: confidenceOf({ wordCount: allWords.length, lang, value, noise, genericOnly, duplicate: Boolean(duplicate), lexiconHits: generic.hits + manip.hits + synth.hits + ritual.hits }),
    findings: findings.map((f) => ({ ...f, weight: r2(f.weight) })),
    ...(duplicate ? { duplicateOf: duplicate.of } : {}),
    language: lang,
    wordCount: allWords.length,
    engine: { id: HEURISTIC_ENGINE_ID, version: HEURISTIC_ENGINE_VERSION },
  };
}

/** Value from the value dimensions. Exported so the policy can recompute it when a dimension is switched off. */
export function combineValue(s: Record<Dimension, number>, relevanceKnown: boolean): number {
  return clamp01(0.35 * s.substance + 0.3 * s.specificity + 0.2 * s.evidence + 0.15 * s.originality + (relevanceKnown ? 0.1 * s.relevance : 0.05));
}

function confidenceOf(x: { wordCount: number; lang: "en" | "other"; value: number; noise: number; genericOnly: number; duplicate: boolean; lexiconHits: number }): Level {
  let points = 0;
  if (x.wordCount >= 8) points++;
  if (x.wordCount >= 20) points++;
  if (x.lang === "en") points++;
  else if (!x.lexiconHits && !x.duplicate) return "low";
  if (Math.abs(x.value - x.noise) >= 0.4) points++;
  if (x.genericOnly >= 0.65 || x.duplicate) points++;
  return points >= 3 ? "high" : points === 2 ? "medium" : "low";
}

const r2 = (n: number): number => Math.round(n * 100) / 100;
const round = (s: Record<Dimension, number>): Record<Dimension, number> => Object.fromEntries(Object.entries(s).map(([k, v]) => [k, r2(v)])) as Record<Dimension, number>;

/** The heuristic engine, behind the shared contract. */
export function heuristicEngine(options: HeuristicOptions = {}): AnalysisEngine {
  return {
    id: HEURISTIC_ENGINE_ID,
    version: HEURISTIC_ENGINE_VERSION,
    openSession(): AnalysisSession {
      const index = new DuplicateIndex();
      return {
        async assess(items) {
          return items.map((item) => assessItem(item, index.check(item), options));
        },
      };
    },
  };
}
