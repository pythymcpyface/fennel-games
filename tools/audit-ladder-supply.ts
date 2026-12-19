// Step-0 supply audit (2026-12-19): "one letter from a 4-letter seed" categories.
//
// Measures, for every 4-letter corpus seed, its Hamming-distance-1 neighbourhood
// (answers) and whether that candidate would pass the current fairness gate.
// Also records each seed's own GloVe rank / SCOWL tier so we can decide whether
// seeds must be constrained to recognisable words before implementing the family.
//
// Throwaway analysis tool — not part of the build pipeline.
// Run: npx tsx tools/audit-ladder-supply.ts

import { existsSync } from "node:fs";
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadCorpus, wordTier } from "../wordkit/src/index.ts";
import {
  buildAnswers,
  computePar,
  gateFailureReason,
  isBlockedWord,
  type Candidate,
  type ScoredWord,
} from "../src/games/lowball/content-build.ts";

const SEED_LENGTH = 4;

async function loadGloveRanks(path: string, needed: Set<string>): Promise<Map<string, number>> {
  const ranks = new Map<string, number>();
  const rl = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  let lineNo = 0;
  for await (const line of rl) {
    lineNo++;
    const sp = line.indexOf(" ");
    const word = sp === -1 ? line : line.slice(0, sp);
    if (needed.has(word) && !ranks.has(word)) ranks.set(word, lineNo);
  }
  return ranks;
}

/** Wildcard buckets: two 4-letter words are adjacent iff they differ at exactly one position. */
function neighbourhoods(words: readonly string[]): Map<string, string[]> {
  const buckets = new Map<string, string[]>();
  for (const w of words) {
    for (let i = 0; i < SEED_LENGTH; i++) {
      const pattern = `${i}:${w.slice(0, i)}*${w.slice(i + 1)}`;
      const list = buckets.get(pattern);
      if (list) list.push(w);
      else buckets.set(pattern, [w]);
    }
  }
  const out = new Map<string, Set<string>>();
  for (const w of words) out.set(w, new Set());
  for (const list of buckets.values()) {
    if (list.length < 2) continue;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        out.get(list[i])!.add(list[j]);
        out.get(list[j])!.add(list[i]);
      }
    }
  }
  const adj = new Map<string, string[]>();
  for (const [w, set] of out) adj.set(w, [...set].sort());
  return adj;
}

function sw(word: string, ranks: Map<string, number>, tierOf: Map<string, number>): ScoredWord {
  return { word, rank: ranks.get(word) ?? null, tier: tierOf.get(word) ?? 70 };
}

async function main(): Promise<void> {
  const here = dirname(fileURLToPath(import.meta.url));
  const glovePath = join(here, "..", "wordkit", "vectors", "glove.6B.50d.txt");
  if (!existsSync(glovePath)) throw new Error(`GloVe vectors not found at ${glovePath}`);

  const words = loadCorpus({ maxTier: 70, alphaOnly: true }).filter(
    (w) => w.length === SEED_LENGTH && !isBlockedWord(w),
  );
  const tierOf = new Map<string, number>();
  for (const w of words) {
    const t = wordTier(w);
    if (t !== null) tierOf.set(w, t);
  }

  const adj = neighbourhoods(words);

  // Dedupe categories by answer set (two seeds can share a neighbourhood).
  const seen = new Set<string>();
  const seeds: string[] = [];
  for (const seed of [...adj.keys()].sort()) {
    const nb = adj.get(seed)!;
    if (nb.length === 0) continue;
    const key = nb.join(",");
    if (seen.has(key)) continue;
    seen.add(key);
    seeds.push(seed);
  }

  const needed = new Set<string>(seeds);
  for (const s of seeds) for (const w of adj.get(s)!) needed.add(w);
  const ranks = await loadGloveRanks(glovePath, needed);

  interface Row {
    seed: string;
    n: number;
    top: number;
    findable: number;
    zeros: number;
    par: number;
    seedRank: number | null;
    seedTier: number;
    fail: string | null;
  }
  const rows: Row[] = [];
  for (const seed of seeds) {
    const answersW = adj.get(seed)!.map((w) => sw(w, ranks, tierOf));
    const candidate: Candidate = {
      rule: { kind: "oneLetterFrom", value: seed },
      words: answersW,
    };
    const answers = buildAnswers(candidate);
    const findable = answers.filter((a) => a.isFindable);
    const zeros = findable.filter((a) => a.panelScore === 0).length;
    rows.push({
      seed,
      n: answers.length,
      top: answers.length > 0 ? answers[0].panelScore : 0,
      findable: findable.length,
      zeros,
      par: computePar(answers),
      seedRank: ranks.get(seed) ?? null,
      seedTier: tierOf.get(seed) ?? 70,
      fail: gateFailureReason(candidate),
    });
  }

  const passed = rows.filter((r) => r.fail === null);
  const fails = new Map<string, number>();
  for (const r of rows) if (r.fail) fails.set(r.fail, (fails.get(r.fail) ?? 0) + 1);

  console.log(`4-letter corpus words: ${words.length}; unique neighbourhoods (seeds): ${seeds.length}`);
  console.log(`gate PASS: ${passed.length}`);
  const failLines = [...fails.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}=${v}`).join(", ");
  console.log(`gate FAIL breakdown: ${failLines || "(none)"}`);

  // Seed recognisability among passers.
  const oov = passed.filter((r) => r.seedRank === null).length;
  console.log(`\npassing seeds: ${passed.length} total, seed OOV from GloVe: ${oov}`);
  const bands: Array<[number, number]> = [[1, 1000], [1001, 5000], [5001, 20000], [20001, 60000], [60001, 158489]];
  for (const [lo, hi] of bands) {
    const c = passed.filter((r) => r.seedRank !== null && r.seedRank >= lo && r.seedRank <= hi).length;
    console.log(`  seed rank ${lo}-${hi}: ${c}`);
  }
  const tierHist = new Map<number, number>();
  for (const r of passed) tierHist.set(r.seedTier, (tierHist.get(r.seedTier) ?? 0) + 1);
  console.log(`  seed tiers: ${[...tierHist.entries()].sort((a, b) => a[0] - b[0]).map(([t, c]) => `t${t}=${c}`).join(" ")}`);

  // Letter histogram over findable-seed passers (the build's actual pool after
  // the seed constraint): confirms the shipped selection is not letter-skewed.
  const findablePassing = passed.filter((r) => r.seedTier <= 50);
  const letterHist = new Map<string, number>();
  for (const r of findablePassing) letterHist.set(r.seed[0], (letterHist.get(r.seed[0]) ?? 0) + 1);
  console.log(
    `  findable-seed passers: ${findablePassing.length}, by first letter: ` +
      [...letterHist.entries()].sort().map(([l, n]) => `${l}:${n}`).join(" "),
  );

  // Sample passers: most common seeds and rarest seeds.
  const byRank = [...passed].sort((a, b) => (a.seedRank ?? 1e9) - (b.seedRank ?? 1e9));
  console.log("\nmost recognisable passing seeds (rank, seed, answers, par, zeros):");
  for (const r of byRank.slice(0, 12)) {
    console.log(`  ${String(r.seedRank).padStart(7)} ${r.seed}  n=${r.n} par=${r.par} zeros=${r.zeros}`);
  }
  console.log("\nlargest passing neighbourhoods:");
  for (const r of [...passed].sort((a, b) => b.n - a.n).slice(0, 8)) {
    console.log(`  ${r.seed}  n=${r.n} top=${r.top} par=${r.par} zeros=${r.zeros} findable=${r.findable}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});