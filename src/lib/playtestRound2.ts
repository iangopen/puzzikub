/**
 * playtestRound2.ts — the ten stored puzzles of ?playtest=2 and the rules they must
 * pass. Round 1 left open what makes a search puzzle hard: careful-player score, split
 * rows and row combinations barely tracked one player's solving time. These groups
 * each change ONE setting of the baseline (the big group needs two), far enough that
 * an effect should show.
 *
 * SPOILERS: playtestRound2.json holds the boards. Built by playtestRound2.build.ts.
 */
import { makeTile, type Puzzle, type Tile } from '../types'
import { existsNoRelocationWin } from './archetypes'
import { boardWork, idxOf, onePartition, partitionCount, rowSets, solvedByTrick } from './difficultyProxy'
import { shortestRoute } from './generator'
import { NO_RATING_2, shuffled, type Entry, type Group, type Measures } from './playtest'
import { replay, SEARCH_PARAMS, type SearchParams } from './searchGenerator'
import { validateGrid } from './validator'
import stored from './playtestRound2.json'

const base = SEARCH_PARAMS.extreme!
export type Group2 = Exclude<Group, 'grade 2' | 'grade 3 or 4'>
export const GROUPS: Record<Group2, SearchParams & { count: number }> = {
  baseline: { ...base, count: 3 },
  big: { N: 14, K: 6, minSplit: 7, M: 60, count: 3 },
  'top score': { ...base, M: 2000, count: 2 },
  'big rack': { ...base, K: 7, count: 2 },
}
/** Taller boards are drawn again: 14 rows is what the play-test's scale is chosen for. */
export const MAX_ROWS = 14

/** Tiles are written like the play-test export: "7k", "." = empty. */
export interface Stored { group: Group; par: number; measures: Measures; board: string[]; rack: string }

export function toEntry(s: Stored, i: number, round: 2 | 3 = 2): Entry {
  const copies = new Map<string, number>()
  const tile = (f: string): Tile => {
    const copy = copies.get(f) ?? 0
    copies.set(f, copy + 1)
    return makeTile(parseInt(f), f.slice(-1) as Tile['c'], copy)
  }
  const puzzle: Puzzle = {
    id: `round${round}_${i}`, name: 'extreme puzzle', diff: 'extreme', generated: true, archetypeId: 'search', optimalMoves: s.par,
    grid: s.board.map(r => r.split(' ').map(f => (f === '.' ? null : tile(f)))),
    rack: s.rack.split(' ').map(tile),
  }
  return { source: 'search', tier: 'extreme', group: s.group, puzzle, measures: s.measures, result: null, rating: NO_RATING_2 }
}

/** Three of the stored ten have this, by one move: their par is from before sets were
 * allowed to touch, which opened a shorter route. The numbers stay as they are, so that
 * every round 2 result is measured against the same par. */
export const SHORTER = 'a shorter route than par exists'

/** Everything wrong with a stored puzzle; empty = it may be served. Slow (a second). */
export function problems(s: Stored): string[] {
  const { puzzle: { grid, rack } } = toEntry(s, 0)
  const { N, K, minSplit } = GROUPS[s.group as Group2]
  const bag = [...grid.flat().filter((t): t is Tile => t !== null), ...rack]
  const goal = onePartition(bag)
  if (!goal) return ['no solution']
  const work = boardWork(rowSets(grid), rack.map(idxOf), goal)
  const still = existsNoRelocationWin(grid, rack)
  const route = shortestRoute({ grid, rack })
  const end = route && replay(grid, rack, route)
  const rules: [boolean, string][] = [
    [validateGrid(grid), 'the starting board is not valid'],
    [partitionCount(bag, 2) === 1, 'more than one solution'],
    [!solvedByTrick(bag) && !solvedByTrick(bag, 2), 'the three-rule trick solves it'],
    [work.free === 0, 'a rack tile finishes a standing row'],
    [work.split >= minSplit, `fewer than ${minSplit} rows to split`],
    [!still.win && !still.exhausted, 'can be won without moving a board tile'],
    [!!end?.won && end.moves <= s.par, 'par is not reached by replay'],
    [!end || end.moves >= s.par, SHORTER],
    [goal.length === N && rack.length === K && grid.length <= MAX_ROWS, 'not the size its group asks for'],
    [work.split === s.measures.splitRows && work.rows === s.measures.startingRows && s.measures.solutions === 1, 'its stored measures belong to another board'],
  ]
  return rules.filter(([ok]) => !ok).map(([, why]) => why)
}

/**
 * The order to play them in: one baseline puzzle among the first three, one among the
 * middle four, one among the last three, the rest shuffled around them. Players get
 * faster as they go; without this, practice would look like an easier group.
 */
export function inOrder<T extends { group?: Group }>(entries: T[]): T[] {
  const isBase = (e: T): boolean => e.group === 'baseline'
  const spots = [[0, 1, 2], [3, 4, 5, 6], [7, 8, 9]].map(range => shuffled(range)[0])
  const baseline = shuffled(entries.filter(isBase))
  const rest = shuffled(entries.filter(e => !isBase(e)))
  return entries.map((_, i) => (spots.includes(i) ? baseline : rest).pop()!)
}

export const STORED = stored as Stored[]
export const round2Entries = (): Entry[] => inOrder(STORED.map((s, i) => toEntry(s, i)))
