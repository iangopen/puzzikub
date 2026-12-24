/**
 * `node scripts/verify-playtest.mjs [desktop|phone|round2|round3]` — the play-test mode in a
 * real browser: ?playtest=1 with a mouse at 1280x860 and by touch at 390x844, and
 * ?playtest=2 and 3 with a mouse. No argument = all four, side by side.
 *
 * Solves one puzzle (after an undo and a reset), gives up on one, leaves a third
 * half-way with the tab hidden for a while, refreshes, then copies the results.
 * At every step before a puzzle is rated, the text AND the HTML of the page are
 * searched for its source, tier and par. The desktop run also finishes all twelve.
 *
 * round3 also erases a session part-way and restores it from its backup.
 *
 * round2 and round3 play TEST puzzles they draw themselves. Of the stored ones they print and
 * photographs nothing, because whoever runs this may be about to play them.
 *
 * SHOTS=<dir> saves screenshots, EXPORT=<file> saves the copied JSON.
 */
import { writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { launch, sleep } from './lib/cdp.mjs'
import { Checks, startServer, clickButton } from './lib/app.mjs'

const KEY = { round2: 'puzzikub_playtest2', round3: 'puzzikub_playtest3' }[process.argv[2]] ?? 'puzzikub_playtest'
const VIEWS = {
  desktop: { width: 1280, height: 860 },
  phone: { width: 390, height: 844, mobile: true, touch: true, dpr: 2 },
  round2: { width: 1280, height: 860 },
  round3: { width: 1280, height: 860 },
}

const session = page => page.eval(k => JSON.parse(localStorage.getItem(k)), KEY)
const textOf = page => page.eval(() => document.body.innerText)
/** Tile ids on the page, cell by cell, then the rack. */
const table = page => page.eval(() => ({
  grid: [...document.querySelectorAll('[data-cell]')].map(e => `${e.dataset.cell}:${e.dataset.tileId ?? ''}`).join(' '),
  rack: [...document.querySelectorAll('[data-rack] [data-tile-id]')].map(e => e.dataset.tileId).join(' '),
  status: /moves:\s*(\d+)/.exec(document.body.innerText)?.[1],
}))
/** Click a button wherever it is, scrolling to it like a player would. */
async function press(page, label) {
  await page.eval(t => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === t)?.scrollIntoView({ block: 'center' }), label)
  await clickButton(page, label)
}
const waitText = (page, t) => page.waitFor(t => document.body.innerText.includes(t), { label: `"${t}"`, timeout: 60000 }, t)

/** Words that would give the puzzle away. The questions themselves say "hard", and
 * Chrome writes `border: none` back out as `border-width: medium`, so styles are skipped. */
async function leaks(page) {
  return page.eval(() => {
    const strip = s => s.replaceAll('How hard was it?', '').replaceAll('1 very easy, 5 very hard', '').replace(/ style="[^"]*"/g, '')
    const words = /\bpar\b|search|shipped|normal mix|generator|archetype|\btier\b|\beasy\b|\bmedium\b|\bhard\b|extreme|decoy|herring|composed|runs-to|to-runs|baseline|top score|\bbig\b|\bgrade\b/gi
    const root = document.querySelector('#root')
    return [...strip(document.body.innerText).matchAll(words), ...strip(root.innerHTML).matchAll(words), ...document.title.matchAll(words)].map(m => m[0])
  })
}

/** Drops that solve the board now on screen, worked out by the app's own modules. */
const route = page => page.eval(async k => {
  const { onePartition } = await import('/puzzikub/src/lib/difficultyProxy.ts')
  const { planSetGoal } = await import('/puzzikub/src/lib/setGoalPlanner.ts')
  const { makeTile } = await import('/puzzikub/src/types.ts')
  const { grid, rack } = JSON.parse(localStorage.getItem(k)).attempt.play
  const goal = onePartition([...grid.flat().filter(Boolean), ...rack]).map(s => s.map(i => makeTile(i >> 2, 'rbak'[i & 3])))
  return planSetGoal(grid, rack, goal).witness
}, KEY)

