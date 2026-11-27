// A faster drop-in for makefun-diff 1.0.0: run(input) returns exactly the patch
// makefun-diff 1.0.0 returns for { old, new }, as one JSON string, but computed
// with integer line ids and typed arrays instead of per-step objects.
//
// The rule, restated from the makefun-diff header: a text is cut after every
// "\n" (the only separator; a "\r" is part of its line) and a last line with no
// "\n" is a line too; two lines are equal only when they are the same code
// units, newline or its absence included. The common prefix of lines is kept,
// then the common suffix of the lines left; between them, Myers's greedy
// search from the first lines, which keeps on each diagonal the path reaching
// furthest into the old text and, when a deletion and an insertion reach the
// same point, the deletion's, never moves past either text's end, prunes no
// edge diagonal, and follows every run of lines equal in both as far as it
// goes; the first path to reach both ends is the script. The patch is a line
// "makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I", then each hunk's
// line "@ os ol ns nl" and one line per line it covers, "=" and the line if
// kept, "-" if deleted, "+" if inserted; each run of changes lists its
// deletions before its insertions and shows up to 3 kept lines before and
// after it, and two runs at most 6 kept lines apart share a hunk. A line that
// ends its text with no newline is written with one and followed by a line
// "%". Identical texts are the first line alone.
//
// Speed comes from three places. Lines are interned to small integers once,
// so every comparison in the search is one Int32Array load and one integer
// compare. The search keeps every diagonal's furthest point in one flat
// Int32Array, one row per edit count, and stores no path objects at all: the
// script is recovered afterwards by walking the rows back down with the same
// deletion-preferred choice the forward search made. And the patch is built
// as an array of string chunks joined once, so no line is ever copied into a
// fresh string just to carry its op.

/** The patch's first word. */
export const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
export const CONTEXT = 3;

/** Run kinds, as small integers. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** The op characters the patch writes for each kind. */
const OPS = ['=', '-', '+'];

/** How many lines a text holds: one per "\n", plus a last line when the text does not end in one. */
function countLines(text) {
  let n = 0;
  let at = -1;
  while ((at = text.indexOf('\n', at + 1)) !== -1) n++;
  if (text.length > 0 && text.charCodeAt(text.length - 1) !== 10) n++;
  return n;
}

/**
 * The edit script of the middle slices, as runs [{ kind, count }] in order.
 * a and b hold the interned line ids of the two texts; the slices are
 * a[a0 .. a0+n) and b[b0 .. b0+m), already stripped of their common prefix
 * and suffix, so the first lines differ (or a slice is empty).
 */
/**
 * The forward half of the greedy search: the furthest point of every
 * diagonal, rows 0..D in one flat array (row d starts at d*(d+1)/2 and holds
 * d+1 entries, diagonal k = 2*j - d at index j). Returns { D, vs }: D the
 * fewest edits, or -1 when no path reaches both ends within G rows.
 *
 * With full false, only the cone around the finished path is computed: at
 * row d, the diagonals within G - d of kEnd, the diagonal the finished path
 * ends on. A diagonal's furthest point depends only on the previous row's
 * neighbours, which lie one step closer to kEnd, so the cone is closed under
 * the search and its values are the full search's; the finished path stays
 * inside it too, so the backtrack reads nothing outside it. G is a guess at
 * the edit count (from the caller); when it falls short the caller runs the
 * full search, which is this same loop over every diagonal.
 */
