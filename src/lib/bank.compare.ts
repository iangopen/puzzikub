/**
 * bank.compare.ts — run: `npx tsx src/lib/bank.compare.ts <commit>` (a few seconds)
 * What a new layout changed in the stored puzzles since <commit>: a table per tier, and a
 * check that nothing but the wide boards, their par and their routes is different. Also
 * that the files of play-test rounds 2 and 3 are the same. Prints no boards.
 */
import { execFileSync } from 'node:child_process'
import type { Difficulty, Tile } from '../types'
import { obviousSpots } from './archetypes'
import { BANK, toPuzzle, type Bank, type StoredPuzzle } from './bank'
import { boardSets, isOrderedRun, isValidGroup } from './validator'
import routes from './bank/routes.json'

const REF = process.argv[2]
if (!REF) throw new Error('which commit? npx tsx src/lib/bank.compare.ts <commit>')
const git = (...args: string[]): string => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 26 })
const old = <T,>(file: string): T => JSON.parse(git('show', `${REF}:src/lib/${file}`)) as T
const TIERS = Object.keys(BANK) as Difficulty[]
const before = Object.fromEntries(TIERS.map(d => [d, old<Bank>(`bank/${d}.json`)])) as Record<Difficulty, Bank>

/** Does the tile make a longer valid set out of this one? */
const extendsSet = (t: Tile, set: Tile[]): boolean => isOrderedRun([t, ...set]) || isOrderedRun([...set, t]) || isValidGroup([...set, t])

function row(diff: Difficulty, when: string, puzzles: StoredPuzzle[]): string {
  let rows = 0, both = 0, fits = 0, room = 0
  for (const s of puzzles) {
    const { grid, rack } = toPuzzle(s, diff, true)
    const used = grid.filter(r => r.some(Boolean))
    rows += used.length
    both += used.filter(r => !r[0] && !r[r.length - 1]).length
    const able = rack.filter(t => boardSets(grid).some(set => extendsSet(t, set)))
    fits += able.length
    room += able.filter(t => obviousSpots(grid, t).length > 0).length
  }
  const at = (i: number): string => {
    const xs = puzzles.map(s => s.p[i]).sort((a, b) => a - b)
    const q = (f: number): number => xs[Math.floor(f * xs.length)]
    return i === 0 ? `${q(0.1)} / ${q(0.5)} / ${q(0.9)}` : `${q(0.5)}`
  }
  return `| ${diff} | ${when} | ${both} of ${rows} | ${fits} | ${room} | ${at(0)} | ${at(1)} |`
}

console.log('| tier | | rows with both margins | rack tiles that extend a set | of those, with room | wide par p10 / p50 / p90 | narrow par p50 |\n|---|---|---|---|---|---|---|')
for (const d of TIERS) for (const [when, b] of [['before', before[d]], ['after', BANK[d]]] as const) console.log(row(d, when, b.puzzles))

let passed = 0, failed = 0
const check = (name: string, ok: boolean): void => { if (ok) passed++; else failed++; console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}`) }
/** Everything but the wide board and its par, with the sets on that board in any order. */
const rest = (s: StoredPuzzle, d: Difficulty): string => {
  const sets = boardSets(toPuzzle(s, d, true).grid).map(set => set.map(t => `${t.n}${t.c}`).join(' ')).sort()
  return JSON.stringify({ ...s, w: sets, p: s.p[1] })
}
type Raw = Record<Difficulty, unknown[][]>
const [was, is] = [old<Raw>('bank/routes.json'), routes as unknown as Raw]
console.log()
for (const d of TIERS) {
  const [a, b] = [before[d].puzzles, BANK[d].puzzles]
  const same = (f: (s: StoredPuzzle) => unknown): number => a.filter((s, i) => b[i] && JSON.stringify(f(s)) === JSON.stringify(f(b[i]))).length
  const all = (n: number): boolean => a.length === b.length && n === a.length
  const n = [same(s => rest(s, d)), same(s => s.r), same(s => s.n), same(s => s.p[1])]
  check(`${d}: the same sets and other fields ${n[0]}, rack ${n[1]}, narrow board ${n[2]}, narrow par ${n[3]}, of ${a.length}`, n.every(all))
  check(`${d}: the same narrow routes, order and stamp`, was[d].length === is[d].length && was[d].every((r, i) => JSON.stringify(r[1]) === JSON.stringify(is[d][i][1])) && before[d].stamp === BANK[d].stamp)
}
for (const f of ['playtestRound2.json', 'playtestRound3.json', 'playtestRound2.ts', 'playtestRound3.ts']) {
  const path = `src/lib/${f}`
  const [now, then] = [git('hash-object', path).trim(), git('rev-parse', `${REF}:${path}`).trim()]
  check(`${f} unchanged  (${now.slice(0, 12)})`, now === then)
}
console.log(`\n=== SELF-CHECKS: ${passed} passed, ${failed} failed ===`)