async function drop(page, d, touch) {
  const p = await page.eval(d => {
    const mid = el => { el.scrollIntoView({ block: 'nearest' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } }
    const from = d.from === 'rack' ? document.querySelector(`[data-rack] [data-tile-id="${d.key}"]`) : document.querySelector(`[data-cell="${d.r},${d.c}"]`)
    return [mid(from), mid(document.querySelector(`[data-cell="${d.tr},${d.tc}"]`))]
  }, d)
  await (touch ? page.touchDrag(p[0], p[1]) : page.mouseDrag(p[0], p[1]))
  await sleep(50)
}
/** The first rack tile onto the first empty cell. */
async function anyMove(page, touch) {
  const d = await page.eval(() => {
    const [tr, tc] = [...document.querySelectorAll('[data-cell]')].find(e => !e.dataset.tileId).dataset.cell.split(',')
    return { from: 'rack', key: document.querySelector('[data-rack] [data-tile-id]').dataset.tileId, tr, tc }
  })
  await drop(page, d, touch)
}

async function answer(page, hard, fun, how, note, more = []) {
  await page.eval((hard, fun, how, more) => {
    for (const [q, v] of [['How hard was it?', hard], ['How fun was it?', fun], ['How did you get there?', how], ...more])
      [...document.querySelector(`[aria-label="${q}"]`).querySelectorAll('button')].find(b => b.textContent === String(v)).click()
  }, hard, fun, how, more)
  if (note) {
    await page.eval(() => document.querySelector('[aria-label="Note"]').focus())
    await page.session.send('Input.insertText', { text: note })
  }
  await sleep(50)
}

async function run(device) {
  const touch = device === 'phone'
  const ck = new Checks(`PLAY-TEST, ${device}`)
  const srv = await startServer()
  const page = await launch()
  const shot = async name => {
    if (!process.env.SHOTS) return
    const { data } = await page.session.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(`${process.env.SHOTS}/playtest-${device}-${name}.png`, Buffer.from(data, 'base64'))
  }
  try {
    await page.setViewport(VIEWS[device])

    ck.section('without the flag')
    await page.navigate(srv.url)
    await waitText(page, 'moves:')
    await page.eval(() => { localStorage.clear(); localStorage.setItem('puzzikub_seen_tutorial', '1'); localStorage.setItem('puzzikub_board_scale', '0.5') })
    await page.reload()
    await waitText(page, 'moves:')
    {
      const t = await textOf(page)
      const stored = await page.eval(k => localStorage.getItem(k), KEY)
      ck.ok('pills, par and New are there; no trace of the play-test', /easy[\s\S]*extreme[\s\S]*par: \d+[\s\S]*New/.test(t) && !/Give up|Copy results|Puzzle \d+ of/.test(t) && stored === null)
      ck.ok('nothing on the page links to it', await page.eval(() => !/playtest/i.test(document.querySelector('#root').innerHTML)))
    }

    ck.section('puzzle 1: undo, reset, then solve')
    await page.navigate(srv.url + '?playtest=1')
    await waitText(page, 'Puzzle 1 of 12')
    await sleep(300)
    const s0 = await session(page)
    const split = s0.entries.map(e => `${e.source} ${e.tier}`).sort().join()
    ck.ok('12 puzzles, 4 / 4 / 4', split === [...Array(4).fill('search extreme'), ...Array(4).fill('search hard'), ...Array(4).fill('shipped extreme')].join())
    ck.ok('nothing given away while playing', (await leaks(page)).length === 0, (await leaks(page)).join())
    await shot('1-playing')
    await anyMove(page, touch); await press(page, 'Undo')
    await anyMove(page, touch); await press(page, 'Reset')
    const start = await table(page)
    ck.ok('reset goes back to the start of this puzzle', start.status === '0' && start.rack === s0.entries[0].puzzle.rack.map(t => t.id).join(' '))
    const plan = await route(page)
    for (const d of plan) await drop(page, d, touch)
    await waitText(page, 'How hard was it?')
    const won = await session(page)
    ck.ok('solving it opens the questions', won.phase === 'rating' && won.entries[0].result.outcome === 'solved', `${plan.length} moves planned, ${won.entries[0].result.moves} counted`)
    ck.ok('resets and moves are counted', won.entries[0].result.moves === plan.length && won.entries[0].result.resets === 1 && won.entries[0].result.movesAllAttempts === plan.length + 2 && won.entries[0].result.undosAllAttempts === 1, JSON.stringify(won.entries[0].result))
    ck.ok('nothing given away while rating', (await leaks(page)).length === 0, (await leaks(page)).join())
    ck.ok('Continue waits for all three answers', await page.eval(() => [...document.querySelectorAll('button')].find(b => b.textContent === 'Continue').disabled))
    await sleep(1900) // confetti
    await answer(page, 3, 4, 'Worked it out', 'typed by the browser script')
    await shot('2-rating')
    await press(page, 'Continue')
    {
      const e = s0.entries[0]
      const line = `${e.source === 'search' ? 'Search generator' : 'Normal mix'}, ${e.tier}, par ${e.puzzle.optimalMoves}`
      ck.ok('then source, tier and par are shown', (await textOf(page)).includes(line), line)
      const found = await leaks(page)
      ck.ok('control: the give-away search does find them here', found.includes('par') && found.includes(e.tier), found.join())
    }
    await shot('3-reveal')
    await press(page, 'Next')

    ck.section('puzzle 2: give up')
    await waitText(page, 'Puzzle 2 of 12')
    ck.ok('nothing given away', (await leaks(page)).length === 0, (await leaks(page)).join())
    await anyMove(page, touch)
    await press(page, 'Give up')
    ck.ok('one click only asks', (await session(page)).phase === 'playing' && (await textOf(page)).includes('Give up for good?'))
    await press(page, 'Give up for good?')
    await waitText(page, 'How hard was it?')
    {
      const e = (await session(page)).entries[1]
      const shown = await page.eval(() => [...document.querySelector('[data-solution]').children].map(s => [...s.children].map(t => t.textContent)))
      const tiles = e.puzzle.grid.flat().filter(Boolean).length + e.puzzle.rack.length
      ck.ok('the solution is shown with every tile in it', e.result.outcome === 'gave up' && shown.flat().length === tiles && shown.every(s => s.length >= 3), `${shown.length} sets, ${shown.flat().length} of ${tiles} tiles`)
      ck.ok('the questions are on screen without scrolling', await page.eval(() => scrollY === 0 && document.querySelector('[aria-label="How hard was it?"]').getBoundingClientRect().bottom < innerHeight))
      ck.ok('still nothing given away', (await leaks(page)).length === 0, (await leaks(page)).join())
    }
    await shot('4-gave-up')
    const before = await table(page)
    await page.eval(() => [...document.querySelectorAll('[data-cell]')].find(e => e.dataset.tileId).scrollIntoView({ block: 'center' }))
    await drop(page, await page.eval(() => {
      const cells = [...document.querySelectorAll('[data-cell]')]
      const [r, c] = cells.find(e => e.dataset.tileId).dataset.cell.split(',')
      const [tr, tc] = cells.find(e => !e.dataset.tileId).dataset.cell.split(',')
      return { from: 'grid', r, c, tr, tc }
    }), touch)
    ck.ok('the board no longer moves', (await table(page)).grid === before.grid)
    await answer(page, 5, 2, 'Mostly trial and error')
    await press(page, 'Continue'); await press(page, 'Next')

    ck.section('puzzle 3: half-way, tab hidden, refresh')
    await waitText(page, 'Puzzle 3 of 12')
    await anyMove(page, touch); await anyMove(page, touch)
    await sleep(1500)
    // Headless Chrome has no other tab to switch to, so the page is told it is hidden.
    const hide = on => page.eval(on => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => on })
      document.dispatchEvent(new Event('visibilitychange'))
    }, on)
    await hide(true)
    const t1 = (await session(page)).attempt.activeMs
    await sleep(6000) // longer than one tick
    await hide(false)
    const t2 = (await session(page)).attempt.activeMs
    ck.ok('6 s hidden are not counted', t1 >= 1500 && t2 === t1, `${t1} ms before, ${t2} ms after`)
    await sleep(700)
    const left = await table(page)
    await page.reload()
    await waitText(page, 'moves:')
    await sleep(200)
    const back = await table(page)
    const s3 = await session(page)
    ck.ok('refresh resumes puzzle 3 with the same tiles and moves', (await textOf(page)).includes('Puzzle 3 of 12') && JSON.stringify(back) === JSON.stringify(left) && back.status === '2', `rack "${back.rack}", moves ${back.status}`)
    ck.ok('and the same clock, including the time since the last tick', s3.attempt.activeMs >= t2 + 700 && s3.attempt.activeMs < t2 + 3000, `${t2} ms, then 700 ms of play, then ${s3.attempt.activeMs} ms after the refresh`)
    ck.ok('the same twelve puzzles', JSON.stringify(s3.entries.map(e => e.puzzle)) === JSON.stringify(s0.entries.map(e => e.puzzle)))
    await press(page, 'Undo')
    ck.ok('undo still works after a refresh', (await table(page)).rack.split(' ').length === back.rack.split(' ').filter(Boolean).length + 1)
    ck.ok('nothing given away after a refresh', (await leaks(page)).length === 0, (await leaks(page)).join())
    await press(page, 'Library'); await sleep(200); await press(page, 'Play')
    await waitText(page, 'moves:')
    ck.ok('visiting the Library and coming back resumes too', (await textOf(page)).includes('Puzzle 3 of 12') && (await session(page)).index === 2)

    ck.section('copying')
    await page.session.send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] })
    const read = () => page.eval(() => window.__clip.readText())
    await page.eval(() => { window.__clip = navigator.clipboard; return window.__clip.writeText('empty') })
    await press(page, 'Copy results'); await sleep(200)
    const json = await read()
    const out = JSON.parse(json)
    ck.ok('part-way copy holds the two finished puzzles', out.finished === 2 && out.results.length === 2 && (await textOf(page)).includes('Copied 2 of 12'))
    await page.eval(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }); return window.__clip.writeText('empty') })
    await press(page, 'Copy results'); await sleep(200)
    const viaTextarea = JSON.parse(await read().catch(() => '{}'))
    ck.ok('without navigator.clipboard (plain http) the textarea copies the same', JSON.stringify(viaTextarea.results) === JSON.stringify(out.results))
    if (process.env.EXPORT) writeFileSync(process.env.EXPORT.replace('.json', `-${device}.json`), json)

    if (device === 'desktop') {
      ck.section('to the end')
      for (let i = 3; i <= 12; i++) {
        await waitText(page, `Puzzle ${i} of 12`)
        await press(page, 'Give up'); await press(page, 'Give up for good?')
        await waitText(page, 'How hard was it?')
        await answer(page, 1, 1, 'Spotted a pattern right away')
        await press(page, 'Continue')
        await press(page, i === 12 ? 'See results' : 'Next')
      }
      ck.ok('a table of twelve, and no board', await page.eval(() => document.querySelectorAll('tbody tr').length === 12 && !document.querySelector('[data-cell]')))
      ck.ok('the old "Copied 2 of 12" is gone', !(await textOf(page)).includes('Copied'))
      await shot('5-done')
    }

    ck.section('starting over')
    const ask = `Erase ${device === 'desktop' ? 12 : 2} finished puzzles?`
    await press(page, 'Start over')
    ck.ok('one click only asks, and says what will be lost', (await session(page)).startedAt === s0.startedAt && (await textOf(page)).includes(ask), ask)
    await sleep(4300)
    ck.ok('and stops asking after four seconds', !(await textOf(page)).includes(ask))
    await press(page, 'Start over'); await press(page, ask)
    await waitText(page, 'Puzzle 1 of 12')
    {
      const s = await session(page)
      ck.ok('the second click starts a new set', s.startedAt !== s0.startedAt && s.entries.every(e => e.result === null) && s.entries[0].puzzle.id !== s0.entries[0].puzzle.id)
    }
    ck.ok('no page errors', page.exceptions.length === 0, page.exceptions.join(' | '))
  } catch (err) {
    ck.crash('run', err)
    await shot('crash').catch(() => {})
  } finally {
    await page.close()
    await srv.close()
  }
  return ck.summary().failed
}

