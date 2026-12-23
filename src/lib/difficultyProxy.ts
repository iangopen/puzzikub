/**
 * Solving-difficulty proxies that are NOT par. Pure module, no React.
 *
 * Par counts moves. These count what a player has to THINK about, on the bag
 * (board + rack tiles, positions ignored) and on the starting board. Every
 * function is duplicate-safe (m<=2): bags are held as per-label counts, and
 * sets/partitions are compared by LABEL, so the two copies of a tile are
 * interchangeable — which is how a player sees them.
 *
 * What each proxy captures and misses is documented in GENERATOR_AUDIT.md;
 * none of them is a measurement of human difficulty.
 */
import { type Tile, type Grid, makeTile } from '../types'
import { solveBagM2 } from './solver'
import { isValidRun, isValidGroup } from './validator'

const COLORS: Tile['c'][] = ['r', 'b', 'a', 'k']
const NV = 14 // values 1..13, index 0 unused
export type Counts = Int8Array // index = n * 4 + colourIndex
/** A set as sorted label indices. */
export type LSet = number[]

export const idxOf = (t: Tile): number => t.n * 4 + COLORS.indexOf(t.c)

export function countsOf(bag: Tile[]): Counts {
  const cnt = new Int8Array(NV * 4)
  for (const t of bag) cnt[idxOf(t)]++
  return cnt
}

function tilesOf(cnt: Counts): Tile[] {
  const out: Tile[] = []
  for (let i = 4; i < cnt.length; i++)
    for (let k = 0; k < cnt[i]; k++) out.push(makeTile(i >> 2, COLORS[i & 3], k))
  return out
}

const total = (cnt: Counts): number => cnt.reduce((a, b) => a + b, 0)

function solvable(cnt: Counts): boolean {
  const tiles = tilesOf(cnt)
  return tiles.length > 0 && solveBagM2(tiles).solvable
}

/** Every label-distinct valid set containing label `idx`, formable from `cnt`. */
export function setsContaining(cnt: Counts, idx: number): LSet[] {
  const out: LSet[] = []
  const n = idx >> 2
  const c = idx & 3
  let lo = n
  while (lo > 1 && cnt[(lo - 1) * 4 + c] > 0) lo--
  let hi = n
  while (hi < 13 && cnt[(hi + 1) * 4 + c] > 0) hi++
  for (let a = lo; a <= n; a++)
    for (let b = Math.max(n, a + 2); b <= hi; b++) {
      const run: number[] = []
      for (let v = a; v <= b; v++) run.push(v * 4 + c)
      out.push(run)
    }
  const others: number[] = []
  for (let k = 0; k < 4; k++) if (k !== c && cnt[n * 4 + k] > 0) others.push(n * 4 + k)
  for (let i = 0; i < others.length; i++)
    for (let j = i + 1; j < others.length; j++) out.push([idx, others[i], others[j]].sort((x, y) => x - y))
  if (others.length === 3) out.push([idx, ...others].sort((x, y) => x - y))
  return out
}

/** Every label-distinct valid set formable from the bag. */
function allSets(cnt: Counts): LSet[] {
  const seen = new Map<string, LSet>()
  for (let i = 4; i < cnt.length; i++) {
    if (cnt[i] === 0) continue
    for (const s of setsContaining(cnt, i)) seen.set(s.join(','), s)
  }
  return [...seen.values()]
}

const apply = (cnt: Counts, s: LSet, d: number): void => { for (const i of s) cnt[i] += d }
const formable = (cnt: Counts, s: LSet): boolean => s.every(i => cnt[i] > 0)

/** A fixed total order on sets (by content), used to count {A,B} once. */
export function setOrder(a: LSet, b: LSet): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i]
  return a.length - b.length
}

