// Lowball multiplayer client — the ONLY file in the Lowball game that
// touches WebSocket APIs (REQ-042). All other modules (engine.ts, types.ts,
// share.ts, content-build.ts) remain network-free (REQ-060).
//
// This module owns:
// - WebSocket URL construction (REQ-038)
// - Room code normalization (REQ-046)
// - Client-side display name validation (REQ-004, REQ-062)
// - Message serialization / deserialization
// - WebSocket lifecycle (open, message, error, close)
// - Emitting typed ClientEvents to the plugin so plugin.ts stays WebSocket-free

import type { ServerMessage, ClientMessage } from "./mp-types.ts";
import type { CategoryRule } from "./types.ts";

// Re-export wire types the plugin and share module need.
export type { ServerMessage, ClientMessage };

/** The leaderboard entry shape surfaced to the UI and share module. */
export interface MpLeaderboardEntry {
  slotIndex: number;
  displayName: string;
  roundTotal: number;
  rank: number;
  isJointWinner: boolean;
}

// ---------------------------------------------------------------------------
// REQ-038: Invite link / WebSocket URL construction
// ---------------------------------------------------------------------------

/** Construct the WebSocket URL for a room: wss://<base>/room/<code> */
export function buildWsUrl(relayBase: string, roomCode: string): string {
  const base = relayBase.endsWith("/") ? relayBase.slice(0, -1) : relayBase;
  return `${base}/room/${roomCode}`;
}

/**
 * Convert a wss:// or ws:// relay base URL to its https:// / http:// equivalent
 * for plain HTTP REST calls (e.g. POST /create).
 * The VITE_RELAY_URL env var is intentionally set as wss:// so the WS path works
 * without any extra config — this helper makes the HTTP path work too.
 */
export function buildHttpUrl(relayBase: string, path: string): string {
  const base = relayBase.endsWith("/") ? relayBase.slice(0, -1) : relayBase;
  const httpBase = base.replace(/^wss:\/\//, "https://").replace(/^ws:\/\//, "http://");
  return `${httpBase}${path}`;
}

// ---------------------------------------------------------------------------
// REQ-046: Room code normalization (client-side, before WS open)
// ---------------------------------------------------------------------------

/** Trim and uppercase a manually-entered room code. */
export function normalizeRoomCode(raw: string): string {
  return raw.trim().toUpperCase();
}

// ---------------------------------------------------------------------------
// REQ-004 + REQ-062: Client-side display name validation
// ---------------------------------------------------------------------------

export interface ValidationResult {
  valid: boolean;
  error?: string;
  trimmed?: string;
}

export function validateDisplayName(raw: string): ValidationResult {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { valid: false, error: "Display name cannot be empty." };
  }
  if (trimmed.length > 20) {
    return { valid: false, error: "Display name must be 20 characters or fewer." };
  }
  return { valid: true, trimmed };
}

// ---------------------------------------------------------------------------
// Message serialization helpers (pure JSON, no WS instance needed for tests)
// ---------------------------------------------------------------------------

/** Serialize a ClientMessage to a JSON string for sending over WS. */
export function serializeClientMessage(msg: ClientMessage): string {
  return JSON.stringify(msg);
}

/** Parse a raw WS message string into a ServerMessage. Returns null on malformed input. */
export function parseServerMessage(raw: string): ServerMessage | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isWireRecord(parsed)) return null;
    const type = parsed["type"];
    if (typeof type !== "string") return null;
    // Deep shape validation (2026-12-16): dispatch dereferences nested fields
    // (e.g. msg.reveal.slotIndex), so a frame with a valid `type` but a missing
    // payload used to throw inside the WebSocket listener. Validate the fields
    // each type actually uses; drop malformed frames instead.
    if (!hasValidServerShape(type, parsed)) return null;
    return parsed as ServerMessage;
  } catch {
    return null;
  }
}

// --- wire shape helpers ------------------------------------------------------
type WireRecord = Record<string, unknown>;
const isWireRecord = (v: unknown): v is WireRecord =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string";
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const isNumArray = (v: unknown): v is number[] => Array.isArray(v) && v.every(isNum);

