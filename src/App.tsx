import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQueryState, useSession } from "@feltdb/feltkit/react";
import { api } from "../feltkit/_generated/api";
import type { ReaderReply } from "../extension/page.ts";
import type { PageStatus } from "../shared/runtime/page-runtime.ts";
import { syncNetworkRules } from "../shared/network/rules.ts";
import { exportPreferences, importPreferences, normalizePreferences, ruleFeedback, siteState } from "../shared/settings/preferences.ts";
import { CATEGORIES, INTENSITIES, type Category, type CorrectionVerdict, type Intensity, type Preferences } from "../shared/settings/schema.ts";
import { activeTab, allowSupportedSites, allowedOrigins, hasAccess, inExtension, notifyPreferencesChanged, pageStatus, reloadTab, removeSiteAccess, revealInPage, showAllInPage, toggleReader, undoInPage, type ActiveTab } from "./browser";
import { ThemeToggle } from "./theme";

const INTENSITY_TEXT: Record<Intensity, { label: string; hint: string }> = {
  gentle: { label: "Gentle", hint: "Only clear noise is tucked away." },
  balanced: { label: "Balanced", hint: "Also softens comments that look mixed." },
  strict: { label: "Strict", hint: "Tucks away anything with noise and little substance." },
};

const CATEGORY_TEXT: Record<Category, { label: string; hint: string }> = {
  ads: { label: "Ads and trackers", hint: "Sponsored posts and ad slots in the page, and known ad and tracking servers (EasyList, EasyPrivacy)." },
  bait: { label: "Engagement bait", hint: "“Like if…”, “who else…”, chain-letter asks." },
  promotional: { label: "Promotion and scams", hint: "Self-promotion, “DM me”, discount codes, money claims." },
  repetitive: { label: "Repetitive rituals", hint: "“Recommended to me in 2026”, “19 years later”, copy-paste templates." },
  duplicates: { label: "Duplicates", hint: "Near-copies of an earlier comment in the same thread." },
  generic: { label: "Generic reactions", hint: "“Great video!”, “Nice”, “Same”, with nothing else." },
  ai: { label: "Formulaic AI-style filler", hint: "Stock phrasing with nothing specific. A useful answer is kept, whoever wrote it." },
  lowSubstance: { label: "Very short comments", hint: "Off by default: a lot of humour and quick answers are short." },
};

const VERDICT_TEXT: Record<CorrectionVerdict, string> = { useful: "Useful", "wrongly-filtered": "Wrongly filtered", "correctly-filtered": "Right call", restored: "Opened" };

function Glyph() {
  return (
    <svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true">
      <path d="M1 8c1.6 0 1.6-4 3.2-4s1.6 8 3.2 8 1.6-4 3.2-4H15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} className="switch" onClick={() => onChange(!checked)}>
      <span />
    </button>
  );
}

/** A failed call, as a sentence for the person. */
function describe(error: unknown): string {
  const e = error as { code?: string; message?: string } | null;
  if (e?.code === "UNAUTHORIZED") return "Sign in to continue.";
  if (e?.code === "FORBIDDEN") return `Not allowed: ${e.message}`;
  return e?.message ?? String(error);
}

/** The settings half of the preferences: what preferences.save takes (feedback is changed by its own functions). */
const settingsOf = ({ schema: _schema, corrections: _corrections, ...settings }: Preferences) => settings;

const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export function App() {
  const { session, signInAsDevUser, signIn, signUp, signOut } = useSession();
  const principal = session?.principal ?? null;

  // In development, sign in as the first dev user so the app works on first load (as the starter does).
  const tried = useRef(false);
  useEffect(() => {
    if (session && !principal && session.devUsers.length && !tried.current) {
      tried.current = true;
      void signInAsDevUser(session.devUsers[0]!.id);
    }
  }, [session, principal, signInAsDevUser]);

  if (!session) return <main className="popup" aria-busy="true" />;
  if (!principal)
    return (
      <main className="popup">
        <Brand />
        <SignIn devUsers={session.devUsers} accounts={session.accounts ?? null} onDevSignIn={signInAsDevUser} onSignIn={signIn} onSignUp={signUp} />
      </main>
    );
  return <Signal who={principal.displayName ?? principal.id} signOut={signOut} />;
}

function Brand({ children }: { children?: ReactNode }) {
  return (
    <header>
      <div className="brand">
        <Glyph />
        <span>Signal</span>
      </div>
      {children}
    </header>
  );
}

