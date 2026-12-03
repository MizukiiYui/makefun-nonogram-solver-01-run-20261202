// Nonogram solver: exact DP line solving + bounded probing + depth-first search.
//
// Strategy
// --------
// 1. Line solving: every row/column is solved exactly with a forward/backward
//    dynamic program over its block clues. A cell is forced when every
//    placement of the blocks agrees on it; no placement at all is a
//    contradiction. Lines are re-solved only when a crossing line changed
//    them (dirty-line propagation to a fixed point).
// 2. Probing: at every search node, unknown cells of the most constrained
//    lines are tried both ways with propagation; a value that contradicts is
//    ruled out, and cells both trials agree on are forced.
// 3. Search: depth-first branching on the first unknown cell of the line
//    with the fewest unknown cells, filled first (planted density is ~0.5),
//    with propagation after every guess.
//
// Determinism: the search budget is counted in work (line solves and
// propagations), never in wall time; iteration order is fixed; there is no
// randomness, no clock read and no I/O besides /input and /output. Two runs
// therefore write the same bytes.
//
// Limits: one process, plain JavaScript in a .ts file (Node 22 strips types;
// this file uses no TypeScript-only syntax), no dependencies, no install step.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Statuses returned by propagate()/probe().
const SOLVED = 0;
const STUCK = 1;
const CONTRADICTION = 2;
const BUDGET = 3;

// ---------------------------------------------------------------------------
// Line solving
// ---------------------------------------------------------------------------

// Scratch buffers reused by every solveLine call of one puzzle. The DP
// tables use FIXED strides (W1, W2) for every line length: a stride that
// changed with the line length would let a previous call's entries alias
// into cells this call assumes are zero.
function makeScratch(maxL, maxK) {
  return {
    W1: maxL + 1,
    W2: maxL + 2,
    fwd: new Uint8Array((maxK + 1) * (maxL + 1)),
    bwd: new Uint8Array((maxK + 1) * (maxL + 2)),
    prefE: new Int32Array(maxL + 1),
    prefF: new Int32Array(maxL + 1),
    canEmpty: new Uint8Array(maxL),
    diff: new Int32Array(maxL + 1),
  };
}

// Solve one line exactly. `line` holds L cells (0 unknown, 1 filled, 2
// empty), `clue` its block lengths. Writes the forced values into `out`
// (cells no placement decides stay UNKNOWN). Returns false on contradiction.
function solveLine(line, L, clue, out, S) {
  const k = clue.length;
  const W1 = S.W1;
  const W2 = S.W2;
  const { fwd, bwd, prefE, prefF, canEmpty, diff } = S;

  prefE[0] = 0;
  prefF[0] = 0;
  for (let i = 0; i < L; i++) {
    prefE[i + 1] = prefE[i] + (line[i] === EMPTY ? 1 : 0);
    prefF[i + 1] = prefF[i] + (line[i] === FILLED ? 1 : 0);
  }

  // fwd[j * W1 + i]: first j blocks fit inside [0, i).
  for (let i = 0; i <= L; i++) fwd[i] = prefF[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let ok = 0;
      if (fwd[base + i - 1] === 1 && line[i - 1] !== FILLED) {
        ok = 1;
      } else {
        const s = i - len;
        if (s >= 0 && prefE[i] - prefE[s] === 0) {
          if (j === 1) {
            if (fwd[s] === 1) ok = 1;
          } else if (s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1) {
            ok = 1;
          }
        }
      }
      fwd[base + i] = ok;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;

  // bwd[j * W2 + i]: blocks j..k-1 fit inside [i, L). bwd[j][L] for j < k is
  // never written by the loop below, so zero it: a longer line solved
  // earlier may have left a 1 there.
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = prefF[L] - prefF[i] === 0 ? 1 : 0;
  for (let j = 0; j < k; j++) bwd[j * W2 + L] = 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = 0;
      if (line[i] !== FILLED && bwd[base + i + 1] === 1) {
        ok = 1;
      } else {
        const e = i + len;
        if (e <= L && prefE[e] - prefE[i] === 0) {
          if (j === k - 1) {
            if (bwd[k * W2 + e] === 1) ok = 1;
          } else if (e < L && line[e] !== FILLED && bwd[next + e + 1] === 1) {
            ok = 1;
          }
        }
      }
      bwd[base + i] = ok;
    }
  }

  // A cell can be empty when some split of the blocks fits around it.
  for (let c = 0; c < L; c++) {
    let e = 0;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
        e = 1;
        break;
      }
    }
    canEmpty[c] = e;
  }

  // A cell can be filled when some block placement covers it (difference
  // array over all feasible placements).
  diff.fill(0, 0, L + 1);
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (prefE[s + len] - prefE[s] !== 0) continue;
      let left;
      if (j === 0) left = fwd[s] === 1;
      else left = s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      let right;
      if (j === k - 1) right = bwd[k * W2 + e] === 1;
      else right = e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      diff[s]++;
      diff[e]--;
    }
  }

  let run = 0;
  for (let c = 0; c < L; c++) {
    run += diff[c];
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return false;
    if (line[c] === FILLED) {
      if (!f) return false;
      out[c] = FILLED;
    } else if (line[c] === EMPTY) {
      if (!e) return false;
      out[c] = EMPTY;
    } else {
      out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Puzzle
// ---------------------------------------------------------------------------

function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height).map(clue);
  const cols = lines.slice(1 + height, 1 + height + width).map(clue);
  return { width, height, rows, cols };
}

