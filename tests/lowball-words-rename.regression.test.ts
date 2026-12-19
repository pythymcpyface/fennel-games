// Regression (2026-12-16 rename): game id "lowball" → "lowball-words",
// display name "Lowball" → "Lowball Words" → "Lowball: Words" (2026-12-19
// display-only refinement, matching "Lowball: Countries"). The Countries
// variant is deliberately UNCHANGED (id "lowball-countries",
// name "Lowball: Countries").
//
// The rename must not orphan local data or break old links:
//  - Hub migrates fennel-games:v1:lowball:* keys to :lowball-words:* (once,
//    never clobbering an existing destination; lowball-countries untouched).
//  - Hub routes old "#/game/lowball" invite links to the renamed plugin.
//  - The relay canonicalises "lowball-words" to the wire id "lowball" so old
//    and new clients share one room pool and never trip GAME_VARIANT_MISMATCH.

import { describe, it, expect, afterEach } from "vitest";
import { Hub } from "../src/hub/hub.ts";
import { lowballPlugin, lowballCountriesPlugin } from "../src/games/lowball/plugin.ts";
import { canonicalGameId } from "../workers/lowball-relay/src/room-logic.ts";
import type { GamePlugin, GameServices, GameInstance, DailyResult } from "../src/kit/types.ts";
import type { PlatformAdapter } from "../src/kit/ports.ts";

function makeAdapter(seed: Record<string, string> = {}): {
  adapter: PlatformAdapter;
  store: Record<string, string>;
} {
  const store: Record<string, string> = { ...seed };
  const adapter: PlatformAdapter = {
    storage: {
      read: (k) => store[k] ?? null,
      write: (k, v) => { store[k] = v; },
      remove: (k) => { delete store[k]; },
      keys: () => Object.keys(store),
    },
    clock: { nowMs: () => new Date("2026-09-14T00:00:00Z").getTime() },
    share: { share: async () => ({ ok: true, method: "clipboard" as const }) },
    assets: { loadText: async () => "{}" },
  };
  return { adapter, store };
}

/** Stub plugin that paints its id into the root so routing is observable. */
function makeSpyPlugin(id: string): GamePlugin {
  return {
    meta: { id, name: id, tagline: "", glyph: "x", accent: "#000" },
    contentPackPath: "./none.json",
    async mount(root: HTMLElement, _services: GameServices): Promise<GameInstance> {
      root.innerHTML = "";
      const bar = document.createElement("div");
      bar.className = "game-bar";
      bar.setAttribute("data-game", id);
      root.append(bar);
      const result: DailyResult = { gameId: id, dayId: "2026-09-14", played: false, solved: false };
      return { render() {}, currentResult: () => result };
    },
  };
}