function forwardSearch(A, B, n, m, kEnd, absEnd, G, full) {
  // A diagonal the search never reached. It is the largest Smi, so it stays
  // a small integer in every compare below (a larger value would turn the
  // furthest points into heap numbers and deopt the loop), and it is larger
  // than any line count, so it fails every bounds check as "no candidate".
  const SENT = 0x3fffffff;
  // The rows, one flat array, growing by doubling. The growth is inlined in
  // the row loop, not a closure, so vs stays a plain local in the hot loop.
  let cap = 1 << 22;
  let vs = new Int32Array(cap);
  let used = 0;

  // d = 0: the snake from the first lines, as far as equal lines run.
  let x = 0;
  const lim0 = n < m ? n : m;
  while (x < lim0 && A[x] === B[x]) x++;
  vs[0] = x;
  used = 1;
  if (x === n && x === m) return { D: 0, vs };

  let ro = 0; // row d - 1 starts here; row d starts at ro + d
  for (let d = 1; d <= G; d++) {
    if (ro + d + d + 1 > cap) {
      let nc = cap;
      while (nc < ro + d + d + 1) nc *= 2;
      const nv = new Int32Array(nc);
      nv.set(vs.subarray(0, used));
      vs = nv;
      cap = nc;
    }
    const po = ro;
    ro += d;
    used = ro + d + 1;
    // This row's diagonals: every one in full mode, the cone's in cone mode.
    // The cone's bounds are the finished diagonal's distance G - d, clamped
    // to the row and moved to the row's parity; an empty row means the guess
    // fell short, and the caller runs the full search.
    let jLo;
    let jHi;
    if (full) {
      jLo = 0;
      jHi = d;
    } else {
      let kLo = kEnd - (G - d);
      if (kLo < -d) kLo = -d;
      if (((kLo - d) & 1) !== 0) kLo++;
      let kHi = kEnd + (G - d);
      if (kHi > d) kHi = d;
      if (((kHi - d) & 1) !== 0) kHi--;
      jLo = (kLo + d) >> 1;
      jHi = (kHi + d) >> 1;
      if (jLo > jHi) return { D: -1, vs };
    }
    // The two candidates of diagonal j: a deletion from V[d-1][j-1], an
    // insertion from V[d-1][j]. The right one of this step is the down one
    // of the next, so it is carried, not reloaded; at the row's edges one
    // candidate is missing, and the sentinel stands for it.
    let right = jLo < d ? vs[po + jLo] : SENT;
    let down = jLo > 0 ? vs[po + jLo - 1] : SENT;
    // k and yLim advance by 2 per diagonal, so they are carried, not recomputed.
    for (let j = jLo, k = 2 * jLo - d, yLim = m + k + 1; j <= jHi; j++, k += 2, yLim += 2) {
      let px;
      if (down < n && right < yLim) {
        // Both candidates reach: the deletion when it reaches at least as far.
        px = down + 1 >= right ? down + 1 : right;
      } else if (down < n) {
        px = down + 1;
      } else if (right < yLim) {
        px = right;
      } else {
        vs[ro + j] = SENT;
        down = right;
        right = j + 1 < d ? vs[po + j + 1] : SENT;
        continue;
      }
      // The snake: every run of lines equal in both, as far as it goes.
      while (px < n && px - k < m && A[px] === B[px - k]) px++;
      vs[ro + j] = px;
      down = right;
      // The right candidate of the next diagonal, V[d-1][j+1]; at the row's
      // right edge there is none. (Past the row's last diagonal the value is
      // never used, so no second condition is needed.)
      right = j + 1 < d ? vs[po + j + 1] : SENT;
    }
    // The finished path ends on kEnd, at this row's index (kEnd + d) / 2.
    if (d >= absEnd && ((kEnd + d) & 1) === 0 && vs[ro + ((kEnd + d) >> 1)] === n) {
      return { D: d, vs };
    }
  }
  return { D: -1, vs };
}

/**
 * The edit script of the middle slices, as runs [{ kind, count }] in order.
 * a and b hold the interned line ids of the two texts; the slices are
 * a[a0 .. a0+n) and b[b0 .. b0+m), already stripped of their common prefix
 * and suffix, so the first lines differ (or a slice is empty). guess is a
 * lower bound on the edit count the caller counted from lines that occur in
 * only one text; the cone is tried at 2.2 times it before the full search.
 */
