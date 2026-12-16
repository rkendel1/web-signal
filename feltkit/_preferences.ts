/**
 * Between the two collections and Signal's Preferences object (shared/settings/schema.ts), which the engine, the page
 * runtime and the popup all work with. The rules (validation, what a correction changes, when a rule is muted) stay
 * in shared/settings/preferences.ts, pure, so they are the same here and in the tests; this file only reads and writes.
 *
 * A file starting with "_" is a helper: not loaded as a function module.
 */
import { s } from "@feltdb/feltkit";
import { normalizePreferences } from "../shared/settings/preferences.ts";
import type { Correction, Preferences } from "../shared/settings/schema.ts";
import { app, corrections, settings } from "./app.ts";

type Ctx = Parameters<Parameters<typeof app.mutation>[0]["handler"]>[0];
type ReadCtx = Parameters<Parameters<typeof app.query>[0]["handler"]>[0];

/** One piece of feedback, as the extension reports it (the time is the server's). */
export const CorrectionInput = s.doc(corrections).pick("itemKey", "verdict", "rules", "site", "excerpt");
/** A person's settings, as the popup edits them. */
export const SettingsInput = s.doc(settings).omit("id", "__version", "owner", "updatedAt");
/** Everything Signal remembers for a person: the published shape of preferences.get. */
export const PreferencesSchema = SettingsInput.extend({
  schema: s.literal(2),
  corrections: s.array(s.doc(corrections).pick("at", "itemKey", "verdict", "rules", "site", "excerpt")),
});

/** The caller: every function acts on the caller's own records only. */
export const ownerOf = (ctx: ReadCtx | Ctx): string => ctx.auth.requirePrincipal().id;

export async function loadPreferences(ctx: ReadCtx | Ctx, owner: string): Promise<Preferences> {
  const [stored] = await ctx.db.find(settings, { owner });
  const feedback = await ctx.db.find(corrections, { owner }, { orderBy: [{ field: "at", direction: "asc" }] });
  return normalizePreferences({
    ...(stored ?? {}),
    corrections: feedback.map(({ at, itemKey, verdict, rules, site, excerpt }) => ({ at, itemKey, verdict, rules, site, excerpt })),
  });
}

/** Writes the settings half of `prefs` (validated first). */
export async function writeSettings(ctx: Ctx, owner: string, prefs: Preferences): Promise<void> {
  const p = normalizePreferences(prefs);
  const value = { owner, enabled: p.enabled, intensity: p.intensity, categories: p.categories, sites: p.sites, allowAuthors: p.allowAuthors, keep: p.keep, mutedRules: p.mutedRules, updatedAt: Date.now() };
  const [stored] = await ctx.db.find(settings, { owner });
  if (stored) await ctx.db.patch(settings, stored.id, value);
  else await ctx.db.insert(settings, value);
}

const keyOf = (c: Pick<Correction, "itemKey" | "verdict" | "at">) => `${c.itemKey}\u0000${c.verdict}\u0000${c.at}`;

/** Makes the stored feedback equal `next`: removes what is gone, adds what is new. Unchanged records are untouched. */
export async function writeCorrections(ctx: Ctx, owner: string, next: readonly Correction[]): Promise<void> {
  const stored = await ctx.db.find(corrections, { owner });
  const wanted = new Map(next.map((c) => [keyOf(c), c]));
  const have = new Set<string>();
  for (const row of stored) {
    const k = keyOf(row);
    if (wanted.has(k) && !have.has(k)) have.add(k);
    else await ctx.db.delete(corrections, row.id);
  }
  for (const [k, c] of wanted) if (!have.has(k)) await ctx.db.insert(corrections, { owner, at: c.at, itemKey: c.itemKey, verdict: c.verdict, rules: c.rules, site: c.site, excerpt: c.excerpt.slice(0, 80) });
}

/** Removes everything stored for the owner. */
export async function clearAll(ctx: Ctx, owner: string): Promise<void> {
  for (const row of await ctx.db.find(settings, { owner })) await ctx.db.delete(settings, row.id);
  for (const row of await ctx.db.find(corrections, { owner })) await ctx.db.delete(corrections, row.id);
}
