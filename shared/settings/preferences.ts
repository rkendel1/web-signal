/** Pure operations on Preferences: validation, corrections, site state, import and export. No storage here. */
import { CATEGORIES, CORRECTION_VERDICTS, DEFAULT_PREFERENCES, INTENSITIES, MAX_CORRECTIONS, MAX_KEEP, MAX_RESTORED, MUTE_AFTER, type Correction, type CorrectionVerdict, type Intensity, type Preferences } from "./schema.ts";

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const strings = (v: unknown, max: number): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length <= 300).slice(-max) : []);

/** Any stored or imported value, made into valid Preferences: unknown keys dropped, bad values defaulted. */
export function normalizePreferences(raw: unknown): Preferences {
  const p = isObject(raw) ? raw : {};
  const d = DEFAULT_PREFERENCES;
  const categories = { ...d.categories };
  // Schema 1 had four switches; each becomes the categories it covered.
  if (isObject(p.signals)) {
    const v1: Record<string, (keyof typeof categories)[]> = { manipulation: ["bait", "promotional"], synthetic: ["ai"], repetition: ["repetitive", "duplicates"], generic: ["generic"] };
    for (const [k, to] of Object.entries(v1)) if (typeof p.signals[k] === "boolean") for (const c of to) categories[c] = p.signals[k] as boolean;
  }
  if (isObject(p.categories)) for (const k of CATEGORIES) if (typeof p.categories[k] === "boolean") categories[k] = p.categories[k] as boolean;
  const sites: Preferences["sites"] = {};
  if (isObject(p.sites)) {
    for (const [host, v] of Object.entries(p.sites)) {
      if (!/^[a-z0-9.-]{1,253}$/i.test(host) || !isObject(v)) continue;
      sites[host] = {
        ...(typeof v.enabled === "boolean" ? { enabled: v.enabled } : {}),
        ...(typeof v.pausedUntil === "number" && Number.isFinite(v.pausedUntil) ? { pausedUntil: v.pausedUntil } : {}),
        ...(INTENSITIES.includes(v.intensity as Intensity) ? { intensity: v.intensity as Intensity } : {}),
        ...(typeof v.ads === "boolean" ? { ads: v.ads } : {}),
      };
    }
  }
  const mutedRules: Preferences["mutedRules"] = {};
  if (isObject(p.mutedRules)) {
    for (const [rule, v] of Object.entries(p.mutedRules)) {
      if (/^[a-z.-]{1,64}$/.test(rule) && isObject(v)) mutedRules[rule] = { at: typeof v.at === "number" ? v.at : 0, reason: typeof v.reason === "string" ? v.reason.slice(0, 200) : "" };
    }
  }
  const corrections: Correction[] = Array.isArray(p.corrections)
    ? p.corrections
        .filter(isObject)
        .filter((c) => typeof c.itemKey === "string" && CORRECTION_VERDICTS.includes(c.verdict as CorrectionVerdict))
        .map((c) => ({
          at: typeof c.at === "number" ? c.at : 0,
          itemKey: String(c.itemKey).slice(0, 200),
          verdict: c.verdict as CorrectionVerdict,
          rules: strings(c.rules, 30),
          site: typeof c.site === "string" ? c.site.slice(0, 253) : "",
          excerpt: typeof c.excerpt === "string" ? c.excerpt.slice(0, 80) : "",
        }))
        .slice(-MAX_CORRECTIONS)
    : [];
  return {
    schema: 2,
    enabled: typeof p.enabled === "boolean" ? p.enabled : d.enabled,
    intensity: INTENSITIES.includes(p.intensity as Intensity) ? (p.intensity as Intensity) : d.intensity,
    categories,
    sites,
    allowAuthors: strings(p.allowAuthors, MAX_KEEP),
    keep: strings(p.keep, MAX_KEEP),
    mutedRules,
    corrections,
  };
}

