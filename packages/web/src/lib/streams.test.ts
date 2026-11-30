import { describe, expect, it } from "vitest";
import { chartRows, formatStreamValue, ownerKind, PERIOD_MS, rangeOf, timeTicks, withLive } from "./streams";

describe("data streams on the screen", () => {
  it("turns a range into chart rows", () => {
    expect(chartRows({ kind: "points", points: [[1, 5], [2, 7]] })).toEqual([{ at: 1, value: 5 }, { at: 2, value: 7 }]);
    expect(chartRows({ kind: "buckets", stepMs: 10, buckets: [[0, 1, 2, 3, 4]] })).toEqual([{ at: 0, value: 2, min: 1, max: 3 }]);
  });

  it("adds live points and lets old ones go", () => {
    expect(withLive([{ at: 10, value: 1 }, { at: 20, value: 2 }], [[20, 9], [30, 3]], 15)).toEqual([{ at: 20, value: 9 }, { at: 30, value: 3 }]);
    expect(withLive([], [[5, 1]], 0)).toEqual([{ at: 5, value: 1 }]);
    expect(withLive([{ at: 30, value: 3 }], [[10, 1]], 0)).toEqual([{ at: 10, value: 1 }, { at: 30, value: 3 }]);
  });

  it("covers a period up to now", () => {
    expect(rangeOf("24h", 86_400_000 * 2)).toEqual({ from: 86_400_000, to: 86_400_000 * 2 });
    expect(PERIOD_MS["1h"]).toBe(3_600_000);
    expect(PERIOD_MS["30d"]).toBe(30 * 86_400_000);
  });

  it("puts the time axis' marks on round times of the person's clock", () => {
    const H = 3_600_000;
    const from = Date.UTC(2026, 10, 29, 0, 19);
    // A day: every four hours.
    expect(timeTicks(from, from + 24 * H, 0)).toEqual([4, 8, 12, 16, 20, 24].map((h) => Date.UTC(2026, 10, 29, h)));
    // An hour: every ten minutes.
    expect(timeTicks(from, from + H, 0)).toEqual([20, 30, 40, 50, 60, 70].map((m) => Date.UTC(2026, 10, 29, 0, m)));
    // Five hours east of UTC, midnight there is 19:00 UTC: the marks follow that clock.
    expect(timeTicks(from, from + 24 * H, 300)).toEqual([3, 7, 11, 15, 19, 23].map((h) => Date.UTC(2026, 10, 29, h)));
    // A month: weeks; never more than six marks, never none for a real range.
    const month = timeTicks(from, from + 30 * 24 * H, 0);
    expect(month.length).toBeGreaterThanOrEqual(3);
    expect(month.length).toBeLessThanOrEqual(6);
    expect(timeTicks(from, from, 0)).toEqual([]);
  });

  it("formats a value with its unit", () => {
    expect(formatStreamValue(412, "ms", "en")).toBe("412 ms");
    expect(formatStreamValue(0.123456, undefined, "en")).toBe("0.123");
    // A Russian unit ("ms" in Cyrillic) and Russian digit grouping.
    const ms = "\u043c\u0441";
    expect(formatStreamValue(1380, ms, "ru")).toMatch(new RegExp(`^1\\s?380 ${ms}$`));
    expect(formatStreamValue(99.5, "%", "en")).toBe("99.5 %");
  });

  it("says who made a stream", () => {
    expect(ownerKind("agent:ada")).toEqual({ kind: "agent", id: "ada" });
    expect(ownerKind("trigger:t_1")).toEqual({ kind: "trigger", id: "t_1" });
    expect(ownerKind("plugin:uptime")).toEqual({ kind: "plugin", id: "uptime" });
    expect(ownerKind("user")).toEqual({ kind: "user", id: "" });
    expect(ownerKind("something-else")).toEqual({ kind: "other", id: "something-else" });
  });
});
