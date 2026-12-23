/**
 * par.verify.ts — run: `npx tsx src/lib/par.verify.ts [first seed]`  (about a minute;
 * the work is spread over child processes)
 * The par a player sees, on 100 generated puzzles per tier:
 *  - a route of exactly that length wins when played through the app's reducer;
 *  - a much longer planner search with other seeds beats it on at most 5% of puzzles;
 *  - a par overstated by one is caught by the same search.
 * The puzzles come from fixed seeds, so the result does not change from run to run;
 * pass another first seed for other puzzles.
 * Par stays an upper bound: this measures how good it is, it does not prove it minimal.
 */
import { spawn } from 'node:child_process'
import { availableParallelism } from 'node:os'
import type { Difficulty, Grid, Puzzle, Tile } from '../types'
import { idxOf, partitionCount, partitions } from './difficultyProxy'
import { generatePuzzle, MAX_SOLUTIONS, shortestRoute } from './generator'
import type { Drop } from './mixedGoalPlanner'
import { INITIAL_PLAY_STATE, playReducer } from './playReducer'
import { planSetGoal } from './setGoalPlanner'
import { validateGrid } from './validator'

const N = 100
const TIERS: Difficulty[] = ['easy', 'medium', 'hard', 'extreme']
const FIRST_SEED = Number(process.argv[2] ?? 1)
const WORKER = process.argv[3] // "i/n" in a child process

let passed = 0
let failed = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) passed++
  else failed++
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
}

const bagOf = (p: Puzzle): Tile[] => [...p.grid.flat().filter((t): t is Tile => t !== null), ...p.rack]

/** Moves counted when `drops` are played, or null if they do not end in a win. Written
 * out here so the check does not lean on the replay the generator itself uses. */
function play(p: Puzzle, drops: Drop[]): number | null {
  let s = playReducer(INITIAL_PLAY_STATE, { type: 'LOAD', puzzle: p })
  for (const d of drops) {
    if (s.won) return null // won early: the count would be wrong
    const src = d.from === 'rack' ? { from: 'rack' as const, rackIdx: s.rack.findIndex(t => t.id === d.key) } : { from: 'grid' as const, row: d.r, col: d.c }
    s = playReducer(s, { type: 'DROP', src, target: { to: 'grid', row: d.tr, col: d.tc } })
  }
  const grid: Grid = s.grid
  return s.won && s.rack.length === 0 && validateGrid(grid) ? s.moves : null
}

/** Shortest win found by a search about five times as long as the generator's, with
 * seeds it never uses: every solution at full length, then long runs on the best few. */
function longSearch(p: Puzzle): number {
  const tiles = new Map(bagOf(p).map(t => [idxOf(t), t]))
  let best = Infinity
  const run = (goal: Tile[][], steps: number, seed: number): number => {
    const r = planSetGoal(p.grid, p.rack, goal, steps, seed)
    if (r && r.moves < best && play(p, r.witness) === r.moves) best = r.moves
    return r ? r.moves : Infinity
  }
  const goals = partitions(bagOf(p), 1000).map(g => g.map(s => s.map(i => tiles.get(i)!)))
  const ranked = goals.map(g => ({ g, m: run(g, 60_000, 9001) })).sort((a, b) => a.m - b.m).slice(0, 6)
  for (let i = 0; i < 12; i++) run(ranked[i % ranked.length].g, 60_000, 9100 + i)
  for (let i = 0; i < 6; i++) run(ranked[i % ranked.length].g, 480_000, 9200 + i)
  return best
}

interface Finding {
  tier: Difficulty
  archetypeId: string
  par: number
  /** Moves of the generator's route, played; null if it does not win. */
  route: number | null
  /** The long search. */
  best: number
  solutions: number
}

function examine(tier: Difficulty, seed: number): Finding | null {
  let a = seed >>> 0 // mulberry32
  Math.random = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const p = generatePuzzle(tier)
  if (!p) return null
  const route = shortestRoute(p)
  return {
    tier, archetypeId: p.archetypeId ?? '', par: p.optimalMoves, route: route && play(p, route),
    best: longSearch(p), solutions: partitionCount(bagOf(p), 1000),
  }
}

if (WORKER) {
  const [i, n] = WORKER.split('/').map(Number)
  const jobs = TIERS.flatMap((tier, t) => Array.from({ length: N }, (_, k) => ({ tier, seed: FIRST_SEED * 1_000_000 + t * 1000 + k })))
  process.stdout.write(JSON.stringify(jobs.filter((_, j) => j % n === i).map(j => examine(j.tier, j.seed))))
} else {
  const n = Math.max(1, Math.min(16, availableParallelism() - 2))
  const parts = await Promise.all(Array.from({ length: n }, (_, i) => new Promise<(Finding | null)[]>((resolve, reject) => {
    const c = spawn(process.execPath, [...process.execArgv, process.argv[1], String(FIRST_SEED), `${i}/${n}`], { stdio: ['ignore', 'pipe', 'inherit'] })
    let out = ''
    c.stdout.on('data', d => { out += d })
    c.on('close', code => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(`worker ${i} exited with ${code}`))))
  })))
  const all = parts.flat().filter((f): f is Finding => f !== null)
  /** The check itself, so that it can also be shown a wrong par. */
  const isBeaten = (f: Finding): boolean => f.best < f.par
  for (const tier of TIERS) {
    const fs = all.filter(f => f.tier === tier)
    console.log(`=== ${tier} ===`)
    check(`${N} puzzles were generated`, fs.length === N)
    // When the builder's own number is lower than the generator's route, the long
    // search has to come up with a winning route of exactly that length.
    const builder = fs.filter(f => f.route !== f.par)
    check('par is reached by playing a route through the reducer', builder.every(f => f.best === f.par), `${fs.length - builder.filter(f => f.best !== f.par).length}/${fs.length}, ${builder.length} of them with the builder's number`)
    const beaten = fs.filter(isBeaten)
    check('a much longer search with other seeds beats par on at most 5%', beaten.length <= 0.05 * fs.length, `${beaten.length}/${fs.length}${beaten.length ? ': ' + beaten.map(f => `${f.archetypeId} ${f.par}->${f.best}`).join(', ') : ''}`)
    const most = Math.max(...fs.map(f => f.solutions))
    check(`no puzzle has more than ${MAX_SOLUTIONS} solutions`, most <= MAX_SOLUTIONS, `most ${most}`)
  }
  const good = all.find(f => f.tier === 'hard' && !isBeaten(f))!
  const wrong = { ...good, par: good.par + 1 }
  check('control: a par overstated by one is caught', !isBeaten(good) && isBeaten(wrong), `${wrong.archetypeId}: says ${wrong.par}, found ${wrong.best}`)
  console.log(`\n=== SELF-CHECKS: ${passed} passed, ${failed} failed ===`)
}
