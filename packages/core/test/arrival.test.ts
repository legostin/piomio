// A hub process's launch and its wakes (arrival.ts): the launch with the time since it last ran, a wake once the wall
// clock jumped a minute and, where the system can tell, someone touched the keyboard or the pointer after it; what
// nobody took is tried again and dropped after 15 minutes.

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ArrivalWatch, hidIdleMs, type Arrival } from "../src/arrival.ts";

const START = Date.parse("2026-11-29T08:00:00Z");
const MIN = 60_000;

function setup(o: { idle?: () => Promise<number | undefined>; alive?: number | "none"; take?: () => boolean | Promise<boolean> } = {}) {
  const clock = { now: START };
  const dir = mkdtempSync(join(tmpdir(), "piomio-arrival-"));
  const aliveFile = join(dir, "alive");
  if (o.alive !== "none" && o.alive !== undefined) writeFileSync(aliveFile, String(o.alive));
  const got: Arrival[] = [];
  const tries: Arrival[] = [];
  const idle = { ms: undefined as number | undefined };
  const w = new ArrivalWatch({
    now: () => clock.now,
    aliveFile,
    idleMs: o.idle ?? (async () => idle.ms),
    deliver: async (a) => {
      tries.push(a);
      const ok = o.take ? await o.take() : true;
      if (ok) got.push(a);
      return ok;
    },
  });
  /** Ticks every 10 s for `ms`, as the timer would while the computer is awake. */
  const awake = async (ms: number) => {
    for (let left = ms; left > 0; left -= 10_000) {
      clock.now += Math.min(left, 10_000);
      await w.tick();
    }
  };
  /** The computer sleeps for `ms`: no tick, then the first one after the wake. */
  const sleep = async (ms: number) => {
    clock.now += ms;
    await w.tick();
  };
  return { w, clock, got, tries, idle, aliveFile, awake, sleep };
}

