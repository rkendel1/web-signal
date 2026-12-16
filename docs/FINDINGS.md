# Signal: findings and milestone report

Date: 2026-12-16. Everything below was run in a Linux cloud container with headless Chromium 158 driven by Playwright. Raw outputs are in `docs/evidence/` and `eval/results/`.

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
| FeltKit deployment | Built with FeltKit's browser-extension target, which needed a new `--local` mode (patch included, not yet upstream) |
| Upgrade keeps identity and preferences | Browser-tested (0.1.0 → 0.1.1) |
| Privacy: no requests, works offline | Browser-tested |
| Unkernel | Prototype ran; benchmarked; **recommendation: reject for now** |
| Live-site validation | **Not done** (blocked from this environment) |

## M1: Inspection and the FeltKit gap

`@feltdb/feltkit` 0.6.8 has a real `target:browser-extension` that builds an MV3 extension from a FeltKit app's frontend. It assumes the extension belongs to a **FeltKit instance**:

- Its host page top-level-awaits a connect screen.
- It stores a bearer session.
- Its page-script relay forwards capability calls to the instance.

I built the stock target with Signal's popup and loaded it in Chromium. The popup showed only "Connect this extension to your signal instance". A free, account-less, serverless extension cannot be built with it as published.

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

## What remains

1. **Live-site validation, on a real profile.** Load `dist/extension` in your own Chrome and browse Reddit (new and old) and YouTube. Confirm three things: that the selectors in `shared/adapters/reddit.ts` and `youtube.ts` find comments, that collapse targets the comment body and not the replies, and how many useful comments get dimmed. I could not do this here. Until it is done, platform support is *implemented against reconstructed markup*, not verified.
2. **A real-world labelled sample.** 50–100 live comments per platform labelled by someone other than me would give an unbiased precision and recall.
3. **FeltKit upstream.** `--local` mode and the `--version` fix are a patch, not a release. `npm install` alone builds nothing until `scripts/feltkit-local.sh` runs. The `'wasm-unsafe-eval'` validator gap is reported here and not patched.
4. **Non-English.** The rules are English. Other languages get structural signals only, at low confidence.
5. **No local model.** None is needed for the current results. The contract allows one.
6. **Not built:** X, LinkedIn and other adapters, as the spec required.