/** Round 2. The stored puzzles are only counted and compared; test puzzles are played. */
async function run2() {
  const ck = new Checks('PLAY-TEST, round2')
  const srv = await startServer()
  const page = await launch()
  const shot = async name => {
    if (!process.env.SHOTS) return
    const { data } = await page.session.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(`${process.env.SHOTS}/playtest-round2-${name}.png`, Buffer.from(data, 'base64'))
  }
  const raw = k => page.eval(k => localStorage.getItem(k), k)
  const NEW = (tedious, another) => [['Did it feel tedious?', tedious], ['Would you play another like this?', another]]
  /** Is the whole board in view above the rack, where the page has put itself? */
  const fit = () => page.eval(() => {
    const cells = [...document.querySelectorAll('[data-cell]')], rack = document.querySelector('[data-rack]')
    // The navigation bar and the rack are both pinned over the page: ask what is really on top.
    const firstRow = () => { const f = cells[0].getBoundingClientRect(); return document.elementFromPoint(f.x + 5, f.y + 3)?.closest('[data-cell]') === cells[0] }
    const last = cells.at(-1).getBoundingClientRect(), r = rack.getBoundingClientRect()
    return { rows: +cells.at(-1).dataset.cell.split(',')[0] + 1, tile: cells[0].offsetWidth, ok: firstRow() && last.bottom <= r.top && r.bottom <= innerHeight + 1, rack: r.top >= 0 && r.bottom <= innerHeight + 1 }
  })
  try {
    await page.setViewport(VIEWS.round2)

    ck.section('next to a round 1 session')
    await page.navigate(srv.url)
    await waitText(page, 'moves:')
    await page.eval(() => { localStorage.clear(); localStorage.setItem('puzzikub_seen_tutorial', '1') })
    await page.navigate(srv.url + '?playtest=1')
    await waitText(page, 'Puzzle 1 of 12')
    await sleep(300)
    await anyMove(page, false)
    await page.navigate(srv.url + '?playtest=2')
    await waitText(page, 'Puzzle 1 of 10')
    await sleep(200)
    const one = await raw('puzzikub_playtest')
    ck.ok('round 1 is still saved, with its move', JSON.parse(one).attempt.play.moves === 1 && JSON.parse(one).entries.length === 12)

    ck.section('the stored puzzles (contents not shown)')
    {
      const s = await session(page)
      const r = await page.eval(async s => {
        const { STORED, toEntry } = await import('/puzzikub/src/lib/playtestRound2.ts')
        const id = p => JSON.stringify([p.grid, p.rack, p.optimalMoves])
        const all = new Set(STORED.map((x, i) => id(toEntry(x, i).puzzle)))
        return { served: s.entries.every(e => all.delete(id(e.puzzle))) && all.size === 0, at: s.entries.flatMap((e, i) => e.group === 'baseline' ? [i + 1] : []) }
      }, s)
      ck.ok('the page serves the ten stored puzzles', s.entries.length === 10 && r.served)
      ck.ok('baselines in 1-3, 4-7 and 8-10', r.at.length === 3 && r.at[0] <= 3 && r.at[1] >= 4 && r.at[1] <= 7 && r.at[2] >= 8, r.at.join())
      ck.ok('nothing given away while playing', (await leaks(page)).length === 0)
      ck.ok('board and rack in one view at 1280x860', (await fit()).ok)
    }

    ck.section('test puzzles instead')
    await page.eval(async k => {
      const { buildSearchPuzzle } = await import('/puzzikub/src/lib/searchGenerator.ts')
      const { measure, newSession, NO_RATING_2 } = await import('/puzzikub/src/lib/playtest.ts')
      const draw = (N, K, minSplit) => { for (;;) { const p = buildSearchPuzzle({ N, K, minSplit, M: 2 }); if (p && p.grid.length <= 14) return p } }
      const big = ['big', 14, 6, 7], base = ['baseline', 10, 4, 5]
      const entries = [big, base, ['big rack', 10, 7, 5], base, ['top score', 10, 4, 5], big, base, big, ['top score', 10, 4, 5], ['big rack', 10, 7, 5]].map(([group, ...size], i) => {
        const p = draw(...size)
        const puzzle = { id: `test_${i}`, name: 'extreme puzzle', diff: 'extreme', generated: true, archetypeId: 'search', optimalMoves: p.minMoves, grid: p.grid, rack: p.rack }
        return { source: 'search', tier: 'extreme', group, puzzle, measures: measure(puzzle), result: null, rating: NO_RATING_2 }
      })
      window.__test = JSON.stringify(newSession(entries, undefined, 2))
      // The page saves itself while it unloads, so the swap waits until that is done.
      window.addEventListener('pagehide', () => localStorage.setItem(k, window.__test))
    }, KEY)
    await page.reload()
    await waitText(page, 'Puzzle 1 of 10')
    await sleep(300)
    const s0 = await session(page)
    ck.ok('the session holds test puzzles only', s0.entries.every((e, i) => e.puzzle.id === `test_${i}`))

    ck.section('a 14-row board on the desktop')
    const sizes = []
    for (const [w, h] of [[2560, 1300], [1920, 950], [1280, 860], [1366, 650]]) {
      await page.setViewport({ width: w, height: h })
      await page.reload()
      await waitText(page, 'moves:')
      await sleep(200)
      const f = await fit()
      sizes.push({ w, h, ...f })
      console.log(`    ${w}x${h}: ${f.rows} rows, tiles ${f.tile}px wide, rack ${f.rack ? 'in view' : 'NOT in view'}, ${f.ok ? 'whole board in view' : 'board needs scrolling'}`)
    }
    ck.ok('100% where it fits', sizes[0].ok && sizes[0].tile === 46 && sizes[0].rows === 14)
    ck.ok('75% on ordinary windows, board and rack in view', sizes.slice(1, 3).every(f => f.ok && f.tile === 35))
    ck.ok('on a small laptop window 75%, rack in view', sizes[3].rack && sizes[3].tile === 35)
    ck.ok('and scrolling there reaches the first and the last row', await page.eval(async () => {
      const cells = [...document.querySelectorAll('[data-cell]')]
      const hit = e => { const r = e.getBoundingClientRect(); return [3, r.height - 3].every(d => document.elementFromPoint(r.x + 5, r.y + d)?.closest('[data-cell]') === e) }
      const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
      scrollTo(0, 0); await frame()
      const first = hit(cells[0])
      scrollTo(0, 9999); await frame()
      return first && hit(cells.at(-1))
    }))
    await page.setViewport(VIEWS.round2)
    await page.reload()
    await waitText(page, 'moves:')
    await sleep(200)
    ck.ok('the page says that it is smaller, and the setting is not changed', (await textOf(page)).includes('Shown at 75%') && await raw('puzzikub_board_scale') === '1')
    await shot('1-playing')

    ck.section('puzzle 1: solve')
    await sleep(1500)
    const plan = await route(page)
    const waited = (await session(page)).attempt.activeMs
    for (const d of plan) await drop(page, d, false)
    await waitText(page, 'How hard was it?')
    {
      const e = (await session(page)).entries[0], r = e.result
      ck.ok('solved with the mouse at 75%, in par', r.outcome === 'solved' && r.moves === plan.length && r.moves === e.puzzle.optimalMoves, `${r.moves} moves`)
      ck.ok('one time per move, in order, none after the end', r.moveSeconds.length === r.moves && r.moveSeconds.every((t, i, a) => i === 0 || t >= a[i - 1]) && r.moveSeconds.at(-1) <= r.activeSeconds + 0.5, r.moveSeconds.join(' '))
      ck.ok('the first move counts the thinking before it', r.secondsToFirstMove === r.moveSeconds[0] && r.secondsToFirstMove >= 1.5 && r.secondsToFirstMove * 1000 >= waited - 100, `${r.secondsToFirstMove} s`)
      const t = await textOf(page)
      ck.ok('the scale says what 1, 3 and 5 mean', t.includes('1 instant, 3 had to think, 5 nearly gave up'))
      ck.ok('nothing given away while rating', (await leaks(page)).length === 0, (await leaks(page)).join())
      const blocked = () => page.eval(() => [...document.querySelectorAll('button')].find(b => b.textContent === 'Continue').disabled)
      await answer(page, 3, 4, 'Worked it out')
      const early = await blocked()
      await sleep(1900) // confetti
      await answer(page, 3, 4, 'Worked it out', 'typed by the browser script', NEW('A bit', 'Yes'))
      ck.ok('Continue also waits for the two new answers', early && !(await blocked()))
      await shot('2-rating')
      await press(page, 'Continue')
      ck.ok('then group, tier and par are shown', (await textOf(page)).includes(`Big, extreme, par ${e.puzzle.optimalMoves}`))
      await press(page, 'Next')
    }

    ck.section('puzzle 2: give up without a move')
    await waitText(page, 'Puzzle 2 of 10')
    ck.ok('same tile size as the 14-row board', (await fit()).tile === 35)
    await press(page, 'Give up'); await press(page, 'Give up for good?')
    await waitText(page, 'How hard was it?')
    {
      const r = (await session(page)).entries[1].result
      ck.ok('recorded, with no first move', r.outcome === 'gave up' && r.secondsToFirstMove === null && r.moveSeconds.length === 0)
      ck.ok('nothing given away', (await leaks(page)).length === 0, (await leaks(page)).join())
    }
    await answer(page, 5, 2, 'Mostly trial and error', '', NEW('Yes', 'No'))
    await press(page, 'Continue'); await press(page, 'Next')

    ck.section('puzzle 3: half-way, refresh')
    await waitText(page, 'Puzzle 3 of 10')
    await anyMove(page, false); await sleep(1000); await anyMove(page, false)
    const left = await table(page), times = (await session(page)).attempt.moveSeconds
    await page.reload()
    await waitText(page, 'moves:')
    await sleep(200)
    const back = await table(page)
    ck.ok('resumes with the same tiles and moves', (await textOf(page)).includes('Puzzle 3 of 10') && JSON.stringify(back) === JSON.stringify(left) && back.status === '2')
    ck.ok('and the same move times', times.length === 2 && times[1] - times[0] >= 1 && JSON.stringify((await session(page)).attempt.moveSeconds) === JSON.stringify(times), times.join(' '))

    ck.section('copying')
    await page.session.send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] })
    await press(page, 'Copy results'); await sleep(200)
    const json = await page.eval(() => navigator.clipboard.readText())
    const out = JSON.parse(json)
    ck.ok('two results, marked as round 2, with group, times and new answers', out.playtest === 2 && out.puzzles === 10 && out.finished === 2 && (await textOf(page)).includes('Copied 2 of 10') &&
      out.results.map(r => [r.group, r.tedious, r.another, r.outcome].join()).join(' | ') === 'big,a bit,yes,solved | baseline,yes,no,gave up' && out.results[0].moveSeconds.length === plan.length)
    if (process.env.EXPORT) writeFileSync(process.env.EXPORT.replace('.json', '-round2.json'), json)

    ck.section('to the end')
    for (let i = 3; i <= 10; i++) {
      await waitText(page, `Puzzle ${i} of 10`)
      await press(page, 'Give up'); await press(page, 'Give up for good?')
      await waitText(page, 'How hard was it?')
      await answer(page, 1, 1, 'Spotted a pattern right away', '', NEW('No', 'No'))
      await press(page, 'Continue')
      await press(page, i === 10 ? 'See results' : 'Next')
    }
    ck.ok('a table of ten with group and the new answers', await page.eval(() => document.querySelectorAll('tbody tr').length === 10 && ['Group', 'Tedious', 'Another'].every(h => [...document.querySelectorAll('th')].some(t => t.textContent === h)) && document.querySelector('tbody').textContent.includes('Big rack')))
    await shot('3-done')

    ck.section('clearing up')
    await press(page, 'Start over'); await press(page, 'Erase 10 finished puzzles?')
    await waitText(page, 'Puzzle 1 of 10')
    ck.ok('starting over serves the stored puzzles again', (await session(page)).entries.every(e => e.puzzle.id.startsWith('round2_') && e.result === null))
    ck.ok('round 1 was not touched by any of this', await raw('puzzikub_playtest') === one)
    await page.navigate(srv.url + '?playtest=1')
    await waitText(page, 'moves:')
    await sleep(200)
    ck.ok('and still resumes', (await textOf(page)).includes('Puzzle 1 of 12') && (await table(page)).status === '1')
    await page.navigate(srv.url)
    await waitText(page, 'par:')
    ck.ok('test sessions erased', await page.eval(() => { localStorage.clear(); return localStorage.length === 0 }))
    ck.ok('no page errors', page.exceptions.length === 0, page.exceptions.join(' | '))
  } catch (err) {
    ck.crash('run', err)
  } finally {
    await page.close()
    await srv.close()
  }
  return ck.summary().failed
}