function editRuns(a, a0, n, b, b0, m, guess) {
  // The middle slices, as views so the snake indexes from zero.
  const A = a.subarray(a0, a0 + n);
  const B = b.subarray(b0, b0 + m);
  // A diagonal the search never reached (the largest Smi, as above).
  const SENT = 0x3fffffff;
  // The diagonal the finished path must end on: x = n and y = m means k = n - m.
  const kEnd = n - m;
  const absEnd = kEnd < 0 ? -kEnd : kEnd;
  const G0 = Math.max(Math.ceil(guess * 2.2), absEnd);
  let found = forwardSearch(A, B, n, m, kEnd, absEnd, G0, false);
  if (found.D === -1) found = forwardSearch(A, B, n, m, kEnd, absEnd, n + m, true);
  const D = found.D;
  const vs = found.vs;
  if (D === -1) throw new Error('makefun-diff: the search ended without reaching both ends');
  if (D === 0) return [];

  // Walk the rows back down, remaking at each step the choice the forward
  // search made, and collect the script's segments in reverse.
  const segKind = [];
  const segCount = [];
  let x = n;
  let y = m;
  for (let d = D; d >= 1; d--) {
    const k = x - y;
    const po = ((d - 1) * d) >> 1;
    const down = k > -d ? vs[po + ((k + d - 2) >> 1)] : SENT;
    const right = k < d ? vs[po + ((k + d) >> 1)] : SENT;
    const canDel = down < n;
    const canIns = right < m + k + 1;
    let xPre;
    let kind;
    if (canDel && (!canIns || down + 1 >= right)) {
      xPre = down + 1;
      kind = DELETE;
    } else {
      xPre = right;
      kind = INSERT;
    }
    if (x > xPre) {
      segKind.push(KEEP);
      segCount.push(x - xPre);
    }
    segKind.push(kind);
    segCount.push(1);
    if (kind === DELETE) {
      x = down;
      y = down - (k - 1);
    } else {
      x = right;
      y = right - (k + 1);
    }
  }
  // The d = 0 snake, from the first lines to where the first edit starts.
  if (x > 0) {
    segKind.push(KEEP);
    segCount.push(x);
  }

  // Reverse the segments into runs, merging neighbours of one kind.
  const runs = [];
  for (let i = segKind.length - 1; i >= 0; i--) {
    const kind = segKind[i];
    const count = segCount[i];
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  }
  return runs;
}

/** make.fun's own patch of input.old into input.new (the header's rule). */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const oldText = input.old;
  const newText = input.new;

  // Identical texts are the first line alone.
  if (oldText === newText) {
    const n = countLines(oldText);
    return `${FORMAT} old=${n} new=${n} hunks=0 deleted=0 inserted=0\n`;
  }

  // Intern every line to a small integer, once per case. A line's identity
  // is its text plus whether it ends with "\n", so terminated lines and a
  // bare last line with the same text intern apart. linePart holds the text
  // without its "\n"; lineNL says whether one followed.
  const intern = new Map();
  const bareIntern = new Map();
  const linePart = [];
  const lineNL = [];
  const tokenize = (text) => {
    const parts = text.split('\n');
    const last = parts.length - 1;
    const nLines = parts[last] === '' ? last : last + 1;
    const ids = new Int32Array(nLines);
    for (let i = 0; i < last; i++) {
      const p = parts[i];
      let id = intern.get(p);
      if (id === undefined) {
        id = linePart.length;
        intern.set(p, id);
        linePart.push(p);
        lineNL.push(1);
      }
      ids[i] = id;
    }
    if (nLines > last) {
      const p = parts[last];
      let id = bareIntern.get(p);
      if (id === undefined) {
        id = linePart.length;
        bareIntern.set(p, id);
        linePart.push(p);
        lineNL.push(0);
      }
      ids[last] = id;
    }
    return ids;
  };
  const a = tokenize(oldText);
  const b = tokenize(newText);
  const n = a.length;
  const m = b.length;

  // The lines that occur in only one text: each needs at least one edit, so
  // their count bounds the edit count from below and sizes the search's cone.
  const seenNew = new Uint8Array(linePart.length);
  for (let i = 0; i < m; i++) seenNew[b[i]] = 1;
  const seenOld = new Uint8Array(linePart.length);
  let guess = 0;
  for (let i = 0; i < n; i++) {
    if (seenNew[a[i]] === 0) guess++;
    seenOld[a[i]] = 1;
  }
  for (let i = 0; i < m; i++) if (seenOld[b[i]] === 0) guess++;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...editRuns(a, prefix, n - prefix - suffix, b, prefix, m - prefix - suffix, guess));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  // The patch, as chunks joined once. A line is its op, its text, and its
  // "\n"; a line that ends its text with no newline is written with one and
  // followed by a line "%".
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  const emit = (kind, id) => {
    out.push(OPS[kind], linePart[id]);
    out.push(lineNL[id] === 1 ? '\n' : '\n%\n');
  };
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) emit(KEEP, a[at]);
      for (let i = 0; i < c.dels; i++) emit(DELETE, a[c.o + i]);
      for (let i = 0; i < c.ins; i++) emit(INSERT, b[c.p + i]);
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) emit(KEEP, a[at]);
  }
  return out.join('');
}
