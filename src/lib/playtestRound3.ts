/**
 * playtestRound3.ts — the six stored puzzles of ?playtest=3. The question: does the
 * lookahead grade (difficultyProxy.ts) mean anything to a person? All six have the size of
 * the bank's extreme puzzles; three have highest grade 2 and three have 3 or 4. The two
 * groups were matched on tiles, rows to split and careful-player score, so the grade is
 * the main difference between them.
 *
 * SPOILERS: playtestRound3.json holds the boards. Built by playtestRound3.build.ts. None of
 * the six may be in the bank.
 */
import { shapeSig } from './difficultyProxy'
import { shuffled, type Entry } from './playtest'
import { toEntry, type Stored } from './playtestRound2'
import stored from './playtestRound3.json'

export const ROUND3 = stored as Stored[]
/** A function, so that the production build can drop this file (scripts/verify-bundle.mjs). */
export const round3Shapes = (): string[] => ROUND3.map((s, i) => { const { grid, rack } = toEntry(s, i, 3).puzzle; return shapeSig(grid, rack) })

/** One from each list in turn, starting with either. */
export function alternate<T>(a: T[], b: T[]): T[] {
  const [x, y] = Math.random() < 0.5 ? [a, b] : [b, a]
  return x.flatMap((e, i) => [e, y[i]])
}
export function round3Entries(): Entry[] {
  const all = shuffled(ROUND3.map((s, i) => toEntry(s, i, 3)))
  return alternate(all.filter(e => e.group === 'grade 2'), all.filter(e => e.group !== 'grade 2'))
}
