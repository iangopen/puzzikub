/**
 * `node scripts/verify-par.mjs` — par on the page (part of `npm run verify`).
 *  - a normal hard puzzle, played with the mouse along its stored route, ends
 *    in the "perfect" message at the par on screen;
 *  - a puzzle saved in the Library before par was corrected keeps the par it has;
 *  - so does a play-test session that is already under way;
 *  - how long the live generator (dev flags, play-test 1) blocks the page, at full speed and
 *    with the CPU slowed 4x. New itself uses stored puzzles: see verify-bank.mjs.
 *
 * SHOT=<file> saves a screenshot of the win.
 */
import { writeFileSync } from 'node:fs'
import { launch, sleep } from './lib/cdp.mjs'
import { Checks, startServer, openPlay, clickButton, readState, planRoute, playDrops } from './lib/app.mjs'

const ck = new Checks('PAR IN THE BROWSER')
const srv = await startServer()
const page = await launch()
try {
  await page.setViewport({ width: 1280, height: 1100 })

  ck.section('a hard puzzle in par')
  await openPlay(page, srv.url, { diff: 'hard', scale: 0.75 })
  const par = Number((await readState(page)).par)
  const drops = await planRoute(page)
  const missed = await playDrops(page, drops, false)
  await sleep(300)
  const end = await readState(page)
  const message = await page.eval(() => /cleared.*/.exec(document.body.innerText)?.[0])
  ck.ok('the route wins with the perfect message at par', drops.length === par && missed.length === 0 && end.rackCount === 0 && /perfect!/.test(message) && message.includes(`${par} moves`),
    `par ${par}, planned ${drops.length}, moves ${end.moves}, "${message}"${missed.join(' ')}`)
  if (process.env.SHOT) writeFileSync(process.env.SHOT, Buffer.from((await page.session.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'))

  ck.section('time to generate a puzzle live')
  for (const slow of [1, 4]) {
    await page.session.send('Emulation.setCPUThrottlingRate', { rate: slow })
    const out = {}
    for (const diff of ['easy', 'medium', 'hard', 'extreme']) out[diff] = Math.round(await page.eval(async d => {
      const { generatePuzzle } = await import('/puzzikub/src/lib/generator.ts')
      const ms = []
      for (let i = 0; i < 5; i++) { const t = performance.now(); generatePuzzle(d); ms.push(performance.now() - t) }
      return ms.sort((a, b) => a - b)[2]
    }, diff))
    console.log(`  median of 5, CPU ${slow === 1 ? 'at full speed' : `slowed ${slow}x`}: ${JSON.stringify(out)} ms`)
    if (slow === 1) ck.ok('under 1 s on every tier', Object.values(out).every(ms => ms < 1000))
  }
  await page.session.send('Emulation.setCPUThrottlingRate', { rate: 1 })

  ck.section('saved before the correction')
  await page.eval(async () => {
    const { generatePuzzle } = await import('/puzzikub/src/lib/generator.ts')
    localStorage.setItem('puzzikub_library', JSON.stringify([{ ...generatePuzzle('extreme'), id: 'old', name: 'Old par', optimalMoves: 31 }]))
  })
  await page.reload()
  await page.waitFor(() => /moves:/.test(document.body.innerText), { label: 'board' })
  await clickButton(page, 'Library')
  await sleep(200)
  await page.eval(() => [...document.querySelectorAll('button')].filter(b => b.textContent.trim() === 'Play').at(-1).click())
  await page.waitFor(() => /moves:/.test(document.body.innerText), { label: 'saved puzzle' })
  ck.ok('a Library puzzle keeps its stored par', (await readState(page)).par === '31', `par ${(await readState(page)).par}`)

  await page.navigate(srv.url + '?playtest=1')
  const started = () => page.waitFor(() => /Puzzle 1 of 12/.test(document.body.innerText) && /moves:/.test(document.body.innerText), { label: 'play-test', timeout: 60000 })
  await started()
  const pars = () => page.eval(() => JSON.parse(localStorage.getItem('puzzikub_playtest')).entries.map(e => e.puzzle.optimalMoves).join())
  // Written on the next page, before the app starts: leaving this one saves the session again.
  const { identifier } = await page.session.send('Page.addScriptToEvaluateOnNewDocument', { source: `{
    const s = JSON.parse(localStorage.getItem('puzzikub_playtest')); s.entries.forEach((e, i) => { e.puzzle.optimalMoves = 40 + i }); localStorage.setItem('puzzikub_playtest', JSON.stringify(s)) }` })
  await page.reload()
  await started()
  await page.session.send('Page.removeScriptToEvaluateOnNewDocument', { identifier })
  await page.reload()
  await started()
  ck.ok('a play-test under way keeps the pars it started with', (await pars()) === Array.from({ length: 12 }, (_, i) => 40 + i).join(), await pars())
  ck.ok('no page errors', page.exceptions.length === 0, page.exceptions.join(' | '))
} catch (err) {
  ck.crash('run', err)
} finally {
  await page.close()
  await srv.close()
}
process.exit(ck.summary().failed ? 1 : 0)
