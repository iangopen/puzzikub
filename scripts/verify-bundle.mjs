/**
 * `node scripts/verify-bundle.mjs` — what the production build in dist/ contains. Run
 * `npm run build` first (npm run verify does).
 *  - all stored puzzles of normal play are in it;
 *  - the answers (bank/routes.json) and the play-test, with its boards, are not. Routes give
 *    solutions away and add weight; the play-test is for `npm run dev` only.
 * Each search is tried on the source file too, so that it cannot pass by looking for
 * something that is never there. Prints counts and sizes only, never a board.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { Checks } from './lib/app.mjs'

const read = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')
const files = readdirSync(new URL('../dist/assets', import.meta.url))
const js = files.filter(f => f.endsWith('.js')).map(f => read(`dist/assets/${f}`)).join('\n')
/** Without quotes, spaces and escapes: a bundler may write the same JSON in another style. */
const bare = s => s.replace(/[\s"'`\\]/g, '')
const bundle = bare(js)
const ck = new Checks('PRODUCTION BUNDLE')
const absent = (name, source, pieces) => {
  const from = bare(source)
  const found = text => pieces.filter(x => text.includes(bare(x))).length
  ck.ok(name, pieces.length > 0 && found(from) === pieces.length && found(bundle) === 0, `${found(bundle)} of ${pieces.length} found, ${found(from)} in the source`)
}

for (const tier of ['easy', 'medium', 'hard', 'extreme']) {
  const { puzzles } = JSON.parse(read(`src/lib/bank/${tier}.json`))
  const n = puzzles.filter(p => bundle.includes(p.w) && bundle.includes(p.n)).length
  ck.ok(`${tier}: every stored puzzle is there`, n === puzzles.length && n > 0, `${n} of ${puzzles.length}`)
}
const routes = read('src/lib/bank/routes.json')
absent('no routes', routes, Object.values(JSON.parse(routes)).flat(2).map(route => JSON.stringify(route)))
for (const round of [2, 3]) {
  const text = read(`src/lib/playtestRound${round}.json`)
  absent(`no round ${round} boards`, text, JSON.parse(text).flatMap(p => p.board.filter(row => /\d/.test(row))))
}
absent('no play-test code', read('src/lib/playtest.ts') + read('src/components/PlaytestPanel.tsx'), ['puzzikub_playtest', 'Erased sessions', 'Did it feel tedious?'])
for (const f of files) {
  const b = readFileSync(new URL(`../dist/assets/${f}`, import.meta.url))
  console.log(`  ${f}: ${b.length} bytes, ${gzipSync(b).length} compressed`)
}
process.exit(ck.summary().failed ? 1 : 0)
