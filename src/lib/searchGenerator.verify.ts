/**
 * searchGenerator.verify.ts — run: `npx tsx src/lib/searchGenerator.verify.ts [hard|extreme] [N]`
 * With no tier it does both. `npm run verify` runs the two tiers side by side.
 *
 * 1. Every check is first shown a deliberately BROKEN puzzle and must refuse it,
 *    each broken puzzle being wrong in exactly the one way that check is for.
 * 2. Then 200 real puzzles per tier, through the real generatePuzzle path or the
 *    same builder: valid start, one solution, trick fails, no win without moving
 *    a board tile, no free rack tile, enough rows to split, and par reached by
 *    playing the witness in the real reducer.
 * 3. The board search against brute force: every rack, every board.
 * 4. Par against longer searches, and against routes that lay runs out of order.
 *
 * Solution count, no-relocation, free tiles and split rows are each done twice,
 * once by the function the generator or the audit uses and once by an independent
 * method written here, so the generator is not marking its own homework.
 */
import { readFileSync } from 'node:fs'
import { type Grid, type Tile, makeTile } from '../types'
import { existsNoRelocationWin, formsValidSetAlone } from './archetypes'
import { boardWork, idxOf, onePartition, partitionCount, rowSets, shapeSig, solvedByTrick } from './difficultyProxy'
import { drawPuzzle, generatePuzzle } from './generator'
import { mixedLayoutMoves, type Drop } from './mixedGoalPlanner'
import { buildSearch, buildSearchPuzzle, hardestBoard, maxShared, replay, SEARCH_PARAMS } from './searchGenerator'
import { planSetGoal } from './setGoalPlanner'
import { boardSets, isOrderedRun, isValidGroup, isValidRun, validateGrid } from './validator'

const ARGS = process.argv.slice(2)
const PER_TIER = Number(ARGS.find(a => /^\d+$/.test(a)) ?? 200)
const DIFFS = (['hard', 'extreme'] as const).filter(d => !ARGS.some(a => a === 'hard' || a === 'extreme') || ARGS.includes(d))
let passed = 0
let failed = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) passed++
  else failed++
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
}

// ------------------------------------------------------------- the checks ---

interface Built { grid: Grid; rack: Tile[]; par: number; witness: Drop[]; minSplit: number }
const bagOf = (p: { grid: Grid; rack: Tile[] }): Tile[] =>
  [...p.grid.flat().filter((t): t is Tile => t !== null), ...p.rack]
const name = (t: Tile): string => `${t.n}${t.c}`

/** Rows as lists of tile names: the sets standing on the board. */
const rowsOf = (grid: Grid): string[][] => grid.flatMap(row => {
  const out: string[][] = [[]]
  for (const t of row) if (t) out[out.length - 1].push(name(t)); else if (out[out.length - 1].length) out.push([])
  return out.filter(s => s.length)
})

/** Independent solution counter: list every valid set over the 52 labels once, in
 * a fixed order, and count the multisets of them that use up the bag. */
const ALL_SETS: string[][] = []
for (const c of 'rbak') for (let a = 1; a <= 11; a++) for (let b = a + 2; b <= 13; b++)
  ALL_SETS.push(Array.from({ length: b - a + 1 }, (_, i) => `${a + i}${c}`))
for (let v = 1; v <= 13; v++) for (const cs of ['rba', 'rbk', 'rak', 'bak', 'rbak']) ALL_SETS.push([...cs].map(c => `${v}${c}`))
function independentSolutions(bag: Tile[]): string[][][] {
  const left = new Map<string, number>()
  for (const t of bag) left.set(name(t), (left.get(name(t)) ?? 0) + 1)
  const sets = ALL_SETS.filter(s => s.every(x => left.has(x)))
  const out: string[][][] = []
  const cur: string[][] = []
  // Always cover the tile with the fewest usable sets; `from` stops {A,B} = {B,A}
  // only between equal choices, so distinct solutions are de-duplicated by key.
  const seen = new Set<string>()
  const rec = (): void => {
    let pick: string[][] | null = null
    for (const [x, n] of left) {
      if (n === 0) continue
      const usable = sets.filter(s => s.includes(x) && s.every(y => left.get(y)! > 0))
      if (!pick || usable.length < pick.length) pick = usable
    }
    if (!pick) {
      const key = cur.map(s => s.join(' ')).sort().join('|')
      if (!seen.has(key)) { seen.add(key); out.push([...cur]) }
      return
    }
    for (const s of pick) {
      for (const y of s) left.set(y, left.get(y)! - 1)
      cur.push(s)
      rec()
      cur.pop()
      for (const y of s) left.set(y, left.get(y)! + 1)
    }
  }
  rec()
  return out
}