/** Round 3, and the backups. As in round 2, only test puzzles are played. */
async function run3() {
  const ck = new Checks('PLAY-TEST, round3')
  const srv = await startServer()
  const page = await launch()
  const shot = async name => {
    if (!process.env.SHOTS) return
    const { data } = await page.session.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(`${process.env.SHOTS}/playtest-round3-${name}.png`, Buffer.from(data, 'base64'))
  }
  const NEW = [['Did it feel tedious?', 'No'], ['Would you play another like this?', 'Yes']]
  const backups = () => page.eval(k => JSON.parse(localStorage.getItem(k + '_backups') ?? '[]'), KEY)
  /** After an erase the page deals a STORED puzzle, so no picture may show board or rack. */
  const shotWithoutBoard = async name => {
    const show = v => page.eval(v => { for (const e of document.querySelectorAll('[data-cell], [data-rack]')) e.style.visibility = v }, v)
    await show('hidden')
    await sleep(50)
    await shot(name)
    await show('')
  }
  /** Buttons, top to bottom, with where they are on the page. */
  const buttons = () => page.eval(() => [...document.querySelectorAll('button')].map(b => ({ t: b.textContent.trim(), y: b.getBoundingClientRect().top + scrollY })))
  try {
    await page.setViewport(VIEWS.round3)
    ck.section('the stored puzzles (contents not shown)')
    await page.navigate(srv.url)
    await waitText(page, 'moves:')
    await page.eval(() => { localStorage.clear(); localStorage.setItem('puzzikub_seen_tutorial', '1') })
    await page.navigate(srv.url + '?playtest=3')
    await waitText(page, 'Puzzle 1 of 6')
    await sleep(200)
    {
      const s = await session(page)
      const served = await page.eval(async s => {
        const { ROUND3 } = await import('/puzzikub/src/lib/playtestRound3.ts')
        const { toEntry } = await import('/puzzikub/src/lib/playtestRound2.ts')
        const id = p => JSON.stringify([p.grid, p.rack, p.optimalMoves])
        const all = new Set(ROUND3.map((x, i) => id(toEntry(x, i, 3).puzzle)))
        return s.entries.every(e => all.delete(id(e.puzzle))) && all.size === 0
      }, s)
      ck.ok('the page serves the six stored puzzles', s.entries.length === 6 && served)
      ck.ok('the groups alternate', s.entries.every((e, i) => i === 0 || e.group !== s.entries[i - 1].group))
      ck.ok('nothing given away while playing', (await leaks(page)).length === 0)
      ck.ok('the wide board, whole on screen together with the rack', await page.eval(() => {
        const cells = [...document.querySelectorAll('[data-cell]')], r = document.querySelector('[data-rack]').getBoundingClientRect()
        return +cells.at(-1).dataset.cell.split(',')[1] === 11 && cells.at(-1).getBoundingClientRect().bottom <= r.top && r.bottom <= innerHeight + 1 && cells[0].getBoundingClientRect().top >= 0
      }))
    }

    ck.section('test puzzles instead')
    await page.eval(async k => {
      const { buildSearchPuzzle } = await import('/puzzikub/src/lib/searchGenerator.ts')
      const { onWideBoard } = await import('/puzzikub/src/lib/generator.ts')
      const { measure, newSession, NO_RATING_2 } = await import('/puzzikub/src/lib/playtest.ts')
      const entries = Array.from({ length: 6 }, (_, i) => {
        const p = buildSearchPuzzle({ N: 14, K: 6, minSplit: 7, M: 1 })
        const puzzle = onWideBoard({ id: `test_${i}`, name: 'extreme puzzle', diff: 'extreme', generated: true, archetypeId: 'search', optimalMoves: p.minMoves, grid: p.grid, rack: p.rack })
        return { source: 'search', tier: 'extreme', group: i % 2 ? 'grade 3 or 4' : 'grade 2', puzzle, measures: { ...measure(puzzle), grade: 2 + i % 2, gradeSteps: [9, 3, 2, 0, 0, 0] }, result: null, rating: NO_RATING_2 }
      })
      window.__test = JSON.stringify(newSession(entries, undefined, 3))
      window.addEventListener('pagehide', () => localStorage.setItem(k, window.__test))
    }, KEY)
    await page.reload()
    await waitText(page, 'Puzzle 1 of 6')
    await sleep(300)
    const s0 = await session(page)
    ck.ok('the session holds test puzzles only', s0.entries.every((e, i) => e.puzzle.id === `test_${i}`))
    await shot('1-playing')

    ck.section('Start over is out of the way')
    {
      const bs = await buttons()
      const y = t => bs.find(b => b.t === t).y
      const others = bs.filter(b => b.t !== 'Start over').map(b => b.y)
      ck.ok('it is the last thing on the page, well below every other button', y('Start over') - Math.max(...others) > 100, `${Math.round(y('Start over') - Math.max(...others))} px below the next one`)
    }

    ck.section('puzzle 1: solve; puzzle 2: give up; puzzle 3: half-way')
    const plan = await route(page)
    for (const d of plan) await drop(page, d, false)
    await waitText(page, 'How hard was it?')
    ck.ok('solved', (await session(page)).entries[0].result.outcome === 'solved', `${plan.length} moves`)
    ck.ok('nothing given away while rating', (await leaks(page)).length === 0, (await leaks(page)).join())
    await sleep(1900) // confetti
    await answer(page, 3, 4, 'Worked it out', 'typed by the browser script', NEW)
    await press(page, 'Continue')
    {
      const t = await textOf(page)
      ck.ok('then only par is shown: the groups alternate, so one name would give away the rest', t.includes(`Par ${s0.entries[0].puzzle.optimalMoves}`) && !/grade/i.test(t))
    }
    await press(page, 'Next')
    await waitText(page, 'Puzzle 2 of 6')
    await press(page, 'Give up'); await press(page, 'Give up for good?')
    await waitText(page, 'How hard was it?')
    await answer(page, 5, 2, 'Mostly trial and error', '', NEW)
    await press(page, 'Continue'); await press(page, 'Next')
    await waitText(page, 'Puzzle 3 of 6')
    await anyMove(page, false); await anyMove(page, false)
    const left = await table(page)

    ck.section('erase')
    await press(page, 'Start over')
    ck.ok('the question names what will be lost', (await textOf(page)).includes('Erase 2 finished puzzles?') && (await session(page)).entries.filter(e => e.result).length === 2)
    await press(page, 'Erase 2 finished puzzles?')
    await waitText(page, 'Puzzle 1 of 6')
    await sleep(200)
    ck.ok('a new session starts', (await session(page)).entries.every(e => e.result === null))
    ck.ok('and a dated backup is listed', (await backups()).length === 1 && /\d{4}.*: 2 of 6 finished/.test(await textOf(page)))
    await page.reload()
    await waitText(page, 'Puzzle 1 of 6')
    ck.ok('it is still there after a refresh', /2 of 6 finished/.test(await textOf(page)))
    await page.session.send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] })
    await press(page, 'Copy'); await sleep(200)
    const copied = JSON.parse(await page.eval(() => navigator.clipboard.readText()))
    ck.ok('Copy gives the erased results', copied.playtest === 3 && copied.finished === 2 && copied.results.map(r => r.group).join() === 'grade 2,grade 3 or 4' && copied.results[0].note === 'typed by the browser script')
    await shotWithoutBoard('2-backup')

    ck.section('restore')
    await press(page, 'Restore')
    await waitText(page, 'Puzzle 3 of 6')
    await sleep(200)
    const back = await session(page)
    ck.ok('both results are back, with their answers', back.startedAt === s0.startedAt && back.entries.slice(0, 2).map(e => [e.result.outcome, e.rating.hard, e.rating.fun].join()).join(' | ') === 'solved,3,4 | gave up,5,2')
    ck.ok('puzzle 3 has the same tiles and moves', JSON.stringify(await table(page)) === JSON.stringify(left), `moves ${left.status}`)
    await press(page, 'Undo')
    ck.ok('and can still be undone', (await table(page)).rack.split(' ').length === left.rack.split(' ').length + 1)
    ck.ok('the untouched new session was not kept as a backup', (await backups()).length === 0)
    await page.reload()
    await waitText(page, 'Puzzle 3 of 6')
    ck.ok('still restored after a refresh', (await session(page)).entries.filter(e => e.result).length === 2)

    ck.section('a browser with no room left')
    await page.eval(() => { window.__set = Storage.prototype.setItem; Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError') } })
    await press(page, 'Start over'); await press(page, 'Erase 2 finished puzzles?')
    await sleep(200)
    ck.ok('nothing is erased, and the page says why', (await textOf(page)).includes('Puzzle 3 of 6') && (await textOf(page)).includes('no room left to save a backup') && (await session(page)).entries.filter(e => e.result).length === 2)
    await page.eval(() => { Storage.prototype.setItem = window.__set })

    ck.section('to the end, erase, restore')
    for (let i = 3; i <= 6; i++) {
      await waitText(page, `Puzzle ${i} of 6`)
      await press(page, 'Give up'); await press(page, 'Give up for good?')
      await waitText(page, 'How hard was it?')
      await answer(page, 1, 1, 'Spotted a pattern right away', '', NEW)
      await press(page, 'Continue')
      await press(page, i === 6 ? 'See results' : 'Next')
    }
    const rows = () => page.eval(() => [...document.querySelectorAll('tbody tr')].map(r => r.textContent).join('|'))
    const done = await rows()
    ck.ok('a table of six, now with the groups', done.split('|').length === 6 && done.includes('Grade 2') && done.includes('Grade 3 or 4'))
    await press(page, 'Start over'); await press(page, 'Erase 6 finished puzzles?')
    await waitText(page, 'Puzzle 1 of 6')
    ck.ok('the stored puzzles are served again', (await session(page)).entries.every(e => e.puzzle.id.startsWith('round3_') && e.result === null))
    await press(page, 'Restore')
    await waitText(page, 'All puzzles finished')
    ck.ok('the finished session comes back with the same table', (await rows()) === done)
    ck.ok('no page errors', page.exceptions.length === 0, page.exceptions.join(' | '))
  } catch (err) {
    ck.crash('run', err)
  } finally {
    await page.close()
    await srv.close()
  }
  return ck.summary().failed
}

const device = process.argv[2]
if (device) process.exit((await (device === 'round2' ? run2() : device === 'round3' ? run3() : run(device))) ? 1 : 0)
const codes = await Promise.all(Object.keys(VIEWS).map(d => new Promise(res => {
  let out = ''
  const p = spawn(process.execPath, [fileURLToPath(import.meta.url), d], { stdio: ['ignore', 'pipe', 'pipe'] })
  p.stdout.on('data', x => { out += x })
  p.stderr.on('data', x => { out += x })
  p.on('close', code => { console.log(out); res(code) })
})))
process.exit(codes.some(c => c !== 0) ? 1 : 0)