function makeProblem(puzzle, budget) {
  const { width: W, height: H, rows, cols } = puzzle;
  let maxK = 0;
  for (const c of rows) if (c.length > maxK) maxK = c.length;
  for (const c of cols) if (c.length > maxK) maxK = c.length;
  return {
    ...puzzle,
    S: makeScratch(Math.max(W, H), maxK),
    line: new Int8Array(Math.max(W, H)),
    out: new Int8Array(Math.max(W, H)),
    dr: new Uint8Array(H),
    dc: new Uint8Array(W),
    // Cost budget (work units, never wall time): line solves cost 1, a
    // propagation 1, a probe trial 3 (copy + scans), a search node 10.
    cost: 0,
    solves: 0,
    nodes: 0,
    hint: -1,
    budget,
    aborted: false,
  };
}

// The block lengths of one solved line of cells.
function lineClue(cells, n) {
  const out = [];
  let run = 0;
  for (let i = 0; i < n; i++) {
    if (cells[i] === FILLED) run++;
    else if (run > 0) {
      out.push(run);
      run = 0;
    }
  }
  if (run > 0) out.push(run);
  return out;
}

function sameClue(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// Full-grid check (used only once a grid has no unknown cell left).
function verify(P, grid) {
  const { width: W, height: H, rows, cols } = P;
  const buf = new Int8Array(Math.max(W, H));
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) buf[x] = grid[y * W + x];
    if (!sameClue(lineClue(buf, W), rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) buf[y] = grid[y * W + x];
    if (!sameClue(lineClue(buf, H), cols[x])) return false;
  }
  return true;
}

