/**
 * bank.build.ts — run: `npx tsx src/lib/bank.build.ts [minutes of search, default 8] [tiers]`
 * Makes the stored puzzles of normal play, bank/easy, medium, hard and extreme.json, and
 * bank/routes.json with a route in par for each. Takes about 25 minutes more than the
 * search. Replaces all five files, or only the tiers named, and a new stamp makes browsers forget which puzzles they have seen.
 * Prints sizes and grades only, never a board. Run bank.verify.ts afterwards.
 *
 *   1. Hard and extreme: draw goals for the given time and keep those that are deep enough
 *      in every form (the grade is cheap, so it is asked before the board search).
 *   2. One puzzle per shape; easy and medium, whose templates have few shapes, one per
 *      puzzleKey, until no new one turns up. Extreme takes grade 4 first; otherwise the order is random.
 *   3. Lay out both boards, find both pars, and refuse whatever bankRules.ts refuses.
 *
 * Children: "search <seconds>" does step 1, a file name does step 3 for the puzzles in it.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Difficulty, Puzzle } from '../types'
import { gridText, rackText, toPuzzle, type StoredPuzzle } from './bank'
import { bagOf, COUNT, DEEP, deepInEveryForm, highest, problems, findRoute, pack, puzzleKey, ROUTES, type Routes } from './bankRules'
import { children, PROCESSES } from './childJobs'
import { carefulPlayerCost, lookaheadGrade, partitionCount, shapeSig } from './difficultyProxy'
import { drawPuzzle, onWideBoard } from './generator'
import { ROUND3_SHAPES } from './playtestRound3'
import { drawCandidate, finishCandidate } from './searchGenerator'

/** A puzzle with the builder's board only, before step 3. */
interface Draft { diff: Difficulty; n: string; r: string; a: string; shape: string; grade: number }
const draft = (p: Pick<Puzzle, 'grid' | 'rack' | 'diff' | 'archetypeId'>): Draft => ({
  diff: p.diff, n: gridText(p.grid), r: rackText(p.rack), a: p.archetypeId!, shape: shapeSig(p.grid, p.rack),
  grade: highest(lookaheadGrade(bagOf(p)).steps),
})

/** Step 1, in a child. Hard is much more common than extreme, so it gets few draws. */
function search(seconds: number): Draft[] {
  const out: Draft[] = []
  const end = Date.now() + seconds * 1000
  for (let i = 0; Date.now() < end; i++) {
    const diff = i % 20 === 0 ? 'hard' : 'extreme'
    const rule = DEEP[diff]!
    const c = drawCandidate({ ...rule, M: 1 }, bag => deepInEveryForm(bag, rule))
    const p = c && finishCandidate(c)
    if (p) out.push(draft({ ...p, diff, archetypeId: 'search' }))
  }
  return out
}

/** Easy and medium: every different puzzle of the template mix that has one solution. */
function mixed(diff: Difficulty): Draft[] {
  const found = new Map<string, Draft>()
  for (let since = 0; since < 8_000 && found.size < 100; since++) {
    const p = drawPuzzle(diff)
    if (!p || partitionCount(bagOf(p), 2) !== 1) continue
    const key = puzzleKey(p)
    if (found.has(key)) continue
    found.set(key, draft(p))
    since = 0
  }
  return [...found.values()]
}

/** Step 3, in a child. */
interface Complete { s: StoredPuzzle; routes: Routes }
function complete(d: Draft): Complete | string[] {
  const s: StoredPuzzle = { w: '', n: d.n, r: d.r, p: [0, 0], a: d.a, g: [], c: 0 }
  const narrow = toPuzzle(s, d.diff, false)
  const wide = onWideBoard(narrow) // for the layout; par comes from the long search below
  if (!wide) return ['no wide layout']
  s.w = gridText(wide.grid)
  // Read back from the text: the copies of a tile are numbered in reading order.
  const routes = [true, false].map(w => findRoute(toPuzzle(s, d.diff, w)) ?? []) as Routes
  s.p = routes.map(r => r.length)
  s.g = lookaheadGrade(bagOf(narrow)).steps
  s.c = Math.round(carefulPlayerCost(bagOf(narrow), 400).mean * 10) / 10
  const bad = problems(s, d.diff, routes)
  return bad.length ? bad : { s, routes }
}

