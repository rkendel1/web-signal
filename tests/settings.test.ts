/** Preferences: validation, corrections and what they change, site state, import and export. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyCorrection, exportPreferences, importPreferences, normalizePreferences, siteState, undoCorrection } from "../shared/settings/preferences.ts";
import { DEFAULT_PREFERENCES } from "../shared/settings/schema.ts";

test("anything stored or imported becomes valid preferences: bad values default, unknown keys go", () => {
  assert.deepEqual(normalizePreferences(undefined), DEFAULT_PREFERENCES);
  const p = normalizePreferences({ enabled: "yes", intensity: "nuclear", signals: { synthetic: false, bogus: true }, sites: { "www.reddit.com": { enabled: false, pausedUntil: "soon" }, "bad host!": {} }, allowAuthors: ["youtube:a", 5], extra: 1 });
  assert.equal(p.enabled, true);
  assert.equal(p.intensity, "gentle");
  assert.equal(p.signals.synthetic, false);
  assert.equal((p.signals as Record<string, boolean>).bogus, undefined);
  assert.deepEqual(p.sites, { "www.reddit.com": { enabled: false } });
  assert.deepEqual(p.allowAuthors, ["youtube:a"]);
  assert.equal((p as unknown as Record<string, unknown>).extra, undefined);
});

test("a correction keeps the item shown; a phrase rule corrected twice is switched off, with the reason", () => {
  const c = (itemKey: string) => ({ itemKey, verdict: "wrongly-filtered" as const, rules: ["generic.praise", "generic.nothing-else"], site: "www.youtube.com", excerpt: "Great video" });
  let { prefs, muted } = applyCorrection(DEFAULT_PREFERENCES, c("youtube:1"));
  assert.deepEqual(prefs.keep, ["youtube:1"]);
  assert.deepEqual(muted, []);
  ({ prefs, muted } = applyCorrection(prefs, c("youtube:2")));
  assert.deepEqual(muted, ["generic.praise"], "generic.nothing-else protects nothing and is a measurement: never muted");
  assert.match(prefs.mutedRules["generic.praise"]!.reason, /2 items/);
  const undone = undoCorrection(prefs, "youtube:1");
  assert.deepEqual(undone.keep, ["youtube:2"]);
});

test("'useful' marks keep the item but never switch a rule off", () => {
  let prefs = DEFAULT_PREFERENCES;
  for (const k of ["a", "b", "c"]) prefs = applyCorrection(prefs, { itemKey: k, verdict: "useful", rules: ["bait.first"], site: "x", excerpt: "" }).prefs;
  assert.deepEqual(prefs.mutedRules, {});
  assert.equal(prefs.keep.length, 3);
});

test("site state: off everywhere, off on a site, paused until a time that then passes", () => {
  const now = 1_000_000;
  assert.equal(siteState({ ...DEFAULT_PREFERENCES, enabled: false }, "www.reddit.com", now).reason, "off");
  assert.equal(siteState({ ...DEFAULT_PREFERENCES, sites: { "www.reddit.com": { enabled: false } } }, "www.reddit.com", now).reason, "disabled-site");
  const paused = { ...DEFAULT_PREFERENCES, sites: { "www.reddit.com": { pausedUntil: now + 1000 } } };
  assert.equal(siteState(paused, "www.reddit.com", now).active, false);
  assert.equal(siteState(paused, "www.reddit.com", now + 1001).active, true, "a pause ends by itself");
  assert.equal(siteState({ ...DEFAULT_PREFERENCES, sites: { "www.youtube.com": { intensity: "strict" } } }, "www.youtube.com", now).intensity, "strict");
});

test("export and import round-trip; a file that is not a Signal export is refused", () => {
  const prefs = applyCorrection({ ...DEFAULT_PREFERENCES, intensity: "balanced", allowAuthors: ["reddit:x"] }, { itemKey: "reddit:t1_a", verdict: "useful", rules: [], site: "www.reddit.com", excerpt: "hi", at: 5 }).prefs;
  assert.deepEqual(importPreferences(exportPreferences(prefs)), prefs);
  assert.throws(() => importPreferences("{nope"), /not valid JSON/);
  assert.throws(() => importPreferences(JSON.stringify({ intensity: "strict" })), /not a Signal settings export/);
});
