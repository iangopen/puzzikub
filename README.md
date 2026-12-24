# Puzzikub

Puzzikub is a single-player tile puzzle inspired by Rummikub: every puzzle starts
from a valid board and a small rack, and you clear the rack by rearranging the
board into new valid sets. It comes with 600 stored puzzles in four
difficulties, each in up to 48 versions and each with a par. Puzzikub is an independent
fan project and is **not affiliated with or endorsed by** the makers of Rummikub.

**Play it: [iangopen.github.io/puzzikub](https://iangopen.github.io/puzzikub/)**

![A hard puzzle on desktop](docs/screenshots/desktop.png)

## How to play

- Tiles carry a number from 1 to 13 in one of four colours. A puzzle may hold up
  to two copies of the same tile.
- A **run** is three or more tiles of one colour with consecutive numbers,
  laid in ascending order from left to right (`4 5 6 7`). A **group** is three or four tiles with the same number and all
  different colours.
- Sets are read **horizontally**, and sets in the same row **may touch**: an
  unbroken stretch of tiles counts if it can be cut into valid runs and groups
  (`3 4 5` in red right beside three 7s).
- Drag rack tiles onto the board. You may also move any board tile; dropping it
  on another tile swaps the two. Each drop counts as one move.
- You win when the rack is empty and every set on the board is valid. The
  obvious placement never works: building new sets means taking apart ones that
  are already valid.
- **Par** is the length of the shortest solution a search found. It
  is a target, not a proven minimum. Undo and Reset are always
  available.

### The four tiers

| | Sets in the solution | Rack | Sets to break up | Looking ahead |
|---|---|---|---|---|
| Easy | 4 or 5 | 2 tiles | 1 or 2 | one step |
| Medium | 6 or 7 | 3 tiles | 3 or more | one step, sometimes two |
| Hard | 10 | 4 tiles | 5 or more | two steps, several times |
| Extreme | 14 | 6 tiles | 7 or more | three or four steps |

*Looking ahead* is how many steps a computer has to try out in its head before it can
rule out all but one place for a tile. These numbers describe the puzzles. Whether they
match how hard a puzzle feels has not been tested with enough players to say.

| Phone (touch) | Neon theme |
|---|---|
| <img src="docs/screenshots/phone.png" alt="An easy puzzle at phone width" width="260"> | <img src="docs/screenshots/neon.png" alt="An extreme puzzle with the Neon theme" width="520"> |

## Features

- **600 stored puzzles**, 150 in each tier, and no two alike even if you ignore colours,
  mirroring and where the sets stand. You see each puzzle once before any comes back.
- **Five theme presets** (Minimalist, Glass, Wood, Neon, Paper), light and dark
  mode, sound effects (Web Audio synthesis) and a board-size setting
  (50% to 125%).
- **Touch support**: drag with a finger, and pan wide boards by swiping empty space.
- **Library**: save puzzles, add new ones at any difficulty, replay or
  delete them. Stored in your browser's `localStorage`.
- **Editor**: build your own board and rack, then save the puzzle to the Library.

## Stack

React 19 · TypeScript · Vite 8 · [ogl](https://github.com/oframe/ogl) (WebGL,
for the animated background only). It is a static site deployed to GitHub Pages
with [gh-pages](https://github.com/tschaub/gh-pages). There is no backend.

## Quick start

Requires Node.js (the browser checks need Node 22+ for its built-in
`WebSocket`, plus a local Chrome or Edge).

```sh
git clone https://github.com/iangopen/puzzikub.git
cd puzzikub
npm install
npm run dev        # http://localhost:5173/puzzikub/
npm run build      # type-check + production build into dist/
npm run preview    # serve dist/ at http://localhost:4173/puzzikub/
```

## How the puzzles are made

The puzzles are made ahead of time by a search, not from templates, and stored with the
game (`src/lib/bank/`):

1. Draw random runs and groups until their tiles can be split into valid sets in exactly
   one way.
2. Drop the puzzle if one simple recipe solves it, or if it needs more or less looking
   ahead than its tier allows.
3. Choose the rack and the starting board together, so that several of the sets on the
   board have to be broken up and no rack tile simply completes a set.
4. Lay the board out for wide and for narrow screens, and search for the shortest solution
   of each. That is par.

When you press New, the game picks a puzzle you have not seen, swaps the colours around and
sometimes mirrors it.

## How the engine is verified

All game logic lives in `src/lib/` as plain TypeScript with no React, so it can
be checked directly. Every puzzle must pass four rules:

1. The starting board is already valid.
2. The board and rack together can be split into valid sets. A solver checks
   this exactly.
3. The rack cannot form a valid set on its own, so you can't just lay it down
   as a new row.
4. Dropping each rack tile into its most obvious spot without touching the board
   does **not** win.

Standalone check scripts (no test framework) re-verify these rules on every
stored puzzle and on freshly generated ones. They also confirm that every stored puzzle has
exactly one solution, that its par is reached by a simulated playthrough and rarely beaten
by a much longer search, and that the solver agrees with an independent second solver. Browser checks drive a real headless Chrome
through the Chrome DevTools Protocol, including genuine touch events.

```sh
npm run verify         # build + lint + engine checks + browser checks (~10 min)
npm run verify:full    # the same, plus the slowest planner check (~12 min)
npm run verify:live    # smoke-test the deployed site
```

## Repository layout

```
src/lib/          game engine: solver, validator, puzzle builders, generator,
                  storage, and the *.verify.ts check scripts
src/hooks/        game state, drag handling, editor state
src/components/   board, rack, tiles, settings, tutorial, background
src/screens/      Play, Library and Editor screens
scripts/          browser verification rig (Chrome DevTools Protocol, no deps)
docs/             screenshots and project history
```

Design notes and measured results are in `CLAUDE.md`, `GENERATOR_AUDIT.md` and
the `*_DESIGN.md` files.

## Credits

- **DarkVeil** animated background (the Neon theme) is from
  [React Bits](https://reactbits.dev/backgrounds/dark-veil) by David Haz, used
  under the React Bits license (MIT + Commons Clause). The license notice is in
  [`src/components/DarkVeil.tsx`](src/components/DarkVeil.tsx).
- [**ogl**](https://github.com/oframe/ogl), the WebGL library DarkVeil renders
  with, is released under the Unlicense (public domain).
- Rummikub is a trademark of its respective owner. It is mentioned here only to
  describe the genre.
