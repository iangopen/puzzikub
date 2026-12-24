/**
 * setGoalPlanner.ts — par for a goal given as a LIST OF SETS, any mixture of
 * runs and groups, any number of duplicate tiles. Pure module, no React.
 *
 * Used by searchGenerator.ts, and by generator.ts for the par of every puzzle.
 * It exists because `bindMinCostGoal` enumerates
 * 2^d copy pairings and (on purpose) throws above 6 duplicate labels, and
 * searched puzzles usually have more. This planner never enumerates pairings:
 *
 *   cost(goal) = board tiles + rack − fixed − cycles     (mixedGoalPlanner.ts)
 *
 *  1. FIXED is maximised exactly. A cell is fixed when the goal puts the label
 *     there that already sits there, whichever copy it is, so duplicates do not
 *     matter. Rows are independent, so a DP over rows x subsets of goal sets
 *     finds the best placement of one or two sets per row, which may touch. (Step 2
 *     may put three in a row; this step does not look at that.)
 *  2. CYCLES are improved by a seeded annealing search over placements, group
 *     colour orders and copy pairings. The best layout seen is kept, so it can
 *     only improve on step 1.
 *
 * How often one run of 60,000 steps finds the best known route depends on the puzzle:
 * about 19 times in 20 for search puzzles, every other time for an extreme decoy, 1 in 7
 * for a hard groups-to-runs. So generator.ts runs several seeds.
 *
 * Step 2 is a heuristic, so the result is an UPPER BOUND on the cheapest win.
 * Callers must replay `witness` through the real reducer (searchGenerator does).
 * Runs are always laid ascending. Deterministic, and independent of the order the
 * goal sets are listed in: one puzzle has one par.
 */
import type { Tile, Grid } from '../types'
import { mixedLayoutMoves, type MoveResult } from './mixedGoalPlanner'

export interface SetGoalPlan extends MoveResult {
  /** Tile id -> goal cell. */
  goal: Map<string, [number, number]>
}

const label = (t: { n: number; c: Tile['c'] }): number => t.n * 4 + 'rbak'.indexOf(t.c)

/** Small deterministic PRNG (mulberry32), so par does not depend on Math.random. */
function prng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const OVERLAP_REWARD = 0.4

/** Where one goal set stands: its row, its first column, and its labels left to right. */
interface Spot { row: number; col: number; order: number[] }

/**
 * Plan a cheap route from (grid, rack) to a board holding exactly `goalSets`.
 * Returns null if the sets do not use exactly the tiles on the table or do not fit.
 */
