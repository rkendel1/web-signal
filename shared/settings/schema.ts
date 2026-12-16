/**
 * Everything Signal remembers, in one plain, inspectable object, stored in the extension's local storage and
 * nowhere else. Export gives exactly this JSON; import accepts it after validation.
 */

export type Intensity = "gentle" | "balanced" | "strict";
export const INTENSITIES: readonly Intensity[] = ["gentle", "balanced", "strict"];

/**
 * What Signal cleans, each switched on or off on its own. They are not one scale: a useful AI-written answer is kept
 * (it is not low-value), a sponsored post is an ad whatever its quality, a product review is not an ad.
 */
export type Category = "ads" | "ai" | "repetitive" | "duplicates" | "generic" | "bait" | "promotional" | "lowSubstance";
export const CATEGORIES: readonly Category[] = ["ads", "bait", "promotional", "repetitive", "duplicates", "generic", "ai", "lowSubstance"];
/** Content categories: everything but ads, which are found by where they are on the page, not by what they say. */
export type ContentCategory = Exclude<Category, "ads">;

/**
 * useful / wrongly-filtered: the person says Signal was wrong (the item is always shown).
 * correctly-filtered: the person confirms Signal was right (protects the rules that caught it from being muted).
 * restored: the person opened a filtered item. Recorded, shown in settings; changes nothing by itself.
 */
export type CorrectionVerdict = "useful" | "wrongly-filtered" | "correctly-filtered" | "restored";
export const CORRECTION_VERDICTS: readonly CorrectionVerdict[] = ["useful", "wrongly-filtered", "correctly-filtered", "restored"];

/** One correction the person made, kept so they can see (and undo) what it changed. */
export interface Correction {
  at: number;
  /** "<platform>:<item id>" */
  itemKey: string;
  verdict: CorrectionVerdict;
  /** The rule ids that had counted against the item. */
  rules: string[];
  site: string;
  /** The first 80 characters, so the list is recognisable. Local only. */
  excerpt: string;
}

export interface SitePreference {
  enabled?: boolean;
  /** Epoch ms: paused on this site until then. */
  pausedUntil?: number;
  intensity?: Intensity;
  /** false: ads are left alone on this site (network rules and page ads). */
  ads?: boolean;
}

export interface Preferences {
  schema: 2;
  enabled: boolean;
  intensity: Intensity;
  categories: Record<Category, boolean>;
  /** Keyed by host ("www.reddit.com"). */
  sites: Record<string, SitePreference>;
  /** "<platform>:<author>", always shown. */
  allowAuthors: string[];
  /** "<platform>:<item id>" → always show it. */
  keep: string[];
  /** Rules switched off; each with why. */
  mutedRules: Record<string, { at: number; reason: string }>;
  corrections: Correction[];
}

export const DEFAULT_PREFERENCES: Preferences = {
  schema: 2,
  enabled: true,
  intensity: "gentle",
  // Low substance is off by default: short, plain comments include most jokes and quick answers.
  categories: { ads: true, ai: true, repetitive: true, duplicates: true, generic: true, bait: true, promotional: true, lowSubstance: false },
  sites: {},
  allowAuthors: [],
  keep: [],
  mutedRules: {},
  corrections: [],
};

/** How many "wrongly filtered" corrections naming the same rule switch it off. */
export const MUTE_AFTER = 2;
/** Bounded lists, so storage stays small. */
export const MAX_CORRECTIONS = 500;
export const MAX_KEEP = 5000;
export const MAX_RESTORED = 100;
