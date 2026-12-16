/**
 * Everything Signal remembers, in one plain, inspectable object, stored in the extension's local storage and
 * nowhere else. Export gives exactly this JSON; import accepts it after validation.
 */

export type Intensity = "gentle" | "balanced" | "strict";
export const INTENSITIES: readonly Intensity[] = ["gentle", "balanced", "strict"];

/** The noise signals a person can switch off independently. */
export type SignalSwitch = "manipulation" | "synthetic" | "repetition" | "generic";
export const SIGNAL_SWITCHES: readonly SignalSwitch[] = ["manipulation", "synthetic", "repetition", "generic"];

export type CorrectionVerdict = "useful" | "wrongly-filtered";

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
}

export interface Preferences {
  schema: 1;
  enabled: boolean;
  intensity: Intensity;
  signals: Record<SignalSwitch, boolean>;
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
  schema: 1,
  enabled: true,
  intensity: "gentle",
  signals: { manipulation: true, synthetic: true, repetition: true, generic: true },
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