/** Signed out: Signal keeps a person's settings and feedback on the instance, so it needs to know who they are. */
function SignIn(props: {
  devUsers: Array<{ id: string; name: string; roles: string[] }>;
  accounts: { signUp: boolean } | null;
  onDevSignIn: (id: string) => Promise<void>;
  onSignIn: (input: { email: string; password: string }) => Promise<void>;
  onSignUp: (input: { email: string; password: string; name?: string }) => Promise<void>;
}) {
  const [mode, setMode] = useState<"in" | "up">("in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    try {
      await (mode === "in" ? props.onSignIn({ email, password }) : props.onSignUp({ email, password }));
    } catch (e) {
      setError(describe(e));
    }
  };
  return (
    <section className="card">
      <h2>Sign in</h2>
      <p className="fine">Signal keeps your settings and feedback in your account. Pages are still read and cleaned only in this browser.</p>
      {props.devUsers.length > 0 && (
        <div className="actions">
          {props.devUsers.map((u) => (
            <button key={u.id} type="button" onClick={() => void props.onDevSignIn(u.id).catch((e) => setError(describe(e)))}>
              {u.name}
            </button>
          ))}
        </div>
      )}
      {props.accounts && (
        <form className="signin" onSubmit={(e) => void submit(e)}>
          <input type="email" required autoComplete="email" placeholder="E-mail" value={email} onChange={(e) => setEmail(e.target.value)} aria-label="E-mail" />
          <input type="password" required minLength={8} autoComplete={mode === "in" ? "current-password" : "new-password"} placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} aria-label="Password" />
          <div className="row-between">
            <button type="submit" className="primary">
              {mode === "in" ? "Sign in" : "Create account"}
            </button>
            {props.accounts.signUp && (
              <button type="button" className="link" onClick={() => setMode(mode === "in" ? "up" : "in")}>
                {mode === "in" ? "Create an account" : "I have an account"}
              </button>
            )}
          </div>
        </form>
      )}
      {error && (
        <p className="fine error-text" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** What the popup does to the person's preferences: every change goes to the instance, then to the page and the browser. */
export interface Changes {
  save: (next: Preferences) => void;
  undo: (itemKey: string) => Promise<void>;
  reset: () => Promise<void>;
  replace: (prefs: Preferences) => Promise<void>;
}

function Signal({ who, signOut }: { who: string; signOut: () => Promise<void> }) {
  const stored = useQueryState(api.preferences.get);
  const saveSettings = useMutation(api.preferences.save);
  const undoMutation = useMutation(api.corrections.undo);
  const resetMutation = useMutation(api.preferences.reset);
  const replaceMutation = useMutation(api.preferences.replace);
  // A change shows at once; the live query then brings the instance's copy, which is what stays.
  const [pending, setPending] = useState<{ prefs: Preferences; n: number } | null>(null);
  const writes = useRef(0);
  const [error, setError] = useState("");
  const prefs = pending?.prefs ?? (stored.data ? normalizePreferences(stored.data) : null);

  const [tab, setTab] = useState<ActiveTab | null>(null);
  const [access, setAccess] = useState<boolean | null>(null);
  const [status, setStatus] = useState<PageStatus | null>(null);
  const [view, setView] = useState<"home" | "settings">("home");

  // The toolbar popup closes when the person switches tabs, so its tab is the one it opened on: resolved once, then kept.
  const opened = useRef<Promise<ActiveTab | null> | null>(null);
  const refresh = useCallback(async () => {
    opened.current ??= activeTab();
    const t = await opened.current;
    setTab(t);
    if (t?.platform) {
      setAccess(await hasAccess(t.url));
      setStatus(await pageStatus(t));
    }
  }, []);

  useEffect(() => {
    void refresh();
    if (!inExtension()) return;
    const timer = setInterval(() => void refresh(), 1500);
    return () => clearInterval(timer);
  }, [refresh]);

  // The browser's network rules follow the stored settings, wherever they were changed.
  const storedPrefs = stored.data ? JSON.stringify(stored.data) : null;
  useEffect(() => {
    if (stored.data) void syncNetworkRules(normalizePreferences(stored.data));
  }, [storedPrefs]);

  const write = async (shown: Preferences | null, run: () => Promise<unknown>) => {
    const n = ++writes.current;
    if (shown) setPending({ prefs: shown, n });
    setError("");
    try {
      await run();
      void notifyPreferencesChanged(tab);
    } catch (e) {
      setError(describe(e));
    } finally {
      setPending((p) => (p && p.n === n ? null : p));
    }
  };
  const changes: Changes = {
    save: (next) => void write(next, () => saveSettings({ settings: settingsOf(next) })),
    undo: (itemKey) => write(null, () => undoMutation({ itemKey })),
    reset: () => write(null, () => resetMutation()),
    replace: (next) => write(next, () => replaceMutation({ preferences: next })),
  };

  if (!prefs)
    return (
      <main className="popup" aria-busy={!stored.error}>
        <Brand />
        {stored.error && <p className="fine error-text">{describe(stored.error)}</p>}
      </main>
    );
  return (
    <main className="popup">
      <Brand>
        {view === "home" ? (
          <Switch checked={prefs.enabled} label="Signal on or off" onChange={(enabled) => changes.save({ ...prefs, enabled })} />
        ) : (
          <button type="button" className="link" onClick={() => setView("home")}>
            Done
          </button>
        )}
      </Brand>
      {error && (
        <p className="fine error-text" role="alert">
          Not saved: {error}
        </p>
      )}
      {view === "home" ? (
        <Home prefs={prefs} save={changes.save} tab={tab} access={access} status={status} refresh={refresh} openSettings={() => setView("settings")} />
      ) : (
        <Settings prefs={prefs} changes={changes} who={who} signOut={signOut} />
      )}
    </main>
  );
}

/** The reading view: the page's article, or a Reddit thread's discussion, on its own. Not offered on YouTube. */
function Reader(p: { tab: ActiveTab; reading: boolean }) {
  const [reply, setReply] = useState<ReaderReply | null>(null);
  if (/(^|\.)youtube\.com$/.test(p.tab.url.hostname)) return null;
  const open = reply ? reply.open : p.reading;
  return (
    <div className="reader">
      <button type="button" aria-pressed={open} onClick={() => void toggleReader(p.tab).then(setReply)}>
        {open ? "Close reading view" : "Reading view"}
      </button>
      {reply?.why && <p className="fine">{reply.why}</p>}
    </div>
  );
}

function Home(p: { prefs: Preferences; save: (p: Preferences) => void; tab: ActiveTab | null; access: boolean | null; status: PageStatus | null; refresh: () => Promise<void>; openSettings: () => void }) {
  const { prefs, save, tab, access, status } = p;
  const host = tab?.url.host ?? "";
  const site = siteState(prefs, host);
  const siteIntensity = prefs.sites[host]?.intensity;
  const intensity = siteIntensity ?? prefs.intensity;
  const setSite = (change: Partial<Preferences["sites"][string]>) => {
    const next = { ...prefs.sites[host], ...change };
    for (const k of Object.keys(next) as Array<keyof typeof next>) if (next[k] === undefined) delete next[k];
    save({ ...prefs, sites: { ...prefs.sites, [host]: next } });
  };

  return (
    <>
      <section className="card site" aria-live="polite">
        {!tab?.platform ? (
          <p className="muted">Signal cleans Reddit and YouTube. Open a discussion there and it will quietly tidy up.</p>
        ) : access === false ? (
          <>
            <p>
              Signal isn't running on <strong>{host}</strong> yet.
            </p>
            <button type="button" className="primary" onClick={() => void allowSupportedSites().then(() => p.refresh())}>
              Allow on Reddit and YouTube
            </button>
            <p className="fine">Your browser will ask. Signal reads those sites only, and only on this device.</p>
          </>
        ) : !prefs.enabled ? (
          <p className="muted">Signal is off. Everything shows as the site sent it.</p>
        ) : !site.active ? (
          <>
            <p>{site.reason === "paused" ? `Paused on ${host} until ${time(site.pausedUntil!)}.` : `Off on ${host}.`}</p>
            <button type="button" className="primary" onClick={() => setSite({ enabled: undefined, pausedUntil: undefined })}>
              {site.reason === "paused" ? "Resume now" : "Turn on here"}
            </button>
          </>
        ) : status ? (
          <>
            <p className="site-line">
              <span className="pulse" aria-hidden="true" /> Filtering {status.platform} <span className="muted">· {host}</span>
            </p>
            <dl className="stats">
              <div>
                <dt>Read</dt>
                <dd>{status.analyzed}</dd>
              </div>
              <div>
                <dt>Hidden</dt>
                <dd>{status.removed + status.collapsed}</dd>
              </div>
              <div>
                <dt>Ads</dt>
                <dd>{status.adsRemoved}</dd>
              </div>
            </dl>
            <div className="actions">
              <button type="button" aria-pressed={status.showingAll} onClick={() => tab && void showAllInPage(tab, !status.showingAll).then(() => p.refresh())}>
                {status.showingAll ? "Hide again" : "Show everything"}
              </button>
              <button type="button" className="quiet" disabled={status.showingAll || status.removed + status.collapsed + status.adsRemoved === 0} onClick={() => tab && void undoInPage(tab).then(() => p.refresh())}>
                Undo last
              </button>
            </div>
          </>
        ) : (
          <>
            <p>Signal is allowed here but hasn't started on this tab.</p>
            <button type="button" className="primary" onClick={() => void reloadTab(tab).then(() => setTimeout(() => void p.refresh(), 1200))}>
              Reload page
            </button>
          </>
        )}
        {status && (status.account !== "signed-in" || status.unrecorded > 0) && (
          <p className="fine error-text">
            {status.account === "signed-in"
              ? `${status.unrecorded} piece${status.unrecorded === 1 ? "" : "s"} of feedback on this page could not be saved.`
              : "This page is using the default settings: it could not reach your account when it loaded. Reload the page to try again."}
          </p>
        )}
        {tab && <Reader tab={tab} reading={status?.reading === true} />}
      </section>

      <section className="card">
        <div className="row-between">
          <h2>Filtering</h2>
          {tab?.platform && siteIntensity && (
            <button type="button" className="link" onClick={() => setSite({ intensity: undefined })}>
              Use default here
            </button>
          )}
        </div>
        <div className="segmented" role="radiogroup" aria-label="Filtering intensity">
          {INTENSITIES.map((i) => (
            <button key={i} type="button" role="radio" aria-checked={intensity === i} className={intensity === i ? "on" : ""} onClick={() => (tab?.platform && siteIntensity ? setSite({ intensity: i }) : save({ ...prefs, intensity: i }))}>
              {INTENSITY_TEXT[i].label}
            </button>
          ))}
        </div>
        <p className="fine">{INTENSITY_TEXT[intensity].hint}</p>
        {tab?.platform && access && prefs.enabled && site.active && prefs.categories.ads && (
          <div className="setting">
            <div>Remove ads on {host}</div>
            <Switch checked={prefs.sites[host]?.ads !== false} label={`Remove ads on ${host}`} onChange={(v) => setSite({ ads: v ? undefined : false })} />
          </div>
        )}
        {tab?.platform && access && prefs.enabled && site.active && (
          <div className="actions">
            <button type="button" onClick={() => setSite({ pausedUntil: Date.now() + 60 * 60 * 1000 })}>
              Pause here for an hour
            </button>
            <button type="button" className="quiet" onClick={() => setSite({ enabled: false })}>
              Turn off on this site
            </button>
          </div>
        )}
      </section>

      {status && status.changes.length > 0 && site.active && prefs.enabled && (
        <section className="card">
          <h2>Hidden on this page</h2>
          <ul className="hidden-list">
            {status.changes.slice(0, 6).map((h) => (
              <li key={h.key}>
                <span className="excerpt">{h.excerpt}</span>
                <span className="reason">{h.reason}</span>
                {h.revealed ? (
                  <span className="fine">Shown</span>
                ) : (
                  <button type="button" className="link" onClick={() => tab && void revealInPage(tab, h.key).then(() => p.refresh())}>
                    Show
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <footer>
        <button type="button" className="link" onClick={p.openSettings}>
          Settings
        </button>
        <span className="fine">Pages are read on this device only.</span>
      </footer>
    </>
  );
}

function Settings({ prefs, changes, who, signOut }: { prefs: Preferences; changes: Changes; who: string; signOut: () => Promise<void> }) {
  const { save } = changes;
  const [sites, setSites] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => void allowedOrigins().then(setSites), []);

  const download = () => {
    const url = URL.createObjectURL(new Blob([exportPreferences(prefs)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `signal-settings-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const upload = async (f: File) => {
    try {
      await changes.replace(importPreferences(await f.text()));
      setMessage("Settings imported.");
    } catch (e) {
      setMessage((e as Error).message);
    }
  };

  return (
    <div className="settings">
      <section className="card">
        <h2>What Signal cleans</h2>
        {CATEGORIES.map((c) => (
          <div className="setting" key={c}>
            <div>
              <div>{CATEGORY_TEXT[c].label}</div>
              <div className="fine">{CATEGORY_TEXT[c].hint}</div>
            </div>
            <Switch checked={prefs.categories[c]} label={CATEGORY_TEXT[c].label} onChange={(v) => save({ ...prefs, categories: { ...prefs.categories, [c]: v } })} />
          </div>
        ))}
      </section>

      <section className="card">
        <h2>Your feedback</h2>
        {prefs.corrections.length === 0 ? (
          <p className="fine">What you mark as useful, wrongly filtered or a right call appears here, with what you open. Signal always shows items you mark useful or wrongly filtered.</p>
        ) : (
          <ul className="plain">
            {[...prefs.corrections].reverse().slice(0, 30).map((c) => (
              <li key={`${c.itemKey}:${c.verdict}`}>
                <span className="excerpt">{c.excerpt}</span>
                <span className="reason">{VERDICT_TEXT[c.verdict]} · {c.site}</span>
                <button type="button" className="link" onClick={() => void changes.undo(c.itemKey)}>
                  Undo
                </button>
              </li>
            ))}
          </ul>
        )}
        {Object.keys(prefs.mutedRules).length > 0 && (
          <>
            <h3>Rules you switched off</h3>
            <ul className="plain">
              {Object.entries(prefs.mutedRules).map(([rule, m]) => (
                <li key={rule}>
                  <span className="excerpt">{rule}</span>
                  <span className="reason">
                    {m.reason} ({ruleFeedback(prefs.corrections, rule).confirmed} right calls)
                  </span>
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      const { [rule]: _, ...rest } = prefs.mutedRules;
                      save({ ...prefs, mutedRules: rest });
                    }}
                  >
                    Switch on
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        {prefs.allowAuthors.length > 0 && (
          <>
            <h3>Always shown</h3>
            <ul className="plain">
              {prefs.allowAuthors.map((a) => (
                <li key={a}>
                  <span className="excerpt">{a.replace(":", " · ")}</span>
                  <button type="button" className="link" onClick={() => save({ ...prefs, allowAuthors: prefs.allowAuthors.filter((x) => x !== a) })}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      {inExtension() && (
        <section className="card">
          <h2>Sites</h2>
          {sites.length === 0 ? <p className="fine">Signal has no access to any site.</p> : null}
          <ul className="plain">
            {sites.map((s) => (
              <li key={s}>
                <span className="excerpt">{s.replace(/\/\*$/, "")}</span>
                <span className="reason">{prefs.sites[new URL(s.replace(/\*$/, "")).host]?.enabled === false ? "Turned off" : "Allowed"}</span>
                <button type="button" className="link" onClick={() => void removeSiteAccess([s]).then(() => allowedOrigins().then(setSites))}>
                  Remove access
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card">
        <div className="setting">
          <div>Appearance</div>
          <ThemeToggle />
        </div>
      </section>

      <section className="card">
        <h2>Your data</h2>
        <p className="fine">
          Signal reads the text of posts and comments on the sites you allow, inside the page, with code that ships in the extension. Page content is never sent anywhere: no analytics, no AI
          service. Your settings and feedback (each with the first 80 characters of the item, so you can recognise it here) are kept in your account on this Signal instance, and only
          you can read them.
        </p>
        <p className="fine">
          Signed in as <strong>{who}</strong>.{" "}
          <button type="button" className="link" onClick={() => void signOut()}>
            Sign out
          </button>
        </p>
        <p className="fine">Ad and tracker lists: EasyList and EasyPrivacy, by The EasyList authors (easylist.to), used under CC BY-SA 3.0 / GPL-3.0. Built into the extension; updated with each Signal release.</p>
        <div className="actions">
          <button type="button" onClick={download}>
            Export
          </button>
          <button type="button" onClick={() => file.current?.click()}>
            Import
          </button>
          <input ref={file} type="file" accept="application/json" hidden onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} />
          <button
            type="button"
            className="quiet danger"
            onClick={() => {
              if (!confirmReset) return setConfirmReset(true);
              void changes.reset();
              setConfirmReset(false);
              setMessage("Everything is back to the defaults.");
            }}
          >
            {confirmReset ? "Really reset everything?" : "Reset"}
          </button>
        </div>
        {message && (
          <p className="fine" role="status">
            {message}
          </p>
        )}
      </section>
    </div>
  );
}
