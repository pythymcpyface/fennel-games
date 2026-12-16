import type { PlatformAdapter } from "../kit/ports.ts";
import type { GamePlugin, GameServices, DailyResult, GameInstance } from "../kit/types.ts";
import { canonicalizeDayId } from "../kit/selection.ts";
import { isDevMode, setDevMode } from "../kit/dev.ts";
import { renderHubScreen } from "./hub-screen.ts";
import { celebrate, revealCells } from "../kit/juice.ts";
import { openStatsModal, secondsUntilNextPuzzle, formatCountdown } from "../kit/retention.ts";

// Hub shell: owns routing (hash-based), the platform adapter, and shared services.
// Games are registered as plugins and mounted on demand.

const STORAGE_ROOT = "fennel-games:v1:";

export class Hub {
  private results = new Map<string, DailyResult>();
  private active: GameInstance | null = null;
  private juiceObserver: MutationObserver | null = null;
  private retentionObserver: MutationObserver | null = null;
  private countdownTimer = 0;

  constructor(
    private readonly adapter: PlatformAdapter,
    private readonly plugins: GamePlugin[],
    private readonly root: HTMLElement,
  ) {}

  start(): void {
    // One-time key migration for the 2026-12-16 "lowball" → "lowball-words"
    // rename; must run BEFORE the results preload below reads new-id keys.
    this.migrateRenamedGameKeys();
    // Persist dev mode if activated via ?dev=1 so it survives SPA navigation.
    if (isDevMode({ read: (k) => this.adapter.storage.read(k) })) {
      setDevMode((k, v) => this.adapter.storage.write(k, v), true);
    }
    // Preload today's cached results per game for the dashboard.
    const dayId = canonicalizeDayId(this.adapter.clock.nowMs(), "UTC");
    for (const p of this.plugins) {
      const raw = this.adapter.storage.read(`${STORAGE_ROOT}${p.meta.id}:result:${dayId}`);
      if (raw) {
        try {
          this.results.set(p.meta.id, JSON.parse(raw) as DailyResult);
        } catch {
          /* ignore */
        }
      }
    }
    this.pruneOldResults();
    window.addEventListener("hashchange", this.onHashChange);
    this.route();
  }

  /** Bound once so stop() can remove the exact listener start() added. */
  private readonly onHashChange = (): void => this.route();

  /**
   * Detach the hub: remove the hashchange listener, tear down the active game
   * (unmount hook), and stop the dashboard countdown. Needed for clean
   * re-initialisation (tests, hot reload) — without it a second Hub would
   * double-route every navigation.
   */
  stop(): void {
    window.removeEventListener("hashchange", this.onHashChange);
    this.active?.unmount?.();
    this.active = null;
    this.juiceObserver?.disconnect();
    this.juiceObserver = null;
    this.retentionObserver?.disconnect();
    this.retentionObserver = null;
    clearInterval(this.countdownTimer);
  }

  /**
   * Prune stale per-day result keys (2026-12-16 review fix, H1). Every game
   * writes `result:<dayId>` once per day and nothing ever deleted them, so
   * storage grew unboundedly (52 keys/day at full registry). Keep the newest
   * RESULT_RETENTION_DAYS per game; older days are gone from the dashboard but
   * stats/streaks live under separate keys and are untouched.
   */
  private pruneOldResults(): void {
    const keys = this.adapter.storage.keys?.();
    if (!keys) return;
    const cutoff =
      this.adapter.clock.nowMs() - Hub.RESULT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
    for (const k of keys) {
      if (!k.startsWith(STORAGE_ROOT)) continue;
      const marker = k.indexOf(":result:");
      if (marker === -1) continue;
      const dayId = k.slice(marker + ":result:".length);
      const t = Date.parse(dayId + "T00:00:00Z");
      if (Number.isNaN(t) || t < cutoff) {
        this.adapter.storage.remove(k);
      }
    }
  }

  private static readonly RESULT_RETENTION_DAYS = 90;

