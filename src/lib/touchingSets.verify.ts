/**
 * touchingSets.verify.ts — run: `npx tsx src/lib/touchingSets.verify.ts`  (~20 s, on
 * child processes)
 * Sets may touch: a strip of tiles counts when it can be cut into valid sets
 * (`splitStrip` in validator.ts, the only place that rule lives). Checked here:
 *  1. named strips, expected against actual;
 *  2. splitStrip against a separate brute force, on EVERY strip of up to 6 tiles with
 *     values 1-4 (at most two copies of a tile) and on random strips of up to 13;
 *  3. the grid functions: win, marking and lock-in agree;
 *  4. existsNoRelocationWin against brute force on small boards with touching sets
 *     and narrow gaps.
 * The rules are written out again below on purpose, so nothing here checks the
 * validator with the validator.
 */
import { spawn } from 'node:child_process'
import { availableParallelism } from 'node:os'
import { makeTile, type Grid, type Tile } from '../types'
import { existsNoRelocationWin, formsValidSetAlone, obviousSpots } from './archetypes'
import { getInvalidCells, getNewlyValidCells, splitStrip, validateGrid } from './validator'

const COLORS: Tile['c'][] = ['r', 'b', 'a', 'k']
const RANDOM_STRIPS = 400_000
const BOARDS = 3000
const WORKER = process.argv[2] // "i/n" in a child process

// ------------------------------------------------------- the brute force ---

function isSet(t: Tile[]): boolean {
  if (t.length < 3) return false
  if (t.every((x, i) => x.c === t[0].c && x.n === t[0].n + i)) return true
  return t.length <= 4 && t.every(x => x.n === t[0].n) && t.every((x, i) => t.every((y, j) => i === j || x.c !== y.c))
}

/** Every way to cut the strip; the best one by the documented order: most tiles in
 * sets, then fewest sets, then the first set further left, then longer, and so on. */
function bruteSplit(t: Tile[]): [number, number][] {
  const ok: number[][] = t.map((_, i) => { const e: number[] = []; for (let j = i + 3; j <= t.length; j++) if (isSet(t.slice(i, j))) e.push(j); return e })
  let best: [number, number][] = []
  const covered = (s: [number, number][]): number => s.reduce((n, [a, b]) => n + b - a, 0)
  const better = (a: [number, number][], b: [number, number][]): boolean => {
    const d = covered(a) - covered(b) || b.length - a.length
    if (d !== 0) return d > 0
    for (let i = 0; i < a.length; i++) {
      if (a[i][0] !== b[i][0]) return a[i][0] < b[i][0]
      if (a[i][1] !== b[i][1]) return a[i][1] > b[i][1]
    }
    return false
  }
  const rec = (i: number, cur: [number, number][]): void => {
    if (i >= t.length) { if (better(cur, best)) best = [...cur]; return }
    rec(i + 1, cur)
    for (const j of ok[i]) { cur.push([i, j]); rec(j, cur); cur.pop() }
  }
  rec(0, [])
  return best
}

const same = (t: Tile[]): boolean => {
  const got = splitStrip(t)
  const want = bruteSplit(t)
  if (got.sets.length !== want.length || got.sets.some(([a, b], i) => a !== want[i][0] || b !== want[i][1])) return false
  const inSet = new Set(want.flatMap(([a, b]) => Array.from({ length: b - a }, (_, i) => a + i)))
  return got.loose.join() === t.map((_, i) => i).filter(i => !inSet.has(i)).join()
}

const bruteValid = (g: Grid): boolean => g.flat().some(Boolean) && g.every(row => {
  let strip: Tile[] = []
  for (const x of [...row, null]) {
    if (x) { strip.push(x); continue }
    if (strip.length && bruteSplit(strip).reduce((n, [a, b]) => n + b - a, 0) !== strip.length) return false
    strip = []
  }
  return true
})
/** Try every rack tile on every empty cell. */
function bruteWin(g: Grid, rack: Tile[]): boolean {
  if (rack.length === 0) return bruteValid(g)
  for (const row of g) for (let c = 0; c < row.length; c++) {
    if (row[c]) continue
    row[c] = rack[0]
    const won = bruteWin(g, rack.slice(1))
    row[c] = null
    if (won) return true
  }
  return false
}

// ------------------------------------------------------------ generators ---

function prng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
type Rand = () => number
const int = (r: Rand, n: number): number => Math.floor(r() * n)

