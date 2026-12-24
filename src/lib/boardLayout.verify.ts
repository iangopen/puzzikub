/**
 * boardLayout.verify.ts — run: `npx tsx src/lib/boardLayout.verify.ts [first seed]`
 * (one to two minutes, on child processes). The wide starting board, on 200 generated
 * puzzles per tier and 200 search puzzles per search tier, all from fixed seeds:
 *  - the layout moves sets and nothing else, leaves room between them and at the edges, at
 *    least one empty row, and room for every solution;
 *  - it is at least as wide as tall and never over 12 columns;
 *  - no puzzle is won without moving a tile, and par is reached by replay;
 *  - a narrow screen still gets the builder's own board.
 */
import { spawn } from 'node:child_process'
import { availableParallelism } from 'node:os'
import { makeTile, type Difficulty, type Grid, type Tile } from '../types'
import { existsNoRelocationWin, obviousSpots } from './archetypes'
import { needsMargin } from './bankRules'
import { layOutWide, pairUp, WIDE_COLS } from './boardLayout'
import { boardWidth, tileMetrics, wideBoardFits } from './boardScale'
import { seedRandom as seeded } from './childJobs'
import { partitions } from './difficultyProxy'
import { drawPuzzle, generatePuzzle, MAX_SOLUTIONS, shortestRoute, type ForceType } from './generator'
import { replay } from './searchGenerator'
import { boardSets, validateGrid } from './validator'

const N = 200
const FIRST_SEED = Number(process.argv[2] ?? 1)
const WORKER = process.argv[3] // "i/n" in a child process
const KINDS: { tier: Difficulty; force?: ForceType }[] = [
  { tier: 'easy' }, { tier: 'medium' }, { tier: 'hard' }, { tier: 'extreme' },
  { tier: 'hard', force: 'search' }, { tier: 'extreme', force: 'search' },
]

interface Finding {
  kind: number
  archetypeId: string
  rows: number
  cols: number
  before: [number, number]
  par: number
  /** Par of the same puzzle on the builder's board. */
  narrowPar: number
  /** Names of the rules this puzzle breaks. */
  bad: string[]
}

const face = (t: Tile): string => `${t.n}${t.c}`
const board = (g: Grid): string => g.map(r => r.map(t => (t ? t.id : '.')).join(' ')).join('/')
const setKeys = (g: Grid): string => boardSets(g).map(s => s.map(t => t.id).join(' ')).sort().join('/')
const height = (rows: number): number => { const m = tileMetrics(1); return rows * m.h + (rows - 1) * m.gap + 2 * m.pad }


/** What is wrong with `after` as a layout of the sets on `before`. */
function layoutProblems(before: Grid, after: Grid, rack: Tile[]): string[] {
  const strips = after.flatMap(r => r.map(t => (t ? 'x' : ' ')).join('').split(' ').filter(Boolean))
  const sets = boardSets(after)
  const bag = [...sets.flat(), ...rack]
  const rules: [boolean, string][] = [
    [setKeys(before) === setKeys(after), 'other sets than the builder made'],
    [validateGrid(after), 'not a valid board'],
    [strips.length === sets.length, 'sets touch'],
    [!needsMargin(after), 'a set at the edge of a row with room for a margin'],
    [after.some(r => r.every(t => t === null)), 'no empty row'],
    [after.every(r => r.length === after[0].length) && after[0].length <= WIDE_COLS, `more than ${WIDE_COLS} columns`],
    [boardWidth(after[0].length, 1) >= height(after.length), 'taller than wide'],
    [partitions(bag, MAX_SOLUTIONS).every(p => pairUp(p.map(s => s.length), after[0].length).length < after.length), 'a solution does not fit'],
  ]
  return rules.filter(([ok]) => !ok).map(([, why]) => why)
}

