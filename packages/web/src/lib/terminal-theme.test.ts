import { describe, expect, it } from "vitest";
import { contrast, terminalTheme } from "./terminal-theme.ts";

const ANSI = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"] as const;
const all = ANSI.flatMap((c) => [c, `bright${c[0]!.toUpperCase()}${c.slice(1)}`]) as Array<keyof ReturnType<typeof terminalTheme>>;

describe("terminal palettes", () => {
  it("measures contrast the WCAG way", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 0);
    expect(contrast("#777777", "#ffffff")).toBeCloseTo(4.48, 1);
  });

  for (const mode of ["light", "dark"] as const) {
    it(`every one of the 16 colours reads on the ${mode} background`, () => {
      const th = terminalTheme(mode);
      expect(contrast(th.foreground!, th.background!)).toBeGreaterThanOrEqual(12);
      for (const c of all) expect({ c, ratio: contrast(th[c] as string, th.background!) >= 3 }).toEqual({ c, ratio: true });
    });
  }

  it("the light and the dark palettes are the app's code surfaces", () => {
    expect(terminalTheme("light").background).toBe("#f6f6f7");
    expect(terminalTheme("dark").background).toBe("#0c0c0d");
  });
});