/**
 * Independent no-relocation check. If no board tile moves, every standing row
 * survives inside one set of the solution. So a win exists (ignoring walls) only
 * if the rows can be matched to different solution sets that contain them.
 */
function rowsAllSurvive(grid: Grid, solution: string[][]): boolean {
  const rows = rowsOf(grid)
  const used = new Set<number>()
  const rec = (i: number): boolean => {
    if (i === rows.length) return true
    for (let g = 0; g < solution.length; g++) {
      if (used.has(g) || !rows[i].every(x => solution[g].includes(x))) continue
      used.add(g)
      if (rec(i + 1)) return true
      used.delete(g)
    }
    return false
  }
  return rec(0)
}

/** Rack tiles that complete a standing row to a goal set, for one solution. */
const freeTiles = (rows: string[][], rack: string[], solution: string[][]): string[] =>
  rack.filter(x => rows.some(r => solution.some(g => g.length === r.length + 1 && g.includes(x) && !r.includes(x) && r.every(y => g.includes(y)))))
/** Rows that some set of rack tiles, one or more, completes to a goal set. */
const finishedFromRack = (rows: string[][], rack: string[], solution: string[][]): number =>
  rows.filter(r => solution.some(g => g.length > r.length && r.every(y => g.includes(y)) && g.every(y => r.includes(y) || rack.includes(y)))).length
/** Rows that lie inside no goal set. */
const rowsToSplit = (rows: string[][], solution: string[][]): number =>
  rows.filter(r => solution.every(g => r.some(x => !g.includes(x)))).length

const FREE = 'no free rack tile'
const SPLIT = 'enough starting rows must be split'
const CHECKS: Record<string, (p: Built) => boolean> = {
  'starting board is valid': p => validateGrid(p.grid),
  'exactly one solution': p => partitionCount(bagOf(p), 2) === 1 && independentSolutions(bagOf(p)).length === 1,
  'the three-rule trick fails': p => !solvedByTrick(bagOf(p)) && !solvedByTrick(bagOf(p), 2),
  'no win without moving a board tile': p => {
    const s = existsNoRelocationWin(p.grid, p.rack)
    return !s.win && !s.exhausted && !independentSolutions(bagOf(p)).some(sol => rowsAllSurvive(p.grid, sol))
  },
  [FREE]: p => boardWork(rowSets(p.grid), p.rack.map(idxOf), onePartition(bagOf(p))!).free === 0 &&
    independentSolutions(bagOf(p)).every(sol => freeTiles(rowsOf(p.grid), p.rack.map(name), sol).length === 0),
  [SPLIT]: p => boardWork(rowSets(p.grid), p.rack.map(idxOf), onePartition(bagOf(p))!).split >= p.minSplit &&
    independentSolutions(bagOf(p)).every(sol => rowsToSplit(rowsOf(p.grid), sol) >= p.minSplit),
  'par is reached by replay, and not before': p => {
    const end = replay(p.grid, p.rack, p.witness)
    return end.won && end.rack.length === 0 && end.moves === p.par && p.witness.length === p.par &&
      !replay(p.grid, p.rack, p.witness.slice(0, -1)).won
  },
}
const CHECK_NAMES = Object.keys(CHECKS)
const failing = (p: Built): string[] => CHECK_NAMES.filter(n => !CHECKS[n](p))

// -------------------------------------------------- 1. the checks can fail ---

