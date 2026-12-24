/**
 * boardLayout.ts — where the starting sets stand. Pure module, no React.
 *
 * The builders put one set on each row, which makes tall boards. `layOutWide` lays the
 * same sets out again: two on a row where that makes the board shorter, one on the left and
 * one on the right, each one cell in from the edge so that a tile can be added on its outer
 * side. generator.ts runs it for EVERY generated puzzle just before
 * par is calculated, so a new builder needs no layout code. The builders' own grids stay
 * as they are: their harnesses test them, and screens too narrow for a wide board
 * (`wideBoardFits` in boardScale.ts) still get them.
 */
import type { Grid, Tile } from '../types'

/** 650 px at 100%, which fits the 680 px page. */
export const WIDE_COLS = 12
/** Two groups of four and a gap: the least that leaves room to work on a one-per-row board. */
const MIN_COLS = 9

/**
 * Which sets share a row of `cols` cells, as indices into `sizes`. The longest goes with
 * the shortest, so that every row is about equally full, and there is always at least
 * one empty cell between two sets. A set too long for that gets its own row.
 */
export function pairUp(sizes: number[], cols: number): number[][] {
  const left = sizes.map((_, i) => i).sort((a, b) => sizes[b] - sizes[a])
  const rows: number[][] = []
  while (left.length) {
    const long = left.shift()!
    const short = left[left.length - 1]
    rows.push(short !== undefined && sizes[long] + 1 + sizes[short] <= cols ? [long, left.pop()!] : [long])
  }
  return rows
}

/**
 * Free cells at the left and at the right edge of a row with these sets on it: one each if
 * that leaves a gap between two sets. If it leaves room for one only, that goes to the side
 * where a run can still grow, or left if both can or neither.
 */
function margins(sets: Tile[][]): [number, number] {
  const spare = WIDE_COLS - sets.flat().length - (sets.length - 1)
  if (spare !== 1) return spare > 1 ? [1, 1] : [0, 0]
  const isRun = (s: Tile[]): boolean => s[0].c === s[1].c
  const first = sets[0]
  const last = sets[sets.length - 1]
  const right = isRun(last) && last[last.length - 1].n < 13 && !(isRun(first) && first[0].n > 1)
  return right ? [0, 1] : [1, 0]
}

function shuffle<T>(xs: T[]): T[] {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[xs[i], xs[j]] = [xs[j], xs[i]]
  }
  return xs
}

/**
 * The starting board for `sets`. `solutions` holds the set sizes of every solution: each
 * of them must fit too (two sets to a row, not touching), with one row to spare.
 */
export function layOutWide(sets: Tile[][], solutions: number[][]): Grid {
  const sizes = sets.map(s => s.length)
  const rowsFor = (start: number, cols: number): number =>
    Math.max(start, ...solutions.map(s => pairUp(s, cols).length)) + 1
  const pairs = pairUp(sizes, WIDE_COLS)
  const rows = rowsFor(pairs.length, WIDE_COLS)
  const empty = (r: number, c: number): Grid => Array.from({ length: r }, () => new Array<Tile | null>(c).fill(null))
  const put = (row: (Tile | null)[], set: Tile[], from: number): void => set.forEach((t, i) => { row[from + i] = t })

  // Pairing that saves no row is not worth it. One set per row then, with a free cell on
  // both sides: a rack tile that extends a run needs somewhere to go.
  const cols = Math.max(MIN_COLS, Math.max(...sizes) + 2, ...solutions.flat())
  const single = rowsFor(sets.length, cols)
  if (cols <= WIDE_COLS && single <= rows) {
    const grid = empty(single, cols)
    sets.forEach((s, r) => put(grid[r], s, 1))
    return grid
  }

  const grid = empty(rows, WIDE_COLS)
  shuffle(pairs).forEach((pair, r) => {
    // Which of the two stands on the left; for a set alone, whether it does.
    const flip = Math.random() < 0.5 ? 1 : 0
    const row = (flip ? [...pair].reverse() : pair).map(g => sets[g])
    const [left, right] = margins(row)
    row.forEach((s, i) => put(grid[r], s, i === (pair.length === 1 ? flip : 0) ? left : WIDE_COLS - right - s.length))
  })
  return grid
}
