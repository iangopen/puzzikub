# Session history

## 2026-11-11 — generator audit (branch `generator-audit`)
- Wrote `GENERATOR_AUDIT.md`: 200 puzzles per archetype and tier, six non-par
  difficulty proxies (`src/lib/difficultyProxy.ts`, `src/lib/generatorAudit.ts`).
- Found runs-to-groups generation at 1.1-1.5 s per build (over the 1 s budget).
  Replaced the L! search in `planValueGroupGoal` with an occupied-row search,
  proven equal to the kept exhaustive original (`valueGroupPlanner.verify.ts`).
- Added a uniqueness gate to runs-to-groups (29% of easy builds had a cheaper
  second solution).
- Recalibrated extreme runs-to-groups to L=8 / par 23.
- Three harness loops (`valueGroupPlanner`, `verifyEngine`, `pairingMin`) treated
  a `null` build as a failure; each was changed to retry, as the generator does.
- Not merged, not deployed. Open leads ranked in `GENERATOR_AUDIT.md` §5.

## 2026-11-11 — trap variety (branch `trap-variety`, off `generator-audit`)
- Probed every candidate variant at the bag level first; shipped only those
  measured unique with dead traps (`GENERATOR_AUDIT.md` §7.2 lists the walls).
- Generalised decoy / red herring / composed into one core each, with named
  proof steps; added mirror + row-order variants to chain.
- Extreme red herring moved to L=7/8 with a middle filler (L2); hard band cut.
- New harness `trapVariants.verify.ts` (118). The new uniqueness step also
  rejected the unshipped `buildComposedAt(8)` with no filler (5 solutions).
- Added 30 exhaustive comparisons each at L=7 and L=8 for the group planner,
  and rejection-rate reporting to the retrying harnesses and the audit.
- Not merged, not deployed.

## 2026-11-11 — merge + deploy, then Library Play fix (branch `library-play-fix`)
- Fast-forwarded `generator-audit` and `trap-variety` into `main` and deployed.
- Wired Library Play through `App` into `PlayScreen` (`savedPuzzle` prop). Par is
  hidden for hand-built puzzles. Added `data-tile-id` test hooks.
- New committed rigs: `verify:library` (37, mutation-tested) and `verify:live` (14).
- First `verify:library` run had 8 failures, all test bugs: Undo keeps `moves`
  by design; the NavBar's bold button was read as the pill; the rack "+" matched
  "+ add row"; generated extreme puzzles can coincide, so F was re-anchored on
  the hand-built puzzle.

## 2026-11-11 — dependency audit (branch `deps-audit`)
- Added `npm run verify` / `verify:full` (`scripts/verify-all.mjs`). The first
  version ran harnesses in parallel and trusted exit codes. It reported 14/14 OK
  while redherring and cutpoint had failed timing budgets. Fixed: sequential
  timed harnesses, and failures read from summary lines.
- `npm audit fix` (no --force): 18 → 10 findings; 12 of 13 GitHub alerts fixed.
  minimatch (eslint 10 chain, major bump) is left and documented.

## 2026-11-11 — repo polish (branch `repo-polish`)
- Real README with screenshots (`scripts/screenshots.mjs`); quick-start proven
  in a fresh clone.
- DarkVeil credited after reading the React Bits license (MIT + Commons Clause)
  and ogl's (Unlicense).
- Lint 8 → 0 and added to `npm run verify`.

## 2026-12-22 — search generator (branch `search-generator`)
- Reproduced the outside audit (three-rule trick 400/400 in every tier; extreme 27
  shapes, 3 boards), then added `searchGenerator.ts` behind `?forceArchetype=search`.
- First par planner passed every replay but was beaten by one move on 11 of 107
  puzzles by an independent search. Replay proves par is reachable, not that it is low.
- The browser playthrough found par changing with the order the goal was listed in
  (14 against 13). Fixed by sorting the goal sets and tripling the search.
- The literal trick missed a natural extension (two groups per value) that solved
  about one search puzzle in eight. The generator gates on the stronger rule.

## 2026-12-23 — search generator, second pass (branch `search-generator`)
- New audit measures: free rack tiles, split rows, row combinations. First sample read
  low against the review (57% against 68%); 1,000 puzzles settled it at 65%.
- Replaced "60 random racks per goal" with one exact-cover search that leaves K tiles
  over. It covers every rack and board in about 1 ms, so M could go from 20 to 60.
- Expected the 30% shared-row rule to become redundant; measured that it does not. Kept.
- Ported the ascending-run rule, the memo-key fix and the sticky rack from the tiers branch.
- `verify-search.mjs` once counted 12 moves for a par of 13: it had measured one puzzle's
  fit and then played a taller one whose last rows were under the sticky rack. Reproduced
  on purpose, then fixed by measuring the puzzle that is played.
- The memo-key fix broke redherring's 5 ms budget. Two guesses (build the key later, drop
  the neighbour loop) gave nothing and were reverted; the profile pointed at
  `lineCanCover`, which was fixed without touching the budget.
- Not merged, not deployed, not played by a person.

## 2026-12-23 — par corrected (branch `search-generator`)
- Reproduced the review first: a shorter route existed on 99 of 100 hard and all extreme
  template puzzles. Builders plan for one kind of layout; par now comes from one search in
  `generatePuzzle`, whatever the builder.
- One planner run missed the best route on 23 of 76 medium puzzles. More steps hardly
  helped; a reward for goal cells on occupied cells and less heat did.
- Six long searches left hard and extreme at 5-6% beaten, on the limit. Sixteen short ones
  cost the same and brought it to 0-3%.
- Not merged, not deployed. The live site shows the old numbers.
