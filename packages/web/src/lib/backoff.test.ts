import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepTrying } from "./backoff";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** A request that fails `fails` times, then answers "ok"; how often it was made. */
function flaky(fails: number) {
  let calls = 0;
  const load = async () => {
    if (++calls <= fails) throw new Error(`no answer ${calls}`);
    return "ok";
  };
  return { load, calls: () => calls };
}

describe("keepTrying", () => {
  it("asks again by itself after a failure, later each time, until an answer comes", async () => {
    const { load, calls } = flaky(3);
    const failed: Array<[string, number]> = [];
    const done = vi.fn();
    keepTrying(load, { done, failed: (e, n) => failed.push([(e as Error).message, n]), random: () => 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls()).toBe(1);
    expect(failed).toEqual([["no answer 1", 1]]);

    // 1 s, 2 s, 4 s between the tries.
    await vi.advanceTimersByTimeAsync(999);
    expect(calls()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls()).toBe(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(calls()).toBe(3);
    expect(failed.map(([, n]) => n)).toEqual([1, 2, 3]);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4000);
    expect(calls()).toBe(4);
    expect(done).toHaveBeenCalledWith("ok");

    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls()).toBe(4);
  });

  it("never waits longer than the cap", async () => {
    const { load, calls } = flaky(1000);
    keepTrying(load, { done: () => {}, failed: () => {}, random: () => 1 });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const before = calls();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(calls()).toBe(before + 1);
  });

  it("tries at once when told to, without a second try from the old timer", async () => {
    const { load, calls } = flaky(2);
    const done = vi.fn();
    const trying = keepTrying(load, { done, failed: () => {}, random: () => 1 });
    await vi.advanceTimersByTimeAsync(0);
    trying.now();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls()).toBe(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls()).toBe(2);
    trying.now();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("stops: no more tries, and a late answer is not reported", async () => {
    const { load, calls } = flaky(1);
    const done = vi.fn();
    const failed = vi.fn();
    const trying = keepTrying(load, { done, failed, random: () => 1 });
    trying.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls()).toBe(1);
    expect(failed).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
  });

  it("does not ask again by itself for what asking again will not change", async () => {
    const { load, calls } = flaky(5);
    const failed = vi.fn();
    const trying = keepTrying(load, { done: () => {}, failed, again: () => false });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls()).toBe(1);
    expect(failed).toHaveBeenCalledTimes(1);
    trying.now();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls()).toBe(2);
  });
});
