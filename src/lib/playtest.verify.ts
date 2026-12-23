/**
 * playtest.verify.ts — run: `npx tsx src/lib/playtest.verify.ts`
 * The play-test's logic: which puzzles, saving, timing, export, and the
 * localFlipRows measure. The screen itself is checked by scripts/verify-playtest.mjs.
 */
import { deepStrictEqual } from 'node:assert'
import { makeTile, type Tile } from '../types'
import { idxOf, localFlipRows } from './difficultyProxy'
import {
  ActiveClock, addTime, currentEntry, exportResults, finish, isPlaytestUrl, loadSession, makeEntry, newSession, next,
  rate, recordPlay, recordReset, reveal, saveSession, shuffledSlots, solutionOf, TICK_MS, type Entry, type Session,
} from './playtest'
import { INITIAL_PLAY_STATE, playReducer } from './playReducer'
import { isValidGroup, isValidRun } from './validator'

let passed = 0
let failed = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) passed++
  else failed++
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `  (${detail})` : ''}`)
}
const same = (a: unknown, b: unknown): boolean => { try { deepStrictEqual(a, b); return true } catch { return false } }
const tally = (xs: string[]): string => Object.entries(xs.reduce<Record<string, number>>((m, x) => ({ ...m, [x]: (m[x] ?? 0) + 1 }), {})).sort().map(e => e.join(' ')).join(', ')

console.log('=== 1. which puzzles ===')
{
  const want = 'search extreme 4, search hard 4, shipped extreme 4'
  const orders = Array.from({ length: 200 }, shuffledSlots)
  check('every set of slots is 4 / 4 / 4', orders.every(o => tally(o.map(s => `${s.source} ${s.tier}`)) === want), want)
  check('the order is shuffled', new Set(orders.map(o => o.map(s => s.source + s.tier).join())).size > 150)
}
const entries = shuffledSlots().map(s => makeEntry(s)).filter((e): e is Entry => e !== null)
{
  check('all 12 real puzzles were generated', entries.length === 12)
  check('split of the generated set', tally(entries.map(e => `${e.source} ${e.tier}`)) === 'search extreme 4, search hard 4, shipped extreme 4', tally(entries.map(e => `${e.source} ${e.tier} ${e.puzzle.archetypeId}`)))
  check('source matches the generator that built it, tier matches the puzzle', entries.every(e => (e.puzzle.archetypeId === 'search') === (e.source === 'search') && e.puzzle.diff === e.tier))
  check('search puzzles carry their guarantees in the measures', entries.filter(e => e.source === 'search').every(e => e.measures.solutions === 1 && e.measures.splitRows >= (e.tier === 'hard' ? 4 : 5)))
  const ids = (ts: Tile[]): string => ts.map(t => t.id).sort().join()
  check('the solution uses every tile exactly once, in valid sets', entries.every(e => {
    const { sets } = solutionOf(e.puzzle)
    return ids(sets.flat()) === ids([...e.puzzle.grid.flat().filter((t): t is Tile => !!t), ...e.puzzle.rack]) && sets.every(s => isValidRun(s) || isValidGroup(s))
  }))
  check('the flag is ?playtest=1 and nothing else', isPlaytestUrl('?playtest=1') && isPlaytestUrl('?a=b&playtest=1') && !isPlaytestUrl('') && !isPlaytestUrl('?playtest=0') && !isPlaytestUrl('?playtest'))
}

console.log('\n=== 2. saving and restoring ===')
const memory = (): Storage & { data: Map<string, string> } => {
  const data = new Map<string, string>()
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v) }, removeItem: (k: string) => { data.delete(k) } } as Storage & { data: Map<string, string> }
}
const roundTrip = (s: Session): boolean => { const m = memory(); return saveSession(s, m) && same(loadSession(m), s) }
/** Drop the first rack tile on the first empty cell, through the app's reducer. */
function oneMove(s: Session): Session {
  const row = s.attempt.play.grid.findIndex(r => r.includes(null))
  const target = { to: 'grid' as const, row, col: s.attempt.play.grid[row].indexOf(null) }
  const st = playReducer(playReducer(INITIAL_PLAY_STATE, { type: 'RESTORE', saved: s.attempt.play }), { type: 'DROP', src: { from: 'rack', rackIdx: 0 }, target })
  return recordPlay(s, { grid: st.grid, rack: st.rack, history: st.history, moves: st.moves, undos: st.undos })
}
{
  let s = newSession(entries)
  check('fresh session: identical after save and restore', roundTrip(s))
  s = addTime(oneMove(oneMove(s)), 12_345)
  check('mid-puzzle, with moves, history and time: identical', roundTrip(s) && s.attempt.play.moves === 2 && s.attempt.play.history.length === 2 && s.attempt.activeMs === 12_345)
  const m = memory()
  saveSession(s, m)
  const back = loadSession(m)!
  const undone = playReducer(playReducer(INITIAL_PLAY_STATE, { type: 'RESTORE', saved: back.attempt.play }), { type: 'UNDO' })
  check('undo still works on a restored puzzle', same(undone.grid, s.attempt.play.history[1].grid) && undone.moves === 2 && undone.undos === 1)
  s = finish(s, 'gave up')
  check('while rating, with half the answers: identical', roundTrip(rate(s, { hard: 4, note: 'ünï "quoted"\n' })))
  s = reveal(rate(s, { hard: 4, fun: 2, how: 'trial and error' }))
  check('after rating: identical', s.phase === 'reveal' && roundTrip(s))
  s = next(s)
  check('next puzzle: identical, index 1, clean attempt', s.index === 1 && s.attempt.activeMs === 0 && s.attempt.play.moves === 0 && roundTrip(s))
  for (const [what, blob] of [['nothing', null], ['broken JSON', '{"version":1,'], ['an older version', JSON.stringify({ ...s, version: 0 })], ['a truncated session', JSON.stringify({ ...s, entries: s.entries.slice(0, 3) })]] as const) {
    const bad = memory()
    if (blob !== null) for (const k of m.data.keys()) bad.data.set(k, blob)
    check(`${what} in storage: starts fresh instead of crashing`, loadSession(bad) === null)
  }
  const full = { ...memory(), setItem: () => { throw new Error('QuotaExceededError') }, getItem: () => { throw new Error('SecurityError') } } as Storage
  check('storage that throws is reported, not thrown', saveSession(s, full) === false && loadSession(full) === null)
}

console.log('\n=== 3. active time ===')
{
  const c = new ActiveClock()
  let s = newSession(entries)
  let now = 1_000_000
  const lap = (ms: number, looking: boolean): void => { now += ms; s = addTime(s, c.lap(now, looking)) }
  lap(0, true) // puzzle appears
  lap(TICK_MS, true)
  lap(3_000, false) // tab hidden 8 s in
  check('8 s before the tab is hidden are counted', s.attempt.activeMs === 8_000, `${s.attempt.activeMs} ms`)
  for (let i = 0; i < 10; i++) lap(TICK_MS, false) // timers may still fire while hidden
  lap(3_600_000, true) // back an hour later
  check('more than an hour hidden adds nothing', s.attempt.activeMs === 8_000, `${s.attempt.activeMs} ms`)
  lap(2_000, true)
  check('counting continues after coming back', s.attempt.activeMs === 10_000, `${s.attempt.activeMs} ms`)
  lap(1_800_000, true)
  check('a laptop asleep for half an hour with the tab open adds nothing', s.attempt.activeMs === 10_000)
  s = finish(s, 'solved')
  s = addTime(s, 9_000)
  check('time stops when the puzzle ends', currentEntry(s).result!.activeSeconds === 10)
}

console.log('\n=== 4. counting and export ===')
{
  let s = newSession(entries, '2026-12-23T00:00:00.000Z')
  check('a reset with nothing to undo is not counted', recordReset(s) === s)
  s = oneMove(recordReset(oneMove(oneMove(s))))
  s = finish(addTime(s, 61_400), 'solved')
  const r = currentEntry(s).result!
  check('moves since the reset, resets, and moves over all attempts', r.moves === 1 && r.resets === 1 && r.movesAllAttempts === 3 && r.activeSeconds === 61, JSON.stringify(r))
  check('no reveal before all three answers', reveal(rate(s, { hard: 1, fun: 1 })).phase === 'rating' && next(s) === s)
  s = next(reveal(rate(s, { hard: 3, fun: 5, how: 'worked it out', note: 'ok' })))
  const out = JSON.parse(exportResults(s))
  check('the export holds finished puzzles only', out.finished === 1 && out.results.length === 1 && out.puzzles === 12)
  const e = entries[0]
  const o = out.results[0]
  const cell = (t: Tile | null): string => (t ? `${t.n}${t.c}` : '.')
  check('board, rack, par, source, tier and answers are the real ones',
    same(o.board.map((x: string) => x.split(' ')), e.puzzle.grid.map(row => row.map(cell))) && o.rack === e.puzzle.rack.map(cell).join(' ') &&
    o.par === e.puzzle.optimalMoves && o.source === e.source && o.tier === e.tier && o.archetypeId === e.puzzle.archetypeId &&
    o.hard === 3 && o.fun === 5 && o.how === 'worked it out' && o.note === 'ok' && same(o.measures, e.measures))
  for (let i = 1; i < 12; i++) s = next(reveal(rate(finish(s, 'gave up'), { hard: 1, fun: 1, how: 'trial and error' })))
  check('after the twelfth puzzle the test is done, with 12 results', s.phase === 'done' && JSON.parse(exportResults(s)).finished === 12 && roundTrip(s))
}

console.log('\n=== 5. localFlipRows on hand-made puzzles ===')
{
  const sets = (xs: string[]): number[][] => xs.map(x => x.split(' ').map(t => idxOf(makeTile(parseInt(t), t.slice(-1) as Tile['c']))).sort((a, b) => a - b))
  const cases: [string, string[], string[], number][] = [
    ['3x3 flip: three runs that become three groups', ['5r 6r 7r', '5b 6b 7b', '5a 6a 7a', '1k 2k 3k'], ['5r 5b 5a 5k', '6r 6b 6a', '7r 7b 7a', '1k 2k 3k'], 3],
    ['the other way round: three groups that become three runs', ['5r 5b 5a', '6r 6b 6a', '7r 7b 7a'], ['5r 6r 7r 8r', '5b 6b 7b', '5a 6a 7a'], 3],
    ['four colours, one of the runs longer than the block', ['4r 5r 6r 7r', '5b 6b 7b', '5a 6a 7a', '5k 6k 7k'], ['4r 4b 4a', '5r 5b 5a 5k', '6r 6b 6a 6k', '7r 7b 7a 7k'], 4],
    ['no flip: all three rows split, but no block turns over', ['5r 6r 7r', '5b 6b 7b', '7a 8a 9a'], ['4r 5r 6r', '4b 5b 6b', '7r 7b 7a', '8a 9a 10a'], 0],
    ['no flip: only two colours turn over', ['5r 6r 7r', '5b 6b 7b'], ['5r 5b 5a', '6r 6b 6a', '7r 7b 7k'], 0],
    ['no flip: the runs stay as they are', ['5r 6r 7r', '5b 6b 7b', '5a 6a 7a'], ['5r 6r 7r 8r', '5b 6b 7b', '5a 6a 7a'], 0],
  ]
  for (const [what, rows, goal, want] of cases) {
    const got = localFlipRows(sets(rows), sets(goal))
    check(`${what}: ${want}`, got === want, `got ${got}`)
  }
}

console.log(`\n=== SELF-CHECKS: ${passed} passed, ${failed} failed ===`)
