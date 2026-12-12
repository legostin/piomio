import { describe, expect, it } from "vitest";
import { createStage } from "./stage";

describe("the stage under the settings panel", () => {
  it("is the start page when the app opens at a section's address", () => {
    const stage = createStage();
    expect(stage.path()).toBe("/");
    expect(stage.path("new=1")).toBe("/?new=1");
  });

  it("stays the page the person was on", () => {
    const stage = createStage();
    stage.remember("/agent/researcher");
    expect(stage.path()).toBe("/agent/researcher");
    expect(stage.path("new=1")).toBe("/agent/researcher?new=1");
    stage.remember("/tasks/t_1");
    expect(stage.path()).toBe("/tasks/t_1");
  });

  it("is its own for the second page of a split window", () => {
    const main = createStage();
    const side = createStage("/agent/leo");
    main.remember("/agent/researcher");
    expect(side.path()).toBe("/agent/leo");
  });
});
