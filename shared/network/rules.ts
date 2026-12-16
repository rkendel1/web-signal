/**
 * Keeps the browser's network rules in step with the person's settings. The block lists themselves are static
 * rulesets the browser applies (extension/rules, from EasyList and EasyPrivacy); this only switches them on or off
 * and adds one "allow everything" rule per site where the person turned ads, or Signal, off.
 *
 * Runs from the extension's own pages (the popup), which can use chrome.declarativeNetRequest; content scripts cannot.
 */
import type { Preferences } from "../settings/schema.ts";

export const RULESETS = ["ads", "trackers"] as const;
/** Dynamic rule ids for per-site exceptions start here. */
const SITE_RULE_BASE = 1000;

interface DnrChrome {
  declarativeNetRequest: {
    updateEnabledRulesets(o: { enableRulesetIds?: string[]; disableRulesetIds?: string[] }): Promise<void>;
    getEnabledRulesets(): Promise<string[]>;
    getDynamicRules(): Promise<Array<{ id: number }>>;
    updateDynamicRules(o: { removeRuleIds?: number[]; addRules?: unknown[] }): Promise<void>;
  };
}

/** The sites where the person wants no blocking: Signal off there, or ads off there. */
export function exemptSites(prefs: Preferences): string[] {
  return Object.entries(prefs.sites)
    .filter(([, s]) => s.enabled === false || s.ads === false)
    .map(([host]) => host)
    .sort();
}

/** The dynamic rules that exempt those sites: everything a page on them loads is allowed. */
export function siteRules(prefs: Preferences): Array<{ id: number; priority: number; action: { type: "allowAllRequests" }; condition: { requestDomains: string[]; resourceTypes: string[] } }> {
  return exemptSites(prefs).map((host, i) => ({ id: SITE_RULE_BASE + i, priority: 100, action: { type: "allowAllRequests" }, condition: { requestDomains: [host], resourceTypes: ["main_frame", "sub_frame"] } }));
}

export async function syncNetworkRules(prefs: Preferences): Promise<void> {
  const dnr = (globalThis as unknown as { chrome?: Partial<DnrChrome> }).chrome?.declarativeNetRequest;
  if (!dnr) return;
  const on = prefs.enabled && prefs.categories.ads;
  const enabled = await dnr.getEnabledRulesets();
  const want = on ? [...RULESETS] : [];
  const enable = want.filter((id) => !enabled.includes(id));
  const disable = RULESETS.filter((id) => !want.includes(id) && enabled.includes(id));
  if (enable.length || disable.length) await dnr.updateEnabledRulesets({ enableRulesetIds: enable, disableRulesetIds: disable });
  const existing = await dnr.getDynamicRules();
  await dnr.updateDynamicRules({ removeRuleIds: existing.map((r) => r.id).filter((id) => id >= SITE_RULE_BASE), addRules: siteRules(prefs) });
}
