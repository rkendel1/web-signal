/** Text features: deterministic, cheap, and language-aware where it matters. */

const STOPWORDS = new Set(
  "a an the and or but if then so of to in on at by for with from up down out over under about into than too very can will just don't doesn't is are was were be been being am do does did have has had i me my mine we our you your yours he him his she her it its they them their this that these those there here what which who whom when where why how all any both each few more most other some such no nor not only own same s t now also as because while until again further once lol im i'm it's that's you're they're we're isn't aren't wasn't weren't won't would should could get got go going one really like just even still much many well yeah yes oh ok okay".split(
    " ",
  ),
);

/** Words with letters or digits, lowercased; CJK runs count as one word per two characters. */
export function words(text: string): string[] {
  const out: string[] = [];
  for (const m of text.toLowerCase().matchAll(/[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}'’_.-]*/gu)) {
    const w = m[0].replace(/[.'’-]+$/u, "");
    if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(w)) {
      for (let i = 0; i < w.length; i += 2) out.push(w.slice(i, i + 2));
    } else if (w) out.push(w);
  }
  return out;
}

export const isStopword = (w: string): boolean => STOPWORDS.has(w);

/** Content words: not stopwords, at least three characters (or a CJK pair). */
export function contentWords(ws: readonly string[]): string[] {
  return ws.filter((w) => !STOPWORDS.has(w) && (w.length >= 3 || /[^\x00-\x7f]/.test(w)));
}

const ENGLISH_MARKERS = new Set("the and is are was you i it to of a in that this for with my on have be not but just what so".split(" "));

/** "en" when English function words make up a fair share of the text (or it is too short to tell and ASCII). */
export function language(text: string, ws: readonly string[]): "en" | "other" {
  const letters = text.match(/\p{L}/gu) ?? [];
  if (!letters.length) return "en";
  const ascii = letters.filter((c) => c <= "\x7f").length / letters.length;
  if (ascii < 0.85) return "other";
  if (ws.length < 4) return "en";
  const markers = ws.filter((w) => ENGLISH_MARKERS.has(w)).length / ws.length;
  return markers >= 0.08 ? "en" : "other";
}

export const EMOJI = /\p{Extended_Pictographic}/gu;
export const emojiCount = (text: string): number => (text.match(EMOJI) ?? []).length;

/** Normalized for duplicate detection: lowercase, no emoji or punctuation, repeated letters squeezed. */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(EMOJI, " ")
    .replace(/[‍️]/g, "")
    .replace(/https?:\/\/\S+/g, " url ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/(\p{L})\1{2,}/gu, "$1$1")
    .replace(/\s+/g, " ")
    .trim();
}

/** Sentences, roughly. */
export const sentences = (text: string): string[] => text.split(/(?<=[.!?。！？])\s+|\n+/).map((s) => s.trim()).filter(Boolean);

/** Concrete, checkable details: numbers, code, names, links, timestamps, quantities. */
export interface Specifics {
  numbers: string[];
  code: string[];
  properNouns: string[];
  links: string[];
  timestamps: string[];
  quoted: string[];
}

export function specifics(text: string, lang: "en" | "other"): Specifics {
  const timestamps = [...text.matchAll(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g)].map((m) => m[0]);
  // List markers ("1.", "2)") number the list, not anything in it.
  const numbers = [...text.replace(/^\s*\d{1,2}[.)](?=\s)/gm, " ").replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, " ").matchAll(/(?:[$€£¥]\s?)?\b\d[\d,.]*(?:\s?(?:%|[kKmMbB]\b|°[CF]|gb|mb|kb|ms|hours?|minutes?|mins?|days?|weeks?|months?|years?|bc|ad))?/gi)]
    .map((m) => m[0].trim())
    // A bare year in "who's watching in 2026" is bait, not a detail; years still count next to other numbers.
    .filter((n) => n.length > 0);
  const code = [
    ...text.matchAll(/`[^`]+`/g),
    ...text.matchAll(/\b[A-Za-z]+_[A-Za-z0-9_]+\b/g),
    ...text.matchAll(/\b[a-z]+[A-Z][A-Za-z]+\b/g),
    ...text.matchAll(/\b[\w-]+\.(?:php|ini|js|ts|py|rs|go|json|ya?ml|toml|conf|sh|md|erofs|wasm)\b/g),
    ...text.matchAll(/(?:^|\s)--?[a-z][\w-]*/g),
    ...text.matchAll(/\[[a-z_]+\]/g),
  ].map((m) => m[0].trim());
  const links = [...text.matchAll(/https?:\/\/\S+|\b[\w-]+\.(?:com|org|net|io|dev|edu|gov)\b(?:\/\S*)?/g)].map((m) => m[0]);
  const quoted = [...text.matchAll(/["“']([^"”']{4,80})["”']/g)].map((m) => m[1]!);
  const properNouns: string[] = [];
  if (lang === "en") {
    for (const sentence of sentences(text)) {
      // The first word of a sentence, list item or clause after a dash/colon is capitalised by grammar, not because it names something.
      let atStart = true;
      for (const t of sentence.split(/\s+/)) {
        const w = t.replace(/^[^\p{L}]+|[^\p{L}\d]+$/gu, "");
        if (!w) {
          if (/^(?:[–—:-]|\d+[.)])$/.test(t)) atStart = true;
          continue;
        }
        if (/^\p{Lu}{2,}\d*$/u.test(w) && w.length <= 6 && !/^(I|OK|LOL|OMG|WTF|DM|EXACTLY|ALL|NOT|THIS)$/.test(w)) properNouns.push(w);
        else if (!atStart && /^\p{Lu}[\p{L}\d]+/u.test(w) && !t.startsWith("**") && !/^(I|I'm|I've|I'd|I'll|OP|OK)$/.test(w)) properNouns.push(w);
        atStart = /[:–—]$/.test(t);
      }
    }
  }
  return { numbers, code, properNouns, links, timestamps, quoted };
}

/** Saturating map of a non-negative amount to 0..1: half at `half`. */
export const saturate = (amount: number, half: number): number => (amount <= 0 ? 0 : amount / (amount + half));

export const clamp01 = (n: number): number => Math.max(0, Math.min(1, n));

/** Word 3-shingles (or 2-shingles for short texts) for near-duplicate detection. */
export function shingles(normalized: string): Set<string> {
  const ws = normalized.split(" ").filter(Boolean);
  const n = ws.length >= 8 ? 3 : ws.length >= 3 ? 2 : 1;
  const out = new Set<string>();
  for (let i = 0; i + n <= ws.length; i++) out.add(ws.slice(i, i + n).join(" "));
  return out;
}

export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const x of small) if (large.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/** A short stem for relevance overlap (first five letters). */
export const stem = (w: string): string => w.slice(0, 5);

/** FNV-1a, for content ids when a page offers none. */
export function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}
