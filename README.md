# Signal

A FeltKit application that cleans Reddit and YouTube pages: it removes ads, engagement bait, repeats and template spam, tucks away generic and empty comments, and gives the space back. It also offers a clean reading view of any article.

It runs as a browser extension (FeltKit's `target:browser-extension`, popup surface) connected to Signal's own FeltDB instance, and as a web app on that instance. The instance holds each person's settings and feedback; the pages are read and cleaned in the browser.

- **Local reading.** Every comment is analysed in your browser by deterministic rules. Page content is never sent anywhere: not to the instance, not to an AI service. No analytics.
- **Your settings follow you.** Settings, feedback, muted rules and always-shown authors are records in your account (FeltDB collections `settings` and `corrections`), so they are the same in every browser you sign in to. Only you can read them.
- **Works without the instance.** If nobody is signed in, or the instance cannot be reached, pages are still cleaned, with the default settings, and the popup says so.
- **Reversible.** Signal never deletes anything from the page. Clear noise and ads are taken out of the layout; other low-value comments collapse to a one-line row with **Why?** and **Show**. Replies under a hidden comment stay visible. **Show everything**, **Undo**, and turning Signal off put the page back as the site sent it, at once.
- **Blocks ad and tracker requests.** EasyList and EasyPrivacy run as the browser's own declarativeNetRequest rules. They can be switched off per site. This is not a universal ad blocker: see [FINDINGS](docs/FINDINGS.md#ad-report-as-the-spec-asks).
- **Explainable.** Every decision lists its reasons ("Generic praise with nothing else", "Engagement bait", "Repeats an earlier comment") and how sure Signal is.
- **Correctable.** You can mark an item **useful** or **wrongly filtered**. A phrase rule you correct twice is switched off, and Settings shows which rule and why. Nothing is trained opaquely.

It does not judge *who or what* wrote a comment. A well-structured, specific answer written by an AI is kept. An empty "Great video! 🔥" written by a person is tucked away. See [docs/FINDINGS.md](docs/FINDINGS.md) for how it was measured and what is not yet verified.

## Run

Requires Node 26 or newer. The layout is FeltKit's `tasks` starter (`npx feltkit create --template tasks`) with Signal in it; see [AGENTS.md](AGENTS.md).

```bash
npm install
```

```bash
scripts/feltkit-patch.sh
```

```bash
npm run dev
```

The second step is needed because Signal's ad and tracker blocking ships declarativeNetRequest rulesets with the extension, and published `@feltdb/feltkit` 0.6.8 cannot put them in the manifest. The script applies [docs/feltkit-network-rules.patch](docs/feltkit-network-rules.patch) (4 files, +102/−3: rulesets in the build and validator, and a fix so `--version <v>` builds instead of printing FeltKit's version) and installs it. Once that ships in FeltKit, the step goes away. Running `npm install <package>` later puts the published FeltKit back: run the script again.

`npm run dev` starts the instance with the web app at http://localhost:3000, signed in as the dev user (Ada). The extension is built against an instance:

```bash
npx feltkit target:browser-extension --surface popup --instance http://localhost:3000
```

Without `--instance` (`npm run build:extension`), the extension asks for the instance's address on first open. It is written to `dist/extension/`. To load it, open `chrome://extensions`, turn on Developer mode, choose **Load unpacked**, and pick that folder. It works in Chromium-based browsers such as Chrome, Edge or Brave. The manifest declares Chrome 102 or newer; the tests ran on Chromium 158. `npm run build` and `npm run deploy` build and deploy the instance as for any FeltKit app.

## Use

1. Open the Signal popup and sign in. Choose **Allow on Reddit and YouTube**. Signal asks for access to those two sites only, and only when you choose to.
2. Browse as usual. Collapsed comments show a quiet row; consecutive ones share one. Softened ones get a small dot. A line above the comments says what Signal did, with **Show all** and **Undo**.
3. From the popup you can:
   - turn Signal off everywhere,
   - pause it on this site for an hour,
   - turn it off on this site,
   - pick an intensity: **Gentle** (the default; only collapses when sure), **Balanced** or **Strict**,
   - see everything tucked away on the current page, show it all, or undo the last change,
   - switch ad removal off for this site,
   - open the **Reading view**. On any article page it shows the article alone. On a Reddit thread it shows the discussion with its nesting and with low-value comments folded. It is labelled as reconstructed from the page, never adds or rewords anything, and Escape returns to the page. YouTube has none, because Signal cleans it in place so the player keeps working.
