import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ActiveClock, addTime, clearSession, currentEntry, finish, loadSession, makeEntry, newSession, next, PUZZLES,
  rate, recordPlay, recordReset, reveal, saveSession, shuffledSlots, TICK_MS,
  type Entry, type Rating, type Result, type Session,
} from '../lib/playtest'
import type { usePlayState } from './usePlayState'

/**
 * The play-test (?playtest=1) around the ordinary play state. All decisions are
 * in lib/playtest.ts; this only connects them to React, the timer and storage.
 * With `on` false it does nothing at all.
 */
export function usePlaytest(on: boolean, play: ReturnType<typeof usePlayState>) {
  const { grid, rack, history, moves, undos, won, restore, reset: resetPlay } = play
  const [session, setSession] = useState<Session | null>(null)
  /** Puzzles generated so far, while there is no session yet. */
  const [made, setMade] = useState(0)
  const [saved, setSaved] = useState(true)
  const [round, setRound] = useState(0)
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

  // Resume the saved session, or generate a new set one puzzle per timeout so the
  // page can paint its progress in between.
  useEffect(() => {
    if (!on) return
    const slots = shuffledSlots()
    const entries: Entry[] = []
    const step = (): void => {
      const old = entries.length === 0 ? loadSession() : null
      if (old) { show(old); return }
      const e = makeEntry(slots[entries.length])
      if (e) entries.push(e)
      setMade(entries.length)
      if (entries.length === PUZZLES) show(newSession(entries))
      else timer = window.setTimeout(step, 0)
    }
    let timer = window.setTimeout(step, 0)
    return () => window.clearTimeout(timer)
  }, [on, round, show])

  const end = useCallback((outcome: Result['outcome']) => {
    const ms = clock.current.lap(Date.now(), false)
    update(s => finish(addTime(s, ms), outcome))
  }, [update])

  // Every move, undo and reset ends up here.
  useEffect(() => {
    if (!on || grid.length === 0) return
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
    on, session, made, saved, playing,
    /** The board stays up while a puzzle is rated, but only moves while it is played. */
    boardVisible: session !== null && session.phase !== 'done',
    giveUp: () => end('gave up'),
    reset: () => { update(recordReset); resetPlay() },
    rate: (change: Partial<Rating>) => update(s => rate(s, change)),
    reveal: () => update(reveal),
    next: () => { if (live.current) show(next(live.current)) },
    startOver: () => {
      clearSession()
      live.current = null
      setSession(null)
      setMade(0)
      setRound(r => r + 1)
    },
  }
}

export type Playtest = ReturnType<typeof usePlaytest>
