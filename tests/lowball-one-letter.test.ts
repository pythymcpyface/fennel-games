import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import {
  groupWordsBySingleLetter,
  assertPuzzlesValid,
  LADDER_SEED_LENGTH,
} from "../src/games/lowball/content-build.ts";
import { matchesRule, ruleLabel } from "../src/games/lowball/types.ts";
import type { Puzzle } from "../src/games/lowball/types.ts";

// One-letter-change family (2026-12-19): "Words one letter from <seed>" —
// answers share the seed's length and differ at exactly one position. The
// runtime predicate, the build-time enumeration, and the shipped pack must all
// agree, so the rule mechanics, the wildcard-bucket grouping, and the pack
// contents are pinned here together.

describe("oneLetterFrom runtime rule", () => {
  const rule = { kind: "oneLetterFrom", value: "team" } as const;

  it("accepts a word differing at exactly one position", () => {
    expect(matchesRule("ream", rule)).toBe(true); // position 0
    expect(matchesRule("tram", rule)).toBe(true); // position 1
    expect(matchesRule("term", rule)).toBe(true); // position 2
    expect(matchesRule("teal", rule)).toBe(true); // position 3
  });

  it("rejects the seed itself — zero diffs is not one diff", () => {
    expect(matchesRule("team", rule)).toBe(false);
  });

  it("rejects two-position differences and length mismatches", () => {
    expect(matchesRule("trim", rule)).toBe(false); // positions 1+2
    expect(matchesRule("teams", rule)).toBe(false); // longer
    expect(matchesRule("tem", rule)).toBe(false); // shorter
    expect(matchesRule("", rule)).toBe(false);
  });

  it("labels as 'Words one letter from <seed>'", () => {
    expect(ruleLabel({ kind: "oneLetterFrom", value: "bowl" }, "words")).toBe(
      'Words one letter from "bowl"',
    );
  });
});

describe("groupWordsBySingleLetter enumeration", () => {
  const words = [
    "team", "ream", "seam", "teal", "tram", "beam",
    "cats", "cot", "cut",
    "even", "ever", "oven",
    "teams", "tem", "teamz", // out-of-pool: wrong length or non-pool noise
  ];

  it("keys groups oneLetterFrom:<seed> with the Hamming-1 neighbourhood", () => {
    const groups = groupWordsBySingleLetter(words);
    expect([...groups.get("oneLetterFrom:team")!].sort()).toEqual([
      "beam", "ream", "seam", "teal", "tram",
    ]);
    expect([...groups.get("oneLetterFrom:even")!].sort()).toEqual(["ever", "oven"]);
  });

  it("never lists the seed as its own answer", () => {
    for (const [key, list] of groupWordsBySingleLetter(words)) {
      const seed = key.slice("oneLetterFrom:".length);
      expect(list).not.toContain(seed);
    }
  });

  it("adjacency is symmetric — an answer lists the seed back", () => {
    const groups = groupWordsBySingleLetter(words);
    expect(groups.get("oneLetterFrom:ream")).toContain("team");
    expect(groups.get("oneLetterFrom:oven")).toContain("even");
  });

  it("ignores words whose length is not the seed length", () => {
    const groups = groupWordsBySingleLetter(words);
    for (const list of groups.values()) {
      for (const w of list) expect(w).toHaveLength(LADDER_SEED_LENGTH);
    }
    // "teams"/"tem" must not appear in any neighbourhood, and 3-letter pool
    // words (cats' neighbours cot/cut are 3 letters) form no 4-letter groups.
    for (const list of groups.values()) {
      expect(list).not.toContain("teams");
      expect(list).not.toContain("tem");
    }
    expect(groups.has("oneLetterFrom:cot")).toBe(false);
    expect(groups.has("oneLetterFrom:cats")).toBe(false);
  });

  it("drops seeds with an empty neighbourhood", () => {
    const groups = groupWordsBySingleLetter(["teamz", "xyzw"]);
    expect(groups.size).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Shipped-pack regression: the family must survive regeneration intact.
// Skipped when the pack has not been generated yet.
// ---------------------------------------------------------------------------

const PACK_PATH = "public/lowball-words.json";
const packExists = existsSync(PACK_PATH);
const pack = packExists
  ? (JSON.parse(readFileSync(PACK_PATH, "utf8")) as {
      contentPackVersion: string;
      puzzleCount: number;
      puzzles: Puzzle[];
    })
  : { contentPackVersion: "", puzzleCount: 0, puzzles: [] };

const ladderOf = (p: Puzzle): string | null =>
  p.rule.kind === "oneLetterFrom" ? p.rule.value : null;

describe.skipIf(!packExists)("lowball-words.json — one-letter-change family", () => {
  const ladder = pack.puzzles.filter((p) => p.rule.kind === "oneLetterFrom");

  it("ships the full pack at 120 categories", () => {
    expect(pack.puzzles).toHaveLength(pack.puzzleCount);
    expect(pack.puzzles).toHaveLength(120);
  });

  it("ships the 1.5.0 quota mix: six families, legacy four at quota or above", () => {
    // 2026-12-20: the 4×30 allocation was replaced by per-family quotas
    // (22 legacy / 26 affixPair / 6 palindrome) plus round-robin backfill, so
    // exact counts shift with corpus supply — assert the structural floor.
    const counts = new Map<string, number>();
    for (const p of pack.puzzles) counts.set(p.family ?? p.rule.kind, (counts.get(p.family ?? p.rule.kind) ?? 0) + 1);
    for (const kind of ["suffix", "prefix", "contains", "oneLetterFrom"]) {
      expect(counts.get(kind) ?? 0).toBeGreaterThanOrEqual(22);
    }
    expect(counts.get("affixPair") ?? 0).toBeGreaterThanOrEqual(20);
    expect(counts.get("palindrome") ?? 0).toBeGreaterThanOrEqual(1);
  });

  it("every seed is a 4-letter word and never its own answer", () => {
    for (const p of ladder) {
      const seed = ladderOf(p)!;
      expect(seed).toMatch(/^[a-z]{4}$/);
      expect(p.answers.map((a) => a.word)).not.toContain(seed);
    }
  });

  it("every shipped answer satisfies the runtime rule", () => {
    for (const p of ladder) {
      for (const a of p.answers) {
        expect(matchesRule(a.word, p.rule)).toBe(true);
        expect(a.word).toHaveLength(LADDER_SEED_LENGTH);
      }
    }
  });

  it("labels read 'Words one letter from <seed>'", () => {
    for (const p of ladder) {
      expect(p.categoryLabel).toBe(`Words one letter from "${ladderOf(p)}"`);
    }
  });

  it("the whole pack still passes assertPuzzlesValid", () => {
    expect(() => assertPuzzlesValid(pack.puzzles)).not.toThrow();
  });
});