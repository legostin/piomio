import { describe, expect, it } from "vitest";
import { containment, overlap, stems } from "../src/stems.ts";

describe("word stems", () => {
  it("keeps what the memory plugin's helpers did", () => {
    expect(stems("пробки до дома")).toEqual(["пробк", "дом"]);
    expect(stems("сколько ехать домой")).toContain("дом");
    expect(stems("да")).toEqual([]);
    expect(stems("ок, спасибо")).toEqual([]);
    expect(containment(stems("пробки до дома"), stems("как там на дорогах домой"))).toBe(0.5);
    expect(overlap(["a", "b"], ["b", "c"])).toBeCloseTo(1 / 3);
  });
});
