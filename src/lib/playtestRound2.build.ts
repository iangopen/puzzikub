/**
 * playtestRound2.build.ts — run: `npx tsx src/lib/playtestRound2.build.ts [--replace]`
 * Draws the ten puzzles of ?playtest=2 and writes playtestRound2.json. Offline, so a
 * group can look at 2,000 candidates. Prints sizes and scores only, never a board: the
 * person who runs it may be the one who plays. Will not overwrite puzzles that may
 * already be in play unless told to.
 */
import { writeFileSync } from 'node:fs'
import { shortestRoute } from './generator'
import { face, measure } from './playtest'
import { GROUPS, type Group2, MAX_ROWS, problems, STORED, type Stored } from './playtestRound2'
import { buildSearchPuzzle } from './searchGenerator'

if (STORED.length && !process.argv.includes('--replace')) {
  console.log('playtestRound2.json already has puzzles. Use --replace to draw new ones.')
  process.exit(1)
}

const out: Stored[] = []
for (const [group, { count, ...params }] of Object.entries(GROUPS) as [Group2, (typeof GROUPS)[Group2]][]) {
  for (let made = 0, tries = 0; made < count && tries < 50; tries++) {
    const p = buildSearchPuzzle(params)
    if (!p || p.grid.length > MAX_ROWS) continue
    const s: Stored = {
      group,
      par: shortestRoute(p)?.length ?? 0,
      // Many more runs than the 40 that picked the puzzle: the best of 2,000 noisy
      // scores is partly luck, and a fresh, longer count takes that out.
      measures: measure(p, 1000)!,
      board: p.grid.map(r => r.map(face).join(' ')),
      rack: p.rack.map(face).join(' '),
    }
    const bad = problems(s)
    if (bad.length) { console.log(`${group}: refused (${bad.join('; ')})`); continue }
    out.push(s)
    made++
  }
}
if (out.length !== 10) throw new Error(`only ${out.length} puzzles`)
writeFileSync(new URL('./playtestRound2.json', import.meta.url), JSON.stringify(out, null, 1) + '\n')

console.log('| group | tiles | rows | rack | split rows | careful player | par |\n|---|---|---|---|---|---|---|')
for (const s of out) {
  const tiles = `${s.board.join(' ')} ${s.rack}`.split(' ').filter(f => f !== '.').length
  console.log(`| ${s.group} | ${tiles} | ${s.measures.startingRows} | ${s.rack.split(' ').length} | ${s.measures.splitRows} | ${s.measures.carefulPlayer} | ${s.par} |`)
}
