import { describe, expect, it } from "vitest";
import { projectPath, projectTab } from "./project-tab";

describe("projectTab", () => {
  it("is the tasks tab unless the address asks for the set-up", () => {
    expect(projectTab("")).toBe("tasks");
    expect(projectTab(undefined)).toBe("tasks");
    expect(projectTab("tab=tasks")).toBe("tasks");
    expect(projectTab("tab=anything")).toBe("tasks");
    expect(projectTab("tab=setup")).toBe("setup");
    expect(projectTab("?tab=setup")).toBe("setup");
    expect(projectTab("step=t1&tab=setup")).toBe("setup");
  });
});

describe("projectPath", () => {
  it("has no parameter on the default tab", () => {
    expect(projectPath("site")).toBe("/projects/site");
    expect(projectPath("site", "tasks")).toBe("/projects/site");
  });
  it("points at the set-up", () => {
    expect(projectPath("site", "setup")).toBe("/projects/site?tab=setup");
    expect(projectTab(projectPath("site", "setup").split("?")[1])).toBe("setup");
  });
  it("escapes the id", () => {
    expect(projectPath("a b/c", "setup")).toBe("/projects/a%20b%2Fc?tab=setup");
  });
});
