// The Projects tab's task groups (state/projects.ts): what needs the person first, then what works, what waits in
// line, and what is over.
import { describe, expect, it } from "vitest";
import type { Task } from "@piomio/shared";
import { groupTasks } from "./projects";

const task = (id: string, status: Task["status"], updatedAt = "2026-12-05T10:00:00.000Z"): Task =>
  ({ id, status, updatedAt, createdAt: updatedAt, title: id, goal: id, agentId: "dev", conversationId: `c_${id}`, background: false, createdBy: "user", projectId: "p1" }) as Task;

describe("project task groups", () => {
  it("groups tasks by needs-you/working/queued/done", () => {
    const g = groupTasks([
      task("run", "running"),
      task("ask", "waiting_input"),
      task("card", "waiting_approval"),
      task("line", "queued"),
      task("ok", "done"),
      task("gone", "cancelled"),
      task("broke", "failed"),
      task("held", "paused"),
    ]);
    expect(g.needsYou.map((t) => t.id).sort()).toEqual(["ask", "broke", "card", "held"]);
    expect(g.working.map((t) => t.id)).toEqual(["run"]);
    expect(g.queued.map((t) => t.id)).toEqual(["line"]);
    expect(g.done.map((t) => t.id).sort()).toEqual(["gone", "ok"]);
  });

  it("puts the latest first in each group", () => {
    const g = groupTasks([task("old", "running", "2026-12-05T09:00:00.000Z"), task("new", "running", "2026-12-05T11:00:00.000Z")]);
    expect(g.working.map((t) => t.id)).toEqual(["new", "old"]);
  });
});
