import type { Difficulty, Puzzle, Tile } from '../types'
import {
  buildChain, buildChainVariant, buildComposed, buildComposedVariant, buildCutPoint, buildDecoy, buildDecoyVariant,
  buildRedHerring, buildRedHerringVariant, buildGroupsToRuns, buildRunsToGroups, type ArchetypeType, type ArchetypeResult,
  existsNoRelocationWin,
} from './archetypes'
import { layOutWide } from './boardLayout'
import { idxOf, partitions } from './difficultyProxy'
import type { Drop } from './mixedGoalPlanner'
import { buildSearch, replay } from './searchGenerator'
import { planSetGoal } from './setGoalPlanner'
import { boardSets } from './validator'

const BUILDERS: Record<ArchetypeType, (diff: Difficulty) => ReturnType<typeof buildGroupsToRuns>> = {
  'groups-to-runs': buildGroupsToRuns,
  'runs-to-groups': buildRunsToGroups,
}

/**
 * Optional trap layers, hard/extreme only. All are runs-to-groups boards with
 * tempting-but-dead-end tiles whose par flows through the normal `optimalMoves`
 * field: decoy = ONE tempting tile (DECOY_DESIGN.md); red herring = TWO tempting
 * extenders at opposite ends of one run, coupled through a single hybrid
 * reorganization (RED_HERRING_DESIGN.md); composed = a one-ended trap on one
 * colour AND a two-ended trap on another, on the same board, coupled through a
 * shared run-only high end (see buildComposedAt in archetypes.ts).
 *
 * A single random roll picks at most ONE layer via DISJOINT probability bands
 * ([0,composed) → composed, then decoy, then red herring). Composed is the
 * deepest and rarest; all three bands are visibly larger at extreme than hard.
 */
const COMPOSED_PROB: Partial<Record<Difficulty, number>> = { hard: 0.12, extreme: 0.25 }
const DECOY_PROB: Partial<Record<Difficulty, number>> = { hard: 0.20, extreme: 0.30 }
// Red herring at HARD was cut from 0.14 to 0.08 in the trap-variety session: at
// the sizes hard uses (L=5,6) it cannot be lifted above technique level L1 (see
// HERRING_SHIPPED in archetypes.ts), so it is the weakest layer in the tier. The
// freed 0.06 falls through to the base archetypes. Extreme is unchanged because
// extreme now ships only the L=7/8 filler variants, which are L2.
const REDHERRING_PROB: Partial<Record<Difficulty, number>> = { hard: 0.08, extreme: 0.22 }

/**
 * The cut-point layer (m=2 Step 11) — MEDIUM ONLY, and deliberately its own
 * band rather than a fourth entry in the trap sequence above: it is not a
 * runs-to-groups board with a tempting tile, it is a different puzzle entirely
 * (duplicate second copies that force an already-valid run to be cut apart).
 *
 * It cannot collide with the trap bands because those are hard/extreme only and
 * this is medium only, so the two roll ranges never apply to the same tier.
 */
const CUTPOINT_PROB: Partial<Record<Difficulty, number>> = { medium: 0.25 }

/**
 * The chain layer — MEDIUM ONLY, and sharing ONE roll with the cut-point band
 * below so the two medium-only layers stay disjoint (at most one per puzzle).
 *
 * Like cut-point it is a deduction puzzle rather than a trap puzzle: the board
 * is a set of already-valid rows, and the work is figuring out the unique
 * partition, which can only be deduced in sequence (see buildChainAt).
 */
const CHAIN_PROB: Partial<Record<Difficulty, number>> = { medium: 0.20 }

/**
 * Builder calls made and builder calls that returned null, across every retry
 * loop below. Read (and reset) by the audit and the harnesses: a retry loop hides
 * a builder that has started rejecting most of its draws, this does not.
 */
export const generationStats = { attempts: 0, rejected: 0 }

/**
 * DEV-ONLY escape hatch for playtesting a specific variant. Not reachable from
 * any UI control — PlayScreen only honours it when the developer deliberately
 * types ?forceArchetype=... into the URL. See FORCE_TYPES below.
 */
export type ForceType =
  | 'pure-groups-to-runs'
  | 'pure-runs-to-groups'
  | 'decoy'
  | 'red-herring'
  | 'composed'
  | 'cut-point'
  | 'chain'
  // Sub-families of the four layers above, so one can be played by name.
  // '<layer>' alone draws any shipped variant; '-classic' is the original puzzle.
  | 'decoy-classic'
  | 'decoy-mirror'
  | 'red-herring-classic'
  | 'red-herring-split'
  | 'composed-classic'
  | 'composed-mirror'
  | 'composed-third'
  | 'chain-classic'
  | 'chain-mirror'
  // Not a layer at all: the search generator (searchGenerator.ts). Hard and extreme
  // only, and reachable ONLY through this flag — it has no probability band.
  | 'search'

