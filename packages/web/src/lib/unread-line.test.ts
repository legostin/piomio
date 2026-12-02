import { describe, expect, it } from "vitest";
import { newSince, unreadOf, unreadStart, type Row } from "./unread-line.ts";

const row = (id: string, own = false, shown = true, counted = !own): Row => ({ id, own, shown, counted });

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
    // The hub counts the hidden message too: three unread are a2, the hidden one and a3.
    expect(unreadStart(rows, 3)).toEqual({ seen: "a1", first: "a2" });
    expect(unreadStart(rows, 2)).toEqual({ seen: "u2", first: "a3" });
    expect(unreadStart(rows, 1)).toEqual({ seen: "u2", first: "a3" });
    expect(unreadStart(rows, 0)).toBeUndefined();
    expect(unreadStart([row("u1", true)], 3)).toBeUndefined();
  });

  it("a hidden unread message does not push the line into what was read", () => {
    // Read: a1. Unread: a tool-only message (not drawn) and the answer after it.
    const turn = [row("u1", true), row("a1"), row("tool", false, false), row("a2")];
    expect(unreadStart(turn, 2)).toEqual({ seen: "tool", first: "a2" });
    expect(newSince(turn, "tool").map((r) => r.id)).toEqual(["a2"]);
    // What the hub does not count (a quiet line, a reply still streaming) does not move it either.
    const quiet = [row("a1"), row("note", false, true, false), row("a2")];
    expect(unreadStart(quiet, 1)).toEqual({ seen: "note", first: "a2" });
    // Only hidden messages are unread: no line.
    expect(unreadStart([row("a1"), row("tool", false, false)], 1)).toBeUndefined();
  });

  it("more unread than is loaded: the line stands above everything loaded", () => {
    expect(unreadStart([row("a1"), row("a2")], 9)).toEqual({ seen: "", first: "a1" });
    expect(newSince([row("a1"), row("a2")], "")).toHaveLength(2);
  });

  it("how much is unread: not known until the lists have loaded", () => {
    const team = [{ conversationId: "c1", unread: 3 }, { unread: 0 }];
    const groups = [{ conversationId: "g1", unread: 2 }];
    expect(unreadOf("c1", team, groups)).toBe(3);
    expect(unreadOf("g1", team, groups)).toBe(2);
    // Known as soon as the list that carries it is there.
    expect(unreadOf("c1", team, null)).toBe(3);
    // Not found while a list is still on its way: not known, which is not "nothing unread".
    expect(unreadOf("c1", null, null)).toBeUndefined();
    expect(unreadOf("g1", team, null)).toBeUndefined();
    // A chat neither list carries: nothing unread.
    expect(unreadOf("other", team, groups)).toBe(0);
  });
});
