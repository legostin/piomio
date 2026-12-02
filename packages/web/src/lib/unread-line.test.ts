import { describe, expect, it } from "vitest";
import { newSince, unreadStart, type Row } from "./unread-line.ts";

const row = (id: string, own = false, shown = true): Row => ({ id, own, shown });

describe("the New line of a dialog", () => {
  const rows = [row("u1", true), row("a1"), row("a2"), row("hidden", false, false), row("u2", true), row("a3")];

  it("counts what came from the others after the last message seen", () => {
    expect(newSince(rows, "a1").map((r) => r.id)).toEqual(["a2", "a3"]);
    expect(newSince(rows, "a3")).toEqual([]);
    // Nothing seen yet: all of it. Not told what was seen, or a message that is gone: nothing.
    expect(newSince(rows, "").map((r) => r.id)).toEqual(["a1", "a2", "a3"]);
    expect(newSince(rows, undefined)).toEqual([]);
    expect(newSince(rows, "gone")).toEqual([]);
  });

  it("a dialog opened with unread messages starts its line above the first of them", () => {
    expect(unreadStart(rows, 2)).toEqual({ seen: "a1", first: "a2" });
    expect(unreadStart(rows, 1)).toEqual({ seen: "u2", first: "a3" });
    expect(unreadStart(rows, 0)).toBeUndefined();
    expect(unreadStart([row("u1", true)], 3)).toBeUndefined();
  });

  it("more unread than is loaded: the line stands above everything loaded", () => {
    expect(unreadStart([row("a1"), row("a2")], 9)).toEqual({ seen: "", first: "a1" });
    expect(newSince([row("a1"), row("a2")], "")).toHaveLength(2);
  });
});
