/**
 * searchGenerator.verify.ts — run: `npx tsx src/lib/searchGenerator.verify.ts [hard|extreme] [N]`
 * With no tier it does both. `npm run verify` runs the two tiers side by side.
 *
 * 1. Every check is first shown a deliberately BROKEN puzzle and must refuse it,
 *    each broken puzzle being wrong in exactly the one way that check is for.
 * 2. Then 200 real puzzles per tier, through the real generatePuzzle path or the
 *    same builder: valid start, one solution, trick fails, no win without moving
 *    a board tile, and par reached by playing the witness in the real reducer.
 *
 * The solution count and the no-relocation check are each done twice, once by
 * the function the generator uses and once by an independent method written
 * here, so the generator is not marking its own homework.
 */
import { readFileSync } from 'node:fs'
import { type Grid, type Tile, makeTile } from '../types'
import { existsNoRelocationWin, formsValidSetAlone } from './archetypes'
import { partitionCount, shapeSig, solvedByTrick } from './difficultyProxy'
import { generatePuzzle } from './generator'
import type { Drop } from './mixedGoalPlanner'
import { buildSearch, buildSearchPuzzle, maxShared, replay, SEARCH_PARAMS } from './searchGenerator'
import { planSetGoal } from './setGoalPlanner'
import { validateGrid } from './validator'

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

interface Built { grid: Grid; rack: Tile[]; par: number; witness: Drop[] }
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