/**
 * PROXY 1 — STRICT PARTITION COUNT. Label-distinct partitions of the bag into
 * valid sets, capped. The smallest remaining label must be covered next; when a
 * label has two copies, the second copy's set must not come before the first's
 * in `setOrder`, so {A,B} is not counted again as {B,A}.
 *
 * BUG FIXED in the uniqueness/tier session: that rule used to compare POSITIONS
 * in the candidate list, but the list is rebuilt after the first copy's set is
 * removed, so the positions meant different sets. On bags with duplicate tiles
 * it undercounted, sometimes to 0 for a solvable bag (found by
 * uniqueness.verify.ts section 4: 17 of 3971 random bags). Bags without
 * duplicates were never affected.
 *
 * This counts a run of six and the same tiles as two runs of three as TWO
 * partitions. For "does this puzzle have one answer" use `distinctSolutions`
 * (generator-uniqueness-tiers branch); here a cut run counts as a second answer.
 */
export function partitionCount(bag: Tile[], cap = 1000): number {
  return eachPartition(bag, cap, () => {})
}

/** The partitions themselves, up to `cap`. */
export function partitions(bag: Tile[], cap: number): LSet[][] {
  const out: LSet[][] = []
  eachPartition(bag, cap, p => out.push([...p]))
  return out
}

/** Visit up to `cap` partitions and return how many there were. `visit` gets a live array. */
function eachPartition(bag: Tile[], cap: number, visit: (p: LSet[]) => void): number {
  const cnt = countsOf(bag)
  const cur: LSet[] = []
  let found = 0
  const rec = (from: number, lastIdx: number, lastSet: LSet | null): void => {
    if (found >= cap) return
    let i = from
    while (i < cnt.length && cnt[i] === 0) i++
    if (i === cnt.length) { found++; visit(cur); return }
    for (const s of setsContaining(cnt, i)) {
      // The smallest label can only START a run — nothing below it remains.
      if (s[0] !== i) continue
      if (i === lastIdx && lastSet && setOrder(s, lastSet) < 0) continue
      apply(cnt, s, -1)
      cur.push(s)
      rec(i, i, s)
      cur.pop()
      apply(cnt, s, +1)
      if (found >= cap) return
    }
  }
  rec(4, -1, null)
  return found
}

export interface TrapDensity {
  /** Label-distinct valid sets formable from the bag (the "plausible" commitments). */
  plausible: number
  /** Of those, how many appear in NO solution: commit to one and the rest is unsolvable. */
  dead: number
}

/**
 * PROXY 2 — TRAP DENSITY. Of every valid set a player could assemble from the
 * tiles in front of them, what fraction is a dead end?
 */
export function trapDensity(bag: Tile[]): TrapDensity {
  const cnt = countsOf(bag)
  const n = total(cnt)
  const sets = allSets(cnt)
  let dead = 0
  for (const s of sets) {
    if (s.length === n) continue
    apply(cnt, s, -1)
    if (!solvable(cnt)) dead++
    apply(cnt, s, +1)
  }
  return { plausible: sets.length, dead }
}

export interface Cascade {
  /** Rounds of myopic deduction completed. */
  depth: number
  /** Myopic reasoning ran out of forced tiles before the bag was empty. */
  stalled: boolean
  /** Fraction of tiles myopic reasoning placed before stalling (1 = solved). */
  resolved: number
  /** Fraction of tiles with exactly one candidate set at move zero. */
  forcedAtZero: number
  /** Tiles still ambiguous (>=2 candidate sets) at the start of each round. */
  ambiguous: number[]
}

/**
 * PROXY 3 — MYOPIC CASCADE (the chain archetype's local model, generalised to
 * m=2). A tile is determined when exactly ONE valid set containing it can
 * still be formed, ignoring whether the remainder stays solvable. Each round
 * commits every determined set, which is what unlocks the next round.
 */
export function myopicCascade(bag: Tile[]): Cascade {
  const cnt = countsOf(bag)
  const n = total(cnt)
  const ambiguous: number[] = []
  let depth = 0
  let forcedAtZero = 0
  for (let guard = 0; guard < 80 && total(cnt) > 0; guard++) {
    const forced = new Map<string, LSet>()
    let amb = 0
    let forcedTiles = 0
    for (let i = 4; i < cnt.length; i++) {
      if (cnt[i] === 0) continue
      const cands = setsContaining(cnt, i)
      if (cands.length === 1) { forced.set(cands[0].join(','), cands[0]); forcedTiles += cnt[i] }
      else if (cands.length >= 2) amb += cnt[i]
    }
    ambiguous.push(amb)
    if (depth === 0) forcedAtZero = forcedTiles / n
    if (forced.size === 0) return { depth, stalled: true, resolved: 1 - total(cnt) / n, forcedAtZero, ambiguous }
    for (const s of forced.values()) if (formable(cnt, s)) apply(cnt, s, -1)
    depth++
  }
  return { depth, stalled: total(cnt) > 0, resolved: 1 - total(cnt) / n, forcedAtZero, ambiguous }
}

