/**
 * `node scripts/verify-board.mjs` — touching sets and the wide board in a real browser.
 * Mouse on a desktop and touch on a 390 px phone, side by side in two browsers:
 *  - a generated puzzle whose solution leaves sets touching is played to a win in par;
 *  - a tile pulled out of two touching sets marks its own set and itself, and nothing in
 *    the other set (a hand-made puzzle, so the expected marks are written down here);
 *  - on an easy stored puzzle, a rack tile dropped on the outer side of a set, at the edge of
 *    the wide board, becomes part of that set (the touch browser is a tablet for this);
 *  - Undo goes back to the start, one move at a time (it does not take moves off the counter);
 *  - a desktop gets the wide board, a phone one set per row, and resizing the window
 *    changes neither the board nor par.
 * SHOTS=1 saves docs/screenshots/board-touching-win-<device>.png and chain-desktop.png.
 * (verify-search.mjs saves the search boards.)
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { launch, sleep } from './lib/cdp.mjs'
import { Checks, startServer, openPlay, clickButton, readState, cellAt, planRoute, playDrops, rackPoint, grid2str } from './lib/app.mjs'

const OUT = 'docs/screenshots'
const DESKTOP = { width: 1280, height: 860 }
const PHONE = { width: 390, height: 844, mobile: true, touch: true, dpr: 2 }
const TABLET = { width: 820, height: 1180, mobile: true, touch: true, dpr: 2 }

/** Board and rack as "3r 4r . 7b", read from the page. */
const table = page => page.eval(() => {
  const face = id => id ? id.split('_').slice(0, 2).join('') : '.'
  const rows = []
  for (const el of document.querySelectorAll('[data-cell]')) (rows[+el.dataset.cell.split(',')[0]] ??= []).push(face(el.dataset.tileId))
  return { rows: rows.map(r => r.join(' ')), rack: [...document.querySelectorAll('[data-rack] [data-tile-id]')].map(e => face(e.dataset.tileId)).join(' ') }
})
/** Tiles drawn with the error marking, e.g. "3r 4r 5r". */
const marked = page => page.eval(() => [...document.querySelectorAll('[data-cell][data-tile-id]')]
  .filter(e => e.querySelector('.tile-invalid') || e.firstElementChild?.classList.contains('tile-invalid'))
  .map(e => e.dataset.tileId.split('_').slice(0, 2).join('')).sort().join(' '))