/** Build a grid from rows like "1a 2a 3a", each starting at column 1, plus a rack. */
function table(rows: string[], rackText: string, height = rows.length, cols = 7): { grid: Grid; rack: Tile[] } {
  const copies = new Map<string, number>()
  const mint = (s: string): Tile => {
    const k = copies.get(s) ?? 0
    copies.set(s, k + 1)
    return makeTile(parseInt(s), s[s.length - 1] as Tile['c'], k)
  }
  const grid: Grid = Array.from({ length: height }, () => new Array(cols).fill(null))
  rows.forEach((r, i) => r.split(' ').forEach((s, c) => { grid[i][c + 1] = mint(s) }))
  return { grid, rack: rackText.split(' ').map(mint) }
}
const setsOf = (rows: string[]): Tile[][] => rows.map(r => r.split(' ').map(s => makeTile(parseInt(s), s[s.length - 1] as Tile['c'])))
function planned(t: { grid: Grid; rack: Tile[] }, goal: string[], minSplit = SEARCH_PARAMS.hard!.minSplit): Built {
  const plan = planSetGoal(t.grid, t.rack, setsOf(goal))
  if (!plan) throw new Error('broken-puzzle setup: no plan')
  return { ...t, par: plan.moves, witness: plan.witness, minSplit }
}

console.log('=== 1. THE CHECKS CAN FAIL: one broken puzzle per check ===')
// A real search puzzle, fixed here so this section never depends on a random draw.
const GOOD_ROWS = ['4b 5b 6b', '7r 7a 7k', '4r 5r 6r', '10r 10b 10a 10k', '8r 9r 10r', '7r 7b 7k', '7b 8b 9b', '8k 9k 10k']
const GOOD_RACK = '8k 9a 8r'
const GOOD_GOAL = ['4b 5b 6b 7b', '7r 7b 7a 7k', '4r 5r 6r 7r 8r', '7k 8k 9k', '10r 10a 10k', '9r 9b 9a', '10r 10b 10k', '8r 8b 8k']
const good = planned(table(GOOD_ROWS, GOOD_RACK), GOOD_GOAL)
check(`control: the unbroken puzzle passes all ${CHECK_NAMES.length} checks`, failing(good).length === 0, failing(good).join(', '))

const swapCells = (p: Built, a: [number, number], b: [number, number]): Built => {
  const grid = p.grid.map(r => [...r])
  ;[grid[a[0]][a[1]], grid[b[0]][b[1]]] = [grid[b[0]][b[1]], grid[a[0]][a[1]]]
  return { ...p, grid }
}
const invalidStart = swapCells(good, [0, 1], [1, 1]) // 7r 5b 6b / 4b 7a 7k
const goalTiles = (p: Built): Tile[][] => GOOD_GOAL.map(r => r.split(' ').map(s => bagOf(p).find(t => name(t) === s)!))
const invalidPlan = planSetGoal(invalidStart.grid, invalidStart.rack, goalTiles(invalidStart))!

// Rows that are the goal minus the rack tiles: drop the three tiles in and win.
const fillIn = planned(table(
  ['4b 5b 6b', '7r 7b 7a', '4r 5r 6r 7r', '7k 8k 9k', '10r 10a 10k', '9r 9b 9a', '10r 10b 10k', '8r 8b 8k'],
  '7b 7k 8r'), GOOD_GOAL)

// The good puzzle's tiles again, with another rack and board. First: 7r finishes
// the row 7b 7a 7k. Second: only three rows have to be broken.
const freeTile = planned(table(
  ['4r 5r 6r 7r 8r', '4b 5b 6b', '7b 7a 7k', '7b 8b 9b', '7k 8k 9k 10k', '8r 9r 10r', '10r 10b 10a 10k'], '7r 8k 9a', 8), GOOD_GOAL)
const fewSplits = planned(table(
  ['4r 5r 6r 7r', '4b 5b 6b 7b', '7r 8r 9r 10r', '7b 7a 7k', '7k 8k 9k 10k', '8r 8b 8k', '10b 10a 10k'], '10r 9b 9a', 8), GOOD_GOAL)

