/**
 * The application: its name, who may do what, and its data.
 *
 * Signal cleans Reddit and YouTube pages inside the browser extension (extension/page.ts, shared/). What it remembers
 * for a person lives here, in this app's FeltDB instance: their settings, and every piece of feedback they gave. The
 * extension reaches it through capabilities (feltkit/preferences.ts, feltkit/corrections.ts); the page script never
 * holds the session. In development that instance is .feltkit/development/state: run `npx feltkit inspect` to see it.
 *
 * What a person reads is never sent here. Feedback carries the item's key, the rule ids that counted against it, the
 * site, and the first 80 characters, so the person can recognise it in Settings.
 */
import { feltkit, s } from "@feltdb/feltkit";
import { CATEGORIES, CORRECTION_VERDICTS, INTENSITIES } from "../shared/settings/schema.ts";

export const app = feltkit({
  name: "signal",
  description: "Cleans Reddit and YouTube pages: ads, engagement bait, repeats and empty comments, reversibly and with reasons.",
  // signal.read: a person's own settings and feedback. signal.write: change them. Every function acts on the caller's
  // own records only (owner = the principal); there is no way to read another person's.
  roles: {
    member: ["signal.*"],
  },
  // People sign up and sign in with an e-mail address and a password (only a hash is stored). A new account is a member.
  auth: { accounts: { roles: ["member"] } },
  // Development-only identity. Sign in as Ada from the app, the extension's popup, or the dashboard.
  dev: {
    users: [{ id: "ada", name: "Ada Lovelace", roles: ["member"] }],
  },
});

const intensity = s.enum(INTENSITIES);

/** One record per person: what Signal does for them. */
export const settings = app.collection(
  "settings",
  {
    owner: s.string(),
    enabled: s.boolean(),
    intensity,
    categories: s.object(Object.fromEntries(CATEGORIES.map((c) => [c, s.boolean()])) as Record<(typeof CATEGORIES)[number], ReturnType<typeof s.boolean>>),
    /** Keyed by host ("www.reddit.com"). */
    sites: s.record(
      s.object({
        enabled: s.optional(s.boolean()),
        pausedUntil: s.optional(s.number()),
        intensity: s.optional(intensity),
        ads: s.optional(s.boolean()),
      }),
    ),
    /** "<platform>:<author>", always shown. */
    allowAuthors: s.array(s.string({ maxLength: 300 })),
    /** "<platform>:<item id>", always shown. */
    keep: s.array(s.string({ maxLength: 300 })),
    /** Rules switched off, each with why. */
    mutedRules: s.record(s.object({ at: s.number(), reason: s.string({ maxLength: 200 }) })),
    updatedAt: s.number(),
  },
  { unique: [["owner"]] },
);

/** Every piece of feedback a person gave, kept so they can see it, and undo it, in Settings. */
export const corrections = app.collection(
  "corrections",
  {
    owner: s.string(),
    at: s.number(),
    /** "<platform>:<item id>" */
    itemKey: s.string({ maxLength: 200 }),
    verdict: s.enum(CORRECTION_VERDICTS),
    /** The rule ids that had counted against the item. */
    rules: s.array(s.string({ maxLength: 64 })),
    site: s.string({ maxLength: 253 }),
    /** The first 80 characters, so the list is recognisable. */
    excerpt: s.string({ maxLength: 80 }),
  },
  { indexes: [{ fields: ["owner", "at"] }] },
);
