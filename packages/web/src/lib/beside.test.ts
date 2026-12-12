import { describe, expect, it } from "vitest";
import { besideAllowed, besideToggle } from "./beside";

describe("a page beside the main one", () => {
  it("is a chat, a task, a project or a channel", () => {
    for (const p of ["/", "/agent/researcher", "/chat/c_1", "/tasks/t_1", "/channels/f_1", "/projects/p_1", "/projects/p_1/t_1", "/projects/p_1/t_1/review/r_1", "/agent/researcher?m=m_1"]) expect(besideAllowed(p), p).toBe(true);
    for (const p of ["/tasks", "/projects", "/settings", "/agent", "/plugins/weather", "/agent/a/b", "//evil"]) expect(besideAllowed(p), p).toBe(false);
  });

  it("opens with the page on screen and closes when one is open", () => {
    expect(besideToggle("/agent/researcher?m=m_1", undefined)).toEqual({ open: "/agent/researcher" });
    expect(besideToggle("/tasks/t_1", "/agent/researcher")).toEqual({ close: true });
    expect(besideToggle("/settings", undefined)).toBeUndefined();
  });
});
