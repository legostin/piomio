import { describe, expect, it } from "vitest";
import { SHOWN, WORK } from "./order";
import { CHAPTERS } from "./protocol";

describe("the order the page shows the demo in", () => {
  it("has every chapter of the demo exactly once", () => {
    expect([...SHOWN].sort()).toEqual([...CHAPTERS].sort());
  });

  it("opens on the project task", () => {
    expect(SHOWN[0]).toBe("project");
    expect(WORK).toContain("project");
  });
});
