// Habits (docs/superpowers/specs/2026-12-05-habit-skills-design.md): an agent offers to keep a job as a skill when the
// person asks it for the same job again. This is the hub's part: a journal of the person's own requests to an agent in
// their dialog (their words, the errands handed out for them, the skills used) and a count of each skill's use. The
// agent judges whether two requests are one job; the hub only collects and counts. It joins a turn through the hooks
// turn.context and tool.after and one call from the runner when a dialog's turn is over (app.ts, runner.ts).
//
// The journal holds the person's own words, errand goals the agent wrote and skill names: never tool results, never
// text from outside, and nothing of it is logged. No method here throws: a habit never breaks a turn.
import { newId as sharedNewId, stems } from "@piomio/shared";
import type { QuickModel } from "../bare-ask.ts";
import type { Db } from "../db.ts";
import { ENTRY_TEXT_MAX, KEEP_DAYS, localParts } from "./rules.ts";
import { HabitStore, type Entry } from "./store.ts";

export { HabitStore } from "./store.ts";
export type { Entry, Group, Habit, HabitStatus, SkillUse } from "./store.ts";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** An errand handed out this long after a request's turn still belongs to that request. */
const GOAL_AFTER_MINUTES = 10;
/** An entry still open after this long was left by a turn that never ended (the hub died under it). */
const STALE_OPEN_HOURS = 6;
/** How many errand goals and skill names one entry keeps. */
const GOALS_MAX = 8;
const SKILLS_MAX = 8;
/** The journal's old entries are thrown away at most this often. */
const PURGE_EVERY_MS = HOUR_MS;

export interface HabitsDeps {
  db: Db;
  settings: () => { habits: boolean; timezone: string };
  /** The conversation's kind and agent; undefined when it is gone. */
  conversation: (id: string) => { kind: string; agentId: string } | undefined;
  /** A task's goal and the dialog it was started from (Task.parentConversationId). */
  taskOf: (taskId: string) => { parent?: string; goal: string } | undefined;
  /** The agent has this skill now (it exists and the agent holds it). */
  hasSkill: (agentId: string, skill: string) => boolean;
  quick?: QuickModel;
  now?: () => Date;
  /** Ids: entries "hq_", groups "hg_", habits "hb_". */
  newId?: (prefix: string) => string;
}

/** What the runner tells turn.context about one input of a turn. */
export interface TurnInput {
  agentId: string;
  conversationId: string;
  taskId?: string;
  background: boolean;
  fromUser: boolean;
  /** The person's own words in this input, without what the hub put around them; absent when there are none. */
  words?: string;
}

/** What the gateway tells tool.after. */
export interface ToolDone {
  tool: string;
  input: any;
  result: { isError?: boolean; _meta?: Record<string, unknown> };
  context: { agentId: string; conversationId: string; taskId?: string };
}

const cut = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, ENTRY_TEXT_MAX);

export class Habits {
  readonly store: HabitStore;
  private readonly d: HabitsDeps;
  private readonly now: () => Date;
  private readonly newId: (prefix: string) => string;
  private purgedAt = 0;

  constructor(d: HabitsDeps) {
    this.d = d;
    this.store = new HabitStore(d.db);
    this.now = d.now ?? (() => new Date());
    this.newId = d.newId ?? sharedNewId;
  }

  /** turn.context: journals the person's request. */
  context(p: TurnInput): { context: string } | undefined {
    try {
      this.journal(p);
    } catch {
      // The journal is a convenience: the turn goes on without it.
    }
    return undefined;
  }

  /** tool.after: an errand's goal, a skill used. */
  toolAfter(p: ToolDone): void {
    try {
      if (p.result?.isError && p.tool !== "skill_run") return;
      if (p.tool === "task_delegate") this.goal(p);
      else if (p.tool === "skill_load") {
        if (p.input?.script !== true) this.skillUsed(p, false);
      } else if (p.tool === "skill_run") {
        // Only a run that started is a use: a refusal before it (no script, not this agent's skill) is not.
        if (p.result?._meta?.ran === true) this.skillUsed(p, !!p.result.isError);
      }
    } catch {
      // As above.
    }
  }

