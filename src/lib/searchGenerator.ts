/**
 * searchGenerator.ts — puzzles found by SEARCH instead of built from a template.
 * Pure module, no React. Dev-only so far: reachable through ?forceArchetype=search.
 *
 * Every shipped archetype is a hand-built pattern, and one three-rule recipe
 * solves all of them (solvedByTrick in difficultyProxy.ts). This generator draws
 * irregular puzzles and keeps only the ones that recipe fails on:
 *
 *   a. draw a random goal of N valid sets, runs and groups mixed;
 *   b. keep it only if the bag has exactly ONE partition, and the trick fails
 *      (including its two-groups-per-value extension);
 *   c. for random racks of K tiles, find the starting board (a partition of the
 *      other tiles) that shares the fewest sets with the goal, and refuse it if
 *      it shares too many. A few finished rows are wanted: the player has to
 *      work out which rows to leave alone;
 *   d. refuse a rack that is a set by itself and any win without moving a tile;
 *   e. collect M survivors, score each with carefulPlayerCost, keep the hardest.
 *
 * The score is a proxy that has NOT been checked against people.
 */
import { type Tile, type Grid, type Difficulty, makeTile } from '../types'
import { existsNoRelocationWin, formsValidSetAlone } from './archetypes'
import { carefulPlayerCost, countsOf, partitionCount, setOrder, setsContaining, solvedByTrick, type LSet } from './difficultyProxy'
import type { Drop } from './mixedGoalPlanner'
import { INITIAL_PLAY_STATE, playReducer, type PlayState } from './playReducer'
import { planSetGoal } from './setGoalPlanner'

export interface SearchParams {
  /** Sets in the goal. */
  N: number
  /** Tiles on the rack. */
  K: number
  /** Surviving candidates to score; the hardest one is returned. */
  M: number
}

/** Hard and extreme only. Every other tier returns null, like the trap layers. */
export const SEARCH_PARAMS: Partial<Record<Difficulty, SearchParams>> = {
  hard: { N: 8, K: 3, M: 20 },
  extreme: { N: 10, K: 4, M: 20 },
}

const COLORS: Tile['c'][] = ['r', 'b', 'a', 'k']
const RACKS_PER_GOAL = 60
/** Nodes per starting-board search. A cut-off search still returns a real board. */
const START_NODES = 3000
/** Goals drawn before giving up, so a build always ends. */
const MAX_GOALS = 60_000
/** A set never holds more than five tiles: six in a row is also three and three,
 * so a longer run in the goal could not be the only partition. The starting
 * board follows the same rule, which keeps every board seven columns wide. */
const MAX_RUN = 5
const COLS = MAX_RUN + 2

/** Starting rows that may already be goal rows: 30% of N, and at least one. */
export const maxShared = (N: number): number => Math.max(1, Math.floor(0.3 * N))

/** Why candidates were refused, since the last reset. Read by the audit. */
export const searchStats = {
  /** Goals drawn / goals that survived every check. */
  goals: 0, survivors: 0, racks: 0,
  // goals refused
  notUnique: 0, trick: 0, noRack: 0,
  // racks refused
  rackAlone: 0, noStart: 0, tooShared: 0, noRelocationWin: 0, relocationBudget: 0,
  // finished puzzles refused
  parReplay: 0,
}
export function resetSearchStats(): void {
  for (const k of Object.keys(searchStats) as (keyof typeof searchStats)[]) searchStats[k] = 0
}

const int = (n: number): number => Math.floor(Math.random() * n)
function shuffle<T>(xs: readonly T[]): T[] {
  const a = [...xs]
  for (let i = a.length - 1; i > 0; i--) { const j = int(i + 1); [a[i], a[j]] = [a[j], a[i]] }
  return a
}

/** N random sets, runs and groups about half each, no tile used more than twice. */
function drawGoal(N: number): LSet[] {
  const cnt = new Int8Array(56)
  const out: LSet[] = []
  while (out.length < N) {
    let s: LSet
    if (Math.random() < 0.5) {
      const len = 3 + int(MAX_RUN - 2)
      const from = 1 + int(14 - len)
      const c = int(4)
      s = Array.from({ length: len }, (_, i) => (from + i) * 4 + c)
    } else {
      const v = 1 + int(13)
      const skip = Math.random() < 0.5 ? int(4) : -1
      s = [0, 1, 2, 3].filter(c => c !== skip).map(c => v * 4 + c)
    }
    if (s.some(i => cnt[i] >= 2)) continue
    for (const i of s) cnt[i]++
    out.push(s)
  }
  return out
}

/**
 * The partition of `cnt` into valid sets that has the fewest sets in common with
 * `goal`, or null if there is none. Branch and bound on the shared count;
 * candidate order is random so ties are not always broken the same way.
 */
function leastSharedStart(cnt: Int8Array, goal: LSet[]): { sets: LSet[]; shared: number } | null {
  const left = new Map<string, number>() // goal sets not matched yet
  for (const s of goal) left.set(s.join(), (left.get(s.join()) ?? 0) + 1)
  const cur: LSet[] = []
  let best: LSet[] | null = null
  let bestShared = Infinity
  let nodes = 0
  const rec = (from: number, shared: number, lastIdx: number, last: LSet | null): void => {
    let i = from
    while (i < cnt.length && cnt[i] === 0) i++
    if (i === cnt.length) { best = [...cur]; bestShared = shared; return }
    for (const s of shuffle(setsContaining(cnt, i))) {
      if (s[0] !== i || s.length > MAX_RUN) continue
      if (i === lastIdx && last && setOrder(s, last) < 0) continue // {A,B} = {B,A}
      if (++nodes > START_NODES) return
      const key = s.join()
      const hit = (left.get(key) ?? 0) > 0
      if (shared + (hit ? 1 : 0) >= bestShared) continue
      for (const x of s) cnt[x]--
      if (hit) left.set(key, left.get(key)! - 1)
      cur.push(s)
      rec(i, shared + (hit ? 1 : 0), i, s)
      cur.pop()
      if (hit) left.set(key, left.get(key)! + 1)
      for (const x of s) cnt[x]++
      if (bestShared === 0) return
    }
  }
  rec(4, 0, -1, null)
  return best ? { sets: best, shared: bestShared } : null
}

