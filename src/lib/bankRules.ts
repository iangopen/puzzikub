/**
 * bankRules.ts — what a stored puzzle must pass to be in the bank. Used by bank.build.ts
 * and bank.verify.ts only; the app never loads it.
 */
import type { Difficulty, Grid, Puzzle, Tile } from '../types'
import { existsNoRelocationWin, formsValidSetAlone } from './archetypes'
import { BANK, formDrop, FORMS, formTile, gridText, inForm, rackText, toPuzzle, type Form, type StoredPuzzle } from './bank'
import { boardWork, idxOf, lookaheadGrade, onePartition, partitionCount, rowSets, solvedByTrick } from './difficultyProxy'
import { shortestRoute } from './generator'
import type { Drop } from './mixedGoalPlanner'
import { toEntry, type Stored } from './playtestRound2'
import { maxShared, replay } from './searchGenerator'
import { boardSets, validateGrid } from './validator'
import routes from './bank/routes.json'

/** Hard and extreme: the size, and `steps` steps at `grade` or above. */
export interface DeepRule { N: number; K: number; minSplit: number; grade: number; steps: number }
export const DEEP: Partial<Record<Difficulty, DeepRule>> = {
  hard: { N: 10, K: 4, minSplit: 5, grade: 2, steps: 3 },
  extreme: { N: 14, K: 6, minSplit: 7, grade: 3, steps: 2 },
}
/** Puzzles per tier. 100 easy and 100 medium were wanted, but the templates have no more
 * than these with one solution, counting the 48 forms of a puzzle as one (168,000 draws). */
export const COUNT: Record<Difficulty, number> = { easy: 37, medium: 98, hard: 150, extreme: 150 }
/** Route searches for par, 16 times what the live generator does. A quarter of this left par
 * one too high on 16 of 870 boards. */
export const PAR_SEARCHES = 256

export const bagOf = (p: Pick<Puzzle, 'grid' | 'rack'>): Tile[] => [...p.grid.flat().filter((t): t is Tile => t !== null), ...p.rack]
export const highest = (steps: number[]): number => steps.reduce((g, n, i) => (n > 0 ? i : g), 0)

/** The same for all 48 forms of a puzzle and different for any other puzzle, wherever its
 * sets stand. Stricter than shapeSig, which also ignores a shift of all the numbers. */
export function puzzleKey(p: Pick<Puzzle, 'grid' | 'rack'>): string {
  const sets = boardSets(p.grid)
  const text = (ts: Tile[], f: Form): string => [...rackText(ts.map(t => formTile(t, f)))].sort().join('')
  return FORMS.map(f => `${sets.map(x => text(x, f)).sort().join('/')}|${text(p.rack, f)}`).sort()[0]
}

/**
 * Does the bag need at least `steps` steps at `grade` or above, whichever form it is served
 * in? The highest grade is the same in all 48, but the NUMBER of steps depends a little on
 * which of several forced tiles is taken first, so every form is asked.
 */
export function deepInEveryForm(bag: Tile[], { grade, steps }: Pick<DeepRule, 'grade' | 'steps'>): boolean {
  const deep = (b: Tile[]): boolean => lookaheadGrade(b).steps.slice(grade).reduce((a, n) => a + n, 0) >= steps
  return deep(bag) && FORMS.every(f => deep(bag.map(t => formTile(t, f))))
}

/** A route in par for the wide and for the narrow board of every stored puzzle, in the order
 * of the bank. Kept apart from the puzzles so that players do not download the answers. */
export type Routes = [Drop[], Drop[]]
/** In the file a move is [tile id or "row,column" it leaves, row, column]. */
type Packed = [string, number, number]
export const pack = (route: Drop[]): Packed[] => route.map(d => [d.from === 'rack' ? d.key : `${d.r},${d.c}`, d.tr, d.tc])
const unpack = (route: Packed[]): Drop[] => route.map(([from, tr, tc]) => {
  const [r, c] = from.split(',').map(Number)
  return from.includes(',') ? { from: 'grid', r, c, tr, tc } : { from: 'rack', key: from, tr, tc }
})
export const ROUTES = Object.fromEntries(Object.entries(routes as unknown as Record<string, Packed[][][]>)
  .map(([diff, rs]) => [diff, rs.map(boards => boards.map(route => unpack(route)))])) as unknown as Record<Difficulty, Routes[]>
/** The search that par comes from. It always finds the same route. Several seconds. */
export const findRoute = (p: Puzzle): Drop[] | null => shortestRoute(p, undefined, PAR_SEARCHES)

