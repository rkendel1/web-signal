import { reddit } from "./reddit.ts";
import type { PlatformAdapter } from "./types.ts";
import { youtube } from "./youtube.ts";

/** The supported platforms. A new one is a new adapter here; analysis and policy are unchanged. */
export const ADAPTERS: readonly PlatformAdapter[] = [reddit, youtube];

export const adapterFor = (url: URL): PlatformAdapter | undefined => ADAPTERS.find((a) => a.matches(url));

/** Every origin Signal can be allowed on. */
export const SUPPORTED_ORIGINS: readonly string[] = ADAPTERS.flatMap((a) => a.origins);