/** Whether Signal acts on this host right now, and with which intensity. */
export function siteState(prefs: Preferences, host: string, now = Date.now()): { active: boolean; reason: "on" | "off" | "disabled-site" | "paused"; intensity: Intensity; pausedUntil?: number; ads: boolean } {
  const site = prefs.sites[host] ?? {};
  const intensity = site.intensity ?? prefs.intensity;
  // Ads follow the same off and pause switches as everything else, plus their own per-site switch.
  const ads = prefs.categories.ads && site.ads !== false;
  if (!prefs.enabled) return { active: false, reason: "off", intensity, ads: false };
  if (site.enabled === false) return { active: false, reason: "disabled-site", intensity, ads: false };
  if (site.pausedUntil && site.pausedUntil > now) return { active: false, reason: "paused", intensity, pausedUntil: site.pausedUntil, ads: false };
  return { active: true, reason: "on", intensity, ads };
}

/**
 * Records feedback. Its effects, all visible in settings and reversible:
 *   - "useful" or "wrongly filtered": the item is always shown from now on;
 *   - a rule named in MUTE_AFTER "wrongly filtered" corrections, and in more of those than "correctly filtered"
 *     confirmations, is switched off;
 *   - "correctly filtered" and "restored" are recorded; a confirmation keeps its rules from being muted.
 * Nothing is trained; nothing leaves the browser.
 */
export function applyCorrection(prefs: Preferences, c: Omit<Correction, "at"> & { at?: number }): { prefs: Preferences; muted: string[] } {
  const correction: Correction = { ...c, at: c.at ?? Date.now(), excerpt: c.excerpt.slice(0, 80) };
  let corrections = [...prefs.corrections.filter((x) => !(x.itemKey === c.itemKey && x.verdict === c.verdict)), correction];
  // Restores are frequent and only informative: at most MAX_RESTORED of them, so they never push out corrections.
  const restored = corrections.filter((x) => x.verdict === "restored");
  if (restored.length > MAX_RESTORED) corrections = corrections.filter((x) => x.verdict !== "restored" || restored.indexOf(x) >= restored.length - MAX_RESTORED);
  corrections = corrections.slice(-MAX_CORRECTIONS);
  const shows = c.verdict === "useful" || c.verdict === "wrongly-filtered";
  const keep = !shows || prefs.keep.includes(c.itemKey) ? prefs.keep : [...prefs.keep, c.itemKey].slice(-MAX_KEEP);
  const mutedRules = { ...prefs.mutedRules };
  const muted: string[] = [];
  if (c.verdict === "wrongly-filtered") {
    for (const rule of c.rules) {
      if (mutedRules[rule] || !isMutable(rule)) continue;
      const { wrong: count, confirmed } = ruleFeedback(corrections, rule);
      if (count >= MUTE_AFTER && count > confirmed) {
        mutedRules[rule] = { at: correction.at, reason: `You marked ${count} items filtered by this rule as wrongly filtered.` };
        muted.push(rule);
      }
    }
  }
  return { prefs: { ...prefs, corrections, keep, mutedRules }, muted };
}

/** How the person's feedback stands on one rule: shown in settings beside it. */
export function ruleFeedback(corrections: readonly Correction[], rule: string): { wrong: number; confirmed: number } {
  let wrong = 0;
  let confirmed = 0;
  for (const c of corrections) {
    if (!c.rules.includes(rule)) continue;
    if (c.verdict === "wrongly-filtered") wrong++;
    else if (c.verdict === "correctly-filtered") confirmed++;
  }
  return { wrong, confirmed };
}

/** Value and structural rules are never muted (they protect content); phrase rules are. */
const isMutable = (rule: string): boolean => /^(generic|bait|spam|synthetic|ritual)\./.test(rule) || rule === "repetition.template" ? rule !== "generic.nothing-else" && rule !== "ritual.nothing-else" : false;

export function undoCorrection(prefs: Preferences, itemKey: string): Preferences {
  return { ...prefs, corrections: prefs.corrections.filter((c) => c.itemKey !== itemKey), keep: prefs.keep.filter((k) => k !== itemKey) };
}

export function exportPreferences(prefs: Preferences): string {
  return JSON.stringify({ signal: "preferences", exportedAt: new Date().toISOString(), ...prefs }, null, 2);
}

export function importPreferences(json: string): Preferences {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error("That file is not valid JSON.");
  }
  if (!isObject(parsed) || parsed.signal !== "preferences") throw new Error("That file is not a Signal settings export.");
  return normalizePreferences(parsed);
}
