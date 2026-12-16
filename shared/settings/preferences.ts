/** Pure operations on Preferences: validation, corrections, site state, import and export. No storage here. */
import { DEFAULT_PREFERENCES, INTENSITIES, MAX_CORRECTIONS, MAX_KEEP, MUTE_AFTER, SIGNAL_SWITCHES, type Correction, type CorrectionVerdict, type Intensity, type Preferences } from "./schema.ts";

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const strings = (v: unknown, max: number): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length <= 300).slice(-max) : []);

/** Any stored or imported value, made into valid Preferences: unknown keys dropped, bad values defaulted. */
export function normalizePreferences(raw: unknown): Preferences {
  const p = isObject(raw) ? raw : {};
  const d = DEFAULT_PREFERENCES;
  const signals = { ...d.signals };
  if (isObject(p.signals)) for (const k of SIGNAL_SWITCHES) if (typeof p.signals[k] === "boolean") signals[k] = p.signals[k] as boolean;
  const sites: Preferences["sites"] = {};
  if (isObject(p.sites)) {
    for (const [host, v] of Object.entries(p.sites)) {
      if (!/^[a-z0-9.-]{1,253}$/i.test(host) || !isObject(v)) continue;
      sites[host] = {
        ...(typeof v.enabled === "boolean" ? { enabled: v.enabled } : {}),
        ...(typeof v.pausedUntil === "number" && Number.isFinite(v.pausedUntil) ? { pausedUntil: v.pausedUntil } : {}),
        ...(INTENSITIES.includes(v.intensity as Intensity) ? { intensity: v.intensity as Intensity } : {}),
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
        .filter((c) => typeof c.itemKey === "string" && (c.verdict === "useful" || c.verdict === "wrongly-filtered"))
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
    schema: 1,
    enabled: typeof p.enabled === "boolean" ? p.enabled : d.enabled,
    intensity: INTENSITIES.includes(p.intensity as Intensity) ? (p.intensity as Intensity) : d.intensity,
    signals,
    sites,
    allowAuthors: strings(p.allowAuthors, MAX_KEEP),
    keep: strings(p.keep, MAX_KEEP),
    mutedRules,
    corrections,
  };
}

/** Whether Signal acts on this host right now, and with which intensity. */
export function siteState(prefs: Preferences, host: string, now = Date.now()): { active: boolean; reason: "on" | "off" | "disabled-site" | "paused"; intensity: Intensity; pausedUntil?: number } {
  const site = prefs.sites[host] ?? {};
  const intensity = site.intensity ?? prefs.intensity;
  if (!prefs.enabled) return { active: false, reason: "off", intensity };
  if (site.enabled === false) return { active: false, reason: "disabled-site", intensity };
  if (site.pausedUntil && site.pausedUntil > now) return { active: false, reason: "paused", intensity, pausedUntil: site.pausedUntil };
  return { active: true, reason: "on", intensity };
}

/**
 * Records a correction. Its effects, all visible in settings and reversible:
 *   - the item is always shown from now on;
 *   - a rule named in MUTE_AFTER "wrongly filtered" corrections is switched off.
 * Nothing is trained; nothing leaves the browser.
 */
export function applyCorrection(prefs: Preferences, c: Omit<Correction, "at"> & { at?: number }): { prefs: Preferences; muted: string[] } {
  const correction: Correction = { ...c, at: c.at ?? Date.now(), excerpt: c.excerpt.slice(0, 80) };
  const corrections = [...prefs.corrections.filter((x) => !(x.itemKey === c.itemKey && x.verdict === c.verdict)), correction].slice(-MAX_CORRECTIONS);
  const keep = prefs.keep.includes(c.itemKey) ? prefs.keep : [...prefs.keep, c.itemKey].slice(-MAX_KEEP);
  const mutedRules = { ...prefs.mutedRules };
  const muted: string[] = [];
  if (c.verdict === "wrongly-filtered") {
    for (const rule of c.rules) {
      if (mutedRules[rule] || !isMutable(rule)) continue;
      const count = corrections.filter((x) => x.verdict === "wrongly-filtered" && x.rules.includes(rule)).length;
      if (count >= MUTE_AFTER) {
        mutedRules[rule] = { at: correction.at, reason: `You marked ${count} items filtered by this rule as wrongly filtered.` };
        muted.push(rule);
      }
    }
  }
  return { prefs: { ...prefs, corrections, keep, mutedRules }, muted };
}

/** Value and structural rules are never muted (they protect content); phrase rules are. */
const isMutable = (rule: string): boolean => /^(generic|bait|spam|synthetic)\./.test(rule) && rule !== "generic.nothing-else";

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
