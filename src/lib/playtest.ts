/**
 * playtest.ts — the dev-only play-test: which puzzles, how time is counted, saving,
 * and exporting. No React. The UI is components/PlaytestPanel.tsx and
 * hooks/usePlaytest.ts ties the two together.
 *
 *   ?playtest=1  12 puzzles generated on the spot: search against the shipped mix
 *   ?playtest=2  10 stored search puzzles in four groups (playtestRound2.ts), which
 *                differ on purpose, to find out what makes one hard
 *   ?playtest=3  6 stored puzzles of one size (playtestRound3.ts), three with lookahead
 *                grade 2 and three with 3 or 4, to find out whether the grade does
 *
 * Every difficulty number in this project comes from a simulated player. This
 * records what a PERSON does, so that those numbers can be checked. Nothing here
 * changes how puzzles are generated for the game.
 *
 * TO REMOVE THE MODE: delete the three files above, playtestRound2.* and 3.*, playtest.verify.ts (and its
 * entry in scripts/verify-all.mjs) and scripts/verify-playtest.mjs, then the
 * `playtest` lines in PlayScreen.tsx, `restore` in usePlayState.ts and RESTORE in
 * playReducer.ts.
 */
import type { Puzzle, Tile } from '../types'
import { boardWork, carefulPlayerCost, idxOf, localFlipRows, onePartition, partitionCount, rowSets } from './difficultyProxy'
import { generatePuzzle } from './generator'
import type { SavedPlay } from './playReducer'

export type Round = 1 | 2 | 3
const VERSION = 1

/** The round a query string asks for, or null for the normal game. */
export function playtestRound(search: string): Round | null {
  const v = new URLSearchParams(search).get('playtest')
  return v === '1' ? 1 : v === '2' ? 2 : v === '3' ? 3 : null
}

// ------------------------------------------------------- picking puzzles ---

/** `search` = searchGenerator.ts; `shipped` = the templates, which were normal play until
 * the bank (bank.ts) replaced them. */
export interface Slot { source: 'search' | 'shipped'; tier: 'hard' | 'extreme' }
/** Rounds 2 and 3: what a puzzle was chosen for. See playtestRound2.ts and playtestRound3.ts. */
export type Group = 'baseline' | 'big' | 'top score' | 'big rack' | 'grade 2' | 'grade 3 or 4'
const SLOTS: Slot[] = [
  ...Array.from({ length: 4 }, (): Slot => ({ source: 'search', tier: 'hard' })),
  ...Array.from({ length: 4 }, (): Slot => ({ source: 'search', tier: 'extreme' })),
  ...Array.from({ length: 4 }, (): Slot => ({ source: 'shipped', tier: 'extreme' })),
]
/** Where each round is saved, and how many puzzles it has. */
export const ROUNDS: Record<Round, { key: string; puzzles: number }> = {
  1: { key: 'puzzikub_playtest', puzzles: SLOTS.length },
  2: { key: 'puzzikub_playtest2', puzzles: 10 },
  3: { key: 'puzzikub_playtest3', puzzles: 6 },
}

export function shuffled<T>(xs: readonly T[]): T[] {
  const a = [...xs]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}
export const shuffledSlots = (): Slot[] => shuffled(SLOTS)

export interface Measures {
  carefulPlayer: number
  startingRows: number
  splitRows: number
  rowCombinations: number
  localFlipRows: number
  /** Solutions of the bag, up to 100. Above 1, the row measures compare the board
   * with one of them only. Search puzzles always have 1. */
  solutions: number
  /** Round 3 only: lookaheadGrade, the highest grade and the steps at each. */
  grade?: number
  gradeSteps?: number[]
}

export type HowSolved = 'worked it out' | 'trial and error' | 'spotted a pattern'
export interface Rating {
  hard: number | null
  fun: number | null
  how: HowSolved | null
  note: string
  /** Not in round 1: absent there, not null. */
  tedious?: 'no' | 'a bit' | 'yes' | null
  another?: 'yes' | 'no' | null
}
const NO_RATING: Rating = { hard: null, fun: null, how: null, note: '' }
export const NO_RATING_2: Rating = { ...NO_RATING, tedious: null, another: null }
export const isRated = (r: Rating): boolean =>
  r.hard !== null && r.fun !== null && r.how !== null && r.tedious !== null && r.another !== null

