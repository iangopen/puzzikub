/**
 * `node scripts/verify-search.mjs` — the search generator in a real browser
 * (?forceArchetype=search, hard and extreme), using the CDP rig.
 *
 *  - does the link open on a hard search puzzle without a click?
 *  - at 100% on the phone, is the rack on screen and usable without scrolling?
 *  - does the board fit? measured at every scale on a desktop and a 390px phone,
 *    using only the existing scale and pan controls;
 *  - is generation quick enough in the page itself?
 *  - can a puzzle be played to a win in exactly par through the real UI, with a
 *    mouse on desktop and by touch on the phone, without scrolling?
 *  - saves docs/screenshots/search-<tier>-<desktop|phone>.png
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { launch, sleep } from './lib/cdp.mjs'
import { Checks, startServer, openPlay, readState, cellAt, visibleEmptyCells } from './lib/app.mjs'

const OUT = 'docs/screenshots'
const QUERY = '?forceArchetype=search'
const DESKTOP = { width: 1280, height: 860 }
const PHONE = { width: 390, height: 844, mobile: true, touch: true, dpr: 2 }

async function fit(page, view) {
  const s = await readState(page)
  const left = Math.min(...s.cells.map(c => c.left))
  const right = Math.max(...s.cells.map(c => c.right))
  return {
    s,
    wide: left >= 0 && right <= view.width,
    pan: s.scroller.scrollWidth - s.scroller.clientWidth,
    rackBottom: Math.round(s.rackBox.bottom),
    // The rack is sticky, so it is always on screen; the board must also end above it.
    tall: s.rackBox.bottom <= view.height && Math.max(...s.cells.map(c => c.bottom)) <= s.rackBox.top,
  }
}

/** The cheapest route from the board on screen, worked out by the app's own modules. */
const route = page => page.eval(async () => {
  const { setsContaining, setOrder, countsOf } = await import('/puzzikub/src/lib/difficultyProxy.ts')
  const { planSetGoal } = await import('/puzzikub/src/lib/setGoalPlanner.ts')
  const { makeTile } = await import('/puzzikub/src/types.ts')
  const tile = id => { const [n, c, k] = id.split('_'); return makeTile(+n, c, +k) }
  const grid = []
  for (const el of document.querySelectorAll('[data-cell]')) {
    const [r, c] = el.dataset.cell.split(',').map(Number)
    ;(grid[r] ??= [])[c] = el.dataset.tileId ? tile(el.dataset.tileId) : null
  }
  const rack = [...document.querySelectorAll('[data-rack] [data-tile-id]')].map(e => tile(e.dataset.tileId))
  const cnt = countsOf([...grid.flat().filter(Boolean), ...rack])
  const cur = []
  const solve = (lastIdx, last) => {
    const i = cnt.findIndex(x => x > 0)
    if (i < 0) return true
    for (const s of setsContaining(cnt, i)) {
      if (s[0] !== i || (i === lastIdx && setOrder(s, last) < 0)) continue
      s.forEach(x => cnt[x]--); cur.push(s)
      if (solve(i, s)) return true
      s.forEach(x => cnt[x]++); cur.pop()
    }
    return false
  }
  if (!solve(-1, null)) throw new Error('no partition')
  const plan = planSetGoal(grid, rack, cur.map(s => s.map(i => makeTile(i >> 2, 'rbak'[i & 3]))))
  return { moves: plan.moves, drops: plan.witness }
})

/** Press New through the DOM: on a tall board at 100% the button is below the fold. */
const pressNew = page => page.eval(() => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'New').click())

const rackPoint = (page, id) => page.eval(id => {
  const r = document.querySelector(`[data-rack] [data-tile-id="${id}"]`).getBoundingClientRect()
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
}, id)

