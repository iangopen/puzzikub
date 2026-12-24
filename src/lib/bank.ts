/**
 * bank.ts — the stored puzzles normal play is served from. Pure module, no React.
 *
 * Searching ahead of time finds puzzles far too rare to look for while a player waits, and
 * makes New instant. bank.build.ts makes bank/<tier>.json; bankRules.ts holds what a
 * stored puzzle must pass and bank.verify.ts checks all of them.
 *
 * Each puzzle is served in one of 48 FORMS: the four colours relabelled at random and, half
 * the time, a mirror (value n becomes 14 - n, and the columns are reversed so that runs still
 * read ascending). Neither changes the solutions, the highest lookahead grade or par.
 */
import { makeTile, type Difficulty, type Grid, type Puzzle, type Tile } from '../types'
import type { Drop } from './mixedGoalPlanner'
import easy from './bank/easy.json'
import medium from './bank/medium.json'
import hard from './bank/hard.json'
import extreme from './bank/extreme.json'

export interface StoredPuzzle {
  /** Boards as text: a letter per tile, "." = empty, "/" between rows. Wide (boardLayout.ts)
   * and narrow (one set per row, for screens where wideBoardFits says no). */
  w: string
  n: string
  /** Rack. */
  r: string
  /** Par on the wide and on the narrow board. */
  p: number[]
  /** Archetype. */
  a: string
  /** Lookahead steps per grade, index 0..5. The last one above 0 is the highest grade. */
  g: number[]
  /** Careful-player score. */
  c: number
}
/** `stamp` changes with every rebuild, so that remembered positions are not mixed up. */
export interface Bank { stamp: string; puzzles: StoredPuzzle[] }
export const BANK: Record<Difficulty, Bank> = { easy, medium, hard, extreme }

// -------------------------------------------------------------- the text ---

const COLORS: Tile['c'][] = ['r', 'b', 'a', 'k']
const LETTERS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ' // 13 values x 4 colours
const letter = (t: Tile): string => LETTERS[(t.n - 1) * 4 + COLORS.indexOf(t.c)]

export const gridText = (g: Grid): string => g.map(r => r.map(t => (t ? letter(t) : '.')).join('')).join('/')
export const rackText = (ts: Tile[]): string => ts.map(letter).join('')

export function toPuzzle(s: StoredPuzzle, diff: Difficulty, wide: boolean): Puzzle {
  const copies = new Map<string, number>()
  const tile = (x: string): Tile => {
    const copy = copies.get(x) ?? 0
    copies.set(x, copy + 1)
    const i = LETTERS.indexOf(x)
    return makeTile((i >> 2) + 1, COLORS[i & 3], copy)
  }
  return {
    id: `gen_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: `${diff} puzzle`,
    diff,
    grid: (wide ? s.w : s.n).split('/').map(r => [...r].map(x => (x === '.' ? null : tile(x)))),
    rack: [...s.r].map(tile),
    optimalMoves: s.p[wide ? 0 : 1],
    generated: true,
    archetypeId: s.a,
  }
}

// ------------------------------------------------------------- the forms ---

/** `colors[i]` = what COLORS[i] becomes. */
export interface Form { colors: Tile['c'][]; mirror: boolean }

const orders = <T,>(xs: T[]): T[][] => xs.length < 2 ? [xs] : xs.flatMap((x, i) => orders(xs.filter((_, j) => j !== i)).map(o => [x, ...o]))
export const FORMS: Form[] = orders(COLORS).flatMap(colors => [false, true].map(mirror => ({ colors, mirror })))

/** Keeps the copy number, so a route for the puzzle can be carried over with `formDrop`. */
export function formTile(t: Tile, { colors, mirror }: Form): Tile {
  return makeTile(mirror ? 14 - t.n : t.n, colors[COLORS.indexOf(t.c)], Number(t.id.split('_')[2]))
}
export function inForm(p: Puzzle, form: Form): Puzzle {
  const grid = p.grid.map(r => { const row = r.map(t => t && formTile(t, form)); return form.mirror ? row.reverse() : row })
  return { ...p, grid, rack: p.rack.map(t => formTile(t, form)) }
}
/** A move of puzzle `p` as the same move of `inForm(p, form)`. */
export function formDrop(d: Drop, p: Puzzle, form: Form): Drop {
  const col = (c: number): number => (form.mirror ? p.grid[0].length - 1 - c : c)
  return d.from === 'rack'
    ? { ...d, key: formTile(p.rack.find(t => t.id === d.key)!, form).id, tc: col(d.tc) }
    : { ...d, c: col(d.c), tc: col(d.tc) }
}

// ----------------------------------------------------------- serving one ---

type Store = Pick<Storage, 'getItem' | 'setItem'>
/** Per tier: which bank, and the puzzles seen, oldest first. */
type Seen = Partial<Record<Difficulty, { stamp: string; seen: number[] }>>
export const SEEN_KEY = 'puzzikub_seen'
/** Used too, so that nothing repeats within a visit when the browser does not save. */
let remembered: Seen = {}

function readSeen(store: Store | undefined): Seen {
  try {
    const s = JSON.parse((store ?? localStorage).getItem(SEEN_KEY) ?? 'null') as Seen | null
    return s && typeof s === 'object' ? s : remembered
  } catch { return remembered }
}

/**
 * The next puzzle of a tier in a random form: one this browser has not seen. When all have
 * been seen the tier starts again, without the most recent half, so that a puzzle does not
 * come back soon. Null only if the tier has no puzzles.
 */
export function nextPuzzle(diff: Difficulty, wide: boolean, store?: Store, bank: Bank = BANK[diff]): Puzzle | null {
  const { stamp, puzzles } = bank
  if (puzzles.length === 0) return null
  const all = readSeen(store)
  const mine = all[diff]
  let seen = mine?.stamp === stamp && Array.isArray(mine.seen) ? mine.seen.filter(i => Number.isInteger(i) && i >= 0 && i < puzzles.length) : []
  const unseen = (): number[] => { const s = new Set(seen); return puzzles.map((_, i) => i).filter(i => !s.has(i)) }
  if (unseen().length === 0) seen = seen.slice(-Math.floor(puzzles.length / 2))
  const open = unseen()
  const pick = open[Math.floor(Math.random() * open.length)]
  remembered = { ...all, [diff]: { stamp, seen: [...seen, pick] } }
  try { (store ?? localStorage).setItem(SEEN_KEY, JSON.stringify(remembered)) } catch { /* only this visit remembers */ }
  return inForm(toPuzzle(puzzles[pick], diff, wide), FORMS[Math.floor(Math.random() * FORMS.length)])
}