const arg = process.argv[2] ?? '8'
if (arg.startsWith('search ')) console.log(JSON.stringify(search(Number(arg.slice(7)))))
else if (arg.endsWith('.json')) console.log(JSON.stringify((JSON.parse(readFileSync(arg, 'utf8')) as Draft[]).map(complete)))
else {
  const t0 = Date.now()
  const since = (): string => `${((Date.now() - t0) / 60_000).toFixed(1)} min`
  const named = process.argv.slice(3) as Difficulty[]
  const tiers = (Object.keys(COUNT) as Difficulty[]).filter(d => named.length === 0 || named.includes(d))
  const pool = !tiers.some(d => DEEP[d]) ? [] : (await children<Draft[]>(Array.from({ length: PROCESSES }, () => `search ${Number(arg) * 60}`))).flat()
  console.log(`${since()}: ${pool.length} deep candidates`)
  const stamp = new Date().toISOString()
  const routes: Partial<Record<Difficulty, unknown>> = Object.fromEntries(Object.entries(ROUTES).map(([d, rs]) => [d, rs.map(r => r.map(pack))]))
  const dir = mkdtempSync(join(tmpdir(), 'bank-'))
  for (const diff of tiers) {
    const deep = !!DEEP[diff]
    let queue = deep ? pool.filter(d => d.diff === diff) : mixed(diff)
    if (deep) {
      const shapes = new Set(ROUND3_SHAPES) // puzzles of the play-test stay out of normal play
      queue = queue.filter(d => !shapes.has(d.shape) && shapes.add(d.shape))
      const per = [2, 3, 4, 5].map(g => queue.filter(d => d.grade === g).length)
      if (diff === 'extreme') queue = queue.sort((a, b) => Math.min(b.grade, 4) - Math.min(a.grade, 4))
      console.log(`${diff}: ${queue.length} candidates of different shapes, highest grade 2/3/4/5+: ${per.join('/')}`)
    }
    const kept: Complete[] = []
    const refused: Record<string, number> = {}
    while (kept.length < COUNT[diff] && queue.length) {
      const batch = queue.splice(0, Math.max(PROCESSES, COUNT[diff] - kept.length))
      const files = Array.from({ length: PROCESSES }, (_, i) => batch.filter((_, j) => j % PROCESSES === i)).filter(b => b.length)
        .map((b, i) => { const f = join(dir, `${diff}-${i}.json`); writeFileSync(f, JSON.stringify(b)); return f })
      for (const s of (await children<(Complete | string[])[]>(files)).flat()) {
        if (Array.isArray(s)) for (const why of s) refused[why] = (refused[why] ?? 0) + 1
        else if (kept.length < COUNT[diff]) kept.push(s)
      }
    }
    writeFileSync(new URL(`./bank/${diff}.json`, import.meta.url), `{"stamp":"${stamp}","puzzles":[\n${kept.map(k => JSON.stringify(k.s)).join(',\n')}\n]}\n`)
    routes[diff] = kept.map(k => k.routes.map(pack))
    console.log(`${since()}: ${diff} has ${kept.length} of ${COUNT[diff]} puzzles; refused: ${JSON.stringify(refused)}`)
  }
  writeFileSync(new URL('./bank/routes.json', import.meta.url), `{\n${Object.entries(routes).map(([d, rs]) => `"${d}":[\n${(rs as unknown[]).map(r => JSON.stringify(r)).join(',\n')}\n]`).join(',\n')}\n}\n`)
  rmSync(dir, { recursive: true })
}
