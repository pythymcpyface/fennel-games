// Regression tests for the 2026-12-16 review fixes:
//   H1 — hub prunes stale per-day `result:` keys instead of growing forever.
//   H2 — streak bookkeeping survives clock rollbacks / out-of-order wins and
//        per-day history arrays stay bounded.
//   H3 — loadAttempt honours schemaVersion (future/legacy saves are discarded,
//        never misread).

import { describe, expect, it } from "vitest";
import { emptyStats, isNextDay, recordPlayed, recordWon } from "../src/kit/stats.ts";
import { loadAttempt, saveAttempt, SAVE_SCHEMA_VERSION } from "../src/kit/persistence.ts";
import { Hub } from "../src/hub/hub.ts";
import type { GamePlugin, GameServices, GameInstance, DailyResult } from "../src/kit/types.ts";
import type { PlatformAdapter, StoragePort } from "../src/kit/ports.ts";

// --- streak bookkeeping (H2) -------------------------------------------------

describe("recordWon — streak under clock anomalies", () => {
  it("continues a streak on consecutive days", () => {
    let s = emptyStats();
    s = recordWon(s, "2026-09-10");
    s = recordWon(s, "2026-09-11");
    s = recordWon(s, "2026-09-12");
    expect(s.currentStreak).toBe(3);
    expect(s.maxStreak).toBe(3);
  });

  it("resets after a skipped day", () => {
    let s = recordWon(emptyStats(), "2026-09-10");
    s = recordWon(s, "2026-09-12");
    expect(s.currentStreak).toBe(1);
    expect(isNextDay("2026-09-10", "2026-09-12")).toBe(false);
  });

  it("never moves lastWonDay backwards on an out-of-order (rolled-back clock) win", () => {
    let s = recordWon(emptyStats(), "2026-09-11");
    // Clock rolls back a day; the player wins "yesterday".
    s = recordWon(s, "2026-09-10");
    expect(s.lastWonDay).toBe("2026-09-11");
  });

  it("recovers streak continuation after a rollback-then-catchup cycle", () => {
    // Won Mon; clock rolls back and the player wins Sun (out of order); clock
    // returns to Mon (already won — early return must NOT strand lastWonDay);
    // Tue win must continue the streak rather than silently resetting forever.
    let s = recordWon(emptyStats(), "2026-09-11"); // Fri
    s = recordWon(s, "2026-09-10"); // rollback win (Thu)
    s = recordWon(s, "2026-09-11"); // Mon already won — early-return path
    // Force lastWonDay behind the newest won day to prove the early-return fix:
    s = { ...s, lastWonDay: "2026-09-09", wonDays: [...s.wonDays, "2026-09-12"] };
    s = recordWon(s, "2026-09-12"); // already-won day newer than lastWonDay
    expect(s.lastWonDay).toBe("2026-09-12");
    s = recordWon(s, "2026-09-13");
    expect(s.currentStreak).toBeGreaterThan(1);
  });

  it("bounds the per-day history arrays while keeping lifetime counters", () => {
    let s = emptyStats();
    const start = Date.parse("2025-01-01T00:00:00Z");
    for (let i = 0; i < 450; i++) {
      const day = new Date(start + i * 86400000).toISOString().slice(0, 10);
      s = recordPlayed(s, day);
      s = recordWon(s, day);
    }
    expect(s.playedDays.length).toBeLessThanOrEqual(400);
    expect(s.wonDays.length).toBeLessThanOrEqual(400);
    expect(s.played).toBe(450);
    expect(s.won).toBe(450);
    // Newest days are retained (slice keeps the tail).
    expect(s.wonDays[s.wonDays.length - 1]).toBe("2026-03-26");
  });
});

// --- schema-versioned attempt persistence (H3) -------------------------------

