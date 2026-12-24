/**
 * `node scripts/verify-bank.mjs` — the stored puzzles (src/lib/bank.ts) in a real browser.
 *  - one puzzle of every tier won in par with the mouse, one by touch on a tablet (the wide
 *    board too) and one by touch on a phone;
 *  - New 20 times on every tier without a repeat, nor after a refresh;
 *  - how long New takes with the CPU slowed 4x (p50 / p95 of 40);
 *  - New still works when the browser refuses to store anything;
 *  - the Library's four Generate buttons use the bank too.
 * SHOTS=<dir> saves a screenshot of each puzzle before it is played.
 */
import { writeFileSync } from 'node:fs'
import { launch, sleep } from './lib/cdp.mjs'
import { Checks, startServer, openPlay, clickButton, readState, planRoute, playDrops } from './lib/app.mjs'

const TIERS = ['easy', 'medium', 'hard', 'extreme']
const ck = new Checks('STORED PUZZLES IN THE BROWSER')
const srv = await startServer()
const page = await launch()

const seen = () => page.eval(() => JSON.parse(localStorage.getItem('puzzikub_seen')))
const pressNew = () => page.eval(() => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'New').click())
const board = () => page.eval(() => [...document.querySelectorAll('[data-cell]')].map(e => e.dataset.tileId ?? '.').join(' '))
/** Is what is on screen a form of stored puzzle number `i`, with its par? */
const isStored = (diff, i) => page.eval(async (diff, i) => {
  const { BANK, toPuzzle } = await import('/puzzikub/src/lib/bank.ts')
  const { shapeSig } = await import('/puzzikub/src/lib/difficultyProxy.ts')
  const { makeTile } = await import('/puzzikub/src/types.ts')
  const tile = id => { const [n, c, k] = id.split('_'); return makeTile(+n, c, +k) }
  const grid = []
  for (const el of document.querySelectorAll('[data-cell]')) { const [r, c] = el.dataset.cell.split(',').map(Number); (grid[r] ??= [])[c] = el.dataset.tileId ? tile(el.dataset.tileId) : null }
  const rack = [...document.querySelectorAll('[data-rack] [data-tile-id]')].map(e => tile(e.dataset.tileId))
  const p = toPuzzle(BANK[diff].puzzles[i], diff, grid[0].length > 8)
  return shapeSig(p.grid, p.rack) === shapeSig(grid, rack) && +/par: (\d+)/.exec(document.body.innerText)[1] === p.optimalMoves
}, diff, i)