/** Everything wrong with one board in one form. `route` belongs to the untransformed board. */
export function boardProblems(plain: Puzzle, form: Form | null, route: Drop[] | null, grade: number): string[] {
  const p = form ? inForm(plain, form) : plain
  const { grid, rack, diff } = p
  const rule = DEEP[diff]
  const bag = bagOf(p)
  const goal = onePartition(bag)
  if (!goal) return ['no solution']
  const rows = rowSets(grid)
  const work = boardWork(rows, rack.map(idxOf), goal)
  const still = existsNoRelocationWin(grid, rack)
  const drops = route && (form ? route.map(d => formDrop(d, plain, form)) : route)
  const end = drops && replay(grid, rack, drops)
  const strips = grid.flatMap(r => r.map((t, c) => (t && !r[c - 1] ? 1 : 0))).reduce<number>((a, b) => a + b, 0)
  const finished = rows.filter(r => goal.some(g => g.join() === r.join())).length
  const rules: [boolean, string][] = [
    [validateGrid(grid), 'the starting board is not valid'],
    [partitionCount(bag, 2) === 1, 'more than one solution'],
    [boardSets(grid).length === strips, 'two starting sets touch'],
    [!still.win && !still.exhausted, 'can be won without moving a board tile'],
    [!!end?.won && drops?.length === p.optimalMoves && end.moves === p.optimalMoves, 'par is not reached by replay'],
    [highest(lookaheadGrade(bag).steps) === grade, 'the stored grade is wrong'],
  ]
  if (rule) rules.push(
    [!solvedByTrick(bag) && !solvedByTrick(bag, 2), 'the three-rule trick solves it'],
    [work.free === 0, 'a rack tile finishes a standing row'],
    [work.split >= rule.minSplit, 'too few rows to split'],
    [finished <= maxShared(rule.N), 'too many rows are finished already'],
    [!formsValidSetAlone(rack), 'the rack is a set by itself'],
    [goal.length === rule.N && rack.length === rule.K, 'not the size of its tier'],
  )
  return rules.filter(([ok]) => !ok).map(([, why]) => why)
}

/** Everything wrong with a stored puzzle: both boards, as stored and in `forms`. */
export function problems(s: StoredPuzzle, diff: Difficulty, routes: Routes, forms: Form[] = []): string[] {
  const out: string[] = []
  const [wide, narrow] = [true, false].map(w => toPuzzle(s, diff, w))
  const tiles = (p: Puzzle): string => bagOf(p).map(t => t.id).sort().join()
  if (tiles(wide) !== tiles(narrow)) out.push('the two boards have different tiles')
  for (const [i, p] of [wide, narrow].entries())
    for (const f of [null, ...forms]) out.push(...boardProblems(p, f, routes[i], highest(s.g)))
  const rule = DEEP[diff]
  if (rule && !deepInEveryForm(bagOf(wide), rule)) out.push('too few deep steps')
  return [...new Set(out)]
}

/** The same for a puzzle of play-test round 3, which has the wide board only. */
export function round3Problems(s: Stored): string[] {
  const { puzzle } = toEntry(s, 0, 3)
  const bag = bagOf(puzzle)
  const { steps, grade } = lookaheadGrade(bag)
  const out = boardProblems(puzzle, null, findRoute(puzzle), s.measures.grade ?? -1)
  if (s.measures.gradeSteps?.join() !== steps.join()) out.push('its stored measures belong to another board')
  if (s.group === 'grade 2' ? grade !== 2 : grade < 3 || grade > 4 || !deepInEveryForm(bag, DEEP.extreme!)) out.push('its group does not fit its grade')
  return out
}

/** The route behind par for a bank puzzle as it stands on screen, in whichever form, or null
 * if it is not from the bank. For the browser scripts. */
export function bankRoute(grid: Grid, rack: Tile[]): Drop[] | null {
  const text = (p: Pick<Puzzle, 'grid' | 'rack'>): string => `${gridText(p.grid)}|${rackText(p.rack)}`
  const want = text({ grid, rack })
  for (const diff of Object.keys(BANK) as Difficulty[])
    for (const [k, s] of BANK[diff].puzzles.entries()) {
      if (s.r.length !== rack.length) continue
      for (const i of [0, 1]) {
        const p = toPuzzle(s, diff, i === 0)
        const form = FORMS.find(f => text(inForm(p, f)) === want)
        if (form) return ROUTES[diff][k][i].map(d => formDrop(d, p, form))
      }
    }
  return null
}
