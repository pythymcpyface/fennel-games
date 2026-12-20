// Lowball-Countries content build tool.
// Reads the gitignored GloVe vector file, looks up frequency ranks for every
// country name in COUNTRIES, enumerates every viable category rule (letter
// position, containment, length, vowel shape, substrings), applies the
// fairness gate, and writes public/lowball-countries.json.

import { writeFileSync, mkdirSync, existsSync, createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { fnv1a32 } from "../src/kit/selection.ts";
import {
  COUNTRIES,
  enumerateCountryRules,
  groupCountriesByRule,
  buildCountryPuzzles,
  assertCountryPuzzlesValid,
  countryGateFailureReason,
  capCountryCandidatesByFamily,
  countryFamilyOfRule,
  COUNTRIES_FAMILY_LABELS,
  type CountryCandidate,
  type CountryGateFailure,
  type ScoredCountry,
} from "../src/games/lowball/content-build.ts";

const PACK_VERSION = "2.2.0";
const MIN_PUZZLES = 30;
const MAX_PACK_BYTES = 100 * 1024;

/**
 * Per-family caps (2026-12-20): the pack has a hard 100 KiB ceiling and the new
 * vowel/repeat families multiply the gate-passing supply, so each family ships a
 * fixed slice of its hash-sorted pool. Strings are grandfathered near their
 * current count (23 shipped at 2.1.0); the newer families get modest caps so the
 * pack stays well under the ceiling with room for answer lists to grow. Overage
 * is caught fail-closed by the byte check below — trim here if it trips.
 */
const FAMILY_CAPS: Readonly<Record<string, number>> = Object.freeze({
  strings: 25,
  letters: 10,
  lengths: 10,
  vowels: 12,
});

async function loadGloveRanks(
  path: string,
  needed: Set<string>,
): Promise<Map<string, number>> {
  const ranks = new Map<string, number>();
  const rl = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  let lineNo = 0;
  for await (const line of rl) {
    lineNo++;
    const sp = line.indexOf(" ");
    const word = sp === -1 ? line : line.slice(0, sp);
    if (needed.has(word) && !ranks.has(word)) ranks.set(word, lineNo);
    if (ranks.size === needed.size) break;
  }
  return ranks;
}

async function main(): Promise<void> {
  const here = dirname(fileURLToPath(import.meta.url));
  const glovePath = join(here, "..", "wordkit", "vectors", "glove.6B.50d.txt");

  if (!existsSync(glovePath)) {
    throw new Error(`GloVe vectors not found at ${glovePath}.`);
  }

  const needed = new Set(COUNTRIES.map((c) => c.name));
  process.stdout.write(`lowball-countries: ${COUNTRIES.length} country names to rank\n`);

  const ranks = await loadGloveRanks(glovePath, needed);
  process.stdout.write(
    `lowball-countries: resolved ${ranks.size}/${needed.size} GloVe ranks ` +
      `(${((100 * ranks.size) / Math.max(1, needed.size)).toFixed(1)}% in vocabulary). ` +
      `Names absent from GloVe fall back to their editorial tier score, not zero.\n`,
  );

  const scored: ScoredCountry[] = COUNTRIES.map((c) => ({
    word: c.name,
    ...(c.display !== undefined ? { display: c.display } : {}),
    rank: ranks.get(c.name) ?? null,
    tier: c.tier,
  }));

  const rules = enumerateCountryRules(scored);
  const grouped = groupCountriesByRule(rules, scored);
  process.stdout.write(
    `lowball-countries: ${rules.length} candidate rules, ${grouped.length} match at least one country\n`,
  );

  const candidates: CountryCandidate[] = [];
  const rejections = new Map<CountryGateFailure, number>();
  for (const candidate of grouped) {
    const failure = countryGateFailureReason(candidate);
    if (failure !== null) {
      rejections.set(failure, (rejections.get(failure) ?? 0) + 1);
      continue;
    }
    candidates.push(candidate);
  }

  process.stdout.write(`lowball-countries: ${candidates.length} categories passed the fairness gate\n`);
  for (const [reason, n] of [...rejections.entries()].sort((a, b) => b[1] - a[1])) {
    process.stdout.write(`  rejected ${String(n).padStart(4)} -- ${reason}\n`);
  }

  // Deterministic ordering, same rationale as tools/build-lowball.ts: hash rather
  // than lexical sort so the daily rotation does not serve five "contains g",
  // "contains h", "contains i"... days in a row.
  const byHash = (a: CountryCandidate, b: CountryCandidate): number => {
    const ka = JSON.stringify(a.rule);
    const kb = JSON.stringify(b.rule);
    const ha = fnv1a32(`lowball-countries|${ka}`);
    const hb = fnv1a32(`lowball-countries|${kb}`);
    return ha - hb || ka.localeCompare(kb);
  };
  candidates.sort(byHash);

  // Per-family caps (2026-12-20): slice each family's hash-sorted pool down to
  // its allowance. Families missing from FAMILY_CAPS are dropped entirely — an
  // explicit allowlist, so a newly enumerated kind cannot flood the pack before
  // its cap is set. The byte ceiling below is the fail-closed backstop.
  const capped = capCountryCandidatesByFamily(candidates, FAMILY_CAPS);
  const familyCounts = new Map<string, number>();
  for (const c of capped) {
    const fam = countryFamilyOfRule(c.rule);
    familyCounts.set(fam, (familyCounts.get(fam) ?? 0) + 1);
  }
  process.stdout.write(
    `lowball-countries: after caps ${capped.length} categories (${[...familyCounts.entries()]
      .map(([fam, n]) => `${fam}=${String(n)}`)
      .join(", ")})\n`,
  );

  const puzzles = buildCountryPuzzles(capped);

  if (puzzles.length < MIN_PUZZLES) {
    throw new Error(`lowball-countries: only ${puzzles.length} categories passed, need at least ${MIN_PUZZLES}`);
  }
  assertCountryPuzzlesValid(puzzles);

  // Families registry (2026-12-20): shipped families only, in registry order.
  const shippedFamilies = new Set(puzzles.map((p) => p.family ?? countryFamilyOfRule(p.rule)));
  const familyRegistry = Object.entries(COUNTRIES_FAMILY_LABELS)
    .filter(([id]) => shippedFamilies.has(id))
    .map(([id, label]) => ({ id, label }));

  const pack = {
    contentPackVersion: PACK_VERSION,
    datasetId: "country-list-2.0",
    puzzleCount: puzzles.length,
    dayBoundaryRule: "UTC",
    fairnessGateVersion: "2.0.0",
    families: familyRegistry,
    puzzles,
  };
  const json = JSON.stringify(pack);
  const bytes = Buffer.byteLength(json, "utf8");

  if (bytes > MAX_PACK_BYTES) {
    throw new Error(
      `lowball-countries: pack is ${(bytes / 1024).toFixed(1)} KiB, exceeding the ${MAX_PACK_BYTES / 1024} KiB ceiling`,
    );
  }

  const outDir = join(here, "..", "public");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "lowball-countries.json"), json);
  process.stdout.write(`lowball-countries.json: ${puzzles.length} categories, ${(bytes / 1024).toFixed(1)} KiB\n`);

  for (const p of puzzles.slice(0, 5)) {
    const fz = p.answers.filter((a) => a.isFindable && a.panelScore === 0).length;
    process.stdout.write(
      `  ${p.categoryLabel} -- ${p.answers.length} answers, par ${p.parValue}, top ${p.answers[0]?.panelScore ?? 0}, ${fz} findable zero(s)\n`,
    );
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