/** The accepted values, for validating untrusted input (e.g. a query param). */
export const FORCE_TYPES: readonly ForceType[] = [
  'pure-groups-to-runs', 'pure-runs-to-groups', 'decoy', 'red-herring', 'composed', 'cut-point', 'chain',
  'decoy-classic', 'decoy-mirror', 'red-herring-classic', 'red-herring-split',
  'composed-classic', 'composed-mirror', 'composed-third', 'chain-classic', 'chain-mirror', 'search',
]

export function isForceType(v: string | null | undefined): v is ForceType {
  return !!v && (FORCE_TYPES as readonly string[]).includes(v)
}

/** Solutions looked at per puzzle. The most any builder makes is 81 (extreme groups-to-runs). */
export const MAX_SOLUTIONS = 100
/** Steps shared by the short searches that rank the solutions of a puzzle with several. */
const RANK_STEPS = 700_000
/** Then this many longer searches, spread over the best-ranked solutions. Many short
 * runs find more than a few long ones: a run that starts badly rarely recovers. */
const SEARCHES = 16
const SEARCH_STEPS = 60_000

type Table = Pick<Puzzle, 'grid' | 'rack'>

/** Every solution of a puzzle (up to MAX_SOLUTIONS), each a list of sets. The tiles are
 * for reading number and colour; their ids are not the board's. */
function solutions({ grid, rack }: Table): Tile[][][] {
  const bag = [...grid.flat().filter((t): t is Tile => t !== null), ...rack]
  const tiles = new Map(bag.map(t => [idxOf(t), t]))
  return partitions(bag, MAX_SOLUTIONS).map(p => p.map(s => s.map(i => tiles.get(i)!)))
}

/**
 * The shortest route to a win that the planner finds, over every solution of the
 * puzzle: the player may finish with any of them. A route counts only if it wins in
 * the app's own reducer in exactly that many moves. The planner has its own seeded
 * random numbers, so a puzzle always gets the same answer and Math.random is untouched.
 *
 * The search is a heuristic, so a shorter route may still exist (par.verify.ts
 * measures how often a much longer search finds one). More `searches` find shorter ones:
 * the stored puzzles (bank.ts) had more time.
 */
export function shortestRoute({ grid, rack }: Table, goals = solutions({ grid, rack }), searches = SEARCHES): Drop[] | null {
  let best: Drop[] | null = null
  const plan = (goal: Tile[][], seed: number, steps: number): number => {
    const route = planSetGoal(grid, rack, goal, steps, seed)
    if (!route) return Infinity
    if (!best || route.moves < best.length) {
      const end = replay(grid, rack, route.witness)
      if (end.won && end.moves === route.moves) best = route.witness
    }
    return route.moves
  }
  if (goals.length > 1) {
    const steps = 4 * Math.floor(Math.min(40_000, RANK_STEPS / goals.length) / 4) // the planner wants a multiple of 4
    const rank = new Map(goals.map(g => [g, plan(g, 1, steps)]))
    goals = goals.sort((a, b) => rank.get(a)! - rank.get(b)!).slice(0, SEARCHES)
  }
  if (goals.length) for (let i = 0; i < searches; i++) plan(goals[i % goals.length], 2 + i, SEARCH_STEPS)
  return best
}

/** Layouts tried for one puzzle, and puzzles tried, before giving up. */
const LAYOUTS = 5
const PUZZLES = 10

/**
 * The puzzle on the wide board with its par, or null if no layout works. `p` still has the
 * builder's board, one set per row.
 */
export function onWideBoard(p: Puzzle, searches?: number): Puzzle | null {
  const goals = solutions(p)
  const sizes = goals.map(g => g.map(s => s.length))
  for (let j = 0; j < LAYOUTS; j++) {
    const grid = layOutWide(boardSets(p.grid), sizes)
    const easy = existsNoRelocationWin(grid, p.rack)
    if (easy.win || easy.exhausted) continue
    const route = shortestRoute({ grid, rack: p.rack }, goals, searches)
    if (route) return { ...p, grid, optimalMoves: route.length }
  }
  return null
}

/**
 * A new puzzle, with its board laid out and par set HERE for every builder. Players no
 * longer get these: normal play serves stored puzzles (bank.ts). This makes them, and
 * serves ?forceArchetype=, play-test round 1 and the harnesses.
 *
 * `wide` puts the sets on the wide board (boardLayout.ts); false keeps the builder's
 * one set per row, for screens where `wideBoardFits` says no. The choice is part of the
 * puzzle, because par depends on it. Two sets on a row have a gap between them that rack
 * tiles may fill, so the builder's proof that no win exists without moving a tile does
 * not carry over: it is checked again on the final board.
 *
 * Par is the shortest route found on the final board. The builders' own `minMoves` aims
 * at one kind of layout on their own board, which put par up to 13 moves too high; it
 * counts only while the board is still theirs.
 */
