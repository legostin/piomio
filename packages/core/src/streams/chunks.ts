// A series' points as chunk rows (stream_chunks): a row is a run of points with their summary, `data` the points
// packed. Pure: store.ts reads and writes the rows.

/** A point: when (epoch ms) and its value. */
export type Pt = [at: number, value: number];
/** A step of a chart: its beginning, and the least, mean and greatest of its `n` points. */
export type Bucket = [at: number, min: number, avg: number, max: number, n: number];

/** A row closes at this many points, or when a point comes this long after its first. */
export const CHUNK_POINTS = 240;
export const CHUNK_SPAN_MS = 86_400_000;

export interface ChunkSummary {
  n: number;
  min: number;
  max: number;
  sum: number;
  lastAt: number;
  last: number;
}

/** Where a point at `at` goes in sorted `points`: the first index whose time is not before it. */
function place(points: Pt[], at: number): number {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid][0] < at) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Points sorted by time, one per time: a point at a time that has one replaces it. A new list. */
export function insert(points: Pt[], p: Pt): Pt[] {
  const i = place(points, p[0]);
  const next = points.slice();
  if (i < next.length && next[i][0] === p[0]) next[i] = p;
  else next.splice(i, 0, p);
  return next;
}

/** `points` is not empty. */
export function summary(points: Pt[]): ChunkSummary {
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  for (const [, v] of points) {
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
  }
  const end = points[points.length - 1];
  return { n: points.length, min, max, sum, lastAt: end[0], last: end[1] };
}

/** JSON `[[offsets from start, ms], [values]]`. */
export function pack(start: number, points: Pt[]): string {
  return JSON.stringify([points.map((p) => p[0] - start), points.map((p) => p[1])]);
}

/** A row nobody can read (cut short, not this shape) is no points: one bad row does not take the chart with it. */
export function unpack(start: number, data: string): Pt[] {
  try {
    const [offsets, values] = JSON.parse(data) as [unknown, unknown];
    if (!Array.isArray(offsets) || !Array.isArray(values) || offsets.length !== values.length) return [];
    const out: Pt[] = [];
    for (let i = 0; i < offsets.length; i++) {
      if (typeof offsets[i] !== "number" || typeof values[i] !== "number") return [];
      out.push([start + offsets[i], values[i]]);
    }
    return out;
  } catch {
    return [];
  }
}

/** `buckets` equal steps over [from, to), each fed `(at, min, max, sum, n)` groups; empty steps are left out. */
function gather(from: number, to: number, buckets: number, feed: (add: (at: number, min: number, max: number, sum: number, n: number) => void) => void): Bucket[] {
  const count = Math.max(1, Math.floor(buckets));
  const step = (to - from) / count;
  if (!(step > 0)) return [];
  const acc: Array<{ min: number; max: number; sum: number; n: number } | undefined> = new Array(count);
  feed((at, min, max, sum, n) => {
    if (at < from || at >= to || n <= 0) return;
    const i = Math.min(count - 1, Math.floor((at - from) / step));
    const b = acc[i];
    if (!b) acc[i] = { min, max, sum, n };
    else {
      if (min < b.min) b.min = min;
      if (max > b.max) b.max = max;
      b.sum += sum;
      b.n += n;
    }
  });
  const out: Bucket[] = [];
  for (let i = 0; i < count; i++) {
    const b = acc[i];
    if (b) out.push([from + i * step, b.min, b.sum / b.n, b.max, b.n]);
  }
  return out;
}

/** `buckets` equal steps over [from, to); a bucket's `at` is its step's beginning; empty steps are left out. */
export function bucketize(points: Pt[], from: number, to: number, buckets: number): Bucket[] {
  return gather(from, to, buckets, (add) => {
    for (const [at, v] of points) add(at, v, v, v, 1);
  });
}

/** The same from rows' summaries alone (each row counted at its start), for ranges too long to unpack. */
export function bucketizeRows(rows: Array<{ start: number } & ChunkSummary>, from: number, to: number, buckets: number): Bucket[] {
  return gather(from, to, buckets, (add) => {
    for (const r of rows) add(r.start, r.min, r.max, r.sum, r.n);
  });
}
