import { describe, expect, it } from "vitest";
import type { AgentDef } from "@piomio/shared";
import {
  agentTab,
  allTools,
  anywhereList,
  chosenComputer,
  holdersWith,
  holdersWithout,
  leftOutByPatterns,
  noteWhere,
  pageActions,
  parseRuns,
  pendingText,
  refusedText,
  skillGroups,
  startersFrom,
  toolsShown,
  whereChange,
} from "./agent-settings";

type Where = Pick<AgentDef, "brains" | "machines" | "thinking">;
const agent = (over: Partial<Where> = {}): Where => ({ brains: ["claude-code@local", "codex@local"], machines: [], thinking: undefined, ...over });

describe("where it thinks", () => {
  it("saves a reorder below the first brain as it is, pins untouched", () => {
    const a = agent({ brains: ["a@local", "b@local", "c@local"], thinking: { chat: { brain: "a@local", model: "opus", effort: "high" } } });
    expect(whereChange(a, { brains: ["a@local", "c@local", "b@local"], machines: [] })).toEqual({ brains: ["a@local", "c@local", "b@local"], machines: [] });
  });
  it("a new first brain takes the pin and its exact model and effort off the choices that named another; the preset stays", () => {
    const a = agent({ thinking: { chat: { brain: "claude-code@local", model: "opus", effort: "high", preset: "deep" }, task: { preset: "fast" } } });
    expect(whereChange(a, { brains: ["codex@local", "claude-code@local"], machines: [] })).toEqual({
      brains: ["codex@local", "claude-code@local"],
      machines: [],
      thinking: { chat: { preset: "deep" }, task: { preset: "fast" } },
    });
  });
  it("a choice left with nothing goes away", () => {
    const a = agent({ thinking: { chat: { brain: "claude-code@local", model: "opus" } } });
    expect(whereChange(a, { brains: ["codex@local"], machines: [] })!.thinking).toEqual({});
  });
  it("a pin by the brain's kind agrees with that kind on any machine", () => {
    const a = agent({ brains: ["claude-code@local", "codex@mach_1"], thinking: { chat: { brain: "codex", model: "gpt-5" } } });
    expect(whereChange(a, { brains: ["codex@mach_1", "claude-code@local"], machines: [] })!.thinking).toBeUndefined();
  });
  it("binding to a computer drops a pin to a brain that is not the one chosen there, even with the same first brain", () => {
    const a = agent({ brains: ["a@local", "b@local"], thinking: { task: { brain: "b@local", effort: "low" } } });
    expect(whereChange(a, { brains: ["a@local"], machines: ["mac"] })).toEqual({ brains: ["a@local"], machines: ["mac"], thinking: {} });
  });
  it("a computer with no brain there saves nothing", () => {
    expect(whereChange(agent(), { brains: [], machines: ["mach_1"] })).toBeUndefined();
  });
  it("Anywhere gets its list back", () => {
    expect(anywhereList(["a@local", "b@local"], ["c@mach_1"])).toEqual(["a@local", "b@local"]);
    expect(anywhereList(undefined, ["c@mach_1"])).toEqual(["c@mach_1"]);
    expect(anywhereList([], ["c@mach_1"])).toEqual(["c@mach_1"]);
  });
});

describe("an agent's skills", () => {
  const skills = [
    { name: "post", agents: ["smm"] },
    { name: "digest", agents: ["smm", "leo"] },
    { name: "pdf", agents: [] },
    { name: "audit", agents: ["leo"] },
  ];
  it("are its own, the team's, or others'", () => {
    const g = skillGroups(skills, "smm");
    expect(g.own.map((s) => s.name)).toEqual(["digest", "post"]);
    expect(g.team.map((s) => s.name)).toEqual(["pdf"]);
    expect(g.others.map((s) => s.name)).toEqual(["audit"]);
  });
  it("taking away keeps the others; the only holder cannot be taken away, only give to the team", () => {
    expect(holdersWithout(skills[1], "smm")).toEqual(["leo"]);
    expect(holdersWithout(skills[0], "smm")).toBeUndefined();
    expect(holdersWith(skills[3], "smm")).toEqual(["leo", "smm"]);
    expect(holdersWith(skills[0], "smm")).toEqual(["smm"]);
  });
  it("knows when the agent's own patterns leave a skill out", () => {
    expect(leftOutByPatterns("digest", ["post-*"])).toBe(true);
    expect(leftOutByPatterns("digest", ["*"])).toBe(false);
    expect(leftOutByPatterns("digest", [])).toBe(false);
  });
});

