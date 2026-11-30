// A series' chunk rows (streams/chunks.ts): points kept sorted and one per time, their summary, the packing, buckets.
import { describe, expect, it } from "vitest";
import { bucketize, bucketizeRows, insert, pack, summary, unpack, type Pt } from "../src/streams/chunks.ts";

describe("a chunk of a series", () => {
  it("keeps points sorted, one per time", () => {
    let p: Pt[] = [];
    for (const x of [[30, 3], [10, 1], [20, 2], [10, 9]] as Pt[]) p = insert(p, x);
    expect(p).toEqual([[10, 9], [20, 2], [30, 3]]);
  });

  it("does not change the list it is given", () => {
    const p: Pt[] = [[10, 1]];
    insert(p, [5, 0]);
    expect(p).toEqual([[10, 1]]);
  });

  it("summarises", () => {
    expect(summary([[10, 4], [20, -2], [30, 7]])).toEqual({ n: 3, min: -2, max: 7, sum: 9, lastAt: 30, last: 7 });
  });

  it("packs and unpacks without loss", () => {
    const pts: Pt[] = [[1_700_000_000_000, 0.1], [1_700_000_005_000, 412], [1_700_000_010_000, -1e-7]];
    expect(unpack(pts[0][0], pack(pts[0][0], pts))).toEqual(pts);
    expect(pack(1000, [[1000, 1], [1500, 2]])).toBe("[[0,500],[1,2]]");
  });

  it("reads a row nobody can read as empty", () => {
    expect(unpack(0, "not json")).toEqual([]);
    expect(unpack(0, "[[0,1],[5]]")).toEqual([]);
  });

  it("buckets a range, leaving empty steps out", () => {
    expect(bucketize([[0, 1], [5, 3], [25, 10]], 0, 30, 3)).toEqual([[0, 1, 2, 3, 2], [20, 10, 10, 10, 1]]);
  });

  it("leaves out what is outside the range", () => {
    expect(bucketize([[-1, 100], [0, 1], [30, 100]], 0, 30, 3)).toEqual([[0, 1, 1, 1, 1]]);
    expect(bucketize([], 0, 30, 3)).toEqual([]);
  });

  it("buckets rows by their summaries", () => {
    const rows = [
      { start: 0, n: 2, min: 1, max: 3, sum: 4, lastAt: 9, last: 3 },
      { start: 5, n: 2, min: 0, max: 8, sum: 8, lastAt: 9, last: 8 },
    ];
    expect(bucketizeRows(rows, 0, 20, 2)).toEqual([[0, 0, 3, 8, 4]]);
  });
});