// A shipped archetype's bag: three runs of five, transposed into five groups.
const template = planned(table(['3r 4r 5r 6r 7r', '3b 4b 5b 6b 7b', '3a 4a 5a 6a 7a'], '4k 6k', 6),
  ['3r 3b 3a', '4r 4b 4a 4k', '5r 5b 5a', '6r 6b 6a 6k', '7r 7b 7a'], 3) // it only has three rows, all split

// The good puzzle plus a 3x3 block (4-5-6 of r, b, k), which reads as three runs
// or as three groups: two solutions, everything else unchanged.
const twoAnswers = ((): Built => {
  for (let v = 1; v <= 11; v++) for (const cs of ['rbk', 'rba', 'bak', 'rak']) {
    const block = [...cs].map(c => [v, v + 1, v + 2].map(n => `${n}${c}`).join(' '))
    const all = [...GOOD_ROWS, ...block, GOOD_RACK].join(' ').split(' ')
    if (all.some(x => all.filter(y => y === x).length > 2)) continue
    const p = planned(table([...GOOD_ROWS, ...block], GOOD_RACK), [...GOOD_GOAL, ...block])
    if (failing(p).join() === 'exactly one solution') return p
  }
  throw new Error('no two-answer puzzle found')
})()

// Par one too low, with the route cut to match: the last tile is never placed.
const shortPar: Built = { ...good, par: good.par - 1, witness: good.witness.slice(0, -1) }

/** Target check, what is wrong, the puzzle, and other checks that must refuse it too. */
const BROKEN: [string, string, Built, string[]?][] = [
  ['starting board is valid', 'two tiles swapped between rows', { ...invalidStart, par: invalidPlan.moves, witness: invalidPlan.witness }],
  ['exactly one solution', 'a 3x3 block that is three runs or three groups', twoAnswers],
  ['the three-rule trick fails', 'a shipped-style 3x5 transpose', template],
  // If no row has to be split, the rack tiles are free and no split row exists, by definition.
  ['no win without moving a board tile', 'the goal with only the rack tiles missing', fillIn, [FREE, SPLIT]],
  [FREE, '7r finishes the row 7b 7a 7k', freeTile],
  [SPLIT, 'three rows to split where four are required', fewSplits],
  ['par is reached by replay, and not before', 'par understated by one', shortPar],
]
for (const [target, how, p, also = []] of BROKEN) {
  const f = failing(p)
  console.log(`  broken (${how}) -> refused by: ${f.join(', ') || 'NOTHING'}`)
  check(`"${target}" refuses it, ${also.length ? `with ${also.map(a => `"${a}"`).join(' and ')}` : 'and it is the only check that does'}`,
    f.join() === [target, ...also].join(), f.join(', '))
}

// ------------------------------------------- 2. every generated puzzle ---

