# Signal

A free browser extension that quietly tucks away repetitive, generic and engagement-bait comments on Reddit and YouTube.

- **Free.** No account, no subscription, no server, no paid tier.
- **Local.** Every comment is analysed in your browser by deterministic rules. Nothing you read is sent anywhere. Signal has no analytics, and it works offline.
- **Reversible.** Signal never deletes anything. Filtered comments collapse to a one-line row with **Why?** and **Show**. Replies under a collapsed comment stay visible.
- **Explainable.** Every decision lists its reasons ("Generic praise with nothing else", "Engagement bait", "Repeats an earlier comment") and how sure Signal is.
- **Correctable.** You can mark an item **useful** or **wrongly filtered**. A phrase rule you correct twice is switched off, and Settings shows which rule and why. Nothing is trained opaquely.

It does not judge *who or what* wrote a comment. A well-structured, specific answer written by an AI is kept. An empty "Great video! 🔥" written by a person is tucked away. See [docs/FINDINGS.md](docs/FINDINGS.md) for how it was measured and what is not yet verified.

## Build

Requires Node 26 or newer.

```bash
npm install
```

```bash
scripts/feltkit-local.sh
```

```bash
npm run build:extension
```

The second step is needed because Signal is built with FeltKit's browser-extension target in a `--local` mode (no instance, no sign-in). That mode is not in published `@feltdb/feltkit` 0.6.8. The script applies [docs/feltkit-local-mode.patch](docs/feltkit-local-mode.patch) to FeltKit and installs it. Once the change ships in FeltKit, the step goes away.

The extension is written to `dist/extension/`. To load it, open `chrome://extensions`, turn on Developer mode, choose **Load unpacked**, and pick that folder. It works in Chromium-based browsers such as Chrome, Edge or Brave. The manifest declares Chrome 102 or newer; the tests ran on Chromium 158.

## Use

1. Open the Signal popup. Choose **Allow on Reddit and YouTube**. Signal asks for access to those two sites only, and only when you choose to.
2. Browse as usual. Collapsed comments show a quiet row; softened ones get a small dot.
3. From the popup you can:
   - turn Signal off everywhere,
   - pause it on this site for an hour,
   - turn it off on this site,
   - pick an intensity: **Gentle** (the default; only collapses when sure), **Balanced** or **Strict**,
   - see everything tucked away on the current page.
4. **Settings** lets you:
   - switch individual signals off,
   - undo corrections,
   - switch muted rules back on,
   - manage always-shown authors and site access,
   - export, import or reset your data.

## Develop

| Command | What it does |
|---|---|
| `npm run typecheck` | TypeScript, no emit |
| `npm test` | Unit tests for the engine, policy and preferences (Node test runner) |
| `npm run eval` | Precision and recall on the held-out sets in `eval/` |
| `npm run test:browser` | Builds nothing; loads `dist/extension` into Chromium with Playwright and runs the end-to-end tests |
| `node tests/browser/bench.mjs` | Infinite-scroll performance bench (1,500 comments) |

## Layout

```
shared/analysis/   engine contract (types.ts), heuristic engine, lexicon, policy (keep/review/filter → show/dim/collapse)
shared/adapters/   one file per platform: find units in the DOM, extract text and ids. No analysis here.
shared/runtime/    page runtime (observe, schedule, cache, apply) and the in-page marker UI
shared/settings/   preferences schema, validation, corrections, storage
extension/page.ts  FeltKit page script: starts the runtime on granted sites
src/               popup and settings (React), served by FeltKit as the extension's popup surface
feltkit/app.ts     the FeltKit application
eval/              labelled sets and the evaluation harness
experiments/       the Unkernel feasibility prototype
docs/              findings, evidence, the FeltKit patch
```

To add a platform, write a `PlatformAdapter` in `shared/adapters/` and list it in `shared/adapters/index.ts`. To add an engine (for example a local model), implement `AnalysisEngine` from `shared/analysis/types.ts`. The policy, UI and storage are unchanged.

## Privacy

Signal's manifest asks for `storage`, `scripting` and `activeTab`. Site access is optional and granted per site. Preferences, corrections and allowlists live in `chrome.storage.local` on your device, and you can export or delete them from Settings. Signal makes no network requests. The browser tests assert this by recording every request a page with Signal makes.
