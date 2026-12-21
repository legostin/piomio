import { describe, expect, it } from "vitest";
import { listed, stepNode, taskHref, taskPath } from "./task-path";

describe("taskPath", () => {
  it("opens an ordinary task as its conversation", () => {
    expect(taskPath({ id: "t_1" })).toBe("/tasks/t_1");
  });

  it("opens a project's task on its page in the project", () => {
    expect(taskPath({ id: "t_1", projectId: "prj a" })).toBe("/projects/prj%20a/t_1");
  });

  it("opens a workflow step's task on its project task, at that step", () => {
    expect(taskPath({ id: "t_step", projectId: "prj", kind: "stage", parentTaskId: "t_1" })).toBe("/projects/prj/t_1?step=t_step");
  });

  it("falls back to the plain address for a step with no parent", () => {
    expect(taskPath({ id: "t_step", kind: "stage" })).toBe("/tasks/t_step");
  });
});

describe("taskHref", () => {
  const known = [{ id: "t_1", projectId: "prj" }, { id: "t_2" }];

  it("follows the rule for a task at hand", () => {
    expect(taskHref("t_1", known)).toBe("/projects/prj/t_1");
    expect(taskHref("t_2", known)).toBe("/tasks/t_2");
  });

  it("gives the plain address for a task it does not know (the page there moves on)", () => {
    expect(taskHref("t_9", known)).toBe("/tasks/t_9");
    expect(taskHref("t_9", null)).toBe("/tasks/t_9");
  });
});

describe("stepNode", () => {
  const jobs = { code: {}, review: { taskId: "t_step" } };

  it("finds the node a step's task ran as", () => {
    expect(stepNode(jobs, "t_step")).toBe("review");
  });

  it("finds nothing for another task, or with no step", () => {
    expect(stepNode(jobs, "t_other")).toBeUndefined();
    expect(stepNode(jobs, null)).toBeUndefined();
    expect(stepNode(undefined, "t_step")).toBeUndefined();
  });
});

describe("listed", () => {
  it("keeps a workflow step's own task out of the lists", () => {
    expect([{ kind: "stage" }, { kind: "goal" }, {}].map(listed)).toEqual([false, true, true]);
  });
});
