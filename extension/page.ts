/**
 * Signal's page script: FeltKit bundles this as page.js and the extension runs it only on the sites the person
 * allowed (Reddit, YouTube). Everything happens here, in the page: no network, no instance, no model download.
 */
import { PageRuntime, type PageStatus } from "../shared/runtime/page-runtime.ts";

interface RuntimeChrome {
  runtime: { onMessage: { addListener(l: (message: unknown, sender: unknown, respond: (reply: unknown) => void) => boolean | void): void } };
}

const g = globalThis as { __signalRuntime?: PageRuntime | null };
// The extension may inject this into an already-open tab and also register it for the next load: start once.
if (g.__signalRuntime === undefined) {
  const runtime = (g.__signalRuntime = PageRuntime.forLocation());
  if (runtime) {
    void runtime.start();
    (globalThis as unknown as { chrome: RuntimeChrome }).chrome.runtime.onMessage.addListener((message, _sender, respond) => {
      const m = message as { type?: string; key?: string; on?: boolean } | null;
      if (m?.type === "signal.status") respond(runtime.status() satisfies PageStatus);
      else if (m?.type === "signal.reveal" && typeof m.key === "string") respond(runtime.reveal(m.key));
      else if (m?.type === "signal.showAll") respond(runtime.showAll(m.on === true));
      else if (m?.type === "signal.undo") respond(runtime.undo());
      else return false;
      return false;
    });
  }
}
