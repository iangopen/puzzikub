/**
 * playtest.verify.ts — run: `npx tsx src/lib/playtest.verify.ts`
 * The play-test's logic, all three rounds: which puzzles, saving, timing, export, and the
 * localFlipRows measure. Prints nothing about the stored round 2 and 3 boards, since the
 * person reading this may be about to play them. The screen itself is checked by scripts/verify-playtest.mjs.
 */
import { deepStrictEqual } from 'node:assert'
import { makeTile, type Tile } from '../types'
import { idxOf, localFlipRows } from './difficultyProxy'
import {
  ActiveClock, addTime, backupKey, clearSession, currentEntry, eraseSession, finishedCount, loadBackups, restoreBackup, exportResults, face, finish, isNewMove, loadSession, makeEntry, measure, newSession, next,
  playtestRound, rate, recordPlay, recordReset, reveal, ROUNDS, roundOf, saveSession, shuffledSlots, solutionOf, TICK_MS, type Entry, type Session,
} from './playtest'
import { GROUPS, inOrder, problems, round2Entries, SHORTER, STORED, toEntry, type Stored } from './playtestRound2'
import { BANK, toPuzzle } from './bank'
import { round3Problems } from './bankRules'
import { shapeSig } from './difficultyProxy'
import { alternate, ROUND3, round3Entries, round3Shapes } from './playtestRound3'
import { buildSearchPuzzle } from './searchGenerator'
import { shortestRoute } from './generator'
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
  check('the flag is ?playtest=1, 2 or 3 and nothing else', playtestRound('?playtest=1') === 1 && playtestRound('?a=b&playtest=2') === 2 && playtestRound('?playtest=3') === 3 && ['', '?playtest=0', '?playtest', '?playtest=4', '?playtest=12'].every(q => playtestRound(q) === null))
}

console.log('\n=== 2. saving and restoring ===')
const memory = (): Storage & { data: Map<string, string> } => {
  const data = new Map<string, string>()
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v) }, removeItem: (k: string) => { data.delete(k) } } as Storage & { data: Map<string, string> }
}
const roundTrip = (s: Session): boolean => { const m = memory(); return saveSession(s, m) && same(loadSession(roundOf(s), m), s) }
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
  const back = loadSession(1, m)!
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
    check(`${what} in storage: starts fresh instead of crashing`, loadSession(1, bad) === null)
  }
  const full = { ...memory(), setItem: () => { throw new Error('QuotaExceededError') }, getItem: () => { throw new Error('SecurityError') } } as Storage
  check('storage that throws is reported, not thrown', saveSession(s, full) === false && loadSession(1, full) === null)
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

