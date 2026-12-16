/**
 * A person's preferences, as the page script reaches them: through the application's capabilities on its FeltDB
 * instance (feltkit/preferences.ts, feltkit/corrections.ts), called as the person signed in to the extension. The
 * popup does not use this: it uses the FeltKit client and live queries directly.
 *
 * The caller of a capability is passed in (in the page script, `invoke` from @feltdb/feltkit/extension), so this file
 * has no browser or FeltKit dependency and the rules about what the page does when the instance cannot answer live in
 * one place.
 */
import { normalizePreferences } from "./preferences.ts";
import { DEFAULT_PREFERENCES, type CorrectionVerdict, type Preferences } from "./schema.ts";

export type Call = (capability: string, input?: Record<string, unknown>) => Promise<unknown>;

/** Whether the page has the person's own preferences: signed in, nobody signed in, or the instance did not answer. */
export type Account = "signed-in" | "signed-out" | "unreachable";

export interface CorrectionReport {
  itemKey: string;
  verdict: CorrectionVerdict;
  rules: string[];
  site: string;
  excerpt: string;
}

const accountOf = (error: unknown): Account => ((error as { code?: string } | null)?.code === "UNAUTHORIZED" ? "signed-out" : "unreachable");

export function preferenceStore(call: Call) {
  return {
    /**
     * The person's preferences. When nobody is signed in to the extension, or the instance does not answer, the
     * defaults, with the reason: the page is still cleaned, with nothing of the person's own.
     */
    async load(): Promise<{ prefs: Preferences; account: Account }> {
      try {
        return { prefs: normalizePreferences(await call("preferences.get")), account: "signed-in" };
      } catch (error) {
        return { prefs: DEFAULT_PREFERENCES, account: accountOf(error) };
      }
    },
    /** Records feedback. Returns the rules it switched off; throws when it could not be recorded. */
    async record(items: CorrectionReport[]): Promise<string[]> {
      const reply = (await call("corrections.record", { items: items.map((i) => ({ ...i, excerpt: i.excerpt.slice(0, 80) })) })) as { muted: string[] };
      return reply.muted;
    },
    async allowAuthor(author: string): Promise<Preferences> {
      return normalizePreferences(await call("authors.allow", { author }));
    },
    accountOf,
  };
}

export type PreferenceStore = ReturnType<typeof preferenceStore>;
