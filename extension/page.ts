/**
 * Signal's page script: FeltKit bundles this as page.js. The extension runs it on the sites the person allowed
 * (Reddit, YouTube), where it cleans the page, and injects it into any other tab only when the person asks the popup
 * for a reading view there (activeTab), where it does nothing else.
 *
 * The page is read and cleaned here, in the page, with code that ships in the extension: page content never leaves the
 * browser. The person's preferences and feedback live on the application's instance, reached through its capabilities
 * with `invoke` (the extension's service worker makes the call as the signed-in person; this script holds no session).
 */
import { invoke } from "@feltdb/feltkit/extension";
import { extractArticle } from "../shared/reader/content.ts";
import { ReaderView } from "../shared/reader/view.ts";
import { PageRuntime, type PageStatus } from "../shared/runtime/page-runtime.ts";
import { preferenceStore } from "../shared/settings/store.ts";

interface RuntimeChrome {
  runtime: { onMessage: { addListener(l: (message: unknown, sender: unknown, respond: (reply: unknown) => void) => boolean | void): void } };
}

/** The popup's answer to "Reading view": shown, closed, or why not. */
export interface ReaderReply {
  open: boolean;
  kind?: "article" | "discussion";
  why?: string;
}

const g = globalThis as { __signalRuntime?: PageRuntime | null };
// The extension may inject this into an already-open tab and also register it for the next load: start once.
if (g.__signalRuntime === undefined) {
  const runtime = (g.__signalRuntime = PageRuntime.forLocation(preferenceStore((capability, input) => invoke(capability, input))));
  const reader = new ReaderView();
  if (runtime) void runtime.start();

  const toggleReader = (): ReaderReply => {
    if (reader.open) {
      reader.close();
      return { open: false };
    }
    if (/(^|\.)youtube\.com$/.test(location.hostname)) return { open: false, why: "On YouTube, Signal cleans the page in place, so the video and its controls keep working." };
    // On Reddit, a thread's discussion; a feed is not one thing to read. Elsewhere, the page's article.
    const content = runtime ? runtime.discussion() : extractArticle(document);
    if (!content && runtime) return { open: false, why: "Open a thread to read its discussion on its own." };
    if (!content) return { open: false, why: "Signal could not find an article or a discussion on this page to show on its own." };
    reader.show(content);
    return { open: true, kind: content.kind };
  };

  (globalThis as unknown as { chrome: RuntimeChrome }).chrome.runtime.onMessage.addListener((message, _sender, respond) => {
    const m = message as { type?: string; key?: string; on?: boolean } | null;
    if (m?.type === "signal.reader") {
      if (window.top !== window) return false; // page.js also runs in frames: only the page itself answers
      respond(toggleReader() satisfies ReaderReply);
    }
    else if (!runtime) return false;
    else if (m?.type === "signal.status") respond({ ...runtime.status(), reading: reader.open } satisfies PageStatus);
    else if (m?.type === "signal.reveal" && typeof m.key === "string") respond(runtime.reveal(m.key));
    else if (m?.type === "signal.showAll") respond(runtime.showAll(m.on === true));
    else if (m?.type === "signal.undo") respond(runtime.undo());
    else if (m?.type === "signal.preferencesChanged") void runtime.refreshPreferences();
    return false;
  });
}
