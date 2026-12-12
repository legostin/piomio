import { describe, expect, it } from "vitest";
import { agentMessage, filterItems, tasksToFind } from "./palette.ts";

const team = [
  { id: "research", name: "Researcher" },
  { id: "lead", name: "Research lead" },
  { id: "dev", name: "Developer" },
];

describe("the search palette", () => {
  it("ranks a title that starts with the query first", () => {
    const items = [
      { title: "Add agent", group: "Actions" },
      { title: "Agents", group: "Go to" },
    ];
    expect(filterItems(items, "ag").map((i) => i.title)).toEqual(["Agents", "Add agent"]);
    expect(filterItems(items, "  ")).toBe(items);
    expect(filterItems(items, "zzz")).toEqual([]);
  });

  it("finds a row by the words behind it, after the rows named so", () => {
    const items = [
      { title: "General", group: "Go to", words: "Language Time zone Quiet hours" },
      { title: "Quiet evening digest", group: "Channels" },
    ];
    expect(filterItems(items, "quiet hours").map((i) => i.title)).toEqual(["General"]);
    expect(filterItems(items, "quiet").map((i) => i.title)).toEqual(["Quiet evening digest", "General"]);
    // Two letters are in every sentence: they find names only.
    expect(filterItems(items, "ho")).toEqual([]);
  });

  it("shows the best few rows of a long list", () => {
    const tasks = Array.from({ length: 20 }, (_, i) => ({ title: `Report ${i}`, group: "Tasks", found: "tasks" }));
    const items = [...tasks, { title: "Reports channel", group: "Channels", found: "channels" }, { title: "Report an issue", group: "Actions" }];
    const found = filterItems(items, "report", 3);
    expect(found.filter((i) => i.group === "Tasks").map((i) => i.title)).toEqual(["Report 0", "Report 1", "Report 2"]);
    expect(found.map((i) => i.title)).toContain("Reports channel");
    expect(found.map((i) => i.title)).toContain("Report an issue");
  });

  it("lists tasks with what is going on first, then the newest, without errands", () => {
    const list = [
      { id: "old-done", status: "done", updatedAt: "2026-12-01T10:00:00.000Z" },
      { id: "waiting", status: "waiting_input", updatedAt: "2026-11-01T10:00:00.000Z" },
      { id: "errand", kind: "errand", status: "running", updatedAt: "2026-12-12T10:00:00.000Z" },
      { id: "new-done", status: "done", updatedAt: "2026-12-10T10:00:00.000Z" },
    ];
    expect(tasksToFind(list, ["running", "waiting_input"]).map((x) => x.id)).toEqual(["waiting", "new-done", "old-done"]);
  });

  it("an agent's name and words in one line are a message for it", () => {
    expect(agentMessage("Developer fix the build", team)).toEqual({ agent: team[2], text: "fix the build" });
    expect(agentMessage("developer: fix the build ", team)).toEqual({ agent: team[2], text: "fix the build" });
    // The longest whole name wins.
    expect(agentMessage("research lead plan the week", team)?.agent.id).toBe("lead");
    expect(agentMessage("researcher plan the week", team)?.agent.id).toBe("research");
  });

  it("the start of a name is enough when only one agent is called so", () => {
    expect(agentMessage("dev fix the build", team)).toEqual({ agent: team[2], text: "fix the build" });
    expect(agentMessage("res plan the week", team)).toBeUndefined();
    expect(agentMessage("d fix", team)).toBeUndefined();
  });

  it("a name alone, or words that name nobody, are a search", () => {
    expect(agentMessage("Developer", team)).toBeUndefined();
    expect(agentMessage("Developer   ", team)).toBeUndefined();
    expect(agentMessage("settings memory", team)).toBeUndefined();
    expect(agentMessage("", team)).toBeUndefined();
  });

  it("a longer agent's name, whole or half typed, is not a message for the one with the shorter name", () => {
    const two = [
      { id: "research", name: "Research" },
      { id: "lead", name: "Research lead" },
    ];
    expect(agentMessage("Research lead", two)).toBeUndefined();
    expect(agentMessage("research le", two)).toBeUndefined();
    expect(agentMessage("Research lead plan the week", two)).toEqual({ agent: two[1], text: "plan the week" });
    expect(agentMessage("Research look into it", two)).toEqual({ agent: two[0], text: "look into it" });
  });
});
