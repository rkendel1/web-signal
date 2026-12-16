/** The popup's view of the browser: the active tab, its page script, and site access. */
import { pageAccess } from "@feltdb/feltkit/extension";
import { adapterFor, SUPPORTED_ORIGINS } from "../shared/adapters/index.ts";
import type { PageStatus } from "../shared/runtime/page-runtime.ts";
import type { ReaderReply } from "../extension/page.ts";

interface TabsChrome {
  tabs: {
    query(q: { active: boolean; lastFocusedWindow: boolean }): Promise<Array<{ id?: number; url?: string }>>;
    sendMessage(tabId: number, message: unknown): Promise<unknown>;
    reload(tabId: number): Promise<void>;
  };
  scripting: { executeScript(x: { target: { tabId: number }; files: string[] }): Promise<unknown> };
}
const chrome = (): TabsChrome => (globalThis as unknown as { chrome: TabsChrome }).chrome;

export interface ActiveTab {
  id: number;
  url: URL;
  /** "Reddit", "YouTube", or null for a site Signal does not support. */
  platform: string | null;
}

export async function activeTab(): Promise<ActiveTab | null> {
  // The window the person was last in: the toolbar popup's own window, and the right one if the popup is opened as a window.
  const [tab] = await chrome().tabs.query({ active: true, lastFocusedWindow: true });
  if (tab?.id === undefined || !tab.url || !/^https?:/.test(tab.url)) return null;
  const url = new URL(tab.url);
  return { id: tab.id, url, platform: adapterFor(url)?.label ?? null };
}

/** The page script's status in this tab, or null when it is not running there. */
export async function pageStatus(tab: ActiveTab): Promise<PageStatus | null> {
  try {
    return ((await chrome().tabs.sendMessage(tab.id, { type: "signal.status" })) as PageStatus | undefined) ?? null;
  } catch {
    return null;
  }
}

export async function revealInPage(tab: ActiveTab, key: string): Promise<void> {
  await chrome().tabs.sendMessage(tab.id, { type: "signal.reveal", key }).catch(() => undefined);
}

export async function showAllInPage(tab: ActiveTab, on: boolean): Promise<void> {
  await chrome().tabs.sendMessage(tab.id, { type: "signal.showAll", on }).catch(() => undefined);
}

export async function undoInPage(tab: ActiveTab): Promise<void> {
  await chrome().tabs.sendMessage(tab.id, { type: "signal.undo" }).catch(() => undefined);
}

/**
 * Opens or closes the reading view in the tab. Where Signal's page script is not running (any site but Reddit and
 * YouTube), it is injected into this one tab now: the browser allows that because the person clicked in the popup
 * (activeTab), and it gives no lasting access to the site.
 */
export async function toggleReader(tab: ActiveTab): Promise<ReaderReply> {
  const send = async () => (await chrome().tabs.sendMessage(tab.id, { type: "signal.reader" })) as ReaderReply | undefined;
  try {
    const r = await send();
    if (r) return r;
  } catch {
    // no page script in this tab yet
  }
  try {
    await chrome().scripting.executeScript({ target: { tabId: tab.id }, files: ["page.js"] });
    return (await send()) ?? { open: false, why: "The page did not answer." };
  } catch {
    return { open: false, why: "The browser does not let extensions read this page." };
  }
}

export const reloadTab = (tab: ActiveTab): Promise<void> => chrome().tabs.reload(tab.id);

/** Whether the person has allowed Signal on every supported site. */
export async function allowedOrigins(): Promise<string[]> {
  return pageAccess.list();
}

export async function hasAccess(url: URL): Promise<boolean> {
  const sites = await pageAccess.list();
  return sites.includes(`${url.protocol}//${url.host}/*`);
}

/** Asks the browser (it shows its own prompt) for Reddit and YouTube only. Must run from a click. */
export const allowSupportedSites = (): Promise<boolean> => pageAccess.allow(SUPPORTED_ORIGINS);
export const removeSiteAccess = (patterns: string[]): Promise<boolean> => pageAccess.remove(patterns);
