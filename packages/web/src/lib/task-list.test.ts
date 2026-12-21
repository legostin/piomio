import { describe, expect, it } from "vitest";
import { canDelete, foldOver, manyDeleted, splitEarlier, withoutTask } from "./task-list";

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

  describe("the finished group", () => {
    const day = (n: number) => new Date(now - n * 86_400_000).toISOString();
    // Newest first: seven of the last month, three older.
    const over = [...[1, 2, 3, 4, 5, 6, 7].map((n) => task(`r${n}`, n % 2 ? "done" : "failed", day(n))), ...[40, 50, 60].map((n) => task(`e${n}`, "done", day(n)))];
    const ids = (list: Array<{ id: string }>) => list.map((x) => x.id);

    it("shows the latest few, with the rest of the month one tap away", () => {
      const f = foldOver(over, { few: 5, active, now });
      expect(ids(f.rows)).toEqual(["r1", "r2", "r3", "r4", "r5"]);
      expect(f).toMatchObject({ more: 2, behind: 0, old: [] });
    });

    it("offers Earlier, and deleting what is behind it, once the month is in sight", () => {
      const f = foldOver(over, { few: 5, all: true, active, now });
      expect(ids(f.rows)).toEqual(["r1", "r2", "r3", "r4", "r5", "r6", "r7"]);
      expect(f.more).toBe(0);
      expect(f.behind).toBe(3);
      expect(ids(f.old)).toEqual(["e40", "e50", "e60"]);
    });

    it("offers Earlier at once when the month holds no more than the few", () => {
      const f = foldOver(over.slice(4), { few: 5, active, now });
      expect(ids(f.rows)).toEqual(["r5", "r6", "r7"]);
      expect(f).toMatchObject({ more: 0, behind: 3 });
      expect(ids(foldOver(over.slice(7), { few: 5, active, now }).rows)).toEqual([]);
      expect(foldOver(over.slice(7), { few: 5, active, now }).behind).toBe(3);
    });

    it("shows everything once Earlier is open, and still offers to delete the old ones", () => {
      const f = foldOver(over, { few: 5, all: true, earlier: true, active, now });
      expect(f.rows).toHaveLength(10);
      expect(f).toMatchObject({ more: 0, behind: 0 });
      expect(ids(f.old)).toEqual(["e40", "e50", "e60"]);
    });

    it("shows every match of a search, with nothing to open or delete", () => {
      expect(foldOver(over, { few: 5, searching: true, active, now })).toEqual({ rows: over, more: 0, behind: 0, old: [] });
    });

    it("is empty for no finished tasks", () => {
      expect(foldOver([], { few: 5, active, now })).toEqual({ rows: [], more: 0, behind: 0, old: [] });
    });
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
