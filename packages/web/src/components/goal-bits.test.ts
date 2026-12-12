import { afterEach, describe, expect, it } from "vitest";
import type { GoalEvent } from "@piomio/shared";
import { adoptHubLocale, catalog } from "../i18n";
import { logText } from "./goal-bits";

const event = (o: Partial<GoalEvent>): GoalEvent => ({ id: "ge_1", goalId: "g_1", at: "2026-12-12T10:00:00.000Z", kind: "note", text: "The hub's words", by: "hub", ...o });
const ru = catalog.ru;

describe("a goal's log line", () => {
  afterEach(() => adoptHubLocale("en"));

  it("shows the hub's own words in the person's language, whatever the hub's", () => {
    adoptHubLocale("ru");
    expect(logText(event({ kind: "approved", text: "Started by you", by: "person", say: { key: "approved" } }))).toBe(ru["goals.logLine.approved"]);
    expect(logText(event({ kind: "paused", say: { key: "pausedMisses", params: { whyKey: "noReport" } } }))).toBe(
      ru["goals.logLine.pausedMisses"].replace("{why}", ru["goals.logLine.noReport"]),
    );
    expect(logText(event({ kind: "paused", say: { key: "pausedMisses", params: { why: "brain crashed" } } }))).toContain("brain crashed");
  });

  it("keeps the agent's words and unknown lines as written", () => {
    adoptHubLocale("ru");
    expect(logText(event({ kind: "report", text: "Prices of three hosts collected", by: "agent" }))).toBe("Prices of three hosts collected");
    expect(logText(event({ text: "Something new", say: { key: "later" as never } }))).toBe("Something new");
  });
});
