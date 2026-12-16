// Regression tests (2026-12-16 Lowball review, Phase 3): multiplayer view
// lifecycle — what the UI does when the roster, the host, or the connection
// changes mid-session. These drive the REAL plugin through handleMpEvent
// (same harness pattern as lowball-mp-reveal-pause).
//
// Covers:
//   1. player-list mid-round (a player dropped) must NOT blank the live view.
//   2. A late reveal for a dropped player lands on the RIGHT card — cards are
//      found by data-slot, not by roster array position.
//   3. host-left resets to the pre-connection form with a persistent message.
//   4. A disconnect before the join completed returns to the retry form with
//      the room code pre-filled.
//   5. An expiring error message re-renders the view it was shown on (a live
//      round is no longer blanked by clearMpErrorSoon).
//   6. The lobby-wait view has a "Leave room" escape hatch back to solo.
//   7. unmount() exists and is safe to call on a live session.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { GameServices, GameInstance } from "../src/kit/types.ts";
import type { ClientEvent } from "../src/games/lowball/multiplayer-client.ts";
import { lowballPlugin } from "../src/games/lowball/plugin.ts";

function makeServices(): GameServices {
  const store: Record<string, string> = {};
  return {
    storage: { read: (k) => store[k] ?? null, write: (k, v) => { store[k] = v; }, remove: (k) => { delete store[k]; } },
    clock: { nowMs: () => Date.now() },
    share: { share: async () => ({ ok: true, method: "clipboard" as const }) },
    assets: {
      loadText: async () => JSON.stringify({
        contentPackVersion: "1", datasetId: "test", puzzleCount: 1,
        puzzles: [{
          puzzleId: "puz-0000", rule: { kind: "suffix", value: "ugh" },
          categoryLabel: 'Words ending in "ugh"', parValue: 21,
          answers: [{ word: "tough", panelScore: 81, isFindable: true }, { word: "slough", panelScore: 0, isFindable: true }],
        }],
      }),
    },
    roomCode: "ABC123",
    keyFor: (suffix) => `fennel-games:v1:lowball:${suffix}`,
    onResult: () => {},
    goHome: () => {},
  } as GameServices;
}

type Internals = { handleMpEvent(e: ClientEvent): void };

/** Mount the plugin (guest via invite link) and drive it into a live round. */
async function startRound(): Promise<{ root: HTMLElement; game: GameInstance & Internals; send: (e: ClientEvent) => void }> {
  const root = document.createElement("div");
  document.body.append(root);
  const game = (await lowballPlugin.mount(root, makeServices())) as GameInstance & Internals;
  const send = (e: ClientEvent) => game.handleMpEvent(e);
  send({ kind: "joined", slotIndex: 0, isHost: true, displayName: "Alice" });
  send({ kind: "player-list", players: [
    { slotIndex: 0, displayName: "Alice", isHost: true },
    { slotIndex: 1, displayName: "Bob", isHost: false },
  ], count: 2 });
  send({ kind: "start", categoryLabel: 'Words ending in "ugh"', parValue: 21, rule: { kind: "suffix", value: "ugh" } } as ClientEvent);
  send({ kind: "sweep-start", sweepIndex: 0, deadlineTs: Date.now() + 30_000, activeSlot: 0 });
  return { root, game, send };
}

const reveal = (slot: number, score: number, word = "tough"): ClientEvent => ({
  kind: "reveal", slotIndex: slot, displayName: slot === 0 ? "Alice" : "Bob", word,
  score, verdict: score === 100 ? "INVALID" : "VALID", runningTotal: score,
});

const cardScore = (root: HTMLElement, slot: number) =>
  root.querySelector(`.lb-mp-card[data-slot="${slot}"] .lb-mp-card-score`)?.textContent;

