/**
 * playtestRound3.build.ts — run: `npx tsx src/lib/playtestRound3.build.ts [--replace]`
 * Draws the six puzzles of ?playtest=3 (about three minutes) and writes playtestRound3.json.
 * Prints sizes and scores only, never a board: the person who runs it may be the one who
 * plays. Will not overwrite puzzles that may already be in play unless told to. Run
 * bank.build.ts afterwards, so that none of the six is in the bank.
 *
 * The groups are matched in pairs: a grade 2 puzzle and a grade 3 or 4 puzzle with the same
 * number of tiles and of rows to split, and careful-player scores as close as possible.
 */
import { writeFileSync } from 'node:fs'
import { toPuzzle, gridText, rackText } from './bank'
import { bagOf, findRoute, round3Problems, RULES, searchParams, stepProblems } from './bankRules'
import { children, PROCESSES } from './childJobs'
import { carefulPlayerCost, lookaheadGrade, shapeSig } from './difficultyProxy'
import { onWideBoard } from './generator'
import { face, measure } from './playtest'
import type { Stored } from './playtestRound2'
import { ROUND3 } from './playtestRound3'
import { drawCandidate, finishCandidate } from './searchGenerator'

const SECONDS = 60
const RULE = RULES.extreme
interface Found { n: string; r: string; shape: string; high: boolean; tiles: number; split: number; careful: number }

/** In a child: puzzles of both groups, about as many of each as the rarer one allows. */
function search(): Found[] {
  const out: Found[] = []
  const end = Date.now() + SECONDS * 1000
  for (let i = 0; Date.now() < end; i++) {
    const high = i % 25 !== 0
    const c = drawCandidate(searchParams(RULE), bag => {
      const { grade } = lookaheadGrade(bag)
      return high ? grade >= 3 && grade <= 4 && stepProblems(bag, RULE).length === 0 : grade === 2
    })
    const p = c && finishCandidate(c)
    if (p) out.push({ n: gridText(p.grid), r: rackText(p.rack), shape: shapeSig(p.grid, p.rack), high, tiles: p.allTiles.length, split: p.split, careful: carefulPlayerCost(p.allTiles, 1000).mean })
  }
  return out
}

function complete(f: Found): Stored | null {
  const plain = toPuzzle({ w: '', n: f.n, r: f.r, p: [0, 0], a: 'search', g: [], c: 0 }, 'extreme', false)
  const p = onWideBoard(plain)
  if (!p) return null
  const { grade, steps } = lookaheadGrade(bagOf(p))
  const s: Stored = {
    group: f.high ? 'grade 3 or 4' : 'grade 2', par: findRoute(p)?.length ?? 0,
    measures: { ...measure(p, 1000)!, grade, gradeSteps: steps },
    board: p.grid.map(r => r.map(face).join(' ')), rack: p.rack.map(face).join(' '),
  }
  const bad = round3Problems(s)
  if (bad.length) console.log(`refused: ${bad.join('; ')}`)
  return bad.length ? null : s
}

if (process.argv[2] === 'child') console.log(JSON.stringify(search()))
else {
  if (ROUND3.length && !process.argv.includes('--replace')) {
    console.log('playtestRound3.json already has puzzles. Use --replace to draw new ones.')
    process.exit(1)
  }
  const found = (await children<Found[]>(new Array<string>(PROCESSES).fill('child'))).flat()
  const [highs, lows] = [true, false].map(h => found.filter(f => f.high === h))
  console.log(`${lows.length} candidates with grade 2, ${highs.length} with grade 3 or 4`)
  const gap = (a: Found, b: Found): number => Math.abs(Math.log((a.careful + 1) / (b.careful + 1)))
  const pairs = highs.flatMap(h => lows.filter(l => l.tiles === h.tiles && l.split === h.split).map(l => ({ h, l, d: gap(h, l) }))).sort((a, b) => a.d - b.d)
  const out: Stored[] = []
  const used = new Set<string>()
  for (const { h, l } of pairs) {
    if (out.length === 6) break
    if (h.shape === l.shape || used.has(h.shape) || used.has(l.shape)) continue
    const [a, b] = [complete(l), complete(h)]
    // Par was not asked for, but a pair ten moves apart would not be a fair one.
    if (!a || !b || Math.abs(a.par - b.par) > 3) continue
    out.push(a, b)
    used.add(h.shape).add(l.shape)
  }
  if (out.length !== 6) throw new Error(`only ${out.length} puzzles`)
  writeFileSync(new URL('./playtestRound3.json', import.meta.url), JSON.stringify(out, null, 1) + '\n')
  console.log('| group | highest grade | steps at 2 / 3 / 4 | tiles | rack | rows to split | careful player | par |\n|---|---|---|---|---|---|---|---|')
  for (const s of [...out].sort((a, b) => a.group.localeCompare(b.group))) {
    const tiles = `${s.board.join(' ')} ${s.rack}`.split(' ').filter(f => f !== '.').length
    const m = s.measures
    console.log(`| ${s.group} | ${m.grade} | ${m.gradeSteps!.slice(2, 5).join(' / ')} | ${tiles} | ${s.rack.split(' ').length} | ${m.splitRows} | ${m.carefulPlayer} | ${s.par} |`)
  }
}