export interface Result {
  outcome: 'solved' | 'gave up'
  /** As on screen when the puzzle ended, so since the last reset. Undone moves count. */
  moves: number
  undos: number
  resets: number
  /** The same two, over the whole puzzle, including what was played before a reset. */
  movesAllAttempts: number
  undosAllAttempts: number
  activeSeconds: number
  /** Not in round 1: active seconds on the clock at every move, over all attempts, and
   * the first of them. A move is timed when the tile lands. Null = no move made. */
  secondsToFirstMove?: number | null
  moveSeconds?: number[]
}

export interface Entry extends Slot {
  group?: Group
  puzzle: Puzzle
  measures: Measures
  result: Result | null
  rating: Rating
}

/** Generate the puzzle for one slot (up to about half a second), or null. */
export function makeEntry(slot: Slot, wide = true): Entry | null {
  const puzzle = generatePuzzle(slot.tier, slot.source === 'search' ? 'search' : undefined, wide)
  if (!puzzle) return null
  const measures = measure(puzzle)
  return measures && { ...slot, puzzle, measures, result: null, rating: NO_RATING }
}

/** `trials` = careful-player runs; the default is what round 1 used. */
export function measure(puzzle: Pick<Puzzle, 'grid' | 'rack'>, trials?: number): Measures | null {
  const bag = [...puzzle.grid.flat().filter((t): t is Tile => t !== null), ...puzzle.rack]
  const goal = onePartition(bag)
  if (!goal) return null
  const rows = rowSets(puzzle.grid)
  const work = boardWork(rows, puzzle.rack.map(idxOf), goal)
  return {
    carefulPlayer: Math.round(carefulPlayerCost(bag, trials).mean * 10) / 10,
    startingRows: work.rows,
    splitRows: work.split,
    rowCombinations: work.combinations,
    localFlipRows: localFlipRows(rows, goal),
    solutions: partitionCount(bag, 100),
  }
}

/** The answer shown after "Give up": the sets as tiles, plus whether others exist. */
export function solutionOf(p: Puzzle): { sets: Tile[][]; only: boolean } {
  const bag = [...p.grid.flat().filter((t): t is Tile => t !== null), ...p.rack]
  const left = [...bag]
  const sets = (onePartition(bag) ?? []).map(s => s.map(i => left.splice(left.findIndex(t => idxOf(t) === i), 1)[0]))
  return { sets, only: partitionCount(bag, 2) === 1 }
}

// --------------------------------------------------------------- session ---

export type Phase =
  | 'playing'
  | 'rating' // over, but source, tier and par are still hidden
  | 'reveal'
  | 'done'

/** The puzzle being played now. */
export interface Attempt {
  play: SavedPlay
  activeMs: number
  resets: number
  /** Moves and undos made before earlier resets. */
  movesBefore: number
  undosBefore: number
  /** Not in round 1, see Result. */
  moveSeconds?: number[]
}

export interface Session {
  version: number
  /** Absent = round 1, whose saved sessions are older than this field. */
  round?: 2 | 3
  startedAt: string
  entries: Entry[]
  index: number
  phase: Phase
  attempt: Attempt
}

const freshAttempt = (p: Puzzle, round: Round): Attempt => ({
  play: { grid: p.grid, rack: p.rack, history: [], moves: 0, undos: 0 },
  activeMs: 0, resets: 0, movesBefore: 0, undosBefore: 0,
  ...(round !== 1 && { moveSeconds: [] }),
})

export const roundOf = (s: Session): Round => s.round ?? 1

export const newSession = (entries: Entry[], startedAt = new Date().toISOString(), round: Round = 1): Session => ({
  version: VERSION, ...(round !== 1 && { round }), startedAt, entries, index: 0, phase: 'playing',
  attempt: freshAttempt(entries[0].puzzle, round),
})

export const currentEntry = (s: Session): Entry => s.entries[s.index]

const withEntry = (s: Session, change: Partial<Entry>): Session =>
  ({ ...s, entries: s.entries.map((e, i) => (i === s.index ? { ...e, ...change } : e)) })

