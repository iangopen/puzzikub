import type { Tile, Grid } from '../types'

export function isValidRun(tiles: Tile[]): boolean {
  if (tiles.length < 3) return false
  const color = tiles[0].c
  if (!tiles.every(t => t.c === color)) return false
  const sorted = [...tiles].sort((a, b) => a.n - b.n)
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].n !== sorted[i - 1].n + 1) return false
  }
  return true
}

export function isValidGroup(tiles: Tile[]): boolean {
  if (tiles.length < 3 || tiles.length > 4) return false
  const num = tiles[0].n
  if (!tiles.every(t => t.n === num)) return false
  const colors = tiles.map(t => t.c)
  return new Set(colors).size === colors.length
}

/**
 * A run AS LAID ON THE BOARD: one colour, values ascending by exactly one, left
 * to right ("3 4 5"; never "5 3 4" or "5 4 3"). The Tutorial says runs are in
 * "consecutive order" (src/components/Tutorial.tsx) and every example is
 * ascending; the direction is the Rummikub convention. `isValidRun` stays
 * order-free on purpose: the solver and builders reason about BAGS, which have
 * no order. Only the board functions below read order. Pinned by runOrder.verify.ts.
 */
export function isOrderedRun(tiles: Tile[]): boolean {
  if (tiles.length < 3) return false
  for (let i = 1; i < tiles.length; i++) {
    if (tiles[i].c !== tiles[0].c || tiles[i].n !== tiles[i - 1].n + 1) return false
  }
  return true
}

// ── Touching sets: THE ONLY PLACE THIS RULE LIVES ─────────────────────────────

export interface StripSplit {
  /** Valid sets as [from, to) positions in the strip, left to right. */
  sets: [number, number][]
  /** Positions of the tiles in no set. Empty = the strip is valid. */
  loose: number[]
}

/**
 * Cut a strip of touching tiles into valid sets. Sets may touch, so "3r 4r 5r 7b 7k 7a"
 * is two sets. Taking the first set that fits is wrong: "5b 5k 5a 5r 6r 7r" only works
 * as 5b 5k 5a + 5r 6r 7r. So this is a DP from the right over every cut.
 *
 * Of all cuts it returns the one with the most tiles in sets, then the fewest sets (a
 * long run stays whole), then the one whose first set starts further left, then the
 * longer first set, and so on for the next set. That order is fixed so that the same
 * strip is always marked the same way. Checked against brute force in touchingSets.verify.ts.
 */
export function splitStrip(tiles: Tile[]): StripSplit {
  const n = tiles.length
  const covered = new Array<number>(n + 1).fill(0) // best for tiles[i..]
  const count = new Array<number>(n + 1).fill(0)
  const end = new Array<number>(n + 1).fill(0) // where the set at i ends; 0 = i is loose
  for (let i = n - 1; i >= 0; i--) {
    covered[i] = covered[i + 1]
    count[i] = count[i + 1]
    const take = (to: number): void => {
      const c = to - i + covered[to]
      const k = 1 + count[to]
      // `<=`: on a full tie a set beats a loose tile, and a longer set a shorter one.
      if (c > covered[i] || (c === covered[i] && k <= count[i])) { covered[i] = c; count[i] = k; end[i] = to }
    }
    let run = i + 1
    while (run < n && tiles[run].c === tiles[i].c && tiles[run].n === tiles[run - 1].n + 1) run++
    for (let to = i + 3; to <= run; to++) take(to)
    for (let to = i + 3; to <= Math.min(i + 4, n); to++) if (isValidGroup(tiles.slice(i, to))) take(to)
  }
  const out: StripSplit = { sets: [], loose: [] }
  for (let i = 0; i < n;) {
    if (end[i]) { out.sets.push([i, end[i]]); i = end[i] } else out.loose.push(i++)
  }
  return out
}

/** Every unbroken stretch of tiles on the board. Rows only: a column means nothing. */
function strips(grid: Grid): { r: number; c: number; tiles: Tile[] }[] {
  const out: { r: number; c: number; tiles: Tile[] }[] = []
  grid.forEach((row, r) => {
    for (let c = 0; c < row.length; c++) {
      const from = c
      const tiles: Tile[] = []
      for (let t = row[c]; t; t = row[++c]) tiles.push(t)
      if (tiles.length) out.push({ r, c: from, tiles })
    }
  })
  return out
}

/**
 * The sets standing on the board, left to right and top to bottom. Tiles in no set come
 * back too, each neighbouring bunch as one piece, so that no tile is lost.
 */
export function boardSets(grid: Grid): Tile[][] {
  return strips(grid).flatMap(({ tiles }) => {
    const { sets, loose } = splitStrip(tiles)
    const bunches: [number, number][] = []
    for (const i of loose) {
      const last = bunches[bunches.length - 1]
      if (last?.[1] === i) last[1]++
      else bunches.push([i, i + 1])
    }
    return [...sets, ...bunches].sort((a, b) => a[0] - b[0]).map(([a, b]) => tiles.slice(a, b))
  })
}

// ── The board: win, marking and lock-in all read splitStrip ───────────────────

/** True if every tile on the board is in a valid set, and there is at least one. */
export function validateGrid(grid: Grid): boolean {
  const all = strips(grid)
  return all.length > 0 && all.every(s => splitStrip(s.tiles).loose.length === 0)
}

/** "row,col" of every tile that is in no set. */
export function getInvalidCells(grid: Grid): Set<string> {
  return new Set(strips(grid).flatMap(s => splitStrip(s.tiles).loose.map(i => `${s.r},${s.c + i}`)))
}

/** "row,col" of the tiles that are in a set now and were not (or were not there) before. */
export function getNewlyValidCells(prevGrid: Grid, newGrid: Grid): Set<string> {
  const result = new Set<string>()
  if (!prevGrid.length || !newGrid.length) return result
  const wasInvalid = getInvalidCells(prevGrid)
  const isInvalid = getInvalidCells(newGrid)
  newGrid.forEach((row, r) => row.forEach((t, c) => {
    const key = `${r},${c}`
    if (t && !isInvalid.has(key) && (!prevGrid[r]?.[c] || wasInvalid.has(key))) result.add(key)
  }))
  return result
}
