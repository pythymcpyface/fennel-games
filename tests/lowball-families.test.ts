// Lowball — three-round daily selection, per-family quotas/caps, and the new
// rule kinds. Spec: plan/lowball-3-round-families.md (2026-12-20).
import { describe, expect, it } from "vitest";

import {
  DAILY_ROUNDS_TOTAL,
  selectDailyRoundIds,
  selectPracticePuzzleId,
} from "../src/games/lowball/engine.ts";
import type { DailyRoundEntry } from "../src/games/lowball/engine.ts";
import {
  assertPuzzlesValid,
  capCountryCandidatesByFamily,
  countryFamilyOfRule,
  selectCandidatesWithQuotas,
  wordsFamilyOfRule,
} from "../src/games/lowball/content-build.ts";
import type { Candidate, CountryCandidate } from "../src/games/lowball/content-build.ts";
import { matchesRule, ruleLabel } from "../src/games/lowball/types.ts";
import type { CategoryRule, Puzzle } from "../src/games/lowball/types.ts";

// --- fixtures ------------------------------------------------------------------

const entry = (puzzleId: string, family: string): DailyRoundEntry => ({ puzzleId, family });

/** A pool of `perFamily` puzzles for each family, ids in `puz-NNNN` form. */
function pool(families: string[], perFamily: number): DailyRoundEntry[] {
  const out: DailyRoundEntry[] = [];
  families.forEach((family, fi) => {
    for (let i = 0; i < perFamily; i += 1) {
      out.push(entry(`puz-${String(fi * perFamily + i).padStart(4, "0")}`, family));
    }
  });
  return out;
}

const SIX_FAMILIES = ["affixPair", "palindrome", "suffix", "prefix", "contains", "oneLetterFrom"];

/** Minimal words candidate — selection only inspects the rule (via family). */
const wcand = (rule: CategoryRule): Candidate => ({ rule, words: [] });

/** Minimal countries candidate — capping only inspects the rule (via family). */
const ccand = (rule: CategoryRule): CountryCandidate => ({ rule, words: [] });

// --- family mapping ---------------------------------------------------------------

describe("family mapping (build-side)", () => {
  it("words: the rule kind IS the family", () => {
    expect(wordsFamilyOfRule({ kind: "affixPair", prefix: "un", suffix: "ed" })).toBe("affixPair");
    expect(wordsFamilyOfRule({ kind: "palindrome", n: 4 })).toBe("palindrome");
    expect(wordsFamilyOfRule({ kind: "suffix", value: "ing" })).toBe("suffix");
  });

  it("countries: composed rules take the family of their first non-length member", () => {
    expect(countryFamilyOfRule({ kind: "prefix", value: "un" })).toBe("strings");
    expect(countryFamilyOfRule({ kind: "noRepeats" })).toBe("letters");
    expect(countryFamilyOfRule({ kind: "lengthGte", n: 6 })).toBe("lengths");
    expect(countryFamilyOfRule({ kind: "vowelCountEq", n: 2 })).toBe("vowels");
    expect(countryFamilyOfRule({ kind: "all", rules: [{ kind: "doubleVowel" }, { kind: "lengthLte", n: 7 }] }))
      .toBe("vowels");
    expect(countryFamilyOfRule({ kind: "all", rules: [{ kind: "noRepeats" }, { kind: "lengthGte", n: 6 }] }))
      .toBe("letters");
  });
});

// --- selectDailyRoundIds ---------------------------------------------------------

