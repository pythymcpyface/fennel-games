import type { PlatformAdapter, StoragePort, ClockPort, SharePort, AssetPort } from "./ports.ts";

// Web/PWA adapter. Uses localStorage for simple KV (game state + stats are small),
// Web Share API with clipboard fallback, and fetch for bundled assets (precached
// by the service worker for offline cold-start).

const webStorage: StoragePort = {
  read: (k) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  write: (k, v) => {
    try {
      localStorage.setItem(k, v);
    } catch (err) {
      // Quota/permission failure: upstream keeps writing "successfully" to
      // nothing. Surface it loudly in the console rather than losing data
      // silently (2026-12-16 review fix).
      // eslint-disable-next-line no-console
      console.error("[web-adapter] localStorage write failed", err);
    }
  },
  remove: (k) => {
    try {
      localStorage.removeItem(k);
    } catch {
      /* ignore */
    }
  },
  keys: () => {
    try {
      return Object.keys(localStorage);
    } catch {
      return [];
    }
  },
};

const webClock: ClockPort = { nowMs: () => Date.now() };

const webShare: SharePort = {
  async share(text) {
    const nav = navigator as Navigator & { share?: (d: { text: string }) => Promise<void> };
    if (typeof nav.share === "function") {
      try {
        await nav.share({ text });
        return { ok: true, method: "share" };
      } catch {
        /* fall through to clipboard */
      }
    }
    try {
      await navigator.clipboard.writeText(text);
      return { ok: true, method: "clipboard" };
    } catch {
      return { ok: false, method: "manual" };
    }
  },
};

const webAssets: AssetPort = {
  async loadText(path) {
    const res = await fetch(path);
    if (!res.ok) throw new Error(`asset load failed: ${path} (${res.status})`);
    return res.text();
  },
};

export const webAdapter: PlatformAdapter = {
  storage: webStorage,
  clock: webClock,
  share: webShare,
  assets: webAssets,
};