export interface SearchBuild {
  grid: Grid
  rack: Tile[]
  allTiles: Tile[]
  /** Par: the length of `witness`, replayed through the real reducer to a win. */
  minMoves: number
  /** The only partition of the tiles, as label tiles (ids are not the board's). */
  goalSets: Tile[][]
  /** A real route to a win in `minMoves` drops. */
  witness: Drop[]
  /** Starting rows that are already goal rows. */
  shared: number
  /** Careful-player score used to pick this puzzle (proxy, not checked on people). */
  score: number
}

/** Play `drops` through the reducer the app itself uses. */
export function replay(grid: Grid, rack: Tile[], drops: Drop[]): PlayState {
  let state = playReducer(INITIAL_PLAY_STATE, {
    type: 'LOAD',
    puzzle: { id: '', name: '', diff: 'hard', grid, rack, optimalMoves: 0, generated: true },
  })
  for (const d of drops) {
    state = playReducer(state, {
      type: 'DROP',
      src: d.from === 'rack'
        ? { from: 'rack', rackIdx: state.rack.findIndex(t => t.id === d.key) }
        : { from: 'grid', row: d.r, col: d.c },
      target: { to: 'grid', row: d.tr, col: d.tc },
    })
  }
  return state
}

const toTile = (i: number): Tile => makeTile(i >> 2, COLORS[i & 3])

/** Lay the starting sets one per row from column 1, in random order. */
function layOut(start: LSet[], rack: LSet, rows: number): { grid: Grid; rack: Tile[] } {
  const copies = new Map<number, number>()
  const mint = (i: number): Tile => {
    const k = copies.get(i) ?? 0
    copies.set(i, k + 1)
    return makeTile(i >> 2, COLORS[i & 3], k)
  }
  const grid: Grid = Array.from({ length: rows }, () => new Array(COLS).fill(null))
  shuffle(start).forEach((s, r) => {
    const isRun = s[0] >> 2 !== s[1] >> 2
    ;(isRun ? s : shuffle(s)).forEach((i, c) => { grid[r][c + 1] = mint(i) })
  })
  return { grid, rack: shuffle(rack).map(mint) }
}

interface Candidate { goal: LSet[]; grid: Grid; rack: Tile[]; shared: number; score: number }

/** Steps a-d for one random goal: a surviving candidate, or null. */
function drawCandidate(N: number, K: number): Candidate | null {
  searchStats.goals++
  const goal = drawGoal(N)
  const labels = goal.flat()
  const bag = labels.map(toTile)
  if (partitionCount(bag, 2) !== 1) { searchStats.notUnique++; return null }
  if (solvedByTrick(bag, 2)) { searchStats.trick++; return null }

  for (let i = 0; i < RACKS_PER_GOAL; i++) {
    searchStats.racks++
    const rackLabels = shuffle(labels).slice(0, K)
    if (formsValidSetAlone(rackLabels.map(toTile))) { searchStats.rackAlone++; continue }
    const cnt = countsOf(bag)
    for (const x of rackLabels) cnt[x]--
    const start = leastSharedStart(cnt, goal)
    if (!start) { searchStats.noStart++; continue }
    if (start.shared > maxShared(N)) { searchStats.tooShared++; continue }
    const table = layOut(start.sets, rackLabels, Math.max(N, start.sets.length))
    const search = existsNoRelocationWin(table.grid, table.rack)
    if (search.win) { searchStats.noRelocationWin++; continue }
    if (search.exhausted) { searchStats.relocationBudget++; continue }
    searchStats.survivors++
    return { goal, ...table, shared: start.shared, score: carefulPlayerCost(bag).mean }
  }
  searchStats.noRack++
  return null
}

export function buildSearchPuzzle({ N, K, M }: SearchParams): SearchBuild | null {
  const found: Candidate[] = []
  for (let i = 0; i < MAX_GOALS && found.length < M; i++) {
    const c = drawCandidate(N, K)
    if (c) found.push(c)
  }
  // Hardest first. The next one is only reached if par cannot be replayed.
  for (const c of found.sort((a, b) => b.score - a.score)) {
    const goalSets = c.goal.map(s => s.map(toTile))
    const plan = planSetGoal(c.grid, c.rack, goalSets)
    const end = plan && replay(c.grid, c.rack, plan.witness)
    if (!plan || !end?.won || end.moves !== plan.moves) { searchStats.parReplay++; continue }
    return {
      grid: c.grid,
      rack: c.rack,
      allTiles: [...c.grid.flat().filter((t): t is Tile => t !== null), ...c.rack],
      minMoves: plan.moves,
      goalSets,
      witness: plan.witness,
      shared: c.shared,
      score: c.score,
    }
  }
  return null
}

/** The builder generator.ts calls. */
export function buildSearch(diff: Difficulty): SearchBuild | null {
  const params = SEARCH_PARAMS[diff]
  return params ? buildSearchPuzzle(params) : null
}