/** Is `moves` a move this session has not recorded yet? Then the clock is due first. */
export const isNewMove = (s: Session, moves: number): boolean => s.phase === 'playing' && moves > s.attempt.play.moves

/** Call with the clock up to date: from round 2 on a new move is stamped with it. */
export function recordPlay(s: Session, play: SavedPlay): Session {
  if (s.phase !== 'playing') return s
  const a = s.attempt
  const stamped = a.moveSeconds && isNewMove(s, play.moves) && { moveSeconds: [...a.moveSeconds, Math.round(a.activeMs / 100) / 10] }
  return { ...s, attempt: { ...a, play, ...stamped } }
}

export const addTime = (s: Session, ms: number): Session =>
  s.phase === 'playing' && ms > 0 ? { ...s, attempt: { ...s.attempt, activeMs: s.attempt.activeMs + ms } } : s

/** Count a reset and bank its moves. A reset with nothing to undo is not one. */
export function recordReset(s: Session): Session {
  const a = s.attempt
  if (s.phase !== 'playing' || a.play.moves === 0) return s
  const { grid, rack } = currentEntry(s).puzzle
  return {
    ...s,
    attempt: {
      ...a,
      play: { grid, rack, history: [], moves: 0, undos: 0 },
      resets: a.resets + 1,
      movesBefore: a.movesBefore + a.play.moves,
      undosBefore: a.undosBefore + a.play.undos,
    },
  }
}

export function finish(s: Session, outcome: Result['outcome']): Session {
  if (s.phase !== 'playing') return s
  const { play, activeMs, resets, movesBefore, undosBefore, moveSeconds } = s.attempt
  return {
    ...withEntry(s, {
      result: {
        outcome,
        moves: play.moves,
        undos: play.undos,
        resets,
        movesAllAttempts: movesBefore + play.moves,
        undosAllAttempts: undosBefore + play.undos,
        activeSeconds: Math.round(activeMs / 1000),
        ...(moveSeconds && { secondsToFirstMove: moveSeconds[0] ?? null, moveSeconds }),
      },
    }),
    phase: 'rating',
  }
}

export const rate = (s: Session, change: Partial<Rating>): Session =>
  s.phase === 'rating' ? withEntry(s, { rating: { ...currentEntry(s).rating, ...change } }) : s

export const reveal = (s: Session): Session =>
  s.phase === 'rating' && isRated(currentEntry(s).rating) ? { ...s, phase: 'reveal' } : s

export function next(s: Session): Session {
  if (s.phase !== 'reveal') return s
  if (s.index + 1 === s.entries.length) return { ...s, phase: 'done' }
  return { ...s, index: s.index + 1, phase: 'playing', attempt: freshAttempt(s.entries[s.index + 1].puzzle, roundOf(s)) }
}

// ---------------------------------------------------------------- timing ---

/** A visible tab reports every few seconds. A much longer silence means the
 * computer was asleep, which is a break like any other. */
export const TICK_MS = 5_000
const ASLEEP_MS = 60_000

/** Counts time only between two calls that both found the player looking. */
export class ActiveClock {
  private last: number | null = null
  /** Milliseconds to add since the previous call; `looking` = keep counting from now. */
  lap(now: number, looking: boolean): number {
    const ms = this.last === null ? 0 : now - this.last
    this.last = looking ? now : null
    return ms > 0 && ms < ASLEEP_MS ? ms : 0
  }
}

// ---------------------------------------------------------------- saving ---

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/** False if the browser refused (private mode, storage full). */
export function saveSession(s: Session, store: Store = localStorage): boolean {
  try { store.setItem(ROUNDS[roundOf(s)].key, JSON.stringify(s)); return true } catch { return false }
}

/** The saved session of a round, or null if there is none or it cannot be used. */
export function loadSession(round: Round, store: Store = localStorage): Session | null {
  try {
    const s = JSON.parse(store.getItem(ROUNDS[round].key) ?? 'null') as Session | null
    const usable = s?.version === VERSION && roundOf(s) === round && s.entries.length === ROUNDS[round].puzzles && !!s.entries[s.index]?.puzzle &&
      ['playing', 'rating', 'reveal', 'done'].includes(s.phase) &&
      Array.isArray(s.attempt.play.grid) && Array.isArray(s.attempt.play.rack) && Array.isArray(s.attempt.play.history)
    return usable ? s : null
  } catch { return null }
}

