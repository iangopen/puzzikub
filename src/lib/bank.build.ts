/**
 * bank.build.ts — run: `npx tsx src/lib/bank.build.ts [minutes of search, default 8] [tiers]`
 * Makes the stored puzzles of normal play, bank/easy, medium, hard and extreme.json, and
 * bank/routes.json with a route in par for each. Replaces all of them, or only the tiers
 * named; a new stamp makes browsers forget which puzzles they have seen. Takes about 25
 * minutes more than the search, nearly all of it for hard and extreme: half a minute of
 * search is plenty for `0.5 easy medium`, which is then ready in about four minutes.
 * Prints sizes and grades only, never a board. Run bank.verify.ts afterwards.
 *
 * `npx tsx src/lib/bank.build.ts relay [tiers]` lays the wide boards of the stored puzzles out
 * again, for when layOutWide has changed (six minutes; easy and medium alone, one). It replaces the wide board, its par and its
 * route. Sets, rack, narrow board and par, grade and stamp stay, so browsers keep what they have
 * seen. It gives the same boards every time. bank.compare.ts shows what changed.
 *
 *   1. Draw goals for the given time and keep those whose lookahead steps fit the tier.
 *      The board search comes before the other 47 forms, which take longer than it does.
 *   2. One puzzle per shape and per starting board. Easy and medium take turns between their
 *      sizes and grades, extreme takes grade 4 first; otherwise the order is random.
 *   3. Lay out both boards, find both pars, and refuse whatever bankRules.ts refuses.
 *
 * Children: "search <seconds> <tiers>" does step 1, a file name step 3 for the puzzles in it,
 * "relay <i>/<n> <tiers>" lays out every n-th stored puzzle.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Difficulty } from '../types'
import { BANK, FORMS, gridText, rackText, toPuzzle, type StoredPuzzle } from './bank'
import { bagOf, boardProblems, COUNT, findRoute, highest, pack, problems, ROUTES, RULES, searchParams, stepProblems, type Routes } from './bankRules'
import { children, PROCESSES, seedRandom } from './childJobs'
import { carefulPlayerCost, lookaheadGrade, shapeSig } from './difficultyProxy'
import { onWideBoard } from './generator'
import { round3Shapes } from './playtestRound3'
import { drawCandidate, finishCandidate } from './searchGenerator'

/** A puzzle with the builder's board only, before step 3. */
interface Draft { diff: Difficulty; n: string; r: string; shape: string; board: string; sets: number; split: number; grade: number }

/** Of every 20 draws in a full build, 17 are for extreme, whose puzzles are by far the rarest. */
const WEIGHT: Record<Difficulty, number> = { easy: 1, medium: 1, hard: 1, extreme: 17 }

/** Step 1, in a child. */
function search(seconds: number, tiers: Difficulty[]): Draft[] {
  const out: Draft[] = []
  const turns = tiers.flatMap(d => new Array<Difficulty>(WEIGHT[d]).fill(d))
  const end = Date.now() + seconds * 1000
  for (let i = 0; Date.now() < end; i++) {
    const diff = turns[i % turns.length]
    const rule = RULES[diff]
    const c = drawCandidate(searchParams(rule), bag => stepProblems(bag, rule, FORMS.slice(0, 1)).length === 0)
    const p = c && c.start.split <= rule.split[1] ? finishCandidate(c) : null
    if (p && stepProblems(p.allTiles, rule).length === 0) out.push({
      diff, n: gridText(p.grid), r: rackText(p.rack), shape: shapeSig(p.grid, p.rack), board: shapeSig(p.grid, []),
      sets: p.goalSets.length, split: p.split, grade: lookaheadGrade(p.allTiles).grade,
    })
  }
  return out
}

/** One from each group in turn, until all are used up. */
function inTurn(drafts: Draft[], group: (d: Draft) => string): Draft[] {
  const groups = new Map<string, Draft[]>()
  for (const d of drafts) groups.set(group(d), [...(groups.get(group(d)) ?? []), d])
  const lists = [...groups.values()]
  return drafts.flatMap((_, i) => lists.flatMap(l => l.slice(i, i + 1)))
}

