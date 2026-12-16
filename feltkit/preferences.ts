/**
 * A person's preferences: read by the extension's page script (preferences.get, through invoke) and the popup, changed
 * from the popup and Settings. Every function reads and writes the caller's own records only.
 */
import { s } from "@feltdb/feltkit";
import { normalizePreferences } from "../shared/settings/preferences.ts";
import { DEFAULT_PREFERENCES, MAX_KEEP } from "../shared/settings/schema.ts";
import { app } from "./app.ts";
import { clearAll, loadPreferences, ownerOf, PreferencesSchema, SettingsInput, writeCorrections, writeSettings } from "./_preferences.ts";

export const get = app.query({
  access: "signal.read",
  returns: PreferencesSchema,
  capability: { name: "preferences.get", description: "The caller's Signal preferences: switches, categories, per-site choices, kept items, muted rules and feedback." },
  handler: (ctx) => loadPreferences(ctx, ownerOf(ctx)),
});

export const save = app.mutation({
  access: "signal.write",
  args: { settings: SettingsInput },
  returns: PreferencesSchema,
  capability: { name: "preferences.save", description: "Replace the caller's settings (not their feedback): switches, intensity, categories, sites, always-shown authors and items, muted rules." },
  handler: async (ctx, { settings }) => {
    const owner = ownerOf(ctx);
    const current = await loadPreferences(ctx, owner);
    await writeSettings(ctx, owner, { ...current, ...settings });
    return loadPreferences(ctx, owner);
  },
});

export const allowAuthor = app.mutation({
  access: "signal.write",
  args: { author: s.string({ minLength: 1, maxLength: 300 }) },
  returns: PreferencesSchema,
  capability: { name: "authors.allow", description: "Always show this author's comments (\"<platform>:<author>\")." },
  handler: async (ctx, { author }) => {
    const owner = ownerOf(ctx);
    const current = await loadPreferences(ctx, owner);
    if (!current.allowAuthors.includes(author)) await writeSettings(ctx, owner, { ...current, allowAuthors: [...current.allowAuthors, author].slice(-MAX_KEEP) });
    return loadPreferences(ctx, owner);
  },
});

export const reset = app.mutation({
  access: "signal.write",
  returns: PreferencesSchema,
  capability: { name: "preferences.reset", description: "Delete everything Signal stored for the caller: settings and feedback." },
  handler: async (ctx) => {
    await clearAll(ctx, ownerOf(ctx));
    return DEFAULT_PREFERENCES;
  },
});

export const replace = app.mutation({
  access: "signal.write",
  args: { preferences: s.unknown() },
  returns: PreferencesSchema,
  capability: { name: "preferences.replace", description: "Replace the caller's settings and feedback with an exported copy (validated; unknown keys dropped)." },
  handler: async (ctx, { preferences }) => {
    const owner = ownerOf(ctx);
    const next = normalizePreferences(preferences);
    await writeSettings(ctx, owner, next);
    await writeCorrections(ctx, owner, next.corrections);
    return loadPreferences(ctx, owner);
  },
});
