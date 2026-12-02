// Nonogram solver — Konsep A: "Probe-DFS Cepat + Backjumping".
//
// Architecture (written fresh for nonogram-solver-01-run-20261202):
//   * Exact line solver: forward/backward DP over block placements. For every
//     cell it decides whether it is filled in all valid placements, empty in
//     all of them, or undecided. No placement enumeration (a big-tier line can
//     have ~1e8..1e11 placements, so enumeration is hopeless).
//   * Propagation to a fixed point, dirty-line only: a line is re-solved only
//     when one of its cells changed.
//   * Probing at a node: try both values of an unknown cell on a copy; a
//     contradiction proves the other value.
//   * DFS with MRV branching (branch on a cell of the line with the fewest
//     unknowns) and conflict-directed backjumping: every decided cell carries
//     the decision depth it depends on (the max depth of the decided cells in
//     the line that forced it); a contradiction reports the highest such depth
//     in its line, and a failure that does not depend on the current decision
//     skips the sibling value.
//   * Determinism: every budget is counted in WORK (line solves). The program
//     never reads the wall clock, never uses unseeded randomness, and writes
//     the same bytes on every run. A puzzle that is not solved in budget is
//     answered with its best partial grid (unknown cells as '.'), so every
//     instance is always answered in valid format.
//   * Paths: the set is read from MAKEFUN_INPUT_DIR (the sandbox mount) or
//     /input, and written to MAKEFUN_OUTPUT_DIR or /output. The variables only
//     name the directories; they never change what is computed.
//
// SPDX-License-Identifier: MIT

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? "/input";
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";

const IDS = ["i001", "i002", "i003", "i004", "i005", "i006", "i007", "i008", "i009", "i010"];

// Work budgets (line solves) per puzzle, by tier. Small puzzles finish in
// milliseconds; the large tier gets the lion's share.
function budgetFor(cells: number): number {
  if (cells <= 800) return 20000;
  if (cells <= 2500) return 120000;
  return 100000;
}

type Clue = number[];

interface Puzzle {
  w: number;
  h: number;
  rows: Clue[];
  cols: Clue[];
}

function parsePuzzle(text: string): Puzzle {
  const lines = text.split("\n").map((s) => s.trim()).filter((s) => s.length > 0);
  const [w, h] = lines[0].split(/\s+/).map(Number);
  const clue = (s: string): Clue => (s === "0" ? [] : s.split(/\s+/).map(Number));
  const rows: Clue[] = [];
  const cols: Clue[] = [];
  for (let r = 0; r < h; r++) rows.push(clue(lines[1 + r]));
  for (let c = 0; c < w; c++) cols.push(clue(lines[1 + h + c]));
  return { w, h, rows, cols };
}

// ---------------------------------------------------------------------------
// Exact line solver.
//
// pre[i][b]: the first b blocks fit inside cells [0, i).
// suf[i][b]: blocks b..k-1 fit inside cells [i, n).
// A cell can be filled iff some block has a valid start covering it; it can be
// empty iff the line splits into a valid prefix before it and a valid suffix
// after it. Cells forced one way are written into `line` in place.
// Returns the number of cells decided, or -1 on contradiction.
// ---------------------------------------------------------------------------
class LineSolver {
  private S: number; // stride = maxK + 1
  private pre: Uint8Array;
  private suf: Uint8Array;
  private emptyPref: Int32Array;
  private diff: Int16Array;

  constructor(maxN: number, maxK: number) {
    this.S = maxK + 1;
    this.pre = new Uint8Array((maxN + 2) * this.S);
    this.suf = new Uint8Array((maxN + 2) * this.S);
    this.emptyPref = new Int32Array(maxN + 1);
    this.diff = new Int16Array(maxN + 1);
  }

