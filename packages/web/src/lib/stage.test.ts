import { beforeEach, describe, expect, it } from "vitest";
import { forgetStage, rememberStage, stagePath } from "./stage";

describe("the stage under the settings panel", () => {
  beforeEach(forgetStage);

  it("is the start page when the app opens at a section's address", () => {
    expect(stagePath()).toBe("/");
    expect(stagePath("new=1")).toBe("/?new=1");
  });

  it("stays the chat the person was in", () => {
    rememberStage("/agent/researcher");
    expect(stagePath()).toBe("/agent/researcher");
    expect(stagePath("new=1")).toBe("/agent/researcher?new=1");
    rememberStage("/tasks/t_1");
    expect(stagePath()).toBe("/tasks/t_1");
  });
});