const won = page => page.eval(() => /cleared ✓/.test(document.body.innerText))
const shoot = async (page, name) => process.env.SHOTS && writeFileSync(`${OUT}/${name}.png`, Buffer.from((await page.session.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'))

/** Put one puzzle in the Library and press its Play button. */
async function playSaved(page, puzzle) {
  await page.eval(p => localStorage.setItem('puzzikub_library', JSON.stringify([p])), puzzle)
  await page.reload()
  await page.waitFor(() => /moves:/.test(document.body.innerText), { label: 'app' })
  await clickButton(page, 'Library')
  await sleep(200)
  await page.eval(() => [...document.querySelectorAll('button')].filter(b => b.textContent.trim() === 'Play').at(-1).click())
  await page.waitFor(() => /moves:/.test(document.body.innerText), { label: 'saved puzzle' })
  await sleep(300)
}

async function run(device, view, srv) {
  const ck = new Checks(`BOARD, ${device}`)
  const lines = []
  ck.section = name => lines.push(`\n-- ${device}: ${name}`)
  const ok = ck.ok.bind(ck)
  ck.ok = (name, cond, detail = '') => { const log = console.log; console.log = s => lines.push(s); try { return ok(name, cond, detail) } finally { console.log = log } }
  const page = await launch()
  const touch = device === 'phone'
  const drag = (a, b) => (touch ? page.touchDrag(a, b) : page.mouseDrag(a, b))
  const at = p => ({ x: p.x, y: p.y })
  try {
    await page.setViewport(view)
    const scale = touch ? 0.5 : 0.75
    await openPlay(page, srv.url, { scale })

    ck.section('a generated puzzle that ends with sets touching')
    const found = await page.eval(async wide => {
      const { generatePuzzle, shortestRoute } = await import('/puzzikub/src/lib/generator.ts')
      const { replay } = await import('/puzzikub/src/lib/searchGenerator.ts')
      const { splitStrip } = await import('/puzzikub/src/lib/validator.ts')
      for (let i = 0; i < 60; i++) {
        const p = generatePuzzle('hard', 'search', wide)
        const end = replay(p.grid, p.rack, shortestRoute(p)).grid
        for (const row of end) {
          let strip = []
          for (const t of [...row, null]) {
            if (t) { strip.push(t); continue }
            if (splitStrip(strip).sets.length > 1) return { p, strip: strip.map(x => `${x.n}${x.c}`).join(' '), tries: i + 1 }
            strip = []
          }
        }
      }
      return null
    }, !touch)
    if (ck.ok('one was drawn', found !== null, found && `puzzle ${found.tries}, touching at the end: ${found.strip}`)) {
      await playSaved(page, found.p)
      const start = await table(page)
      const drops = await planRoute(page)
      const missed = await playDrops(page, drops, touch)
      await sleep(200)
      const s = await readState(page)
      const end = await table(page)
      ck.ok(`won by ${touch ? 'touch' : 'mouse'} in par with those sets touching`, (await won(page)) && s.moves === Number(s.par) && s.rackCount === 0 && end.rows.some(r => r.includes(found.strip)),
        `par ${s.par}, moves ${s.moves}, ${end.rows.find(r => r.includes(found.strip)) ?? end.rows.join(' / ')}${missed.join(' ')}`)
      await shoot(page, `board-touching-win-${device}`)
      for (let i = 0; i < drops.length; i++) await clickButton(page, 'Undo')
      const back = await table(page)
      ck.ok('Undo goes back to the start', JSON.stringify(back) === JSON.stringify(start) && !(await won(page)), `${drops.length} times`)
    }

    ck.section('a tile pulled out of touching sets')
    const t = (n, c) => ({ n, c, id: `${n}_${c}_0` })
    const _ = null
    await playSaved(page, {
      id: 'touch', name: 'touching', diff: 'easy', generated: false, optimalMoves: 2,
      grid: [[t(3, 'r'), t(4, 'r'), t(5, 'r'), _, t(7, 'b'), t(7, 'k'), _], [t(1, 'a'), t(2, 'a'), t(3, 'a'), _, _, _, _], [_, _, _, _, _, _, _]],
      rack: [t(7, 'a'), t(4, 'a')],
    })
    const start = await table(page)
    const drop = async (id, r, c) => { const s = await readState(page); await drag(await rackPoint(page, id), at(cellAt(s, r, c))); await sleep(120) }
    const move = async (r, c, tr, tc) => { const s = await readState(page); await drag(at(cellAt(s, r, c)), at(cellAt(s, tr, tc))); await sleep(120) }
    await drop('7_a_0', 0, 3)
    await drop('4_a_0', 1, 3)
    ck.ok('3r 4r 5r 7a 7b 7k is a win', await won(page), (await table(page)).rows[0])
    await move(0, 2, 2, 5)
    ck.ok('5r taken out: 3r, 4r and 5r are marked, the sevens are not', (await marked(page)) === '3r 4r 5r' && !(await won(page)), `marked ${await marked(page)}`)
    await clickButton(page, 'Undo')
    await move(0, 3, 2, 5)
    ck.ok('7a taken out instead: the three sevens are marked, the run is not', (await marked(page)) === '7a 7b 7k', `marked ${await marked(page)}`)
    await clickButton(page, 'Undo')
    await move(1, 3, 2, 0)
    ck.ok('a tile of another row taken out: only that tile is marked', (await marked(page)) === '4a', `marked ${await marked(page)}`)
    await clickButton(page, 'Undo')
    await clickButton(page, 'Undo')
    await clickButton(page, 'Undo')
    ck.ok('Undo goes back to the start', JSON.stringify(await table(page)) === JSON.stringify(start) && !(await won(page)))

    ck.section('a rack tile on the outer side of a set, easy stored puzzle')
    {
      if (touch) await page.setViewport(TABLET)
      const pick = await page.eval(async () => {
        const { BANK, toPuzzle } = await import('/puzzikub/src/lib/bank.ts')
        const { obviousSpots } = await import('/puzzikub/src/lib/archetypes.ts')
        for (const s of BANK.easy.puzzles) {
          const p = toPuzzle(s, 'easy', true)
          for (const t of p.rack) for (const [r, c] of obviousSpots(p.grid, t)) {
            if (c !== 0 && c !== p.grid[0].length - 1) continue
            const set = []
            for (let i = c + (c ? -1 : 1); p.grid[r][i]; i += c ? -1 : 1) set.push(p.grid[r][i])
            const face = x => `${x.n}${x.c}`
            return { p, id: t.id, tile: face(t), set: set.map(face), r, c, other: p.rack.find(x => x.id !== t.id), empty: p.grid.findIndex(row => row.every(x => !x)) }
          }
        }
        return null
      })
      await playSaved(page, pick.p)
      const before = await table(page)
      await drop(pick.id, pick.r, pick.c)
      const glows = await page.eval(at => !!document.querySelector(`[data-cell="${at}"] [class*="tile-lockin"]`), `${pick.r},${pick.c}`)
      const s = await readState(page)
      const line = (await table(page)).rows[pick.r]
      ck.ok(`${pick.tile} lands at the edge beside ${pick.set.join(' ')} and lights up as part of a set`, glows && s.moves === 1 && s.rackCount === 1 && cellAt(s, pick.r, pick.c).occupied, `column ${pick.c + 1}: ${line}`)
      // With the rack empty the game marks every tile in no set: only the other one is.
      await drop(pick.other.id, pick.empty, 5)
      ck.ok('with the other rack tile left alone in the empty row, only that one is marked', (await marked(page)) === `${pick.other.n}${pick.other.c}`, `marked ${await marked(page)}`)
      await clickButton(page, 'Undo')
      await clickButton(page, 'Undo')
      ck.ok('Undo goes back to the start', JSON.stringify(await table(page)) === JSON.stringify(before))
      if (touch) await page.setViewport(view)
    }

    ck.section('which board')
    for (const [what, query, diff] of [['search-hard', '?forceArchetype=search', 'hard'], ['search-extreme', '?forceArchetype=search', 'extreme'], ['chain', '?forceArchetype=chain', 'medium']]) {
      await openPlay(page, srv.url, { diff, scale: 1, query })
      const s = await readState(page)
      const perRow = (await table(page)).rows.map(r => r.split(/(?:\. ?)+/).filter(x => x.trim()).length)
      ck.ok(touch ? `${what}: one set per row` : `${what}: 12 columns, two sets per row, an empty row, no taller than wide`,
        touch ? s.cols <= 7 && Math.max(...perRow) === 1
          : s.cols === 12 && Math.max(...perRow) === 2 && perRow.includes(0) && s.rows * 64 <= s.cols * 52, `${s.rows} x ${s.cols}, sets per row ${perRow.join(' ')}`)
      if (!touch && what === 'chain') await shoot(page, 'chain-desktop')
      if (what !== 'search-extreme') continue
      const before = { grid: grid2str(s), par: s.par }
      await page.setViewport(touch ? DESKTOP : { width: 500, height: 860 })
      await sleep(200)
      const r = await readState(page)
      ck.ok('resizing the window keeps the board and par', grid2str(r) === before.grid && r.par === before.par, `${r.rows} x ${r.cols}, par ${r.par}`)
      await page.setViewport(view)
    }
    ck.ok('no page errors', page.exceptions.length === 0, page.exceptions.join(' | '))
  } catch (err) {
    ck.crash('run', err)
  } finally {
    await page.close()
  }
  console.log(lines.join('\n'))
  return ck
}

mkdirSync(OUT, { recursive: true })
const srv = await startServer()
const done = await Promise.all([run('desktop', DESKTOP, srv), run('phone', PHONE, srv)])
await srv.close()
console.log()
process.exit(done.map(ck => ck.summary().failed).some(Boolean) ? 1 : 0)