/** A bag that hands out at most two copies of a tile. */
class Bag {
  used = new Map<string, number>()
  take(n: number, c: Tile['c']): Tile | null {
    const k = `${n}${c}`, copy = this.used.get(k) ?? 0
    if (copy > 1) return null
    this.used.set(k, copy + 1)
    return makeTile(n, c, copy)
  }
}
function randomSet(r: Rand, bag: Bag, values: number, maxRun: number): Tile[] {
  const out: (Tile | null)[] = []
  if (r() < 0.5) {
    const len = 3 + int(r, maxRun - 2), from = 1 + int(r, values - len + 1), c = COLORS[int(r, 4)]
    for (let i = 0; i < len; i++) out.push(bag.take(from + i, c))
  } else {
    const n = 1 + int(r, values), cs = [...COLORS].sort(() => r() - 0.5).slice(0, 3 + int(r, 2))
    for (const c of cs) out.push(bag.take(n, c))
  }
  return out.filter((t): t is Tile => t !== null)
}
/** Sets laid against each other, with strays pushed in, tiles swapped or taken out. */
function randomStrip(r: Rand): Tile[] {
  const len = 1 + int(r, 13), bag = new Bag(), out: Tile[] = []
  while (out.length < len) {
    if (r() < 0.75) out.push(...randomSet(r, bag, 7, 6))
    else { const t = bag.take(1 + int(r, 7), COLORS[int(r, 4)]); if (t) out.push(t) }
  }
  if (r() < 0.3) { const i = int(r, out.length), j = int(r, out.length); [out[i], out[j]] = [out[j], out[i]] }
  if (r() < 0.2) out.splice(int(r, out.length), 1)
  return out.slice(0, len)
}
/** One or two rows of sets with gaps of 0-2, then 1-3 tiles moved to the rack (so
 * often a win exists) or strangers put on it. */
function randomBoard(r: Rand): { grid: Grid; rack: Tile[] } {
  for (;;) {
    const bag = new Bag(), rows = 1 + int(r, 2), cols = 8 + int(r, 3)
    const grid: Grid = Array.from({ length: rows }, () => {
      const row: (Tile | null)[] = new Array(int(r, 3)).fill(null)
      for (let k = 0; k < 2; k++) { row.push(...randomSet(r, bag, 6, 5)); for (let g = int(r, 3); g > 0; g--) row.push(null) }
      while (row.length < cols) row.push(null)
      return row.slice(0, cols)
    })
    const rack: Tile[] = []
    for (let k = 1 + int(r, 3); k > 0; k--) {
      const row = grid[int(r, rows)], c = int(r, cols), t = row[c]
      if (t && r() < 0.75) { rack.push(t); row[c] = null }
      else { const x = bag.take(1 + int(r, 6), COLORS[int(r, 4)]); if (x) rack.push(x) }
    }
    // The search relies on this rule: a rack that is a set by itself is refused earlier.
    if (rack.length && grid.flat().some(Boolean) && !formsValidSetAlone(rack)) return { grid, rack }
  }
}

// ---------------------------------------------------------------- output ---

const show = (t: (Tile | null)[]): string => t.map(x => (x ? `${x.n}${x.c}` : '.')).join(' ')

interface Tally { exhaustive: number; random: number; boards: number; wins: number; touching: number; narrow: number; bad: string[] }

function worker(i: number, n: number): Tally {
  const out: Tally = { exhaustive: 0, random: 0, boards: 0, wins: 0, touching: 0, narrow: 0, bad: [] }
  // Every strip of up to 6 tiles; the first two tiles decide which process does it.
  const count = new Int8Array(16), strip: Tile[] = []
  const all = [0, 1].map(copy => Array.from({ length: 16 }, (_, k) => makeTile(1 + (k >> 2), COLORS[k & 3], copy)))
  const rec = (): void => {
    if (strip.length && (strip.length > 1 || i === 0)) {
      out.exhaustive++
      if (!same(strip) && out.bad.length < 5) out.bad.push(`strip ${show(strip)}`)
    }
    if (strip.length === 6) return
    for (let k = 0; k < 16; k++) {
      if (count[k] === 2) continue
      if (strip.length === 1 && ((strip[0].n - 1) * 64 + COLORS.indexOf(strip[0].c) * 16 + k) % n !== i) continue
      strip.push(all[count[k]++][k])
      rec()
      strip.pop()
      count[k]--
    }
  }
  rec()
  const r = prng(77 + i)
  for (let k = i; k < RANDOM_STRIPS; k += n) {
    const t = randomStrip(r)
    out.random++
    if (!same(t) && out.bad.length < 5) out.bad.push(`strip ${show(t)}`)
  }
  for (let k = i; k < BOARDS; k += n) {
    const { grid, rack } = randomBoard(r)
    const strips = grid.flatMap(row => show(row).split(/(?:^| )\.(?= |$)/).map(s => s.trim()).filter(Boolean))
    out.boards++
    if (strips.some(s => s.split(' ').length > 5)) out.touching++
    if (grid.some(row => row.some((x, c) => !x && row[c - 1] && row[c + 1]))) out.narrow++
    const want = bruteWin(grid, rack), got = existsNoRelocationWin(grid, rack)
    if (want) out.wins++
    if (got.exhausted || got.win !== want) out.bad.push(`board ${grid.map(show).join(' / ')} rack ${show(rack)}: brute ${want}, search ${got.win}${got.exhausted ? ' (gave up)' : ''}`)
  }
  return out
}