/**
 * PROXY 4 — GUESSWORK COST. A solver with no insight: pick a random remaining
 * tile, commit a random valid set containing it, back out when stuck. Returns
 * the number of commitments UNDONE before the first full solution, averaged
 * over `trials` random orders (each capped at `nodeCap` commitments).
 */
export function guessworkCost(bag: Tile[], trials = 20, nodeCap = 20_000): { mean: number; median: number; capped: number } {
  const results: number[] = []
  let capped = 0
  for (let t = 0; t < trials; t++) {
    const cnt = countsOf(bag)
    let undone = 0
    let nodes = 0
    let hitCap = false
    const rec = (): boolean => {
      const live: number[] = []
      for (let i = 4; i < cnt.length; i++) if (cnt[i] > 0) live.push(i)
      if (live.length === 0) return true
      const pick = live[Math.floor(Math.random() * live.length)]
      const cands = setsContaining(cnt, pick)
      for (let i = cands.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        ;[cands[i], cands[j]] = [cands[j], cands[i]]
      }
      for (const s of cands) {
        if (++nodes > nodeCap) { hitCap = true; return false }
        apply(cnt, s, -1)
        if (rec()) return true
        apply(cnt, s, +1)
        undone++
        if (hitCap) return false
      }
      return false
    }
    rec()
    if (hitCap) capped++
    results.push(undone)
  }
  const sorted = [...results].sort((a, b) => a - b)
  return {
    mean: results.reduce((a, b) => a + b, 0) / trials,
    median: sorted[Math.floor(trials / 2)],
    capped,
  }
}

export interface BoardTraps {
  /** Maximal horizontal segments on the starting board (each is a valid set). */
  rows: number
  /** Segments that survive intact in NO solution: the player must break them. */
  rowsMustBreak: number
  /** Rack tiles that visibly extend a board set (run end, or 4th colour of a group). */
  tempting: number
  /** Of those, the ones whose extension is a dead end. */
  temptingDead: number
}

/**
 * PROXY 5 — BOARD TRAPS. The two things a player sees at move zero: finished-
 * looking rows, and rack tiles that fit on the end of one.
 */
export function boardTraps(grid: Grid, rack: Tile[]): BoardTraps {
  const segs: Tile[][] = []
  for (const row of grid) {
    let cur: Tile[] = []
    for (const t of [...row, null]) {
      if (t) cur.push(t)
      else { if (cur.length) segs.push(cur); cur = [] }
    }
  }
  const bag = [...segs.flat(), ...rack]
  const deadWithout = (set: Tile[]): boolean => {
    const ids = new Set(set.map(t => t.id))
    const rest = bag.filter(t => !ids.has(t.id))
    return rest.length > 0 && !solveBagM2(rest).solvable
  }
  let rowsMustBreak = 0
  for (const s of segs) if (deadWithout(s)) rowsMustBreak++
  let tempting = 0
  let temptingDead = 0
  for (const t of rack) {
    const fits = segs.filter(s => isValidRun([...s, t]) || isValidGroup([...s, t]))
    if (fits.length === 0) continue
    tempting++
    if (fits.every(s => deadWithout([...s, t]))) temptingDead++
  }
  return { rows: segs.length, rowsMustBreak, tempting, temptingDead }
}

export interface TechniqueLadder {
  /** Deduction steps taken at each technique level, [L0, L1, L2, L3]. */
  steps: [number, number, number, number]
  /** Hardest technique the puzzle needed (0-3). */
  maxLevel: number
}

