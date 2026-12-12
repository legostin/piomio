import { describe, expect, it } from "vitest";
import { splitEarlier } from "./task-list";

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
});