  /**
   * One-time storage migration for the 2026-12-16 rename of game id "lowball"
   * to "lowball-words". Every namespaced key (`fennel-games:v1:lowball:<suffix>`
   * — results, stats, streaks, practice state) is remapped to
   * `fennel-games:v1:lowball-words:<suffix>` so local history survives the
   * rename. "lowball-countries:" is untouched (the trailing colon excludes it).
   * An existing destination key always wins — migration never clobbers fresh
   * data. No-op on platforms without StoragePort.keys().
   */
  private migrateRenamedGameKeys(): void {
    const keys = this.adapter.storage.keys?.();
    if (!keys) return;
    const legacyPrefix = `${STORAGE_ROOT}lowball:`;
    for (const k of keys) {
      if (!k.startsWith(legacyPrefix)) continue;
      const dest = `${STORAGE_ROOT}lowball-words:${k.slice(legacyPrefix.length)}`;
      const value = this.adapter.storage.read(k);
      if (value !== null && this.adapter.storage.read(dest) === null) {
        this.adapter.storage.write(dest, value);
      }
      this.adapter.storage.remove(k);
    }
  }

  private route(): void {
    const hash = window.location.hash.replace(/^#/, "");
    // REQ-036: extract optional ?room= query param from the hash fragment
    // (browsers include the query string in window.location.hash after the #).
    // Example: "#/game/lowball?room=ABC123" → path="/game/lowball", roomCode="ABC123"
    const [path = "", queryPart = ""] = hash.split("?") as [string, string | undefined];
    const roomCode = new URLSearchParams(queryPart ?? "").get("room") ?? undefined;
    const m = path.match(/^\/game\/([a-z0-9-]+)$/);
    if (m) {
      // Route alias (2026-12-16 rename): old "#/game/lowball" invite links and
      // bookmarks keep working against the renamed "lowball-words" plugin.
      const requestedId = m[1] === "lowball" ? "lowball-words" : m[1];
      const plugin = this.plugins.find((p) => p.meta.id === requestedId);
      if (plugin) {
        // Lowball variants use the room code to enter multiplayer; other games do not.
        void this.openGame(plugin, plugin.meta.id.startsWith("lowball") ? roomCode : undefined);
        return;
      }
    }
    this.showHub();
  }

  private showHub(): void {
    // Release game-held resources (timers, MP sockets) before the view goes
    // away — otherwise a Lowball multiplayer session lingers as a ghost player.
    this.active?.unmount?.();
    this.active = null;
    this.juiceObserver?.disconnect();
    this.juiceObserver = null;
    this.retentionObserver?.disconnect();
    this.retentionObserver = null;
    clearInterval(this.countdownTimer);
    renderHubScreen(this.root, this.plugins, this.results, (id) => {
      window.location.hash = `#/game/${id}`;
    }, {
      read: (k) => this.adapter.storage.read(k),
      write: (k, v) => this.adapter.storage.write(k, v),
    });
  }

  private async openGame(plugin: GamePlugin, roomCode?: string): Promise<void> {
    // Direct game→game hash navigation (no showHub() in between) previously left the
    // outgoing game's juice/retention MutationObservers attached. The stale retention
    // observer's inject() closure carried the OLD game's name/statsKey, and its guard
    // (`!bar.querySelector(".stats-btn")`) fired first against the new game's freshly
    // mounted `.game-bar`, planting a Stats button that opened the wrong game's modal.
    // Disconnecting here mirrors the cleanup showHub() already performs.
    this.juiceObserver?.disconnect();
    this.juiceObserver = null;
    this.retentionObserver?.disconnect();
    this.retentionObserver = null;
    clearInterval(this.countdownTimer);
    // Same teardown contract as showHub(): the outgoing game releases its
    // resources before its DOM is replaced.
    this.active?.unmount?.();
    this.root.innerHTML = "";
    // REQ-036: pass roomCode into services so the lowball plugin can pre-fill
    // the join screen. All other 49 games receive services without roomCode (REQ-037).
    const services = this.servicesFor(plugin.meta.id, roomCode);
    try {
      this.active = await plugin.mount(this.root, services);
      // seed the dashboard with the freshly-mounted game's result.
      this.results.set(plugin.meta.id, this.active.currentResult());
      this.attachJuice(plugin.meta.accent);
      this.attachRetention(plugin.meta.id, plugin.meta.name);
    } catch (err) {
      this.root.innerHTML = "";
      const p = document.createElement("p");
      p.className = "hub-error";
      p.setAttribute("role", "alert");
      p.textContent = "This game could not be loaded.";
      this.root.append(p);
      // eslint-disable-next-line no-console
      console.error(err);
    }
  }

  /**
   * REQ-006/008 — attach shared juice to the active game root with zero per-plugin
   * changes: celebrate once when a `.win` first appears, and flip freshly-rendered
   * result rows. Reduced-motion handled inside the juice helpers/CSS.
   */
  private attachJuice(accent: string): void {
    this.juiceObserver?.disconnect();
    let celebrated = false;
    const obs = new MutationObserver(() => {
      const win = this.root.querySelector(".win");
      if (win && !celebrated) {
        celebrated = true;
        celebrate(win, accent);
      }
      if (!win) celebrated = false; // reset when leaving the solved view
      // Flip the latest result row if present (Overlap/Emoji/etc.).
      const rows = this.root.querySelectorAll(".grid-row:last-child .cell");
      if (rows.length) revealCells(rows);
      // Bespoke per-family flourishes on freshly-marked elements (idempotent via class guard).
      this.root.querySelectorAll(".num-clue.solved, .hh-token.solved, .vg-skel.solved").forEach((elm) => {
        if (!elm.classList.contains("fl-done")) { elm.classList.add("fl-done", "fl-materialise"); }
      });
      this.root.querySelectorAll(".cs-half.locked, .match-row.locked, .deg-item.locked").forEach((elm) => {
        if (!elm.classList.contains("fl-done")) { elm.classList.add("fl-done", "fl-snap"); }
      });
    });
    obs.observe(this.root, { childList: true, subtree: true });
    this.juiceObserver = obs;
  }

  /**
   * REQ-009/011 — inject a Stats button into the game bar and a next-puzzle countdown
   * onto the completion view, with no per-plugin changes. Idempotent per render.
   */
  private attachRetention(gameId: string, gameName: string): void {
    this.retentionObserver?.disconnect();
    const ns = `${STORAGE_ROOT}${gameId}:`;
    const statsKey = `${ns}stats`;
    const inject = () => {
      // Stats button in the game bar.
      const bar = this.root.querySelector(".game-bar");
      if (bar && !bar.querySelector(".stats-btn")) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "stats-btn";
        btn.textContent = "Stats";
        btn.setAttribute("aria-label", `${gameName} statistics`);
        btn.addEventListener("click", () =>
          openStatsModal({ gameName, statsKey, storage: this.adapter.storage, opener: btn }),
        );
        bar.append(btn);
      }
      // Countdown on the completion view.
      const end = this.root.querySelector(".win, .lose");
      if (end && !this.root.querySelector(".next-countdown")) {
        const box = document.createElement("p");
        box.className = "next-countdown";
        box.setAttribute("aria-live", "off");
        end.after(box);
        const tick = () => {
          if (!box.isConnected) { clearInterval(this.countdownTimer); return; }
          box.textContent = `Next puzzle in ${formatCountdown(secondsUntilNextPuzzle(this.adapter.clock))}`;
        };
        tick();
        clearInterval(this.countdownTimer);
        this.countdownTimer = setInterval(tick, 1000) as unknown as number;
      }
    };
    inject(); // initial pass — the game bar exists at mount time
    const obs = new MutationObserver(inject);
    obs.observe(this.root, { childList: true, subtree: true });
    this.retentionObserver = obs;
  }

  private servicesFor(gameId: string, roomCode?: string): GameServices {
    const ns = `${STORAGE_ROOT}${gameId}:`;
    return {
      storage: this.adapter.storage,
      clock: this.adapter.clock,
      share: this.adapter.share,
      assets: this.adapter.assets,
      // REQ-036: roomCode is forwarded to the lowball plugin; undefined for all others.
      roomCode,
      keyFor: (suffix) => `${ns}${suffix}`,
      onResult: (result) => {
        this.results.set(gameId, result);
        const dayId = result.dayId;
        this.adapter.storage.write(`${ns}result:${dayId}`, JSON.stringify(result));
      },
      goHome: () => {
        window.location.hash = "#/";
      },
    };
  }
}