4. **Settings** lets you:
   - choose what Signal cleans: ads, engagement bait, promotional, repetitive, duplicates, generic, AI-generated low-value, low-substance (each separately; low-substance is off by default),
   - see your feedback ("right call", "wrongly filtered", restores) and the rules it switched off,
   - undo corrections,
   - switch muted rules back on,
   - manage always-shown authors and site access,
   - export, import or reset your data,
   - choose light or dark, and sign out.

The web app on the instance is the same app: there it shows settings and feedback (there is no tab to clean).

## Develop

| Command | What it does |
|---|---|
| `npm run typecheck` | TypeScript, no emit |
| `npm test` | `feltkit test`: unit tests for the engine, policy and preferences, the backend functions against an isolated instance (`tests/preferences.test.ts`), and the browser tests |
| `npm run eval` | Precision and recall on the held-out sets in `eval/` |
| `npm run test:browser` | End to end: starts an instance (`feltkit dev`, temporary state), builds the extension against it, loads it in Chromium with Playwright, signs in as the dev user, and runs the tests |
| `node tests/browser/bench.mjs` | Infinite-scroll performance bench (1,500 comments) |
| `npm run build:rules` | Rebuilds `extension/rules/` from EasyList and EasyPrivacy (downloads them, or `-- --from <dir>`) |
| `node tests/live/acceptance.mjs youtube\|reddit` | Live sites, real network: comments, ads, blocked requests, navigation, playback. Writes `docs/evidence/live/` |
| `node tests/live/reader.mjs [url…]` | Reading view on live articles: checks every block is verbatim and the page is untouched |

## Layout

```
shared/analysis/   engine contract (types.ts), heuristic engine, lexicon, policy (keep/review/filter → show/dim/collapse)
shared/adapters/   one file per platform: find units in the DOM, extract text and ids. No analysis here.
shared/runtime/    page runtime (observe, schedule, cache, apply), the in-page notes and the page summary line
shared/transform/  the reversible transformation engine (remove / collapse / dim, runs, show all, undo, reconcile)
shared/reader/     reading view: article extraction (Readability), sanitizer, discussion view, overlay
shared/network/    network ruleset switching and per-site allow rules
extension/rules/   generated declarativeNetRequest rulesets (EasyList, EasyPrivacy) and their sources
shared/settings/   preferences schema, validation and the correction rules (pure; used by the backend and the page);
                   store.ts: the page script's access to them through the app's capabilities
feltkit/app.ts     the application: roles, accounts, dev user, collections `settings` and `corrections`
feltkit/preferences.ts, corrections.ts
                   queries and mutations, each published as a capability (preferences.get/save/reset/replace,
                   authors.allow, corrections.record/undo); every one acts on the caller's own records only
feltkit/_preferences.ts  helpers between the collections and the Preferences object
extension/page.ts  FeltKit page script: starts the runtime on granted sites (preferences through `invoke`); answers
                   the reading view anywhere
src/               the app (React, FeltKit client, live queries): the extension's popup and the web app
eval/              labelled sets and the evaluation harness
experiments/       the Unkernel feasibility prototype
docs/              findings, evidence, the FeltKit patch
public/, src/theme.tsx, AGENTS.md, CLAUDE.md, feltkit.scaffold.json   from the starter
```

To add a platform, write a `PlatformAdapter` in `shared/adapters/` and list it in `shared/adapters/index.ts`. To add an engine (for example a local model), implement `AnalysisEngine` from `shared/analysis/types.ts`. The policy, UI and backend are unchanged.

## Privacy

Signal's manifest asks for `storage`, `scripting`, `activeTab` and `declarativeNetRequest`. Site access is optional and granted per site. The reading view on other sites uses `activeTab`, which grants access to that one tab when you click, and nothing lasting. With `--instance`, that one origin is the extension's only install-time host permission. The extension talks to nothing else: the popup through the FeltKit client, and the page script through FeltKit's `invoke` relay, where the service worker makes the call with the signed-in session and the page never sees the token. What reaches the instance is settings and feedback; a piece of feedback carries the item's id, the rule ids involved, the site's host and the first 80 characters of the item, so Settings can show it. You can export or delete all of it from Settings. Blocking is done by the browser from rules shipped inside the extension, and nothing is downloaded at runtime. The browser tests record every request and assert that none went anywhere but the instance.

## Third-party material

- `extension/rules/*.json` are derived from [EasyList and EasyPrivacy](https://easylist.to/), by The EasyList authors, under GPL-3.0-or-later or CC BY-SA 3.0+. The versions are in `extension/rules-sources.json`.
- The reading view bundles [Mozilla Readability](https://github.com/mozilla/readability) (Apache-2.0).
