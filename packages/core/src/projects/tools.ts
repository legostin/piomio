// The agents' tools for projects: making a repository a project (the person says yes on a card), its settings (a new
// setup list asks on a card too), its tasks from any chat, and committing a task's work on its own branch.

import type { Project, ToolCallContext, ToolDescriptor, ToolResult } from "@piomio/shared";
import type { Hub } from "../app.ts";
import { hubLocale, tFor } from "../i18n.ts";
import { LocalizedError } from "../i18n.ts";

const text = (s: string, isError = false): ToolResult => ({ content: [{ type: "text", text: s }], ...(isError ? { isError: true } : {}) });
const errorText = (e: unknown): string => (e instanceof LocalizedError ? tFor("en")(e.key, e.params) : ((e as Error)?.message ?? String(e)));

/** The tools that ask the person on a card of their own: auto mode never decides for them. */
export const PROJECT_CARD_TOOLS = ["project_create", "project_update"];

function projectLine(hub: Hub, p: Project): string {
  const open = hub.store.projectTasks(p.id, ["queued", "running", "waiting_approval", "waiting_input", "paused"]);
  const running = open.filter((t) => t.status === "running").length;
  const setup = p.setup.length ? `; setup: ${p.setup.join(" && ")}${hub.projects.setupApproved(p) ? "" : " (waiting for the person's yes)"}` : "";
  const run = Object.keys(p.run).length ? `; run: ${Object.entries(p.run).map(([k, v]) => `${k}=${v}`).join(", ")}` : "";
  return `- ${p.name} (id ${p.id}): ${p.path} on ${hub.runner.computerName(p.machine)}, base ${p.baseBranch}${p.remote ? " (has a remote)" : ""}; ${running} running, ${open.length - running} waiting, at most ${p.maxParallel} at once${setup}${run}${p.lead ? `; lead ${p.lead}` : ""}`;
}