describe("the fields' texts", () => {
  it("runs a day: a whole number from 0", () => {
    expect(parseRuns(" 30 ")).toBe(30);
    expect(parseRuns("0")).toBe(0);
    for (const bad of ["", "-1", "1.5", "many", "1e2"]) expect(parseRuns(bad)).toBeUndefined();
  });
  it("starters: trimmed, no empty lines, three at most", () => {
    expect(startersFrom(["  Find news ", "", "Check the site", "c", "d"])).toEqual(["Find news", "Check the site", "c"]);
  });
  it("all tools: no globs or a lone star", () => {
    expect(allTools([])).toBe(true);
    expect(allTools(["*"])).toBe(true);
    expect(allTools(["browser_*"])).toBe(false);
  });
  it("a tab from a request", () => {
    expect(agentTab("thinking")).toBe("thinking");
    expect(agentTab("nope")).toBe("profile");
    expect(agentTab(undefined)).toBe("profile");
  });
});

describe("what the page keeps while it is open", () => {
  it("the Anywhere list is remembered past a binding, whatever tab was looked at meanwhile", () => {
    const memory: { list?: string[] } = {};
    noteWhere(memory, { brains: ["a@local", "b@local", "c@local"], machines: [] });
    noteWhere(memory, { brains: ["a@local"], machines: ["mach_1"] });
    expect(anywhereList(memory.list, ["a@local"])).toEqual(["a@local", "b@local", "c@local"]);
    noteWhere(memory, { brains: ["c@local"], machines: [] });
    expect(memory.list).toEqual(["c@local"]);
  });
  it("a tapped computer with no brain is shown as chosen only while it has none", () => {
    const brainsOn = (n: Record<string, number>) => (id: string) => n[id] ?? 0;
    expect(chosenComputer("pc", "mac", brainsOn({ mac: 1 }))).toBe("pc");
    expect(chosenComputer("pc", "mac", brainsOn({ mac: 1, pc: 1 }))).toBe("mac");
    expect(chosenComputer("pc", undefined, brainsOn({ pc: 2 }))).toBeUndefined();
    expect(chosenComputer(undefined, "mac", brainsOn({}))).toBe("mac");
  });
  it("the tools switch follows the agent's list, and says when nothing is chosen yet", () => {
    expect(toolsShown(["browser_*"], false)).toEqual({ only: true, chosen: ["browser_*"], none: false });
    expect(toolsShown(["*"], false)).toEqual({ only: false, chosen: [], none: false });
    expect(toolsShown(["*"], true)).toEqual({ only: true, chosen: [], none: true });
    expect(toolsShown([], true)).toEqual({ only: true, chosen: [], none: true });
  });
  it("the page offers the actions the agent's menu has: none for the companion", () => {
    expect(pageActions({})).toEqual(["archive", "delete"]);
    expect(pageActions({ archived: true })).toEqual(["restore", "delete"]);
    expect(pageActions({ companion: true })).toEqual([]);
    expect(pageActions({ companion: true, archived: true })).toEqual(["restore", "delete"]);
  });
});

describe("a text field that saves when left", () => {
  const name = (v: string) => (v ? undefined : "empty");
  const trim = (v: string) => v.trim();
  it("saves a changed text that passes its check, cleaned", () => {
    expect(pendingText(" Leon ", "Leo", trim, name)).toEqual({ text: "Leon" });
    expect(pendingText("line \n", "line", (v) => v)).toEqual({ text: "line \n" });
  });
  it("saves nothing when the text was not touched or is the saved one again", () => {
    expect(pendingText(undefined, "Leo", trim, name)).toBeUndefined();
    expect(pendingText(" Leo ", "Leo", trim, name)).toBeUndefined();
  });
  it("a text that cannot be saved gives the reason", () => {
    expect(pendingText("  ", "Leo", trim, name)).toEqual({ error: "empty" });
  });
  it("a refused text comes back into the field, unless the person has typed on", () => {
    expect(refusedText(false, "Leon", undefined)).toBe("Leon");
    expect(refusedText(false, "Leon", "Leona")).toBeUndefined();
    expect(refusedText(true, "Leon", undefined)).toBeUndefined();
  });
});
