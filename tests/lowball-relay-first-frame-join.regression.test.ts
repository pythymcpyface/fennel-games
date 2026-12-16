// Regression (2026-12-16 privacy fix, relay side): the display name must NOT
// ride in the WebSocket URL query anymore — the socket is accepted PENDING and
// the join completes on the client's first {type:"join"|"create", displayName}
// frame. These tests pin:
//   1. A join frame creates the player record (slot, host election, disambiguation)
//      and answers with "joined".
//   2. Any other first frame is rejected with EXPECTED_JOIN.
//   3. An invalid displayName is rejected with INVALID_NAME.
//   4. Capacity/phase are re-checked at join time, not just at upgrade.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
// room.ts is typed against @cloudflare/workers-types, which the app tsconfig does
// not load; import it untyped via a runtime path so vitest runs it but tsc does not
// pull the Worker globals into the web app's typecheck.
const ROOM_MODULE = "../workers/lowball-relay/src/room.ts";
type RelayCtor = new (state: unknown) => unknown;
const { LowballRelayDO } = (await import(/* @vite-ignore */ ROOM_MODULE)) as { LowballRelayDO: RelayCtor };
import type { RoomState } from "../src/games/lowball/mp-types.ts";

function makeSocket() {
  const sent: Array<Record<string, unknown>> = [];
  let attachment: Record<string, unknown> | null = null;
  let closed: { code: number; reason: string } | null = null;
  return {
    send: (m: string) => sent.push(JSON.parse(m) as Record<string, unknown>),
    close: (code: number, reason: string) => { closed = { code, reason }; },
    serializeAttachment: (v: unknown) => { attachment = v as Record<string, unknown>; },
    deserializeAttachment: () => attachment,
    get sent() { return sent; },
    get closed() { return closed; },
    get attachment() { return attachment; },
  };
}

function harness(players: RoomState["players"] = [], phase: RoomState["phase"] = "lobby") {
  const store = new Map<string, unknown>();
  const state = {
    storage: {
      get: async (k: string) => store.get(k),
      put: async (k: string, v: unknown) => { store.set(k, v); },
      delete: async (k: string) => { store.delete(k); },
      setAlarm: async () => {},
      deleteAlarm: async () => {},
    },
    getWebSockets: () => [],
  };
  const room = new LowballRelayDO(state);
  const r = room as unknown as {
    roomState: RoomState | null; loaded: boolean;
    webSocketMessage(ws: unknown, m: string): Promise<void>;
  };
  r.loaded = true;
  r.roomState = {
    roomCode: "ABC123", gameId: "lowball", players, phase,
    sweepIndex: 0, tiebreakRoundNumber: 0, tiedPlayerSlots: [], puzzleId: null, activePlayerSlot: -1,
  };
  return r;
}

function player(slotIndex: number, name: string, isHost: boolean) {
  return {
    slotIndex, displayName: name, isHost,
    sweeps: [], tiebreakSweeps: [], usedWords: new Set<string>(), isConnected: true,
  };
}

/** Accept a fresh socket in the PENDING state, exactly like fetch() does. */
function pendingSocket(r: ReturnType<typeof harness>) {
  const ws = makeSocket();
  ws.serializeAttachment({ joined: false });
  void r; // roomState is set by harness; kept for symmetry with fetch flow
  return ws;
}

describe("relay first-frame join (display name off the URL)", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-09-26T12:00:00Z")); });
  afterEach(() => vi.useRealTimers());

  it("a join frame on a pending socket creates the player and replies joined", async () => {
    const r = harness();
    const ws = pendingSocket(r);

    await r.webSocketMessage(ws, JSON.stringify({ type: "join", displayName: "  Zed  " }));

    const joined = ws.sent.find((m) => m["type"] === "joined");
    expect(joined).toBeDefined();
    expect(joined!["slotIndex"]).toBe(0);
    expect(joined!["displayName"]).toBe("Zed"); // trimmed
    expect(joined!["isHost"]).toBe(true); // first player hosts
    expect(r.roomState!.players).toHaveLength(1);
    expect(ws.attachment).toEqual({ joined: true, slotIndex: 0 });
  });

  it("a non-join first frame is rejected with EXPECTED_JOIN", async () => {
    const r = harness();
    const ws = pendingSocket(r);

    await r.webSocketMessage(ws, JSON.stringify({ type: "start" }));

    expect(ws.sent[0]?.["reason"]).toBe("EXPECTED_JOIN");
    expect(ws.closed?.reason).toBe("EXPECTED_JOIN");
    expect(r.roomState!.players).toHaveLength(0);
  });

  it("an empty or over-long displayName is rejected with INVALID_NAME", async () => {
    const r = harness();
    const ws1 = pendingSocket(r);
    await r.webSocketMessage(ws1, JSON.stringify({ type: "join", displayName: "   " }));
    expect(ws1.sent[0]?.["reason"]).toBe("INVALID_NAME");

    const ws2 = pendingSocket(r);
    await r.webSocketMessage(ws2, JSON.stringify({ type: "join", displayName: "x".repeat(21) }));
    expect(ws2.sent[0]?.["reason"]).toBe("INVALID_NAME");
    expect(r.roomState!.players).toHaveLength(0);
  });

  it("a duplicate name is disambiguated at join time", async () => {
    const r = harness([player(0, "Alice", true)]);
    const ws = pendingSocket(r);

    await r.webSocketMessage(ws, JSON.stringify({ type: "join", displayName: "Alice" }));

    const joined = ws.sent.find((m) => m["type"] === "joined");
    expect(joined!["displayName"]).toBe("Alice-2");
    expect(joined!["isHost"]).toBe(false); // live host exists
  });

  it("the room is FULL when 4 connected players already joined", async () => {
    const four = [0, 1, 2, 3].map((i) => player(i, `P${i}`, i === 0));
    const r = harness(four);
    const ws = pendingSocket(r);

    await r.webSocketMessage(ws, JSON.stringify({ type: "join", displayName: "Late" }));

    expect(ws.sent[0]?.["reason"]).toBe("ROOM_FULL");
    expect(ws.closed?.reason).toBe("ROOM_FULL");
  });

  it("joining mid-round is rejected with ROOM_IN_PROGRESS", async () => {
    const r = harness([player(0, "Alice", true)], "sweep");
    const ws = pendingSocket(r);

    await r.webSocketMessage(ws, JSON.stringify({ type: "join", displayName: "Late" }));

    expect(ws.sent[0]?.["reason"]).toBe("ROOM_IN_PROGRESS");
  });

  it("a joined socket is not treated as pending again (no re-join loop)", async () => {
    const r = harness();
    const ws = pendingSocket(r);
    await r.webSocketMessage(ws, JSON.stringify({ type: "join", displayName: "Zed" }));
    expect(ws.attachment).toEqual({ joined: true, slotIndex: 0 });

    // A second join frame on the now-joined socket must NOT create a 2nd player.
    await r.webSocketMessage(ws, JSON.stringify({ type: "join", displayName: "Zed2" }));
    expect(r.roomState!.players).toHaveLength(1);
  });
});