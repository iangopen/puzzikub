/**
 * bank.verify.ts — run: `npx tsx src/lib/bank.verify.ts`  (about a minute, on child processes)
 * The stored puzzles of normal play. EVERY one is checked on both boards, as stored and in
 * five random forms: valid start, one solution, no win without moving a tile, the trick
 * fails (hard and extreme), par reached by replay, grade as stored, and the rest of
 * bankRules.ts. One broken puzzle per rule shows that the rule can refuse. Then serving:
 * the 48 forms, and which puzzles a browser has seen. Prints no boards.
 */
import type { Difficulty, Puzzle } from '../types'
import { BANK, FORMS, gridText, inForm, nextPuzzle, rackText, SEEN_KEY, toPuzzle, type Bank, type StoredPuzzle } from './bank'
import { bagOf, boardProblems, COUNT, DEEP, highest, PAR_SEARCHES, problems, puzzleKey, ROUTES } from './bankRules'
import { children, PROCESSES } from './childJobs'
import { lookaheadGrade, shapeSig } from './difficultyProxy'
import { shortestRoute } from './generator'
import type { Drop } from './mixedGoalPlanner'

const TIERS = Object.keys(COUNT) as Difficulty[]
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
    check('all forms have one key', new Set(FORMS.map(f => puzzleKey(inForm(p, f)))).size === 1)
    check('all forms are one shape', new Set(FORMS.map(f => { const q = inForm(p, f); return shapeSig(q.grid, q.rack) })).size === 1)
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
    refused('a rack tile finishes a standing row', make(['5r 6r 7r . .', '. . . . .'], '8r'), 0, null)
    refused('too few rows to split', make(['5r 6r 7r . .', '. . . . .'], '8r'), 0, null)
    refused('too many rows are finished already', make(['1r 2r 3r .', '1b 2b 3b .', '9r 9b 9a .', '11k 12k 13k .', '5a 6a 7a .'], '9k'), 0, null)
    const other: StoredPuzzle = { ...stored, n: BANK.hard.puzzles[1].n }
    check('refused: the two boards have different tiles', problems(other, 'hard', ROUTES.hard[0]).includes('the two boards have different tiles'))
    // A rack of the right size on a hard board, asked for what extreme needs.
    const shallow = BANK.hard.puzzles.find(s => highest(s.g) === 2)!
    check('refused: too few deep steps', problems(shallow, 'extreme', ROUTES.hard[BANK.hard.puzzles.indexOf(shallow)]).includes('too few deep steps'))
  }

  console.log(`\n=== 4. every stored puzzle, on both boards, as stored and in ${EXTRA_FORMS} random forms ===`)
  interface Row { diff: Difficulty; k: number; bad: string[]; beaten: boolean; sampled: boolean }
  const rows = (await children<Row[]>(Array.from({ length: PROCESSES }, (_, i) => `${i}/${PROCESSES}`))).flat()
  for (const diff of TIERS) {
    const of = rows.filter(r => r.diff === diff)
    const bad = of.filter(r => r.bad.length)
    check(`${diff}: ${of.length} puzzles, ${of.length * 2 * (EXTRA_FORMS + 1)} boards, all good`, of.length === BANK[diff].puzzles.length && of.length === COUNT[diff] && bad.length === 0,
      bad.slice(0, 3).map(r => `${r.k}: ${r.bad.join(', ')}`).join('; '))
    const sampled = of.filter(r => r.sampled)
    const beaten = sampled.filter(r => r.beaten).length
    check(`${diff}: a search four times as long beats par on at most 1 of ${PAR_SAMPLE}`, sampled.length > 0 && beaten <= 1, `${beaten} of ${sampled.length}`)
    const shapes = new Set(BANK[diff].puzzles.map(s => { const p = toPuzzle(s, diff, false); return shapeSig(p.grid, p.rack) })).size
    const keys = new Set(BANK[diff].puzzles.map(s => puzzleKey(toPuzzle(s, diff, true)))).size
    check(`${diff}: no puzzle is a form of another${DEEP[diff] ? ', and no two share a shape' : ''}`, keys === of.length && (!DEEP[diff] || shapes === of.length), `${shapes} shapes`)
  }
  check('hard and extreme hold no template', (['hard', 'extreme'] as const).every(d => BANK[d].puzzles.every(s => s.a === 'search')))
  check('the grade is the one a fresh look gives', TIERS.every(d => BANK[d].puzzles.every(s => lookaheadGrade(bagOf(toPuzzle(s, d, true))).steps.join() === s.g.join())))

  console.log(`\n=== SELF-CHECKS: ${passed} passed, ${failed} failed ===`)
}