/** Step 3, in a child. */
interface Complete { s: StoredPuzzle; routes: Routes }
function complete(d: Draft): Complete | string[] {
  const s: StoredPuzzle = { w: '', n: d.n, r: d.r, p: [0, 0], a: 'search', g: [], c: 0 }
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

/** One stored puzzle with a new wide board, in a child. */
interface Relaid { diff: Difficulty; k: number; s: StoredPuzzle; route: Routes[0]; bad: string[] }
function relay(part: string, tiers: Difficulty[]): Relaid[] {
  const [i, n] = part.split('/').map(Number)
  return tiers.flatMap(diff => BANK[diff].puzzles.map((s, k) => ({ diff, s, k }))).filter((_, j) => j % n === i).map(({ diff, s, k }) => {
    seedRandom(k + 1)
    const laid = onWideBoard(toPuzzle(s, diff, false), 1) // for the layout; par comes from the long search below
    if (!laid) return { diff, k, s, route: [], bad: ['no wide layout'] }
    const w = gridText(laid.grid)
    const route = findRoute(toPuzzle({ ...s, w }, diff, true)) ?? []
    const next: StoredPuzzle = { ...s, w, p: [route.length, s.p[1]] }
    return { diff, k, s: next, route, bad: boardProblems(toPuzzle(next, diff, true), null, route, highest(s.g)) }
  })
}

const writeBank = (diff: Difficulty, stamp: string, puzzles: StoredPuzzle[]): void =>
  writeFileSync(new URL(`./bank/${diff}.json`, import.meta.url), `{"stamp":"${stamp}","puzzles":[\n${puzzles.map(s => JSON.stringify(s)).join(',\n')}\n]}\n`)
const writeRoutes = (routes: Partial<Record<Difficulty, unknown[]>>): void =>
  writeFileSync(new URL('./bank/routes.json', import.meta.url), `{\n${Object.entries(routes).map(([d, rs]) => `"${d}":[\n${rs.map(r => JSON.stringify(r)).join(',\n')}\n]`).join(',\n')}\n}\n`)
const packedRoutes = (): Partial<Record<Difficulty, unknown[]>> => Object.fromEntries(Object.entries(ROUTES).map(([d, rs]) => [d, rs.map(r => r.map(pack))]))

const arg = process.argv[2] ?? '8'
if (arg.startsWith('search ')) console.log(JSON.stringify(search(Number(arg.split(' ')[1]), arg.split(' ')[2].split(',') as Difficulty[])))
else if (arg.startsWith('relay ')) console.log(JSON.stringify(relay(arg.split(' ')[1], arg.split(' ')[2].split(',') as Difficulty[])))
else if (arg === 'relay') {
  const t0 = Date.now()
  const named = process.argv.slice(3) as Difficulty[]
  const tiers = (Object.keys(RULES) as Difficulty[]).filter(d => named.length === 0 || named.includes(d))
  const all = (await children<Relaid[]>(Array.from({ length: PROCESSES }, (_, i) => `relay ${i}/${PROCESSES} ${tiers.join()}`))).flat()
  const bad = all.filter(r => r.bad.length)
  // Every puzzle or none: leaving one out would change the bank.
  if (bad.length) throw new Error(`nothing written: ${bad.map(r => `${r.diff} ${r.k}: ${r.bad.join(', ')}`).join('; ')}`)
  const routes = packedRoutes()
  for (const diff of tiers) {
    const of = all.filter(r => r.diff === diff).sort((a, b) => a.k - b.k)
    writeBank(diff, BANK[diff].stamp, of.map(r => r.s))
    routes[diff] = of.map(r => [r.route, ROUTES[diff][r.k][1]].map(pack))
    console.log(`${diff}: ${of.length} wide boards laid out again`)
  }
  writeRoutes(routes)
  console.log(`${Math.round((Date.now() - t0) / 1000)} s`)
} else if (arg.endsWith('.json')) console.log(JSON.stringify((JSON.parse(readFileSync(arg, 'utf8')) as Draft[]).map(complete)))
else {
  const t0 = Date.now()
  const since = (): string => `${((Date.now() - t0) / 60_000).toFixed(1)} min`
  const named = process.argv.slice(3) as Difficulty[]
  const tiers = (Object.keys(RULES) as Difficulty[]).filter(d => named.length === 0 || named.includes(d))
  const pool = (await children<Draft[]>(Array.from({ length: PROCESSES }, () => `search ${Number(arg) * 60} ${tiers.join()}`))).flat()
  console.log(`${since()}: ${pool.length} candidates`)
  const stamp = new Date().toISOString()
  const routes = packedRoutes()
  const dir = mkdtempSync(join(tmpdir(), 'bank-'))
  for (const diff of tiers) {
    const shapes = new Set(round3Shapes()) // puzzles of the play-test stay out of normal play
    const boards = new Set<string>()
    let queue = pool.filter(d => {
      if (d.diff !== diff || shapes.has(d.shape) || boards.has(d.board)) return false
      shapes.add(d.shape)
      boards.add(d.board)
      return true
    })
    const per = [1, 2, 3, 4, 5].map(g => queue.filter(d => d.grade === g).length)
    if (diff === 'easy' || diff === 'medium') queue = inTurn(queue, d => `${d.sets} ${d.grade}`)
    if (diff === 'extreme') queue = queue.sort((a, b) => Math.min(b.grade, 4) - Math.min(a.grade, 4))
    console.log(`${diff}: ${queue.length} candidates, all different, highest grade 1/2/3/4/5+: ${per.join('/')}`)
    const kept: Complete[] = []
    const refused: Record<string, number> = {}
    while (kept.length < COUNT && queue.length) {
      const batch = queue.splice(0, Math.max(PROCESSES, COUNT - kept.length))
      const files = Array.from({ length: PROCESSES }, (_, i) => batch.filter((_, j) => j % PROCESSES === i)).filter(b => b.length)
        .map((b, i) => { const f = join(dir, `${diff}-${i}.json`); writeFileSync(f, JSON.stringify(b)); return f })
      for (const s of (await children<(Complete | string[])[]>(files)).flat()) {
        if (Array.isArray(s)) for (const why of s) refused[why] = (refused[why] ?? 0) + 1
        else if (kept.length < COUNT) kept.push(s)
      }
    }
    writeBank(diff, stamp, kept.map(k => k.s))
    routes[diff] = kept.map(k => k.routes.map(pack))
    console.log(`${since()}: ${diff} has ${kept.length} of ${COUNT} puzzles; refused: ${JSON.stringify(refused)}`)
  }
  writeRoutes(routes)
  rmSync(dir, { recursive: true })
}
