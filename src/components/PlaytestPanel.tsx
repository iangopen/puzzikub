import { useContext, useEffect, useState, type CSSProperties } from 'react'
import type { Playtest } from '../hooks/usePlaytest'
import { copyText, currentEntry, exportResults, isRated, PUZZLES, solutionOf, type Entry, type HowSolved } from '../lib/playtest'
import { TileStyleContext } from '../lib/themes'
import { HoverBtn } from './HoverBtn'
import { TileFace } from './TileFace'

const HOW: { value: HowSolved; label: string }[] = [
  { value: 'worked it out', label: 'Worked it out' },
  { value: 'trial and error', label: 'Mostly trial and error' },
  { value: 'spotted a pattern', label: 'Spotted a pattern right away' },
]
const FIVE = [1, 2, 3, 4, 5].map(n => ({ value: n, label: String(n) }))

const small: CSSProperties = { fontSize: 13, color: 'var(--text-secondary)' }
const text: CSSProperties = { fontSize: 14, color: 'var(--text-primary)' }
const card: CSSProperties = { background: 'var(--surface)', border: '0.5px solid var(--border)', borderRadius: 12, padding: 16, margin: '0 0 16px' }
const cell: CSSProperties = { padding: '4px 10px 4px 0', textAlign: 'left', whiteSpace: 'nowrap' }

const sourceName = (e: Entry): string => (e.source === 'search' ? 'Search generator' : 'Normal mix')
const clock = (s: number): string => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
const outcome = (e: Entry): string => (e.result?.outcome === 'solved' ? 'solved' : 'gave up')

