// Faster drop-in for makefun-diff 1.0.0.
//
// Returns byte-identical patches to makefun-diff 1.0.0 for every input:
// the same lines, the same common prefix/suffix trim, the same greedy
// Myers search (deletion preferred when a deletion and an insertion reach
// the same point, no edge-diagonal pruning, every equal-line snake
// followed to its end), and the same patch format (hunks, 3 lines of
// context, "%" after a line with no trailing newline).
//
// What is faster here is only the mechanics:
//   - lines are interned to small ints (one Map per case, never shared
//     between cases), so the search compares ints, not strings;
//   - the Myers search runs over Int32Arrays with one flat trace
//     (row d starts at d*(d+1)/2, values stored as x+1, 0 = undefined),
//     grown by doubling, never one allocation per d;
//   - the edit script is recovered by walking that trace backwards,
//     re-applying the vendor's own tie-break and guards at every step
//     and stopping each snake at the landing point the forward pass
//     computed, so the recovered script is the forward pass's script;
//   - patch lines are sliced lazily from the original texts.
//
// No patience/histogram/bit-parallel shortcut is used: those produce a
// different (if equally short) script, which would fail the gate.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** Intern one text's lines: ids, the split parts, and per-line terminator flags. */
function intern(text, map, next) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const n = last + (parts[last] !== '' ? 1 : 0);
  const ids = new Int32Array(n);
  let id = next.value;
  for (let i = 0; i < last; i++) {
    const p = parts[i];
    let base = map.get(p);
    if (base === undefined) {
      base = id++;
      map.set(p, base);
    }
    ids[i] = base * 2 + 1;
  }
  if (parts[last] !== '') {
    const p = parts[last];
    let base = map.get(p);
    if (base === undefined) {
      base = id++;
      map.set(p, base);
    }
    ids[last] = base * 2;
  }
  next.value = id;
  return { ids, parts, last, maxId: id * 2 + 1 };
}

/**
 * The edit script of A[0..N) into B[0..M), as [kind, count] runs in
 * forward order, following the vendor's greedy Myers exactly.
 */
function myersRuns(A, B, N, M, wide) {
  // Flat trace: row d holds d+1 entries starting at d*(d+1)/2.
  // Sized for D <= 4096 without growing; grown by doubling after that.
  // Narrow (Uint16) trace when x+1 always fits (N, M <= 65000).
  let cap = 8400000;
  let T = wide ? new Int32Array(cap) : new Uint16Array(cap);
  let D = -1;
  let kEnd = 0;

  // d = 0: the snake from the start.
  let x = 0;
  let y = 0;
  while (x < N && y < M && A[x] === B[y]) {
    x++;
    y++;
  }
  T[0] = x + 1;
  if (x >= N && y >= M) {
    D = 0;
    kEnd = 0;
  } else {
    outer: for (let d = 1; ; d++) {
      const base = (d * (d + 1)) / 2;
      if (base + d + 1 > cap) {
        const grown = wide ? new Int32Array(cap * 2) : new Uint16Array(cap * 2);
        grown.set(T);
        T = grown;
        cap *= 2;
      }
      const prevBase = ((d - 1) * d) / 2;
      // Sliding window over the previous row: one trace load per cell.
      let w = base;
      let r = prevBase;
      let del = 0;
      let ins = T[r++];
      for (let j = 0, k = -d; j <= d; j++, k += 2) {
        const delPrev = del;
        const insPrev = ins;
        del = ins;
        ins = j + 1 < d ? T[r++] : 0;
        // Vendor guards, in x-coordinates (stored value = x + 1):
        // deletion needs the previous point to have an old line left;
        // insertion needs it to have a new line left. Invalid
        // candidates land at -1 and lose the choice below.
        const dl = delPrev !== 0 && delPrev <= N ? delPrev : -1;
        const il = insPrev !== 0 && insPrev - 1 - k <= M ? insPrev - 1 : -1;
        if (dl < 0 && il < 0) {
          T[w++] = 0;
          continue;
        }
        // Vendor tie-break on the landing point (before the snake):
        // deletion lands at prevX + 1 = delPrev, insertion at prevX =
        // insPrev - 1; the deletion wins when both land on one point.
        const lx = dl >= il ? dl : il;
        let xx = lx;
        let yy = xx - k;
        while (xx < N && yy < M && A[xx] === B[yy]) {
          xx++;
          yy++;
        }
        T[w++] = xx + 1;
        if (xx >= N && xx - k >= M) {
          D = d;
          kEnd = k;
          break outer;
        }
      }
    }
  }

  // Walk the trace backwards, re-applying the same choice at each step.
  const rev = [];
  let xx = N;
  let yy = M;
  let k = kEnd;
  for (let d = D; d > 0; d--) {
    const prevBase = ((d - 1) * d) / 2;
    const j = (k + d) / 2;
    const delPrev = j > 0 ? T[prevBase + j - 1] : 0;
    const insPrev = j < d ? T[prevBase + j] : 0;
    const delValid = delPrev !== 0 && delPrev - 1 < N;
    const insValid = insPrev !== 0 && insPrev - 1 - k <= M;
    let isDel;
    let lx;
    let px;
    let py;
    if (delValid && (!insValid || delPrev >= insPrev - 1)) {
      isDel = true;
      lx = delPrev;
      px = delPrev - 1;
      py = px - (k - 1);
    } else {
      isDel = false;
      lx = insPrev - 1;
      px = insPrev - 1;
      py = px - (k + 1);
    }
    // The snake at this step runs from the landing point to (xx, yy);
    // stop exactly at the landing point, never past it.
    const snake = xx - lx;
    if (snake > 0) rev.push([KEEP, snake]);
    rev.push([isDel ? DELETE : INSERT, 1]);
    xx = px;
    yy = py;
    k = isDel ? k - 1 : k + 1;
  }
  const x0 = T[0] - 1;
  if (x0 > 0) rev.push([KEEP, x0]);

  // Reverse into forward order, merging runs of one kind.
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const r = rev[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === r[0]) last[1] += r[1];
    else runs.push([r[0], r[1]]);
  }
  return runs;
}