export function planSetGoal(grid: Grid, rack: Tile[], goalSets: Tile[][], steps = 120_000, seed = 1): SetGoalPlan | null {
  const rows = grid.length
  const cols = grid[0]?.length ?? 0
  const S = goalSets.length
  if (S === 0 || S > 14 || rows === 0) return null
  // Labels ascend with value, so a sorted run is an ascending run.
  const sets = goalSets.map(s => s.map(label).sort((a, b) => a - b)).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a.length - b.length || a[2] - b[2])
  const isRun = sets.map(s => s[0] >> 2 !== s[1] >> 2)

  // ---- the table as labels ----
  const at = new Int16Array(rows * cols).fill(-1) // label on each cell
  const tilesByLabel = new Map<number, { id: string; cell: number }[]>()
  const boardTiles: Tile[] = []
  const add = (t: Tile, cell: number): void => {
    const l = label(t)
    const arr = tilesByLabel.get(l)
    if (arr) arr.push({ id: t.id, cell })
    else tilesByLabel.set(l, [{ id: t.id, cell }])
  }
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const t = grid[r][c]
    if (t) { at[r * cols + c] = label(t); add(t, r * cols + c); boardTiles.push(t) }
  }
  for (const t of rack) add(t, -1)
  const need = new Map<number, number>()
  for (const s of sets) for (const l of s) need.set(l, (need.get(l) ?? 0) + 1)
  if (sets.flat().length !== boardTiles.length + rack.length) return null
  for (const [l, n] of need) if ((tilesByLabel.get(l)?.length ?? 0) !== n) return null

  /** Best colour order for set g at (r, c): matching tiles stay, the rest fill in. */
  const orderAt = (g: number, r: number, c: number): number[] => {
    if (isRun[g]) return sets[g]
    const left = [...sets[g]]
    const out = left.map(() => -1)
    for (let i = 0; i < out.length; i++) {
      const j = left.indexOf(at[r * cols + c + i])
      if (j >= 0) out[i] = left.splice(j, 1)[0]
    }
    return out.map(l => (l < 0 ? left.pop()! : l))
  }
  const fixedAt = (order: number[], r: number, c: number): number => {
    let n = 0
    for (let i = 0; i < order.length; i++) if (at[r * cols + c + i] === order[i]) n++
    return n
  }

  // ---- 1. maximise fixed: DP over rows x subsets of goal sets placed ----
  interface Option { mask: number; fixed: number; spots: { g: number; col: number }[] }
  const full = (1 << S) - 1
  let best: Int32Array = new Int32Array(full + 1).fill(-1)
  best[0] = 0
  const choice: (Option | null)[][] = []
  for (let r = 0; r < rows; r++) {
    const fx = sets.map((s, g) => {
      const out: number[] = []
      for (let c = 0; c + s.length <= cols; c++) out.push(fixedAt(orderAt(g, r, c), r, c))
      return out
    })
    const options: Option[] = []
    for (let g = 0; g < S; g++) {
      let bc = -1
      for (let c = 0; c < fx[g].length; c++) if (bc < 0 || fx[g][c] > fx[g][bc]) bc = c
      if (bc >= 0) options.push({ mask: 1 << g, fixed: fx[g][bc], spots: [{ g, col: bc }] })
      for (let h = 0; h < S; h++) {
        if (h === g) continue
        let pair: Option | null = null
        for (let c = 0; c < fx[g].length; c++)
          for (let d = c + sets[g].length; d < fx[h].length; d++)
            if (!pair || fx[g][c] + fx[h][d] > pair.fixed)
              pair = { mask: (1 << g) | (1 << h), fixed: fx[g][c] + fx[h][d], spots: [{ g, col: c }, { g: h, col: d }] }
        if (pair) options.push(pair)
      }
    }
    const next = best.slice()
    const pick: (Option | null)[] = new Array(full + 1).fill(null)
    for (const o of options)
      for (let m = 0; m <= full; m++) {
        if (best[m] < 0 || (m & o.mask) !== 0) continue
        if (best[m] + o.fixed > next[m | o.mask]) { next[m | o.mask] = best[m] + o.fixed; pick[m | o.mask] = o }
      }
    best = next
    choice.push(pick)
  }
  if (best[full] < 0) return null // the sets do not fit on this board
  const spots: Spot[] = new Array(S)
  for (let r = rows - 1, m = full; r >= 0; r--) {
    const o = choice[r][m]
    if (!o) continue
    for (const { g, col } of o.spots) spots[g] = { row: r, col, order: orderAt(g, r, col) }
    m &= ~o.mask
  }

  // ---- 2. cost of a layout, and the annealing that adds cycles ----
  const tiles = [...tilesByLabel.entries()].flatMap(([l, arr]) => arr.map(t => ({ ...t, l })))
  const first = new Int16Array(64).fill(-1) // label -> index of its first tile; a second copy follows it
  tiles.forEach((t, i) => { if (first[t.l] < 0) first[t.l] = i })
  const tileAt = new Int16Array(rows * cols).fill(-1)
  tiles.forEach((t, i) => { if (t.cell >= 0) tileAt[t.cell] = i })
  const flip = new Uint8Array(64) // labels whose two moving copies are bound the other way round
  const want = new Int16Array(128) // goal cells of each label, two slots
  const to = new Int16Array(tiles.length) // tile -> goal cell
  /** Bind every tile to a goal cell of its label. A tile that can stay, stays. */
  const bind = (): void => {
    want.fill(-1)
    for (const sp of spots) for (let i = 0; i < sp.order.length; i++) {
      const k = sp.order[i] * 2
      want[want[k] < 0 ? k : k + 1] = sp.row * cols + sp.col + i
    }
    for (let l = 0; l < 64; l++) {
      const t = first[l]
      if (t < 0) continue
      const p = want[l * 2]
      const q = want[l * 2 + 1]
      if (q < 0) { to[t] = p; continue }
      const a = tiles[t].cell
      const b = tiles[t + 1].cell
      const stay = a === p || b === q
      const cross = a === q || b === p
      const swap = stay !== cross ? cross : (p < q) === (flip[l] === 1)
      to[t] = swap ? q : p
      to[t + 1] = swap ? p : q
    }
  }
  const seen = new Int16Array(tiles.length)
  /** Goal cells on which a tile stands now, after `saved()`. A cycle needs all its goal
   * cells to be such cells but pays only once it closes, so the annealing gets a small
   * reward for each: without it, medium runs-to-groups found its best route a third as often. */
  const overlap = (): number => {
    let n = 0
    for (let i = 0; i < tiles.length; i++) if (tileAt[to[i]] >= 0) n++
    return OVERLAP_REWARD * n
  }
  /** fixed + cycles: what a layout saves over moving every tile once. */
  const saved = (): number => {
    bind()
    seen.fill(0)
    let n = 0
    for (let start = 0; start < tiles.length; start++) {
      if (tiles[start].cell < 0 || seen[start]) continue
      let i = start
      while (i >= 0 && !seen[i]) { seen[i] = start + 1; i = tileAt[to[i]] }
      if (i >= 0 && seen[i] === start + 1) n++ // came back round; a fixed tile is a 1-cycle
    }
    return n
  }

  const rand = prng(seed)
  const int = (n: number): number => Math.floor(rand() * n)
  const inRow = new Int8Array(S)
  const known = new Map<number, Spot>()
  /** Set g at (row, col) in its best colour order there, which never changes. */
  const spotAt = (g: number, row: number, col: number): Spot => {
    const key = (row * cols + col) * S + g
    let sp = known.get(key)
    if (!sp) known.set(key, sp = { row, col, order: orderAt(g, row, col) })
    return sp
  }
  /**
   * Put set g at (row, col) and push the sets in its way along the row, no further than
   * needed; touching is fine. False if they do not all fit. Sets may touch, so the best
   * layouts often have full rows, and those cannot be rearranged without pushing.
   */
  const place = (g: number, row: number, col: number): boolean => {
    const len = sets[g].length
    const middle = 2 * col + len
    // The other sets of the row, left to right; the first `left` of them stay left of g.
    let n = 0
    let left = 0
    let used = len
    for (let h = 0; h < S; h++) {
      if (h === g || spots[h].row !== row) continue
      used += sets[h].length
      let i = n++
      while (i > 0 && spots[inRow[i - 1]].col > spots[h].col) { inRow[i] = inRow[i - 1]; i-- }
      inRow[i] = h
      if (2 * spots[h].col + sets[h].length <= middle) left++
    }
    if (used > cols) return false
    for (let i = left - 1, edge = col; i >= 0; i--) {
      const h = inRow[i]
      edge = Math.min(spots[h].col, edge - sets[h].length)
      if (edge < 0) return false
      if (edge !== spots[h].col) spots[h] = spotAt(h, row, edge)
    }
    for (let i = left, edge = col + len; i < n; i++) {
      const h = inRow[i]
      const c = Math.max(spots[h].col, edge)
      edge = c + sets[h].length
      if (edge > cols) return false
      if (c !== spots[h].col) spots[h] = spotAt(h, row, c)
    }
    spots[g] = spotAt(g, row, col)
    return true
  }
  const old: Spot[] = [...spots]
  const undo = (): void => { for (let i = 0; i < S; i++) spots[i] = old[i] }
  const pairs = [...need].filter(([, n]) => n === 2).map(([l]) => l)
  let value = saved()
  let score = value + overlap() // what the annealing climbs; `top` keeps the real value
  let top = { value, spots: [...spots], flip: flip.slice() }
  const restore = (): void => {
    top.spots.forEach((sp, g) => { spots[g] = sp })
    flip.set(top.flip)
    value = saved()
    score = value + overlap()
  }
  for (let i = 0; i < steps; i++) {
    // Four cooling rounds, each starting from the best layout so far.
    const phase = (i % (steps / 4)) / (steps / 4)
    if (phase === 0) restore()
    const heat = 0.3 * (1 - phase) + 0.02
    const g = int(S)
    const h = int(S)
    for (let k = 0; k < S; k++) old[k] = spots[k]
    const oldG = spots[g]
    const oldH = spots[h]
    let flipped = -1
    const kind = int(pairs.length ? 5 : 4)
    if (kind === 0) { // two colours of a group trade places
      if (isRun[g]) continue
      const order = [...oldG.order]
      const a = int(order.length)
      const b = int(order.length)
      if (a === b) continue
      ;[order[a], order[b]] = [order[b], order[a]]
      spots[g] = { ...oldG, order }
    } else if (kind === 1 || kind === 2) { // one set moves: anywhere, or along its row
      const row = kind === 1 ? int(rows) : oldG.row
      if (!place(g, row, int(cols - oldG.order.length + 1))) { undo(); continue }
    } else if (kind === 3) { // two sets trade rows
      if (g === h) continue
      spots[h] = { ...oldH, row: -1 } // off the board, so that it is not pushed
      if (!place(g, oldH.row, int(cols - oldG.order.length + 1)) || !place(h, oldG.row, int(cols - oldH.order.length + 1))) { undo(); continue }
    } else { // the two copies of a tile trade goal cells
      flipped = pairs[int(pairs.length)]
      flip[flipped] ^= 1
    }
    value = saved()
    const next = value + overlap()
    if (next >= score || rand() < Math.exp((next - score) / heat)) {
      score = next
      if (value > top.value) top = { value, spots: [...spots], flip: flip.slice() }
      continue
    }
    undo()
    if (flipped >= 0) flip[flipped] ^= 1
  }
  restore()
  bind()

  const goal = new Map<string, [number, number]>()
  tiles.forEach((t, i) => goal.set(t.id, [Math.floor(to[i] / cols), to[i] % cols]))
  const res = mixedLayoutMoves(grid, rack, goal)
  return res ? { ...res, goal } : null
}
