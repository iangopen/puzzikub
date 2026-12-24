import { useContext, useEffect, useState, type CSSProperties } from 'react'
import type { Playtest } from '../hooks/usePlaytest'
import { formatBoardScale, NAV_SPACE } from '../lib/boardScale'
import { copyText, currentEntry, exportResults, finishedCount, isRated, ROUNDS, solutionOf, type Entry, type HowSolved } from '../lib/playtest'
import { TileStyleContext } from '../lib/themes'
import { HoverBtn } from './HoverBtn'
import { TileFace } from './TileFace'

const HOW: { value: HowSolved; label: string }[] = [
  { value: 'worked it out', label: 'Worked it out' },
  { value: 'trial and error', label: 'Mostly trial and error' },
  { value: 'spotted a pattern', label: 'Spotted a pattern right away' },
]
const words = <T extends string>(...xs: T[]) => xs.map(x => ({ value: x, label: x[0].toUpperCase() + x.slice(1) }))
const TEDIOUS = words('no', 'a bit', 'yes')
const ANOTHER = words('yes', 'no')
const FIVE = [1, 2, 3, 4, 5].map(n => ({ value: n, label: String(n) }))

const small: CSSProperties = { fontSize: 13, color: 'var(--text-secondary)' }
const text: CSSProperties = { fontSize: 14, color: 'var(--text-primary)' }
const card: CSSProperties = { background: 'var(--surface)', border: '0.5px solid var(--border)', borderRadius: 12, padding: 16, margin: '0 0 16px' }
const cell: CSSProperties = { padding: '4px 10px 4px 0', textAlign: 'left', whiteSpace: 'nowrap' }

const sourceName = (e: Entry): string => e.group ? words(e.group)[0].label : e.source === 'search' ? 'Search generator' : 'Normal mix'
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
 * where the difficulty pills are. Source or group, tier and par appear only after
 * the questions are answered, because knowing them would sway the answers.
 * `reducedTo` = the board scale, if this mode shows it smaller than the setting.
 */
