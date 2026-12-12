import { describe, expect, it } from "vitest";
import en from "../../../../core/src/locales/en.ts";
import ru from "../../../../core/src/locales/ru.ts";
import { HUB_WORDS, hubWords } from "./hub-words";

describe("the demo hub’s words", () => {
  it("are core’s own, in both languages", () => {
    for (const [key, text] of Object.entries(HUB_WORDS.en)) expect(text, key).toBe((en as Record<string, string>)[key]);
    for (const [key, text] of Object.entries(HUB_WORDS.ru)) expect(text, key).toBe((ru as Record<string, string>)[key]);
  });

  it("fill their places and plurals", () => {
    expect(hubWords("en", "workflow.reworkNote", { stage: "Review", round: 1, max: 3, summary: "x" })).toBe("“Review” sent the work back (round 1 of 3): x");
    expect(hubWords("ru", "workflow.decisions.held", { n: 1 })).toContain("1 решение");
    expect(hubWords("zh", "budget.extended", { more: "$4", cap: "$8" })).toBe("The budget grew by $4: $8 now.");
  });
});
