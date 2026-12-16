# Signal: findings and milestone report

Date: 2026-12-16. Sections M1–M5 are the phases of milestone 1; "Milestone 2" follows them; "Signal as a FeltKit application" (the restructure into the starter's format, with state on the instance) is the latest and supersedes M1's `--local` mode. Everything below was run in a Linux cloud container with headless Chromium 158 driven by Playwright. Raw outputs are in `docs/evidence/` and `eval/results/`.

**What was not possible here:** the container cannot reach live Reddit (HTTP 403, "blocked by network security") or YouTube (HTTP 429). So:

- The evaluation sets are hand-written comments modelled on real threads, not scraped ones.
- The browser tests serve fixture pages *at the real origins* (`https://www.reddit.com/...`, `https://www.youtube.com/...`) through request routing. The extension, its permissions and its page script therefore behave as they would on the real sites. The page **markup**, however, is my reconstruction of shreddit, old Reddit, and YouTube's comment components.

The selectors in `shared/adapters/` have not been checked against live markup. This is the biggest open risk; see "What remains".

## Summary

| Area | State |
|---|---|
| Analysis engine (8 dimensions, value/noise, confidence, explanation) | Implemented, deterministic, ~110 µs per item |
| Keep / Review / Filter policy, three intensities, per-signal switches | Implemented, unit-tested |
| Reddit adapter (shreddit and old Reddit; posts, comments, nested replies) | Implemented; tested on reconstructed markup only |
| YouTube adapter (comments and replies, SPA navigation) | Implemented; tested on reconstructed markup only |
| Reveal, explanations, corrections, rule muting, author allowlist | Implemented, browser-tested |
| Popup and settings (site access, pause, off, intensity, export/import/reset) | Implemented, browser-tested, screenshot in `evidence/popup.png` |
| FeltKit application | The `tasks` starter's layout; settings and feedback in FeltDB collections behind capabilities; the extension is FeltKit's target built against the instance. The patch is down to network rulesets and a `--version` fix (see the last section) |
| Upgrade keeps identity and preferences | Browser-tested (0.1.0 → 0.1.1) |
| Privacy: no request but to the instance; cleans offline with the defaults | Browser-tested |
| Unkernel | Prototype ran; benchmarked; **recommendation: reject for now** |
| Live-site validation | Milestone 2: YouTube comments, navigation, network blocking and the reading view on live sites. Reddit and YouTube playback still **not done** (refused from this environment); see Milestone 2 |
| Page transformation, ads, reading view | Milestone 2 below |

## M1: Inspection and the FeltKit gap

`@feltdb/feltkit` 0.6.8 has a real `target:browser-extension` that builds an MV3 extension from a FeltKit app's frontend. It assumes the extension belongs to a **FeltKit instance**:

- Its host page top-level-awaits a connect screen.
- It stores a bearer session.
- Its page-script relay forwards capability calls to the instance.

I built the stock target with Signal's popup and loaded it in Chromium. The popup showed only "Connect this extension to your signal instance". A free, account-less, serverless extension cannot be built with it as published.

*Superseded: Signal is now a FeltKit application with an instance, and `--local` is gone; see "Signal as a FeltKit application". This section is kept as the record of what was tried.*

Rather than bypass FeltKit, I added a **`--local` mode** to the target, on a FeltKit branch (`extension-local-mode`, not pushed). It is saved here as [`feltkit-local-mode.patch`](feltkit-local-mode.patch), 8 files, +120/−16:

- `--local` cannot be combined with `--instance`. It declares no instance origins and no providers, and starts the host without a lock or connect screen.
- `createClient()` throws a clear error unless given a URL.
- The page relay answers `UNAVAILABLE` ("runs locally, without an instance"). The service worker opens `chrome.storage.local` to the page script so it can read preferences.
- Everything else is unchanged: page scripts on granted sites via `optional_host_permissions`, `pageAccess.allow`, stable identity across versions, validation.

I also found and fixed a **CLI bug**: `feltkit target:browser-extension --version 0.1.1` printed the SDK version instead of building, because the global `--version` check matched any value. The fix is in the same patch.

FeltKit tests:

- `test/extension-target.test.ts` passes 33/33, including 3 new `--local` tests and new `--version`/`--local` CLI assertions.
- The full SDK suite gives 1376 pass, 8 fail, 5 skipped. All 8 failures fail identically on unmodified FeltKit: agent isolation (6), a "real provider" generation test that gets HTTP 402 from the AI gateway, and platform-exec isolation. They are environmental, not caused by the patch.
- The SDK typechecks clean.

A second gap, not patched: FeltKit's manifest validator **rejects `'wasm-unsafe-eval'`** in `extension_pages` CSP, saying MV3 forbids it. MV3 allows exactly that keyword. In Chromium 158, `WebAssembly.compile` is refused in the extension page and service worker under FeltKit's CSP, and it works in the content-script isolated world. Signal does not need WASM today. A future local-model engine running in the extension page would need this changed.

Signal uses only `@feltdb/feltkit` (the `feltkit()` app definition, the CLI target, and `pageAccess` from the extension client). No other `@feltkit/*` packages are needed.

## M2: Analysis

**Design.** The engine is deterministic: phrase rules with stable ids (`shared/analysis/lexicon.ts`), extraction of specifics (numbers, code, proper nouns, links, timestamps, quotes), and near-duplicate detection per thread (normalised equality, then word-shingle Jaccard ≥ 0.7). It scores each of the eight dimensions separately.

- **Value** combines substance, specificity, evidence, originality and relevance.
- **Noise** is the strongest of manipulation, synthetic-writing signals, repetition, and "generic with nothing else".
- The **policy** (`policy.ts`) maps value, noise and confidence to Keep/Review/Filter, then to show/dim/collapse per intensity. At the default (Gentle), an unsure Filter is only dimmed.

"Synthetic writing" is one signal among eight and never filters on its own. It must coincide with low specificity and low value. A structured, specific answer is kept whoever wrote it (unit test `useful AI-style writing is kept`; tag `ai-useful` 3/3 kept).

No LLM is used. The engine contract (`AnalysisEngine` / `AnalysisSession` in `types.ts`) lets another local implementation be swapped in: a WASM model, or anything else that returns an `Assessment`.

**Evaluation protocol.** There are three labelled sets, each item labelled keep/review/filter with tags:

- `eval/dev.json`: 35 items, used for tuning.
- `eval/test.json`: 90 items. **Committed (05628d0) before the engine existed.**
- `eval/test2.json`: 30 items. **Committed (3301207) after the first test run, before I fixed its misses.**

So the "first run" numbers below are clean held-out results. The "after fixes" numbers are not: I looked at those misses and fixed their causes. The fixes were general (list numbering counted as specifics; topic restatement counted as specifics; a regex alternation order; missing agreement phrases), but the sets are no longer blind. I wrote the labels myself, so they share my judgement and blind spots.

Collapsed vs gold "filter". FP is useful (gold keep) items collapsed.

| Set | When | Intensity | Precision | Recall | FP collapsed | Useful dimmed |
|---|---|---|---|---|---|---|
| test (90) | first run, **clean** | Gentle | 100% | 83.3% | 0 | 0 |
| test2 (30) | before fixes, **clean** | Gentle | 100% | 53.3% | 0 | 0 |
| test2 (30) | before fixes, **clean** | Strict | 100% | 80.0% | 0 | 6 |
| dev (35) | after fixes | Gentle | 100% | 100% | 0 | 0 |
| test (90) | after fixes (seen) | Gentle / Balanced / Strict | 100% | 94.4 / 97.2 / 100% | 0 | 0 / 9 / 13 |
| test2 (30) | after fixes (seen) | Gentle / Strict | 100% | 93.3 / 100% | 0 | 0 / 6 |

How to read this:

- Across every run and intensity, **no useful item was collapsed**. That held on both clean runs, so it is the most trustworthy number here.
- Recall on unseen text was **53–83%** at Gentle. Phrase rules miss phrasings they have not seen. Expect real-world recall closer to the clean numbers than to the post-fix ones.
- Balanced and Strict **dim** some short, legitimate comments (one-line jokes, quick questions). They are never collapsed. Dimming them is the cost of the higher recall at those settings, which is why Gentle is the default.

Results by category, on the test set at Gentle after fixes:

- All of these were handled correctly: humour 6/6, sarcasm 2/2, short 12/12, technical 18/18, duplicates 4/4, "independent agreement in different words" 2/2, `ai-useful` 2/2.
- Non-English 5/6. Signal's rules are English. Other languages fall back to structural signals (emoji walls, repetition) with low confidence, so they are at most dimmed at Gentle.

Remaining misses: `t8-05` (Spanish bait, dimmed not collapsed), `t9-07` (warm but empty agreement), `u5-02` (a generic heat-pump overview that reads like useful advice).

Latency in Node 26: 112–130 µs per item (mean over 6,000–18,000 assessments).

Unit tests (`npm test`): 16/16 pass, covering duplicates, per-thread repetition, AI-useful kept, short and humorous text never filtered, non-English never collapsed, muted rules, user rules winning, explanation order, preference validation, corrections and muting, site pause and expiry, and export/import.

## M3: Extension, in a real browser

`tests/browser/extension.test.mjs` loads the built `dist/extension` into Chromium with `--load-extension`, grants the Reddit and YouTube host permissions (as the user would via "Allow on Reddit and YouTube"), and serves fixtures at the real origins. Every other request is aborted and recorded. **9/9 pass:**

1. **Reddit:** comments collapsed exactly match the expected set. Nested replies under a collapsed comment stay visible, and the thread is never collapsed as a whole. Comments added 1.5 s later (infinite scroll) are analysed.
2. **YouTube:** the collapsed set equals the gold filter items. Replies are kept and late-loaded comments analysed.
3. **Reveal / hide:** "Show" restores the original, and "Hide again" re-collapses it. Turning Signal off globally restores the whole page in under 1.5 s.
4. **Corrections:** "Wrongly filtered" keeps the item shown. A second correction on the same rule mutes it, and that is visible in preferences with its reason.
5. **Popup:** this renders site state, stats and the tucked-away list. Screenshot: [`evidence/popup.png`](evidence/popup.png).
6. **SPA navigation:** YouTube `yt-navigate-finish` to another video resets per-thread state and analyses the new comments.
7. **Privacy:** across Reddit and YouTube sessions, the list of requests that went anywhere other than the fixture origins is **empty**.
8. **Lifecycle / upgrade:** this builds 0.1.1 with FeltKit and loads it in the same profile. The extension ID stays `bjlejnhofpanembhamlllcplflhbadea` and preferences survive.
9. **Offline:** with `context.setOffline(true)`, analysis and collapse still work.

Manifest: `storage`, `scripting`, `activeTab`; site access only through `optional_host_permissions`; no `host_permissions`; 329 KB.

## M4: Performance

`tests/browser/bench.mjs` measures an infinite-scroll page that adds 1,534 comments in batches of 50. It reports the median of 3 runs with and without Signal ([`evidence/perf.json`](evidence/perf.json)).

| | Without Signal | With Signal |
|---|---|---|
| Long tasks (> 50 ms) | 0 | **0** |
| All comments inserted | 3051 ms | 3142 ms |
| All comments analysed | — | 3324 ms (≈ 180 ms after the last insert) |
| Mean assessment in page | — | 248 µs |
| Page JS heap | 4 MB | 11 MB |

The runtime does the following:

- debounces mutations (200 ms),
- analyses near-viewport units first (IntersectionObserver, 1200 px margin),
- works in idle-time slices of 8 ms,
- caches by item and text hash,
- leaves content untouched if an assessment takes over 300 ms.

The bench's 961 collapsed comments are an artefact of the bench reusing a small pool of texts, which triggers the duplicate signal. It is not a quality measure.

Deviation from the spec: "recent content ids" are cached **in memory per tab**, not persisted. Persisting them would mean writing every comment id I read to disk. The cache exists for speed, and re-analysing on reload costs about 0.25 ms per item, so I chose not to persist them. Corrections and kept items, which must persist, are persisted.

## M5 (partial): Unkernel feasibility

**Prototype.**

- In Chromium, `unkernel` (0.3.0-261211) booted Debian 13 aarch64 in an extension-less page in **3.16 s**. It streamed a 4.1 MiB kernel and a 74.2 MiB image from `mirror.unkernel.dev` and used an OPFS data disk.
- In Node (`experiments/unkernel/run.mjs`), I booted the same distro with **networking disabled**, piped in an official Node 22 arm64 tarball, and ran Signal's actual engine (`experiments/unkernel/workload.ts`, bundled) on the 90-item test set.
- Results are in [`evidence/unkernel.json`](evidence/unkernel.json). **Same decisions as the host: yes.**

| Measure | Direct (Node, host) | Inside Unkernel |
|---|---|---|
| Startup | — | distro fetch 1.0 s (cached) + boot 80 ms + Node provisioning 7.6 s + guest Node start 236 ms |
| Engine cold start | ~60 ms | ~2.1 s |
| Warm, per item | **106–116 µs** | **5,229–5,464 µs** (≈ 48× slower) |
| One item via `vm.exec` | — | 1.7–2.0 s |
| Memory | — | RSS 100 → 174 MB after boot, **peak 590 MB** |
| Downloads | 0 | 78 MB distro + 57 MB Node, or self-host them |

The ten questions:

1. **Communication:** host ↔ guest uses `vm.exec(cmd, args, {input})` with stdin/stdout. It works, but each call is a process launch.
2. **Executing classification:** yes. It gave identical decisions to direct execution.
3. **A quantized LLM:** not attempted. At 48× interpreter/JIT overhead on aarch64 emulation, a model that takes 1 s natively would take close to a minute. I did not see enough to justify the multi-GB download needed to measure it.
4. **Startup cost:** ≈ 9 s on first use (dominated by provisioning a runtime), ≈ 1.3 s after that with caches warm. That compares with 0 for the in-page engine.
5. **CPU and memory:** about 590 MB peak per VM and sustained CPU during boot. This is not acceptable for a background extension that runs on every page.
6. **Latency:** 5.3 ms per item warm, and seconds per call. The in-page engine runs at 0.11–0.25 ms per item.
7. **Persistence:** OPFS/IndexedDB disks work in the browser. They are not needed, because Signal's state is a small JSON document.
8. **Network need:** none at run time once images are cached, as in the Node run. However, images stream from a mirror on first use, or must be self-hosted and shipped, which costs tens of MB.
9. **Extension security model:**
   - The browser build needs JSPI (Chrome 137+) and, for SMP, cross-origin isolation. The extension page has JSPI but `crossOriginIsolated` is false.
   - WASM compilation is blocked in extension pages under FeltKit's CSP (see M1).
   - It would need an offscreen document, a CSP change, and a mirror or bundled images.
   - The licence (MIT AND GPL-2.0-only for the kernel) is fine to load but adds distribution obligations if bundled.
10. **Advantage over JS/WASM:** none for Signal. Its value would be running existing native Linux tooling unchanged. Signal's engine is JavaScript, and a future local model would run faster as plain WASM, WebGPU or ONNX Runtime Web in an offscreen document.

**Recommendation: reject for Signal now.**

- The engine contract stays open (`AnalysisEngine`), so a sandboxed engine can be added later without touching adapters, policy or UI.
- Revisit if Signal ever needs a native tool with no browser build, and if Unkernel's per-call cost drops by two orders of magnitude.
- Unkernel is not required by anything in Signal.

## Milestone 2: page reconstruction and active removal

Date: 2026-12-16. Same container and Chromium as above. Since milestone 1, live YouTube has become reachable some of
the time. Watch pages were intermittently rate-limited (HTTP 429, Google "sorry" page), and YouTube would not play
video to this browser ("Sign in to confirm you're not a bot", with or without Signal). Reddit still answers 403. I did
not work around either refusal.

### What changed

| Area | Implementation | Evidence |
|---|---|---|
| Transformation engine (`shared/transform/transformer.ts`) | One engine for all sites. **remove** (low-value units, ads) and **collapse** (a note remains) use `display:none` and reclaim the space; **dim** is for uncertain items. When a comment has replies, only its own parts are hidden. Consecutive collapsed comments share one note. Show all, undo and per-item reveal are supported. The site's nodes are never deleted. A recycled element is detected (permalink or text change) and re-judged. | Browser tests: hidden comments measure 0 px; run note restores 3 at once; recycled element re-judged; 10 unrelated mutations cause 0 new assessments |
| Eight categories (`policy.ts`, `schema.ts`) | ads, engagement bait, promotional, repetitive, duplicates, generic, AI-generated low-value, low-substance. Each can be switched on its own; low-substance is off by default. Only bait, promotional, repetitive, duplicates and AI are ever *removed* rather than collapsed, and only at high confidence. | Unit tests: categories independent; remove/collapse/dim by confidence |
| Feedback | "Right call", "Wrongly filtered", "Useful" and restores are recorded locally. A rule is muted only when wrongly-filtered marks number at least 2 and outnumber right calls. Settings lists every muted rule with its counts and can switch it back on. | Browser test (corrections) and unit tests |
| Ads in the page (adapters' `ads()`) | Found by the site's ad components and labels, never by what a post says. Nothing inside the video player is touched. On YouTube, `#player-ads` counts only when it has children, and the ads panel only when expanded. | Fixtures: 2 Reddit ads and 2 YouTube ads removed, in-player ad slot untouched, a comment naming three brands kept |
| Ads on the network (`extension/rules/`, `shared/network/rules.ts`) | EasyList and EasyPrivacy converted to declarativeNetRequest static rulesets by `npm run build:rules`: 9,292 rules covering 97,303 domains plus 7,872 path rules and 1,399 exceptions. The rest of the lists (cosmetic, regex, `$csp`/`$redirect`) is not expressible and is left out. Rules switch off with Signal; a per-site switch adds a dynamic `allowAllRequests` rule. | `testMatchOutcome`: doubleclick, adsbygoogle and GA blocked; googlevideo, youtubei and Reddit's API not. Popup test: the per-site switch restores page ads and adds the allow rule |
| Reading view (`shared/reader/`) | Mozilla Readability runs on a copy of the page, then an allowlist sanitiser. The result is shown in a shadow-root overlay labelled "reconstructed by Signal from this page, nothing added or reworded". Reddit threads get a discussion view: nested, with hidden comments folded under their reason. YouTube gets none, because cleaning in place keeps the player. On other sites, page.js is injected into that one tab on click (`activeTab`). | Fixtures: every paragraph verbatim; hostile markup (`javascript:`, `onerror`, `onclick`, iframe) neutralised; page DOM byte-identical with the view open |
| Popup | Read / Hidden / Ads counts, Show everything, Undo last, per-site ads switch, Reading view, and a list of what is hidden on the page. | `evidence/popup.png`, browser test |

Tests: 30 unit tests and 17 browser tests, all passing. The FeltKit patch now also covers network rulesets: `extension/rules/*.json` goes into `declarative_net_request`, and the validator checks rule ids, action types and Chrome's limits. FeltKit's own extension tests pass 34/34.

### Live YouTube (`docs/evidence/live/`)

The extension was loaded in Chromium against the real site. Each page was loaded with Signal on and again with it off as a baseline.

- **Comments.** On *But what is a neural network?* Signal read 120 comments (60 more arrived on scrolling) and hid 4–8 across runs. On *Learn Python – Full Course* it read 100 and hid 2. Each hidden comment is listed with its reason. Almost all are check-ins ("9 years later, am i too late?"), template-bot praise ("The editing is well made This deserves recognition.") and bare reactions. One I could not verify: "this is my first introduction to machine learning…", removed as a repeat of an earlier comment. That is right only if the thread really held a copy, and I did not keep the thread to check. On a video reached from search (lIe7c0E-s_4), 17–18 of 35–36 comments were hidden. Every one was "Nice", "Thanks", emoji or a repeat of those.
- **Following a link to another video** (in-site navigation) cleaned the new video's comments: 171–176 read, 1 hidden; 147 read, 6 hidden.
- **Turning Signal off** restored every page in 12–84 ms.
- **Network.** Each watch page had 6–9 requests blocked. The same hosts were contacted without Signal:
  - `googleads.g.doubleclick.net/pagead/id`
  - `static.doubleclick.net/instream/ad_status.js`
  - `youtube.com/api/stats/qoe` (EasyPrivacy)

  Search pages had 5 blocked. Blocking `api/stats/qoe` is a **risk to playback I could not test**: YouTube refused to play to this browser either way.
- **Ads in the page: none were served.** No in-feed, search or companion ads appeared, logged out, on watch, search or home pages. So DOM ad removal on YouTube is **verified only on fixtures**. Ad labels left visible: 0 on every page, with and without Signal. That shows only that no labelled ads were served, not that Signal would catch them.
- **Not tested live:** playback with Signal (refused by YouTube), in-player ads (none without playback), and Reddit (403).

### Live reading view (`docs/evidence/live/reader-20261216-2000.txt`)

| Page | Result |
|---|---|
| BBC News article | View opened; 30/30 blocks found word for word in the page; DOM unchanged. Requests blocked: 26 of 135 (doubleclick, googlesyndication, doubleverify, permutive, chartbeat, scorecardresearch and others) |
| Ars Technica article | 85/85 blocks verbatim, 5 images, 15 links; DOM unchanged. Requests blocked: 13 of 63 (googletagservices, IMA SDK, adsafeprotected and others) |
| Go blog post | 122/122 blocks verbatim; 1 request blocked (googletagmanager) |
| Wikipedia | Refused this browser (HTTP 429), so no view |

Readability keeps some of the page's furniture: BBC's "36 minutes ago" line, and Ars's "Help wanted" kicker. Both are verbatim from the page, so this is noise, not fabrication.

### Live held-out set

`eval/live-heldout.json` holds 120 live YouTube comments. They were labelled and committed (`2cbc42c`) **before** any tuning on live data. Engine 1.0 on that set: precision 100%, recall 21.1%.

After tuning on a separate live development set (`eval/live-dev.json`, 60 comments), engine 1.1 scored:

| Intensity | Precision | Recall | Useful comments hidden |
|---|---|---|---|
| Gentle | 71.4% | 52.6% | 0 (4 of the hidden were "review" items) |
| Balanced | 68.4% | 68.4% | 1 ("Chatgpt suggested this course to me…") |
| Strict | 60.7% | 89.5% | 1 |

**This held-out run is not fully blind.** I saw the template-bot phrasing while labelling the held-out set, and the generic-praise phrases I added afterwards overlap with it. Read 52.6% as optimistic. An unseen thread will show the true number. On the original hand-written sets there are still no false positives at any intensity.

### Performance

Measured with `tests/browser/bench.mjs`, 1,534 comments inserted by infinite scroll, median of 3 runs (`evidence/bench-m2.json`):

- 0 long tasks, against 0 without Signal.
- 228–279 µs per comment, against about 110 µs in milestone 1. The added cost is the transformer, placements and category scoring.
- Page heap 9.6–14.8 MB, against 4.1 MB without Signal.

Live YouTube measured 352–513 µs per comment, including the first-batch DOM reads.

### Ad report (as the spec asks)

| Measure | YouTube (live) | Reddit | Fixtures |
|---|---|---|---|
| Ads removed from the page | 0 (none served) | not reachable | 2 of 2 on each site |
| Ads seen but not identified | 0 visible ad labels left (none served) | — | 0 |
| Requests blocked by the network rules | 5–9 per page (doubleclick ×3–4, `api/stats/qoe` ×2) | — | — |
| False positives | none seen. On fixtures, a comment naming Synology, Dell and Proxmox is kept | — | 0 |
| Site function affected | navigation and comments work; **playback untested** | — | in-player ad slot and play button untouched |

Signal does not block every ad. It cannot touch ads inside YouTube's player. It does not apply cosmetic filters. Reddit's ad components are written from public markup, not seen live.

## What remains

1. **Live validation where this container is refused.** Run `node tests/live/acceptance.mjs reddit` and `node tests/live/acceptance.mjs youtube` on your own machine; they write a dated report to `docs/evidence/live/`. Three things are still unverified live:
   - Reddit's comment and ad selectors;
   - YouTube playback with `api/stats/qoe` blocked (if it breaks, drop that rule);
   - YouTube in-feed and search ads, which need a page that serves them.
2. **A blind live sample.** The held-out run above is contaminated. 50–100 comments from threads nobody has looked at would give an honest recall.
3. **FeltKit upstream.** Network rulesets and the `--version` fix are still a patch (`docs/feltkit-network-rules.patch`). The `'wasm-unsafe-eval'` validator gap is reported and not patched.
4. **Network rules are a subset.** 7,643 network entries (4,457 EasyList, 3,186 EasyPrivacy; cosmetic rules not counted) cannot be expressed in declarativeNetRequest and are dropped (counted in `extension/rules-sources.json`). The rulesets are a snapshot: refreshing them means running `npm run build:rules` and shipping a new version.
5. **Non-English.** The rules are English. Other languages get structural signals only, at low confidence.
6. **No local model.** None is needed for the current results. The contract allows one.
7. **Not built:** other platforms (out of scope).
8. **Sign-in in the extension is dev sign-in and password accounts only.** Provider sign-in (GitHub, Google) works in FeltKit's extension host but Signal configures no providers. Links in e-mails (verify, reset) open the web app, not the extension (FeltKit gap X6).
9. **A page reads preferences when it loads, when the popup changes them, and when the tab becomes visible again.** A page script cannot hold a live query, so a change made in another browser reaches an open, visible tab only on one of those.

## Signal as a FeltKit application

**Why.** Signal was a browser extension that used FeltKit's target in a patched `--local` mode, with its state in `chrome.storage.local`. That is not what a FeltKit app looks like. It is now the `tasks` starter (`npx feltkit create --template tasks`) with Signal merged into it, and its state lives on the application's FeltDB instance.

**What moved where.**

| Before | Now |
|---|---|
| `feltkit/app.ts`: name and roles only | roles (`member: ["signal.*"]`), accounts, a dev user, and two collections: `settings` (one per person, unique on `owner`) and `corrections` (indexed on `owner, at`) |
| `shared/settings/store.ts` on `chrome.storage.local` | `feltkit/preferences.ts` and `feltkit/corrections.ts`: 2 queries and 5 mutations, each published as a capability, each acting on the caller's own records. The rules (validation, what a correction changes, when a rule is muted) stay pure in `shared/settings/preferences.ts`, so the backend, the page and the tests use the same code |
| Page script read storage, wrote corrections with a read-modify-write | `extension/page.ts` calls `preferences.get`, `corrections.record` and `authors.allow` with FeltKit's `invoke`. A correction takes effect on the page at once and is then recorded; the instance's answer is what the page keeps |
| Popup read storage, listened to `storage.onChanged` | `src/main.tsx` is the starter's (`createClient`, `FeltKitProvider`); the popup reads with `useQueryState(api.preferences.get)` (live) and writes with `useMutation`, then tells its tab to read again and syncs the browser's network rules |
| No account | Sign in (dev user in development; e-mail and password accounts). Signed out, or the instance unreachable: the page cleans with the defaults and the popup says so |
| Extension only | The same app is also the web app on the instance (settings and feedback; no tab to clean) |

From the starter, as is: `AGENTS.md`, `CLAUDE.md`, `feltkit.scaffold.json`, `public/` (icons, `theme.js`), `src/theme.tsx` (Signal's CSS now uses the starter's `light-dark()` and `data-theme` scheme; the switch is in Settings), the `.gitignore`, and the `package.json` scripts (`dev`, `build`, `start`, `test` = `feltkit test`, `inspect`, `deploy`). Left out on purpose: the starter's `native/` app, its `shared/rules.ts` (Signal's popup has its own one-line error wording), and the `@feltdb/webllm` and `@mlc-ai/web-llm` dependencies, which Signal does not use. `tsconfig.json` is Signal's (it also covers `shared/`, `extension/`, `eval/`, `tests/`).

**The FeltKit patch shrank.** Without `--local`, the patch is network rulesets (`extension/rules/*.json` into `declarative_net_request`, with validation) and the `--version` fix: 4 files, +102/−3, in `docs/feltkit-network-rules.patch`, applied by `scripts/feltkit-patch.sh`. FeltKit typechecks and its extension-target tests pass 31/31 with it (the 3 `--local` tests went with the mode).

**Evidence.**

- `tests/preferences.test.ts` (4 tests, `createTestApp`): defaults and validated saves (an invalid intensity is refused with `INVALID_ARGUMENT`); feedback mutes a rule named twice, undo, right calls protect; each person sees only their own, and nobody signed in gets `UNAUTHORIZED`; export, reset and import round-trip.
- The browser tests now run against a real instance. The harness starts `feltkit dev` on a free port with temporary state, builds the extension with `--instance`, signs in as the dev user from the popup, and lets only that origin through. All 17 pass. They assert that pages run with the person's own preferences (`account: "signed-in"`), that every piece of feedback reached the instance, that feedback given on the page is what the instance then holds, that the session and settings survive a browser restart and an upgrade to 0.1.1, that with the network off the page still cleans with the defaults and reports `unreachable`, and that no request went anywhere but the instance.
- `npm test` (`feltkit test`): 51 of 51 pass (unit, backend and browser), in three consecutive runs. Before that, 2 of 4 runs failed 3 browser tests. One test read the summary line before its next animation frame. Its tab stayed open, and the tests after it found that tab by address, which made 2 more fail. The test now waits for the text, and tabs are closed after every test. In the page runtime, overlapping reads of the preferences now apply only the latest, and an unchanged answer leaves the page alone. `npm run typecheck` is clean. `feltkit build` verifies 7 functions, 7 capabilities and 2 collections.
- The web app was checked by hand in Chromium against `feltkit dev`. A setting changed there survives a reload. Sign-out shows the sign-in screen. The browser-only Sites card is hidden there.

**Not done.** `tests/live/acceptance.mjs` now starts an instance, builds against it, signs in, and switches Signal on and off through the instance, as the popup does. A run after the change got through start-up and sign-in, then YouTube refused this container (HTTP 429), so the live on/off path is **not verified**. `tests/live/reader.mjs` still loads the prebuilt `dist/extension`. The reading view needs no preferences, so that is unaffected; it was not re-run. The bench (`tests/browser/bench.mjs`) builds against an instance and stays signed out, so it measures cleaning with the defaults. It was not re-run either.