let pass = 0, fail = 0
const check = (name: string, ok: boolean, detail = ''): void => {
  if (ok) pass++
  else fail++
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
}

/** "3r 4r . 5b" -> a row; the second time a tile is named it is the second copy. */
function parse(...rows: string[]): Grid {
  const bag = new Bag()
  return rows.map(s => s.split(' ').map(f => (f === '.' ? null : bag.take(parseInt(f), f.slice(-1) as Tile['c']))))
}

if (WORKER) {
  const [i, n] = WORKER.split('/').map(Number)
  process.stdout.write(JSON.stringify(worker(i, n)))
} else {
  console.log('=== 1. named strips: what is marked invalid ("-" = nothing, the row counts) ===')
  const NAMED: [string, string, string][] = [
    ['run + run', '3r 4r 5r 7b 8b 9b', '-'],
    ['run + group (the example that used to be rejected)', '3r 4r 5r 7b 7k 7a', '-'],
    ['group + run', '7b 7k 7a 3r 4r 5r', '-'],
    ['group + group', '7b 7k 7a 9r 9b 9k', '-'],
    ['three sets touching', '3r 4r 5r 7b 7k 7a 1a 2a 3a', '-'],
    ['the same run twice', '3r 4r 5r 3r 4r 5r', '-'],
    ['one long run', '1r 2r 3r 4r 5r 6r 7r 8r 9r 10r 11r 12r 13r', '-'],
    ['group of 4 beside a group of 3, same value', '7r 7b 7a 7k 7r 7b 7a', '-'],
    ['group of 3 beside a group of 4, same value', '7r 7b 7a 7r 7b 7a 7k', '-'],
    ['two identical groups', '7r 7b 7a 7r 7b 7a', '-'],
    ['shared tile that only fits to the right', '5b 5k 5a 5r 6r 7r', '-'],
    ['shared tile that only fits to the left', '5b 5k 5a 5r 7r 8r 9r', '-'],
    ['shared tile, both sides want it, one must lose', '3r 4r 5r 5b 5k', '5b 5k'],
    ['stray at the start', '6b 3r 4r 5r', '6b'],
    ['stray in the middle', '3r 4r 5r 6b 8k 9k 10k', '6b'],
    ['stray at the end', '3r 4r 5r 6b', '6b'],
    ['two leftover tiles', '1a 3r 4r 5r 9k', '1a 9k'],
    ['two leftover tiles together', '3r 4r 5r 9k 1a', '9k 1a'],
    ['descending run beside a valid set', '5r 4r 3r 7b 7k 7a', '5r 4r 3r'],
    ['valid set beside a descending run', '7b 7k 7a 5r 4r 3r', '5r 4r 3r'],
    ['at the left edge, space after', '3r 4r 5r 7b 7k 7a . .', '-'],
    ['at the right edge, space before', '. . 3r 4r 5r 7b 7k 7a', '-'],
    ['five of one value', '7r 7b 7a 7k 7r', '7r'],
    ['two tiles', '3r 4r', '3r 4r'],
  ]
  for (const [name, spec, want] of NAMED) {
    const g = parse(spec)
    const marked = [...getInvalidCells(g)].map(k => g[0][+k.split(',')[1]]!).map(t => `${t.n}${t.c}`).join(' ') || '-'
    check(`${name}: [${spec}] expected ${want}, got ${marked}`, marked === want && validateGrid(g) === (want === '-'))
  }
  {
    const g = parse('3r . .', '4r . .', '5r . .')
    check(`touching only vertically: expected 3 marked, got ${getInvalidCells(g).size}`, getInvalidCells(g).size === 3 && !validateGrid(g))
    const h = parse('3r 4r 5r .', '. 7b 7k 7a')
    check('a valid set under a valid set: expected valid', validateGrid(h) && getInvalidCells(h).size === 0)
    const five = getInvalidCells(parse('7r 7b 7a 7k 7r'))
    check('a tie always gives the same answer: the last of five sevens is marked', [...five].join() === '0,4', [...five].join())
  }

  console.log('\n=== 2. lock-in: what turns valid after a drop ===')
  const lit = (a: string, b: string): string => [...getNewlyValidCells(parse(a), parse(b))].map(k => k.split(',')[1]).join(' ') || '-'
  const LIT: [string, string, string, string][] = [
    ['second set completed against a finished one', '3r 4r 5r 7b 7k .', '3r 4r 5r 7b 7k 7a', '3 4 5'],
    ['a finished set gets a stray beside it', '3r 4r 5r .', '3r 4r 5r 6b', '-'],
    ['the tile that settles both sides', '5b 5k 5a . 6r 7r', '5b 5k 5a 5r 6r 7r', '3 4 5'],
  ]
  for (const [name, a, b, want] of LIT) check(`${name}: columns expected ${want}, got ${lit(a, b)}`, lit(a, b) === want)

  console.log('\n=== 3. wins without moving a tile, and obvious spots ===')
  const EASY: [string, string[], string, boolean][] = [
    ['6b fills the one-cell gap: 3r 4r 5r . 7b 8b 9b', ['3r 4r 5r . 7b 8b 9b'], '6b', true],
    ['two tiles fill a two-cell gap, one for each side', ['3r 4r 5r . . 8b 9b 10b'], '6r 7b', true],
    ['the gap tile fits neither side', ['3r 4r 5r . 7b 8b 9b'], '6k', false],
    ['the tile goes on the outside, against another set', ['. 7b 7k 7a . 1r 2r 3r'], '7r', true],
  ]
  for (const [name, board, rack, want] of EASY) {
    const g = parse(...board), t = parse(rack)[0] as Tile[], got = existsNoRelocationWin(g, t)
    check(`${name}: expected ${want}, got ${got.win}`, got.win === want && !got.exhausted && bruteWin(g, t) === want)
  }
  const spots = (board: string, tile: string): string => { const g = parse(board); return obviousSpots(g, parse(tile)[0][0]!).map(s => s[1]).join(' ') || '-' }
  const SPOTS: [string, string, string, string][] = [
    ['between two sets', '3r 4r 5r . 7b 8b 9b', '6b', '3'],
    ['between two sets, belongs to the left one', '3r 4r 5r . 7b 7k 7a', '6r', '3'],
    ['fourth colour', '. 7b 7k 7a .', '7r', '0 4'],
    ['belongs nowhere', '. 3r 4r 5r .', '9b', '-'],
    ['only the end where the run stays in order', '. 3r 4r 5r .', '6r', '4'],
  ]
  for (const [name, board, tile, want] of SPOTS) check(`obvious spot, ${name}: [${board}] + ${tile}: columns expected ${want}, got ${spots(board, tile)}`, spots(board, tile) === want)

  console.log('\n=== 4. against brute force ===')
  const n = Math.max(1, Math.min(16, availableParallelism() - 2))
  const parts = await Promise.all(Array.from({ length: n }, (_, i) => new Promise<Tally>((resolve, reject) => {
    const c = spawn(process.execPath, [...process.execArgv, process.argv[1], `${i}/${n}`], { stdio: ['ignore', 'pipe', 'inherit'] })
    let out = ''
    c.stdout.on('data', d => { out += d })
    c.on('close', code => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(`worker ${i} exited with ${code}`))))
  })))
  const sum = (k: 'exhaustive' | 'random' | 'boards' | 'wins' | 'touching' | 'narrow'): number => parts.reduce((a, p) => a + p[k], 0)
  const bad = parts.flatMap(p => p.bad)
  for (const b of bad.slice(0, 10)) console.log(`     ${b}`)
  const stripBad = bad.filter(b => b.startsWith('strip')).length
  // Strips of length k over 16 labels with no label three times: 16, 256, 4080, 64320, 1002240, 15429600... counted by formula.
  const expected = [1, 2, 3, 4, 5, 6].reduce((total, k) => {
    // k! times the coefficient of x^k in (1 + x + x^2/2)^16
    let poly = [1]
    for (let i = 0; i < 16; i++) { const p: number[] = new Array(7).fill(0); poly.forEach((a, e) => [1, 1, 0.5].forEach((b, d) => { if (e + d < 7) p[e + d] += a * b })); poly = p }
    let f = 1
    for (let i = 2; i <= k; i++) f *= i
    return total + Math.round(poly[k] * f)
  }, 0)
  check('every strip of up to 6 tiles was visited once', sum('exhaustive') === expected, `${sum('exhaustive').toLocaleString('en')} of ${expected.toLocaleString('en')}`)
  check('splitStrip agrees with brute force on all of them and on the random strips of up to 13', stripBad === 0, `${sum('random').toLocaleString('en')} random, ${stripBad} mismatches`)
  check('existsNoRelocationWin agrees with brute force', bad.length === stripBad, `${sum('boards')} boards, ${sum('wins')} with a win, ${sum('touching')} with touching sets, ${sum('narrow')} with a one-cell gap, ${bad.length - stripBad} mismatches`)
  console.log(`\n=== SELF-CHECKS: ${pass} passed, ${fail} failed ===`)
}
