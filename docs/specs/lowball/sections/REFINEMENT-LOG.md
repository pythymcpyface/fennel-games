# Refinement Log — lowball

## Pass 1

**Trigger:** Phase-2 section extraction revealed the supervisor's Requirements section
terminated mid-REQ-004 at the literal token `- **ID:`. The supervisor's own reviewer had
already self-reported this as RISK-003 (Critical): "REQ section is truncated mid-definition —
no requirements exist yet for answer validation, scoring, tick advancement, verdict
computation, share generation, Practice category selection, or accessibility, despite
architecture already assuming them."

**Action:** Authored REQ-004..REQ-056 covering every EARS-worthy behaviour implied by the
Journeys, Architecture and Test Plan sections. Derivation was traced from existing artefacts
rather than invented:

| REQ range | Derived from |
|---|---|
| REQ-004 | RISK-007 (hash-to-index mapping safety) |
| REQ-005..REQ-012 | JOURNEY-001 steps 5–9, ERROR-001/002/003, EDGE-001 |
| REQ-013..REQ-017 | JOURNEY-001 steps 11–12, EDGE-003, TERM-020 |
| REQ-018..REQ-021 | ADR-001, TERM-014/015/022, BRANCH-003 |
| REQ-022..REQ-026 | JOURNEY-002, ADR-003, ADR-006, RISK-004, RISK-010 |
| REQ-027..REQ-030 | FIELD-023, ERROR-004/007, RISK-008, RISK-011 |
| REQ-031..REQ-035 | JOURNEY-003 step 4 (five gate rules, one REQ each) |
| REQ-036..REQ-040 | JOURNEY-003 step 3, EDGE-014/015, ERROR-010 |
| REQ-041..REQ-042 | JOURNEY-003 step 5, ADR-007, RISK-001, EDGE-016 |
| REQ-043..REQ-046 | ERROR-008, ADR-005, RISK-012, BRANCH-006 |
| REQ-047..REQ-048 | JOURNEY-004 step 4, ADR-008, BRANCH-008 |
| REQ-049..REQ-053 | JOURNEY-001 steps 4/8, JOURNEY-004 steps 2–3, honesty constraint |
| REQ-054..REQ-056 | Feature brief deliverables and determinism constraints |

**Splits applied to preserve atomicity (A1/A2):**

- The five-part Fairness Gate described as one prose sentence in JOURNEY-003 step 4 was split
  into five separate requirements (REQ-031 answer count, REQ-032 top score, REQ-033 findable
  count, REQ-034 findable zero, REQ-035 spread) because a single REQ listing five admission
  rules violates A2 (multiple verb-object pairs) and A6 (not expressible in one scenario).
- The panel-score formula was split into four requirements (REQ-036 formula, REQ-037
  out-of-vocabulary, REQ-038 specialist tier, REQ-039 clamp, REQ-040 non-finite) because the
  original prose combined one computation with three override conditions, breaching A8
  (multiple error modes in one statement).
- Verdict computation was split into three (REQ-015 win, REQ-016 loss, REQ-017 pending) so each
  carries exactly one trigger, satisfying A3.
- Answer rejection was split by cause into four (REQ-006 not in list, REQ-007 affix mismatch,
  REQ-008 duplicate, REQ-009 empty) rather than one requirement enumerating four error modes.

**Vague-word substitutions made during authoring:**

| Avoided | Used instead |
|---|---|
| "handle invalid input" | "assign that Sweep a panelScore of 100" |
| "reliable persistence" | "include schemaVersion in every persisted record" |
| "appropriate category" | "category whose parValue is greater than 0" |
| "efficiently sized pack" | "at most 200 kibibytes" |
| "robust against corruption" | "discard the record and return a freshly initialised round" |
| "handles reduced motion" | "set tickCounter directly to the target panelScore" |

**Result:** 56 REQs, 96 ACs, 0 violations.

## Pass 2

**Action:** Re-ran the linter with no edits, to confirm stability.

**Result:** REQ count 56 (unchanged), violations 0 (unchanged). Both conditions of the
fixed-point predicate satisfied at pass >= 2. Loop terminated.

