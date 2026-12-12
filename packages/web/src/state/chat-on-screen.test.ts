import { describe, expect, it } from "vitest";
import { chatOnScreen, chatsShown, showChat } from "./chat-on-screen";

describe("the chat on screen", () => {
  it("is the chat shown last, until that chat leaves", () => {
    expect(chatOnScreen()).toBeUndefined();
    const leaveMarta = showChat({ conversationId: "c_marta", agentId: "marta" });
    expect(chatOnScreen()).toEqual({ conversationId: "c_marta", agentId: "marta" });
    // The next chat appears before the one it replaces is gone: leaving the old one does not hide the new one.
    const leaveGroup = showChat({ conversationId: "c_group" });
    leaveMarta();
    expect(chatOnScreen()).toEqual({ conversationId: "c_group" });
    leaveGroup();
    expect(chatOnScreen()).toBeUndefined();
  });

  it("lists every chat on screen once, and says so only when the list changes", () => {
    let said = 0;
    const off = chatsShown.subscribe(() => said++);
    // The view names the chat, its page names the agent too: one chat on screen, and plugins get the fuller one.
    const leaveView = showChat({ conversationId: "c_marta" });
    const leavePage = showChat({ conversationId: "c_marta", agentId: "marta" });
    expect(chatsShown.get()).toEqual(["c_marta"]);
    expect(said).toBe(1);
    // A second chat beside it (a split view).
    const leaveTask = showChat({ conversationId: "c_task" });
    expect(chatsShown.get()).toEqual(["c_marta", "c_task"]);
    expect(chatOnScreen()).toEqual({ conversationId: "c_task" });
    leaveTask();
    expect(chatOnScreen()).toEqual({ conversationId: "c_marta", agentId: "marta" });
    leavePage();
    expect(chatsShown.get()).toEqual(["c_marta"]);
    expect(chatOnScreen()).toEqual({ conversationId: "c_marta" });
    leaveView();
    expect(chatsShown.get()).toEqual([]);
    expect(said).toBe(4);
    off();
  });
});