describe("selectDailyRoundIds — 3-round daily (2026-12-20)", () => {
  it("returns a deterministic trio of distinct ids", () => {
    const entries = pool(SIX_FAMILIES, 20);
    const a = selectDailyRoundIds("2026-12-20", "1.5.0", "wordkit.en-GB.v1", entries);
    const b = selectDailyRoundIds("2026-12-20", "1.5.0", "wordkit.en-GB.v1", entries);
    expect(a).toEqual(b);
    expect(a).toHaveLength(DAILY_ROUNDS_TOTAL);
    expect(new Set(a).size).toBe(DAILY_ROUNDS_TOTAL);
  });

  it("picks three distinct families over a year of days", () => {
    const entries = pool(SIX_FAMILIES, 20);
    const familyOf = (id: string): string => entries.find((e) => e.puzzleId === id)?.family ?? "?";
    for (let i = 0; i < 365; i += 1) {
      const day = new Date(Date.UTC(2026, 0, 1) + i * 86400000).toISOString().slice(0, 10);
      const trio = selectDailyRoundIds(day, "1.5.0", "d", entries);
      expect(trio).toHaveLength(DAILY_ROUNDS_TOTAL);
      expect(new Set(trio.map(familyOf)).size).toBe(DAILY_ROUNDS_TOTAL);
    }
  });

  it("every chosen id exists in the pool", () => {
    const entries = pool(SIX_FAMILIES, 20);
    const trio = selectDailyRoundIds("2026-12-20", "1.5.0", "d", entries);
    for (const id of trio) {
      expect(entries.some((e) => e.puzzleId === id)).toBe(true);
    }
  });

  it("pack or dataset version changes can reshuffle the trio", () => {
    const entries = pool(SIX_FAMILIES, 20);
    const a = selectDailyRoundIds("2026-12-20", "1.5.0", "d", entries);
    const b = selectDailyRoundIds("2026-12-20", "1.6.0", "d", entries);
    const c = selectDailyRoundIds("2026-12-20", "1.5.0", "other.dataset", entries);
    // Not a proof of sensitivity for one pair, but with three independent hashes
    // at least one pair must differ — a constant selector would fail here.
    expect([a, b, c].some((x, i) => [a, b, c].some((y, j) => i !== j && x.join() !== y.join()))).toBe(
      true,
    );
  });

  it("fewer than 3 puzzles falls back to the legacy single-puzzle daily", () => {
    const entries = pool(["suffix"], 2);
    const ids = selectDailyRoundIds("2026-12-20", "1.5.0", "d", entries);
    expect(ids).toHaveLength(1);
    expect(entries.some((e) => e.puzzleId === ids[0])).toBe(true);
    // Stable for the day.
    expect(selectDailyRoundIds("2026-12-20", "1.5.0", "d", entries)).toEqual(ids);
  });

  it("a pack with fewer than 3 families degrades to the legacy single pick", () => {
    const entries = pool(["suffix", "prefix"], 30);
    const trio = selectDailyRoundIds("2026-12-20", "1.5.0", "d", entries);
    expect(trio).toHaveLength(1);
  });

  it("practice avoids the whole daily trio", () => {
    const trio = selectDailyRoundIds("2026-12-20", "1.5.0", "d", pool(SIX_FAMILIES, 20));
    for (let ordinal = 1; ordinal <= 100; ordinal += 1) {
      const id = selectPracticePuzzleId("2026-12-20", ordinal, 120, trio);
      expect(trio).not.toContain(id);
    }
  });
});

// --- selectCandidatesWithQuotas ---------------------------------------------------

describe("selectCandidatesWithQuotas — build-time allocation", () => {
  it("fills quotas first, then round-robins the remainder to the target", () => {
    const pools = new Map<string, readonly Candidate[]>([
      ["suffix", Array.from({ length: 30 }, (_, i) => wcand({ kind: "suffix", value: `x${i}` }))],
      ["prefix", Array.from({ length: 30 }, (_, i) => wcand({ kind: "prefix", value: `y${i}` }))],
      ["contains", Array.from({ length: 30 }, (_, i) => wcand({ kind: "contains", value: `z${i}` }))],
    ]);
    const picked = selectCandidatesWithQuotas(pools, { suffix: 2, prefix: 2, contains: 0 }, 5);
    expect(picked).toHaveLength(5);
    const countOf = (family: string): number =>
      picked.filter((c) => wordsFamilyOfRule(c.rule) === family).length;
    // Quotas first: suffix 2, prefix 2. The remainder (1) backfills round-robin
    // from the first family in pool order that still has supply — suffix.
    expect(countOf("suffix")).toBe(3);
    expect(countOf("prefix")).toBe(2);
    expect(countOf("contains")).toBe(0);
  });

  it("counts preselected flagship answers toward their family quota", () => {
    const flagship = wcand({ kind: "suffix", value: "ough" });
    const pools = new Map<string, readonly Candidate[]>([
      ["suffix", [wcand({ kind: "suffix", value: "ing" }), wcand({ kind: "suffix", value: "ed" })]],
      ["prefix", [wcand({ kind: "prefix", value: "un" })]],
    ]);
    // Target 3 = quotas sum exactly, so no backfill can pull the extra suffix.
    const picked = selectCandidatesWithQuotas(pools, { suffix: 2, prefix: 1 }, 3, [flagship]);
    // flagship (ough) + one pool pick = quota 2 for suffix; the second suffix
    // pool candidate is NOT re-picked.
    expect(picked).toContain(flagship);
    expect(picked.filter((c) => wordsFamilyOfRule(c.rule) === "suffix")).toHaveLength(2);
    expect(picked.some((c) => c.rule.kind === "suffix" && c.rule.value === "ed")).toBe(false);
  });

  it("never emits the same candidate twice", () => {
    const pools = new Map<string, readonly Candidate[]>([
      ["affixPair", Array.from({ length: 50 }, (_, i) => wcand({ kind: "affixPair", prefix: `p${i}`, suffix: "ed" }))],
    ]);
    const picked = selectCandidatesWithQuotas(pools, { affixPair: 10 }, 30);
    expect(new Set(picked).size).toBe(picked.length);
    expect(new Set(picked.map((c) => JSON.stringify(c.rule))).size).toBe(picked.length);
  });

  it("a family with no supply simply gets nothing", () => {
    const pools = new Map<string, readonly Candidate[]>([
      ["palindrome", [wcand({ kind: "palindrome", n: 4 })]],
    ]);
    const picked = selectCandidatesWithQuotas(pools, { palindrome: 2, suffix: 5 }, 5);
    expect(picked).toHaveLength(1);
    expect(picked[0]?.rule.kind).toBe("palindrome");
  });
});

