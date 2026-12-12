import { beforeEach, describe, expect, it, vi } from "vitest";
import { forgetReadThrough, leftAfter, onReadThrough, readThrough, sawThrough, seenThrough } from "./read-through";

const row = (at: string, bottom: number, streaming = false) => ({ at, bottom, streaming });

describe("how far a chat was read", () => {
  it("is the newest message whose end is on screen or above it", () => {
    const rows = [row("t1", -300), row("t2", 200), row("t3", 590), row("t4", 900)];
    expect(seenThrough(rows, 600)).toBe("t3");
  });
  it("does not count a long message whose end is still below the view", () => {
    expect(seenThrough([row("t1", 100), row("t2", 1400)], 600)).toBe("t1");
  });
  it("forgives a few pixels under the view's end", () => {
    expect(seenThrough([row("t1", 606)], 600)).toBe("t1");
    expect(seenThrough([row("t1", 620)], 600)).toBeUndefined();
  });
  it("skips a message still being written", () => {
    expect(seenThrough([row("t1", 100), row("t2", 300, true)], 600)).toBe("t1");
  });
  it("is nothing when no message has ended in view", () => {
    expect(seenThrough([], 600)).toBeUndefined();
    expect(seenThrough([row("t1", 2000)], 600)).toBeUndefined();
  });
});

describe("what is left unread after it", () => {
  it("counts the counted messages that came later", () => {
    const rows = [
      { at: "t1", counted: true },
      { at: "t2", counted: false },
      { at: "t3", counted: true },
      { at: "t4", counted: true },
    ];
    expect(leftAfter(rows, "t1")).toBe(2);
    expect(leftAfter(rows, "t4")).toBe(0);
    expect(leftAfter(rows, "")).toBe(3);
  });
});

describe("the mark kept for a chat", () => {
  beforeEach(() => forgetReadThrough());
  it("only moves forward and tells who listens once per move", () => {
    const heard = vi.fn();
    const off = onReadThrough(heard);
    sawThrough("c1", "2026-12-12T10:00:00.000Z");
    sawThrough("c1", "2026-12-12T09:00:00.000Z");
    sawThrough("c1", "2026-12-12T10:00:00.000Z");
    sawThrough("c1", undefined);
    expect(readThrough("c1")).toBe("2026-12-12T10:00:00.000Z");
    expect(heard).toHaveBeenCalledTimes(1);
    sawThrough("c1", "2026-12-12T11:00:00.000Z");
    expect(heard).toHaveBeenCalledTimes(2);
    off();
    sawThrough("c1", "2026-12-12T12:00:00.000Z");
    expect(heard).toHaveBeenCalledTimes(2);
  });
  it("is kept per chat", () => {
    sawThrough("c1", "t5");
    expect(readThrough("c2")).toBeUndefined();
    expect(readThrough(undefined)).toBeUndefined();
  });
});