## Pass 3 — REQ-037 revision (2026-12-16)

**Trigger:** Post-ship content audit during the Lowball Words quality phase. GloVe's
400k-word vocabulary is en-US derived while the SCOWL corpus is en-GB, so the REQ-037
hard zero punished corpus artefacts rather than obscurity: 141 findable shipped answers
(5.4% of 2,614) scored 0 purely for GloVe absence — `itemise`, `snowplough` (en-GB
spellings), `vape` (post-2013 coinage), `lowlier` (regular derivation) — making them
accidental findable-zero traps no panel could actually produce.

**Action:** Revised REQ-037 from "absent from GloVe → 0" to "absent from GloVe at tier
≤50 → the tier's fallback score", where each fallback is the MEAN of the REQ-036 curve
over in-vocabulary corpus words at that tier (calibration 2026-12-16: tier 10 → 57, 20 →
26, 35 → 8, 40 → 5, 50 → 2). REQ-036/038/039/040 are unchanged: the rank curve, the
tier >50 hard zero (which dominates the fallback, so (null, 70) stays 0), clamping, and
invalid-rank → 0 all still hold. EDGE-015, JOURNEY-003 step 3, AC-037-1/TEST-065, and
the traceability rows were updated to match. Gate impact measured before the change: 115
of 120 shipped categories retain a findable zero via bad-rank words; the 5 that relied
solely on OOV zeros are now excluded by REQ-034, as intended. Mirrors the countries
domain's COUNTRY_TIER_FALLBACK design, with corpus-measured values instead of editorial
ones.

**Result:** REQ count 56 (unchanged), 1 requirement revised, 0 new violations.

## Pass 4 — contains family + ≥2 findable zeros (2026-12-16)

**Trigger:** Same quality phase as Pass 3. Two content findings from the shipped-pack
audit: (a) all 120 categories came from just two rule families (prefix/suffix), so the
prompt range was edge-anchored only; (b) 37 of 120 categories carried exactly one
findable zero-scorer, making those puzzles a hunt for a single needle word rather than a
"which obscure words fit" question.

**Action:** Two changes, one pack version bump (1.2.0 → 1.3.0) and one gate version bump
(1.1.0 → 1.2.0):

1. **contains family (TERM-003 revision, FIELD-006/007 widening):** the build tool now
   enumerates internal substrings of length 3–4 as candidate categories alongside
   prefix/suffix; the runtime `contains` rule kind already existed and was already
   label-rendered (`Words containing "X"`), so no scoring or validation mechanics
   changed. Membership still delegates to the shared `matchesRule` predicate; a word
   never joins its own category; per-word substring dedup prevents duplicate listings;
   blocked terms are pre-filtered from the corpus, and `isSafeAffix` applies to the
   substring value itself. Pack selection generalised from a 1:1 suffix/prefix
   interleave to a three-family rotation (suffix → prefix → contains); the
   `lowball|<type>|<value>` hash format is unchanged for prefix/suffix, so historical
   orderings of existing rules are stable.
2. **REQ-034 tightening:** the fairness gate now requires ≥2 findable zero-scorers
   (was ≥1). TEST-060 flips from admit to exclude; TEST-060b covers the admit case.
   Known casualty: the flagship "ugh" category — exactly one findable zero (`sough`),
   all its other zeros at tier >50 — no longer ships. The pack anchors on the
   hash-selected suffix rotation instead.

**Result:** Gate supply measured at build time: 2,276 admitted categories (was 1,288),
rejections dominated by no_trap (11,126) and no_findable_zero (1,040). Shipped pack:
120 categories, 172.2 KiB, family composition suffix=40 / prefix=40 / contains=40,
findable-zero count min 2 / max 10, par min 1 / max 39 / mean 7. REQ count 56
(unchanged), 1 requirement revised (REQ-034), 2 terms/fields widened, 0 new violations.

## Pass 5 — one-letter-change family + display rename (2026-12-19)

**Trigger:** Owner request after the quality pass: widen the prompt range again with a
non-affix rule family — "words one letter from a 4-letter seed" — and align the display
label with the countries game ("Lowball: Words").

