/**
 * Signal's backend: preferences and feedback in FeltDB, per person. Run with `npm test` (`feltkit test`); each test
 * app gets its own FeltDB instance in a temporary directory.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTestApp } from "@feltdb/feltkit/testing";
import { api } from "../feltkit/_generated/api.js";
import { DEFAULT_PREFERENCES } from "../shared/settings/schema.ts";

const wrong = (itemKey: string, rules: string[]) => ({ itemKey, verdict: "wrongly-filtered" as const, rules, site: "www.youtube.com", excerpt: `text of ${itemKey}` });

test("a new person gets the defaults; settings they save come back, validated", async () => {
  const t = await createTestApp();
  try {
    const ada = t.as("ada");
    assert.deepEqual(await ada.query(api.preferences.get), DEFAULT_PREFERENCES);
    const { schema: _s, corrections: _c, ...settings } = DEFAULT_PREFERENCES;
    const saved = await ada.mutation(api.preferences.save, { settings: { ...settings, intensity: "strict", sites: { "www.reddit.com": { ads: false, pausedUntil: 123 } }, categories: { ...settings.categories, lowSubstance: true } } });
    assert.equal(saved.intensity, "strict");
    assert.deepEqual(saved.sites, { "www.reddit.com": { ads: false, pausedUntil: 123 } });
    assert.equal(saved.categories.lowSubstance, true);
    assert.deepEqual(await ada.query(api.preferences.get), saved, "stored, not just echoed");
    await assert.rejects(ada.mutation(api.preferences.save, { settings: { ...settings, intensity: "extreme" as never } }), { code: "INVALID_ARGUMENT" });
  } finally {
    await t.close();
  }
});

test("feedback: wrongly filtered keeps the item; a rule named twice is switched off with a reason; a right call protects it", async () => {
  const t = await createTestApp();
  try {
    const ada = t.as("ada");
    assert.deepEqual(await ada.mutation(api.corrections.record, { items: [wrong("youtube:a", ["generic.praise"])] }), { muted: [] });
    let p = await ada.query(api.preferences.get);
    assert.deepEqual(p.keep, ["youtube:a"]);
    assert.equal(p.corrections.length, 1);
    assert.deepEqual(await ada.mutation(api.corrections.record, { items: [wrong("youtube:b", ["generic.praise"])] }), { muted: ["generic.praise"] });
    p = await ada.query(api.preferences.get);
    assert.match(p.mutedRules["generic.praise"]!.reason, /You marked 2 items/);

    // Undo from Settings: the item is no longer kept and its feedback is gone; the muted rule stays until switched on.
    p = await ada.mutation(api.corrections.undo, { itemKey: "youtube:a" });
    assert.deepEqual(p.keep, ["youtube:b"]);
    assert.deepEqual(p.corrections.map((c) => c.itemKey), ["youtube:b"]);

    // Right calls outnumbering wrong marks keep a rule on.
    await ada.mutation(api.corrections.record, { items: [{ ...wrong("youtube:c", ["bait.who-watching"]), verdict: "correctly-filtered" }, { ...wrong("youtube:d", ["bait.who-watching"]), verdict: "correctly-filtered" }] });
    await ada.mutation(api.corrections.record, { items: [wrong("youtube:e", ["bait.who-watching"]), wrong("youtube:f", ["bait.who-watching"])] });
    assert.equal((await ada.query(api.preferences.get)).mutedRules["bait.who-watching"], undefined);
  } finally {
    await t.close();
  }
});

test("each person sees only their own; nobody signed in can do nothing", async () => {
  const t = await createTestApp();
  try {
    await t.as("ada").mutation(api.preferences.allowAuthor, { author: "youtube:@someone" });
    await t.as("ada").mutation(api.corrections.record, { items: [wrong("youtube:x", ["generic.praise"])] });
    const bob = await t.as({ id: "bob", roles: ["member"] }).query(api.preferences.get);
    assert.deepEqual([bob.allowAuthors, bob.keep, bob.corrections], [[], [], []], "bob's are empty");
    assert.deepEqual((await t.as("ada").query(api.preferences.get)).allowAuthors, ["youtube:@someone"]);
    await assert.rejects(t.query(api.preferences.get), { code: "UNAUTHORIZED" });
    await assert.rejects(t.mutation(api.preferences.reset), { code: "UNAUTHORIZED" });
  } finally {
    await t.close();
  }
});

test("export, reset and import round-trip; an import is validated and unknown keys are dropped", async () => {
  const t = await createTestApp();
  try {
    const ada = t.as("ada");
    await ada.mutation(api.corrections.record, { items: [wrong("reddit:t1_q", ["spam.contact"])] });
    const before = await ada.query(api.preferences.get);
    assert.deepEqual(await ada.mutation(api.preferences.reset), DEFAULT_PREFERENCES);
    assert.deepEqual(await ada.query(api.preferences.get), DEFAULT_PREFERENCES, "everything deleted");
    const restored = await ada.mutation(api.preferences.replace, { preferences: { ...before, signal: "preferences", hacked: true, intensity: "nope" } });
    assert.deepEqual(restored, { ...before, intensity: "gentle" });
  } finally {
    await t.close();
  }
});