function examine(kind: number, seed: number): Finding {
  const { tier, force } = KINDS[kind]
  seeded(seed)
  const built = drawPuzzle(tier, force)!
  seeded(seed)
  const narrow = generatePuzzle(tier, force, false)!
  seeded(seed)
  const p = generatePuzzle(tier, force)!
  const bad: string[] = []
  // A puzzle refused after the layout is drawn again, so then there is nothing to compare with.
  const redrawn = p.rack.map(face).join() !== built.rack.map(face).join()
  if (redrawn) bad.push('(drawn again)')
  else bad.push(...layoutProblems(built.grid, p.grid, p.rack))
  if (board(narrow.grid) !== board(built.grid)) bad.push('the narrow board is not the builder\'s')
  const still = existsNoRelocationWin(p.grid, p.rack)
  if (still.win || still.exhausted) bad.push('won without moving a tile')
  const route = shortestRoute(p)
  const end = route && replay(p.grid, p.rack, route)
  if (!end?.won || end.moves !== p.optimalMoves) bad.push('par not reached by replay')
  // A tempting rack tile has to stay tempting, or the trap is gone.
  if (/decoy|redherring|composed/.test(built.archetypeId!) && !redrawn &&
    built.rack.some(t => obviousSpots(built.grid, t).length > 0 && obviousSpots(p.grid, t).length === 0)) bad.push('a trap lost its obvious spot')
  if (force === 'search' || p.archetypeId === 'chain') {
    if (p.grid[0].length !== WIDE_COLS) bad.push('not 12 columns')
    if (p.grid.some(r => r.some(Boolean) && r.findIndex(Boolean) > 1 && r.findLastIndex(Boolean) < WIDE_COLS - 2)) bad.push('sets away from the edges')
    const perRow = p.grid.map(r => boardSets([r]).length).filter(Boolean)
    if (perRow.some(n => n > 2) || perRow.filter(n => n === 1).length > 1) bad.push('not two sets per row')
  }
  return { kind, archetypeId: p.archetypeId!, rows: p.grid.length, cols: p.grid[0].length, before: [built.grid.length, built.grid[0].length], par: p.optimalMoves, narrowPar: narrow.optimalMoves, bad }
}

let passed = 0
let failed = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) passed++
  else failed++
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
}