export function generatePuzzle(diff: Difficulty, forceType?: ForceType, wide = true): Puzzle | null {
  for (let i = 0; i < PUZZLES; i++) {
    const p = drawPuzzle(diff, forceType)
    if (!p) return null
    if (!wide) return { ...p, optimalMoves: Math.min(p.optimalMoves, shortestRoute(p)?.length ?? Infinity) }
    const laid = onWideBoard(p)
    if (laid) return laid
  }
  return null
}

/**
 * The puzzle itself, still with the builder's own board and move count. The app never calls
 * this; harnesses that draw hundreds of puzzles only to look at the board do.
 *
 * Direction is chosen ~50/50 per puzzle so players meet both across a session.
 * It is recorded on archetypeId for internal use only — nothing player-facing
 * reveals it, since naming the mechanic gives away the solution.
 *
 * If the chosen direction cannot build a puzzle, the other one is tried rather
 * than failing outright.
 *
 * `forceType` (dev-only) bypasses the probability bands entirely and calls one
 * builder directly. When it is undefined — the normal mix
 * — nothing below changes: the same Math.random() draws happen in the same order
 * as before this parameter existed, so generation odds are untouched.
 *
 * A forced variant does NOT fall back to another archetype when its builder
 * cannot produce a puzzle (e.g. the trap layers are hard/extreme only, so
 * forcing 'decoy' at easy returns null). Failing visibly is the point of a dev
 * flag — silently handing back a different variant would defeat it.
 */
export function drawPuzzle(diff: Difficulty, forceType?: ForceType): Puzzle | null {
  if (forceType) {
    switch (forceType) {
      case 'pure-groups-to-runs': return generateArchetype('groups-to-runs', diff)
      case 'pure-runs-to-groups': return generateArchetype('runs-to-groups', diff)
      case 'decoy': return generateDecoy(diff)
      case 'red-herring': return generateRedHerring(diff)
      case 'composed': return generateComposed(diff)
      case 'cut-point': return generateCutPoint(diff)
      case 'chain': return generateChain(diff)
      case 'decoy-classic': return generateDecoy(diff, buildDecoy)
      case 'decoy-mirror': return generateDecoy(diff, d => buildDecoyVariant(d, v => v.mirror))
      case 'red-herring-classic': return generateRedHerring(diff, buildRedHerring)
      case 'red-herring-split': return generateRedHerring(diff, d => buildRedHerringVariant(d, v => v.split))
      case 'composed-classic': return generateComposed(diff, buildComposed)
      case 'composed-mirror': return generateComposed(diff, d => buildComposedVariant(d, v => v.mirror))
      case 'composed-third': return generateComposed(diff, d => buildComposedVariant(d, v => v.lowOnClean))
      case 'chain-classic': return generateChain(diff, buildChain)
      case 'chain-mirror': return generateChain(diff, d => buildChainVariant(d, v => v.mirror))
      case 'search': return generateSearch(diff)
    }
  }

  // The two medium-only deduction layers share ONE roll, so they are disjoint
  // and at most one can apply to a puzzle.
  const cutPointP = CUTPOINT_PROB[diff] ?? 0
  const chainP = CHAIN_PROB[diff] ?? 0
  if (cutPointP + chainP > 0) {
    const deductionRoll = Math.random()
    if (deductionRoll < cutPointP) {
      const cut = generateCutPoint(diff)
      if (cut) return cut // else fall through to the ordinary archetypes
    } else if (deductionRoll < cutPointP + chainP) {
      const chain = generateChain(diff)
      if (chain) return chain
    }
  }

  const roll = Math.random()
  const composedP = COMPOSED_PROB[diff] ?? 0
  const decoyP = DECOY_PROB[diff] ?? 0
  const herringP = REDHERRING_PROB[diff] ?? 0
  if (roll < composedP) {
    const composed = generateComposed(diff)
    if (composed) return composed // else fall through to the ordinary archetypes
  } else if (roll < composedP + decoyP) {
    const decoy = generateDecoy(diff)
    if (decoy) return decoy
  } else if (roll < composedP + decoyP + herringP) {
    const herring = generateRedHerring(diff)
    if (herring) return herring
  }
  const first: ArchetypeType = Math.random() < 0.5 ? 'groups-to-runs' : 'runs-to-groups'
  const second: ArchetypeType = first === 'groups-to-runs' ? 'runs-to-groups' : 'groups-to-runs'
  return generateArchetype(first, diff) ?? generateArchetype(second, diff)
}

