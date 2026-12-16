// Regression (2026-12-16 review fix): the hub must call GameInstance.unmount()
// when a game is torn down — navigating game→game and game→hub.
//
// BUG: GameInstance had no teardown contract. A Lowball multiplayer session's
// WebSocket stayed open after the player navigated away, leaving a ghost player
// occupying a relay roster slot (rooms hold 4 — one ghost can lock a room),
// plus intervals painting a detached DOM.
//
// FIX: optional unmount?() on GameInstance; Hub.showHub() and Hub.openGame()
// call it on the outgoing instance before replacing the view.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Hub } from "../src/hub/hub.ts";
import type { GamePlugin, GameServices, GameInstance, DailyResult } from "../src/kit/types.ts";
import type { PlatformAdapter } from "../src/kit/ports.ts";

function makeAdapter(): PlatformAdapter {
  const store: Record<string, string> = {};
  return {
    storage: {
      read: (k) => store[k] ?? null,
      write: (k, v) => { store[k] = v; },
      remove: (k) => { delete store[k]; },
    },
    clock: { nowMs: () => new Date("2026-09-14T00:00:00Z").getTime() },
    share: { share: async () => ({ ok: true, method: "clipboard" as const }) },
    assets: { loadText: async () => "{}" },
  };
}

/** Stub plugin whose mounted instances count unmount() calls per game id. */
function makeSpyPlugin(id: string, calls: Record<string, number>): GamePlugin {
  return {
    meta: { id, name: id, tagline: "", glyph: "x", accent: "#000" },
    contentPackPath: "./none.json",
    async mount(root: HTMLElement, _services: GameServices): Promise<GameInstance> {
      root.innerHTML = "";
      const bar = document.createElement("div");
      bar.className = "game-bar";
      root.append(bar);
      const result: DailyResult = { gameId: id, dayId: "2026-09-14", played: false, solved: false };
      return {
        render() {},
        currentResult: () => result,
        unmount() { calls[id] = (calls[id] ?? 0) + 1; },
      };
    },
  };
}

/** Navigate via hashchange and let the async openGame() settle. */
async function nav(hash: string): Promise<void> {
  window.location.hash = hash;
  window.dispatchEvent(new Event("hashchange"));
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("Hub — game teardown calls unmount (regression)", () => {
  let root: HTMLElement;
  let hub: Hub;
  const calls: Record<string, number> = {};

  beforeEach(() => {
    for (const k of Object.keys(calls)) delete calls[k];
    root = document.createElement("div");
    document.body.innerHTML = "";
    document.body.append(root);
    window.location.hash = "";
    hub = new Hub(makeAdapter(), [makeSpyPlugin("game-a", calls), makeSpyPlugin("game-b", calls)], root);
    hub.start();
  });

  afterEach(() => {
    hub.stop();
  });

  it("TEST-001: navigating game→game unmounts the outgoing instance", async () => {
    await nav("#/game/game-a");
    expect(calls["game-a"]).toBeUndefined(); // still mounted

    await nav("#/game/game-b");
    expect(calls["game-a"]).toBe(1);
    expect(calls["game-b"]).toBeUndefined();
  });

  it("TEST-002: navigating game→hub unmounts the instance", async () => {
    await nav("#/game/game-a");
    await nav("#/");
    expect(calls["game-a"]).toBe(1);
  });

  it("TEST-003: each mounted instance is unmounted exactly once (A→B→A→hub)", async () => {
    await nav("#/game/game-a");
    await nav("#/game/game-b");
    await nav("#/game/game-a"); // a SECOND instance of game-a
    await nav("#/");
    expect(calls["game-a"]).toBe(2); // both A instances torn down
    expect(calls["game-b"]).toBe(1);
  });

  it("TEST-004: plugins without an unmount hook do not break navigation", async () => {
    // makeStub-style instance with no unmount() at all
    const barePlugin: GamePlugin = {
      meta: { id: "bare", name: "Bare", tagline: "", glyph: "x", accent: "#000" },
      contentPackPath: "./none.json",
      async mount(r: HTMLElement): Promise<GameInstance> {
        r.innerHTML = "<div class='game-bar'></div>";
        return { render() {}, currentResult: () => ({ gameId: "bare", dayId: "2026-09-14", played: false, solved: false }) };
      },
    };
    const bareRoot = document.createElement("div");
    document.body.innerHTML = "";
    document.body.append(bareRoot);
    const bareHub = new Hub(makeAdapter(), [barePlugin], bareRoot);
    bareHub.start();
    await nav("#/game/bare");
    expect(bareRoot.querySelector(".game-bar")).not.toBeNull();
    await nav("#/"); // must not throw on the missing hook
    expect(bareRoot.querySelector(".game-bar")).toBeNull();
    bareHub.stop();
  });
});
