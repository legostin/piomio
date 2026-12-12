import { describe, expect, it } from "vitest";
import { parseUsd, todayStep } from "./budget";

describe("a typed daily budget", () => {
  it("takes dollars with a point, a comma or a sign", () => {
    expect(parseUsd("12")).toBe(12);
    expect(parseUsd(" 7.5 ")).toBe(7.5);
    expect(parseUsd("7,25")).toBe(7.25);
    expect(parseUsd("$40")).toBe(40);
    expect(parseUsd("0")).toBe(0);
  });

  it("refuses what the hub would not take", () => {
    for (const s of ["", "abc", "-3", "1.234", "1e3", "501", "12$"]) expect(parseUsd(s)).toBeUndefined();
    expect(parseUsd("500")).toBe(500);
  });

  it("adds half the daily budget for today, at least a dollar", () => {
    expect(todayStep(150)).toBe(75);
    expect(todayStep(3)).toBe(2);
    expect(todayStep(1)).toBe(1);
    expect(todayStep(0)).toBe(1);
  });
});
