import { describe, expect, it } from "vitest";
import { agentMessage, filterItems } from "./palette.ts";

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
});
