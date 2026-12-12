import { describe, expect, it } from "vitest";
import { canDelete, manyDeleted, splitEarlier, withoutTask } from "./task-list";

describe("the task list", () => {
  const now = Date.parse("2026-12-12T12:00:00.000Z");
  const active = ["running", "waiting_input", "paused"];
  const task = (id: string, status: string, updatedAt: string) => ({ id, status, updatedAt });

  it("keeps finished tasks older than a month behind Earlier", () => {
    const list = [task("new", "done", "2026-12-10T10:00:00.000Z"), task("old", "done", "2026-10-01T10:00:00.000Z"), task("failed-old", "failed", "2026-09-01T10:00:00.000Z")];
    const { recent, earlier } = splitEarlier(list, active, now);
    expect(recent.map((x) => x.id)).toEqual(["new"]);
    expect(earlier.map((x) => x.id)).toEqual(["old", "failed-old"]);
  });

  it("never hides work that is still open, or a task whose date it cannot read", () => {
    const list = [task("paused-old", "paused", "2026-06-01T10:00:00.000Z"), task("waiting-old", "waiting_input", "2026-08-01T10:00:00.000Z"), task("odd", "done", "")];
    expect(splitEarlier(list, active, now).earlier).toEqual([]);
  });

  it("offers Delete only for a task that is over", () => {
    expect(["done", "failed", "cancelled"].map((status) => canDelete({ status }, active))).toEqual([true, true, true]);
    expect(active.map((status) => canDelete({ status }, active))).toEqual([false, false, false]);
    // A workflow's step goes with its task.
    expect(canDelete({ status: "done", kind: "stage" }, active)).toBe(false);
  });

  it("forgets a deleted task; what it started no longer points at it", () => {
    const list = [
      { id: "gone", conversationId: "c-gone" },
      { id: "child", conversationId: "c-child", parentTaskId: "gone", parentConversationId: "c-gone" },
      { id: "from-thread", conversationId: "c2", parentConversationId: "c-gone" },
      { id: "other", conversationId: "c3", parentTaskId: "else", parentConversationId: "c-else" },
    ];
    const left = withoutTask(list, { id: "gone", conversationId: "c-gone" });
    expect(left).toEqual([{ id: "child", conversationId: "c-child" }, { id: "from-thread", conversationId: "c2" }, list[3]]);
    // Untouched rows stay the same objects, and a list without the task is returned as it is.
    expect(left[2]).toBe(list[3]);
    expect(withoutTask(left, { id: "gone", conversationId: "c-gone" })).toBe(left);
  });

  it("says what a delete of many did: how many went, how many stayed and why the first one did", () => {
    expect(manyDeleted({ deleted: ["a", "b"], kept: [] })).toEqual({ deleted: 2, kept: 0 });
    expect(manyDeleted({ deleted: ["a"], kept: [{ id: "b", error: "It still has a worktree." }, { id: "c", error: "Still going." }] })).toEqual({ deleted: 1, kept: 2, why: "It still has a worktree." });
  });
});
