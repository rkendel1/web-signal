/**
 * Preferences in the extension's own storage (chrome.storage.local): on this device, isolated from every website,
 * never synced. The popup and the page script both read and write here; a change in one reaches the other through
 * storage.onChanged.
 */
import { normalizePreferences } from "./preferences.ts";
import type { Preferences } from "./schema.ts";

export const PREFERENCES_KEY = "signal.preferences";

interface StorageArea {
  get(keys: string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string[]): Promise<void>;
}
interface StorageChrome {
  storage: { local: StorageArea; onChanged: { addListener(l: (changes: Record<string, { newValue?: unknown }>, area: string) => void): void } };
}

const chromeApi = (): StorageChrome => {
  const c = (globalThis as { chrome?: StorageChrome }).chrome;
  if (!c?.storage?.local) throw new Error("Signal's storage is only available inside the extension.");
  return c;
};

export async function loadPreferences(): Promise<Preferences> {
  const stored = await chromeApi().storage.local.get([PREFERENCES_KEY]);
  return normalizePreferences(stored[PREFERENCES_KEY]);
}

export async function savePreferences(prefs: Preferences): Promise<void> {
  await chromeApi().storage.local.set({ [PREFERENCES_KEY]: normalizePreferences(prefs) });
}

/** Read, change, write. The change function gets the freshest stored copy. */
export async function updatePreferences(change: (prefs: Preferences) => Preferences): Promise<Preferences> {
  const next = normalizePreferences(change(await loadPreferences()));
  await savePreferences(next);
  return next;
}

export async function resetPreferences(): Promise<void> {
  await chromeApi().storage.local.remove([PREFERENCES_KEY]);
}

export function onPreferencesChanged(listener: (prefs: Preferences) => void): void {
  chromeApi().storage.onChanged.addListener((changes, area) => {
    if (area === "local" && PREFERENCES_KEY in changes) listener(normalizePreferences(changes[PREFERENCES_KEY]!.newValue));
  });
}