console.log('\n=== 6. round 2: the stored puzzles ===')
{
  check('ten puzzles, 3 baseline / 3 big / 2 top score / 2 big rack', tally(STORED.map(p => p.group)) === tally(Object.entries(GROUPS).flatMap(([g, { count }]) => new Array<string>(count).fill(g))) && [3, 3, 2, 2].join() === Object.values(GROUPS).map(g => g.count).join(), tally(STORED.map(p => p.group)))
  // One solution, the trick fails, no free rack tile, enough split rows, par by replay, right size.
  const found = STORED.map(problems)
  const bad = found.flatMap((ws, i) => ws.filter(w => w !== SHORTER).map(why => `${i + 1} (${STORED[i].group}): ${why}`))
  // Their par is from before sets could touch; see SHORTER.
  const shorter = STORED.filter((_, i) => found[i].includes(SHORTER))
  const offBy = shorter.map(p => p.par - shortestRoute(toEntry(p, 0).puzzle)!.length)
  check('touching sets shorten at most three of the stored puzzles, by one move', shorter.length <= 3 && offBy.every(d => d === 1), `${shorter.length}: ${offBy.join(' ')}`)
  check('every stored puzzle passes every generation check', STORED.length === 10 && bad.length === 0, bad.join('; ') || '10 of 10')
  check('no puzzle is stored twice', new Set(STORED.map(p => p.board.join())).size === 10)

  // Broken copies of a fresh TEST puzzle, never of a stored one.
  const { count, ...params } = GROUPS.baseline
  const t = buildSearchPuzzle(params)!
  const good: Stored = { group: 'baseline', par: shortestRoute(t)!.length, measures: measure(t)!, board: t.grid.map(r => r.map(face).join(' ')), rack: t.rack.map(face).join(' ') }
  check(`a fresh test puzzle passes (${count} like it are stored)`, problems(good).length === 0, problems(good).join('; '))
  const refused = (what: string, p: Stored, why: string): void => check(`refused: ${what}`, problems(p).some(x => x.includes(why)), problems(p).join('; '))
  refused('par one too low', { ...good, par: good.par - 1 }, 'par is not reached')
  refused('par one too high', { ...good, par: good.par + 1 }, SHORTER)
  const first = good.board[0].split(' ')
  refused('two tiles of a row pulled apart', { ...good, board: [[...first.slice(1, 2), '.', ...first.slice(2)].join(' '), ...good.board.slice(1)] }, 'starting board is not valid')
  refused('a baseline puzzle filed as big', { ...good, group: 'big' }, 'not the size')
  // Most often what is left has no solution; if it has one, the size is wrong.
  refused('a rack tile missing', { ...good, rack: good.rack.split(' ').slice(1).join(' ') }, '')
  refused('rows that can stay, and a free rack tile', {
    ...good, board: ['. 1r 2r 3r . . .', '. 5b 6b 7b . . .', '. 9a 10a 11a . . .', '. . . . . . .'], rack: '4r 8b 12a 13a',
  }, 'a rack tile finishes a standing row')
}

