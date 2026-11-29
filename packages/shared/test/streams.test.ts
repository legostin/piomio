import { describe, expect, it } from "vitest";
import { streamNameError, STREAM_LIMITS } from "../src/streams.ts";

describe("a stream's name", () => {
  it("takes paths of lower-case segments", () => {
    for (const ok of ["ms", "site/api/ms", "uptime/api-example.com/up", "a_b.c-d/0", "a".repeat(STREAM_LIMITS.nameMax)]) expect(streamNameError(ok)).toBeUndefined();
  });

  it("refuses what is not one", () => {
    for (const bad of ["", "Site/ms", "site//ms", "/ms", "ms/", "site/ ms", "site/-ms", "сайт/ms", "a".repeat(97), 5, null])
      expect(streamNameError(bad), String(bad)).toMatch(/\S/);
  });
});
