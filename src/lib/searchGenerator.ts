/**
 * searchGenerator.ts — puzzles found by SEARCH instead of built from a template.
 * Pure module, no React. Dev-only so far: reachable through ?forceArchetype=search.
 *
 * Every shipped archetype is a hand-built pattern, and one three-rule recipe
 * solves all of them (solvedByTrick in difficultyProxy.ts). This generator draws
 * irregular puzzles and keeps only the ones that recipe fails on:
 *
 *   a. draw a random goal of N valid sets, runs and groups mixed, whose tiles
 *      have exactly ONE partition;
 *   b. refuse it if the trick solves it (including its two-groups-per-value
 *      extension);
 *   c. choose the rack and the starting board together (hardestBoard): of ALL
 *      ways to leave K tiles over and lay the rest out as valid rows, take one
 *      with the most SPLIT rows, i.e. rows the player has to break. At least
 *      `minSplit` rows must be split, at most maxShared(N) may be goal rows
 *      already, and rack tiles alone may not finish any row. Not every row has
 *      to be split: finding out which ones to leave alone is part of the puzzle;
 *   d. collect M survivors, score each with carefulPlayerCost, keep the hardest;
 *   e. refuse a win without moving a tile, and a par that does not replay.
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
  /** Starting rows the player must break, at least. */
  minSplit: number
  /** Surviving candidates to score; the hardest one is returned. */
  M: number
}

/** Hard and extreme only. Every other tier returns null, like the trap layers. */
export const SEARCH_PARAMS: Partial<Record<Difficulty, SearchParams>> = {
  hard: { N: 8, K: 3, minSplit: 4, M: 60 },
  extreme: { N: 10, K: 4, minSplit: 5, M: 60 },
}

const COLORS: Tile['c'][] = ['r', 'b', 'a', 'k']
/** Nodes per board search. A cut-off search still returns a real board. */
const BOARD_NODES = 50_000
/** Goals drawn before giving up, so a build always ends. */
const MAX_GOALS = 60_000
/** A set never holds more than five tiles: six in a row is also three and three,
 * so a longer run in the goal could not be the only partition. The starting
 * board follows the same rule, which keeps every board seven columns wide. */
const MAX_RUN = 5
const COLS = MAX_RUN + 2

/** Starting rows that may already be goal rows: 30% of N, and at least one. The
 * split-row minimum does not replace this: without it about half of the hard
 * boards had three or more finished rows. */
export const maxShared = (N: number): number => Math.max(1, Math.floor(0.3 * N))

/** Why candidates were refused, since the last reset. Read by the audit. */
export const searchStats = {
  /** Goals drawn / goals that survived every check. */
  goals: 0, survivors: 0,
  // goals refused
  stuck: 0, trick: 0, noBoard: 0,
  /** Board searches that hit BOARD_NODES, so "most split rows" is not proven. */
  cutOff: 0,
  // finished puzzles refused
  noRelocationWin: 0, relocationBudget: 0, parReplay: 0,
}
export function resetSearchStats(): void {
  for (const k of Object.keys(searchStats) as (keyof typeof searchStats)[]) searchStats[k] = 0
}

const toTile = (i: number): Tile => makeTile(i >> 2, COLORS[i & 3])
const int = (n: number): number => Math.floor(Math.random() * n)
function shuffle<T>(xs: readonly T[]): T[] {
  const a = [...xs]
  for (let i = a.length - 1; i > 0; i--) { const j = int(i + 1); [a[i], a[j]] = [a[j], a[i]] }
  return a
}

/** A random set: a run or a group, about half each. */
function drawSet(): LSet {
  if (Math.random() < 0.5) {
    const len = 3 + int(MAX_RUN - 2)
    const from = 1 + int(14 - len)
    const c = int(4)
    return Array.from({ length: len }, (_, i) => (from + i) * 4 + c)
  }
  const v = 1 + int(13)
  const skip = Math.random() < 0.5 ? int(4) : -1
  return [0, 1, 2, 3].filter(c => c !== skip).map(c => v * 4 + c)
}

