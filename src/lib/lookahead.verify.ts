/**
 * lookahead.verify.ts — run: `npx tsx src/lib/lookahead.verify.ts`  (work is spread over child processes)
 * lookaheadGrade against (1) small bags whose grade is known, (2) a second, literal and
 * slow version of the definition, and (3) the only solution of 300 generated puzzles.
 */
import { spawn } from 'node:child_process'
import { availableParallelism } from 'node:os'
import { makeTile, type Tile } from '../types'
import { countsOf, lookaheadGrade, partitions, setsContaining, type Counts, type LSet } from './difficultyProxy'
import { buildSearchPuzzle } from './searchGenerator'

let passed = 0
let failed = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) passed++
  else failed++
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
}

/** "4r 5r" → tiles; a second copy gets the next id. */
function bagOf(text: string): Tile[] {
  const seen = new Map<string, number>()
  return text.trim().split(/\s+/).map(f => {
    const copy = seen.get(f) ?? 0
    seen.set(f, copy + 1)
    return makeTile(parseInt(f), f.slice(-1) as Tile['c'], copy)
  })
}

// ------------------------------------------------ the definition, word for word ---

const without = (cnt: Counts, s: LSet): Counts => { const c = cnt.slice() as Counts; for (const i of s) c[i]--; return c }
const labels = (cnt: Counts): number[] => [...cnt.keys()].filter(i => cnt[i] > 0)

/** Commit `s` and play out every grade 0 step. Null = some tile then has no set left. */
function playOut(cnt: Counts, s: LSet): Counts | null {
  let c = without(cnt, s)
  for (;;) {
    const options = labels(c).map(i => setsContaining(c, i))
    if (options.some(o => o.length === 0)) return null
    const only = options.find(o => o.length === 1)
    if (!only) return c
    c = without(c, only[0])
  }
}
function contradiction(cnt: Counts, s: LSet, level: number): boolean {
  const c = playOut(cnt, s)
  if (!c) return true
  return level > 1 && labels(c).some(i => setsContaining(c, i).every(t => contradiction(c, t, level - 1)))
}
/** The grade of the next step, up to `max`; `max` + 1 if none of those works. */
function literalStep(cnt: Counts, max: number): number {
  if (labels(cnt).some(i => setsContaining(cnt, i).length === 1)) return 0
  for (let d = 1; d <= max; d++)
    if (labels(cnt).some(i => { const o = setsContaining(cnt, i); return o.filter(s => !contradiction(cnt, s, d)).length === 1 })) return d
  return max + 1
}

interface Tested {
  size: string; tiles: number; grade: number; steps: number[]
  /** Committed sets that are not in the only solution. */ wrong: number
  /** Steps where the literal definition gives another grade. */ literal: number
  /** Of five random relabellings / mirrors, those with another highest grade. */ relabelled: number
}
/** One puzzle, graded and then followed step by step. */
function test(size: string, N: number, K: number, minSplit: number): Tested {
  const bag = buildSearchPuzzle({ N, K, minSplit, M: 1 })!.allTiles
  const { grade, steps, order } = lookaheadGrade(bag)
  const all = partitions(bag, 2)
  const left = all[0].map(x => x.join())
  let wrong = all.length === 1 ? 0 : 99
  const again = new Array<number>(steps.length).fill(0)
  let cnt = countsOf(bag)
  for (const set of order) {
    const at = left.indexOf(set.join())
    if (at < 0) wrong++
    else left.splice(at, 1)
    again[literalStep(cnt, 3)]++
    cnt = without(cnt, set)
  }
  // The literal version stops at 3: grade 4 and beyond are one class here.
  const upTo3 = [...steps.slice(0, 4), steps[4] + steps[5], 0]
  let relabelled = 0
  for (let k = 0; k < 5; k++) {
    const to = [0, 1, 2, 3].sort(() => Math.random() - 0.5)
    const mirror = Math.random() < 0.5
    const other = bag.map(t => makeTile(mirror ? 14 - t.n : t.n, COLORS[to[COLORS.indexOf(t.c)]], Number(t.id.slice(-1))))
    if (lookaheadGrade(other).grade !== grade) relabelled++
  }
  return { size, tiles: bag.length, grade, steps, wrong: wrong + left.length, literal: again.reduce((n, x, i) => n + Math.abs(x - upTo3[i]), 0), relabelled }
}
const COLORS: Tile['c'][] = ['r', 'b', 'a', 'k']
const SIZES: [string, number, number, number][] = [['N=8, K=3', 8, 3, 4], ['N=10, K=4', 10, 4, 5], ['N=14, K=6', 14, 6, 7]]
const EACH = 100