/** A patch line: its op, the line, a newline, and "%" when it had none. */
function written(op, part, term) {
  return term ? op + part + '\n' : op + part + '\n%\n';
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const map = new Map();
  const next = { value: 0 };
  const a0 = intern(input.old, map, next);
  const b0 = intern(input.new, map, next);
  // Narrow ids halve the traffic of the search when they fit in 16 bits.
  const wide = a0.maxId > 65535 || b0.maxId > 65535 || a0.ids.length > 65000 || b0.ids.length > 65000;
  const a = wide ? a0 : { ids: Uint16Array.from(a0.ids), parts: a0.parts, last: a0.last };
  const b = wide ? b0 : { ids: Uint16Array.from(b0.ids), parts: b0.parts, last: b0.last };
  const n = a.ids.length;
  const m = b.ids.length;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a.ids[prefix] === b.ids[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a.ids[n - 1 - suffix] === b.ids[m - 1 - suffix]) suffix++;

  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  const N = n - prefix - suffix;
  const M = m - prefix - suffix;
  if (N > 0 || M > 0) {
    const mid = myersRuns(
      a.ids.subarray(prefix, prefix + N),
      b.ids.subarray(prefix, prefix + M),
      N,
      M,
      wide,
    );
    for (let i = 0; i < mid.length; i++) runs.push(mid[i]);
  } else if (N === 0 && M === 0) {
    // Identical middle: no runs (the initial snake covered it).
  }
  if (suffix > 0) runs.push([KEEP, suffix]);

  // The change runs: each a stretch of deletions and insertions between
  // two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let i = 0; i < runs.length; i++) {
    const r = runs[i];
    if (r[0] === KEEP) {
      o += r[1];
      p += r[1];
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r[0] === DELETE) {
      c.dels += r[1];
      o += r[1];
      deleted += r[1];
    } else {
      c.ins += r[1];
      p += r[1];
      inserted += r[1];
    }
  }

  // The hunks: change runs at most 6 kept lines apart share one.
  const hunks = [];
  for (let i = 0; i < changes.length; i++) {
    const c = changes[i];
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 6) h.push(c);
    else hunks.push([c]);
  }

  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (let hi = 0; hi < hunks.length; hi++) {
    const h = hunks[hi];
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = first.o - 3 < 0 ? 0 : first.o - 3;
    const newStart = first.p - (first.o - oldStart);
    const after = n - (last.o + last.dels) < 3 ? n - (last.o + last.dels) : 3;
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (let ci = 0; ci < h.length; ci++) {
      const c = h[ci];
      for (; at < c.o; at++) out.push(written('=', a.parts[at], at < a.last));
      for (let i = 0; i < c.dels; i++) out.push(written('-', a.parts[c.o + i], c.o + i < a.last));
      for (let i = 0; i < c.ins; i++) out.push(written('+', b.parts[c.p + i], c.p + i < b.last));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', a.parts[at], at < a.last));
  }
  return out.join('');
}