console.log('\n=== 7. round 2: order, storage, timing, export ===')
{
  const orders = Array.from({ length: 500 }, () => round2Entries())
  const at = (es: Entry[]): number[] => es.flatMap((e, i) => (e.group === 'baseline' ? [i] : []))
  check('baselines sit in 1-3, 4-7 and 8-10, in every one of 500 orders', orders.every(es => { const [a, b, c, ...more] = at(es); return more.length === 0 && a <= 2 && b >= 3 && b <= 6 && c >= 7 }))
  check('and reach every position there', new Set(orders.flatMap(at)).size === 10)
  check('all ten puzzles are in every order, the others shuffled', orders.every(es => new Set(es.map(e => e.puzzle.id)).size === 10) && new Set(orders.map(es => es.map(e => e.puzzle.id).join())).size > 450)
  check('any baseline can come first', new Set(Array.from({ length: 200 }, () => inOrder(STORED.map((s, i) => toEntry(s, i))).find(e => e.group === 'baseline')!.puzzle.id)).size === 3)

  // Two rounds side by side in one browser.
  const store = memory()
  const one = addTime(oneMove(newSession(entries)), 4_000)
  let two = newSession(round2Entries(), undefined, 2)
  saveSession(one, store)
  saveSession(two, store)
  check('the rounds are saved under different keys', store.data.size === 2 && ROUNDS[1].key !== ROUNDS[2].key && store.data.has('puzzikub_playtest') && store.data.has('puzzikub_playtest2'))
  check('each comes back as it was', same(loadSession(1, store), one) && same(loadSession(2, store), two))
  clearSession(2, store)
  check('clearing round 2 leaves round 1 alone', loadSession(2, store) === null && same(loadSession(1, store), one))
  store.data.set(ROUNDS[2].key, JSON.stringify(one))
  check('a round 1 session is not taken for round 2', loadSession(2, store) === null)
  check('round 1 sessions have none of the new fields', !('round' in one) && !('moveSeconds' in one.attempt) && one.entries.every(e => !('group' in e) && !('tedious' in e.rating)))
  const keys = (s: Session): string[] => Object.keys(JSON.parse(exportResults(s)).results[0])
  const oneDone = finish(one, 'solved')
  check('the round 1 export is unchanged', JSON.parse(exportResults(oneDone)).playtest === 1 && same(keys(oneDone), ['position', 'source', 'archetypeId', 'tier', 'par', 'outcome', 'moves', 'undos', 'resets', 'movesAllAttempts', 'undosAllAttempts', 'activeSeconds', 'hard', 'fun', 'how', 'note', 'measures', 'board', 'rack']))

  // Think 12.3 s, move, move 0.8 s later, undo, reset, think 5 s, move.
  two = addTime(two, 12_340)
  const st = oneMove(two).attempt.play
  check('a new move is noticed once', isNewMove(two, 1) && !isNewMove(recordPlay(two, st), 1))
  two = oneMove(two)
  two = recordPlay(two, two.attempt.play) // React may report the same state twice
  two = oneMove(addTime(two, 800))
  const undone = playReducer(playReducer(INITIAL_PLAY_STATE, { type: 'RESTORE', saved: two.attempt.play }), { type: 'UNDO' })
  two = recordPlay(addTime(two, 2_000), { grid: undone.grid, rack: undone.rack, history: undone.history, moves: undone.moves, undos: undone.undos })
  check('mid-puzzle: identical after save and restore', roundTrip(two))
  two = oneMove(addTime(recordReset(two), 5_000))
  two = finish(addTime(two, 1_000), 'solved')
  const r = currentEntry(two).result!
  check('every move is timed once, on the active clock, across a reset; undo and reset are not moves', same(r.moveSeconds, [12.3, 13.1, 20.1]) && r.movesAllAttempts === 3 && r.activeSeconds === 21, JSON.stringify(r.moveSeconds))
  check('seconds before the first move', r.secondsToFirstMove === 12.3)
  const answers = { hard: 3, fun: 4, how: 'worked it out' } as const
  check('round 2 also needs both new answers', reveal(rate(two, answers)).phase === 'rating' && reveal(rate(two, { ...answers, tedious: 'a bit' })).phase === 'rating')
  two = reveal(rate(two, { ...answers, tedious: 'a bit', another: 'yes' }))
  const out = JSON.parse(exportResults(two))
  check('the export has round, group, timing and the new answers', two.phase === 'reveal' && out.playtest === 2 && out.puzzles === 10 && out.results[0].group === two.entries[0].group &&
    out.results[0].secondsToFirstMove === 12.3 && out.results[0].moveSeconds.length === 3 && out.results[0].tedious === 'a bit' && out.results[0].another === 'yes')
  two = finish(next(two), 'gave up')
  check('giving up without a move: no first move', currentEntry(two).result!.secondsToFirstMove === null && same(currentEntry(two).result!.moveSeconds, []))
}

console.log('\n=== 8. round 3 ===')
{
  check('six puzzles, three of each grade group', tally(ROUND3.map(p => p.group)) === 'grade 2 3, grade 3 or 4 3', tally(ROUND3.map(p => p.group)))
  const bad = ROUND3.flatMap((p, i) => round3Problems(p).map(why => `${i + 1}: ${why}`))
  check('every one passes the bank rules, and its group fits its grade', ROUND3.length === 6 && bad.length === 0, bad.join('; ') || '6 of 6')
  check('the wide board', ROUND3.length === 6 && ROUND3.every(p => p.board.every(r => r.split(' ').length === 12)))
  const inBank = new Set(BANK.extreme.puzzles.map(s => { const q = toPuzzle(s, 'extreme', false); return shapeSig(q.grid, q.rack) }))
  check('none is in the bank, in any form', inBank.size > 0 && round3Shapes().length === 6 && round3Shapes().every(x => !inBank.has(x)), `${inBank.size} extreme shapes`)
  if (ROUND3.length) {
    const other = ROUND3[0].group === 'grade 2' ? 'grade 3 or 4' as const : 'grade 2' as const
    check('refused: a puzzle filed under the other grade', round3Problems({ ...ROUND3[0], group: other }).length > 0)
  }
  const orders = Array.from({ length: 300 }, () => round3Entries())
  check('the groups alternate in every one of 300 orders', orders.every(es => es.length === 6 && es.every((e, i) => i === 0 || e.group !== es[i - 1].group)))
  const first = orders.filter(es => es[0]?.group === 'grade 2').length
  check('either group can come first', first > 90 && first < 210, `${first} of 300 start with grade 2`)
  check('and any puzzle within its group', new Set(orders.map(es => es.map(e => e.puzzle.id).join())).size > 55, 'of 72 possible orders')
  check('alternate keeps every item', alternate<number | string>([1, 2, 3], ['a', 'b', 'c']).length === 6)
  const s3 = newSession(round3Entries(), undefined, 3)
  check('it is timed and rated like round 2', roundOf(s3) === 3 && same(s3.attempt.moveSeconds, []) && s3.entries.every(e => e.rating.tedious === null && e.rating.another === null) && roundTrip(s3))
  const out = JSON.parse(exportResults(finish(s3, 'gave up')))
  check('the export has round, group and grade', out.playtest === 3 && out.puzzles === 6 && out.results[0].group === s3.entries[0].group && out.results[0].measures.grade >= 2 && out.results[0].measures.gradeSteps.length === 6)
}

