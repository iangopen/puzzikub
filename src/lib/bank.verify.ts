/**
 * bank.verify.ts — run: `npx tsx src/lib/bank.verify.ts`  (about a minute, on child processes)
 * The stored puzzles of normal play. EVERY one is checked on both boards, as stored and in
 * five random forms: valid start, one solution, no win without moving a tile, the trick
 * fails, par reached by replay, grade as stored, and the rest of
 * bankRules.ts. One broken puzzle per rule shows that the rule can refuse. Then serving:
 * the 48 forms, and which puzzles a browser has seen. Prints no boards.
 */
import { makeTile, type Difficulty, type Grid, type Puzzle, type Tile } from '../types'
import { BANK, formDrop, FORMS, gridText, inForm, nextPuzzle, rackText, SEEN_KEY, toPuzzle, type Bank, type StoredPuzzle } from './bank'
import { bagOf, boardProblems, COUNT, highest, needsMargin, PAR_SEARCHES, problems, ROUTES, RULES, stepProblems } from './bankRules'
import { children, PROCESSES } from './childJobs'
import { lookaheadGrade, shapeSig } from './difficultyProxy'
import { shortestRoute } from './generator'
import type { Drop } from './mixedGoalPlanner'
import { replay } from './searchGenerator'
import { boardSets } from './validator'

const TIERS = Object.keys(RULES) as Difficulty[]
const EXTRA_FORMS = 5
/** Puzzles per tier whose par is attacked with a search four times as long. */
const PAR_SAMPLE = 5