function Pills<T extends string | number>({ question, hint, options, value, onPick }: {
  question: string
  hint?: string
  options: { value: T; label: string }[]
  value: T | null
  onPick: (v: T) => void
}) {
  return (
    <div role="group" aria-label={question} style={{ margin: '0 0 14px' }}>
      <div style={{ ...text, marginBottom: 6 }}>{question} {hint && <span style={small}>{hint}</span>}</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {options.map(o => {
          const on = o.value === value
          return (
            <button
              key={o.value}
              aria-pressed={on}
              onClick={() => onPick(o.value)}
              style={{
                padding: '7px 15px',
                borderRadius: 20,
                border: on ? '0.5px solid #85B7EB' : '0.5px solid var(--border)',
                background: on ? '#E8F1FB' : 'var(--bg)',
                color: on ? '#185FA5' : 'var(--text-secondary)',
                fontWeight: on ? 600 : 400,
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              {o.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}

function MainBtn({ onClick, disabled = false, children }: { onClick: () => void; disabled?: boolean; children: string }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{
        padding: '8px 20px', borderRadius: 20, border: '0.5px solid #85B7EB', background: '#E8F1FB', color: '#185FA5',
        fontSize: 14, fontWeight: 600, cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.45 : 1,
      }}
    >
      {children}
    </button>
  )
}

/** A button that only acts on a second click within four seconds. */
export function ConfirmBtn({ label, confirm, onConfirm }: { label: string; confirm: string; onConfirm: () => void }) {
  const [asking, setAsking] = useState(false)
  useEffect(() => {
    if (!asking) return
    const t = window.setTimeout(() => setAsking(false), 4000)
    return () => window.clearTimeout(t)
  }, [asking])
  return (
    <HoverBtn onClick={() => { setAsking(!asking); if (asking) onConfirm() }}>{asking ? confirm : label}</HoverBtn>
  )
}

function Solution({ entry }: { entry: Entry }) {
  const tileStyle = useContext(TileStyleContext)
  const [{ sets, only }] = useState(() => solutionOf(entry.puzzle))
  return (
    <div style={{ margin: '0 0 16px' }}>
      <div style={{ ...text, marginBottom: 8 }}>{only ? 'The solution:' : 'One solution (there are others):'}</div>
      <div data-solution="" style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 16px' }}>
        {sets.map((s, i) => (
          <div key={i} style={{ display: 'flex', gap: 3 }}>
            {s.map(t => <TileFace key={t.id} tile={t} tileStyle={tileStyle} scale={0.5} />)}
          </div>
        ))}
      </div>
    </div>
  )
}

/**
 * Everything the play-test adds to the screen except the Give up button. It sits
 * where the difficulty pills are. Source, tier and par appear only after the
 * questions are answered, because knowing them would sway the answers.
 */
export function PlaytestPanel({ pt }: { pt: Playtest }) {
  const { session } = pt
  /** The last copy, and how many results it held: out of date once there are more. */
  const [copied, setCopied] = useState<{ message: string; finished: number } | null>(null)
  const [manual, setManual] = useState<string | null>(null)

  // Give up is below the board, so on a phone the questions would open off screen.
  const phase = session?.phase
  useEffect(() => { if (phase && phase !== 'playing') window.scrollTo(0, 0) }, [phase])

  if (!session) return <div style={{ ...small, padding: '20px 0' }}>{`Preparing puzzles… ${pt.made} of ${PUZZLES}`}</div>

  const finished = session.entries.filter(e => e.result).length
  const copy = async () => {
    const json = exportResults(session)
    const ok = await copyText(json)
    setManual(ok ? null : json)
    setCopied({ message: ok ? `Copied ${finished} of ${PUZZLES}` : 'Copying failed. Copy this text instead:', finished })
  }
  const e = currentEntry(session)

  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 16, margin: '16px 0', minHeight: 25 }}>
        <span style={{ ...text, fontWeight: 600, flex: 1 }}>
          {session.phase === 'done' ? 'All puzzles finished' : `Puzzle ${session.index + 1} of ${PUZZLES}`}
        </span>
        <HoverBtn onClick={copy} disabled={finished === 0}>Copy results</HoverBtn>
        <ConfirmBtn label="Start over" confirm="Erase everything?" onConfirm={() => { setCopied(null); pt.startOver() }} />
      </div>
      {copied?.finished === finished && <div role="status" style={{ ...small, margin: '0 0 12px' }}>{copied.message}</div>}
      {copied?.finished === finished && manual && (
        <textarea
          readOnly value={manual} rows={6}
          style={{ width: '100%', fontSize: 12, marginBottom: 12, userSelect: 'text', WebkitUserSelect: 'text' }}
        />
      )}
      {!pt.saved && <div style={{ ...small, color: '#A32D2D', margin: '0 0 12px' }}>This browser is not saving your progress. Copy the results before you close the page.</div>}

      {session.phase === 'rating' && (
        <div style={card}>
          <div style={{ ...text, fontWeight: 600, marginBottom: 14 }}>
            {e.result?.outcome === 'solved' ? `Solved in ${e.result.moves} moves.` : 'You gave up on this one.'}
          </div>
          {e.result?.outcome === 'gave up' && <Solution key={session.index} entry={e} />}
          <Pills question="How hard was it?" hint="1 very easy, 5 very hard" options={FIVE} value={e.rating.hard} onPick={hard => pt.rate({ hard })} />
          <Pills question="How fun was it?" hint="1 not at all, 5 very" options={FIVE} value={e.rating.fun} onPick={fun => pt.rate({ fun })} />
          <Pills question="How did you get there?" options={HOW} value={e.rating.how} onPick={how => pt.rate({ how })} />
          <input
            aria-label="Note"
            placeholder="Note (optional)"
            value={e.rating.note}
            maxLength={300}
            onChange={ev => pt.rate({ note: ev.target.value })}
            // 16px stops iOS zooming in; the global stylesheet disables selection,
            // which on iOS also disables typing.
            style={{
              width: '100%', fontSize: 16, padding: '8px 10px', margin: '0 0 14px', borderRadius: 8, border: '0.5px solid var(--border)',
              background: 'var(--bg)', color: 'var(--text-primary)', userSelect: 'text', WebkitUserSelect: 'text',
            }}
          />
          <MainBtn onClick={pt.reveal} disabled={!isRated(e.rating)}>Continue</MainBtn>
        </div>
      )}

      {session.phase === 'reveal' && e.result && (
        <div style={card}>
          <div style={{ ...text, fontWeight: 600, marginBottom: 6 }}>{`${sourceName(e)}, ${e.tier}, par ${e.puzzle.optimalMoves}`}</div>
          <div style={{ ...small, marginBottom: 14 }}>{`You ${e.result.outcome === 'solved' ? 'solved it in' : 'gave up after'} ${e.result.moves} moves and ${clock(e.result.activeSeconds)}.`}</div>
          <MainBtn onClick={pt.next}>{session.index + 1 === PUZZLES ? 'See results' : 'Next'}</MainBtn>
        </div>
      )}

      {session.phase === 'done' && (
        <div style={{ ...card, overflowX: 'auto' }}>
          <table style={{ ...small, borderCollapse: 'collapse' }}>
            <thead>
              <tr>{['#', 'Source', 'Tier', 'Result', 'Moves', 'Par', 'Time', 'Hard', 'Fun', 'How'].map(h => <th key={h} style={cell}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {session.entries.map((x, i) => x.result && (
                <tr key={i}>
                  {[i + 1, sourceName(x), x.tier, outcome(x), x.result.moves, x.puzzle.optimalMoves, clock(x.result.activeSeconds), x.rating.hard, x.rating.fun, x.rating.how]
                    .map((v, k) => <td key={k} style={cell}>{v}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}