const playerInfoOk = (v: unknown): boolean =>
  isWireRecord(v) && isNum(v["slotIndex"]) && isStr(v["displayName"]) && isBool(v["isHost"]);

function hasValidServerShape(type: string, m: WireRecord): boolean {
  switch (type) {
    case "joined":
      return isNum(m["slotIndex"]) && isStr(m["displayName"]) && isBool(m["isHost"])
        && Array.isArray(m["players"]) && m["players"].every(playerInfoOk);
    case "player-list":
      return Array.isArray(m["players"]) && m["players"].every(playerInfoOk)
        && isNum(m["roomPlayerCount"]);
    case "start":
      return isStr(m["puzzleId"]) && isStr(m["categoryLabel"]) && isNum(m["parValue"])
        && isWireRecord(m["rule"]);
    case "sweep-start":
      return isNum(m["sweepIndex"]) && isNum(m["sweepDeadlineTimestamp"]) && isNum(m["activeSlot"]);
    case "between-sweeps":
      return isNum(m["nextSweepIndex"]) && isNum(m["deadlineTimestamp"]) && isBool(m["canAdvance"]);
    case "tiebreak-start":
      return isNum(m["tiebreakRoundNumber"]) && isNumArray(m["tiedSlots"])
        && isNum(m["sweepDeadlineTimestamp"]) && isNum(m["activeSlot"]);
    case "reveal": {
      const r = m["reveal"];
      return isWireRecord(r) && isNum(r["slotIndex"]) && isStr(r["displayName"])
        && (r["submittedWord"] === null || isStr(r["submittedWord"]))
        && isNum(r["panelScore"]) && isStr(r["verdict"]) && isNum(r["runningTotal"]);
    }
    case "leaderboard":
      return Array.isArray(m["board"]) && m["board"].every(
        (e) => isWireRecord(e) && isNum(e["slotIndex"]) && isStr(e["displayName"])
          && isNum(e["roundTotal"]) && isNum(e["rank"]) && isBool(e["isJointWinner"]),
      );
    case "host-left":
      return true;
    case "error":
      return isStr(m["reason"]);
    default:
      // Unknown type — tolerate forward-compatible additions; dispatch's
      // default branch ignores them.
      return true;
  }
}

// ---------------------------------------------------------------------------
// WebSocket lifecycle — MultiplayerClient class
// ---------------------------------------------------------------------------

/** Typed events emitted to the plugin. */
export type ClientEvent =
  | { kind: "open" }
  | { kind: "joined"; slotIndex: number; displayName: string; isHost: boolean }
  | { kind: "player-list"; players: { slotIndex: number; displayName: string; isHost: boolean }[]; count: number }
  | { kind: "start"; categoryLabel: string; parValue: number; rule: CategoryRule }
  | { kind: "sweep-start"; sweepIndex: number; deadlineTs: number; activeSlot: number }
  | { kind: "between-sweeps"; nextSweepIndex: number; deadlineTs: number; canAdvance: boolean }
  | { kind: "tiebreak-start"; round: number; tiedSlots: number[]; deadlineTs: number; activeSlot: number }
  | { kind: "reveal"; slotIndex: number; displayName: string; word: string | null; score: number; verdict: string; runningTotal: number }
  | { kind: "leaderboard"; board: MpLeaderboardEntry[] }
  | { kind: "host-left" }
  | { kind: "error"; reason: string }
  | { kind: "close"; reason: string; code: number };

export type ClientEventHandler = (event: ClientEvent) => void;

/**
 * MultiplayerClient wraps a single WebSocket connection to the relay.
 * The plugin creates one instance per multiplayer session.
 *
 * NOTE: This class is the ONLY place in the lowball game codebase that
 * references the WebSocket constructor (REQ-042).
 */
export class MultiplayerClient {
  private ws: WebSocket | null = null;
  private handler: ClientEventHandler;