describe("a hub's arrivals", () => {
  it("notes the launch with the time since this hub last ran, and hands it on once", async () => {
    const f = setup({ alive: START - 3 * 3600_000 });
    f.w.start();
    expect(f.got).toEqual([]);
    await f.w.flush();
    expect(f.got).toEqual([{ reason: "launch", at: START, awaySec: 3 * 3600 }]);
    await f.awake(MIN);
    expect(f.got).toHaveLength(1);
    f.w.stop();
  });

  it("says no time away for a first launch, or when the kept time is not one", async () => {
    const first = setup({ alive: "none" });
    first.w.start();
    await first.w.flush();
    expect(first.got).toEqual([{ reason: "launch", at: START }]);
    first.w.stop();
    const broken = setup();
    writeFileSync(broken.aliveFile, "soon");
    broken.w.start();
    await broken.w.flush();
    expect(broken.got).toEqual([{ reason: "launch", at: START }]);
    broken.w.stop();
    // A clock set back: the kept time is in the future.
    const future = setup({ alive: START + MIN });
    future.w.start();
    await future.w.flush();
    expect(future.got).toEqual([{ reason: "launch", at: START }]);
    future.w.stop();
  });

  it("keeps when it last ran in the file, rewritten once a minute and when it stops", async () => {
    const f = setup({ alive: "none" });
    f.w.start();
    expect(readFileSync(f.aliveFile, "utf8")).toBe(String(START));
    await f.awake(50_000);
    expect(readFileSync(f.aliveFile, "utf8")).toBe(String(START));
    await f.awake(10_000);
    expect(readFileSync(f.aliveFile, "utf8")).toBe(String(START + MIN));
    f.clock.now += 5_000;
    f.w.stop();
    expect(readFileSync(f.aliveFile, "utf8")).toBe(String(START + MIN + 5_000));
  });

  it("runs without a file to keep the time in", async () => {
    const got: Arrival[] = [];
    const w = new ArrivalWatch({ now: () => START, idleMs: async () => undefined, deliver: (a) => (got.push(a), true) });
    w.start();
    await w.tick();
    expect(got).toEqual([{ reason: "launch", at: START }]);
    w.stop();
  });

  it("takes a gap of a minute between ticks for a sleep, and a shorter one for nothing", async () => {
    const f = setup();
    f.w.start();
    await f.w.flush();
    await f.sleep(59_000);
    expect(f.got).toHaveLength(1);
    await f.sleep(60_000);
    // No way to tell whether someone is there: the wake counts as it is.
    expect(f.got[1]).toEqual({ reason: "wake", at: START + 119_000, awaySec: 60 });
    f.w.stop();
  });

  it("waits for a touch of the keyboard or the pointer after the wake, through the night's own wakes", async () => {
    const f = setup();
    f.w.start();
    await f.w.flush();
    // The last input was a minute before the lid closed.
    f.idle.ms = MIN;
    await f.awake(MIN);
    const asleepAt = f.clock.now;
    // The Mac wakes by itself after two hours, stays up half a minute and sleeps again: nobody touched it.
    f.idle.ms = 2 * MIN;
    await f.sleep(2 * 3600_000);
    f.idle.ms = 2 * MIN + 30_000;
    await f.awake(30_000);
    expect(f.got).toHaveLength(1);
    // In the morning the person opens it: the press that woke it came before the first tick, the next one after.
    await f.sleep(6 * 3600_000);
    f.idle.ms = 2_000;
    await f.w.tick();
    expect(f.got).toHaveLength(1);
    f.idle.ms = 3_000;
    await f.awake(10_000);
    expect(f.got).toHaveLength(2);
    expect(f.got[1]).toEqual({ reason: "wake", at: f.clock.now, awaySec: Math.round((f.clock.now - asleepAt) / 1000) });
    // One wake, however long the person goes on.
    f.idle.ms = 1_000;
    await f.awake(5 * MIN);
    expect(f.got).toHaveLength(2);
    f.w.stop();
  });

  it("counts the wake as it is when the time since the last input cannot be read", async () => {
    const f = setup({
      idle: async () => {
        throw new Error("ioreg: not found");
      },
    });
    f.w.start();
    await f.w.flush();
    await f.sleep(10 * MIN);
    expect(f.got[1]).toEqual({ reason: "wake", at: START + 10 * MIN, awaySec: 600 });
    f.w.stop();
  });

  it("tries again what nobody took, and lets it go after 15 minutes", async () => {
    let taking = false;
    const f = setup({ take: () => taking });
    f.w.start();
    await f.w.flush();
    await f.awake(14 * MIN);
    expect(f.got).toEqual([]);
    expect(f.tries.length).toBeGreaterThan(10);
    taking = true;
    await f.awake(10_000);
    expect(f.got).toEqual([{ reason: "launch", at: START }]);

    let never = false;
    const g = setup({ take: () => never });
    g.w.start();
    await g.awake(15 * MIN);
    const tried = g.tries.length;
    never = true;
    await g.awake(MIN);
    expect(g.tries.length).toBe(tried);
    expect(g.got).toEqual([]);
    f.w.stop();
    g.w.stop();
  });

  it("keeps an arrival when handing it on fails, and hands each on once when flushed twice at a time", async () => {
    let fail = true;
    const f = setup({
      take: async () => {
        if (fail) throw new Error("the leader went away");
        await new Promise((r) => setTimeout(r, 5));
        return true;
      },
    });
    f.w.start();
    await f.w.flush();
    expect(f.got).toEqual([]);
    fail = false;
    await Promise.all([f.w.flush(), f.w.flush()]);
    expect(f.got).toHaveLength(1);
    expect(f.tries).toHaveLength(2);
    f.w.stop();
  });

  it("reads the time since the last input on a Mac, and says it cannot tell elsewhere", async () => {
    const ms = await hidIdleMs();
    if (process.platform !== "darwin") expect(ms).toBeUndefined();
    // A Mac with no session to ask (a build machine) cannot tell either.
    else expect(ms === undefined || (Number.isFinite(ms) && ms >= 0)).toBe(true);
  });

  it("stops: no more ticks, nothing handed on", async () => {
    const f = setup({ take: () => false });
    f.w.start();
    f.w.stop();
    const tried = f.tries.length;
    await f.sleep(10 * MIN);
    await f.w.flush();
    expect(f.tries.length).toBe(tried);
  });
});