// Line solving to a fixed point. Only lines flagged in dirtyR/dirtyC are
// (re-)solved; a solved line that changes a cell flags the crossing lines.
function propagate(P, grid, dirtyR, dirtyC) {
  const { width: W, height: H, rows, cols, line, out, S } = P;
  if (++P.cost > P.budget) return BUDGET;
  for (let more = true; more; ) {
    more = false;
    for (let y = 0; y < H; y++) {
      if (!dirtyR[y]) continue;
      dirtyR[y] = 0;
      const base = y * W;
      let unk = 0;
      for (let x = 0; x < W; x++) {
        line[x] = grid[base + x];
        if (line[x] === UNKNOWN) unk++;
      }
      if (unk === 0) continue;
      if (++P.cost > P.budget) return BUDGET;
      P.solves++;
      if (!solveLine(line, W, rows[y], out, S)) return CONTRADICTION;
      for (let x = 0; x < W; x++) {
        if (out[x] !== line[x]) {
          grid[base + x] = out[x];
          dirtyC[x] = 1;
          more = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!dirtyC[x]) continue;
      dirtyC[x] = 0;
      let unk = 0;
      for (let y = 0; y < H; y++) {
        line[y] = grid[y * W + x];
        if (line[y] === UNKNOWN) unk++;
      }
      if (unk === 0) continue;
      if (++P.cost > P.budget) return BUDGET;
      P.solves++;
      if (!solveLine(line, H, cols[x], out, S)) return CONTRADICTION;
      for (let y = 0; y < H; y++) {
        if (out[y] !== line[y]) {
          grid[y * W + x] = out[y];
          dirtyR[y] = 1;
          more = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return STUCK;
  return verify(P, grid) ? SOLVED : CONTRADICTION;
}

// One trial: set cell to value on a copy, propagate only its row/column.
function trialSet(P, grid, cell, value) {
  const { width: W, height: H, dr, dc } = P;
  P.cost += 3;
  P.nodes++;
  const g = grid.slice();
  g[cell] = value;
  dr.fill(0);
  dc.fill(0);
  dr[(cell / W) | 0] = 1;
  dc[cell % W] = 1;
  return { g, st: propagate(P, g, dr, dc) };
}

function allDirty(P) {
  return [new Uint8Array(P.height).fill(1), new Uint8Array(P.width).fill(1)];
}

// Candidate probe cells: first unknown cell of the most constrained lines
// (fewest unknowns), rows before columns, deterministic order.
function probeCells(P, grid, limit) {
  const { width: W, height: H } = P;
  const lines = [];
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0) lines.push([n, 0, y, first]);
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0) lines.push([n, 1, x, first]);
  }
  lines.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  const cells = [];
  const seen = new Set();
  for (const [, , , cell] of lines) {
    if (cells.length >= limit) break;
    if (!seen.has(cell)) {
      seen.add(cell);
      cells.push(cell);
    }
  }
  return cells;
}

// Count forced cells of a trial grid relative to `grid`.
function forcedCount(grid, g) {
  let n = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN && g[i] !== UNKNOWN) n++;
  return n;
}

// Probing on `grid` (changed in place): try candidate cells both ways.
// A value that contradicts is ruled out; cells both trials agree on are
// forced. Repeats while a pass moves something. `maxTrials` bounds the
// number of trial propagations, so the cost is work-bounded, not time-bound.
// Small puzzles (few unknowns) probe EVERY unknown cell, like the
// reference solver; big ones probe only the most constrained lines, since
// a full pass there would cost more than the search it saves. While
// probing, remember the most informative tried cell in P.hint, so the
// search branches on a cell both values of which force the most.
function probe(P, grid, maxTrials, maxCells) {
  let unknowns = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) unknowns++;
  const full = unknowns <= 2500;
  const candidates = full
    ? (() => {
        const cs = [];
        for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) cs.push(i);
        return cs;
      })()
    : probeCells(P, grid, maxCells);
  let trials = 0;
  let bestHint = -1;
  let bestForced = -1;
  for (let pass = 0; pass < (full ? 3 : 4); pass++) {
    let moved = false;
    for (const cell of candidates) {
      if (grid[cell] !== UNKNOWN) continue;
      if (trials + 2 > maxTrials) {
        if (bestHint >= 0) P.hint = bestHint;
        return STUCK;
      }
      trials += 2;
      const a = trialSet(P, grid, cell, FILLED);
      if (a.st === BUDGET) return BUDGET;
      if (a.st === SOLVED) {
        grid.set(a.g);
        return SOLVED;
      }
      const b = trialSet(P, grid, cell, EMPTY);
      if (b.st === BUDGET) return BUDGET;
      if (b.st === SOLVED) {
        grid.set(b.g);
        return SOLVED;
      }
      if (a.st === CONTRADICTION && b.st === CONTRADICTION) return CONTRADICTION;
      if (a.st === CONTRADICTION) {
        grid.set(b.g);
        moved = true;
        continue;
      }
      if (b.st === CONTRADICTION) {
        grid.set(a.g);
        moved = true;
        continue;
      }
      const forced = forcedCount(grid, a.g) + forcedCount(grid, b.g);
      if (forced > bestForced) {
        bestForced = forced;
        bestHint = cell;
      }
      let changed = false;
      for (let i = 0; i < grid.length; i++) {
        if (grid[i] === UNKNOWN && a.g[i] !== UNKNOWN && a.g[i] === b.g[i]) {
          grid[i] = a.g[i];
          changed = true;
        }
      }
      if (changed) {
        const [dr, dc] = allDirty(P);
        const st = propagate(P, grid, dr, dc);
        if (st !== STUCK) return st;
        moved = true;
      }
    }
    if (!moved) break;
  }
  if (bestHint >= 0) P.hint = bestHint;
  return STUCK;
}

