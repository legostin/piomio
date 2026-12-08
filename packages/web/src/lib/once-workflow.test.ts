import { describe, expect, it } from "vitest";
import { startRun, type Workflow } from "@piomio/shared/workflows";
import { onceSaves, onceToSave } from "./once-workflow";

describe("saving a one-off workflow to the project", () => {
  it("keeps the run's name, rounds and stages, and none of its progress", () => {
    const w: Workflow = {
      id: "once",
      name: "For this task",
      maxRounds: 2,
      stages: [
        { id: "look", nodes: [{ id: "look", kind: "agent", workspace: "read", prompt: "Read the code" }] },
        { id: "code", nodes: [{ id: "code", kind: "code" }] },
      ],
    };
    const run = { ...startRun(w), at: 1, round: 1, jobs: { look: { status: "passed" as const, attempts: 1 }, code: { status: "running" as const, attempts: 2 } } };
    const saved = onceToSave(run);
    expect(saved).toEqual({ name: "For this task", maxRounds: 2, stages: w.stages });
    expect(saved.stages).not.toBe(run.stages);
  });

  it("never becomes the project's default: a project on Quick keeps Quick as its default", () => {
    const run = startRun({ id: "once", name: "For this task", maxRounds: 3, stages: [{ id: "look", nodes: [{ id: "look", kind: "agent", workspace: "read" }] }] });
    const fresh = onceSaves({ workflows: [] }, run);
    expect(fresh.map((w) => [w.name, !!w.isDefault])).toEqual([["Quick", true], ["For this task", false]]);
    const has = onceSaves({ workflows: [{ id: "ci", name: "CI", maxRounds: 3, isDefault: true, stages: [] }] }, run);
    expect(has.map((w) => [w.name, !!w.isDefault])).toEqual([["For this task", false]]);
    expect(has[0].id).toBe("");
  });
});