console.log('\n=== 9. backups ===')
{
  const store = memory()
  const played = (n: number, startedAt: string): Session => {
    let s = newSession(round2Entries(), startedAt, 2)
    for (let i = 0; i < n; i++) s = next(reveal(rate(finish(s, 'solved'), { hard: 4, fun: 5, how: 'worked it out', tedious: 'no', another: 'yes' })))
    return s
  }
  const eight = addTime(oneMove(played(8, 'eight')), 7_000)
  saveSession(eight, store)
  check('erasing keeps a dated backup and clears the session', eraseSession(eight, store, '2026-12-23T10:00:00.000Z') && loadSession(2, store) === null && same(loadBackups(2, store), [{ savedAt: '2026-12-23T10:00:00.000Z', session: eight }]))
  check('finished puzzles are counted', finishedCount(eight) === 8 && finishedCount(played(0, 'x')) === 0)
  const fresh = played(0, 'fresh')
  saveSession(fresh, store)
  check('a session nobody touched is not worth a backup', eraseSession(fresh, store) && loadBackups(2, store).length === 1 && loadSession(2, store) === null)
  const one = played(1, 'one')
  saveSession(one, store)
  const back = restoreBackup(2, 0, one, store, '2026-12-23T11:00:00.000Z')
  check('restoring gives back exactly what was erased', same(back, eight) && same(loadSession(2, store), eight))
  check('and what it replaced becomes a backup', same(loadBackups(2, store).map(b => b.session), [one]))
  for (let i = 0; i < 7; i++) eraseSession(played(2, `s${i}`), store, `2026-12-23T12:0${i}:00.000Z`)
  check('the last five are kept, newest first', loadBackups(2, store).map(b => b.session.startedAt).join() === 's6,s5,s4,s3,s2')
  const only = memory()
  saveSession(played(3, 'r2'), only)
  eraseSession({ ...newSession(entries), phase: 'rating' }, only)
  check('rounds have separate backups', loadBackups(1, only).length === 1 && loadBackups(2, only).length === 0 && finishedCount(loadSession(2, only)!) === 3 && backupKey(1) !== backupKey(2))
  const full = memory()
  saveSession(eight, full)
  const set = full.setItem
  full.setItem = () => { throw new Error('QuotaExceededError') }
  check('no room for the backup: nothing is erased', eraseSession(eight, full) === false && same(loadSession(2, full), eight))
  full.setItem = set
  eraseSession(eight, full)
  saveSession(one, full)
  full.setItem = () => { throw new Error('QuotaExceededError') }
  check('no room while restoring: session and backup both stay', restoreBackup(2, 0, one, full) === null && same(loadSession(2, full), one) && same(loadBackups(2, full)[0].session, eight))
  const broken = memory()
  broken.data.set(backupKey(2), '{oops')
  check('unreadable backups do not crash', loadBackups(2, broken).length === 0)
}

console.log(`\n=== SELF-CHECKS: ${passed} passed, ${failed} failed ===`)