// Branch cell: the probe hint when it is still unknown, else the first
// unknown cell of the line with the fewest unknowns.
function branchCell(P, grid) {
  if (P.hint >= 0 && grid[P.hint] === UNKNOWN) {
    const cell = P.hint;
    P.hint = -1;
    return cell;
  }
  P.hint = -1;
  const { width: W, height: H } = P;
  let best = -1;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  return best;
}

const MAX_DEPTH = 3000;

function dfs(P, grid, depth) {
  if (depth >= MAX_DEPTH) {
    P.aborted = true;
    return null;
  }
  P.cost += 10;
  P.nodes++;
  if (P.cost > P.budget) {
    P.aborted = true;
    return null;
  }
  const pst = probe(P, grid, depth === 0 ? 12000 : 6000, depth === 0 ? 48 : 24);
  if (pst === BUDGET) {
    P.aborted = true;
    return null;
  }
  if (pst === CONTRADICTION) return null;
  if (pst === SOLVED) return grid;
  const cell = branchCell(P, grid);
  if (cell < 0) return verify(P, grid) ? grid : null;
  for (const v of [FILLED, EMPTY]) {
    const g = grid.slice();
    g[cell] = v;
    const { width: W, height: H } = P;
    const dr = new Uint8Array(H);
    const dc = new Uint8Array(W);
    dr[(cell / W) | 0] = 1;
    dc[cell % W] = 1;
    const st = propagate(P, g, dr, dc);
    if (st === BUDGET) {
      P.aborted = true;
      return null;
    }
    if (st === CONTRADICTION) continue;
    if (st === SOLVED) return g;
    const r = dfs(P, g, depth + 1);
    if (r) return r;
    if (P.aborted) return null;
  }
  return null;
}

// Cost budget per puzzle, in work units (line solves + propagations +
// probe trials + search nodes). Mid-size puzzles (like the 44x43) are
// solved with ~130k units, so they get a comfortable 200k. The 60-70
// puzzles need far more than any affordable budget with this search, so
// they get a token 120k: enough to try, small enough that four of them
// cannot eat the whole 60 s wall. The budget is a work count, never a
// clock reading, so the cutoff is identical on every run and on every
// machine.
function budgetFor(cells) {
  return cells <= 2500 ? 200000 : 120000;
}

function solvePuzzle(puzzle) {
  const { width: W, height: H } = puzzle;
  const P = makeProblem(puzzle, budgetFor(W * H));
  const grid = new Int8Array(W * H);
  const [dr, dc] = allDirty(P);
  const st = propagate(P, grid, dr, dc);
  if (st === SOLVED) return { grid, P, solved: true };
  if (st === CONTRADICTION || st === BUDGET) return { grid, P, solved: false };
  const sol = dfs(P, grid, 0);
  if (sol) return { grid: sol, P, solved: true };
  return { grid, P, solved: false };
}

function gridText(puzzle, grid) {
  const { width: W, height: H } = puzzle;
  const out = [];
  for (let y = 0; y < H; y++) {
    let row = '';
    for (let x = 0; x < W; x++) row += grid[y * W + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const DEBUG = process.env.NONOGRAM_DEBUG === '1';

for (const id of readdirSync(I).sort()) {
  const puzzle = parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const { grid, P, solved } = solvePuzzle(puzzle);
  if (DEBUG) {
    process.stderr.write(`${id}: ${puzzle.width}x${puzzle.height} solved=${solved} cost=${P.cost} solves=${P.solves} nodes=${P.nodes}\n`);
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
}