/**
 * N random sets, no tile used more than twice, whose tiles have exactly one
 * partition. A set that would allow a second partition is redrawn at once: more
 * sets can never repair that, so waiting for the full goal only wastes time.
 */
function drawGoal(N: number): LSet[] | null {
  const cnt = new Int8Array(56)
  const out: LSet[] = []
  for (let tries = 0; out.length < N; tries++) {
    if (tries > 300) return null
    const s = drawSet()
    if (s.some(i => cnt[i] >= 2)) continue
    if (partitionCount([...out, s].flat().map(toTile), 2) !== 1) continue
    for (const i of s) cnt[i]++
    out.push(s)
  }
  return out
}

interface Start { sets: LSet[]; rack: LSet; split: number }

/**
 * Rack and starting board for a goal: of all ways to leave K tiles over and
 * partition the rest into valid rows, one with the most split rows, or null if
 * none has `minSplit` of them. Refused: more than maxShared goal rows, a rack
 * that is a set by itself, and a FREE rack tile, i.e. one that turns a standing
 * row into a goal set. Two rack tiles that finish a row together are refused for
 * the same reason.
 *
 * This is one exact-cover search with K tiles allowed to stay uncovered, so
 * racks that leave an impossible remainder (about 9 in 10 random ones) are never
 * listed. Branch and bound on the split count; candidates are tried in random
 * order, so ties are broken at random.
 */