for (const diff of DIFFS) {
  const { N, K, minSplit } = SEARCH_PARAMS[diff]!
  console.log(`\n=== 2. ${PER_TIER} search puzzles, ${diff} (N=${N}, K=${K}, at least ${minSplit} rows to split) ===`)
  const bad = new Map<string, number>(CHECK_NAMES.map(n => [n, 0]))
  const other = { size: 0, shared: 0, rackAlone: 0, staggered: 0, ids: 0, goal: 0, pair: 0, split: 0 }
  const pars: number[] = []
  const heights: number[] = []
  const shared: number[] = []
  const splits: number[] = []
  const shapes = new Set<string>()
  let nulls = 0
  for (let i = 0; i < PER_TIER; i++) {
    const b = buildSearch(diff)
    if (!b) { nulls++; continue }
    for (const n of failing({ grid: b.grid, rack: b.rack, par: b.minMoves, witness: b.witness, minSplit })) bad.set(n, bad.get(n)! + 1)
    const bag = bagOf(b)
    const key = (s: string[]): string => [...s].sort().join(' ')
    const goal = b.goalSets.map(s => key(s.map(name)))
    const solution = independentSolutions(bag)[0]
    if (finishedFromRack(rowsOf(b.grid), b.rack.map(name), solution) > 0) other.pair++
    if (rowsToSplit(rowsOf(b.grid), solution) !== b.split) other.split++
    splits.push(b.split)
    if (solution.map(key).sort().join('|') !== [...goal].sort().join('|')) other.goal++
    const rest = [...goal]
    const keep = rowsOf(b.grid).map(key).filter(k => { const j = rest.indexOf(k); if (j >= 0) rest.splice(j, 1); return j >= 0 }).length
    if (keep > maxShared(N)) other.shared++
    if (b.goalSets.length !== N || b.rack.length !== K) other.size++
    if (formsValidSetAlone(b.rack)) other.rackAlone++
    if (b.grid.some(r => r.some(t => t) && (r[0] !== null || r[1] === null))) other.staggered++
    if (new Set(bag.map(t => t.id)).size !== bag.length) other.ids++
    pars.push(b.minMoves)
    heights.push(b.grid.length)
    shared.push(keep)
    shapes.add(shapeSig(b.grid, b.rack))
  }
  const n = PER_TIER - nulls
  check('every draw produced a puzzle', nulls === 0, `${n}/${PER_TIER}`)
  for (const c of CHECK_NAMES) check(c, n > 0 && bad.get(c) === 0, `${n - bad.get(c)!}/${n}`)
  check('the independent counter finds the same solution the builder aimed at', other.goal === 0)
  check(`${N} goal sets, ${K} rack tiles, at most ${maxShared(N)} starting rows already final`, other.size === 0 && other.shared === 0)
  check('no row is finished by rack tiles alone, not even by two together', other.pair === 0)
  check('the builder reports the same number of split rows as the independent count', other.split === 0)
  check('rack is not a set by itself; rows start at column 1; tile ids are unique', other.rackAlone + other.staggered + other.ids === 0)
  check('no two puzzles have the same shape', shapes.size === n, `${shapes.size}/${n}`)
  const span = (xs: number[]): string => { const s = [...xs].sort((a, b) => a - b); return `${s[0]} / ${s[s.length >> 1]} / ${s[s.length - 1]}` }
  console.log(`  min / median / max: par ${span(pars)}, board rows ${span(heights)}, rows already final ${span(shared)}, rows to split ${span(splits)}`)
}

// ----------------------------------- 3. the board search vs brute force ---

console.log('\n=== 3. rack and board search against brute force (5 goal sets, 2 rack tiles) ===')
{
  /** Most split rows over EVERY rack and EVERY board that meet the rules, or -1. */
  const bruteBest = (bag: string[], solution: string[][], K: number): number => {
    let best = -1
    const keys = solution.map(s => [...s].sort().join(' '))
    const tried = new Set<string>()
    const tile = (s: string, k: number): Tile => makeTile(parseInt(s), s[s.length - 1] as Tile['c'], k)
    const racks = (from: number, rack: string[]): void => {
      if (rack.length < K) { for (let i = from; i < bag.length; i++) racks(i + 1, [...rack, bag[i]]); return }
      const id = [...rack].sort().join(' ')
      if (tried.has(id)) return
      tried.add(id)
      const rest = [...bag]
      for (const x of rack) rest.splice(rest.indexOf(x), 1)
      for (const rows of independentSolutions(rest.map(tile))) {
        if (rows.some(r => r.length > 5) || finishedFromRack(rows, rack, solution) > 0) continue
        if (rows.filter(r => keys.includes([...r].sort().join(' '))).length > maxShared(solution.length)) continue
        best = Math.max(best, rowsToSplit(rows, solution))
      }
    }
    racks(0, [])
    return best
  }
  let n = 0
  let wrong = 0
  let none = 0
  for (let i = 0; i < 25; i++) {
    const b = buildSearchPuzzle({ N: 5, K: 2, minSplit: 1, M: 1 })
    if (!b) continue
    const goal = b.goalSets.map(s => s.map(idxOf).sort((x, y) => x - y))
    const best = bruteBest(b.allTiles.map(name), b.goalSets.map(s => s.map(name)), 2)
    for (const min of [1, 2, 3, 4]) {
      n++
      const got = hardestBoard(goal, 2, min)?.split ?? -1
      if (got === -1) none++
      if (got !== (best >= min ? best : -1)) wrong++
    }
  }
  check('it returns the most split rows any rack and board allow, or nothing when brute force finds nothing', n === 100 && wrong === 0 && none > 0 && none < n, `${n} searches, ${none} with no board, ${wrong} wrong`)
}

