// The tools an agent keeps its goals with (goals/engine.ts): every agent has them, in a chat, a task and its own
// sessions. goal_progress closes a session on a goal; the person's yes for more autonomy is hub_agent_autonomy's card
// (tools/hub-tools.ts).

import type { Goal, MessagePart, ToolCallContext, ToolDescriptor, ToolResult } from "@piomio/shared";
import type { ToolRegistry } from "../tools/registry.ts";
import type { GoalEngine } from "./engine.ts";
import { REFLECT } from "./engine.ts";

export const GOAL_TOOLS = ["goal_list", "goal_propose", "goal_update", "goal_progress"];

export interface GoalToolDeps {
  registry: ToolRegistry;
  engine: () => GoalEngine;
  /** Add a card to the reply the agent is writing (SessionRunner.attachPart). */
  attachPart: (conversationId: string, part: MessagePart) => void;
  timezone: () => string;
  getTask: (id: string) => { goalId?: string } | undefined;
}

const text = (t: string, isError = false): ToolResult => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });

export function registerGoalTools(d: GoalToolDeps): void {
  const reg = (spec: Omit<ToolDescriptor, "owner">, fn: (input: any, ctx: ToolCallContext) => ToolResult | Promise<ToolResult>) =>
    d.registry.register({ ...spec, owner: "core" }, async (input, ctx) => {
      try {
        return await fn(input ?? {}, ctx);
      } catch (e: any) {
        return text(e?.message ?? String(e), true);
      }
    });
  const when = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: d.timezone(), dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
  const caller = (ctx: ToolCallContext) => ({ agentId: ctx.agentId, conversationId: ctx.conversationId, ...(ctx.taskId ? { taskId: ctx.taskId } : {}), background: ctx.background, tainted: ctx.tainted });
  const line = (g: Goal) =>
    `- ${g.id} [${g.status}${g.held ? ", held: today's budget is spent" : ""}${g.taskId ? ", working now" : ""}] “${g.title}” (${g.kind}, ${g.horizon}, priority ${g.priority}` +
    `${typeof g.progress === "number" && g.horizon === "finite" ? `, ${g.progress}%` : ""}${g.nextAt && g.status === "active" && !g.taskId ? `, next look ${when(g.nextAt)}` : ""}${g.waiting ? `, waiting for: ${g.waiting}` : ""})` +
    `\n  Outcome: ${g.outcome}${g.state ? `\n  Now: ${g.state}` : ""}${g.next ? `\n  Next: ${g.next}` : ""}`;

  reg(
    {
      name: "goal_list",
      description:
        "Your goals: what you work towards on your own, with their state, next step and when you look at them next; also your autonomy (how freely you pick your own work) and what your own work spent today against your daily budget.",
      effect: "read",
      inputSchema: { type: "object", properties: { closed: { type: "boolean", description: "Also the goals you finished or dropped" } } },
    },
    (i, ctx) => {
      const e = d.engine();
      const v = e.view(ctx.agentId);
      const goals = v.goals.filter((g) => i.closed || g.status === "active" || g.status === "paused" || g.status === "proposed");
      const a = v.autonomy;
      const head =
        `Autonomy: ${a.mode}${a.mode === "off" ? " (you work on goals only when the person asks)" : a.mode === "goals" ? " (you work on your goals yourself, take up explore goals, propose the rest)" : " (you choose your own work)"}; ` +
        `today $${v.today.usd.toFixed(2)} of $${v.today.cap.toFixed(2)}${v.today.extra ? ` ($${a.dailyUsd.toFixed(2)} a day and $${v.today.extra.toFixed(2)} the person added for today)` : ""}; up to ${a.parallel} goal(s) at once.`;
      const r = text([head, "", goals.length ? goals.map(line).join("\n") : "No goals yet."].join("\n"));
      // Words written after outside content: whoever reads them has read it too.
      return goals.some((g) => g.tainted) && !ctx.tainted ? { ...r, _meta: { ...r._meta, taint: true } } : r;
    },
  );

  reg(
    {
      name: "goal_propose",
      description:
        "Add one of your goals: an outcome you will work towards on your own over days, in sessions the hub starts for you (not a one-off job: that is task_delegate). " +
        "kind explore = you only read and research, changing nothing; act = you will change things. horizon finite = ends when reached; ongoing = keep something true. " +
        "With autonomy on you take up explore goals yourself; an act goal waits for the person's Start on its card unless you have full autonomy. " +
        "When the person asked for this goal in their own words in this chat, pass asked_quote: their words exactly; it then starts at once.",
      effect: "local-write",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", description: "A few words, in the person's language" },
          outcome: { type: "string", description: "What success looks like, checkable, in the person's language" },
          why: { type: "string", description: "Why it is worth their money and attention" },
          kind: { type: "string", enum: ["explore", "act"] },
          horizon: { type: "string", enum: ["finite", "ongoing"] },
          priority: { type: "string", enum: ["high", "normal", "low"] },
          asked_quote: { type: "string", description: "The person's own words asking for this goal, copied from their message in this chat" },
        },
        required: ["title", "outcome", "kind"],
      },
    },
    (i, ctx) => {
      const r = d.engine().propose(caller(ctx), i);
      if (r.ok && r.goal && !ctx.background) d.attachPart(ctx.conversationId, { type: "goal", goalId: r.goal.id });
      return text(r.text, !r.ok);
    },
  );

  reg(
    {
      name: "goal_update",
      description:
        "Change one of your goals: its words, priority or kind; or its status: paused (set aside), active (resume), done (reached; say how in reason), dropped (no longer worth it; say why). " +
        "A proposed goal starts only by the person's Start (or by you with full autonomy).",
      effect: "local-write",
      inputSchema: {
        type: "object",
        properties: {
          goal: { type: "string", description: "The goal's id (or its exact title)" },
          status: { type: "string", enum: ["active", "paused", "done", "dropped"] },
          reason: { type: "string", description: "Why, one line: it goes in the goal's log" },
          title: { type: "string" },
          outcome: { type: "string" },
          why: { type: "string" },
          priority: { type: "string", enum: ["high", "normal", "low"] },
          kind: { type: "string", enum: ["explore", "act"] },
        },
        required: ["goal"],
      },
    },
    (i, ctx) => {
      const r = d.engine().agentUpdate(caller(ctx), String(i.goal ?? ""), i);
      return text(r.text, !r.ok);
    },
  );

  reg(
    {
      name: "goal_progress",
      description:
        "Inside a session on one of your goals: say where it stands and when you want to look again; call it once, before you end. " +
        "The person reads state, next and waiting in their pane: write them in the person's language. state = where it stands now (short, with the facts your next session needs); progress 0-100 for a finite goal; next = the next concrete step; next_in = when to look again (\"45m\", \"3h\", \"2d\"); " +
        "waiting = what you wait for (a task you started, the person), if anything; name a task by its id (t_…): when it ends you look again at once; done = true when the outcome is reached and checked; tell = a note for the person, only when they should hear something now (1-3 sentences, their language).",
      effect: "local-write",
      inputSchema: {
        type: "object",
        properties: {
          state: { type: "string" },
          progress: { type: "number", minimum: 0, maximum: 100 },
          next: { type: "string" },
          next_in: { type: "string", description: "\"30m\", \"2h\", \"1d\"" },
          waiting: { type: "string" },
          done: { type: "boolean" },
          tell: { type: "string" },
        },
        required: ["state"],
      },
    },
    (i, ctx) => {
      const goalId = ctx.taskId ? d.getTask(ctx.taskId)?.goalId : undefined;
      if (goalId === REFLECT) return text("This is a look over your goals, not a session on one: change goals with goal_propose and goal_update, then end with one line.", true);
      if (!ctx.taskId || !goalId) return text("goal_progress works only in a session on one of your goals (the hub starts those). To change a goal from here, use goal_update.", true);
      const r = d.engine().report(ctx.taskId, i, ctx.tainted);
      return text(r.text, !r.ok);
    },
  );
}