if (WORKER) {
  const [i, n] = WORKER.split('/').map(Number)
  const jobs = KINDS.flatMap((_, kind) => Array.from({ length: N }, (_, k) => ({ kind, seed: FIRST_SEED * 1_000_000 + kind * 1000 + k })))
  process.stdout.write(JSON.stringify(jobs.filter((_, j) => j % n === i).map(j => examine(j.kind, j.seed))))
} else {
  console.log('=== 1. pairing, by hand ===')
  const pairs = (sizes: number[], cols: number): string => pairUp(sizes, cols).map(p => p.map(i => sizes[i]).join('+')).sort().join(' ')
  const PAIRS: [string, number[], number, string][] = [
    ['long ones go with short ones', [5, 5, 3, 3], 12, '5+3 5+3'],
    ['one is left over', [5, 4, 3], 12, '4 5+3'],
    ['two sixes leave no gap in 12 columns', [6, 6], 12, '6 6'],
    ['six and five just fit', [6, 5], 12, '6+5'],
    ['a long run stays alone, the others still pair', [10, 4, 3], 12, '10 4+3'],
  ]
  for (const [name, sizes, cols, want] of PAIRS) check(`${name}: ${sizes.join(' ')} in ${cols}: expected ${want}, got ${pairs(sizes, cols)}`, pairs(sizes, cols) === want)

  console.log('\n=== 2. margins, by hand: free cells left and right of the row ===')
  {
    const run = (from: number, to: number, c: Tile['c']): Tile[] => Array.from({ length: to - from + 1 }, (_, i) => makeTile(from + i, c))
    const group = (n: number, size: number): Tile[] => (['r', 'b', 'a', 'k'] as const).slice(0, size).map(c => makeTile(n, c))
    // Which set stands on the left is drawn at random, so all that is listed must turn up.
    const MARGINS: [string, Tile[], Tile[], string][] = [
      ['room for both', run(3, 6, 'r'), run(4, 7, 'b'), '1+1'],
      ['one margin, both runs can grow', run(3, 7, 'r'), run(4, 8, 'b'), '1+0'],
      ['one margin, only one run can grow both ways', run(1, 5, 'r'), run(3, 7, 'b'), '0+1 1+0'],
      ['one margin, only the run can grow', run(4, 9, 'r'), group(9, 4), '0+1 1+0'],
      ['no room', run(3, 8, 'r'), run(4, 8, 'b'), '0+0'],
      ['one set of ten', run(2, 11, 'r'), [], '1+1'],
      ['one set of eleven, 1 to 11', run(1, 11, 'r'), [], '0+1'],
      ['one set of eleven, 3 to 13', run(3, 13, 'r'), [], '1+0'],
    ]
    for (const [name, a, b, want] of MARGINS) {
      const got = new Set<string>()
      for (let seed = 1; seed <= 40; seed++) {
        seeded(seed)
        const row = layOutWide([a, b].filter(s => s.length), [[3]]).find(r => r.some(t => t?.id === a[0].id))!
        got.add(`${row.findIndex(Boolean)}+${row.length - 1 - row.findLastIndex(Boolean)}`)
      }
      check(`${name}: expected ${want}, got ${[...got].sort().join(' ')}`, [...got].sort().join(' ') === want)
    }
  }

  console.log('\n=== 3. which screens get it ===')
  check('a 390 px phone does not, a 768 px tablet and a desktop do', !wideBoardFits(390) && wideBoardFits(768) && wideBoardFits(1280))
  check('the line is where 12 columns at 75% stop fitting', wideBoardFits(boardWidth(WIDE_COLS, 0.75) + 40) && !wideBoardFits(boardWidth(WIDE_COLS, 0.75) + 39))

  console.log('\n=== 4. the checks themselves catch a bad layout ===')
  {
    const run = (n: number, c: Tile['c']): Tile[] => [0, 1, 2].map(i => makeTile(n + i, c))
    const sets = [run(1, 'r'), run(4, 'b'), run(7, 'a'), run(10, 'k')]
    const good = layOutWide(sets, [[3, 3, 3, 3]])
    const from: Grid = sets.map(s => [...s])
    const e = new Array<null>(6).fill(null)
    check('a good one passes', layoutProblems(from, good, []).length === 0, layoutProblems(from, good, []).join())
    const caught = (g: Grid, why: string): boolean => layoutProblems(from, g, []).includes(why)
    check('sets that touch', caught([[...sets[0], ...sets[1], ...e], [...sets[2], ...sets[3], ...e], [...e, ...e]], 'sets touch'))
    check('a set against the edge', caught(good.map((r, i) => (i ? r : [...r.slice(1), null])), 'a set at the edge of a row with room for a margin'))
    check('no empty row', caught(good.filter(r => r.some(Boolean)), 'no empty row'))
    check('a set that went missing', caught(good.map((r, i) => (i ? r : r.map(() => null))), 'other sets than the builder made'))
    check('a tall board', caught([...sets.map(s => [...s, null]), [null, null, null, null]], 'taller than wide'))
  }

  console.log(`\n=== 5. ${N} puzzles of each kind ===`)
  const n = Math.max(1, Math.min(16, availableParallelism() - 2))
  const parts = await Promise.all(Array.from({ length: n }, (_, i) => new Promise<Finding[]>((resolve, reject) => {
    const c = spawn(process.execPath, [...process.execArgv, process.argv[1], String(FIRST_SEED), `${i}/${n}`], { stdio: ['ignore', 'pipe', 'inherit'] })
    let out = ''
    c.stdout.on('data', d => { out += d })
    c.on('close', code => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(`worker ${i} exited with ${code}`))))
  })))
  const all = parts.flat()
  const range = (xs: number[]): string => { const [a, b] = [Math.min(...xs), Math.max(...xs)]; return a === b ? `${a}` : `${a}-${b}` }
  const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[xs.length >> 1]
  console.log('| puzzles | n | rows x columns before | after | median pixels before | after | at least as wide as tall before | after | median par on the old board | on the new |\n|---|---|---|---|---|---|---|---|---|---|')
  const groups = [...new Set(all.map(f => `${f.kind} ${f.archetypeId}`))].sort()
  for (const g of groups) {
    const fs = all.filter(f => `${f.kind} ${f.archetypeId}` === g)
    const size = (rc: [number, number][]): string => `${range(rc.map(x => x[0]))} x ${range(rc.map(x => x[1]))}`
    const px = (rc: [number, number][]): string => `${median(rc.map(x => boardWidth(x[1], 1)))}x${median(rc.map(x => height(x[0])))}`
    const wide = (rc: [number, number][]): string => `${Math.round(100 * rc.filter(x => boardWidth(x[1], 1) >= height(x[0])).length / rc.length)}%`
    const before = fs.map(f => f.before)
    const after = fs.map((f): [number, number] => [f.rows, f.cols])
    console.log(`| ${KINDS[fs[0].kind].tier} ${fs[0].archetypeId} | ${fs.length} | ${size(before)} | ${size(after)} | ${px(before)} | ${px(after)} | ${wide(before)} | ${wide(after)} | ${median(fs.map(f => f.narrowPar))} | ${median(fs.map(f => f.par))} |`)
  }
  for (const [k, { tier, force }] of KINDS.entries()) {
    const fs = all.filter(f => f.kind === k)
    const bad = fs.flatMap(f => f.bad.filter(b => b !== '(drawn again)').map(b => `${f.archetypeId}: ${b}`))
    const again = fs.filter(f => f.bad.includes('(drawn again)')).length
    check(`${force ?? 'shipped mix'}, ${tier}: every rule holds on ${N} puzzles`, fs.length === N && bad.length === 0, bad.length ? [...new Set(bad)].map(b => `${b} x${bad.filter(x => x === b).length}`).join('; ') : `${again} drawn again after the layout`)
    check('  0 won without moving a tile, every par reached by replay', !bad.some(b => /won without|par not/.test(b)))
  }
  console.log(`\n=== SELF-CHECKS: ${passed} passed, ${failed} failed ===`)
}
