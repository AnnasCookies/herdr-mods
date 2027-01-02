// Pure line-based diff for artifact-preview Source Edit mode.
// Trims common prefix and suffix, computes an exact line LCS (Myers shortest edit script),
// and bounds the work of finding separate changes in the remaining lines.

export const MAX_DIFF_LINES = 5000;

function splitLines(text) {
  const s = String(text ?? "");
  return s === "" ? [] : s.split("\n");
}

const MAX_MYERS_D = 1500;

/**
 * Myers O((N+M)D) shortest edit script over line slices `a` and `b`.
 * Returns an array of ops: `{ type: "equal" | "delete" | "insert", aIdx, bIdx }`,
 * or `null` when the edit distance exceeds `MAX_MYERS_D` (caller falls back to one hunk).
 */
function myersOps(a, b) {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, MAX_MYERS_D);
  const offset = max;
  const v = new Int32Array(2 * max + 1);
  const trace = [];

  let foundD = -1;
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice(offset - d, offset + d + 1));
    for (let k = -d; k <= d; k += 2) {
      let x;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1];
      } else {
        x = v[offset + k - 1] + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
    if (foundD >= 0) break;
  }

  if (foundD < 0) return null;

  const ops = [];
  let x = n;
  let y = m;
  for (let d = foundD; d > 0; d--) {
    const prev = trace[d];
    const k = x - y;
    let prevK;
    if (k === -d || (k !== d && prev[d + k - 1] < prev[d + k + 1])) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = prev[d + prevK];
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      ops.push({ type: "equal", aIdx: x - 1, bIdx: y - 1 });
      x--;
      y--;
    }
    if (x === prevX) {
      ops.push({ type: "insert", aIdx: x, bIdx: y - 1 });
      y--;
    } else {
      ops.push({ type: "delete", aIdx: x - 1, bIdx: y });
      x--;
    }
  }
  while (x > 0 && y > 0) {
    ops.push({ type: "equal", aIdx: x - 1, bIdx: y - 1 });
    x--;
    y--;
  }
  ops.reverse();
  return ops;
}

/**
 * Computes exact before/after line hunks turning `a` into `b`.
 * Large pastes use one exact replacement of the changed span.
 */
export function hunks(a, b) {
  const srcA = String(a ?? "");
  const srcB = String(b ?? "");
  if (srcA === srcB) return { ok: true, hunks: [] };

  const aLines = splitLines(srcA);
  const bLines = splitLines(srcB);

  let prefix = 0;
  const minLen = Math.min(aLines.length, bLines.length);
  while (prefix < minLen && aLines[prefix] === bLines[prefix]) prefix++;

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    aLines[aLines.length - 1 - suffix] === bLines[bLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const midA = aLines.slice(prefix, aLines.length - suffix);
  const midB = bLines.slice(prefix, bLines.length - suffix);

  if (midA.length === 0 && midB.length === 0) return { ok: true, hunks: [] };

  // Pure inserts and deletes are already a single hunk. Avoid allocating a
  // Myers trace for them or walking an unbounded changed section.
  const simple = !midA.length || !midB.length || Math.max(midA.length, midB.length) > MAX_DIFF_LINES
    || Math.abs(midA.length - midB.length) > MAX_MYERS_D;
  const ops = simple ? null : myersOps(midA, midB);
  const rawRanges = [];
  if (!ops) {
    rawRanges.push({
      aStart: prefix,
      aEnd: prefix + midA.length,
      bStart: prefix,
      bEnd: prefix + midB.length,
    });
  } else {
    let i = 0;
    while (i < ops.length) {
      if (ops[i].type === "equal") {
        i++;
        continue;
      }
      let aStart = null;
      let bStart = null;
      let delCount = 0;
      let insCount = 0;
      while (i < ops.length && ops[i].type !== "equal") {
        const op = ops[i];
        if (aStart === null) aStart = prefix + op.aIdx;
        if (bStart === null) bStart = prefix + op.bIdx;
        if (op.type === "delete") delCount++;
        else if (op.type === "insert") insCount++;
        i++;
      }
      rawRanges.push({
        aStart: aStart ?? prefix,
        aEnd: (aStart ?? prefix) + delCount,
        bStart: bStart ?? prefix,
        bEnd: (bStart ?? prefix) + insCount,
      });
    }
  }

  // Widen ambiguous hunks (pure insert, pure delete, or blank-line-only changes) with 1 line of
  // surrounding context so blank-line inserts/deletes and empty-line edits are never identical.
  const widened = rawRanges.map((r) => {
    const delLines = aLines.slice(r.aStart, r.aEnd);
    const insLines = bLines.slice(r.bStart, r.bEnd);
    const ambiguous =
      delLines.length === 0 ||
      insLines.length === 0 ||
      delLines.every((l) => l === "") ||
      insLines.every((l) => l === "");
    if (!ambiguous) return { ...r };
    const ctxBefore = r.aStart > 0 && r.bStart > 0 ? 1 : 0;
    const ctxAfter = r.aEnd < aLines.length && r.bEnd < bLines.length ? 1 : 0;
    return {
      aStart: r.aStart - ctxBefore,
      aEnd: r.aEnd + ctxAfter,
      bStart: r.bStart - ctxBefore,
      bEnd: r.bEnd + ctxAfter,
    };
  });

  // Merge any widened ranges that touch or overlap.
  const merged = [];
  for (const r of widened) {
    const prev = merged.at(-1);
    if (prev && r.aStart <= prev.aEnd && r.bStart <= prev.bEnd) {
      prev.aEnd = Math.max(prev.aEnd, r.aEnd);
      prev.bEnd = Math.max(prev.bEnd, r.bEnd);
    } else {
      merged.push({ ...r });
    }
  }

  const result = merged.map((r) => {
    const beforeLines = aLines.slice(r.aStart, r.aEnd);
    const afterLines = bLines.slice(r.bStart, r.bEnd);
    const startLine = r.aStart + 1;
    const endLine = beforeLines.length > 0 ? startLine + beforeLines.length - 1 : startLine;
    return {
      line: startLine,
      endLine,
      before: beforeLines.join("\n"),
      after: afterLines.join("\n"),
      beforeLines,
      afterLines,
    };
  });

  return { ok: true, hunks: result };
}