  /** A skill's script ran with no model (a task that starts with its script). */
  used(skill: string, failed: boolean): void {
    try {
      if (skill) this.store.used(skill, this.now().toISOString(), failed);
    } catch {
      // As above.
    }
  }

  /** The runner, when a dialog's turn is over (or the person stopped it). */
  turnEnded(conversationId: string, failed: boolean): void {
    try {
      const open = this.store.openEntry(conversationId);
      if (open) this.store.updateEntry(open.id, { open: false, failed });
      const t = this.now().getTime();
      if (t - this.purgedAt >= PURGE_EVERY_MS) {
        this.purgedAt = t;
        this.store.purge(new Date(t - KEEP_DAYS * DAY_MS).toISOString());
      }
    } catch {
      // As above.
    }
  }

  deleteAgent(agentId: string): void {
    try {
      this.store.deleteAgent(agentId);
    } catch {
      // As above.
    }
  }

  /** The entry of this input: a new one, or the open one of the turn it joins. Undefined when it is not a request. */
  private journal(p: TurnInput): Entry | undefined {
    if (!p.fromUser || p.background || p.taskId || !this.d.settings().habits) return undefined;
    const conv = this.d.conversation(p.conversationId);
    if (conv?.kind !== "main") return undefined;
    const words = cut(p.words ?? "");
    const at = this.now();
    let open = this.store.openEntry(p.conversationId);
    if (open && at.getTime() - Date.parse(open.at) > STALE_OPEN_HOURS * HOUR_MS) {
      this.store.updateEntry(open.id, { open: false, failed: true });
      open = undefined;
    }
    // "да", "ок", a file with no words: not a request.
    if (!stems(words).length) return open;
    if (open) {
      // More words for the running turn (or its start tried again on another brain): one request.
      if (!open.text.includes(words)) this.store.updateEntry(open.id, { text: cut(`${open.text} ${words}`) });
      return this.store.entry(open.id);
    }
    const id = this.newId("hq_");
    this.store.addEntry({ id, agentId: conv.agentId, conversationId: p.conversationId, at: at.toISOString(), ...localParts(at, this.d.settings().timezone), text: words });
    return this.store.entry(id);
  }

  /** The dialog's entry a call made there belongs to: the open one, or the last one for a few minutes after its turn. */
  private entryIn(conversationId: string): Entry | undefined {
    const open = this.store.openEntry(conversationId);
    if (open) return open;
    const last = this.store.lastEntry(conversationId);
    return last && this.now().getTime() - Date.parse(last.at) < GOAL_AFTER_MINUTES * MINUTE_MS ? last : undefined;
  }

  private goal(p: ToolDone): void {
    // Only what the dialog's agent hands out for the request: an errand's own errands are its business.
    if (p.context.taskId || !this.d.settings().habits) return;
    const goal = typeof p.input?.goal === "string" ? cut(p.input.goal) : "";
    if (!goal) return;
    const e = this.entryIn(p.context.conversationId);
    if (!e || e.goals.includes(goal) || e.goals.length >= GOALS_MAX) return;
    this.store.updateEntry(e.id, { goals: [...e.goals, goal] });
  }

  private skillUsed(p: ToolDone, failed: boolean): void {
    const name = typeof p.input?.name === "string" ? p.input.name.trim() : "";
    if (!name) return;
    this.store.used(name, this.now().toISOString(), failed);
    if (!this.d.settings().habits) return;
    const e = p.context.taskId ? this.entryOfTask(p.context.taskId) : this.entryIn(p.context.conversationId);
    if (!e || e.skills.includes(name) || e.skills.length >= SKILLS_MAX) return;
    this.store.updateEntry(e.id, { skills: [...e.skills, name] });
  }

  /** The request a task was handed out for: the entry of its dialog that holds its goal (the newest such). */
  private entryOfTask(taskId: string): Entry | undefined {
    const task = this.d.taskOf(taskId);
    if (!task?.parent || this.d.conversation(task.parent)?.kind !== "main") return undefined;
    const goal = cut(task.goal);
    const agentId = this.d.conversation(task.parent)!.agentId;
    return this.store
      .entriesOf(agentId)
      .filter((e) => e.conversationId === task.parent && e.goals.includes(goal))
      .at(-1);
  }
}
