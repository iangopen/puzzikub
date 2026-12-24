import { useCallback, useEffect, useRef, useState } from 'react'
import { scaleToFit, wideBoardFits, type BoardScale } from '../lib/boardScale'
import {
  ActiveClock, addTime, currentEntry, eraseSession, finish, isNewMove, loadBackups, loadSession, makeEntry, newSession, next, ROUNDS,
  rate, recordPlay, recordReset, restoreBackup, reveal, saveSession, shuffledSlots, TICK_MS,
  type Entry, type Rating, type Result, type Round, type Session,
} from '../lib/playtest'
import { round2Entries } from '../lib/playtestRound2'
import { round3Entries } from '../lib/playtestRound3'
import type { usePlayState } from './usePlayState'

/**
 * The play-test (?playtest=1, 2 or 3) around the ordinary play state. All decisions are
 * in lib/playtest.ts; this only connects them to React, the timer and storage.
 * With `round` null it does nothing at all.
 */
export function usePlaytest(round: Round | null, play: ReturnType<typeof usePlayState>) {
  const { grid, rack, history, moves, undos, won, restore, reset: resetPlay } = play
  const on = round !== null
  const [session, setSession] = useState<Session | null>(null)
  /** Puzzles generated so far, while there is no session yet. */
  const [made, setMade] = useState(0)
  const [saved, setSaved] = useState(true)
  const [restarts, setRestarts] = useState(0)
  const [backups, setBackups] = useState(() => (round === null ? [] : loadBackups(round)))
  const [height, setHeight] = useState(() => window.innerHeight)
  /** Synchronous mirror of `session`: pagehide must save before React would render. */
  const live = useRef<Session | null>(null)
  const clock = useRef(new ActiveClock())

  const put = useCallback((s: Session) => {
    if (s === live.current) return
    live.current = s
    setSaved(saveSession(s))
    setSession(s)
  }, [])
  const update = useCallback((change: (s: Session) => Session) => {
    if (live.current) put(change(live.current))
  }, [put])
  /** Put a session's current puzzle on the table, exactly as it was left. */
  const show = useCallback((s: Session) => {
    put(s)
    restore(currentEntry(s).puzzle, s.attempt.play)
  }, [put, restore])

  // Resume the saved session, or take the stored puzzles of round 2 or 3, or generate a new set one puzzle per timeout so the
  // page can paint its progress in between.
  useEffect(() => {
    if (round === null) return
    const slots = shuffledSlots()
    const entries: Entry[] = []
    const step = (): void => {
      const old = entries.length === 0 ? loadSession(round) : null
      if (old) { show(old); return }
      if (round !== 1) { show(newSession(round === 2 ? round2Entries() : round3Entries(), undefined, round)); return }
      const e = makeEntry(slots[entries.length], wideBoardFits(window.innerWidth))
      if (e) entries.push(e)
      setMade(entries.length)
      if (entries.length === ROUNDS[round].puzzles) show(newSession(entries))
      else timer = window.setTimeout(step, 0)
    }
    let timer = window.setTimeout(step, 0)
    return () => window.clearTimeout(timer)
  }, [round, restarts, show])

  useEffect(() => {
    if (round === null || round === 1) return
    const measure = (): void => setHeight(window.innerHeight)
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [round])

  const end = useCallback((outcome: Result['outcome']) => {
    const ms = clock.current.lap(Date.now(), false)
    update(s => finish(addTime(s, ms), outcome))
  }, [update])

  // Every move, undo and reset ends up here.
  useEffect(() => {
    if (!on || grid.length === 0) return
    if (live.current && isNewMove(live.current, moves)) {
      const ms = clock.current.lap(Date.now(), !document.hidden)
      update(s => addTime(s, ms))
    }
    update(s => recordPlay(s, { grid, rack, history, moves, undos }))
    if (won) end('solved')
  }, [on, grid, rack, history, moves, undos, won, update, end])

  const playing = session?.phase === 'playing'
  const index = session?.index
  useEffect(() => {
    if (!playing) return
    const lap = (looking: boolean): void => {
      const ms = clock.current.lap(Date.now(), looking)
      update(s => addTime(s, ms))
    }
    const tick = (): void => lap(!document.hidden)
    const stop = (): void => lap(false)
    tick()
    const timer = window.setInterval(tick, TICK_MS)
    document.addEventListener('visibilitychange', tick)
    window.addEventListener('pagehide', stop)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
      window.removeEventListener('pagehide', stop)
      stop()
    }
  }, [playing, index, update])

  return {
    on, round, session, made, saved, playing, backups,
    /** The board stays up while a puzzle is rated, but only moves while it is played. */
    boardVisible: session !== null && session.phase !== 'done',
    giveUp: () => end('gave up'),
    /** Round 2 has boards of up to 14 rows. All puzzles of a round are shown at one scale,
     * chosen for the tallest, so that tile size does not differ between the groups. */
    scale: (setting: BoardScale): BoardScale =>
      round !== 1 && session ? scaleToFit(Math.max(...session.entries.map(e => e.puzzle.grid.length)), height, setting) : setting,
    reset: () => { update(recordReset); resetPlay() },
    rate: (change: Partial<Rating>) => update(s => rate(s, change)),
    reveal: () => update(reveal),
    next: () => { if (live.current) show(next(live.current)) },
    /** False = there was no room to save a backup first, so nothing was erased. */
    startOver: (): boolean => {
      if (round === null || !live.current || !eraseSession(live.current)) return false
      live.current = null
      setBackups(loadBackups(round))
      setSession(null)
      setMade(0)
      setRestarts(r => r + 1)
      return true
    },
    /** Swap the session for backup number `i`. False = no room, and nothing changed. */
    restoreBackup: (i: number): boolean => {
      const back = round !== null && restoreBackup(round, i, live.current)
      if (!back) return false
      setBackups(loadBackups(round))
      show(back)
      return true
    },
  }
}

export type Playtest = ReturnType<typeof usePlaytest>