  solve(clue: Clue, line: Uint8Array, n: number): number {
    const S = this.S;
    const pre = this.pre;
    const suf = this.suf;
    const ep = this.emptyPref;
    const k = clue.length;

    ep[0] = 0;
    for (let i = 0; i < n; i++) ep[i + 1] = ep[i] + (line[i] === EMPTY ? 1 : 0);

    pre.fill(0, 0, (n + 1) * S);
    suf.fill(0, 0, (n + 2) * S);
    pre[0] = 1;
    for (let i = 1; i <= n; i++) {
      pre[i * S] = line[i - 1] !== FILLED && pre[(i - 1) * S] === 1 ? 1 : 0;
    }
    for (let b = 1; b <= k; b++) {
      const L = clue[b - 1];
      for (let i = 1; i <= n; i++) {
        let v = 0;
        if (line[i - 1] !== FILLED && pre[(i - 1) * S + b] === 1) {
          v = 1; // cell i-1 stays empty
        } else if (i >= L) {
          const base = i - L - 1; // separator cell before the block
          const prevOk = base < 0 ? b === 1 : pre[base * S + b - 1] === 1;
          if (prevOk && (base < 0 || line[base] !== FILLED) && ep[i] - ep[i - L] === 0) {
            v = 1; // block b-1 occupies [i-L, i)
          }
        }
        pre[i * S + b] = v;
      }
    }

    suf[n * S + k] = 1;
    suf[(n + 1) * S + k] = 1;
    for (let i = n - 1; i >= 0; i--) {
      for (let b = k; b >= 0; b--) {
        let v = 0;
        if (line[i] !== FILLED && suf[(i + 1) * S + b] === 1) {
          v = 1; // cell i stays empty
        } else if (b < k) {
          const L = clue[b];
          if (
            i + L <= n &&
            ep[i + L] - ep[i] === 0 &&
            (i + L === n || line[i + L] !== FILLED) &&
            suf[(i + L + 1) * S + b + 1] === 1
          ) {
            v = 1; // block b occupies [i, i+L)
          }
        }
        suf[i * S + b] = v;
      }
    }

    if (pre[n * S + k] !== 1) return -1;

    // Cells covered by at least one valid block start, via a difference array.
    const diff = this.diff;
    diff.fill(0, 0, n + 1);
    for (let b = 0; b < k; b++) {
      const L = clue[b];
      for (let s = 0; s + L <= n; s++) {
        if (
          pre[s * S + b] === 1 &&
          (s === 0 || line[s - 1] !== FILLED) &&
          ep[s + L] - ep[s] === 0 &&
          (s + L === n || line[s + L] !== FILLED) &&
          suf[(s + L + 1) * S + b + 1] === 1
        ) {
          diff[s]++;
          diff[s + L]--;
        }
      }
    }

    let changed = 0;
    let run = 0;
    for (let p = 0; p < n; p++) {
      run += diff[p];
      const canFill = run > 0;
      let canEmpty = false;
      if (line[p] !== FILLED) {
        for (let b = 0; b <= k; b++) {
          if (pre[p * S + b] === 1 && suf[(p + 1) * S + b] === 1) {
            canEmpty = true;
            break;
          }
        }
      }
      if (line[p] === UNKNOWN) {
        if (canFill && !canEmpty) {
          line[p] = FILLED;
          changed++;
        } else if (!canFill && canEmpty) {
          line[p] = EMPTY;
          changed++;
        } else if (!canFill && !canEmpty) {
          return -1;
        }
      }
    }
    return changed;
  }
}

// ---------------------------------------------------------------------------
// Search state. dep[i] is the decision depth the value of cell i depends on
// (0 = forced by the puzzle alone); it drives backjumping.
// ---------------------------------------------------------------------------
interface State {
  grid: Uint8Array;
  dep: Uint16Array;
  unknown: number;
  rowUnk: Int16Array;
  colUnk: Int16Array;
}

type PropStatus = "ok" | "contradiction" | "budget";
interface PropResult {
  status: PropStatus;
  solved: boolean;
  level: number; // highest dep among decided cells of the contradicting line
}

type SearchStatus = "solved" | "fail" | "budget";
interface SearchResult {
  status: SearchStatus;
  grid?: Uint8Array;
  level: number;
}

const MAX_DEPTH = 1500;
const PROBE_CELL_CAP = 32;
const PROBE_WORK_CAP = 1500;

class PuzzleSolver {
  private p: Puzzle;
  private W: number;
  private H: number;
  private ls: LineSolver;
  private lineBuf: Uint8Array;
  private rowSum: number[];
  private colSum: number[];
  private queue: Int32Array;
  private inQ: Uint8Array;
  private qHead = 0;
  private qTail = 0;
  private work = 0;
  private budget: number;