// --- capCountryCandidatesByFamily ---------------------------------------------------

describe("capCountryCandidatesByFamily — build-time caps", () => {
  it("caps each family at its limit and drops families missing from caps", () => {
    const rows: CountryCandidate[] = [];
    for (let i = 0; i < 30; i += 1) rows.push(ccand({ kind: "prefix", value: `s${i}` }));
    for (let i = 0; i < 12; i += 1) rows.push(ccand({ kind: "vowelCountEq", n: 2 }));
    const out = capCountryCandidatesByFamily(rows, { strings: 25, vowels: 12 });
    expect(out.filter((c) => countryFamilyOfRule(c.rule) === "strings")).toHaveLength(25);
    expect(out.filter((c) => countryFamilyOfRule(c.rule) === "vowels")).toHaveLength(12);
    // letters/lengths were never in caps and never enumerated here anyway.
    expect(out).toHaveLength(37);
  });

  it("caps act as an explicit allowlist: unlisted families drop entirely", () => {
    const rows: CountryCandidate[] = [
      ccand({ kind: "prefix", value: "un" }),
      ccand({ kind: "startsEndsVowel" }),
    ];
    const out = capCountryCandidatesByFamily(rows, { strings: 25 });
    expect(out).toHaveLength(1);
    expect(countryFamilyOfRule(out[0]!.rule)).toBe("strings");
  });

  it("preserves incoming (hash) order within a family", () => {
    const rows = Array.from({ length: 30 }, (_, i) =>
      ccand({ kind: "prefix", value: `s${String(i).padStart(2, "0")}` }),
    );
    const out = capCountryCandidatesByFamily(rows, { strings: 10 });
    expect(out.map((c) => (c.rule as { value: string }).value)).toEqual(
      Array.from({ length: 10 }, (_, i) => `s${String(i).padStart(2, "0")}`),
    );
  });

  it("groups output by the caps key order, not the input order", () => {
    const rows = [
      ccand({ kind: "vowelCountEq", n: 2 }), // vowels
      ccand({ kind: "suffix", value: "land" }), // strings
      ccand({ kind: "startsVowel" }), // vowels
      ccand({ kind: "suffix", value: "stan" }), // strings
    ];
    const out = capCountryCandidatesByFamily(rows, { strings: 5, vowels: 5 });
    expect(out.map((c) => countryFamilyOfRule(c.rule))).toEqual([
      "strings",
      "strings",
      "vowels",
      "vowels",
    ]);
  });
});

// --- new rule kinds: matcher + label round trip ------------------------------------