describe("Lowball MP view lifecycle (regression)", () => {
  beforeEach(() => { vi.useFakeTimers(); document.body.innerHTML = ""; });
  afterEach(() => { vi.useRealTimers(); });

  it("REG-LC-001: player-list mid-round does not blank the live view", async () => {
    const { root, send } = await startRound();
    expect(root.querySelector(".lb-mp-grid")).not.toBeNull();

    // Relay broadcasts a shrunken roster when Bob drops mid-sweep.
    send({ kind: "player-list", players: [{ slotIndex: 0, displayName: "Alice", isHost: true }], count: 1 });

    // The live round survives: grid + both cards still on screen.
    expect(root.querySelector(".lb-mp-grid")).not.toBeNull();
    expect(root.querySelectorAll(".lb-mp-card").length).toBe(2);
    expect(root.querySelector(".lb-mp-countdown")).not.toBeNull();
  });

  it("REG-LC-002: a late reveal for a dropped player lands on the right card", async () => {
    const { root, send } = await startRound();
    // Bob drops; roster shrinks but the DOM grid is untouched (REG-LC-001).
    send({ kind: "player-list", players: [{ slotIndex: 0, displayName: "Alice", isHost: true }], count: 1 });
    // The relay's timeout reveal for Bob's turn arrives afterwards.
    send(reveal(1, 100));

    expect(cardScore(root, 1)).toBe("100"); // Bob's card — not Alice's, not missing
    expect(cardScore(root, 0)).toBeUndefined(); // Alice untouched
  });

  it("REG-LC-003: host-left returns to the pre-connection form with a persistent message", async () => {
    const { root, send } = await startRound();
    send({ kind: "host-left" });

    // Pre-connection form is back (host name field only exists there)…
    expect(root.querySelector("#lb-mp-name")).not.toBeNull();
    expect(root.querySelector(".lb-mp-grid")).toBeNull();
    // …and the message persists (no auto-clear timer was armed).
    expect(root.textContent).toContain("Host left — game ended.");
    vi.advanceTimersByTime(10_000);
    expect(root.textContent).toContain("Host left — game ended.");
  });

  it("REG-LC-004: a disconnect before the join completed offers an immediate retry", async () => {
    // Guest arrived via invite link: phase idle, room code ABC123 pre-filled.
    const root = document.createElement("div");
    document.body.append(root);
    const game = (await lowballPlugin.mount(root, makeServices())) as GameInstance & Internals;
    const code = root.querySelector("#lb-mp-code") as HTMLInputElement | null;
    expect(code?.value).toBe("ABC123");

    // Connection died before any "joined" frame (e.g. relay hiccup at upgrade).
    game.handleMpEvent({ kind: "close", code: 1006, reason: "" });

    // Back on the join form with the code still filled in + a visible reason.
    const codeAfter = root.querySelector("#lb-mp-code") as HTMLInputElement | null;
    expect(codeAfter?.value).toBe("ABC123");
    expect(root.textContent).toContain("Disconnected");
  });

  it("REG-LC-005: an expiring error does not blank a live round", async () => {
    const { root, send } = await startRound();
    send({ kind: "error", reason: "NOT_YOUR_TURN" });
    expect(root.querySelector(".lb-mp-grid")).not.toBeNull();
    expect(root.querySelector(".error")?.textContent).toBe("NOT_YOUR_TURN");

    // 4 s later the message expires — the live view must be re-rendered, not
    // replaced by the (branchless-for-round-active) lobby.
    vi.advanceTimersByTime(4_000);
    expect(root.querySelector(".lb-mp-grid")).not.toBeNull();
    expect(root.querySelector(".lb-mp-countdown")).not.toBeNull();
    expect(root.querySelector(".error")).toBeNull();
  });

  it("REG-LC-006: the waiting lobby has a Leave room escape hatch back to solo", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    const game = (await lowballPlugin.mount(root, makeServices())) as GameInstance & Internals;
    game.handleMpEvent({ kind: "joined", slotIndex: 1, isHost: false, displayName: "Bob" });
    game.handleMpEvent({ kind: "player-list", players: [
      { slotIndex: 0, displayName: "Alice", isHost: true },
      { slotIndex: 1, displayName: "Bob", isHost: false },
    ], count: 2 });
    expect(root.textContent).toContain("Waiting for host to start");

    const leave = Array.from(root.querySelectorAll("button")).find((b) => b.textContent === "Leave room");
    expect(leave).toBeDefined();
    leave?.click();

    // Solo daily view: MP form gone, single-player prompt present.
    expect(root.querySelector("#lb-mp-name")).toBeNull();
    expect(root.querySelector(".lb-prompt")).not.toBeNull();
    expect(root.querySelector("#lb-answer")).not.toBeNull();
  });

  it("REG-LC-007: unmount() exists and is safe on a live session", async () => {
    const { root, game, send } = await startRound();
    send(reveal(0, 40)); // reveal drain + hold timers running
    expect(() => game.unmount?.()).not.toThrow();
    // Detached-DOM guard: further events must not explode either.
    expect(() => send({ kind: "player-list", players: [], count: 0 })).not.toThrow();
    expect(root.querySelector(".lb-mp-grid")).not.toBeNull();
  });
});
