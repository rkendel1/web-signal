/** Preferences: validation, corrections and what they change, site state, import and export. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { siteRules } from "../shared/network/rules.ts";
import { applyCorrection, exportPreferences, importPreferences, normalizePreferences, ruleFeedback, siteState, undoCorrection } from "../shared/settings/preferences.ts";
import { DEFAULT_PREFERENCES } from "../shared/settings/schema.ts";

test("anything stored or imported becomes valid preferences: bad values default, unknown keys go", () => {
  assert.deepEqual(normalizePreferences(undefined), DEFAULT_PREFERENCES);
  const p = normalizePreferences({ enabled: "yes", intensity: "nuclear", categories: { ai: false, bogus: true }, sites: { "www.reddit.com": { enabled: false, pausedUntil: "soon" }, "bad host!": {} }, allowAuthors: ["youtube:a", 5], extra: 1 });
  assert.equal(p.enabled, true);
  assert.equal(p.intensity, "gentle");
  assert.equal(p.categories.ai, false);
  assert.equal((p.categories as Record<string, boolean>).bogus, undefined);
  assert.equal(p.categories.lowSubstance, false, "off unless asked for");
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

test("schema 1 settings migrate: each old switch becomes the categories it covered", () => {
  const p = normalizePreferences({ schema: 1, signals: { manipulation: false, synthetic: true, repetition: false, generic: true } });
  assert.equal(p.schema, 2);
  assert.deepEqual([p.categories.bait, p.categories.promotional, p.categories.ai, p.categories.repetitive, p.categories.duplicates, p.categories.generic, p.categories.ads], [false, false, true, false, false, true, true]);
});

test("'right call' confirmations keep a rule on: it is muted only when wrong corrections outnumber them", () => {
  const fb = (itemKey: string, verdict: "wrongly-filtered" | "correctly-filtered") => ({ itemKey, verdict, rules: ["ritual.recommended"], site: "www.youtube.com", excerpt: "" });
  let prefs = applyCorrection(DEFAULT_PREFERENCES, fb("y:1", "correctly-filtered")).prefs;
  prefs = applyCorrection(prefs, fb("y:2", "correctly-filtered")).prefs;
  assert.deepEqual(prefs.keep, [], "a confirmation does not keep the item shown");
  prefs = applyCorrection(prefs, fb("y:3", "wrongly-filtered")).prefs;
  prefs = applyCorrection(prefs, fb("y:4", "wrongly-filtered")).prefs;
  assert.deepEqual(prefs.mutedRules, {}, "2 wrong vs 2 right: stays on");
  const third = applyCorrection(prefs, fb("y:5", "wrongly-filtered"));
  assert.deepEqual(third.muted, ["ritual.recommended"]);
  assert.deepEqual(ruleFeedback(third.prefs.corrections, "ritual.recommended"), { wrong: 3, confirmed: 2 });
});

test("restores are recorded but capped, so they never push out real corrections", () => {
  let prefs = applyCorrection(DEFAULT_PREFERENCES, { itemKey: "y:keep", verdict: "useful", rules: [], site: "x", excerpt: "" }).prefs;
  for (let i = 0; i < 150; i++) prefs = applyCorrection(prefs, { itemKey: `y:${i}`, verdict: "restored", rules: ["generic.praise"], site: "x", excerpt: "" }).prefs;
  assert.equal(prefs.corrections.filter((c) => c.verdict === "restored").length, 100);
  assert.ok(prefs.corrections.some((c) => c.verdict === "useful"));
  assert.deepEqual(prefs.mutedRules, {}, "opening things never mutes a rule");
  assert.equal(prefs.keep.length, 1, "nor keeps them");
});

test("ads: on by default, off per site, and off wherever Signal is off or paused", () => {
  assert.equal(siteState(DEFAULT_PREFERENCES, "www.youtube.com").ads, true);
  assert.equal(siteState({ ...DEFAULT_PREFERENCES, sites: { "www.youtube.com": { ads: false } } }, "www.youtube.com").ads, false);
  assert.equal(siteState({ ...DEFAULT_PREFERENCES, enabled: false }, "www.youtube.com").ads, false);
  assert.equal(siteState({ ...DEFAULT_PREFERENCES, categories: { ...DEFAULT_PREFERENCES.categories, ads: false } }, "www.youtube.com").ads, false);
});

test("network rules: one allow-everything rule per site where ads or Signal are off, and none otherwise", () => {
  assert.deepEqual(siteRules(DEFAULT_PREFERENCES), []);
  const rules = siteRules({ ...DEFAULT_PREFERENCES, sites: { "www.reddit.com": { ads: false }, "www.youtube.com": { enabled: false }, "old.reddit.com": { intensity: "strict" } } });
  assert.deepEqual(rules.map((r) => r.condition.requestDomains[0]), ["www.reddit.com", "www.youtube.com"]);
  assert.ok(rules.every((r) => r.action.type === "allowAllRequests" && r.priority > 4), "above every list rule");
});
