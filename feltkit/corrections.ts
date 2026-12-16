/**
 * Feedback: what a person said about what Signal did. Recorded from the page ("Wrongly filtered", "Useful", "Right call",
 * and opening a hidden item), undone from Settings. The effects (always show an item, switch a rule off) are decided by
 * applyCorrection in shared/settings/preferences.ts and are all visible and reversible in Settings.
 */
import { s } from "@feltdb/feltkit";
import { applyCorrection, undoCorrection } from "../shared/settings/preferences.ts";
import { app } from "./app.ts";
import { CorrectionInput, loadPreferences, ownerOf, PreferencesSchema, writeCorrections, writeSettings } from "./_preferences.ts";

export const record = app.mutation({
  access: "signal.write",
  args: { items: s.array(CorrectionInput, { minItems: 1, maxItems: 100 }) },
  returns: s.object({ muted: s.array(s.string()) }),
  capability: { name: "corrections.record", description: "Record feedback on items Signal filtered. Returns the rules this switched off, if any." },
  handler: async (ctx, { items }) => {
    const owner = ownerOf(ctx);
    let prefs = await loadPreferences(ctx, owner);
    const muted: string[] = [];
    const at = Date.now();
    for (const item of items) {
      const r = applyCorrection(prefs, { ...item, at });
      prefs = r.prefs;
      muted.push(...r.muted);
    }
    await writeSettings(ctx, owner, prefs);
    await writeCorrections(ctx, owner, prefs.corrections);
    return { muted };
  },
});

export const undo = app.mutation({
  access: "signal.write",
  args: { itemKey: s.string({ minLength: 1, maxLength: 200 }) },
  returns: PreferencesSchema,
  capability: { name: "corrections.undo", description: "Forget the feedback on one item, and stop always showing it." },
  handler: async (ctx, { itemKey }) => {
    const owner = ownerOf(ctx);
    const next = undoCorrection(await loadPreferences(ctx, owner), itemKey);
    await writeSettings(ctx, owner, next);
    await writeCorrections(ctx, owner, next.corrections);
    return loadPreferences(ctx, owner);
  },
});
