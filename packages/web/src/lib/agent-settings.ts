// The rules of an agent's settings page, as plain functions: what a change saves, what a block shows. No React here.
import type { AgentDef, AgentThinking, ThinkingChoice, WorkKind } from "@piomio/shared";
import { sameBrain } from "@piomio/shared/thinking";
import { matchesAny } from "./glob";
import { agentMenuActions } from "./team";

export type AgentTab = "profile" | "character" | "thinking" | "abilities" | "access";
export const AGENT_TABS: readonly AgentTab[] = ["profile", "character", "thinking", "abilities", "access"];

/** The tab a request names, or "profile". */
export function agentTab(v: string | undefined): AgentTab {
  return AGENT_TABS.find((t) => t === v) ?? "profile";
}

export interface WhereValue {
  brains: string[];
  machines: string[];
}

/** A kind's own brain agrees with the list's first one: the same brain, or its kind wherever it runs (as brainsFor reads it). */
function agrees(pin: string, first: string): boolean {
  if (pin.includes("@")) return sameBrain(pin, first);
  const id = first.split("@")[0];
  return pin === id || pin === id.split(":")[0];
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * What a change in "where it thinks" saves. undefined: nothing (a computer with no brain there). When the change gives
 * the list another first brain, or binds the agent differently, the kinds of work whose own brain is now another one
 * lose that brain and the exact model and effort that held only on it; `thinking` is there only when something was dropped.
 */
export function whereChange(
  agent: Pick<AgentDef, "brains" | "machines" | "thinking">,
  next: WhereValue,
): (WhereValue & { thinking?: AgentThinking }) | undefined {
  if (next.machines.length && !next.brains.length) return undefined;
  const out: WhereValue & { thinking?: AgentThinking } = { brains: next.brains, machines: next.machines };
  const first = next.brains[0];
  const was = agent.brains[0];
  const moved = !was || !first || !sameBrain(was, first) || !sameList(agent.machines ?? [], next.machines);
  if (!first || !moved || !agent.thinking) return out;
  let dropped = false;
  const thinking: AgentThinking = {};
  for (const [kind, choice] of Object.entries(agent.thinking) as [WorkKind, ThinkingChoice][]) {
    if (!choice.brain || agrees(choice.brain, first)) {
      thinking[kind] = choice;
      continue;
    }
    dropped = true;
    const { brain: _brain, model: _model, effort: _effort, ...rest } = choice;
    if (Object.keys(rest).length) thinking[kind] = rest;
  }
  if (dropped) out.thinking = thinking;
  return out;
}

/** The list "Anywhere" comes back to: the remembered one when it has brains, else the bound one. */
export function anywhereList(remembered: string[] | undefined, bound: string[]): string[] {
  return remembered?.length ? remembered : bound;
}

/** What an agent's page remembers about "where" while it is open, whichever tab is shown. */
export interface WhereMemory {
  /** The "Anywhere" list as it last was: binding to a computer replaces it with one brain. */
  list?: string[];
}

export function noteWhere(memory: WhereMemory, value: WhereValue): void {
  if (!value.machines.length) memory.list = value.brains;
}

/**
 * The computer "where it thinks" shows as chosen: one tapped that has no brain (nothing was saved for it) only while it
 * has none, otherwise the one the agent is bound to.
 */
export function chosenComputer(tapped: string | undefined, bound: string | undefined, brainsOn: (id: string) => number): string | undefined {
  return tapped && !brainsOn(tapped) ? tapped : bound;
}

export interface SkillInfo {
  name: string;
  description?: string;
  agents: string[];
}

const byName = (a: SkillInfo, b: SkillInfo) => a.name.localeCompare(b.name);

/** own: the agent is a holder; team: nobody is; others: held, not by it. Each sorted by name. */
export function skillGroups(skills: SkillInfo[], agentId: string): { own: SkillInfo[]; team: SkillInfo[]; others: SkillInfo[] } {
  const own: SkillInfo[] = [];
  const team: SkillInfo[] = [];
  const others: SkillInfo[] = [];
  for (const s of skills) (s.agents.includes(agentId) ? own : s.agents.length ? others : team).push(s);
  return { own: own.sort(byName), team: team.sort(byName), others: others.sort(byName) };
}

/** The holders without the agent; undefined when it is the only one (then the action is "give to the whole team" = []). */
export function holdersWithout(skill: SkillInfo, agentId: string): string[] | undefined {
  const rest = skill.agents.filter((a) => a !== agentId);
  return rest.length ? rest : undefined;
}

export function holdersWith(skill: SkillInfo, agentId: string): string[] {
  return skill.agents.includes(agentId) ? skill.agents : [...skill.agents, agentId];
}

/** The agent's own patterns leave the skill out (no patterns = all). */
export function leftOutByPatterns(skill: string, patterns: string[]): boolean {
  return patterns.length > 0 && !matchesAny(skill, patterns);
}

/** A whole number ≥ 0 from the field's text, or undefined. */
export function parseRuns(text: string): number | undefined {
  const s = text.trim();
  return /^\d+$/.test(s) ? Number(s) : undefined;
}

/** Up to three lines, trimmed, empty ones dropped. */
export function startersFrom(lines: string[]): string[] {
  return lines
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 3);
}

/** "All tools": no globs, or just "*". */
export function allTools(tools: string[]): boolean {
  return !tools.length || (tools.length === 1 && tools[0] === "*");
}

/**
 * What the tools switch shows. "Only chosen" is the agent's own list, or what the person has just asked for: nothing is
 * saved until the first pattern is there, so `none` says the agent still has every tool.
 */
export function toolsShown(tools: string[], asked: boolean): { only: boolean; chosen: string[]; none: boolean } {
  const all = allTools(tools);
  return { only: !all || asked, chosen: all ? [] : tools, none: all && asked };
}

/** Archive, restore and delete as the agent's menu offers them (the companion comes and goes with its plugin: none). */
export function pageActions(agent: Pick<AgentDef, "archived" | "companion">): ("archive" | "restore" | "delete")[] {
  const offered = agentMenuActions({ isDefault: false, archived: agent.archived, companion: agent.companion, unread: 0, hasMessages: false });
  return offered.filter((a) => a === "archive" || a === "restore" || a === "delete");
}

/** What leaving a text field saves: the cleaned text when it was changed and passes the check, or why it cannot be. */
export function pendingText<E>(draft: string | undefined, saved: string, clean: (v: string) => string, check?: (v: string) => E | undefined): { text: string } | { error: E } | undefined {
  if (draft === undefined) return undefined;
  const text = clean(draft);
  if (text === saved) return undefined;
  const why = check?.(text);
  return why ? { error: why } : { text };
}

/** The text to put back into a field whose save was refused: what was sent, unless the person has typed on since. */
export function refusedText(ok: boolean, sent: string, draft: string | undefined): string | undefined {
  return ok || draft !== undefined ? undefined : sent;
}
