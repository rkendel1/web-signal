/**
 * Signal is a FeltKit application that runs entirely in the browser. It is deployed with
 * `feltkit target:browser-extension --local --surface popup`: the popup is this project's frontend (src/), and the
 * page script (extension/page.ts) does the filtering inside the pages the person allows.
 *
 * It declares no roles, data, auth or services: there is no server. Its state is the person's preferences, in the
 * extension's own storage (shared/settings).
 */
import { feltkit } from "@feltdb/feltkit";

export const app = feltkit({
  name: "signal",
  description: "Quietly tucks away repetitive, generic and engagement-bait comments on Reddit and YouTube. Free, local, no account.",
});