describe("loadAttempt — schemaVersion is honoured", () => {
  const repair = (raw: unknown) => raw as { v: number };

  function fakeStorage(initial: Record<string, string> = {}): StoragePort {
    const store: Record<string, string> = { ...initial };
    return {
      read: (k) => store[k] ?? null,
      write: (k, v) => { store[k] = v; },
      remove: (k) => { delete store[k]; },
    };
  }

  it("accepts a save written with the current schema version", () => {
    const st = fakeStorage();
    saveAttempt(st, "k", { v: 42 });
    expect(loadAttempt(st, "k", repair)).toEqual({ v: 42 });
    expect(SAVE_SCHEMA_VERSION).toBe(1);
  });

  it("discards a save from a different (future/legacy) schema version", () => {
    const st = fakeStorage({
      k: JSON.stringify({ schemaVersion: SAVE_SCHEMA_VERSION + 1, state: { v: 42 } }),
    });
    expect(loadAttempt(st, "k", repair)).toBeNull();
  });

  it("discards unversioned legacy blobs rather than guessing", () => {
    const st = fakeStorage({ k: JSON.stringify({ state: { v: 42 } }) });
    expect(loadAttempt(st, "k", repair)).toBeNull();
  });
});

// --- hub result-key pruning (H1) ---------------------------------------------

function makePruneAdapter(nowIso: string, seedKeys: string[]): {
  adapter: PlatformAdapter;
  store: Map<string, string>;
} {
  const store = new Map<string, string>();
  for (const k of seedKeys) store.set(k, "{}");
  const adapter: PlatformAdapter = {
    storage: {
      read: (k) => store.get(k) ?? null,
      write: (k, v) => { store.set(k, v); },
      remove: (k) => { store.delete(k); },
      keys: () => [...store.keys()],
    },
    clock: { nowMs: () => Date.parse(nowIso) },
    share: { share: async () => ({ ok: true, method: "clipboard" as const }) },
    assets: { loadText: async () => "{}" },
  };
  return { adapter, store };
}

function makeStubPlugin(id: string): GamePlugin {
  return {
    meta: { id, name: id, tagline: "", glyph: "x", accent: "#000" },
    contentPackPath: "./none.json",
    async mount(root: HTMLElement, _services: GameServices): Promise<GameInstance> {
      root.innerHTML = "";
      const result: DailyResult = { gameId: id, dayId: "2026-09-14", played: false, solved: false };
      return { render() {}, currentResult: () => result };
    },
  };
}

describe("Hub — stale result-key pruning", () => {
  // NB: neutral game id — "lowball" would now trigger the 2026-12-16 rename
  // migration (covered by lowball-words-rename.regression.test.ts).
  it("deletes result keys older than the retention window and keeps recent ones", () => {
    const now = "2026-09-14T12:00:00Z";
    const seed = [
      "fennel-games:v1:demo:result:2026-09-14", // today — keep
      "fennel-games:v1:demo:result:2026-07-01", // ~10 weeks — keep (< 90d)
      "fennel-games:v1:demo:result:2026-01-01", // old — prune
      "fennel-games:v1:demo:stats", // not a result key — keep
      "fennel-games:v1:demo:attempt:2026-01-01", // not a result key — keep
      "other-app:key", // foreign namespace — keep
    ];
    const { adapter, store } = makePruneAdapter(now, seed);
    const root = document.createElement("div");
    document.body.innerHTML = "";
    document.body.append(root);
    window.location.hash = "";
    const hub = new Hub(adapter, [makeStubPlugin("demo")], root);
    hub.start();

    expect(store.has("fennel-games:v1:demo:result:2026-09-14")).toBe(true);
    expect(store.has("fennel-games:v1:demo:result:2026-07-01")).toBe(true);
    expect(store.has("fennel-games:v1:demo:result:2026-01-01")).toBe(false);
    expect(store.has("fennel-games:v1:demo:stats")).toBe(true);
    expect(store.has("fennel-games:v1:demo:attempt:2026-01-01")).toBe(true);
    expect(store.has("other-app:key")).toBe(true);
  });

  it("is a no-op when the storage port cannot enumerate keys", () => {
    const { adapter, store } = makePruneAdapter("2026-09-14T12:00:00Z", [
      "fennel-games:v1:demo:result:2020-01-01",
    ]);
    delete (adapter.storage as { keys?: () => string[] }).keys;
    const root = document.createElement("div");
    document.body.append(root);
    window.location.hash = "";
    const hub = new Hub(adapter, [makeStubPlugin("demo")], root);
    hub.start();
    expect(store.has("fennel-games:v1:demo:result:2020-01-01")).toBe(true);
  });
});
