/**
 * `node scripts/verify-playtest.mjs [desktop|phone]` — the play-test mode
 * (?playtest=1) in a real browser, with a mouse at 1280x860 and by touch at
 * 390x844. No argument = both, side by side.
 *
 * Solves one puzzle (after an undo and a reset), gives up on one, leaves a third
 * half-way with the tab hidden for a while, refreshes, then copies the results.
 * At every step before a puzzle is rated, the text AND the HTML of the page are
 * searched for its source, tier and par. The desktop run also finishes all twelve.
 *
 * SHOTS=<dir> saves screenshots, EXPORT=<file> saves the copied JSON.
 */
import { writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { launch, sleep } from './lib/cdp.mjs'
import { Checks, startServer, clickButton } from './lib/app.mjs'

const KEY = 'puzzikub_playtest'
const VIEWS = {
  desktop: { width: 1280, height: 860 },
  phone: { width: 390, height: 844, mobile: true, touch: true, dpr: 2 },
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
    const words = /\bpar\b|search|shipped|normal mix|generator|archetype|\btier\b|\beasy\b|\bmedium\b|\bhard\b|extreme|decoy|herring|composed|runs-to|to-runs/gi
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

async function answer(page, hard, fun, how, note) {
  await page.eval((hard, fun, how) => {
    for (const [q, v] of [['How hard was it?', hard], ['How fun was it?', fun], ['How did you get there?', how]])
      [...document.querySelector(`[aria-label="${q}"]`).querySelectorAll('button')].find(b => b.textContent === String(v)).click()
  }, hard, fun, how)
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
    await press(page, 'Start over')
    ck.ok('one click only asks', (await session(page)).startedAt === s0.startedAt && (await textOf(page)).includes('Erase everything?'))
    await sleep(4300)
    ck.ok('and stops asking after four seconds', !(await textOf(page)).includes('Erase everything?'))
    await press(page, 'Start over'); await press(page, 'Erase everything?')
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

const device = process.argv[2]
if (device) process.exit((await run(device)) ? 1 : 0)
const codes = await Promise.all(Object.keys(VIEWS).map(d => new Promise(res => {
  let out = ''
  const p = spawn(process.execPath, [fileURLToPath(import.meta.url), d], { stdio: ['ignore', 'pipe', 'pipe'] })
  p.stdout.on('data', x => { out += x })
  p.stderr.on('data', x => { out += x })
  p.on('close', code => { console.log(out); res(code) })
})))
process.exit(codes.some(c => c !== 0) ? 1 : 0)