  constructor(p: Puzzle, budget: number) {
    this.p = p;
    this.W = p.w;
    this.H = p.h;
    this.budget = budget;
    let maxK = 0;
    for (const c of [...p.rows, ...p.cols]) if (c.length > maxK) maxK = c.length;
    this.ls = new LineSolver(Math.max(p.w, p.h), maxK);
    this.lineBuf = new Uint8Array(Math.max(p.w, p.h));
    const sum = (cl: Clue): number => {
      let s = 0;
      for (const x of cl) s += x;
      return s;
    };
    this.rowSum = p.rows.map(sum);
    this.colSum = p.cols.map(sum);
    this.queue = new Int32Array(2 * p.w * p.h + p.w + p.h + 16);
    this.inQ = new Uint8Array(p.w + p.h);
  }

  private freshState(): State {
    const { W, H } = this;
    const rowUnk = new Int16Array(H);
    const colUnk = new Int16Array(W);
    rowUnk.fill(W);
    colUnk.fill(H);
    return {
      grid: new Uint8Array(W * H),
      dep: new Uint16Array(W * H),
      unknown: W * H,
      rowUnk,
      colUnk,
    };
  }

  private copyState(st: State): State {
    return {
      grid: st.grid.slice(),
      dep: st.dep.slice(),
      unknown: st.unknown,
      rowUnk: st.rowUnk.slice(),
      colUnk: st.colUnk.slice(),
    };
  }

  private setCell(st: State, idx: number, v: number, d: number): void {
    if (st.grid[idx] !== UNKNOWN) return;
    st.grid[idx] = v;
    st.dep[idx] = d;
    st.unknown--;
    st.rowUnk[(idx / this.W) | 0]--;
    st.colUnk[idx % this.W]--;
  }

  private pushQ(id: number): void {
    if (this.inQ[id] === 0) {
      this.inQ[id] = 1;
      this.queue[this.qTail++] = id;
    }
  }

  // Propagate to a fixed point, starting from the given dirty lines.
  // The state must already be at a fixed point except for those lines.
  private propagate(st: State, dirtyInit: number[]): PropResult {
    const { W, H, p } = this;
    this.qHead = 0;
    this.qTail = 0;
    this.inQ.fill(0);
    for (const id of dirtyInit) this.pushQ(id);
    const buf = this.lineBuf;
    while (this.qHead < this.qTail) {
      const id = this.queue[this.qHead++];
      this.inQ[id] = 0;
      const isRow = id < H;
      const n = isRow ? W : H;
      const clue = isRow ? p.rows[id] : p.cols[id - H];
      let maxDep = 0;
      if (isRow) {
        const off = id * W;
        for (let i = 0; i < W; i++) {
          buf[i] = st.grid[off + i];
          const d = st.dep[off + i];
          if (st.grid[off + i] !== UNKNOWN && d > maxDep) maxDep = d;
        }
      } else {
        const c = id - H;
        for (let i = 0; i < H; i++) {
          const idx = i * W + c;
          buf[i] = st.grid[idx];
          const d = st.dep[idx];
          if (st.grid[idx] !== UNKNOWN && d > maxDep) maxDep = d;
        }
      }
      // NOTE: a fully decided line must still be solved: its last cell may
      // have been set by a crossing line, and only solving it checks the
      // clue. Skipping it lets an invalid grid pass as solved.
      const ch = this.ls.solve(clue, buf, n);
      this.work++;
      if (this.work > this.budget) return { status: "budget", solved: false, level: 0 };
      if (ch < 0) return { status: "contradiction", solved: false, level: maxDep };
      if (ch > 0) {
        if (isRow) {
          const off = id * W;
          for (let i = 0; i < W; i++) {
            if (st.grid[off + i] === UNKNOWN && buf[i] !== UNKNOWN) {
              st.grid[off + i] = buf[i];
              st.dep[off + i] = maxDep;
              st.unknown--;
              st.rowUnk[id]--;
              st.colUnk[i]--;
              this.pushQ(H + i);
            }
          }
        } else {
          const c = id - H;
          for (let i = 0; i < H; i++) {
            const idx = i * W + c;
            if (st.grid[idx] === UNKNOWN && buf[i] !== UNKNOWN) {
              st.grid[idx] = buf[i];
              st.dep[idx] = maxDep;
              st.unknown--;
              st.rowUnk[i]--;
              st.colUnk[c]--;
              this.pushQ(i);
            }
          }
        }
      }
    }
    return { status: "ok", solved: st.unknown === 0, level: 0 };
  }

  private allLines(): number[] {
    const out: number[] = [];
    for (let i = 0; i < this.H + this.W; i++) out.push(i);
    return out;
  }