export function clearSession(round: Round, store: Store = localStorage): void {
  try { store.removeItem(ROUNDS[round].key) } catch { /* nothing to clear */ }
}

// --------------------------------------------------------------- backups ---

/** A session that was erased, or replaced by restoring another. */
export interface Backup { savedAt: string; session: Session }
const KEEP_BACKUPS = 5
export const backupKey = (round: Round): string => `${ROUNDS[round].key}_backups`
export const finishedCount = (s: Session): number => s.entries.filter(e => e.result).length

/** Newest first; [] if there are none or they cannot be read. */
export function loadBackups(round: Round, store: Store = localStorage): Backup[] {
  try {
    const bs = JSON.parse(store.getItem(backupKey(round)) ?? '[]') as Backup[]
    return Array.isArray(bs) ? bs.filter(b => b?.session?.version === VERSION && Array.isArray(b.session.entries)) : []
  } catch { return [] }
}

const isTouched = (s: Session): boolean => finishedCount(s) > 0 || s.phase !== 'playing' || s.attempt.play.moves + s.attempt.movesBefore > 0
const withBackup = (s: Session, bs: Backup[], savedAt: string): Backup[] => (isTouched(s) ? [{ savedAt, session: s }, ...bs] : bs)

/** Erase a session, after saving a backup of it. False = there was no room for the
 * backup, and then nothing is erased. */
export function eraseSession(s: Session, store: Store = localStorage, savedAt = new Date().toISOString()): boolean {
  const round = roundOf(s)
  try { store.setItem(backupKey(round), JSON.stringify(withBackup(s, loadBackups(round, store), savedAt).slice(0, KEEP_BACKUPS))) } catch { return false }
  clearSession(round, store)
  return true
}

/** Make backup number `i` the saved session again. The session it replaces takes its place
 * among the backups. Null = that did not fit, and nothing has changed. */
export function restoreBackup(round: Round, i: number, current: Session | null, store: Store = localStorage, savedAt = new Date().toISOString()): Session | null {
  const backups = loadBackups(round, store)
  const back = backups[i]?.session
  if (!back) return null
  const left = backups.filter((_, k) => k !== i)
  try {
    // Until the session itself is saved, the backup it came from stays.
    store.setItem(backupKey(round), JSON.stringify(current ? withBackup(current, backups, savedAt) : backups))
    if (!saveSession(back, store)) return null
    store.setItem(backupKey(round), JSON.stringify((current ? withBackup(current, left, savedAt) : left).slice(0, KEEP_BACKUPS)))
  } catch { return null }
  return back
}

// ------------------------------------------------------------- exporting ---

export const face = (t: Tile | null): string => (t ? `${t.n}${t.c}` : '.')

/** Finished puzzles only: the ones still to come would give their source away. */
export function exportResults(s: Session, exportedAt = new Date().toISOString()): string {
  const results = s.entries.flatMap((e, i) => e.result ? [{
    position: i + 1,
    ...(e.group && { group: e.group }),
    source: e.source,
    archetypeId: e.puzzle.archetypeId ?? null,
    tier: e.tier,
    par: e.puzzle.optimalMoves,
    ...e.result,
    ...e.rating,
    measures: e.measures,
    board: e.puzzle.grid.map(r => r.map(face).join(' ')),
    rack: e.puzzle.rack.map(face).join(' '),
  }] : [])
  return JSON.stringify({ playtest: roundOf(s), startedAt: s.startedAt, exportedAt, puzzles: s.entries.length, finished: results.length, results }, null, 2)
}

/** Copy, falling back to a hidden textarea: over plain http (a phone on the local
 * network) navigator.clipboard does not exist. False if both ways fail. */
export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true } catch { /* fall through */ }
  const el = document.createElement('textarea')
  el.value = text
  // index.css turns text selection off everywhere, which would copy nothing.
  el.style.cssText = 'position:fixed;top:0;left:0;opacity:0;user-select:text;-webkit-user-select:text'
  document.body.appendChild(el)
  try {
    el.select()
    el.setSelectionRange(0, text.length)
    return document.execCommand('copy')
  } catch { return false } finally { el.remove() }
}