export function PlaytestPanel({ pt, reducedTo }: { pt: Playtest; reducedTo: number | null }) {
  const { session } = pt
  const total = ROUNDS[pt.round ?? 1].puzzles
  /** Rounds 2 and 3 ask two more questions and have taller boards. */
  const second = pt.round !== 1
  /** The last copy, and how many results it held: out of date once there are more. */
  const [copied, setCopied] = useState<{ message: string; finished: number } | null>(null)
  const [manual, setManual] = useState<string | null>(null)

  // Give up is below the board, so on a phone the questions would open off screen.
  const phase = session?.phase
  useEffect(() => { if (phase && phase !== 'playing') window.scrollTo(0, 0) }, [phase])
  // These boards can be so tall that the pinned rack covers the last rows, so each
  // puzzle starts with the first row just under the navigation bar, which is pinned too.
  const index = session?.index
  useEffect(() => {
    const first = second && phase === 'playing' && document.querySelector('[data-cell]')
    if (first) window.scrollBy(0, first.getBoundingClientRect().top - NAV_SPACE)
  }, [second, phase, index])

  if (!session) return <div style={{ ...small, padding: '20px 0' }}>{`Preparing puzzles… ${pt.made} of ${total}`}</div>

  const finished = finishedCount(session)
  const copy = async () => {
    const json = exportResults(session)
    const ok = await copyText(json)
    setManual(ok ? null : json)
    setCopied({ message: ok ? `Copied ${finished} of ${total}` : 'Copying failed. Copy this text instead:', finished })
  }
  const e = currentEntry(session)

  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 16, margin: '16px 0', minHeight: 25 }}>
        <span style={{ ...text, fontWeight: 600, flex: 1 }}>
          {session.phase === 'done' ? 'All puzzles finished' : `Puzzle ${session.index + 1} of ${total}`}
        </span>
        <HoverBtn onClick={copy} disabled={finished === 0}>Copy results</HoverBtn>
      </div>
      {copied?.finished === finished && <div role="status" style={{ ...small, margin: '0 0 12px' }}>{copied.message}</div>}
      {copied?.finished === finished && manual && (
        <textarea
          readOnly value={manual} rows={6}
          style={{ width: '100%', fontSize: 12, marginBottom: 12, userSelect: 'text', WebkitUserSelect: 'text' }}
        />
      )}
      {!pt.saved && <div style={{ ...small, color: '#A32D2D', margin: '0 0 12px' }}>This browser is not saving your progress. Copy the results before you close the page.</div>}

      {session.phase === 'playing' && reducedTo !== null && (
        <div style={{ ...small, margin: '0 0 12px' }}>{`Shown at ${formatBoardScale(reducedTo)} to make room for tall boards in this window.`}</div>
      )}

      {session.phase === 'rating' && (
        <div style={card}>
          <div style={{ ...text, fontWeight: 600, marginBottom: 14 }}>
            {e.result?.outcome === 'solved' ? `Solved in ${e.result.moves} moves.` : 'You gave up on this one.'}
          </div>
          {e.result?.outcome === 'gave up' && <Solution key={session.index} entry={e} />}
          <Pills question="How hard was it?" hint={second ? '1 instant, 3 had to think, 5 nearly gave up' : '1 very easy, 5 very hard'} options={FIVE} value={e.rating.hard} onPick={hard => pt.rate({ hard })} />
          <Pills question="How fun was it?" hint="1 not at all, 5 very" options={FIVE} value={e.rating.fun} onPick={fun => pt.rate({ fun })} />
          <Pills question="How did you get there?" options={HOW} value={e.rating.how} onPick={how => pt.rate({ how })} />
          {second && <>
            <Pills question="Did it feel tedious?" options={TEDIOUS} value={e.rating.tedious ?? null} onPick={tedious => pt.rate({ tedious })} />
            <Pills question="Would you play another like this?" options={ANOTHER} value={e.rating.another ?? null} onPick={another => pt.rate({ another })} />
          </>}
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
          <div style={{ ...text, fontWeight: 600, marginBottom: 6 }}>
            {/* The groups of round 3 alternate, so naming one would give away all that follow. */}
            {pt.round === 3 ? `Par ${e.puzzle.optimalMoves}` : `${sourceName(e)}, ${e.tier}, par ${e.puzzle.optimalMoves}`}
          </div>
          <div style={{ ...small, marginBottom: 14 }}>{`You ${e.result.outcome === 'solved' ? 'solved it in' : 'gave up after'} ${e.result.moves} moves and ${clock(e.result.activeSeconds)}.`}</div>
          <MainBtn onClick={pt.next}>{session.index + 1 === total ? 'See results' : 'Next'}</MainBtn>
        </div>
      )}

      {session.phase === 'done' && (
        <div style={{ ...card, overflowX: 'auto' }}>
          <table style={{ ...small, borderCollapse: 'collapse' }}>
            <thead>
              <tr>{['#', second ? 'Group' : 'Source', 'Tier', 'Result', 'Moves', 'Par', 'Time', 'Hard', 'Fun', 'How', ...(second ? ['Tedious', 'Another'] : [])].map(h => <th key={h} style={cell}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {session.entries.map((x, i) => x.result && (
                <tr key={i}>
                  {[i + 1, sourceName(x), x.tier, outcome(x), x.result.moves, x.puzzle.optimalMoves, clock(x.result.activeSeconds), x.rating.hard, x.rating.fun, x.rating.how, ...(second ? [x.rating.tedious, x.rating.another] : [])]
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

const when = (iso: string): string => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

/**
 * Starting over, and the sessions saved before that. It sits at the very bottom of the
 * page, away from every button used while playing: Start over used to be next to Copy
 * results, and a whole round was lost to it.
 */
export function PlaytestSessions({ pt }: { pt: Playtest }) {
  const [message, setMessage] = useState('')
  const { session, backups } = pt
  if (!session) return null
  const total = ROUNDS[pt.round ?? 1].puzzles
  const n = finishedCount(session)
  const count = (k: number): string => `${k} finished ${k === 1 ? 'puzzle' : 'puzzles'}`
  const full = 'This browser has no room left to save a backup, so nothing was changed. Copy the results first.'
  const copy = async (json: string) => { setMessage(await copyText(json) ? 'Copied.' : 'Copying failed.') }
  return (
    <div data-sessions="" style={{ borderTop: '0.5px solid var(--border)', margin: '64px 0 32px', padding: '16px 0 0' }}>
      {backups.length > 0 && (
        <div style={{ marginBottom: 16 }}>
          <div style={{ ...text, marginBottom: 8 }}>Erased sessions <span style={small}>the last five are kept</span></div>
          {backups.map((b, i) => (
            <div key={b.savedAt} data-backup="" style={{ ...small, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 16px', marginBottom: 6 }}>
              <span style={{ flex: 1 }}>{`${when(b.savedAt)}: ${finishedCount(b.session)} of ${total} finished`}</span>
              <HoverBtn onClick={() => { setMessage(pt.restoreBackup(i) ? 'Restored.' : full); window.scrollTo(0, 0) }}>Restore</HoverBtn>
              <HoverBtn onClick={() => copy(exportResults(b.session))} disabled={finishedCount(b.session) === 0}>Copy</HoverBtn>
            </div>
          ))}
        </div>
      )}
      {message && <div role="status" style={{ ...small, marginBottom: 12 }}>{message}</div>}
      <ConfirmBtn
        label="Start over"
        confirm={n > 0 ? `Erase ${count(n)}?` : 'Erase this puzzle? None are finished.'}
        onConfirm={() => setMessage(pt.startOver() ? (n > 0 ? `Erased ${count(n)}. Restore brings them back.` : '') : full)}
      />
    </div>
  )
}