export function registerProjectTools(hub: Hub): void {
  const reg = (spec: Omit<ToolDescriptor, "owner">, fn: (i: any, ctx: ToolCallContext) => Promise<ToolResult> | ToolResult, describe?: (i: any) => string) =>
    hub.tools.register(
      { ...spec, owner: "core" },
      async (input, ctx) => {
        try {
          return await fn(input ?? {}, ctx);
        } catch (e) {
          return text(errorText(e), true);
        }
      },
      describe,
    );

  /** A card for the person; the call returns what they said, or that the card waits (the hub runs it on their tap). */
  const card = async (ctx: ToolCallContext, tool: string, input: unknown, summary: string): Promise<{ outcome: "approved" | "declined" | "timeout"; id: string }> => {
    const a = hub.approvals.create({ sessionId: ctx.sessionId, conversationId: ctx.conversationId, taskId: ctx.taskId, agentId: ctx.agentId, tool, input, summary, effect: "external", tainted: ctx.tainted });
    const outcome = await hub.approvals.wait(a.id, hub.settings.get().approvalInlineWaitSec * 1000);
    return { outcome: outcome === "approved" ? "approved" : outcome === "timeout" ? "timeout" : "declined", id: a.id };
  };
  const waits = (id: string, what: string) =>
    text(`The card waits for the person's tap (approvalId=${id}): ${what} only after it. Do not call again; end your turn with a sentence that the card is there. When they tap, the hub does it and tells you.`);

  const createCard = (i: { name?: unknown; path?: unknown; machine?: unknown }, base?: string) =>
    tFor(hubLocale())("projects.createApproval", {
      name: String(i.name ?? ""),
      path: String(i.path ?? ""),
      computer: hub.runner.computerName(typeof i.machine === "string" && i.machine ? (hub.resolveComputer(i.machine) ?? i.machine) : "local"),
      base: base ?? "?",
    });

  reg(
    {
      name: "project_create",
      // Its own card, shown once the folder is known to be a repository: it names the base branch.
      effect: "local-write",
      availability: "interactive",
      description:
        "Make a git repository of the person's a project, when they want agents to work on its code (\"take my site in ~/code/site as a project\"): tasks of a project each work on their own branch in their own git worktree, several at once, and the person reviews each branch. " +
        "The person says yes on a card that shows the repository, its computer and the base branch. A folder that is not a git repository is refused. machine: the computer it is on (name or id, see task_agents); left out, this hub's.",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "The project's name as the person calls it" },
          path: { type: "string", description: "The repository's full path on that computer (~/… for the home)" },
          machine: { type: "string", description: "The computer it is on; omit for this hub's" },
        },
        required: ["name", "path"],
      },
    },
    async (i, ctx) => {
      const o = { name: String(i.name ?? ""), path: String(i.path ?? ""), ...(typeof i.machine === "string" && i.machine ? { machine: i.machine } : {}) };
      const found = await hub.projects.inspect(o);
      const make = async () => {
        const p = await hub.projects.create(o);
        return text(
          `Project “${p.name}” made (id ${p.id}): ${p.path} on ${hub.runner.computerName(p.machine)}, tasks branch from ${p.baseBranch}. ` +
            "If it needs commands in a new worktree before work (installing dependencies), set them with project_update setup (the person approves the list). Tell the person in a sentence.",
        );
      };
      if (ctx.approved) return make();
      const c = await card(ctx, "project_create", i, createCard(i, found.baseBranch));
      if (c.outcome === "approved") {
        const r = await make().catch((e) => text(errorText(e), true));
        hub.approvals.markExecuted(c.id, r);
        return r;
      }
      if (c.outcome === "timeout") return waits(c.id, "the project is made");
      return text("The person declined: no project. Ask what they want instead, if anything.", true);
    },
    (i) => createCard(i),
  );

  /** Run commands the patch adds or changes: they run as the person, unsandboxed, when a shell tab opens them. */
  const newRun = (p: Project | undefined, run: unknown): Record<string, string> => {
    if (!run || typeof run !== "object" || Array.isArray(run)) return {};
    return Object.fromEntries(Object.entries(run as Record<string, unknown>).map(([k, v]) => [k, String(v)]).filter(([k, v]) => p?.run[k] !== v));
  };
  const updateCard = (p: Project | undefined, setup: unknown, run: unknown) => {
    const tr = tFor(hubLocale());
    const lines: string[] = [];
    if (Array.isArray(setup) && setup.length) lines.push(tr("projects.setupApproval", { name: p?.name ?? "?", commands: setup.map(String).join("\n") }));
    const added = newRun(p, run);
    if (Object.keys(added).length) lines.push(tr("projects.runApproval", { name: p?.name ?? "?", commands: Object.entries(added).map(([k, v]) => `${k}: ${v}`).join("\n") }));
    return lines.join("\n\n");
  };

  reg(
    {
      name: "project_update",
      effect: "local-write",
      availability: "interactive",
      description:
        "Change a project: its name, `setup` (commands run once in each new worktree before work, like [\"npm ci\"]; they run sandboxed: writing only in the worktree, network only to package registries), `run` (named commands like {\"dev\": \"npm run dev\"}), `instructions` every task of it gets, its `lead` agent, the `agents` that take its tasks, `maxParallel` (tasks at work at once, 1–10). " +
        "A new or changed setup list, and new or changed run commands, ask the person on a card showing the exact commands; the rest changes at once. Fields left out stay.",
      inputSchema: {
        type: "object",
        properties: {
          project: { type: "string", description: "The project's name or id (see project_list)" },
          name: { type: "string" },
          setup: { type: "array", items: { type: "string" }, description: "Commands, in order; [] for none" },
          run: { type: "object", additionalProperties: { type: "string" } },
          instructions: { type: "string" },
          lead: { type: "string", description: "Agent id" },
          agents: { type: "array", items: { type: "string" }, description: "Agent ids" },
          maxParallel: { type: "number" },
        },
        required: ["project"],
      },
    },
    async (i, ctx) => {
      const p = hub.projects.find(String(i.project ?? ""));
      if (!p) return text(`No project “${i.project}”. See project_list.`, true);
      const { project: _, ...patch } = i;
      const newSetup = Array.isArray(patch.setup) && JSON.stringify(patch.setup.map((c: unknown) => String(c).trim())) !== JSON.stringify(p.setup) && patch.setup.length > 0;
      const runAdded = Object.keys(newRun(p, patch.run)).length > 0;
      const save = () => {
        let now = hub.projects.update(p.id, patch);
        if (newSetup) now = hub.projects.approveSetup(now.id);
        return text(`Project “${now.name}” updated.${newSetup ? " Its setup runs in each new worktree from now on." : ""}\n${projectLine(hub, now)}`);
      };
      if ((!newSetup && !runAdded) || ctx.approved) return save();
      const c = await card(ctx, "project_update", i, updateCard(p, newSetup ? patch.setup : undefined, patch.run));
      if (c.outcome === "approved") {
        let r: ToolResult;
        try {
          r = save();
        } catch (e) {
          r = text(errorText(e), true);
        }
        hub.approvals.markExecuted(c.id, r);
        return r;
      }
      if (c.outcome === "timeout") return waits(c.id, "the change is saved");
      return text("The person declined: the project stays as it was. Ask what they want instead, if anything.", true);
    },
    (i) => updateCard(hub.projects.find(String(i.project ?? "")), i.setup, i.run),
  );

  reg(
    { name: "project_list", effect: "read", description: "The person's projects: where each repository is, its base branch, its tasks at work and waiting, its setup and run commands.", inputSchema: { type: "object", properties: {} } },
    () => {
      const all = hub.projects.list();
      return text(all.length ? all.map((p) => projectLine(hub, p)).join("\n") : "No projects yet: project_create makes one from a git repository.");
    },
  );

  reg(
    {
      name: "project_task_create",
      effect: "local-write",
      description:
        "Start a task on a project (the same as task_delegate with `project`): it works on its own branch in its own git worktree on the project's computer, in parallel with the project's other tasks, and its result comes back here. One task per independent change.",
      inputSchema: {
        type: "object",
        properties: {
          project: { type: "string", description: "The project's name or id" },
          goal: { type: "string", description: "Complete, self-contained instructions: what to change, what done looks like, how to check it" },
          title: { type: "string", description: "Short title the user sees (≤ 60 chars), in the user's language" },
          agent: { type: "string", description: "Agent id (default: the project's agents' first, else you)" },
        },
        required: ["project", "goal"],
      },
    },
    (i, ctx) => {
      const r = startProjectTask(hub, { project: String(i.project ?? ""), goal: String(i.goal ?? ""), title: typeof i.title === "string" ? i.title : undefined, agent: typeof i.agent === "string" ? i.agent : undefined }, ctx);
      return "error" in r ? text(r.error, true) : text(r.text);
    },
  );

  reg(
    {
      name: "project_commit",
      effect: "local-write",
      description: "Commit your work in this project task's worktree on its own branch (all changes, or only `files`). Only in a project's task; never run git commit yourself.",
      inputSchema: {
        type: "object",
        properties: {
          message: { type: "string", description: "The commit message: what changed and why, in a line or a short paragraph" },
          files: { type: "array", items: { type: "string" }, description: "Paths relative to the worktree, when only some changes go in" },
        },
        required: ["message"],
      },
    },
    async (i, ctx) => {
      const task = ctx.taskId ? hub.store.getTask(ctx.taskId) : undefined;
      if (!task?.projectId || !task.worktree) return text("project_commit works only in a project's task (one started with project_task_create or task_delegate's project).", true);
      const message = String(i.message ?? "").trim();
      if (!message) return text("Give the commit a message.", true);
      const files = Array.isArray(i.files) ? i.files.filter((f: unknown): f is string => typeof f === "string" && !!f.trim()) : undefined;
      const r = await hub.projects.commit(task, message.slice(0, 5000), files);
      return "nothing" in r ? text("Nothing to commit: no changes in the worktree.") : text(`Committed ${r.commit.slice(0, 10)} on ${task.branch}.`);
    },
  );
}