/** Chain puzzles: the board is a set of already-valid rows whose unique
 * partition can only be deduced in sequence. Same hidden-tag convention as the
 * other layers — nothing player-facing names the mechanic or the chain order. */
type TrapBuilder = (diff: Difficulty) => ArchetypeResult | null
function generateChain(diff: Difficulty, build: TrapBuilder = buildChainVariant): Puzzle | null {
  for (let i = 0; i < 40; i++) {
    const result = build(diff)
    generationStats.attempts++
    if (!result) { generationStats.rejected++; continue }
    return {
      id: `gen_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: `${diff} puzzle`,
      diff,
      grid: result.grid,
      rack: result.rack,
      optimalMoves: result.minMoves,
      generated: true,
      archetypeId: 'chain',
    }
  }
  return null
}

/** Cut-point puzzles (m=2 Step 11): duplicate second copies force an
 * already-valid run to be cut apart. Same hidden-tag convention as the trap
 * layers — nothing player-facing reveals that duplicates are the mechanic, or
 * where the cut points are. */
function generateCutPoint(diff: Difficulty): Puzzle | null {
  for (let i = 0; i < 40; i++) {
    const result = buildCutPoint(diff)
    generationStats.attempts++
    if (!result) { generationStats.rejected++; continue }
    return {
      id: `gen_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: `${diff} puzzle`,
      diff,
      grid: result.grid,
      rack: result.rack,
      optimalMoves: result.minMoves,
      generated: true,
      archetypeId: 'cut-point',
    }
  }
  return null
}

/** Composed puzzles (decoy + red herring on one board), same hidden-tag
 * convention as the single-trap layers. */
function generateComposed(diff: Difficulty, build: TrapBuilder = buildComposedVariant): Puzzle | null {
  for (let i = 0; i < 40; i++) {
    const result = build(diff)
    generationStats.attempts++
    if (!result) { generationStats.rejected++; continue }
    return {
      id: `gen_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: `${diff} puzzle`,
      diff,
      grid: result.grid,
      rack: result.rack,
      optimalMoves: result.minMoves,
      generated: true,
      archetypeId: 'runs-to-groups-composed',
    }
  }
  return null
}

/** Decoy puzzles reuse the shared Puzzle shape; the hidden `archetypeId` marks
 * them internally (nothing player-facing reads it), consistent with direction. */
function generateDecoy(diff: Difficulty, build: TrapBuilder = buildDecoyVariant): Puzzle | null {
  for (let i = 0; i < 40; i++) {
    const result = build(diff)
    generationStats.attempts++
    if (!result) { generationStats.rejected++; continue }
    return {
      id: `gen_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: `${diff} puzzle`,
      diff,
      grid: result.grid,
      rack: result.rack,
      optimalMoves: result.minMoves,
      generated: true,
      archetypeId: 'runs-to-groups-decoy',
    }
  }
  return null
}

/** Red-herring puzzles, same hidden-tag convention as decoy. */
function generateRedHerring(diff: Difficulty, build: TrapBuilder = buildRedHerringVariant): Puzzle | null {
  for (let i = 0; i < 40; i++) {
    const result = build(diff)
    generationStats.attempts++
    if (!result) { generationStats.rejected++; continue }
    return {
      id: `gen_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: `${diff} puzzle`,
      diff,
      grid: result.grid,
      rack: result.rack,
      optimalMoves: result.minMoves,
      generated: true,
      archetypeId: 'runs-to-groups-redherring',
    }
  }
  return null
}

/** Searched puzzles (searchGenerator.ts). No retry loop: the builder already
 * keeps drawing until it has its candidates, and returns null only for a tier it
 * does not serve or after its own draw limit. */
function generateSearch(diff: Difficulty): Puzzle | null {
  const result = buildSearch(diff)
  generationStats.attempts++
  if (!result) { generationStats.rejected++; return null }
  return {
    id: `gen_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: `${diff} puzzle`,
    diff,
    grid: result.grid,
    rack: result.rack,
    optimalMoves: result.minMoves,
    generated: true,
    archetypeId: 'search',
  }
}

export function generateArchetype(type: ArchetypeType, diff: Difficulty): Puzzle | null {
  const build = BUILDERS[type]
  for (let i = 0; i < 40; i++) {
    const result = build(diff)
    generationStats.attempts++
    if (!result) { generationStats.rejected++; continue }

    return {
      id: `gen_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: `${diff} puzzle`,
      diff,
      grid: result.grid,
      rack: result.rack,
      optimalMoves: result.minMoves,
      generated: true,
      archetypeId: type,
    }
  }
  return null
}