/**
 * PROXY 6 — TECHNIQUE LADDER, the analogue of a sudoku grader. The bag is
 * solved one committed set at a time, always using the weakest technique that
 * makes progress:
 *
 *   L0  single     a tile has exactly one valid set it can still join
 *   L1  stranding  all but one of a tile's sets, if committed, would leave
 *                  some other tile with no set at all
 *   L2  chain      all but one of a tile's sets, if committed and followed by
 *                  forced singles, runs into a stranded tile
 *   L3  oracle     none of the above works: the step needs deeper search (or,
 *                  when the bag has several solutions, is a free choice)
 *
 * Every elimination is sound, so the walk always ends in a real solution.
 */
export function techniqueLadder(bag: Tile[]): TechniqueLadder {
  const cnt = countsOf(bag)
  const steps: [number, number, number, number] = [0, 0, 0, 0]

  const labels = (): number[] => {
    const out: number[] = []
    for (let i = 4; i < cnt.length; i++) if (cnt[i] > 0) out.push(i)
    return out
  }
  const stranded = (): boolean => labels().some(i => setsContaining(cnt, i).length === 0)
  /** Commit forced singles until none remain; true if a tile ends up stranded. */
  const singlesContradict = (): boolean => {
    const undo: LSet[] = []
    let bad = false
    for (;;) {
      if (stranded()) { bad = true; break }
      let forced: LSet | null = null
      for (const i of labels()) {
        const c = setsContaining(cnt, i)
        if (c.length === 1) { forced = c[0]; break }
      }
      if (!forced) break
      apply(cnt, forced, -1)
      undo.push(forced)
    }
    for (const s of undo) apply(cnt, s, +1)
    return bad
  }
  const survivors = (i: number, level: 1 | 2): LSet[] =>
    setsContaining(cnt, i).filter(s => {
      apply(cnt, s, -1)
      const bad = level === 1 ? stranded() : singlesContradict()
      apply(cnt, s, +1)
      return !bad
    })

  while (total(cnt) > 0) {
    let pick: LSet | null = null
    let level = 0
    for (const i of labels()) {
      const c = setsContaining(cnt, i)
      if (c.length === 1) { pick = c[0]; break }
    }
    for (const lv of [1, 2] as const) {
      if (pick) break
      for (const i of labels()) {
        const c = survivors(i, lv)
        if (c.length === 1) { pick = c[0]; level = lv; break }
      }
    }
    if (!pick) {
      level = 3
      for (const s of allSets(cnt)) {
        apply(cnt, s, -1)
        const ok = total(cnt) === 0 || solvable(cnt)
        apply(cnt, s, +1)
        if (ok) { pick = s; break }
      }
      if (!pick) break // unsolvable bag: nothing to grade
    }
    apply(cnt, pick, -1)
    steps[level]++
  }
  return { steps, maxLevel: steps[3] ? 3 : steps[2] ? 2 : steps[1] ? 1 : 0 }
}

/**
 * How much reasoning it takes to see that committing `committed` is a mistake.
 *   0  it is not a mistake: the remainder is still solvable
 *   1  some remaining tile is left with no set at all (visible at once)
 *   2  no tile is stranded yet, but following forced singles strands one
 *   3  the remainder is unsolvable, yet neither of the above shows it
 * The trap layers' "tempting" commitments are graded with this: depth 1 is a
 * trap that announces itself, depth 2+ only fails after a further forced step.
 */
export function refutationDepth(bag: Tile[], committed: Tile[]): 0 | 1 | 2 | 3 {
  const ids = new Set(committed.map(t => t.id))
  const rest = bag.filter(t => !ids.has(t.id))
  if (rest.length === 0 || solveBagM2(rest).solvable) return 0
  const cnt = countsOf(rest)
  const live = (): number[] => {
    const out: number[] = []
    for (let i = 4; i < cnt.length; i++) if (cnt[i] > 0) out.push(i)
    return out
  }
  const stranded = (): boolean => live().some(i => setsContaining(cnt, i).length === 0)
  if (stranded()) return 1
  for (;;) {
    let forced: LSet | null = null
    for (const i of live()) {
      const c = setsContaining(cnt, i)
      if (c.length === 1) { forced = c[0]; break }
    }
    if (!forced) return 3
    apply(cnt, forced, -1)
    if (stranded()) return 2
  }
}