describe("new rule kinds — matchers and labels", () => {
  it("affixPair matches when the answer has both affixes", () => {
    const rule: CategoryRule = { kind: "affixPair", prefix: "un", suffix: "ed" };
    expect(matchesRule("undressed", rule)).toBe(true);
    expect(matchesRule("unclear", rule)).toBe(false); // wrong ending
    expect(matchesRule("baked", rule)).toBe(false); // wrong start
    // Bare prefix+suffix concatenation is admissible (not "the affix alone").
    expect(matchesRule("unmatched", rule)).toBe(true);
  });

  it("palindrome matches equal-length reversals", () => {
    const rule4: CategoryRule = { kind: "palindrome", n: 4 };
    expect(matchesRule("noon", rule4)).toBe(true);
    expect(matchesRule("racecar", rule4)).toBe(false); // wrong length (7)
    const rule7: CategoryRule = { kind: "palindrome", n: 7 };
    expect(matchesRule("racecar", rule7)).toBe(true);
    expect(matchesRule("radar", rule7)).toBe(false); // wrong length (5)
    const rule5: CategoryRule = { kind: "palindrome", n: 5 };
    expect(matchesRule("radar", rule5)).toBe(true);
  });

  it("vowelCountEq, startsEndsVowel, doubleVowel, noRepeats behave", () => {
    expect(matchesRule("alabama", { kind: "vowelCountEq", n: 4 })).toBe(true); // a,a,a,a
    expect(matchesRule("japan", { kind: "vowelCountEq", n: 4 })).toBe(false); // a,a
    expect(matchesRule("america", { kind: "startsEndsVowel" })).toBe(true); // a…a
    expect(matchesRule("france", { kind: "startsEndsVowel" })).toBe(false); // f…e
    expect(matchesRule("cook", { kind: "doubleVowel" })).toBe(true); // oo
    expect(matchesRule("said", { kind: "doubleVowel" })).toBe(true); // ai (any vowel pair)
    expect(matchesRule("paris", { kind: "doubleVowel" })).toBe(false);
    expect(matchesRule("chile", { kind: "noRepeats" })).toBe(true);
    expect(matchesRule("canada", { kind: "noRepeats" })).toBe(false); // repeated a
  });

  it("ruleLabel names every new kind in both domains", () => {
    expect(ruleLabel({ kind: "affixPair", prefix: "un", suffix: "ed" }, "words")).toBe(
      'Words starting with "un" and ending with "ed"',
    );
    expect(ruleLabel({ kind: "palindrome", n: 4 }, "words")).toBe(
      "Words of exactly 4 letters, reading the same backwards",
    );
    expect(ruleLabel({ kind: "vowelCountEq", n: 3 }, "countries")).toBe("Countries with exactly 3 vowels");
    expect(ruleLabel({ kind: "startsEndsVowel" }, "countries")).toBe(
      "Countries starting and ending with a vowel",
    );
    expect(ruleLabel({ kind: "doubleVowel" }, "countries")).toBe("Countries with two vowels in a row");
    expect(ruleLabel({ kind: "noRepeats" }, "countries")).toBe("Countries with no repeated letters");
    expect(
      ruleLabel({ kind: "all", rules: [{ kind: "noRepeats" }, { kind: "lengthGte", n: 6 }] }, "countries"),
    ).toBe("Countries with no repeated letters and with 6 or more letters");
  });

  it("a puzzle carrying a new kind passes the validator", () => {
    const answers = [
      "undressed",
      "unlocked",
      "unpacked",
      "unfinished",
      "underlined",
      "untied",
      "unsealed",
      "unopened",
      "unnoticed",
      "untitled",
    ].map((word) => ({ word, panelScore: 5, isFindable: true }));
    const p: Puzzle = {
      puzzleId: "puz-0000",
      categoryLabel: ruleLabel({ kind: "affixPair", prefix: "un", suffix: "ed" }, "words"),
      rule: { kind: "affixPair", prefix: "un", suffix: "ed" },
      family: "affixPair",
      parValue: 5,
      categoryDomain: "words",
      answers,
    };
    expect(() => assertPuzzlesValid([p])).not.toThrow();
  });

  it("the validator still requires a family field", () => {
    const p = {
      puzzleId: "puz-0000",
      categoryLabel: "Test",
      rule: { kind: "suffix", value: "ing" },
      parValue: 2,
      categoryDomain: "words",
      answers: [{ word: "king", panelScore: 5, isFindable: true }],
    } as unknown as Puzzle;
    expect(() => assertPuzzlesValid([p])).toThrow(/family/);
  });
});