// ----------------------------------------------- 4. how good is par? ---

/**
 * Independent route search: hill-climbs over whole layouts, starting from the
 * goal layout par came from, and prices each with mixedLayoutMoves. With
 * `anyOrder` the tiles of a RUN may also trade places, which is how par used to
 * be beaten ("5 3 4" counted as a finished run).
 */
function cheaperRoute(b: { grid: Grid; rack: Tile[]; allTiles: Tile[]; goalSets: Tile[][] }, anyOrder: boolean, steps: number): { moves: number; witness: Drop[]; jumbled: boolean } {
  const cols = b.grid[0].length
  const start = planSetGoal(b.grid, b.rack, b.goalSets)!
  // Read the sets back off the planned layout, left to right.
  const planned: Grid = b.grid.map(r => r.map(() => null))
  for (const t of b.allTiles) { const [r, c] = start.goal.get(t.id)!; planned[r][c] = t }
  interface Spot { row: number; col: number; tiles: Tile[] }
  let spots: Spot[] = boardSets(planned).map(tiles => {
    const [row, col] = start.goal.get(tiles[0].id)!
    return { row, col, tiles }
  })
  const price = (s: Spot[]): ReturnType<typeof mixedLayoutMoves> =>
    mixedLayoutMoves(b.grid, b.rack, new Map(s.flatMap(x => x.tiles.map((t, i): [string, [number, number]] => [t.id, [x.row, x.col + i]]))))
  const int = (n: number): number => Math.floor(Math.random() * n)
  let now = start.moves
  let best = { moves: start.moves, witness: start.witness, jumbled: false }
  for (let i = 0; i < steps; i++) {
    const next = spots.map(s => ({ ...s, tiles: [...s.tiles] }))
    const s = next[int(next.length)]
    const kind = int(4)
    if (kind === 0) {
      if (!anyOrder && s.tiles[0].n !== s.tiles[1].n) continue
      const [x, y] = [int(s.tiles.length), int(s.tiles.length)]
      ;[s.tiles[x], s.tiles[y]] = [s.tiles[y], s.tiles[x]]
    } else if (kind === 1) s.col = int(cols - s.tiles.length + 1)
    else if (kind === 2) {
      const o = next[int(next.length)]
      ;[s.row, o.row] = [o.row, s.row]
      s.col = int(cols - s.tiles.length + 1)
    } else { // the two copies of a tile trade places
      const t = s.tiles[int(s.tiles.length)]
      const o = next.find(q => q !== s && q.tiles.some(u => name(u) === name(t)))
      if (!o) continue
      const [x, y] = [s.tiles.indexOf(t), o.tiles.findIndex(u => name(u) === name(t))]
      ;[s.tiles[x], o.tiles[y]] = [o.tiles[y], s.tiles[x]]
    }
    if (next.some((p, g) => next.some((q, h) => h > g && p.row === q.row && p.col < q.col + q.tiles.length && q.col < p.col + p.tiles.length))) continue
    const res = price(next)
    if (!res || res.moves > now + (Math.random() < 0.03 ? 1 : 0)) continue
    spots = next
    now = res.moves
    if (res.moves < best.moves) best = { moves: res.moves, witness: res.witness, jumbled: spots.some(p => p.tiles[0].n !== p.tiles[1].n && !isOrderedRun(p.tiles)) }
  }
  return best
}
/** Today's finish rule, except that a run's tiles may stand in any order (as they
 * could before 2026-11-15). */