const WORKER = process.argv[2] // "i/n" in a child process
if (WORKER) {
  const [i, n] = WORKER.split('/').map(Number)
  const jobs = SIZES.flatMap(size => Array.from({ length: EACH }, () => size))
  process.stdout.write(JSON.stringify(jobs.filter((_, j) => j % n === i).map(j => test(...j))))
} else {
  console.log('=== 1. small bags with a known grade ===')
  // "Got" comes from lookaheadGrade, "literal" from the definition written out above.
  const CASES: [number, string, string][] = [
    [0, 'a run and a group that share nothing', '1r 2r 3r 9b 9a 9k'],
    [0, 'one group, one run, one shared colour and number', '6a 6b 6r 6r 7r 8r'],
    // 4r can join 456 or 4567. After 456, 5b has only 567b left, then 5a only 567a, and 7r has nothing.
    [1, 'a 3x3 block with one tile on the end', '4r 5r 6r 7r 5b 6b 7b 5a 6a 7a'],
    // Every group of four or of 7r with 7b leaves some tile without a partner.
    [1, 'two groups of one number', '7a 7a 7b 7k 7k 7r'],
    // 5r can join 567 or 5678. After 567 the five 8s are left, two of them red: nothing is
    // stranded and nothing is forced, so level 1 sees no problem. Level 2 does: whichever
    // group takes one red 8, the other red 8 has none.
    [2, 'a run that must take one of two equal tiles', '5r 6r 7r 8r 8r 8a 8b 8k'],
    [3, 'six sets', '3a 4a 5a 3b 3b 4b 5b 2k 3k 3k 4k 4k 5k 5k 3r 3r 4r 5r'],
  ]
  for (const [grade, what, text] of CASES) {
    const g = lookaheadGrade(bagOf(text))
    let cnt = countsOf(bagOf(text))
    const literal = Math.max(...g.order.map(set => { const d = literalStep(cnt, 3); cnt = without(cnt, set); return d }))
    check(`grade ${grade}: ${what}`, g.grade === grade && literal === grade, `got ${g.grade}, literal ${literal}, steps per grade ${g.steps.join(' ')}`)
  }
  {
    const block = lookaheadGrade(bagOf('5r 6r 7r 5b 6b 7b 5a 6a 7a'))
    check('a 3x3 block has two solutions: one free choice, not a grade', block.choices === 1 && block.grade === 0 && block.order.length === 3, `choices ${block.choices}, steps ${block.steps.join(' ')}`)
    const none = lookaheadGrade(bagOf('1r 2r 9b'))
    check('a bag without a solution takes no steps', none.order.length === 0 && none.grade === 0)
  }

  console.log(`\n=== 2. ${EACH * SIZES.length} generated puzzles, step by step ===`)
  const n = Math.min(16, Math.max(1, availableParallelism() - 2))
  const out = (await Promise.all(Array.from({ length: n }, (_, i) => new Promise<Tested[]>(done => {
    const c = spawn(process.execPath, [...process.execArgv, process.argv[1], `${i}/${n}`], { stdio: ['ignore', 'pipe', 'inherit'] })
    let text = ''
    c.stdout.on('data', d => { text += d })
    c.on('close', () => { try { done(JSON.parse(text)) } catch { done([]) } })
  })))).flat()
  const sum = (f: (t: Tested) => number): number => out.reduce((m, t) => m + f(t), 0)
  const taken = sum(t => t.steps.reduce((a, b) => a + b, 0))
  check('every puzzle came back', out.length === EACH * SIZES.length, `${out.length}`)
  check('every step commits a set of the only solution, and all of them', out.length > 0 && sum(t => t.wrong) === 0, `${taken} steps, ${sum(t => t.wrong)} wrong`)
  check('every step has the grade the literal definition gives', out.length > 0 && sum(t => t.literal) === 0, `${taken} steps, ${sum(t => t.literal)} different`)
  check('five relabelled or mirrored versions of each have the same highest grade', sum(t => t.relabelled) === 0, `${out.length * 5} versions`)
  check('grades 1, 2 and 3 were all met', [1, 2, 3].every(g => out.some(t => t.grade === g)))
  for (const [size] of SIZES) {
    const of = out.filter(t => t.size === size)
    console.log(`    ${size}: highest grade 0..5 = ${[0, 1, 2, 3, 4, 5].map(g => of.filter(t => t.grade === g).length).join(' ')}`)
  }
  console.log(`\n=== SELF-CHECKS: ${passed} passed, ${failed} failed ===`)
}
