import { describe, expect, it } from "vitest";
import { lookToward } from "./typing.ts";

describe("where a face looks", () => {
  it("turns its eyes toward the point, never further than its reach", () => {
    expect(lookToward(0, 0, 0, 500, 3)).toEqual({ x: 0, y: 3 });
    expect(lookToward(0, 0, 300, 400, 5)).toEqual({ x: 3, y: 4 });
    expect(lookToward(100, 100, 100, 100)).toEqual({ x: 0, y: 0 });
  });
});