const WORKER = process.argv[2] // "i/n" in a child process
if (WORKER) {
  const [i, n] = WORKER.split('/').map(Number)
  const jobs = TIERS.flatMap(diff => BANK[diff].puzzles.map((s, k) => ({ diff, s, k })))
  console.log(JSON.stringify(jobs.filter((_, j) => j % n === i).map(({ diff, s, k }) => {
    const forms = Array.from({ length: EXTRA_FORMS }, () => FORMS[Math.floor(Math.random() * FORMS.length)])
    const wide = toPuzzle(s, diff, true)
    const longer = k < PAR_SAMPLE ? shortestRoute(wide, undefined, 4 * PAR_SEARCHES)!.length : null
    return { diff, k, bad: problems(s, diff, ROUTES[diff][k], forms), beaten: longer !== null && longer < s.p[0], sampled: longer !== null }
  })))
} else {
  let passed = 0
  let failed = 0
  const check = (name: string, ok: boolean, detail = ''): void => {
    if (ok) passed++
    else failed++
    console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
  }

  console.log('=== 1. the forms ===')
  {
    const p = toPuzzle(BANK.extreme.puzzles[0], 'extreme', true)
    check('48 different forms', FORMS.length === 48 && new Set(FORMS.map(f => { const q = inForm(p, f); return gridText(q.grid) + rackText(q.rack) })).size === 48)
    const twice = FORMS.filter(f => f.mirror && f.colors.join('') === 'rbak').map(f => inForm(inForm(p, f), f))
    check('mirroring twice gives the same puzzle', twice.length === 1 && gridText(twice[0].grid) === gridText(p.grid) && rackText(twice[0].rack) === rackText(p.rack))
    const sig = (q: Pick<Puzzle, 'grid' | 'rack'>): string => shapeSig(q.grid, q.rack)
    check('all forms are one shape', new Set(FORMS.map(f => sig(inForm(p, f)))).size === 1)
    // The rest of what a shape ignores, on a puzzle whose values leave room for a shift.
    const few = toPuzzle(BANK.easy.puzzles.find(s => { const v = bagOf(toPuzzle(s, 'easy', true)).map(t => t.n); return Math.max(...v) < 13 })!, 'easy', true)
    const up = (t: Tile): Tile => makeTile(t.n + 1, t.c, Number(t.id.split('_')[2]))
    const same: [string, Pick<Puzzle, 'grid' | 'rack'>][] = [
      ['rows in another order', { grid: [...few.grid].reverse(), rack: few.rack }],
      ['sets on the other side of the board', { grid: few.grid.map(r => { const sets = boardSets([r]); const out: Grid[0] = r.map(() => null); let c = 0; for (const set of sets.reverse()) { set.forEach(t => { out[c++] = t }); c++ } return out }), rack: few.rack }],
      ['one set per row', toPuzzle(BANK.easy.puzzles.find(s => s.w === gridText(few.grid))!, 'easy', false)],
      ['all numbers one higher', { grid: few.grid.map(r => r.map(t => t && up(t))), rack: few.rack.map(up) }],
      ['the rack in another order', { grid: few.grid, rack: [...few.rack].reverse() }],
    ]
    for (const [what, q] of same) check(`the same shape: ${what}`, sig(q) === sig(few) && gridText(q.grid) + rackText(q.rack) !== gridText(few.grid) + rackText(few.rack))
    const [first, ...others] = few.rack
    check('another shape: one rack tile changed', sig({ grid: few.grid, rack: [first.n > 1 ? makeTile(first.n - 1, first.c) : up(first), ...others] }) !== sig(few))
    check('text and back', TIERS.every(d => BANK[d].puzzles.every(s => gridText(toPuzzle(s, d, true).grid) === s.w && gridText(toPuzzle(s, d, false).grid) === s.n && rackText(toPuzzle(s, d, true).rack) === s.r)))
  }

  console.log('\n=== 2. serving ===')
  {
    const memory = (): Pick<Storage, 'getItem' | 'setItem'> & { data: Map<string, string> } => {
      const data = new Map<string, string>()
      return { data, getItem: k => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v) } }
    }
    const some = (n: number, stamp: string): Bank => ({ stamp, puzzles: BANK.hard.puzzles.slice(0, n) })
    const shapeOf = (p: Puzzle | null): string => shapeSig(p!.grid, p!.rack)
    const store = memory()
    const ten = some(10, 'ten')
    const served = Array.from({ length: 10 }, () => shapeOf(nextPuzzle('hard', true, store, ten)))
    check('ten puzzles: all ten before any repeat', new Set(served).size === 10)
    const more = Array.from({ length: 5 }, () => shapeOf(nextPuzzle('hard', true, store, ten)))
    check('then again, but not the last five', new Set(more).size === 5 && more.every(x => served.indexOf(x) < 5))
    const seen = (): number => JSON.parse(store.data.get(SEEN_KEY)!).hard.seen.length
    nextPuzzle('easy', true, store)
    check('each tier is remembered by itself', seen() === 10 && JSON.parse(store.data.get(SEEN_KEY)!).easy.seen.length === 1)
    nextPuzzle('hard', true, store, some(10, 'rebuilt'))
    check('a rebuilt bank starts afresh', seen() === 1)
    const blocked = { getItem: () => { throw new Error('SecurityError') }, setItem: () => { throw new Error('QuotaExceededError') } }
    const eight = some(8, 'blocked')
    check('storage that throws: still served, and no repeat within the visit', new Set(Array.from({ length: 8 }, () => shapeOf(nextPuzzle('hard', true, blocked, eight)))).size === 8)
    for (const junk of ['{oops', '7', '{"hard":5}', '{"hard":{"stamp":"junk","seen":[99,-1,"x",null]}}']) {
      const bad = memory()
      bad.data.set(SEEN_KEY, junk)
      check(`junk in storage is ignored: ${junk}`, nextPuzzle('hard', true, bad, some(3, 'junk')) !== null)
    }
    check('an empty tier gives null', nextPuzzle('hard', true, memory(), some(0, 'none')) === null)
    const sizes = [true, false].map(w => nextPuzzle('extreme', w, memory())!.grid[0].length)
    check('wide and narrow boards', sizes[0] === 12 && sizes[1] === 7, sizes.join(' and '))
  }

  console.log('\n=== 3. one broken puzzle per rule ===')
  {
    const stored = BANK.hard.puzzles[0]
    const good = toPuzzle(stored, 'hard', true)
    const route: Drop[] | null = ROUTES.hard[0][0]
    const grade = highest(stored.g)
    check('the puzzle itself passes', problems(stored, 'hard', ROUTES.hard[0]).length === 0)
    const refused = (why: string, p: Puzzle, g = grade, r: Drop[] | null = route): void => {
      const got = boardProblems(p, null, r, g)
      check(`refused: ${why}`, got.includes(why), got.join('; '))
    }
    /** A puzzle written out: rows "4r 5r 6r", "." = empty. */
    const make = (rows: string[], rack: string, diff: Difficulty = 'hard'): Puzzle => {
      const text = (x: string): string => x.split(' ').map(f => f === '.' ? '.' : 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'[(parseInt(f) - 1) * 4 + 'rbak'.indexOf(f.slice(-1))]).join('')
      return toPuzzle({ w: rows.map(text).join('/'), n: '', r: text(rack), p: [1, 1], a: 'test', g: [], c: 0 }, diff, true)
    }
    const row = good.grid.findIndex(r => r.some(Boolean))
    const gap = good.grid.map((r, i) => { if (i !== row) return r; const c = r.findIndex(Boolean), q = [...r]; q[c] = null; return q })
    const loose = good.grid[row].find(Boolean)!
    const spare = good.grid.findIndex(r => r.every(t => t === null))
    refused('the starting board is not valid', { ...good, grid: gap.map((r, i) => (i === spare ? [loose, ...r.slice(1)] : r)) })
    refused('no solution', make(['5r 6r 7r . .', '. . . . .'], '9b'), 0, null)
    refused('par is not reached by replay', { ...good, optimalMoves: good.optimalMoves - 1 })
    refused('par is not reached by replay', good, grade, null)
    refused('the stored grade is wrong', good, grade + 1)
    const block = make(['5r 6r 7r . .', '5b 6b 7b . .', '5a 6a 7a . .', '. . . . .'], '9r 9b 9a')
    refused('more than one solution', block, 0, null)
    refused('can be won without moving a board tile', block, 0, null)
    refused('the rack is a set by itself', block, 0, null)
    refused('the three-rule trick solves it', block, 0, null)
    refused('not the size of its tier', block, 0, null)
    refused('two starting sets touch', make(['5r 6r 7r 9r 9b 9a .', '. . . . . . .'], '8r'), 0, null)
    // The first row with tiles, moved until it stands against the left or the right edge.
    const AT_EDGE = 'a set stands against the edge of a row with room for a margin'
    const push = (toLeft: boolean): Grid => good.grid.map((r, i) => (i !== row ? r : toLeft ? [...r.slice(1), r[0]] : [r[r.length - 1], ...r.slice(0, -1)]))
    refused(AT_EDGE, { ...good, grid: push(true) })
    refused(AT_EDGE, { ...good, grid: push(false) })
    // Rows with room for one margin only: it belongs where a run can grow.
    const edge = (text: string): boolean => needsMargin(make([text], '9b').grid)
    check('one margin, on the side of the run that can grow: allowed', !edge('. 3r 4r 5r 6r 7r . 9b 10b 11b 12b 13b') && !edge('1r 2r 3r 4r 5r . 8b 9b 10b 11b 12b .'))
    check('refused: one margin, on the side of the run that cannot', edge('3r 4r 5r 6r 7r . 9b 10b 11b 12b 13b .') && edge('. 1r 2r 3r 4r 5r . 8b 9b 10b 11b 12b'))
    check('no room for a margin at all: allowed', !edge('3r 4r 5r 6r 7r 8r . 8b 9b 10b 11b 12b'))
    refused('a rack tile finishes a standing row', make(['5r 6r 7r . .', '. . . . .'], '8r'), 0, null)
    refused('too few rows to split', make(['5r 6r 7r . .', '. . . . .'], '8r'), 0, null)
    refused('too many rows are finished already', make(['1r 2r 3r .', '1b 2b 3b .', '9r 9b 9a .', '11k 12k 13k .', '5a 6a 7a .'], '9k'), 0, null)
    const other: StoredPuzzle = { ...stored, n: BANK.hard.puzzles[1].n }
    check('refused: the two boards have different tiles', problems(other, 'hard', ROUTES.hard[0]).includes('the two boards have different tiles'))
    // A hard puzzle, asked for what the other tiers need.
    const shallow = BANK.hard.puzzles.findIndex(s => highest(s.g) === 2)
    const as = (diff: Difficulty): string[] => problems(BANK.hard.puzzles[shallow], diff, ROUTES.hard[shallow])
    check('refused: too few deep steps', as('extreme').includes('too few deep steps'))
    check('refused: too many deep steps', as('medium').includes('too many deep steps'))
    check('refused: its highest grade is outside its tier', as('easy').includes('its highest grade is outside its tier'))
    check('refused: too many rows to split', as('easy').includes('too many rows to split'))
    // One form that does not fit is enough.
    const wobbly = BANK.hard.puzzles.map(s => bagOf(toPuzzle(s, 'hard', true))).flatMap(bag => {
      const steps = FORMS.map(f => lookaheadGrade(inForm({ ...good, grid: [], rack: bag }, f).rack).steps.slice(2).reduce((a, b) => a + b, 0))
      return Math.max(...steps) > steps[0] ? [{ bag, most: steps[0] }] : []
    })[0]
    check('refused: too many deep steps in one of the other forms only', !!wobbly && stepProblems(wobbly.bag, { ...RULES.hard, deep: { grade: 2, steps: [0, wobbly.most] } }).includes('too many deep steps'))
  }

  console.log(`\n=== 4. every stored puzzle, on both boards, as stored and in ${EXTRA_FORMS} random forms ===`)
  interface Row { diff: Difficulty; k: number; bad: string[]; beaten: boolean; sampled: boolean }
  const rows = (await children<Row[]>(Array.from({ length: PROCESSES }, (_, i) => `${i}/${PROCESSES}`))).flat()
  for (const diff of TIERS) {
    const of = rows.filter(r => r.diff === diff)
    const bad = of.filter(r => r.bad.length)
    check(`${diff}: ${of.length} puzzles, ${of.length * 2 * (EXTRA_FORMS + 1)} boards, all good`, of.length === BANK[diff].puzzles.length && of.length === COUNT && bad.length === 0,
      bad.slice(0, 3).map(r => `${r.k}: ${r.bad.join(', ')}`).join('; '))
    const sampled = of.filter(r => r.sampled)
    const beaten = sampled.filter(r => r.beaten).length
    check(`${diff}: a search four times as long beats par on at most 1 of ${PAR_SAMPLE}`, sampled.length > 0 && beaten <= 1, `${beaten} of ${sampled.length}`)
    const plain = BANK[diff].puzzles.map(s => toPuzzle(s, diff, false))
    const shapes = new Set(plain.map(p => shapeSig(p.grid, p.rack))).size
    const boards = new Set(plain.map(p => shapeSig(p.grid, []))).size
    check(`${diff}: no two share a shape or a starting board`, shapes === COUNT && boards === COUNT, `${shapes} shapes, ${boards} boards`)
  }
  // Mirroring reverses the columns, so a margin on the left has to come back on the right.
  const wrong = (p: Puzzle, route: Drop[]): number => FORMS.filter(f => {
    const q = inForm(p, f)
    const end = replay(q.grid, q.rack, route.map(d => formDrop(d, p, f)))
    return needsMargin(q.grid) || !end.won || end.moves !== p.optimalMoves
  }).length
  const bad = TIERS.flatMap(d => BANK[d].puzzles.flatMap((s, k) => [true, false].map((w, i) => wrong(toPuzzle(s, d, w), ROUTES[d][k][i]))))
  check('all 48 forms, 24 of them mirrored: the margins hold and par is reached by replay, on every board', bad.length === 8 * COUNT && bad.every(n => n === 0), `${bad.length * FORMS.length} boards`)
  check('no template in any tier', TIERS.every(d => BANK[d].puzzles.every(s => s.a === 'search')))
  check('the grade is the one a fresh look gives', TIERS.every(d => BANK[d].puzzles.every(s => lookaheadGrade(bagOf(toPuzzle(s, d, true))).steps.join() === s.g.join())))

  console.log(`\n=== SELF-CHECKS: ${passed} passed, ${failed} failed ===`)
}