async function nav(hash: string): Promise<void> {
  window.location.hash = hash;
  window.dispatchEvent(new Event("hashchange"));
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("rename: Lowball → Lowball: Words (id lowball → lowball-words)", () => {
  let hub: Hub | null = null;

  afterEach(() => {
    hub?.stop();
    hub = null;
    window.location.hash = "";
    document.body.innerHTML = "";
  });

  it("TEST-001: plugin metas — words renamed, countries untouched", () => {
    expect(lowballPlugin.meta.id).toBe("lowball-words");
    expect(lowballPlugin.meta.name).toBe("Lowball: Words");
    expect(lowballPlugin.contentPackPath).toBe("./lowball-words.json");
    // Countries variant keeps its identity exactly (user decision 2026-12-16).
    expect(lowballCountriesPlugin.meta.id).toBe("lowball-countries");
    expect(lowballCountriesPlugin.meta.name).toBe("Lowball: Countries");
    expect(lowballCountriesPlugin.contentPackPath).toBe("./lowball-countries.json");
  });

  it("TEST-002: relay canonicalises the alias; wire pool stays two-valued", () => {
    expect(canonicalGameId("lowball-words")).toBe("lowball");
    expect(canonicalGameId("lowball")).toBe("lowball");
    expect(canonicalGameId("lowball-countries")).toBe("lowball-countries");
    // Unknown/missing ids keep the historical default.
    expect(canonicalGameId(null)).toBe("lowball");
    expect(canonicalGameId(undefined)).toBe("lowball");
    expect(canonicalGameId("bogus")).toBe("lowball");
  });

  it("TEST-003: hub.start() migrates legacy lowball keys, spares countries", () => {
    const { adapter, store } = makeAdapter({
      "fennel-games:v1:lowball:stats": '{"streak":3}',
      "fennel-games:v1:lowball:result:2026-09-13": '{"played":true}',
      "fennel-games:v1:lowball-countries:stats": '{"streak":7}',
      "fennel-games:v1:other-game:stats": '{"streak":1}',
    });
    hub = new Hub(adapter, [makeSpyPlugin("lowball-words")], document.createElement("div"));
    hub.start();

    expect(store["fennel-games:v1:lowball-words:stats"]).toBe('{"streak":3}');
    expect(store["fennel-games:v1:lowball-words:result:2026-09-13"]).toBe('{"played":true}');
    expect(store["fennel-games:v1:lowball:stats"]).toBeUndefined();
    // Countries and unrelated namespaces are untouched.
    expect(store["fennel-games:v1:lowball-countries:stats"]).toBe('{"streak":7}');
    expect(store["fennel-games:v1:other-game:stats"]).toBe('{"streak":1}');
  });

  it("TEST-004: migration never clobbers an existing new-id key", () => {
    const { adapter, store } = makeAdapter({
      "fennel-games:v1:lowball:stats": '{"streak":3}',
      "fennel-games:v1:lowball-words:stats": '{"streak":99}',
    });
    hub = new Hub(adapter, [makeSpyPlugin("lowball-words")], document.createElement("div"));
    hub.start();

    expect(store["fennel-games:v1:lowball-words:stats"]).toBe('{"streak":99}');
    expect(store["fennel-games:v1:lowball:stats"]).toBeUndefined();
  });

  it("TEST-005: migration is idempotent — a second start() is a no-op", () => {
    const { adapter, store } = makeAdapter({
      "fennel-games:v1:lowball:stats": '{"streak":3}',
    });
    hub = new Hub(adapter, [makeSpyPlugin("lowball-words")], document.createElement("div"));
    hub.start();
    hub.start(); // e.g. re-init after stop()

    expect(store["fennel-games:v1:lowball-words:stats"]).toBe('{"streak":3}');
    expect(Object.keys(store).filter((k) => k.startsWith("fennel-games:v1:lowball:"))).toHaveLength(0);
  });

  it("TEST-006: old #/game/lowball links route to the renamed plugin", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    hub = new Hub(makeAdapter().adapter, [makeSpyPlugin("lowball-words")], root);
    hub.start();

    await nav("#/game/lowball");
    expect(root.querySelector("[data-game]")?.getAttribute("data-game")).toBe("lowball-words");
  });

  it("TEST-007: old invite links keep the ?room= code (multiplayer entry preserved)", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    let seenRoomCode: string | undefined;
    const spy: GamePlugin = {
      meta: { id: "lowball-words", name: "Lowball: Words", tagline: "", glyph: "x", accent: "#000" },
      contentPackPath: "./none.json",
      async mount(r: HTMLElement, services: GameServices): Promise<GameInstance> {
        seenRoomCode = services.roomCode;
        r.innerHTML = "<div class='game-bar' data-game='lowball-words'></div>";
        return { render() {}, currentResult: () => ({ gameId: "lowball-words", dayId: "2026-09-14", played: false, solved: false }) };
      },
    };
    hub = new Hub(makeAdapter().adapter, [spy], root);
    hub.start();

    await nav("#/game/lowball?room=ABC123");
    expect(seenRoomCode).toBe("ABC123");
  });
});