/** A project's task from an agent's call (project_task_create, task_delegate's project). */
export function startProjectTask(
  hub: Hub,
  i: { project: string; goal: string; title?: string; agent?: string; thinking?: import("@piomio/shared").ThinkingChoice },
  ctx: ToolCallContext,
): { text: string } | { error: string } {
  const p = hub.projects.find(i.project);
  if (!p) return { error: `No project “${i.project}”. See project_list.` };
  if (!i.goal.trim()) return { error: "Give the task a goal: what to change, what done looks like, how to check it." };
  const agentId = i.agent?.trim() || p.agents?.[0] || ctx.agentId;
  if (!hub.agents.get(agentId)) return { error: `No agent ${agentId}. See task_agents.` };
  const t = hub.runner.createTask({
    agentId,
    goal: i.goal,
    title: (i.title?.trim() || i.goal).slice(0, 60),
    parentConversationId: ctx.conversationId,
    parentTaskId: ctx.taskId,
    background: ctx.background,
    createdBy: "agent",
    projectId: p.id,
    ...(i.thinking && Object.keys(i.thinking).length ? { thinking: i.thinking } : {}),
    ...(ctx.tainted ? { tainted: true } : {}),
  });
  hub.runner.attachPart(ctx.conversationId, { type: "task", taskId: t.id });
  const busy = hub.store.projectTasks(p.id, ["running"]).length;
  const wait = busy >= p.maxParallel ? ` ${busy} of the project's tasks are at work (at most ${p.maxParallel}): it waits for one to end.` : "";
  return { text: `Task created: ${t.id} “${t.title}” on the project ${p.name} (its own branch and worktree on ${hub.runner.computerName(p.machine)}).${wait} It is queued; its questions and result will arrive here as messages.` };
}