export function hardestBoard(goal: LSet[], K: number, minSplit: number): Start | null {
  const cnt = countsOf(goal.flat().map(toTile))
  /** Rows that could stand on the board, by smallest label. */
  interface Row { labels: LSet; split: boolean; final: boolean; /** What each goal set around it still lacks. */ gaps: LSet[]; order: number }
  const byFirst: Row[][] = Array.from(cnt, (n, i) => n === 0 ? [] : setsContaining(cnt, i)
    .filter(s => s[0] === i && s.length <= MAX_RUN)
    .sort(setOrder)
    .map((labels, order) => {
      const homes = goal.filter(g => labels.every(x => g.includes(x)))
      const gaps = homes.map(g => g.filter(x => !labels.includes(x)))
      return { labels, split: homes.length === 0, final: gaps.some(g => g.length === 0), gaps: gaps.filter(g => g.length > 0), order }
    }))
  for (let i = 0; i < byFirst.length; i++) byFirst[i] = shuffle(byFirst[i])

  const cur: Row[] = []
  const rack: LSet = []
  const onRack = new Int8Array(cnt.length)
  const maxFinal = maxShared(goal.length)
  let best: Start | null = null
  let nodes = 0
  /** Rack tiles alone would turn this row into a goal set. */
  const free = (row: Row): boolean => {
    gaps: for (const gap of row.gaps) {
      for (const x of gap) if (onRack[x] === 0) continue gaps
      return true
    }
    return false
  }
  const canPlace = (row: Row): boolean => {
    for (const x of row.labels) if (cnt[x] === 0) return false
    return !free(row)
  }
  const add = (labels: LSet, d: 1 | -1): void => { for (const x of labels) cnt[x] += d }
  const leaveOver = (i: number, left: number, split: number, final: number): void => {
    cnt[i]--
    rack.push(i)
    onRack[i]++
    rec(i, left - 1, split, final, i, Infinity) // the other copy can only follow it
    onRack[i]--
    rack.pop()
    cnt[i]++
  }
  /** Covers the smallest label left. `left` counts tiles not yet placed, `final`
   * rows that are goal rows already. After one copy of label `last`, the other may
   * only take a row from `minOrder` on, so {A,B} is not tried again as {B,A}. */
  const rec = (from: number, left: number, split: number, final: number, last: number, minOrder: number): void => {
    let i = from
    while (i < cnt.length && cnt[i] === 0) i++
    const need = best ? best.split + 1 : minSplit
    if (i === cnt.length) {
      if (rack.length === K && split >= need && !cur.some(free) && !formsValidSetAlone(rack.map(toTile)))
        best = { sets: cur.map(r => r.labels), rack: [...rack], split }
      return
    }
    const over = K - rack.length
    if (split + Math.floor((left - over) / 3) < need || ++nodes > BOARD_NODES) return
    const order = i === last ? minOrder : 0
    // Leaving a tile over is tried first at the rate that spreads the rack evenly.
    const early = over > 0 && Math.random() < over / left
    if (early) leaveOver(i, left, split, final)
    for (const row of byFirst[i]) {
      if (row.order < order || (row.final && final === maxFinal) || !canPlace(row)) continue
      add(row.labels, -1)
      cur.push(row)
      rec(i, left - row.labels.length, split + (row.split ? 1 : 0), final + (row.final ? 1 : 0), i, row.order)
      cur.pop()
      add(row.labels, 1)
    }
    if (over > 0 && !early) leaveOver(i, left, split, final)
  }
  rec(4, goal.flat().length, 0, 0, -1, 0)
  if (nodes > BOARD_NODES) searchStats.cutOff++
  return best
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
  /** Starting rows the player must break. */
  split: number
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

export interface Candidate { goal: LSet[]; start: Start; score: number }

/** Steps a-c for one random goal: a surviving candidate, or null. `accept` is an extra
 * demand on the tiles, asked before the slow board search (bank.build.ts). */
export function drawCandidate({ N, K, minSplit }: SearchParams, accept?: (bag: Tile[]) => boolean): Candidate | null {
  searchStats.goals++
  const goal = drawGoal(N)
  if (!goal) { searchStats.stuck++; return null }
  const bag = goal.flat().map(toTile)
  if (solvedByTrick(bag, 2)) { searchStats.trick++; return null }
  if (accept && !accept(bag)) return null
  const start = hardestBoard(goal, K, minSplit)
  if (!start) { searchStats.noBoard++; return null }
  searchStats.survivors++
  return { goal, start, score: carefulPlayerCost(bag).mean }
}

export function buildSearchPuzzle(params: SearchParams): SearchBuild | null {
  const found: Candidate[] = []
  for (let i = 0; i < MAX_GOALS && found.length < params.M; i++) {
    const c = drawCandidate(params)
    if (c) found.push(c)
  }
  // Hardest first. The next one is only reached if this one is refused.
  for (const c of found.sort((a, b) => b.score - a.score)) {
    const built = finishCandidate(c)
    if (built) return built
  }
  return null
}

/** Steps d-e for one candidate: its board and par, or null if it is refused. */
export function finishCandidate(c: Candidate): SearchBuild | null {
  const { grid, rack } = layOut(c.start.sets, c.start.rack, Math.max(c.goal.length, c.start.sets.length))
  // Cannot happen while a row must be split; kept because it is the rule that matters most.
  const easy = existsNoRelocationWin(grid, rack)
  if (easy.win) { searchStats.noRelocationWin++; return null }
  if (easy.exhausted) { searchStats.relocationBudget++; return null }
  const goalSets = c.goal.map(s => s.map(toTile))
  const plan = planSetGoal(grid, rack, goalSets)
  const end = plan && replay(grid, rack, plan.witness)
  if (!plan || !end?.won || end.moves !== plan.moves) { searchStats.parReplay++; return null }
  return {
    grid,
    rack,
    allTiles: [...grid.flat().filter((t): t is Tile => t !== null), ...rack],
    minMoves: plan.moves,
    goalSets,
    witness: plan.witness,
    split: c.start.split,
    score: c.score,
  }
}

/** The builder generator.ts calls. */
export function buildSearch(diff: Difficulty): SearchBuild | null {
  const params = SEARCH_PARAMS[diff]
  return params ? buildSearchPuzzle(params) : null
}
