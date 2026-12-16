// Regression tests for the Capacitor storage adapter (C1 fix, 2026-12-16).
//
// Bug: hydrateCapacitorStorage was never called and only accepted a
// hand-maintained key list, so every read returned null at boot on
// iOS/Android and the first fresh write overwrote the persisted value —
// total progress loss on every native restart. These tests pin the contract:
//   1. resolveAdapter("ios"|"android") hydrates ALL persisted keys before
//      handing back the adapter (no caller-supplied key list).
//   2. Reads after hydration see persisted values.
//   3. Writes propagate to Preferences (and failures are surfaced, not
//      silently swallowed).

import { beforeEach, describe, expect, it, vi } from "vitest";

const persisted = new Map<string, string>();
const setFailures: unknown[] = [];
let failNextSet = false;

vi.mock("@capacitor/preferences", () => ({
  Preferences: {
    keys: vi.fn(async () => ({ keys: [...persisted.keys()] })),
    get: vi.fn(async ({ key }: { key: string }) => ({ value: persisted.get(key) ?? null })),
    set: vi.fn(async ({ key, value }: { key: string; value: string }) => {
      if (failNextSet) {
        failNextSet = false;
        throw new Error("native write failed");
      }
      persisted.set(key, value);
    }),
    remove: vi.fn(async ({ key }: { key: string }) => {
      persisted.delete(key);
    }),
  },
}));

vi.mock("@capacitor/share", () => ({
  Share: { share: vi.fn(async () => ({})) },
}));

describe("capacitor storage adapter hydration", () => {
  beforeEach(() => {
    vi.resetModules();
    persisted.clear();
    setFailures.length = 0;
    failNextSet = false;
  });

  it("hydrates every persisted key before the adapter is returned", async () => {
    persisted.set("fennel-games:v1:lowball:stats", JSON.stringify({ streak: 7 }));
    persisted.set("fennel-games:v1:lowball:attempt:2026-12-16", JSON.stringify({ done: true }));

    const { resolveAdapter } = await import("../src/kit/composition-root.ts");
    const adapter = await resolveAdapter("ios");

    expect(adapter.storage.read("fennel-games:v1:lowball:stats")).toBe(
      JSON.stringify({ streak: 7 }),
    );
    expect(adapter.storage.read("fennel-games:v1:lowball:attempt:2026-12-16")).toBe(
      JSON.stringify({ done: true }),
    );
  });

  it("reads unknown keys as null after hydration", async () => {
    const { resolveAdapter } = await import("../src/kit/composition-root.ts");
    const adapter = await resolveAdapter("android");
    expect(adapter.storage.read("fennel-games:v1:nope")).toBeNull();
  });

  it("writes propagate to native Preferences", async () => {
    const { resolveAdapter } = await import("../src/kit/composition-root.ts");
    const adapter = await resolveAdapter("ios");

    adapter.storage.write("fennel-games:v1:lowball:result:2026-12-16", "{\"won\":true}");
    // Preferences.set is async; let the microtask queue drain.
    await Promise.resolve();
    await Promise.resolve();

    expect(persisted.get("fennel-games:v1:lowball:result:2026-12-16")).toBe("{\"won\":true}");
    expect(adapter.storage.read("fennel-games:v1:lowball:result:2026-12-16")).toBe("{\"won\":true}");
  });

  it("surfaces native write failures instead of silently swallowing them", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    failNextSet = true;
    const { resolveAdapter } = await import("../src/kit/composition-root.ts");
    const adapter = await resolveAdapter("ios");

    adapter.storage.write("k", "v");
    await vi.waitFor(() => expect(errSpy).toHaveBeenCalled());
    errSpy.mockRestore();
  });
});
