// The Projects tab's task groups (state/projects.ts): what needs the person first, then what works, what waits in
// line, and what is over.
import { describe, expect, it } from "vitest";
import type { Project, Task } from "@piomio/shared";
import { canOpenShell, groupTasks, isArchived, onProjectEvent, projects, projectView, splitProjects } from "./projects";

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

const project = (id: string, archivedAt?: string): Project =>
  ({ id, name: id, machine: "local", path: `/code/${id}`, baseBranch: "main", remote: false, setup: [], run: {}, maxParallel: 3, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", ...(archivedAt ? { archivedAt } : {}) }) as Project;

describe("archived projects", () => {
  it("splitProjects puts archived apart, newest archived first", () => {
    const { active, archived } = splitProjects([project("a"), project("old", "2026-12-02T00:00:00.000Z"), project("b"), project("new", "2026-12-05T00:00:00.000Z")]);
    expect(active.map((p) => p.id)).toEqual(["a", "b"]);
    expect(archived.map((p) => p.id)).toEqual(["new", "old"]);
  });

  it("project.removed drops it from the list and closes its view", () => {
    projects.set([project("a"), project("b")]);
    projectView.set({ project: project("a"), tasks: [], terminals: [], shell: false });
    onProjectEvent({ type: "project.removed", data: { id: "a" } });
    expect(projects.get()?.map((p) => p.id)).toEqual(["b"]);
    expect(projectView.get()).toBeNull();
    onProjectEvent({ type: "project.removed", data: { id: "b" } });
    expect(projects.get()).toEqual([]);
  });
});

describe("an archived project on screen", () => {
  it("archiving updates the list through project.updated and the page shows the archived state", () => {
    projects.set([project("a"), project("b")]);
    projectView.set({ project: project("a"), tasks: [], terminals: [], shell: true });
    onProjectEvent({ type: "project.updated", data: project("a", "2026-12-06T10:00:00.000Z") });
    const { active, archived } = splitProjects(projects.get()!);
    expect(active.map((p) => p.id)).toEqual(["b"]);
    expect(archived.map((p) => p.id)).toEqual(["a"]);
    expect(isArchived(projectView.get()!.project)).toBe(true);
    expect(canOpenShell(projectView.get()!)).toBe(false);
    onProjectEvent({ type: "project.updated", data: project("a") });
    expect(isArchived(projectView.get()!.project)).toBe(false);
    expect(canOpenShell(projectView.get()!)).toBe(true);
  });
});