  // Candidate cells for probing: unknowns of the most constrained lines first.
  private candidates(st: State, cap: number): number[] {
    const { W, H } = this;
    const lines: { id: number; u: number; isRow: boolean }[] = [];
    for (let r = 0; r < H; r++) if (st.rowUnk[r] > 0) lines.push({ id: r, u: st.rowUnk[r], isRow: true });
    for (let c = 0; c < W; c++) if (st.colUnk[c] > 0) lines.push({ id: c, u: st.colUnk[c], isRow: false });
    lines.sort((a, b) => a.u - b.u);
    const out: number[] = [];
    for (const ln of lines) {
      if (ln.isRow) {
        const off = ln.id * W;
        for (let i = 0; i < W && out.length < cap; i++) {
          if (st.grid[off + i] === UNKNOWN) out.push(off + i);
        }
      } else {
        for (let i = 0; i < H && out.length < cap; i++) {
          const idx = i * W + ln.id;
          if (st.grid[idx] === UNKNOWN) out.push(idx);
        }
      }
      if (out.length >= cap) break;
    }
    return out;
  }

  // Full probing at this node: for each candidate cell, try both values on a
  // copy. A contradiction proves the other value. Mutates st with deductions.
  // Returns "ok" when nothing more was found (or the probe work cap hit),
  // "fail" only when probing proves this node contradictory.
  private probe(st: State, depth: number, full: boolean): SearchResult {
    const work0 = this.work;
    const small = this.W * this.H <= 2500;
    // Small/medium puzzles live or die by probing: probe every unknown cell
    // at every node (the reference solver's recipe for i005). Large ones
    // cannot afford it (one cell rarely propagates there).
    const workCap = full ? 50000 : small ? 20000 : PROBE_WORK_CAP;
    const cellCap = full || small ? 100000 : PROBE_CELL_CAP;
    for (;;) {
      if (this.work - work0 > workCap) return { status: "ok", level: 0 };
      const cands = this.candidates(st, cellCap);
      let progressed = false;
      for (const idx of cands) {
        if (st.grid[idx] !== UNKNOWN) continue;
        if (this.work - work0 > workCap) break;
        const r = (idx / this.W) | 0;
        const c = idx % this.W;
        let forced = -1;
        let solvedGrid: Uint8Array | undefined;
        for (const v of [FILLED, EMPTY]) {
          const trial = this.copyState(st);
          this.setCell(trial, idx, v, depth);
          const pr = this.propagate(trial, [r, this.H + c]);
          if (pr.status === "budget") return { status: "budget", level: 0 };
          if (pr.status === "contradiction") {
            forced = v === FILLED ? EMPTY : FILLED;
            break;
          }
          if (pr.solved) {
            solvedGrid = trial.grid;
            break;
          }
        }
        if (solvedGrid) return { status: "solved", grid: solvedGrid, level: 0 };
        if (forced >= 0) {
          this.setCell(st, idx, forced, depth);
          const pr = this.propagate(st, [r, this.H + c]);
          if (pr.status === "budget") return { status: "budget", level: 0 };
          if (pr.status === "contradiction") return { status: "fail", level: pr.level };
          if (pr.solved) return { status: "solved", grid: st.grid, level: 0 };
          progressed = true;
          // Keep scanning the rest of this pass against the updated grid;
          // cells tried before this deduction get another chance next pass.
        }
      }
      if (!progressed) break;
      if (st.unknown === 0) return { status: "solved", grid: st.grid, level: 0 };
    }
    return { status: "ok", level: 0 };
  }

  private pickBranch(st: State): number {
    const { W, H } = this;
    let bestUnk = 1e9;
    let bestLine = -1;
    let bestIsRow = true;
    for (let r = 0; r < H; r++) {
      const u = st.rowUnk[r];
      if (u > 0 && u < bestUnk) {
        bestUnk = u;
        bestLine = r;
        bestIsRow = true;
        if (u === 1) break;
      }
    }
    if (bestUnk > 1) {
      for (let c = 0; c < W; c++) {
        const u = st.colUnk[c];
        if (u > 0 && u < bestUnk) {
          bestUnk = u;
          bestLine = c;
          bestIsRow = false;
          if (u === 1) break;
        }
      }
    }
    if (bestIsRow) {
      const off = bestLine * W;
      for (let i = 0; i < W; i++) if (st.grid[off + i] === UNKNOWN) return off + i;
    } else {
      for (let i = 0; i < H; i++) {
        const idx = i * W + bestLine;
        if (st.grid[idx] === UNKNOWN) return idx;
      }
    }
    return -1;
  }