async function win(diff, device) {
  if (process.env.SHOTS) writeFileSync(`${process.env.SHOTS}/bank-${diff}-${device}.png`, Buffer.from((await page.session.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  const par = Number((await readState(page)).par)
  const drops = await planRoute(page)
  const missed = await playDrops(page, drops, device !== 'desktop')
  await sleep(300)
  const end = await readState(page)
  ck.ok(`${diff} won in par by ${device === 'desktop' ? 'mouse' : 'touch'}`, drops.length === par && end.moves === par && end.rackCount === 0 && await page.eval(() => /cleared ✓ perfect!/.test(document.body.innerText)),
    `par ${par}, moves ${end.moves}, ${end.rows}x${end.cols}${missed.length ? `, missed ${missed.join(' ')}` : ''}`)
}

try {
  await page.setViewport({ width: 1280, height: 1100 })
  ck.section('playing')
  for (const diff of TIERS) {
    await openPlay(page, srv.url, { diff, scale: 0.75 })
    await sleep(700)
    await win(diff, 'desktop')
  }

  ck.section('New, 20 times on each tier')
  await openPlay(page, srv.url, { scale: 0.5 })
  for (const diff of TIERS) {
    await clickButton(page, diff)
    const before = (await seen())[diff].seen.length
    const boards = []
    let right = 0
    for (let i = 0; i < 20; i++) {
      await pressNew()
      await sleep(30)
      boards.push(await board())
      if (await isStored(diff, (await seen())[diff].seen.at(-1))) right++
    }
    const list = (await seen())[diff].seen
    ck.ok(`${diff}: 20 different stored puzzles`, list.length === before + 20 && new Set(list).size === list.length && new Set(boards).size === 20 && right === 20, `${new Set(list).size} seen, ${right} of 20 on screen as stored`)
  }
  {
    const n = (await seen()).easy.seen.length
    await page.reload()
    await page.waitFor(() => /moves:/.test(document.body.innerText), { label: 'board' })
    const list = (await seen()).easy.seen
    // The dev server runs React in StrictMode, which starts the screen twice: two puzzles.
    ck.ok('a refresh goes on from there, without a repeat', list.length > n && list.length <= n + 2 && new Set(list).size === list.length, `${n} then ${list.length}`)
  }

  ck.section('time for New, CPU slowed 4x')
  await page.session.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  for (const diff of TIERS) {
    await clickButton(page, diff)
    await sleep(300)
    const ms = await page.eval(async () => {
      const out = []
      const frame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r)))
      for (let i = 0; i < 40; i++) {
        await frame()
        const t = performance.now()
        ;[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'New').click()
        await frame() // drawn
        out.push(performance.now() - t)
      }
      return out.sort((a, b) => a - b)
    })
    ck.ok(`${diff}: from the click until the new board is drawn`, ms[37] < 300, `p50 ${ms[19].toFixed(0)} ms, p95 ${ms[37].toFixed(0)} ms`)
  }
  await page.session.send('Emulation.setCPUThrottlingRate', { rate: 1 })

  ck.section('a browser that stores nothing')
  {
    await clickButton(page, 'hard')
    await page.eval(() => { window.__set = Storage.prototype.setItem; Storage.prototype.setItem = () => { throw new DOMException('no', 'QuotaExceededError') } })
    const boards = []
    for (let i = 0; i < 10; i++) { await pressNew(); await sleep(30); boards.push(await board()) }
    ck.ok('New still gives another puzzle each time', new Set(boards).size === 10)
    await page.eval(() => { Storage.prototype.setItem = window.__set })
  }

  ck.section('Library')
  await openPlay(page, srv.url)
  await clickButton(page, 'Library')
  await page.waitFor(() => [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Extreme'), { label: 'Library' })
  for (const diff of TIERS) {
    await clickButton(page, diff[0].toUpperCase() + diff.slice(1)) // the Generate row comes before the filters
    ck.ok(`Generate ${diff} takes a stored puzzle`, await page.eval(async diff => {
      const { BANK, toPuzzle } = await import('/puzzikub/src/lib/bank.ts')
      const { shapeSig } = await import('/puzzikub/src/lib/difficultyProxy.ts')
      const p = JSON.parse(localStorage.getItem('puzzikub_library')).at(-1)
      return p.diff === diff && p.generated && BANK[diff].puzzles.some(s => { const q = toPuzzle(s, diff, true); return shapeSig(q.grid, q.rack) === shapeSig(p.grid, p.rack) && q.optimalMoves === p.optimalMoves })
    }, diff))
  }

  ck.section('tablet, 820 px')
  await page.setViewport({ width: 820, height: 1180, mobile: true, touch: true, dpr: 2 })
  for (const diff of TIERS) {
    await openPlay(page, srv.url, { diff, scale: 0.75 })
    await sleep(700)
    ck.ok(`${diff}: the wide board`, (await readState(page)).cols === 12)
    await win(diff, 'tablet')
  }

  ck.section('phone, 390 px')
  await page.setViewport({ width: 390, height: 844, mobile: true, touch: true, dpr: 2 })
  for (const diff of TIERS) {
    // The script plays without scrolling. Narrow extreme boards have up to 17 rows, and at
    // 100% the seventh column starts at the edge of a 390 px screen (a player pans to it).
    await openPlay(page, srv.url, { diff, scale: diff === 'easy' || diff === 'medium' ? 0.75 : 0.5 })
    await sleep(700)
    ck.ok(`${diff}: one set per row, seven columns`, (await readState(page)).cols === 7)
    await win(diff, 'phone')
  }
  ck.ok('no page errors', page.exceptions.length === 0, page.exceptions.join(' | '))
} catch (err) {
  ck.crash('run', err)
} finally {
  await page.close()
  await srv.close()
}
process.exit(ck.summary().failed ? 1 : 0)
