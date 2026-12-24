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
import { maxShared, replay, type SearchParams } from './searchGenerator'
import { boardSets, isOrderedRun, validateGrid } from './validator'
import routes from './bank/routes.json'

/** What makes a puzzle belong to its tier. The pairs are [least, most]. */
export interface TierRule {
  /** Sets in the solution: any of these. */
  N: number[]
  /** Tiles on the rack. */
  K: number
  /** Starting rows that must be broken. */
  split: [number, number]
  /** Highest lookahead grade. */
  highest: [number, number]
  /** Steps at `grade` or above. */
  deep: { grade: number; steps: [number, number] }
}
/** Easy never needs more than one step of looking ahead, and never more than two rows
 * broken, so that every medium puzzle asks for more. */
export const RULES: Record<Difficulty, TierRule> = {
  easy: { N: [4, 5], K: 2, split: [1, 2], highest: [1, 1], deep: { grade: 2, steps: [0, 0] } },
  medium: { N: [6, 7], K: 3, split: [3, Infinity], highest: [1, 2], deep: { grade: 2, steps: [0, 2] } },
  hard: { N: [10], K: 4, split: [5, Infinity], highest: [2, Infinity], deep: { grade: 2, steps: [3, Infinity] } },
  extreme: { N: [14], K: 6, split: [7, Infinity], highest: [3, Infinity], deep: { grade: 3, steps: [2, Infinity] } },
}
/** Puzzles per tier. */
export const COUNT = 150
const within = (n: number, [least, most]: [number, number]): boolean => n >= least && n <= most
/** For drawCandidate: one of the tier's sizes, at random. */
export const searchParams = ({ N, K, split }: TierRule): SearchParams => ({ N: N[Math.floor(Math.random() * N.length)], K, minSplit: split[0], M: 1 })

/** Route searches for par, 16 times what the live generator does. A quarter of this left par
 * one too high on 16 of 870 boards. */
export const PAR_SEARCHES = 256

export const bagOf = (p: Pick<Puzzle, 'grid' | 'rack'>): Tile[] => [...p.grid.flat().filter((t): t is Tile => t !== null), ...p.rack]
export const highest = (steps: number[]): number => steps.reduce((g, n, i) => (n > 0 ? i : g), 0)

/**
 * Do the lookahead steps fit the tier, whichever form the puzzle is served in? The highest
 * grade is the same in all 48, but the NUMBER of steps depends a little on which of several
 * forced tiles is taken first, so every form is asked. Says what is wrong in the first form
 * that does not fit; the first is the puzzle as it stands.
 */
export function stepProblems(bag: Tile[], { highest: grades, deep }: TierRule, forms = FORMS): string[] {
  for (const f of forms) {
    const { steps } = lookaheadGrade(bag.map(t => formTile(t, f)))
    const n = steps.slice(deep.grade).reduce((a, b) => a + b, 0)
    const out = [
      ...(within(highest(steps), grades) ? [] : ['its highest grade is outside its tier']),
      ...(n < deep.steps[0] ? ['too few deep steps'] : []),
      ...(n > deep.steps[1] ? ['too many deep steps'] : []),
    ]
    if (out.length) return out
  }
  return []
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

const AT_EDGE = 'a set stands against the edge of a row with room for a margin'
/**
 * Does some row leave out a free cell at the edge of the board that it has room for? A player
 * needs that cell to add a tile on the outer side of a set. A row needs its tiles and one cell
 * between two sets; what is left over goes to the edges, one cell each. If there is only one,
 * it must not be at the side where no run can grow while the run on the other side could.
 */
export const needsMargin = (grid: Grid): boolean => grid.some(row => {
  const sets = boardSets([row])
  if (sets.length === 0) return false
  const spare = row.filter(t => !t).length - (sets.length - 1)
  const [left, right] = [!row[0], !row[row.length - 1]]
  if (Number(left) + Number(right) < Math.min(2, spare)) return true
  const [first, last] = [sets[0], sets[sets.length - 1]]
  const grows = { left: isOrderedRun(first) && first[0].n > 1, right: isOrderedRun(last) && last[last.length - 1].n < 13 }
  return left !== right && (left ? grows.right && !grows.left : grows.left && !grows.right)
})

/** Everything wrong with one board in one form. `route` belongs to the untransformed board. */
export function boardProblems(plain: Puzzle, form: Form | null, route: Drop[] | null, grade: number): string[] {
  const p = form ? inForm(plain, form) : plain
  const { grid, rack, diff } = p
  const rule = RULES[diff]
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
    [!needsMargin(grid), AT_EDGE],
    [!still.win && !still.exhausted, 'can be won without moving a board tile'],
    [!!end?.won && drops?.length === p.optimalMoves && end.moves === p.optimalMoves, 'par is not reached by replay'],
    [highest(lookaheadGrade(bag).steps) === grade, 'the stored grade is wrong'],
    [!solvedByTrick(bag) && !solvedByTrick(bag, 2), 'the three-rule trick solves it'],
    [work.free === 0, 'a rack tile finishes a standing row'],
    [work.split >= rule.split[0], 'too few rows to split'],
    [work.split <= rule.split[1], 'too many rows to split'],
    [finished <= maxShared(goal.length), 'too many rows are finished already'],
    [!formsValidSetAlone(rack), 'the rack is a set by itself'],
    [rule.N.includes(goal.length) && rack.length === rule.K, 'not the size of its tier'],
  ]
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
  out.push(...stepProblems(bagOf(wide), RULES[diff]))
  return [...new Set(out)]
}

/** The same for a puzzle of play-test round 3, which has the wide board only. Those boards are
 * from before sets got a margin and stay as they are, so that all round 3 results compare. */
export function round3Problems(s: Stored): string[] {
  const { puzzle } = toEntry(s, 0, 3)
  const bag = bagOf(puzzle)
  const { steps, grade } = lookaheadGrade(bag)
  const out = boardProblems(puzzle, null, findRoute(puzzle), s.measures.grade ?? -1).filter(why => why !== AT_EDGE)
  if (s.measures.gradeSteps?.join() !== steps.join()) out.push('its stored measures belong to another board')
  if (s.group === 'grade 2' ? grade !== 2 : grade < 3 || grade > 4 || stepProblems(bag, RULES.extreme).length > 0) out.push('its group does not fit its grade')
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