const validInAnyOrder = (grid: Grid): boolean => grid.every(row => {
  const ok = [true] // ok[c]: the first c cells can be cut into sets and empty cells
  for (let c = 0; c < row.length; c++) {
    ok.push((!row[c] && ok[c]) || [3, 4, 5].some(len => {
      const set = row.slice(Math.max(0, c + 1 - len), c + 1)
      return ok[c + 1 - len] && set.every((t): t is Tile => t !== null) && (isValidRun(set) || isValidGroup(set))
    }))
  }
  return ok[row.length]
})

console.log('\n=== 4. par is an upper bound: how often does a longer search beat it? ===')
{
  let beaten = 0
  let moved = 0
  const free = { shorter: 0, wonBefore: 0, winsNow: 0, most: 0 }
  let independentBeats = 0
  let n = 0
  for (const diff of DIFFS) for (let i = 0; i < 40; i++) {
    const b = buildSearchPuzzle({ ...SEARCH_PARAMS[diff]!, M: 1 })
    if (!b) continue
    n++
    const relisted = [...b.goalSets].reverse().map(s => [...s].reverse())
    if (planSetGoal(b.grid, b.rack, relisted)!.moves !== b.minMoves) moved++
    let best = Infinity
    for (let seed = 2; seed <= 6; seed++) best = Math.min(best, planSetGoal(b.grid, b.rack, b.goalSets, 120_000, seed)!.moves)
    if (best < b.minMoves) beaten++
    const loose = cheaperRoute(b, true, 6000)
    if (loose.moves < b.minMoves && loose.jumbled) {
      free.shorter++
      free.most = Math.max(free.most, b.minMoves - loose.moves)
      const end = replay(b.grid, b.rack, loose.witness)
      if (end.rack.length === 0 && validInAnyOrder(end.grid)) free.wonBefore++
      if (end.won) free.winsNow++
    }
    const strict = cheaperRoute(b, false, 6000)
    if (strict.moves < b.minMoves && replay(b.grid, b.rack, strict.witness).won) independentBeats++
  }
  console.log(`  runs in any order: ${free.shorter}/${n} puzzles have a shorter route, by up to ${free.most} moves; ${free.wonBefore} of those won under the old finish rule, ${free.winsNow} win now`)
  check('routes that beat par by laying a run out of order exist, and none of them wins any more', free.wonBefore > 0 && free.winsNow === 0, `${free.winsNow}/${n} beat par`)
  check('with runs ascending, an independent search beats par on at most 5% of puzzles', independentBeats <= n / 20, `${independentBeats}/${n} beaten`)
  check('par does not depend on the order the goal is listed in', moved === 0, `${moved}/${n} moved`)
  // Not zero by proof, so this is a rate with a ceiling, not an all-or-nothing check.
  check('five longer searches with other seeds beat par on at most 5% of puzzles', n === 40 * DIFFS.length && beaten <= n / 20, `${beaten}/${n} beaten`)
}

// -------------------------------------------------------------- 5. wiring ---

console.log('\n=== 5. wiring ===')
for (const diff of ['easy', 'medium'] as const) check(`forcing search at ${diff} returns null`, generatePuzzle(diff, 'search') === null)
for (const diff of DIFFS) {
  const p = generatePuzzle(diff, 'search')
  check(`forcing search at ${diff} returns a search puzzle`, p?.archetypeId === 'search' && p.diff === diff && p.optimalMoves > 0)
}
{
  let leaked = 0
  for (const diff of DIFFS) for (let i = 0; i < 300; i++) if (drawPuzzle(diff)?.archetypeId === 'search') leaked++
  check(`${300 * DIFFS.length} ordinary ${DIFFS.join('/')} puzzles: none come from search`, leaked === 0)
}
{
  const hook = readFileSync(new URL('../hooks/usePlayState.ts', import.meta.url), 'utf8')
  check('the app plays through the same playReducer that par is replayed on',
    /import \{[^}]*\bplayReducer\b[^}]*\} from '\.\.\/lib\/playReducer'/.test(hook) && /useReducer\(playReducer,/.test(hook))
}

console.log(`\n=== SELF-CHECKS: ${passed} passed, ${failed} failed ===`)