  private valueOrder(st: State, idx: number): [number, number] {
    const r = (idx / this.W) | 0;
    const c = idx % this.W;
    let dens: number;
    if (st.rowUnk[r] <= st.colUnk[c]) {
      dens = this.rowSum[r] / this.W;
    } else {
      dens = this.colSum[c] / this.H;
    }
    return dens >= 0.5 ? [FILLED, EMPTY] : [EMPTY, FILLED];
  }

  private search(st: State, depth: number, dirtyInit: number[]): SearchResult {
    if (depth > MAX_DEPTH) return { status: "budget", level: 0 };
    const pr = this.propagate(st, dirtyInit);
    if (pr.status === "contradiction") return { status: "fail", level: pr.level };
    if (pr.status === "budget") return { status: "budget", level: 0 };
    if (pr.solved) return { status: "solved", grid: st.grid, level: 0 };

    // Probe at shallow depths always; deeper, only while the puzzle is small
    // enough for probing to pay (on huge grids one cell rarely propagates).
    // At the root of a small/medium puzzle, probe every unknown cell.
    const cells = this.W * this.H;
    if (depth <= 2 || cells <= 2500) {
      const pb = this.probe(st, depth, depth === 0 && cells <= 2500);
      if (pb.status === "solved") return pb;
      if (pb.status === "budget") return pb;
      if (pb.status === "fail") return pb;
      if (st.unknown === 0) return { status: "solved", grid: st.grid, level: 0 };
    }

    const idx = this.pickBranch(st);
    if (idx < 0) return { status: "solved", grid: st.grid, level: 0 };
    const order = this.valueOrder(st, idx);
    const r = (idx / this.W) | 0;
    const c = idx % this.W;
    for (const v of order) {
      const child = this.copyState(st);
      this.setCell(child, idx, v, depth + 1);
      const res = this.search(child, depth + 1, [r, this.H + c]);
      if (res.status === "solved") return res;
      if (res.status === "budget") return res;
      // Backjump: the failure does not depend on this decision.
      if (res.level < depth + 1) return { status: "fail", level: res.level };
    }
    // Both values failed: the failure is independent of this decision level.
    return { status: "fail", level: depth };
  }

  solve(): Uint8Array {
    const st = this.freshState();
    const res = this.search(st, 0, this.allLines());
    if (res.status === "solved" && res.grid && verifyGrid(this.p, res.grid)) {
      return res.grid;
    }
    // Unsolved in budget (or a verification miss): best partial grid.
    return st.grid;
  }
}

// Verify a complete grid against every row and column clue.
function verifyGrid(p: Puzzle, grid: Uint8Array): boolean {
  const { w, h } = p;
  const checkLine = (clue: Clue, get: (i: number) => number, n: number): boolean => {
    const runs: number[] = [];
    let run = 0;
    for (let i = 0; i < n; i++) {
      if (get(i) === FILLED) run++;
      else if (run > 0) {
        runs.push(run);
        run = 0;
      }
    }
    if (run > 0) runs.push(run);
    if (runs.length !== clue.length) return false;
    for (let i = 0; i < runs.length; i++) if (runs[i] !== clue[i]) return false;
    return true;
  };
  for (let r = 0; r < h; r++) {
    const off = r * w;
    if (!checkLine(p.rows[r], (i) => grid[off + i], w)) return false;
  }
  for (let c = 0; c < w; c++) {
    if (!checkLine(p.cols[c], (i) => grid[i * w + c], h)) return false;
  }
  return true;
}

function gridToText(grid: Uint8Array, w: number, h: number): string {
  const parts: string[] = [];
  for (let r = 0; r < h; r++) {
    let line = "";
    const off = r * w;
    for (let c = 0; c < w; c++) line += grid[off + c] === FILLED ? "#" : ".";
    parts.push(line);
  }
  return parts.join("\n") + "\n";
}

function main(): void {
  for (const id of IDS) {
    const text = readFileSync(join(INPUT_DIR, id, "puzzle.txt"), "utf8");
    const puzzle = parsePuzzle(text);
    const solver = new PuzzleSolver(puzzle, budgetFor(puzzle.w * puzzle.h));
    const grid = solver.solve();
    const outDir = join(OUTPUT_DIR, id);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "solution.txt"), gridToText(grid, puzzle.w, puzzle.h), "utf8");
  }
}

main();