/** Rule 3 of the trick may lift out at most this many 3-tile runs. */
export const TRICK_MAX_RUNS = 4

/**
 * PROXY 7 — THE THREE-RULE TRICK (outside audit of d79e741). A fixed recipe that
 * needs no thought about the particular puzzle:
 *
 *   1. if every colour splits into runs on its own, do that;
 *   2. otherwise turn every value into one full group;
 *   3. tiles whose value cannot form a group go into a 3-tile run first, then
 *      rule 2. Every such tile tries every 3-tile run containing it, up to
 *      TRICK_MAX_RUNS runs in total.
 *
 * Returns true if the recipe solves the bag. A puzzle it solves can be cleared
 * by someone who learned the recipe once. False does NOT mean "hard": it only
 * means this one recipe fails.
 *
 * `groupsPerValue` = 1 is the audit's rule. 2 also lets a value holding six to
 * eight tiles become TWO full groups, which is what someone who knows the recipe
 * would do when they meet duplicates. No shipped bag has such a value, so both
 * give the same answer there; of search puzzles that passed the literal rule, 2
 * solved about one in eight, so searchGenerator.ts gates on 2.
 */
export function solvedByTrick(bag: Tile[], groupsPerValue: 1 | 2 = 1): boolean {
  if (bag.length === 0) return false
  // Rule 1. One colour admits no group, so solvable = splits into runs.
  if (COLORS.every(c => {
    const own = bag.filter(t => t.c === c)
    return own.length === 0 || solveBagM2(own).solvable
  })) return true

  const cnt = countsOf(bag)
  const rec = (runsLeft: number): boolean => {
    // The first value whose remaining tiles are not one full group.
    let v = 1
    let dup = -1
    for (; v < NV; v++) {
      let distinct = 0
      let here = 0
      dup = -1
      for (let k = 0; k < 4; k++) {
        const n = cnt[v * 4 + k]
        here += n
        if (n > 0) distinct++
        if (n > 1) dup = k
      }
      if (distinct === 0 || (distinct >= 3 && dup < 0)) continue
      if (groupsPerValue === 2 && here >= 6) continue // two groups; at most two copies of each colour
      break
    }
    if (v === NV) return true // rule 2 finishes every value
    if (runsLeft === 0) return false
    // Some tile here must leave in a run. If the value has two copies of one
    // colour, one copy of it must; otherwise there are under 3 colours and all
    // of them must, so trying one loses nothing.
    let k = dup
    if (k < 0) { k = 0; while (cnt[v * 4 + k] === 0) k++ }
    for (let a = Math.max(1, v - 2); a <= Math.min(v, 11); a++) {
      const run = [a * 4 + k, (a + 1) * 4 + k, (a + 2) * 4 + k]
      if (!formable(cnt, run)) continue
      apply(cnt, run, -1)
      const ok = rec(runsLeft - 1)
      apply(cnt, run, +1)
      if (ok) return true
    }
    return false
  }
  return rec(TRICK_MAX_RUNS)
}

/** How many valid sets contain label `i`: setsContaining(cnt, i).length, without building them. */
function countSets(cnt: Counts, i: number): number {
  const n = i >> 2
  const c = i & 3
  let lo = n
  while (lo > 1 && cnt[(lo - 1) * 4 + c] > 0) lo--
  let hi = n
  while (hi < 13 && cnt[(hi + 1) * 4 + c] > 0) hi++
  let out = 0
  for (let a = lo; a <= n; a++) out += Math.max(0, hi - Math.max(n, a + 2) + 1)
  let others = 0
  for (let k = 0; k < 4; k++) if (k !== c && cnt[n * 4 + k] > 0) others++
  return out + (others === 3 ? 4 : others === 2 ? 1 : 0)
}

