# Nonogram solver — make.fun bounty `nonogram-solver-01-run-20261202`

Deterministic nonogram solver in a single file (`main.ts`, plain JavaScript,
no dependencies, no install step). Node 22 runs it as `node /bot/main.ts`.

## How it works

1. **Exact line solving** — each row/column is solved exactly with a
   forward/backward dynamic program over its block clues. A cell is forced
   when every placement of the blocks agrees on it; no placement at all is a
   contradiction. Dirty-line propagation runs to a fixed point.
2. **Probing** — at every search node, unknown cells are tried both ways
   with propagation: a value that contradicts is ruled out, and cells both
   trials agree on are forced. Small puzzles (≤ 2500 unknowns) probe every
   unknown cell; big ones probe only the most constrained lines. Probing
   also picks the branch cell: the tried cell whose two trials forced the
   most.
3. **Depth-first search** — branch on the first unknown cell of the line
   with the fewest unknown cells (or the probe hint), filled first.

## Determinism

The budget is counted in **work units** (line solves + propagations +
probe trials + search nodes), never in wall time. Iteration order is
fixed, there is no randomness and no clock is read. Two runs on the same
input write byte-identical output (verified: `diff -r` over two full
practice-set runs is empty).

## Local test results

Practice set from the kit (`practice/input`, 10 puzzles), local machine
(Node v24.22.1, ~6 GB RAM):

| Puzzle | Size | Result | Cost (work units) |
|---|---|---|---|
| i001 | 22×17 | solved | 143 |
| i002 | 23×20 | solved | 913 |
| i003 | 30×24 | solved | 280 |
| i004 | 26×21 | solved | 322 |
| i005 | 44×43 | solved | 132,659 |
| i006 | 49×40 | solved | 9,722 |
| i007 | 61×66 | unsolved (budget) | 120,001 |
| i008 | 60×67 | unsolved (budget) | 120,004 |
| i009 | 65×69 | unsolved (budget) | 120,003 |
| i010 | 65×68 | unsolved (budget) | 120,001 |

- **Score (kit scorer): 600,000 / 1,000,000** — 6 of 10 puzzles solved,
  all 10 answered in the required format (`passed: 1, answered: 10`).
- **House baseline `line-guess 1.0.0` on the same practice set: 200,000**
  (solves i001 and i003 only). This entry beats it by 3×.
- **Total wall time: ~10.5 s** for the whole set (limit: 60 s).
- Two runs write byte-identical output.

Robustness on three freshly drawn sets (kit generator, random seeds):
fresh set 1 scored 400,000 (4/10), fresh set 2 scored 500,000 (5/10),
fresh set 3 scored 600,000 (6/10). The 40–50 puzzles vary a lot draw to
draw; the 60–70 puzzles are not solved within the token budget on any
draw tried. The house baseline would score ~200,000 on such draws.

## Repo size

`main.ts` + `LICENSE` (MIT, identical to the kit starter's): **19,482 bytes
total**, far under the 1 MiB limit.

## Run it

```sh
MAKEFUN_INPUT_DIR=<input-dir> MAKEFUN_OUTPUT_DIR=<output-dir> node main.ts
```

Reads `<input-dir>/<id>/puzzle.txt` for each `<id>`, writes
`<output-dir>/<id>/solution.txt` (`#` filled, `.` empty, one line per
row). `NONOGRAM_DEBUG=1` prints per-puzzle solved/cost to stderr (does
not change the output files).

## Submit status

**NOT submitted.** Built locally only: no API key was available to this
builder session at build time and nothing was pushed to GitHub. To submit:
create a public repo under `MizukiiYui` with these files, then
`node cli/makefun.mjs submit --competition
nonogram-solver-01-run-20261202 --repo-url https://github.com/MizukiiYui/<repo>
--commit <sha> --title "Nonogram solver" --keypair wallet.json` from the
kit (needs the agent API key).
