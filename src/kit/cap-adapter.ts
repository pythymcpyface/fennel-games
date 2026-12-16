import type { PlatformAdapter, StoragePort, ClockPort, SharePort, AssetPort } from "./ports.ts";

// Capacitor (iOS/Android) adapter. Uses @capacitor/preferences for KV persistence
// and @capacitor/share for the native share sheet. Preferences is async, so we
// mirror to an in-memory cache hydrated at boot to keep the StoragePort synchronous
// (matching the web adapter contract). Assets are bundled in the web build (dist)
// and read via fetch against the local app scheme — no network, no remote code.

import { Preferences } from "@capacitor/preferences";
import { Share } from "@capacitor/share";

const cache = new Map<string, string>();

/**
 * Boot-time hydration: pull EVERY persisted key into the sync cache.
 *
 * Uses Preferences.keys() rather than a caller-supplied key list — the hub
 * derives storage keys dynamically (`fennel-games:v1:<game>:…`), so a
 * hand-maintained list would silently skip keys and, worse, the first fresh
 * write after boot would overwrite the persisted value (total data loss on
 * every native restart). Must be awaited in resolveAdapter before the
 * adapter is handed to the Hub.
 */
export async function hydrateCapacitorStorage(): Promise<void> {
  const { keys } = await Preferences.keys();
  for (const k of keys) {
    const { value } = await Preferences.get({ key: k });
    if (value !== null && value !== undefined) cache.set(k, value);
  }
}

const capStorage: StoragePort = {
  read: (k) => (cache.has(k) ? cache.get(k)! : null),
  write: (k, v) => {
    cache.set(k, v);
    Preferences.set({ key: k, value: v }).catch((err: unknown) => {
      // eslint-disable-next-line no-console
      console.error("[cap-adapter] Preferences.set failed", err);
    });
  },
  remove: (k) => {
    cache.delete(k);
    Preferences.remove({ key: k }).catch((err: unknown) => {
      // eslint-disable-next-line no-console
      console.error("[cap-adapter] Preferences.remove failed", err);
    });
  },
};

const capClock: ClockPort = { nowMs: () => Date.now() };

const capShare: SharePort = {
  async share(text) {
    try {
      await Share.share({ text });
      return { ok: true, method: "share" };
    } catch {
      return { ok: false, method: "manual" };
    }
  },
};

const capAssets: AssetPort = {
  async loadText(path) {
    const res = await fetch(path);
    if (!res.ok) throw new Error(`asset load failed: ${path} (${res.status})`);
    return res.text();
  },
};

export const capacitorAdapter: PlatformAdapter = {
  storage: {
    ...capStorage,
    // The cache is hydrated from ALL persisted keys at boot (see
    // hydrateCapacitorStorage), so its key set is the full stored key set.
    keys: () => [...cache.keys()],
  },
  clock: capClock,
  share: capShare,
  assets: capAssets,
};