const ck = new Checks('SEARCH PUZZLES IN THE BROWSER')
mkdirSync(OUT, { recursive: true })
const srv = await startServer()
const page = await launch()
try {
  ck.section('the play-test link')
  await page.setViewport(DESKTOP)
  await openPlay(page, srv.url, { query: QUERY })
  {
    const b = await page.eval(() => ({
      tiles: document.querySelectorAll('[data-cell][data-tile-id]').length,
      rack: document.querySelectorAll('[data-rack] [data-tile-id]').length,
      hard: getComputedStyle([...document.querySelectorAll('button')].find(x => x.textContent.trim() === 'hard')).fontWeight,
      failed: /try again/i.test(document.body.innerText),
    }))
    ck.ok('?forceArchetype=search opens on a hard puzzle, no click needed', b.tiles > 0 && b.rack === 3 && b.hard === '600' && !b.failed, JSON.stringify(b))
  }

  for (const diff of ['hard', 'extreme']) for (const [device, view] of [['desktop', DESKTOP], ['phone', PHONE]]) {
    ck.section(`${diff}, ${device} ${view.width}x${view.height}`)
    await page.setViewport(view)
    let playScale = null
    for (const scale of [1, 0.75, 0.5]) {
      await openPlay(page, srv.url, { diff, scale, query: QUERY })
      const f = await fit(page, view)
      console.log(`  ${scale * 100}%: ${f.s.rows}x${f.s.cols}, whole width visible: ${f.wide}, sideways pan ${f.pan}px, rack ends at ${f.rackBottom}px of ${view.height}`)
      if (playScale === null && f.wide && f.tall) playScale = scale
      if (scale === 1) ck.ok('at 100% every column can be reached (visible, or by panning)', f.wide || f.pan > 0)
      if (scale === 1 && device === 'phone') {
        // Several puzzles, because the number of rows varies.
        let ok = 0
        const seen = []
        for (let i = 0; i < 5; i++) {
          if (i) { await pressNew(page); await sleep(900) }
          const a = await readState(page)
          const id = await page.eval(() => { scrollTo(0, 0); return document.querySelector('[data-rack] [data-tile-id]').dataset.tileId })
          const from = await rackPoint(page, id)
          const to = visibleEmptyCells(a)[0]
          await page.touchDrag(from, { x: to.x, y: to.y })
          await sleep(100)
          const b = await readState(page)
          const y = await page.eval(() => scrollY)
          const inView = a.rackBox.top >= 0 && a.rackBox.bottom <= view.height && a.rack.every(t => t.top >= 0 && t.bottom <= view.height)
          if (inView && y === 0 && b.rackCount === a.rackCount - 1 && cellAt(b, to.r, to.c).occupied) ok++
          seen.push(`${a.rows} rows: rack ${Math.round(a.rackBox.top)}-${Math.round(a.rackBox.bottom)}`)
        }
        ck.ok('at 100% the whole rack is on screen and a rack tile can be dragged to the board, no scrolling', ok === 5, `${ok}/5; ${seen.join('; ')}; screen ${view.height}`)
        const { data } = await page.session.send('Page.captureScreenshot', { format: 'png' })
        writeFileSync(`${OUT}/search-${diff}-phone-100.png`, Buffer.from(data, 'base64'))
      }
    }
    ck.ok('board and rack fit on one screen at some existing scale', playScale !== null, playScale && `${playScale * 100}%`)
    if (playScale === null) continue

    await openPlay(page, srv.url, { diff, scale: playScale, query: QUERY })
    const times = []
    for (let i = 0; i < 10; i++) {
      times.push(await page.eval(async d => {
        const { generatePuzzle } = await import('/puzzikub/src/lib/generator.ts')
        const t = performance.now()
        generatePuzzle(d, 'search')
        return performance.now() - t
      }, diff))
    }
    times.sort((a, b) => a - b)
    ck.ok('generation in the page is under 1 s', times[9] < 1000, `median ${times[5].toFixed(0)} ms, max ${times[9].toFixed(0)} ms of 10`)

    // The fit above was another puzzle's. On a taller one the sticky rack covers the
    // last rows until the page is scrolled, and this route is played without scrolling.
    let drawn = 0
    do {
      await pressNew(page)
      await sleep(900) // generation, then the tile-land animation
    } while (!(await fit(page, view)).tall && ++drawn < 20)
    if (drawn) console.log(`  drew ${drawn} more: those boards ran under the rack at ${playScale * 100}% and would need a scroll`)
    const { data } = await page.session.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(`${OUT}/search-${diff}-${device}.png`, Buffer.from(data, 'base64'))
    console.log(`  saved ${OUT}/search-${diff}-${device}.png (${playScale * 100}%)`)

    const par = Number((await readState(page)).par)
    const plan = await route(page)
    const missed = []
    for (const d of plan.drops) {
      const s = await readState(page)
      const from = d.from === 'rack' ? await rackPoint(page, d.key) : cellAt(s, d.r, d.c)
      const to = cellAt(s, d.tr, d.tc)
      if (device === 'phone') await page.touchDrag({ x: from.x, y: from.y }, { x: to.x, y: to.y })
      else await page.mouseDrag({ x: from.x, y: from.y }, { x: to.x, y: to.y })
      await sleep(60)
      const t = await readState(page)
      if (t.moves !== s.moves + 1) missed.push(`${d.from === 'rack' ? 'rack' : `${d.r},${d.c}`}->${d.tr},${d.tc} (cell ends ${Math.round(to.bottom)}, rack starts ${Math.round(s.rackBox.top)})`)
    }
    const end = await readState(page)
    const won = await page.eval(() => /cleared ✓ perfect!/.test(document.body.innerText))
    ck.ok(`played to a win in exactly par, by ${device === 'phone' ? 'touch' : 'mouse'}, no scrolling`,
      won && plan.moves === par && end.moves === par && end.rackCount === 0, `par ${par}, planned ${plan.moves}, moves ${end.moves}, rack ${end.rackCount}, rows ${end.rows}${missed.length ? `, missed: ${missed.join(' ')}` : ''}`)
  }
} catch (err) {
  ck.crash('run', err)
} finally {
  await page.close()
  await srv.close()
}
process.exit(ck.summary().failed ? 1 : 0)