const CHECKS: Record<string, (p: Built) => boolean> = {
  'starting board is valid': p => validateGrid(p.grid),
  'exactly one solution': p => partitionCount(bagOf(p), 2) === 1 && independentSolutions(bagOf(p)).length === 1,
  'the three-rule trick fails': p => !solvedByTrick(bagOf(p)) && !solvedByTrick(bagOf(p), 2),
  'no win without moving a board tile': p => {
    const s = existsNoRelocationWin(p.grid, p.rack)
    return !s.win && !s.exhausted && !independentSolutions(bagOf(p)).some(sol => rowsAllSurvive(p.grid, sol))
  },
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
function planned(t: { grid: Grid; rack: Tile[] }, goal: string[]): Built {
  const plan = planSetGoal(t.grid, t.rack, setsOf(goal))
  if (!plan) throw new Error('broken-puzzle setup: no plan')
  return { ...t, par: plan.moves, witness: plan.witness }
}

console.log('=== 1. THE CHECKS CAN FAIL: one broken puzzle per check ===')
// A real search puzzle, fixed here so this section never depends on a random draw.
const GOOD_ROWS = ['1a 2a 3a 4a', '10k 11k 12k', '2r 2a 2b', '6k 7k 8k 9k', '8b 9b 10b', '4a 5a 6a 7a', '11a 11r 11b', '12a 12r 12b', '6b 6r 6a']
const GOOD_GOAL = ['2r 2b 2a 2k', '4a 5a 6a 7a', '1a 2a 3a 4a', '12r 12b 12a 12k', '11r 11a 11k', '8b 9b 10b 11b 12b', '6r 6b 6a 6k', '6k 7k 8k 9k 10k']
const good = planned(table(GOOD_ROWS, '6k 2k 12b'), GOOD_GOAL)
check('control: the unbroken puzzle passes all five checks', failing(good).length === 0, failing(good).join(', '))

const swapCells = (p: Built, a: [number, number], b: [number, number]): Built => {
  const grid = p.grid.map(r => [...r])
  ;[grid[a[0]][a[1]], grid[b[0]][b[1]]] = [grid[b[0]][b[1]], grid[a[0]][a[1]]]
  return { ...p, grid }
}
const invalidStart = swapCells(good, [0, 1], [1, 1]) // 10k 2a 3a 4a / 1a 11k 12k
const goalTiles = (p: Built): Tile[][] => GOOD_GOAL.map(r => r.split(' ').map(s => bagOf(p).find(t => name(t) === s)!))
const invalidPlan = planSetGoal(invalidStart.grid, invalidStart.rack, goalTiles(invalidStart))!

// Rows that are the goal minus the rack tiles: drop the three tiles in and win.
const fillIn = planned(table(
  ['2r 2b 2a', '4a 5a 6a 7a', '1a 2a 3a 4a', '12r 12a 12k', '11r 11a 11k', '8b 9b 10b 11b 12b', '6r 6b 6a', '6k 7k 8k 9k 10k'],
  '2k 12b 6k'), GOOD_GOAL)

// A shipped archetype's bag: three runs of five, transposed into five groups.
const template = planned(table(['3r 4r 5r 6r 7r', '3b 4b 5b 6b 7b', '3a 4a 5a 6a 7a'], '4k 6k', 6),
  ['3r 3b 3a', '4r 4b 4a 4k', '5r 5b 5a', '6r 6b 6a 6k', '7r 7b 7a'])

// The good puzzle plus a 3x3 block (4-5-6 of r, b, k), which reads as three runs
// or as three groups: two solutions, everything else unchanged.
const twoAnswers = ((): Built => {
  for (let v = 1; v <= 11; v++) for (const cs of ['rbk', 'rba', 'bak', 'rak']) {
    const block = [...cs].map(c => [v, v + 1, v + 2].map(n => `${n}${c}`).join(' '))
    const all = [...GOOD_ROWS, ...block, '6k 2k 12b'].join(' ').split(' ')
    if (all.some(x => all.filter(y => y === x).length > 2)) continue
    const p = planned(table([...GOOD_ROWS, ...block], '6k 2k 12b'), [...GOOD_GOAL, ...block])
    if (failing(p).join() === 'exactly one solution') return p
  }
  throw new Error('no two-answer puzzle found')
})()

// Par one too low, with the route cut to match: the last tile is never placed.
const shortPar: Built = { ...good, par: good.par - 1, witness: good.witness.slice(0, -1) }

const BROKEN: [string, string, Built][] = [
  ['starting board is valid', 'two tiles swapped between rows', { ...invalidStart, par: invalidPlan.moves, witness: invalidPlan.witness }],
  ['exactly one solution', 'a 3x3 block that is three runs or three groups', twoAnswers],
  ['the three-rule trick fails', 'a shipped-style 3x5 transpose', template],
  ['no win without moving a board tile', 'the goal with only the rack tiles missing', fillIn],
  ['par is reached by replay, and not before', 'par understated by one', shortPar],
]
for (const [target, how, p] of BROKEN) {
  const f = failing(p)
  console.log(`  broken (${how}) -> refused by: ${f.join(', ') || 'NOTHING'}`)
  check(`"${target}" refuses it, and it is the only check that does`, f.length === 1 && f[0] === target, f.join(', '))
}

// ------------------------------------------- 2. every generated puzzle ---

for (const diff of DIFFS) {
  const { N, K } = SEARCH_PARAMS[diff]!
  console.log(`\n=== 2. ${PER_TIER} search puzzles, ${diff} (N=${N}, K=${K}) ===`)
  const bad = new Map<string, number>(CHECK_NAMES.map(n => [n, 0]))
  const other = { size: 0, shared: 0, rackAlone: 0, staggered: 0, ids: 0, goal: 0 }
  const pars: number[] = []
  const heights: number[] = []
  const shared: number[] = []
  const shapes = new Set<string>()
  let nulls = 0
  for (let i = 0; i < PER_TIER; i++) {
    const b = buildSearch(diff)
    if (!b) { nulls++; continue }
    for (const n of failing({ grid: b.grid, rack: b.rack, par: b.minMoves, witness: b.witness })) bad.set(n, bad.get(n)! + 1)
    const bag = bagOf(b)
    const key = (s: string[]): string => [...s].sort().join(' ')
    const goal = b.goalSets.map(s => key(s.map(name)))
    if (independentSolutions(bag)[0].map(key).sort().join('|') !== [...goal].sort().join('|')) other.goal++
    const rest = [...goal]
    const keep = rowsOf(b.grid).map(key).filter(k => { const j = rest.indexOf(k); if (j >= 0) rest.splice(j, 1); return j >= 0 }).length
    if (keep !== b.shared || keep > maxShared(N)) other.shared++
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
  check('rack is not a set by itself; rows start at column 1; tile ids are unique', other.rackAlone + other.staggered + other.ids === 0)
  check('no two puzzles have the same shape', shapes.size === n, `${shapes.size}/${n}`)
  const span = (xs: number[]): string => { const s = [...xs].sort((a, b) => a - b); return `${s[0]} / ${s[s.length >> 1]} / ${s[s.length - 1]}` }
  console.log(`  min / median / max: par ${span(pars)}, board rows ${span(heights)}, rows already final ${span(shared)}`)
}

// ----------------------------------------------- 3. how good is par? ---

console.log('\n=== 3. par is an upper bound: how often does a longer search beat it? ===')
{
  let beaten = 0
  let moved = 0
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
  }
  check('par does not depend on the order the goal is listed in', moved === 0, `${moved}/${n} moved`)
  // Not zero by proof, so this is a rate with a ceiling, not an all-or-nothing check.
  check('five longer searches with other seeds beat par on at most 5% of puzzles', n === 40 * DIFFS.length && beaten <= n / 20, `${beaten}/${n} beaten`)
}

// -------------------------------------------------------------- 4. wiring ---

console.log('\n=== 4. wiring ===')
for (const diff of ['easy', 'medium'] as const) check(`forcing search at ${diff} returns null`, generatePuzzle(diff, 'search') === null)
for (const diff of DIFFS) {
  const p = generatePuzzle(diff, 'search')
  check(`forcing search at ${diff} returns a search puzzle`, p?.archetypeId === 'search' && p.diff === diff && p.optimalMoves > 0)
}
{
  let leaked = 0
  for (const diff of DIFFS) for (let i = 0; i < 300; i++) if (generatePuzzle(diff)?.archetypeId === 'search') leaked++
  check(`${300 * DIFFS.length} ordinary ${DIFFS.join('/')} puzzles: none come from search`, leaked === 0)
}
{
  const hook = readFileSync(new URL('../hooks/usePlayState.ts', import.meta.url), 'utf8')
  check('the app plays through the same playReducer that par is replayed on',
    /import \{[^}]*\bplayReducer\b[^}]*\} from '\.\.\/lib\/playReducer'/.test(hook) && /useReducer\(playReducer,/.test(hook))
}

console.log(`\n=== SELF-CHECKS: ${passed} passed, ${failed} failed ===`)