  constructor(handler: ClientEventHandler) {
    this.handler = handler;
  }

  /** Open a WebSocket to the relay, creating or joining a room. */
  /**
   * Open the relay connection. When `joinName` is given, the client sends
   * {type:"join", displayName} as its FIRST frame right after open (2026-12-16
   * privacy fix — the name no longer rides in the WS URL query where it would
   * land in Cloudflare request logs).
   */
  connect(wsUrl: string, joinName?: string): void {
    if (this.ws !== null) this.close();
    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.addEventListener("open", () => {
      if (joinName !== undefined) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(serializeClientMessage({ type: "join", displayName: joinName }));
        }
      }
      this.handler({ kind: "open" });
    });

    ws.addEventListener("message", (event: MessageEvent<string>) => {
      const msg = parseServerMessage(event.data);
      if (msg === null) {
        // REQ-057: malformed message — log and ignore silently on client side
        console.warn("[lowball-mp] malformed server message:", event.data?.slice(0, 100));
        return;
      }
      this.dispatchServerMessage(msg);
    });

    ws.addEventListener("error", () => {
      this.handler({ kind: "error", reason: "WebSocket error" });
    });

    ws.addEventListener("close", (event: CloseEvent) => {
      this.ws = null;
      this.handler({ kind: "close", reason: event.reason ?? "", code: event.code });
    });
  }

  /** Send a typed message to the relay. */
  send(msg: ClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(serializeClientMessage(msg));
    }
  }

  /** Close the connection gracefully. */
  close(): void {
    this.ws?.close();
    this.ws = null;
  }

  // -------------------------------------------------------------------------
  // Dispatch: translate ServerMessage → ClientEvent
  // -------------------------------------------------------------------------

  private dispatchServerMessage(msg: ServerMessage): void {
    switch (msg.type) {
      case "joined":
        this.handler({ kind: "joined", slotIndex: msg.slotIndex, displayName: msg.displayName, isHost: msg.isHost });
        // Also emit initial player list
        this.handler({ kind: "player-list", players: msg.players, count: msg.players.length });
        break;

      case "player-list":
        this.handler({ kind: "player-list", players: msg.players, count: msg.roomPlayerCount });
        break;

      case "start":
        this.handler({
          kind: "start",
          categoryLabel: msg.categoryLabel,
          parValue: msg.parValue,
          rule: msg.rule,
        });
        break;

      case "sweep-start":
        this.handler({ kind: "sweep-start", sweepIndex: msg.sweepIndex, deadlineTs: msg.sweepDeadlineTimestamp, activeSlot: msg.activeSlot });
        break;

      case "between-sweeps":
        this.handler({ kind: "between-sweeps", nextSweepIndex: msg.nextSweepIndex, deadlineTs: msg.deadlineTimestamp, canAdvance: msg.canAdvance });
        break;

      case "tiebreak-start":
        this.handler({ kind: "tiebreak-start", round: msg.tiebreakRoundNumber, tiedSlots: msg.tiedSlots, deadlineTs: msg.sweepDeadlineTimestamp, activeSlot: msg.activeSlot });
        break;

      case "reveal":
        this.handler({
          kind: "reveal",
          slotIndex: msg.reveal.slotIndex,
          displayName: msg.reveal.displayName,
          word: msg.reveal.submittedWord,
          score: msg.reveal.panelScore,
          verdict: msg.reveal.verdict,
          runningTotal: msg.reveal.runningTotal,
        });
        break;

      case "leaderboard":
        this.handler({
          kind: "leaderboard",
          board: msg.board.map((e: import("./mp-types.ts").LeaderboardEntry) => ({
            slotIndex: e.slotIndex,
            displayName: e.displayName,
            roundTotal: e.roundTotal,
            rank: e.rank,
            isJointWinner: e.isJointWinner,
          })),
        });
        break;

      case "host-left":
        this.handler({ kind: "host-left" });
        break;

      case "error":
        this.handler({ kind: "error", reason: msg.reason });
        break;
    }
  }
}