/**
 * PROXY 8 — CAREFUL PLAYER. ***A PROXY. IT HAS NOT BEEN CHECKED AGAINST PEOPLE.***
 *
 * Unlike the guesswork solver (proxy 4) this one looks before it commits: it
 * always works on the tile with the FEWEST sets it could join (ties broken at
 * random), tries those sets in random order, and backs out the moment any tile
 * on the table has no set left. The score is the number of commitments undone
 * before the puzzle is solved, averaged over `trials` runs. 0 = never wrong.
 *
 * It sees the bag only: not the layout, not the planning that par measures, and
 * it never learns a pattern, so a repetitive puzzle scores the same every time.
 */
export function carefulPlayerCost(bag: Tile[], trials = 40, nodeCap = 20_000): { mean: number; capped: number } {
  const cnt = countsOf(bag)
  const labels = [...new Set(bag.map(idxOf))]
  let undone = 0
  let nodes = 0
  let capped = 0
  /** Fewest-sets label, -1 = table empty, -2 = some tile has no set. */
  const pick = (): number => {
    let best = -1
    let bestN = Infinity
    let ties = 0
    for (const i of labels) {
      if (cnt[i] === 0) continue
      const n = countSets(cnt, i)
      if (n === 0) return -2
      if (n < bestN) { bestN = n; best = i; ties = 1 }
      else if (n === bestN && Math.random() * ++ties < 1) best = i
    }
    return best
  }
  /** 1 solved, 0 dead end, -1 node cap. */
  const rec = (): 1 | 0 | -1 => {
    const i = pick()
    if (i === -1) return 1
    if (i === -2) return 0
    const cands = setsContaining(cnt, i)
    for (let a = cands.length - 1; a > 0; a--) {
      const b = Math.floor(Math.random() * (a + 1))
      ;[cands[a], cands[b]] = [cands[b], cands[a]]
    }
    for (const s of cands) {
      if (++nodes > nodeCap) return -1
      apply(cnt, s, -1)
      const r = rec()
      apply(cnt, s, +1)
      if (r !== 0) return r
      undone++
    }
    return 0
  }
  for (let t = 0; t < trials; t++) {
    nodes = 0
    if (rec() === -1) capped++
  }
  return { mean: undone / trials, capped }
}

/** One partition of the bag into valid sets, or null if there is none. For a bag
 * with partitionCount 1 this is THE goal; otherwise long sets are preferred, so a
 * run of six is not reported as three and three. */
export function onePartition(bag: Tile[]): LSet[] | null {
  const cnt = countsOf(bag)
  const cur: LSet[] = []
  const rec = (from: number): boolean => {
    let i = from
    while (i < cnt.length && cnt[i] === 0) i++
    if (i === cnt.length) return true
    for (const s of setsContaining(cnt, i).sort((a, b) => b.length - a.length)) {
      if (s[0] !== i) continue
      apply(cnt, s, -1)
      cur.push(s)
      if (rec(i)) return true
      cur.pop()
      apply(cnt, s, +1)
    }
    return false
  }
  return rec(4) ? cur : null
}

/** The standing rows of a board as label sets (one per horizontal segment). */
export function rowSets(grid: Grid): LSet[] {
  const out: LSet[] = []
  for (const row of grid) {
    let cur: LSet = []
    for (const t of [...row, null]) {
      if (t) cur.push(idxOf(t))
      else { if (cur.length) out.push(cur.sort((a, b) => a - b)); cur = [] }
    }
  }
  return out
}

export interface BoardWork {
  /** Rack tiles that finish a row: added to some starting row they give exactly a goal set. */
  free: number
  /** Starting rows. */
  rows: number
  /** Rows whose tiles are not all inside one goal set, so the player must break them. */
  split: number
  /** rowCombinations(rows, split). */
  combinations: number
}

/** For each starting row: must it be broken? */
export const splitRows = (rows: LSet[], goal: LSet[]): boolean[] =>
  rows.map(r => !goal.some(g => r.every(x => g.includes(x))))

/** Rack labels that finish a row the moment they are dropped on it. */
export function freeRackTiles(rows: LSet[], rack: LSet, goal: LSet[]): LSet {
  const goals = new Set(goal.map(s => s.join()))
  return rack.filter(x => rows.some(r => goals.has([...r, x].sort((a, b) => a - b).join())))
}

/**
 * Roughly how many choices of rows to break a player tries, fewest rows first,
 * before reaching the right one: C(n,0) + ... + C(n,k-1) + C(n,k)/2.
 */
