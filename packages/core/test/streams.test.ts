// Data streams (streams/store.ts; docs/superpowers/specs/2026-11-29-dashboards-streams-design.md): a write makes a
// stream; a series' points are chunk rows whose open one waits in memory for the next write-out; limits and refusals
// say what was wrong; a set's items are rows by key; text from outside content is marked.
import { afterEach, describe, expect, it, vi } from "vitest";
import { EventBus } from "../src/bus.ts";
import { openDb } from "../src/db.ts";
import { FLUSH_MS, StreamError, Streams, type StreamsDeps } from "../src/streams/store.ts";

const T0 = Date.UTC(2026, 10, 29, 12);
const DAY = 86_400_000;
const me = { owner: "agent:assistant", external: false };
const iso = (ms: number) => new Date(ms).toISOString();

function make(o: Partial<StreamsDeps> = {}) {
  const db = o.db ?? openDb(":memory:");
  const bus = o.bus ?? new EventBus();
  let now = T0;
  const s = new Streams({ db, bus, now: () => now, pluginIds: () => ["uptime"], ...o });
  return { db, bus, s, tick: (ms: number) => (now += ms), at: () => now };
}

const code = (c: string) => expect.objectContaining({ code: c });
const rows = (db: ReturnType<typeof openDb>) => db.prepare("select n from stream_chunks order by start").all();
const values = (s: Streams, name: string) => {
  const r = s.points(name);
  return r.kind === "points" ? r.points.map((p) => p[1]) : [];
};

afterEach(() => vi.useRealTimers());

