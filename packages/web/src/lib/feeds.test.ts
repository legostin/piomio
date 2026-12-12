import { describe, expect, it } from "vitest";
import { cadenceOf, CADENCES, channelMenuActions, feedForPath, feedOrder, feedPath } from "./feeds";

describe("channels in the web UI", () => {
  it("knows the schedules the form offers and nothing else", () => {
    expect(cadenceOf({ times: ["08:00", "19:00"], weekdays: [] })).toBe("twice");
    expect(cadenceOf(CADENCES.weekly)).toBe("weekly");
    expect(cadenceOf({ times: ["07:30"], weekdays: [] })).toBeUndefined();
  });

  it("opens a channel by its path", () => {
    expect(feedPath("f_1")).toBe("/channels/f_1");
    expect(feedForPath("/channels/f_1")).toBe("f_1");
    expect(feedForPath("/channels/f_1/")).toBe("f_1");
    expect(feedForPath("/chat/c_1")).toBeUndefined();
  });

  it("offers pin, archive and delete in a channel's menu, and restore once archived", () => {
    expect(channelMenuActions({ unread: 0 })).toEqual(["pin", "settings", "archive", "delete"]);
    expect(channelMenuActions({ unread: 3 })).toEqual(["pin", "read", "settings", "archive", "delete"]);
    expect(channelMenuActions({ pinned: true, unread: 0 })).toEqual(["unpin", "settings", "archive", "delete"]);
    // In the archive it only comes back or goes for good.
    expect(channelMenuActions({ archived: true, pinned: true, unread: 3 })).toEqual(["restore", "delete"]);
  });

  it("lists the pinned channels first, in the order pinned, then the rest as they were made", () => {
    const f = (title: string, createdAt: string, pinned?: number) => ({ title, createdAt, ...(pinned !== undefined ? { pinned } : {}) });
    // As the store holds them: what the hub sent, then whatever came later.
    const list = [f("Chess", "2026-11-03"), f("Second pin", "2026-11-01", 1), f("AI", "2026-11-02"), f("First pin", "2026-12-01", 0), f("New", "2026-12-10")];
    expect(feedOrder(list).map((x) => x.title)).toEqual(["First pin", "Second pin", "AI", "Chess", "New"]);
    // The first one unpinned: the hub moves the next up, and the unpinned one goes back to its place by age.
    const later = list.map((x) => (x.title === "First pin" ? f(x.title, x.createdAt) : x.title === "Second pin" ? { ...x, pinned: 0 } : x));
    expect(feedOrder(later).map((x) => x.title)).toEqual(["Second pin", "AI", "Chess", "First pin", "New"]);
    expect(list.map((x) => x.title)[0]).toBe("Chess");
    expect(feedOrder([])).toEqual([]);
  });
});