export function rowCombinations(n: number, k: number): number {
  let sum = 0
  let c = 1 // C(n, i)
  for (let i = 0; i < k; i++) { sum += c; c = c * (n - i) / (i + 1) }
  return sum + c / 2
}

/**
 * PROXY 9 — BOARD WORK. The careful player (proxy 8) looks at the bag alone, so
 * it cannot see that the starting board gives part of the answer away. This one
 * compares the board with the goal. It has NOT been checked on people either.
 */
export function boardWork(rows: LSet[], rack: LSet, goal: LSet[]): BoardWork {
  const split = splitRows(rows, goal).filter(Boolean).length
  return { free: freeRackTiles(rows, rack, goal).length, rows: rows.length, split, combinations: rowCombinations(rows.length, split) }
}

/**
 * LOCAL FLIP: the same three consecutive values in three or more colours are runs
 * on the board and groups in the goal, or the other way round, and every board
 * row involved has to be split. A player who knows that pattern can turn the
 * block over without thinking about the rest of the board. A row or goal set may
 * be longer than the block (a run 4-8 covers 5-6-7).
 *
 * Returns the number of split rows in the largest such block, or 0. Recorded by
 * the play-test, not used to choose puzzles: whether it makes them easier is
 * what the play-test should show.
 */
export function localFlipRows(rows: LSet[], goal: LSet[]): number {
  const isSplit = splitRows(rows, goal)
  const split = rows.filter((_, i) => isSplit[i])
  const isGroup = (s: LSet): boolean => s[0] >> 2 === s[1] >> 2
  /** Most colours for which v..v+2 is a run in `runs` and in a group of `groups` at each value. */
  const colours = (runs: LSet[], groups: LSet[]): number => {
    let most = 0
    for (let v = 1; v <= 11; v++) {
      const inRun = [0, 1, 2, 3].filter(c => runs.some(s => !isGroup(s) && [v, v + 1, v + 2].every(n => s.includes(n * 4 + c))))
      const at = (n: number): LSet[] => groups.filter(s => isGroup(s) && s[0] >> 2 === n)
      for (const a of at(v)) for (const b of at(v + 1)) for (const d of at(v + 2)) {
        const shared = inRun.filter(c => a.includes(v * 4 + c) && b.includes((v + 1) * 4 + c) && d.includes((v + 2) * 4 + c))
        most = Math.max(most, shared.length)
      }
    }
    return most
  }
  const runRows = colours(split, goal) // one row per colour
  const groupRows = colours(goal, split) >= 3 ? 3 : 0 // one row per value
  return Math.max(runRows >= 3 ? runRows : 0, groupRows)
}

const MIRRORS = [false, true]
const COLOR_MAPS: number[][] = []
for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) for (let c = 0; c < 4; c++) for (let d = 0; d < 4; d++)
  if (new Set([a, b, c, d]).size === 4) COLOR_MAPS.push([a, b, c, d])

/**
 * SHAPE: what is left of a puzzle once row order, value shift, 1-13 mirroring
 * and colour names are ignored. Two puzzles with one shape are the same puzzle
 * to a player who has solved either. `rack` empty = the shape of the board alone.
 */
export function shapeSig(grid: Grid, rack: Tile[]): string {
  const segs: Tile[][] = []
  for (const row of grid) {
    let cur: Tile[] = []
    for (const t of [...row, null]) {
      if (t) cur.push(t)
      else { if (cur.length) segs.push(cur); cur = [] }
    }
  }
  let best = ''
  for (const mirror of MIRRORS) {
    const val = (t: Tile): number => (mirror ? 14 - t.n : t.n)
    const min = Math.min(...[...segs.flat(), ...rack].map(val))
    for (const map of COLOR_MAPS) {
      const code = (t: Tile): string => String.fromCharCode(97 + val(t) - min) + map[COLORS.indexOf(t.c)]
      const set = (ts: Tile[]): string => ts.map(code).sort().join('')
      const s = `${segs.map(set).sort().join('/')}|${set(rack)}`
      if (best === '' || s < best) best = s
    }
  }
  return best
}