describe("a series", () => {
  it("is made by writing to it", () => {
    const { s } = make();
    const st = s.write("site/api/ms", { value: 412, unit: "ms" }, me);
    expect(st).toMatchObject({ name: "site/api/ms", kind: "series", title: "site/api/ms", unit: "ms", owner: "agent:assistant", external: false, retentionDays: 30 });
    expect(st.id).toMatch(/^str_/);
    expect(s.get("site/api/ms")!.last).toEqual({ at: iso(T0), value: 412 });
    expect(s.get(st.id)!.name).toBe("site/api/ms");
    expect(s.list().map((x) => x.name)).toEqual(["site/api/ms"]);
  });

  it("reads the tail before it is written, and the rows after", () => {
    const { s, db, tick } = make();
    for (let i = 0; i < 3; i++) {
      s.write("m", { value: i }, me);
      tick(1000);
    }
    expect(rows(db)).toEqual([]);
    expect(s.points("m")).toEqual({ kind: "points", points: [[T0, 0], [T0 + 1000, 1], [T0 + 2000, 2]] });
    s.flush();
    expect(db.prepare("select n, min, max, sum, last from stream_chunks").get()).toEqual({ n: 3, min: 0, max: 2, sum: 3, last: 2 });
    expect(values(s, "m")).toEqual([0, 1, 2]);
  });

  it("closes a row at 240 points and starts the next", () => {
    const { s, db, at } = make();
    s.write("m", { points: Array.from({ length: 300 }, (_, i) => ({ at: iso(at() - (300 - i) * 1000), value: i })) }, me);
    s.flush();
    expect(rows(db)).toEqual([{ n: 240 }, { n: 60 }]);
    expect(s.get("m")!.last!.value).toBe(299);
  });

  it("carries the open row on after a stop and a start", () => {
    const a = make();
    a.s.write("m", { value: 1 }, me);
    a.s.stop();
    const s2 = new Streams({ db: a.db, bus: a.bus, now: () => a.at() + 5000 });
    expect(s2.get("m")!.last).toEqual({ at: iso(T0), value: 1 });
    s2.write("m", { value: 2 }, me);
    s2.flush();
    expect(rows(a.db)).toEqual([{ n: 2 }]);
  });

  it("merges a late point into its row; one point per time", () => {
    const { s, at, db } = make();
    const t0 = at() - 60_000;
    s.write("m", { points: [{ at: iso(t0), value: 1 }, { at: iso(t0 + 20_000), value: 3 }] }, me);
    s.flush();
    s.write("m", { points: [{ at: iso(t0 + 10_000), value: 2 }, { at: iso(t0), value: 9 }] }, me);
    expect(values(s, "m")).toEqual([9, 2, 3]);
    s.flush();
    expect(db.prepare("select n, min, max, sum from stream_chunks").all()).toEqual([{ n: 3, min: 2, max: 9, sum: 14 }]);
  });

  it("puts a point older than every row into a row of its own, at once", () => {
    const { s, at, db } = make();
    s.write("m", { value: 5 }, me);
    s.flush();
    s.write("m", { value: 1, at: iso(at() - DAY) }, me);
    expect(rows(db)).toEqual([{ n: 1 }, { n: 1 }]);
    expect(s.points("m", { from: at() - 2 * DAY, to: at() })).toEqual({ kind: "points", points: [[at() - DAY, 1], [at(), 5]] });
    expect(s.get("m")!.last!.value).toBe(5);
  });

  it("refuses what is not a finite number, and makes nothing", () => {
    const { s } = make();
    for (const v of [NaN, Infinity, null, "fast", {}, undefined]) expect(() => s.write("m", { value: v as any }, me), String(v)).toThrow(/"m"/);
    expect(s.get("m")).toBeUndefined();
    s.write("m", { value: "412" }, me);
    expect(s.get("m")!.last!.value).toBe(412);
  });

  it("refuses a bad name, a plugin's prefix, a time out of range", () => {
    const { s, at } = make();
    expect(() => s.write("Site/ms", { value: 1 }, me)).toThrowError(code("name"));
    expect(() => s.write("uptime/x/ms", { value: 1 }, me)).toThrowError(code("reserved"));
    expect(() => s.write("m", { value: 1, at: iso(at() + 6 * 60_000) }, me)).toThrowError(code("time"));
    expect(() => s.write("m", { value: 1, at: iso(at() - 31 * DAY) }, me)).toThrowError(code("time"));
    expect(() => s.write("m", { value: 1, at: "yesterday" }, me)).toThrowError(code("time"));
    expect(s.get("m")).toBeUndefined();
    expect(() => s.write("uptime/x/ms", { value: 1 }, { owner: "plugin:uptime", external: false })).not.toThrow();
  });

  it("refuses a write that says nothing, or two things", () => {
    const { s } = make();
    expect(() => s.write("m", {} as any, me)).toThrowError(code("value"));
    expect(() => s.write("m", { value: 1, points: [{ value: 2 }] } as any, me)).toThrowError(code("value"));
    expect(() => s.write("m", { points: [] }, me)).toThrowError(code("value"));
    expect(s.get("m")).toBeUndefined();
  });

  it("holds a stream to 60 values a minute and a call to 500 points", () => {
    const { s, tick, at } = make();
    for (let i = 0; i < 60; i++) s.write("m", { value: i, at: iso(at() - (60 - i)) }, me);
    expect(() => s.write("m", { value: 1 }, me)).toThrowError(code("rate"));
    tick(60_000);
    expect(() => s.write("m", { value: 1 }, me)).not.toThrow();
    expect(() => s.write("b", { points: Array.from({ length: 501 }, () => ({ value: 1 })) }, me)).toThrowError(code("limit"));
    expect(s.get("b")).toBeUndefined();
  });

  it("holds a writer to 5000 points a minute", () => {
    const { s, at, tick } = make();
    const call = (n: number) => Array.from({ length: 500 }, (_, i) => ({ at: iso(at() - DAY + n * 1_000_000 + i * 1000), value: i }));
    for (let n = 0; n < 10; n++) s.write(`m${n}`, { points: call(n) }, me);
    expect(() => s.write("more", { points: [{ value: 1 }] }, me)).toThrowError(code("rate"));
    expect(() => s.write("more", { points: [{ value: 1 }] }, { owner: "agent:scout", external: false })).not.toThrow();
    tick(60_000);
    expect(() => s.write("again", { points: [{ value: 1 }] }, me)).not.toThrow();
  });

  it("check() refuses what write() would, and changes nothing", () => {
    const { s } = make();
    expect(() => s.check("Bad", { value: 1 }, me)).toThrowError(code("name"));
    expect(() => s.check("m", { value: "x" }, me)).toThrowError(code("value"));
    s.check("m", { value: 1 }, me);
    expect(s.get("m")).toBeUndefined();
  });

  it("buckets a long range", () => {
    const { s, at } = make();
    s.write("m", { points: Array.from({ length: 400 }, (_, i) => ({ at: iso(at() - (400 - i) * 60_000), value: i % 10 })) }, me);
    const r = s.points("m", { from: at() - 400 * 60_000, to: at(), buckets: 20 });
    expect(r.kind).toBe("buckets");
    if (r.kind !== "buckets") return;
    expect(r.buckets).toHaveLength(20);
    expect(r.buckets.reduce((n, b) => n + b[4], 0)).toBe(400);
    expect(s.points("m", { last: 2 })).toEqual({ kind: "points", points: [[at() - 2 * 60_000, 8], [at() - 60_000, 9]] });
    expect(s.points("m", { from: 0, to: 1000 })).toEqual({ kind: "points", points: [] });
    expect(s.points("m", { buckets: -5 }).kind).toBe("buckets");
  });

  it("says so when the stream is not there or not a series", () => {
    const { s } = make();
    expect(() => s.points("nope")).toThrowError(code("notFound"));
  });

  it("a deleted stream's tail is not written back", () => {
    const { s, db } = make();
    s.write("m", { value: 1 }, me);
    expect(s.delete("m")).toBe(true);
    expect(s.delete("m")).toBe(false);
    s.flush();
    expect(db.prepare("select count(*) as n from stream_chunks").get()).toEqual({ n: 0 });
    expect(s.get("m")).toBeUndefined();
  });

  it("a hub that lost the lead drops its tail", () => {
    const a = make();
    a.s.write("m", { value: 1 }, me);
    a.s.dropTail();
    a.s.flush();
    expect(rows(a.db)).toEqual([]);
  });

  it("writes the tail out on its timer, but not on the tick after a sleep", () => {
    vi.useFakeTimers();
    const a = make();
    a.s.start();
    a.s.write("m", { value: 1 }, me);
    a.tick(3 * FLUSH_MS);
    vi.advanceTimersByTime(FLUSH_MS);
    expect(rows(a.db)).toEqual([]);
    a.tick(FLUSH_MS);
    vi.advanceTimersByTime(FLUSH_MS);
    expect(rows(a.db)).toEqual([{ n: 1 }]);
    a.s.stop();
  });

  it("prunes rows older than the stream keeps, whole rows only", () => {
    const { s, db, tick, at } = make();
    s.write("m", { points: [{ at: iso(at() - 1000), value: 1 }] }, me);
    s.flush();
    tick(31 * DAY);
    s.write("m", { value: 2 }, me);
    s.flush();
    expect(rows(db)).toEqual([{ n: 1 }, { n: 1 }]);
    s.prune();
    expect(db.prepare("select n, last from stream_chunks").all()).toEqual([{ n: 1, last: 2 }]);
  });

  it("tells the apps: the stream once, its points gathered", () => {
    vi.useFakeTimers();
    const { s, bus, tick } = make();
    const seen: Array<[string, any]> = [];
    bus.onAny((n, p) => seen.push([n, p]));
    for (let i = 0; i < 3; i++) {
      s.write("m", { value: i }, me);
      tick(100);
    }
    expect(seen.map((e) => e[0])).toEqual(["stream.updated"]);
    vi.advanceTimersByTime(1000);
    expect(seen.map((e) => e[0])).toEqual(["stream.updated", "stream.points"]);
    expect(seen[1][1]).toEqual({ id: s.get("m")!.id, points: [[T0, 0], [T0 + 100, 1], [T0 + 200, 2]] });
    s.delete("m");
    expect(seen.at(-1)).toEqual(["stream.deleted", { id: seen[1][1].id }]);
  });

  it("stops at 500 streams", () => {
    const { s } = make();
    for (let i = 0; i < 500; i++) s.write(`m${i}`, { points: [{ value: i }] }, { owner: `agent:a${i % 7}`, external: false });
    expect(() => s.write("one-more", { value: 1 }, me)).toThrowError(code("limit"));
    expect(() => s.write("m3", { value: 1 }, me)).not.toThrow();
  });

  it("is a StreamError a caller can tell from a bug", () => {
    const { s } = make();
    try {
      s.write("Bad", { value: 1 }, me);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(StreamError);
    }
  });
});