**Action:** Three changes, one pack version bump (1.3.0 → 1.4.0); the fairness gate is
UNTOUCHED (no gate version bump — every existing rule passes it unchanged):

1. **oneLetterFrom family (TERM-003 revision, FIELD-006/007 widening):** new rule kind
   `oneLetterFrom` with `value` = a 4-letter seed; answers are same-length words differing
   at exactly one position, so the seed is never its own answer. Build-time enumeration
   (`groupWordsBySingleLetter`) uses wildcard buckets (`<i>:prefix*suffix`) for O(n·len)
   adjacency over 4-letter corpus words; runtime membership still delegates to the shared
   `matchesRule` predicate, and the build-time agreement proof (soundness + completeness
   over the full corpus) pins the two implementations together. Hash format
   `lowball|oneLetterFrom|<seed>` joins the pipe format; existing rule hashes are
   unchanged, so historical orderings stay stable.
2. **Seed constraint (new, build-tool only):** the seed IS the puzzle prompt, so it must
   be a word a lay player recognises — findable = SCOWL tier ≤ 50, the same bar answers
   must clear. Obscurity lives on the answer side. Additionally, identical
   neighbourhoods from distinct seeds are deduped (lowest GloVe rank, then lowest tier,
   then alphabetical seed kept).
3. **Family rebalance:** the pack rotation grows from three families to four
   (suffix → prefix → contains → oneLetterFrom) at the same TARGET_PUZZLES = 120, i.e.
   40/40/40 → 30/30/30/30. Rejected alternative: growing to 150 — the ~199 KiB pack
   would sit against the 200 KiB REQ-045 ceiling. Display rename is display-only:
   wire id `lowball`, storage keys and pack ids untouched (commit 8c0f76d).

**Supply audit (tools/audit-ladder-supply.ts, kept in-repo as the seed-constraint
record):** 3,128 findable-filtered 4-letter corpus words → 3,045 unique
neighbourhoods → 1,462 in the 10–36 size band → 1,219 with findable seeds → 306 pass
the existing six-criterion gate as-is (fails: answer_count 1,583, no_findable_zero 984,
no_trap 152, findable_count 18, no_ladder 1, par_zero 1) — no gate tuning needed. 83
neighbourhood collisions among 3,128 seeds. Seed-tier histogram of passers:
t10=34 t20=54 t35=134 t40=9 t50=27 (258 findable of 306). The pool's first-letter skew
(e:1 n:1 o:1 vs p:29 s:28 l:27) is morphology, not enumeration bias: common seeds like
"even" (3 neighbours) and "only" (2) fall below the size band, while "team"/"west"
neighbourhoods are all findable and die on the no_findable_zero gate. The a–s clustering
of the 30 shipped seeds is a hash-selection coincidence on that skewed pool, invisible
to players.

**Result:** Shipped pack 1.4.0: 120 categories, 157.5 KiB (down from 172.2 — 4-letter
answers are compact), family composition suffix=30 / prefix=30 / contains=30 /
oneLetterFrom=30, agreement proof OK (0 soundness, 0 completeness violations), all 30
shipped seeds highly recognisable (aces, cats, lens, done, held …). 15 new tests
(runtime mechanics incl. seed exclusion, wildcard-bucket grouping, shipped-pack
regression). REQ count 56 (unchanged), 0 requirements revised, 1 term + 2 fields
widened, 0 new violations.

## Notes carried forward

- RISK-002 remains open by decision, not oversight. The Answer List being the sole runtime
  validator is the direct consequence of ADR-002, which was accepted for a 30x pack-size win.
  The residual exposure is that a Build Tool corpus omission silently mis-rejects a valid word.
  No requirement was authored because the mitigation (cross-validation against a secondary
  wordlist) is a build-pipeline lint, and forcing it into the v1 REQ set would gate delivery on
  sourcing a second corpus. Recorded as accepted residual risk.
- The journeys floor is unmet (4 of 6). An UNDERSIZE-WAIVER is recorded in
  ATOMICITY-REPORT.md and requires user approval before overall PASS is declared.
