// The agents' tools for projects: making a repository a project (the person says yes on a card), its settings (a new
// setup list asks on a card too), its tasks from any chat, and committing a task's work on its own branch.

import type { FolderCheck, Project, Task, ToolCallContext, ToolDescriptor, ToolResult, WorkflowRun } from "@piomio/shared";
import { cleanCriteria, cleanReviewInput, EVIDENCE_KINDS, openDecisions, stageNeedsWorktree, unproven } from "@piomio/shared";
import type { Hub } from "../app.ts";
import { hubLocale, tFor } from "../i18n.ts";
import { LocalizedError } from "../i18n.ts";
import { WORKFLOW_GUIDE } from "./draft.ts";
import { projectStats, statsDays, statsText } from "./stats.ts";
import { cleanUsd, usd } from "./budget.ts";
import { FLOW_ACTIONS, nodeLabel, pipelineLine, stageLabel, type FlowAction } from "./workflow.ts";

const text = (s: string, isError = false): ToolResult => ({ content: [{ type: "text", text: s }], ...(isError ? { isError: true } : {}) });
const errorText = (e: unknown): string => (e instanceof LocalizedError ? tFor("en")(e.key, e.params) : ((e as Error)?.message ?? String(e)));

/** The tools that ask the person on a card of their own: auto mode never decides for them. */
export const PROJECT_CARD_TOOLS = ["project_create", "project_update", "project_archive", "project_delete", "project_workflow_save", "project_task_create", "project_task_budget"];

/** The person asked for it in their own words: the quote is in one of their last messages here (last half hour). */
function personAsked(hub: Hub, ctx: ToolCallContext, quote: unknown): boolean {
  const q = typeof quote === "string" ? norm(quote) : "";
  if (q.length < 8 || ctx.tainted) return false;
  const since = Date.now() - 30 * 60_000;
  return hub.store
    .listMessages(ctx.conversationId, { limit: 40 })
    .filter((m) => m.role === "user" && !m.agentId && Date.parse(m.createdAt) >= since)
    .slice(-3)
    .some((m) => norm(m.parts.map((p) => (p.type === "text" ? p.text : "")).join(" ")).includes(q));
}
/**
 * The person is in this conversation: a dialog or a group, or a task's chat they wrote in (beyond its goal). A trigger's
 * run or a task nobody writes in has no one to show a card to.
 */
function personHere(hub: Hub, ctx: ToolCallContext): boolean {
  const conv = hub.store.getConversation(ctx.conversationId);
  if (!conv) return false;
  if (conv.kind !== "task") return true;
  return hub.store.listMessages(conv.id, { limit: 200 }).filter((m) => m.role === "user" && !m.agentId).length > 1;
}
const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** A task's budget in a line, when it has one: what it spent of it, and that it stopped there. */
function budgetLine(hub: Hub, t: Task): string {
  const s = t.flow ? hub.runner.budget.state(t) : undefined;
  if (!s) return "";
  return `; budget: ${usd(s.spent)} of ${usd(s.cap)} spent${s.declined ? ", stopped there by the person" : s.paused ? ", STOPPED there: waits for the person's continue or stop (project_task_budget)" : ""}`;
}

/** The other open tasks that change the same files as this one, in a line. */
function overlapLine(hub: Hub, t: Task): string {
  const shared = hub.projects.overlap.overlapFor(t.id);
  if (!shared.length) return "";
  return `; also touched by: ${shared.map((o) => `${o.title} (${o.files.length} file${o.files.length > 1 ? "s" : ""}: ${o.files.slice(0, 3).join(", ")}${o.files.length > 3 ? ", …" : ""})`).join("; ")}`;
}

/** A task's place in its workflow, in a line: "stage 2/4 “Review” (running), round 1". */
export function flowLine(t: Task): string {
  const f = t.flow;
  if (!f) return "";
  if (f.at >= f.stages.length) return `workflow “${f.name}” finished${f.pr ? `, PR #${f.pr.number} ${f.pr.url}` : ""}`;
  const stage = f.stages[f.at];
  const states = stage.nodes.map((n) => `${nodeLabel(n)} ${f.jobs[n.id]?.status ?? "pending"}${f.jobs[n.id]?.summary ? ` — ${f.jobs[n.id].summary}` : ""}`).join("; ");
  return `workflow “${f.name}” stage ${f.at + 1}/${f.stages.length} “${stageLabel(stage)}” (${states})${f.round ? `, rework round ${f.round}` : ""}${f.stopped ? `; STOPPED: ${f.stopped}` : ""}${f.pr ? `; PR #${f.pr.number} ${f.pr.url}` : ""}${decisionsLine(f)}${criteriaLine(f)}`;
}

/** What done means for the task and where each proof stands, for an agent to tell the person. */
function criteriaLine(f: WorkflowRun): string {
  const list = f.criteria ?? [];
  if (!list.length) return "";
  const state = (c: (typeof list)[number]) => (c.waived ? "let go by the person" : !c.proof ? "no proof" : c.proof.kind === "checked" ? "checked by the hub" : c.proof.kind === "failed" ? "its check fails" : "the coder's word");
  return `; done means: ${list.map((c) => `${c.id} “${c.text}” (${state(c)})`).join("; ")}${f.held && unproven(f).length ? " — HOLDS before delivery for the ones without proof (project_task_flow approve delivers anyway, on the person's words)" : ""}`;
}

/** The choices the coder left to the person and went on with its own pick, for an agent to tell them. */
function decisionsLine(f: WorkflowRun): string {
  const open = openDecisions(f);
  if (!open.length) return "";
  return `; ${f.held ? "HOLDS before delivery for" : "goes on with"} ${open.length} open decision${open.length > 1 ? "s" : ""} of the person (answer with project_task_decide): ${open.map((d) => `${d.id} “${d.question.split("\n")[0].slice(0, 160)}” assumed “${d.assume}”${d.options?.length ? ` of [${d.options.join(" | ")}]` : ""}`).join("; ")}`;
}

/** "1.2 MB" in the hub's language. */
function size(bytes: number, locale: string): string {
  const [n, unit] = bytes >= 1e9 ? [bytes / 1e9, "gigabyte"] : bytes >= 1e6 ? [bytes / 1e6, "megabyte"] : [Math.max(bytes / 1e3, bytes ? 0.1 : 0), "kilobyte"];
  return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short", maximumFractionDigits: 1 }).format(n);
}

function workflowsLine(hub: Hub, p: Project): string {
  const name = (id: string) => hub.agents.get(id)?.name ?? id;
  const list = p.workflows?.length ? p.workflows : [];
  if (!list.length) return "; workflows: none (tasks use Quick: code only)";
  return `; workflows: ${list.map((w) => `${w.name} (id ${w.id}${w.isDefault ? ", default" : ""}): ${pipelineLine(w.stages, { remote: p.remote, agentName: name })}`).join(" | ")}`;
}

function projectLine(hub: Hub, p: Project): string {
  const open = hub.store.projectTasks(p.id, ["queued", "running", "waiting_approval", "waiting_input", "paused"]).filter((t) => t.kind !== "stage");
  const running = open.filter((t) => t.status === "running").length;
  const setup = p.setup.length ? `; setup: ${p.setup.join(" && ")}${hub.projects.setupApproved(p) ? "" : " (waiting for the person's yes)"}` : "";
  const run = Object.keys(p.run).length ? `; run: ${Object.entries(p.run).map(([k, v]) => `${k}=${v}`).join(", ")}` : "";
  const about = p.description ? ` — ${p.description.split("\n")[0].slice(0, 200)}` : "";
  const agents = p.agents?.length ? `; agents with access: ${p.agents.join(", ")}` : "";
  return `- ${p.name} (id ${p.id})${about}: ${p.path} on ${hub.runner.computerName(p.machine)}, base ${p.baseBranch}${p.remote ? " (has a remote)" : ""}; ${running} running, ${open.length - running} waiting, at most ${p.maxParallel} at once${setup}${run}${p.lead ? `; lead ${p.lead}` : ""}${agents}${workflowsLine(hub, p)}`;
}

export function registerProjectTools(hub: Hub): void {
  /** A project this agent may see and use (by name or id); one it has no access to is "no such project". */
  const projectFor = (ctx: ToolCallContext, key: unknown): Project | undefined => {
    const p = hub.projects.find(String(key ?? ""));
    return p && hub.projects.canUse(p, ctx.agentId) ? p : undefined;
  };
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
  /** The card for adding a checked folder: allowing it on its computer, making it a repository, or as it is. */
  const addCard = (name: string, c: FolderCheck): string => {
    const locale = hubLocale();
    const tr = tFor(locale);
    const computer = hub.runner.computerName(c.machine);
    const lines: string[] = [];
    if (c.needsAllow) lines.push(tr("projects.createAllowApproval", { name, computer, path: c.path, allowed: c.needsAllow.allowed.join(", ") || "—" }));
    if (c.kind === "init") {
      // A capped walk counted only part of the folder: both numbers are a floor.
      const capped = c.preview.capped;
      const files = capped ? tr("projects.filesMany", { n: new Intl.NumberFormat(locale).format(c.preview.files) }) : tr("projects.files", { n: c.preview.files });
      const bytes = capped ? tr("projects.sizeAtLeast", { size: size(c.preview.bytes, locale) }) : size(c.preview.bytes, locale);
      lines.push(tr("projects.createInitApproval", { name, computer, path: c.path, files, size: bytes }));
    }
    if (!lines.length && c.kind === "repo") lines.push(tr("projects.createApproval", { name, computer, path: c.root, base: c.baseBranch || "?" }));
    if (c.kind === "repos") {
      lines.push(tr("projects.createReposApproval", { name, computer, path: c.path, n: c.repos.length, repos: c.repos.map((r) => `${r.path} (${r.baseBranch})`).join(", ") }));
      if (c.loose.length) lines.push(tr("projects.looseApproval", { files: c.loose.join(", ") }));
    }
    return lines.join("\n\n");
  };
  /**
   * Allowing a folder on a paired computer, and making a folder a repository, go ahead only on the person's tap on this
   * tool's own card, which says so: never on a standing rule, the "you asked" rule or a generic card (a strict profile's).
   * A card tapped after the call returned comes back here as an approved call of the card's input: it counts only while
   * a card with that input and this very wording (rebuilt from a fresh check) is approved and not yet carried out.
   */
  const tappedOwn = (ctx: ToolCallContext, i: Record<string, unknown>, summary: string): boolean => {
    const rows = hub.db
      .prepare("select input, summary from approvals where session_id = ? and tool = 'project_create' and status = 'approved' and resolved_via <> 'request' and auto is null")
      .all(ctx.sessionId) as Array<{ input: string; summary: string }>;
    return rows.some((r) => r.summary === summary && JSON.stringify(JSON.parse(r.input)) === JSON.stringify(i));
  };

  reg(
    {
      name: "project_create",
      // Its own card, shown once the folder is checked: it names the base branch, or what making it one does.
      effect: "local-write",
      availability: "interactive",
      description:
        "Make a folder of the person's a project, when they want agents to work on its code (\"take my site in ~/code/site as a project\"): tasks of a project each work on their own branch in their own git worktree, several at once, and the person reviews each branch. " +
        "The person says yes on a card that shows the repository, its computer and the base branch. A folder that is not a git repository yet is made one on that yes (git init and a first commit of what is there; the card says how many files). " +
        "A folder outside what a paired computer lets Piomio use is allowed there on the same card (only that folder). machine: the computer it is on (name or id, see task_agents); left out, this hub's. " +
        "A folder holding several repositories becomes a project of all of them: a task works in each, its work merges in the card's order (`repos` gives another order, every repository once).",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "The project's name as the person calls it" },
          path: { type: "string", description: "The folder's full path on that computer (~/… for the home)" },
          machine: { type: "string", description: "The computer it is on; omit for this hub's" },
          repos: { type: "array", items: { type: "string" }, description: "A folder of repositories: their paths in the order their work merges (default: as found)" },
        },
        required: ["name", "path"],
      },
    },
    async (i, ctx) => {
      const o = { name: String(i.name ?? ""), path: String(i.path ?? ""), ...(typeof i.machine === "string" && i.machine ? { machine: i.machine } : {}) };
      const c = await hub.projects.check(o, "en");
      if (c.kind === "refused") return text(c.reason, true);
      if (c.project) return text(`That folder is already (inside) the project “${c.project.name}” (id ${c.project.id}).`, true);
      const flags = { init: c.kind === "init", allow: !!c.needsAllow };
      const make = async () => {
        // Who may use it: the hub's default agent (the assistant) and the agent that made it.
        const order = Array.isArray(i.repos) ? { repos: i.repos.map(String) } : {};
        const p = await hub.projects.create({ ...o, ...flags, ...order, agents: [...new Set([hub.settings.get().defaultAgent, ctx.agentId])] });
        const where = p.repos?.length ? `its repositories ${p.repos.map((r) => r.path).join(", ")} (merged in this order), tasks branch from each one's base` : `tasks branch from ${p.baseBranch}`;
        return text(
          `Project “${p.name}” made (id ${p.id}): ${p.path} on ${hub.runner.computerName(p.machine)}, ${where}.${flags.init ? " It was made a git repository with a first commit of what was there." : ""} ` +
            "If it needs commands in a new worktree before work (installing dependencies), set them with project_update setup (the person approves the list). Tell the person in a sentence.",
        );
      };
      const input = c.needsAllow ? { ...o, allowFolder: c.path } : o;
      const summary = addCard(o.name || c.name, c);
      const own = c.needsAllow || c.kind === "init";
      if (ctx.approved && (!own || (JSON.stringify(i) === JSON.stringify(input) && tappedOwn(ctx, i, summary)))) return make();
      const k = await card(ctx, "project_create", input, summary);
      if (k.outcome === "approved") {
        const r = await make().catch((e) => text(errorText(e), true));
        hub.approvals.markExecuted(k.id, r);
        return r;
      }
      if (k.outcome === "timeout") return waits(k.id, "the project is made");
      return text("The person declined: no project. Ask what they want instead, if anything.", true);
    },
    (i) => createCard(i),
  );

  /** The archive card: what stops, and what goes when the files go too. */
  const archiveCard = async (p: Project, removeFiles: boolean): Promise<string> => {
    const tr = tFor(hubLocale());
    const s = await hub.projects.archiveSummary(p.id);
    return [
      tr("projects.archiveApproval", { name: p.name }),
      ...(s.atWork ? [tr("projects.archiveStops", { n: s.atWork })] : []),
      ...(removeFiles ? [tr("projects.archiveFiles", { copies: s.worktrees, branches: s.branches, unmerged: s.unmerged })] : []),
    ].join(" ");
  };
  const deleteCard = async (p: Project, forget: boolean): Promise<string> => {
    const tr = tFor(hubLocale());
    const s = await hub.projects.archiveSummary(p.id);
    return [
      tr("projects.deleteApproval", { name: p.name }),
      ...(s.worktrees || s.branches ? [tr("projects.archiveFiles", { copies: s.worktrees, branches: s.branches, unmerged: s.unmerged })] : []),
      ...(forget ? [tr("projects.deleteForget", { computer: hub.runner.computerName(p.machine), path: p.path })] : []),
    ].join(" ");
  };
  /** A project tool that asks on its card first (unless the call was approved already). */
  const asked = async (ctx: ToolCallContext, tool: string, i: unknown, summary: () => Promise<string>, run: () => Promise<ToolResult>, what: string): Promise<ToolResult> => {
    if (ctx.approved) return run();
    const k = await card(ctx, tool, i, await summary());
    if (k.outcome === "approved") {
      const r = await run().catch((e) => text(errorText(e), true));
      hub.approvals.markExecuted(k.id, r);
      return r;
    }
    if (k.outcome === "timeout") return waits(k.id, what);
    return text("The person declined: the project stays as it is. Ask what they want instead, if anything.", true);
  };

  reg(
    {
      name: "project_archive",
      effect: "local-write",
      availability: "interactive",
      description:
        "Put a project in the archive when the person is done with it: it leaves the project list (project_restore brings it back), and its unfinished tasks stop. " +
        "removeFiles: also delete what Piomio made for it (each task's worktree and its piomio/… branch, unmerged work included); the person's repository itself is never touched. The person says yes on a card showing what goes.",
      inputSchema: {
        type: "object",
        properties: {
          project: { type: "string", description: "The project's name or id (see project_list)" },
          removeFiles: { type: "boolean", description: "Also delete the task worktrees and branches; default false" },
        },
        required: ["project"],
      },
    },
    async (i, ctx) => {
      const p = projectFor(ctx, i.project);
      if (!p) return text(`No project “${i.project}”. See project_list.`, true);
      const removeFiles = i.removeFiles === true;
      return asked(ctx, "project_archive", i, () => archiveCard(p, removeFiles), async () => {
        const a = await hub.projects.archive(p.id, { removeFiles });
        return text(`Project “${a.name}” is in the archive${removeFiles ? ", and its task worktrees and branches are deleted" : ""}. project_restore brings it back. Tell the person in a sentence.`);
      }, "the project goes to the archive");
    },
    (i) => tFor(hubLocale())("projects.archiveApproval", { name: String(i.project ?? "") }),
  );

  reg(
    {
      name: "project_restore",
      effect: "local-write",
      description: "Bring a project back from the archive: it is in the list again and takes tasks. Files deleted when it was archived stay deleted.",
      inputSchema: { type: "object", properties: { project: { type: "string", description: "The project's name or id (project_list with archived: true)" } }, required: ["project"] },
    },
    (i, ctx) => {
      const p = projectFor(ctx, i.project);
      if (!p) return text(`No project “${i.project}”. See project_list with archived: true.`, true);
      const r = hub.projects.restore(p.id);
      return text(`Project “${r.name}” is back in the list.\n${projectLine(hub, r)}`);
    },
  );

  reg(
    {
      name: "project_delete",
      effect: "local-write",
      availability: "interactive",
      description:
        "Delete a project in the archive for good (archive it first with project_archive): the project and its task list go, with any task worktrees and piomio/… branches left; its tasks stay in the task history. The person's repository is never touched. " +
        "forgetFolder: on a paired computer, also stop letting projects use that repository there. The person says yes on a card.",
      inputSchema: {
        type: "object",
        properties: {
          project: { type: "string", description: "The project's name or id (project_list with archived: true)" },
          forgetFolder: { type: "boolean", description: "Also take back the computer's permission for that folder; default false" },
        },
        required: ["project"],
      },
    },
    async (i, ctx) => {
      const p = projectFor(ctx, i.project);
      if (!p) return text(`No project “${i.project}”. See project_list with archived: true.`, true);
      if (!p.archivedAt) return text(`“${p.name}” is not in the archive: archive it first (project_archive), then delete it.`, true);
      const forgetFolder = i.forgetFolder === true;
      return asked(ctx, "project_delete", i, () => deleteCard(p, forgetFolder), async () => {
        await hub.projects.delete(p.id, { forgetFolder });
        return text(`Project “${p.name}” is deleted for good; its repository stays as it was. Tell the person in a sentence.`);
      }, "the project is deleted");
    },
    (i) => tFor(hubLocale())("projects.deleteApproval", { name: String(i.project ?? "") }),
  );

  /** Run commands the patch adds or changes: they run as the person, unsandboxed. */
  const newRun = (p: Project | undefined, run: unknown): Record<string, string> => {
    if (!run || typeof run !== "object" || Array.isArray(run)) return {};
    return Object.fromEntries(Object.entries(run as Record<string, unknown>).map(([k, v]) => [k, String(v)]).filter(([k, v]) => p?.run[k] !== v));
  };
  /** Changes that steer every later task of the project (who works on it, how, with which secret): the person's to make. */
  const guardedChanges = (p: Project | undefined, patch: Record<string, any>) => {
    const out: { agents?: string[]; instructions?: string; forgeToken?: string; budget?: number } = {};
    // A budget is the person's limit on the agents: one of them raising it or taking it away asks first (0: taken away).
    const was = cleanUsd(p?.meta?.budget?.taskUsd);
    const cap = patch.meta && typeof patch.meta === "object" && "budget" in patch.meta ? (cleanUsd(patch.meta.budget?.taskUsd) ?? 0) : was;
    if (was !== undefined && cap !== was && (!cap || cap > was)) out.budget = cap;
    if (Array.isArray(patch.agents) && JSON.stringify([...patch.agents].map(String).sort()) !== JSON.stringify([...(p?.agents ?? [])].sort())) out.agents = patch.agents.map(String);
    if (typeof patch.instructions === "string" && patch.instructions.trim() !== (p?.instructions ?? "").trim()) out.instructions = patch.instructions.trim();
    const token = patch.meta && typeof patch.meta === "object" ? patch.meta.forgeToken : undefined;
    if (typeof token === "string" && token.trim() && token.trim() !== (p?.meta?.forgeToken ?? "")) out.forgeToken = token.trim();
    return out;
  };
  const updateCard = (p: Project | undefined, setup: unknown, run: unknown, patch: Record<string, any> = {}, found?: string[]) => {
    const tr = tFor(hubLocale());
    const lines: string[] = [];
    if (found) lines.push(tr("projects.reposSwitchApproval", { name: p?.name ?? "?", n: found.length, repos: found.join(", ") }));
    const g = guardedChanges(p, patch);
    if (g.agents) lines.push(tr("projects.agentsApproval", { name: p?.name ?? "?", agents: g.agents.length ? g.agents.map((a) => hub.agents.get(a)?.name ?? a).join(", ") : tr("projects.everyAgent") }));
    if (g.instructions !== undefined) lines.push(tr("projects.instructionsApproval", { name: p?.name ?? "?", text: g.instructions || "—" }));
    if (g.forgeToken) lines.push(tr("projects.forgeTokenApproval", { name: p?.name ?? "?", ref: g.forgeToken }));
    if (g.budget !== undefined) lines.push(tr(g.budget ? "budget.raiseApproval" : "budget.clearApproval", { name: p?.name ?? "?", usd: usd(g.budget), was: usd(p?.meta?.budget?.taskUsd ?? 0) }));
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
        "Change a project: its name, `description` (what it is, a few lines: every task of it reads it), `meta` (facts: version, repoUrl, stack, links [{label,url}], notes {key: text}, budget {taskUsd}: what one task of it may spend in API-price dollars before the hub stops it and asks the person (kept when left out; null or 0: none), ahead: how far its tasks go without waiting for the person, off (every question stops the task) | checks (default: a coder may ask with an assumption and go on, scripts run ahead of a waiting gate) | all (reviews run ahead of a gate too), keepApproval: when the person's OK at a gate holds across a later fix, small (default: the fix is small, inside the task's own files and touches no protected path) | same (only when nothing changed) | never (every fix asks again), protectedPaths: globs whose change always asks the person again, on top of CI configs, lockfiles, migrations and the like, forge github|gitlab|bitbucket (detected from the remote when unset), forgeToken: for Bitbucket only, the vault reference of the person's Bitbucket token as vault://<id> (never the token itself; ask for a missing one with hub_secret_request); give the whole object), `setup` (commands run once in each new worktree before work, like [\"npm ci\"]; they run sandboxed: writing only in the worktree, network only to package registries), `run` (named commands like {\"dev\": \"npm run dev\"}), `instructions` every task of it gets, its `lead` agent, the `agents` that take its tasks, `maxParallel` (tasks at work at once, 1–10). " +
        "`instructions` are the project's working principles. `agents`: the agents with access (they see the project, its tasks and workflows, and start tasks; others get \"no such project\"). " +
        "`repos`: a project of many repositories gets a new merge order (every repository once). `rescan`: look at the folder again; a project of one repository whose folder now holds several becomes a project of all of them. " +
        "A new or changed setup list, new or changed run commands, who has access, the working principles, the forge token, a higher or removed budget and becoming a project of many repositories ask the person on a card (no card when you quote their own words asking for it in `asked`); the rest changes at once. Fields left out stay. Workflows change with project_workflow_save.",
      inputSchema: {
        type: "object",
        properties: {
          project: { type: "string", description: "The project's name or id (see project_list)" },
          name: { type: "string" },
          setup: { type: "array", items: { type: "string" }, description: "Commands, in order; [] for none" },
          run: { type: "object", additionalProperties: { type: "string" } },
          instructions: { type: "string", description: "Working principles every task of it follows" },
          description: { type: "string", description: "What the project is, in a few lines" },
          meta: { type: "object", description: "Facts: version, repoUrl, stack [], links [{label,url}], notes {}, budget {taskUsd}, ahead (off|checks|all), keepApproval (small|same|never), protectedPaths [], forge, forgeToken (vault://<id>)" },
          lead: { type: "string", description: "Agent id" },
          agents: { type: "array", items: { type: "string" }, description: "Agent ids" },
          maxParallel: { type: "number" },
          repos: { type: "array", items: { type: "string" }, description: "The repositories' paths in their new merge order" },
          rescan: { type: "boolean", description: "Look at the project's folder again for repositories" },
          asked: { type: "string", description: "The person's own words asking for this change, quoted exactly from their message" },
        },
        required: ["project"],
      },
    },
    async (i, ctx) => {
      const p = projectFor(ctx, i.project);
      if (!p) return text(`No project “${i.project}”. See project_list.`, true);
      const { project: _, asked: words, repos: order, rescan, ...patch } = i;
      // The budget stays when the facts come without one: only a budget given (null or 0 to take it away) changes it.
      if (patch.meta && typeof patch.meta === "object" && !Array.isArray(patch.meta) && !("budget" in patch.meta) && p.meta?.budget) patch.meta = { ...patch.meta, budget: p.meta.budget };
      // A project of one repository whose folder now holds several: becoming a project of all of them is the person's say.
      let found: string[] | undefined;
      if (rescan === true && !p.repos?.length) {
        found = (await hub.projects.scan(p)).repos.map((r) => r.path);
        if (found.length < 2) return text(errorText(new LocalizedError("projects.repos.notMany")), true);
      }
      const newSetup = Array.isArray(patch.setup) && JSON.stringify(patch.setup.map((c: unknown) => String(c).trim())) !== JSON.stringify(p.setup) && patch.setup.length > 0;
      const runAdded = Object.keys(newRun(p, patch.run)).length > 0;
      const save = async () => {
        if (found) await hub.projects.setRepos(p.id, found, { switch: true });
        else if (rescan === true) await hub.projects.refreshRepos(p);
        if (Array.isArray(order)) await hub.projects.setRepos(p.id, order.map(String));
        let now = Object.keys(patch).length ? hub.projects.update(p.id, patch) : hub.projects.get(p.id)!;
        if (newSetup) now = hub.projects.approveSetup(now.id);
        const repos = now.repos?.length ? ` Repositories, merged in this order: ${now.repos.map((r) => r.path).join(", ")}.` : "";
        return text(`Project “${now.name}” updated.${newSetup ? " Its setup runs in each new worktree from now on." : ""}${repos}\n${projectLine(hub, now)}`);
      };
      const guarded = (Object.keys(guardedChanges(p, patch)).length > 0 || !!found) && !personAsked(hub, ctx, words);
      if ((!newSetup && !runAdded && !guarded) || ctx.approved) return save();
      const c = await card(ctx, "project_update", i, updateCard(p, newSetup ? patch.setup : undefined, patch.run, patch, found));
      if (c.outcome === "approved") {
        let r: ToolResult;
        try {
          r = await save();
        } catch (e) {
          r = text(errorText(e), true);
        }
        hub.approvals.markExecuted(c.id, r);
        return r;
      }
      if (c.outcome === "timeout") return waits(c.id, "the change is saved");
      return text("The person declined: the project stays as it was. Ask what they want instead, if anything.", true);
    },
    (i) => updateCard(hub.projects.find(String(i.project ?? "")), i.setup, i.run, i),
  );

  reg(
    {
      name: "project_list",
      effect: "read",
      description:
        "The person's projects you have access to: what each is, where its repository is, its base branch, its tasks at work and waiting, its setup and run commands, and its workflows (the pipelines its tasks go through) in a line each. archived: true lists the ones in the archive instead.",
      inputSchema: { type: "object", properties: { archived: { type: "boolean", description: "List the archived projects instead" } } },
    },
    (i, ctx) => {
      const archived = i.archived === true;
      const all = hub.projects.list().filter((p) => !!p.archivedAt === archived && hub.projects.canUse(p, ctx.agentId));
      if (archived) return text(all.length ? all.map((p) => projectLine(hub, p)).join("\n") : "No projects in the archive.");
      return text(all.length ? all.map((p) => projectLine(hub, p)).join("\n") : "No projects yet: project_create makes one from a folder.");
    },
  );

  reg(
    {
      name: "project_task_create",
      effect: "local-write",
      description:
        "Start a task on a project (the same as task_delegate with `project`): it works on its own branch in its own git worktree on the project's computer, in parallel with the project's other tasks, goes through a workflow (the one named, else the project's default, else Quick: code only), and its result comes back here. One task per independent change.",
      inputSchema: {
        type: "object",
        properties: {
          project: { type: "string", description: "The project's name or id" },
          goal: { type: "string", description: "Complete, self-contained instructions: what to change, what done looks like, how to check it" },
          title: { type: "string", description: "Short title the user sees (≤ 60 chars), in the user's language" },
          agent: { type: "string", description: "Agent id (default: the workflow's code node's agent, else you)" },
          workflow: { type: "string", description: "The workflow's name or id (see project_list); default: the project's default" },
          criteria: {
            type: "array",
            items: { type: "string" },
            description:
              "What done means, when the person's request says it or it follows plainly from it: up to 8 short checkable lines in their language (“the footer shows the year”, “npm test passes”). The coder must show each one (a command the hub runs itself, or its word, marked as such); the hub runs the commands again before delivery, and the task does not ship with one unshown unless the person lets it. Leave out when nothing checkable was asked.",
          },
          stages: {
            type: "array",
            description:
              "Stages for this task alone, when no saved workflow fits (work that only reads, an extra check the person asked for): the same shape as project_workflow_save's stages, [{id, title?, nodes: [{id, kind, workspace?, …}]}]. Never saved; the person approves them on a card unless they asked for them in their own words (`asked`).",
            items: { type: "object" },
          },
          budgetUsd: { type: "number", description: "What this task may spend, in API-price dollars, when the person named a limit for it (default: the project's budget, if it has one). At that the hub stops the task and asks the person whether to go on." },
          name: { type: "string", description: "With stages: what to call them (default “For this task”)" },
          asked: { type: "string", description: "With stages: the person's own words asking for this way of working, quoted exactly from their message" },
        },
        required: ["project", "goal"],
      },
    },
    async (i, ctx) => {
      const args = { project: String(i.project ?? ""), goal: String(i.goal ?? ""), title: typeof i.title === "string" ? i.title : undefined, agent: typeof i.agent === "string" ? i.agent : undefined, workflow: typeof i.workflow === "string" ? i.workflow : undefined, criteria: i.criteria, budgetUsd: i.budgetUsd };
      if (i.stages === undefined) {
        const r = startProjectTask(hub, args, ctx);
        return "error" in r ? text(r.error, true) : text(r.text);
      }
      // Stages of its own: the rules first (a broken one never reaches the person), then the person's yes.
      const p = projectFor(ctx, i.project);
      if (!p) return text(`No project “${i.project}”. See project_list.`, true);
      const once = { stages: i.stages, ...(typeof i.name === "string" ? { name: i.name } : {}) };
      const checked = hub.runner.flows.runInline(p, once);
      if ("error" in checked) return text(checked.error, true);
      const start = () => {
        const r = startProjectTask(hub, { ...args, once }, ctx);
        return "error" in r ? text(r.error, true) : text(r.text);
      };
      // From a trigger or another task with nobody in its conversation: it starts without a card.
      if (ctx.approved || personAsked(hub, ctx, i.asked) || !personHere(hub, ctx)) return start();
      const c = await card(ctx, "project_task_create", i, onceCard(p, args.title || args.goal, checked.stages));
      if (c.outcome === "approved") {
        const r = start();
        hub.approvals.markExecuted(c.id, r);
        return r;
      }
      if (c.outcome === "timeout") return waits(c.id, "the task starts");
      return text("The person did not start it: ask what to change in the stages, then call again.", true);
    },
    (i) => {
      const p = hub.projects.find(String(i.project ?? ""));
      const checked = p && i.stages !== undefined ? hub.runner.flows.runInline(p, { stages: i.stages }) : undefined;
      return checked && !("error" in checked) ? onceCard(p, String(i.title || i.goal || ""), checked.stages) : `project_task_create ${String(i.project ?? "")}`;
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
      if (task?.projectId && !task.worktree) return text("This stage only reads: it has no worktree to commit in. A later stage that writes gets one.", true);
      if (!task?.projectId || !task.worktree) return text("project_commit works only in a project's task (one started with project_task_create or task_delegate's project).", true);
      const message = String(i.message ?? "").trim();
      if (!message) return text("Give the commit a message.", true);
      const files = Array.isArray(i.files) ? i.files.filter((f: unknown): f is string => typeof f === "string" && !!f.trim()) : undefined;
      const r = await hub.projects.commit(task, message.slice(0, 5000), files);
      // What it changed is committed: which other tasks change the same files is looked at again (overlap.ts).
      void hub.projects.overlap.touch(task.id, { force: true });
      if ("nothing" in r) return text("Nothing to commit: no changes in the worktree.");
      if (r.repos?.length) return text(`Committed in ${r.repos.map((x) => `${x.path} (${x.commit.slice(0, 10)})`).join(", ")} on ${task.branch}.`);
      return text(`Committed ${r.commit.slice(0, 10)} on ${task.branch}.`);
    },
  );

  reg(
    {
      name: "project_info",
      effect: "read",
      description:
        "One project in full: what it is (description), its working principles, facts (version, repository link, stack, links, notes — detected from the repository and set by the person), the agents with access, its workflows step by step, how many of its tasks are at work, need the person, are done or failed, and, once it has some history, what worked here in the last 30 days (who passes at the first try, rework, cost): read it before you choose an agent or a workflow for a task.",
      inputSchema: { type: "object", properties: { project: { type: "string", description: "The project's name or id" } }, required: ["project"] },
    },
    async (i, ctx) => {
      const known = projectFor(ctx, i.project);
      if (!known) return text(`No project “${i.project}”. See project_list.`, true);
      // As its folder is now: a remote added or changed since the project was made shows here.
      const p = await hub.projects.refreshRepos(known).catch(() => known);
      const detected = await hub.projects.detect(p).catch(() => undefined);
      const loose = p.repos?.length ? (await hub.projects.scan(p).catch(() => undefined))?.loose : undefined;
      const meta = { ...(detected ?? {}), ...(p.meta ?? {}) };
      const tasks = hub.store.projectTasks(p.id).filter((t) => t.kind !== "stage");
      const n = (want: string[]) => tasks.filter((t) => want.includes(t.status)).length;
      const name = (id: string) => hub.agents.get(id)?.name ?? id;
      const lines = [
        projectLine(hub, p),
        ...(p.description ? [`Description: ${p.description}`] : []),
        ...(p.instructions ? [`Working principles: ${p.instructions}`] : []),
        `Facts: ${JSON.stringify(meta)}`,
        ...(p.meta?.budget?.taskUsd ? [`Budget: each task may spend ${usd(p.meta.budget.taskUsd)} (API prices) unless it has a cap of its own; at that the hub stops it and asks the person.`] : []),
        ...(p.repos?.length
          ? [
              "Repositories (a task works in each; their work merges in this order):",
              ...p.repos.map((r) => `- ${r.path}: base ${r.baseBranch}, ${r.remote ? "has a remote" : "no remote"}${r.forge ? `, forge ${r.forge}` : ""}`),
              ...(loose?.length ? [`Loose files at its folder (not in tasks' workspaces, not changed by tasks): ${loose.join(", ")}`] : []),
            ]
          : []),
        `Agents with access: ${p.agents?.length ? p.agents.map((a) => `${name(a)} (${a})`).join(", ") : "every agent (made before access lists)"}`,
        `Tasks: ${n(["running", "queued"])} at work, ${n(["waiting_input", "waiting_approval", "paused"])} need the person, ${n(["done"])} done, ${n(["failed"])} failed.`,
        ...(p.workflows ?? []).map((w) => `Workflow ${w.name} (id ${w.id}${w.isDefault ? ", default" : ""}, ${w.maxRounds} rounds): ${pipelineLine(w.stages, { remote: p.remote, agentName: name })}\n${JSON.stringify(w.stages)}`),
      ];
      // What its finished tasks say about who to give the next one to (stats.ts); nothing without enough history.
      const worked = projectStats(hub, p.id);
      if (worked.advice) lines.push(`What worked here (last ${worked.days} days; dollars at API prices; project_stats has more):`, worked.advice);
      return text(lines.join("\n"));
    },
  );

  reg(
    {
      name: "project_stats",
      effect: "read",
      description:
        "How a project's work went lately, from its finished tasks: how many are done, failed, cancelled and at work, how many needed no rework, what a task cost and how long it took, how long tasks waited for the person, and by who ran what (code, review, agent nodes: each agent with its brain and model when known) how often it passed at the first try, at what cost. " +
        "Use it when the person asks how a project is going (\"how did the site project go this month?\"), and before you choose an agent, a model or a workflow for a task there. days: how far back (default 30, at most 365). With fewer than 3 finished tasks it says there is not enough history yet.",
      inputSchema: {
        type: "object",
        properties: { project: { type: "string", description: "The project's name or id" }, days: { type: "number", description: "How many days back; default 30" } },
        required: ["project"],
      },
    },
    (i, ctx) => {
      const p = projectFor(ctx, i.project);
      if (!p) return text(`No project “${i.project}”. See project_list.`, true);
      return text(statsText(projectStats(hub, p.id, { days: statsDays(i.days) }), p.name));
    },
  );

  reg(
    {
      name: "project_tasks",
      effect: "read",
      description: "A project's tasks, newest first: each one's status, its agent, and where it is in its workflow (stage, round, PR). status narrows it: open (at work or waiting) or all.",
      inputSchema: {
        type: "object",
        properties: { project: { type: "string", description: "The project's name or id" }, status: { type: "string", enum: ["open", "all"], description: "Default open" } },
        required: ["project"],
      },
    },
    (i, ctx) => {
      const p = projectFor(ctx, i.project);
      if (!p) return text(`No project “${i.project}”. See project_list.`, true);
      const open = ["queued", "running", "waiting_approval", "waiting_input", "paused"];
      const list = hub.store
        .projectTasks(p.id, i.status === "all" ? undefined : (open as Task["status"][]))
        .filter((t) => t.kind !== "stage")
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 50);
      if (!list.length) return text(i.status === "all" ? "No tasks on this project yet." : "No open tasks on this project.");
      return text(list.map((t) => `- ${t.id} “${t.title}” — ${t.status}, ${hub.agents.get(t.agentId)?.name ?? t.agentId}${t.branch ? `, branch ${t.branch}` : ""}${t.flow ? `; ${flowLine(t)}` : ""}${t.question ? `; asks: ${t.question.slice(0, 200)}` : ""}${budgetLine(hub, t)}${overlapLine(hub, t)}`).join("\n"));
    },
  );

  reg(
    {
      name: "project_task_budget",
      effect: "local-write",
      description:
        "A project task's budget (API-price dollars over its own turns and its stages' agents; the project's, or the task's own): what it spent of it, and the person's word when the hub stopped the task at it. " +
        "action show (default): the numbers. extend: the task goes on with `usd` more (default: as much as its budget was), for the person who said to continue; stop: it stays stopped (the person finishes or cancels it as any task). " +
        "Going on is the person's say: quote their own words in `asked`, otherwise they get a card. Never extend on your own.",
      inputSchema: {
        type: "object",
        properties: {
          task: { type: "string", description: "The task's id (see project_tasks)" },
          action: { type: "string", enum: ["show", "extend", "stop"] },
          usd: { type: "number", description: "With extend: how many dollars more; default the budget's own size" },
          asked: { type: "string", description: "With extend: the person's own words saying to go on, quoted exactly from their message" },
        },
        required: ["task"],
      },
    },
    async (i, ctx) => {
      const found = hub.store.getTask(String(i.task ?? ""));
      const task = found?.kind === "stage" && found.parentTaskId ? hub.store.getTask(found.parentTaskId) : found;
      const p = task?.projectId ? projectFor(ctx, task.projectId) : undefined;
      if (!task || !p) return text(`No project task ${String(i.task ?? "")}. See project_tasks.`, true);
      const b = hub.runner.budget;
      const shown = () => {
        const s = b.state(hub.store.getTask(task.id) ?? task);
        return s ? `Task ${task.id} “${task.title}”: spent ${usd(s.spent)} of its ${usd(s.cap)} budget${s.declined ? "; the person stopped it there" : s.paused ? "; STOPPED at it, waiting for the person: continue or stop" : ""}.` : `Task ${task.id} “${task.title}” has no budget (neither its own nor its project's).`;
      };
      if (i.action === "stop") {
        await b.stop(task.id, ctx.agentId);
        return text(`${shown()} It stays stopped; the person can still continue, finish or cancel it.`);
      }
      if (i.action !== "extend") return text(shown());
      if (!b.state(task)) return text(shown(), true);
      const more = cleanUsd(i.usd);
      const go = async () => {
        await b.extend(task.id, more, personAsked(hub, ctx, i.asked) || ctx.approved ? "user" : ctx.agentId);
        return text(`${shown()} It goes on from where it stopped.`);
      };
      if (personAsked(hub, ctx, i.asked)) return go();
      return asked(ctx, "project_task_budget", i, async () => tFor(hubLocale())("budget.extendApproval", { title: task.title.slice(0, 60), more: usd(more ?? b.step(task) ?? 0) }), go, "the task goes on");
    },
    (i) => {
      const task = hub.store.getTask(String(i.task ?? ""));
      return tFor(hubLocale())("budget.extendApproval", { title: (task?.title ?? String(i.task ?? "")).slice(0, 60), more: usd(cleanUsd(i.usd) ?? (task ? hub.runner.budget.step(task) : undefined) ?? 0) });
    },
  );

  const onceCard = (p: Project | undefined, title: string, stages: import("@piomio/shared").WorkflowStage[]): string =>
    tFor(hubLocale())("projects.onceApproval", { title: title.slice(0, 60), project: p?.name ?? "?", pipeline: pipelineLine(stages, { remote: !!p?.remote, agentName: (id) => hub.agents.get(id)?.name ?? id }) || "—" });

  const workflowCard = (p: Project | undefined, w: unknown): string => {
    const tr = tFor(hubLocale());
    const wf = (w ?? {}) as { name?: unknown; stages?: unknown };
    const stages = Array.isArray(wf.stages) ? (wf.stages as import("@piomio/shared").WorkflowStage[]).filter((s) => s && Array.isArray(s.nodes)) : [];
    const name = (id: string) => hub.agents.get(id)?.name ?? id;
    return tr("workflow.saveApproval", { name: String(wf.name ?? ""), project: p?.name ?? "?", pipeline: pipelineLine(stages, { remote: !!p?.remote, agentName: name }) || "—" });
  };

  reg(
    {
      name: "project_workflow_save",
      effect: "local-write",
      description:
        "Save a workflow of a project (new, or the one `id` names, replaced whole) — write it from the person's words. " +
        WORKFLOW_GUIDE +
        " The person says yes on a card that shows the pipeline in a line — unless they asked for exactly this in their own words: then pass `asked` with their words quoted and it saves at once. A workflow that breaks the rules comes back with what to fix: fix it and call again. isDefault: the one tasks take when they name none.",
      inputSchema: {
        type: "object",
        properties: {
          project: { type: "string", description: "The project's name or id" },
          id: { type: "string", description: "The workflow to replace; omit for a new one" },
          workflow: {
            type: "object",
            description: "{name, description?, maxRounds, isDefault?, stages: [{id, title?, nodes: [{id, kind, title?, agent?, thinking?, prompt?, commands?, allowFailure?, onFail?, ship?, machine?}]}]}",
          },
          asked: { type: "string", description: "The person's own words asking for this workflow, quoted exactly from their message" },
        },
        required: ["project", "workflow"],
      },
    },
    async (i, ctx) => {
      const known = projectFor(ctx, i.project);
      if (!known) return text(`No project “${i.project}”. See project_list.`, true);
      // Checked against the repository as it is now: a remote added since the project was made allows a PR.
      const p = await hub.projects.refreshRepos(known).catch(() => known);
      const id = typeof i.id === "string" && i.id.trim() ? i.id.trim() : undefined;
      const save = () => {
        const now = hub.projects.saveWorkflow(p.id, i.workflow, id ? { id } : {});
        const w = id ? now.workflows?.find((x) => x.id === id) : now.workflows?.at(-1);
        return text(`Workflow “${w?.name}” (id ${w?.id}) saved on ${now.name}${w?.isDefault ? " as its default" : ""}: ${w ? pipelineLine(w.stages, { remote: now.remote, agentName: (a) => hub.agents.get(a)?.name ?? a }) : ""}. Tell the person in a sentence.`);
      };
      // The rules first: a broken workflow never reaches the person's card.
      const { allRemote, validateWorkflow } = await import("@piomio/shared");
      const { cleanWorkflow, problemsText } = await import("./index.ts");
      try {
        const problems = validateWorkflow(cleanWorkflow(i.workflow), { remote: p.remote, allRemote: allRemote(p), machine: p.machine });
        if (problems.length) return text(`Not saved — fix these and call again: ${problemsText(problems)}`, true);
      } catch (e) {
        return text(`Not saved: ${errorText(e)}`, true);
      }
      if (ctx.approved || personAsked(hub, ctx, i.asked)) return save();
      const c = await card(ctx, "project_workflow_save", i, workflowCard(p, i.workflow));
      if (c.outcome === "approved") {
        const r = (() => {
          try {
            return save();
          } catch (e) {
            return text(errorText(e), true);
          }
        })();
        hub.approvals.markExecuted(c.id, r);
        return r;
      }
      if (c.outcome === "timeout") return waits(c.id, "the workflow is saved");
      return text("The person declined: the workflow is not saved. Ask what they want instead, if anything.", true);
    },
    (i) => workflowCard(hub.projects.find(String(i.project ?? "")), i.workflow),
  );

  reg(
    {
      name: "project_workflow_delete",
      effect: "local-write",
      description: "Delete a workflow of a project (by id or name) when the person asks. Tasks already going through it keep their copy.",
      inputSchema: { type: "object", properties: { project: { type: "string" }, workflow: { type: "string", description: "The workflow's id or name" } }, required: ["project", "workflow"] },
    },
    (i, ctx) => {
      const p = projectFor(ctx, i.project);
      if (!p) return text(`No project “${i.project}”. See project_list.`, true);
      const want = String(i.workflow ?? "").trim().toLowerCase();
      const w = p.workflows?.find((x) => x.id === want || x.name.trim().toLowerCase() === want);
      if (!w) return text(`No workflow “${i.workflow}” on ${p.name}.`, true);
      hub.projects.deleteWorkflow(p.id, w.id);
      return text(`Workflow “${w.name}” deleted from ${p.name}.`);
    },
  );

  reg(
    {
      name: "project_task_flow",
      effect: "local-write",
      description:
        "Move a project task along its workflow when the person asks: rework (back to the coder, with `note` saying what to change), retry (run the red node again), skip (pass over a red or running node), approve (a gate waiting for the person, or a delivery card), finish (end the task as done now). At a review page, approve accepts it and rework sends it back with your note. project_tasks shows where each task is.",
      inputSchema: {
        type: "object",
        properties: {
          task: { type: "string", description: "The task's id" },
          action: { type: "string", enum: FLOW_ACTIONS },
          node: { type: "string", description: "The node's id, when the stage has several" },
          note: { type: "string", description: "rework: what to change, in the person's words" },
          scratch: { type: "boolean", description: "rework: run every stage after the coder again from scratch, even what nothing changed for (only when the person asks for it)" },
          asked: { type: "string", description: "approve, skip, finish: the person's own words asking for it, quoted exactly from their message" },
        },
        required: ["task", "action"],
      },
    },
    async (i, ctx) => {
      const task = hub.store.getTask(String(i.task ?? ""));
      const p = task?.projectId ? hub.projects.get(task.projectId) : undefined;
      if (!task || !p || !hub.projects.canUse(p, ctx.agentId)) return text(`No project task ${i.task}. See project_tasks.`, true);
      if (!FLOW_ACTIONS.includes(i.action)) return text(`action is one of ${FLOW_ACTIONS.join(", ")}.`, true);
      // Past the person's say (their gate, a red node, the whole task) only on their own words here, never from outside content.
      if (["approve", "skip", "finish"].includes(i.action) && !personAsked(hub, ctx, i.asked))
        return text(`${i.action} needs the person's own words: pass \`asked\` quoting their message asking for it. Without them, tell the person where the task stands and let them decide.`, true);
      let now: Task;
      try {
        now = await hub.runner.flows.act(task.id, i.action as FlowAction, { by: `agent:${ctx.agentId}`, cards: false, ...(typeof i.node === "string" ? { node: i.node } : {}), ...(typeof i.note === "string" ? { note: i.note } : {}), ...(i.scratch === true ? { scratch: true } : {}) });
      } catch (e) {
        return text(errorText(e), true);
      }
      return text(`Done: ${i.action}. ${now.title} is ${now.status}; ${flowLine(now)}`);
    },
  );

  reg(
    {
      name: "project_task_proof",
      effect: "local-write",
      description:
        "Inside a project task that was given criteria (what done means): show that one of them holds. With `command` (a project's named command, or a shell line: a test, a build, a grep that exits 0 only when it holds) the hub runs it in your worktree, sandboxed like the project's scripts, and its exit code is the proof; the hub runs it again on the finished work before delivery. With `how` alone (what you did and saw) it is recorded as your word, for what no command can show. The task does not ship with a criterion unshown.",
      inputSchema: {
        type: "object",
        properties: {
          criterion: { type: "string", description: "The criterion's id from your brief: c1, c2, …" },
          command: { type: "string", description: "What the hub runs as the proof: exits 0 only when the criterion holds" },
          how: { type: "string", description: "One line on what this shows; alone (no command): what you did and saw" },
        },
        required: ["criterion"],
      },
    },
    async (i, ctx) => {
      if (!ctx.taskId) return text("project_task_proof works inside a project task, from its coder.", true);
      const r = await hub.runner.flows.prove(ctx.taskId, { criterion: String(i.criterion ?? ""), ...(typeof i.command === "string" ? { command: i.command } : {}), ...(typeof i.how === "string" ? { how: i.how } : {}) });
      return text(r.text, !r.ok);
    },
  );

  reg(
    {
      name: "project_task_decide",
      effect: "local-write",
      description:
        "Give the person's answer to a decision of a project task: a choice its coder left to them and went on with its own pick (project_tasks lists the open ones with their ids). The same answer as the pick confirms it at no cost; another one sends the work back to change what depended on it. `decision` \"all\" confirms every open one. Only with the person's own words: never answer for them.",
      inputSchema: {
        type: "object",
        properties: {
          task: { type: "string", description: "The task's id" },
          decision: { type: "string", description: "The decision's id (d1, d2, …), or all to confirm every open one as assumed" },
          answer: { type: "string", description: "The person's answer: one of the options, or their own words. Leave out to confirm the coder's pick" },
          asked: { type: "string", description: "The person's own words giving this answer, quoted exactly from their message" },
        },
        required: ["task", "decision", "asked"],
      },
    },
    async (i, ctx) => {
      const task = hub.store.getTask(String(i.task ?? ""));
      const p = task?.projectId ? hub.projects.get(task.projectId) : undefined;
      if (!task || !p || !hub.projects.canUse(p, ctx.agentId)) return text(`No project task ${i.task}. See project_tasks.`, true);
      // The choice is the person's: their own words here, never an agent's guess or outside content.
      if (!personAsked(hub, ctx, i.asked)) return text("A decision is the person's to answer: pass `asked` quoting their message with the answer. Without it, show them the question and the coder's pick and let them choose.", true);
      let now: Task;
      try {
        now = await hub.runner.flows.answer(task.id, String(i.decision ?? ""), typeof i.answer === "string" ? i.answer : undefined, `agent:${ctx.agentId}`);
      } catch (e) {
        return text(errorText(e), true);
      }
      return text(`Done. ${now.title} is ${now.status}; ${flowLine(now)}`);
    },
  );

  reg(
    {
      name: "workflow_verdict",
      effect: "read",
      description:
        "Inside a node of a project task's workflow (a review, or any agent node): your verdict on the work. pass: it is good to go; changes: back to the coder with `notes`, then the work comes back to you; fail: this stage cannot pass (why in notes). Give notes as items, one per problem, with file and line where you can; a note with blocking: false does not send the work back, it rides along. On a re-check you get your open notes with their ids: name in `still` the ones that still stand (the rest count as fixed) and add new notes only for real problems. `gist` is what the person sees on the task and in the question when the work waits for them: one plain sentence in the person's language, no commit hashes, ids or code. A review without a verdict fails; an agent node without one passes. Call it once, then end your turn with a short summary.",
      inputSchema: {
        type: "object",
        properties: {
          verdict: { type: "string", enum: ["pass", "changes", "fail"] },
          notes: {
            description: "Your notes: items (best), or one text: what to fix and where (changes), why (fail), or what you checked (pass)",
            oneOf: [
              { type: "string" },
              {
                type: "array",
                items: {
                  type: "object",
                  properties: {
                    text: { type: "string", description: "The problem and what to do" },
                    file: { type: "string", description: "The file, as in the diff" },
                    line: { type: "number" },
                    blocking: { type: "boolean", description: "Sends the work back (default true); false: worth doing if cheap" },
                  },
                  required: ["text"],
                },
              },
            ],
          },
          still: { type: "array", items: { type: "string" }, description: "On a re-check: the ids of your earlier notes that still stand" },
          gist: { type: "string", description: "For the person: the verdict in one plain sentence in their language (what is wrong, or what passed), without commit hashes, ids or code" },
        },
        required: ["verdict"],
      },
    },
    async (i, ctx) => {
      if (!ctx.taskId) return text("workflow_verdict works only inside a node of a project task's workflow.", true);
      if (!["pass", "changes", "fail"].includes(i.verdict)) return text("verdict is pass, changes or fail.", true);
      const notes = typeof i.notes === "string" ? i.notes : Array.isArray(i.notes) ? i.notes : "";
      const still = Array.isArray(i.still) ? i.still.filter((x: unknown): x is string => typeof x === "string") : undefined;
      const r = await hub.runner.flows.verdict(ctx.taskId, i.verdict, notes, still, typeof i.gist === "string" ? i.gist : "");
      return text(r.text, !r.ok);
    },
  );

  reg(
    {
      name: "review_submit",
      effect: "read",
      description:
        "When the hub asks you for a review (a message starting with [Review]): what the person should check, item by item. summary: what you did, in a few lines. doubts: what you are not sure of, said plainly. items: one per thing to check, each with evidence the hub can show — diff (repo?, path?), commits, run (nodeId), ci, pr, file (path in the worktree), attachment (an item of your library: send files or pages into the chat with send_files first), link (http/https), note (your words). answers: on a later round, your answer to each comment of the previous review (itemId). The hub drops references it cannot find and tells you which. Call it once.",
      inputSchema: {
        type: "object",
        properties: {
          summary: { type: "string", description: "What you did, in a few lines" },
          doubts: { type: "string", description: "What you are not sure of, said plainly" },
          items: {
            type: "array",
            description: "One per thing the person should check (at most 30)",
            items: {
              type: "object",
              properties: {
                title: { type: "string" },
                detail: { type: "string" },
                was: { type: "string", description: "On a later round: the id of the previous review's item this one continues" },
                evidence: {
                  type: "array",
                  description: "At most 8 per item",
                  items: {
                    type: "object",
                    properties: {
                      kind: { type: "string", enum: [...EVIDENCE_KINDS] },
                      repo: { type: "string", description: "diff, commits, ci, pr, file: the repository's path in a project of many" },
                      path: { type: "string", description: "diff: one file; file: the file, relative to the worktree" },
                      nodeId: { type: "string", description: "run: the workflow node whose run shows it" },
                      id: { type: "string", description: "attachment: the library item's id" },
                      url: { type: "string", description: "link: an http(s) address" },
                      label: { type: "string" },
                      text: { type: "string", description: "note: your words" },
                    },
                    required: ["kind"],
                  },
                },
              },
              required: ["title"],
            },
          },
          answers: {
            type: "array",
            description: "Your answer to each comment of the previous review",
            items: { type: "object", properties: { itemId: { type: "string" }, text: { type: "string" } }, required: ["itemId", "text"] },
          },
        },
        required: ["summary", "items"],
      },
    },
    async (i, ctx) => {
      const input = cleanReviewInput(i);
      if ("error" in input) return text(input.error, true);
      if (!ctx.taskId) return text("review_submit works only inside a project task asked for a review.", true);
      const r = await hub.runner.flows.submitReview(ctx.taskId, input);
      return text(r.text, !r.ok);
    },
  );
}

/** A project's task from an agent's call (project_task_create, task_delegate's project, a trigger's wake). */
export function startProjectTask(
  hub: Hub,
  i: { project: string; goal: string; title?: string; agent?: string; workflow?: string; once?: { stages: unknown; name?: string; maxRounds?: number }; thinking?: import("@piomio/shared").ThinkingChoice; triggerId?: string; criteria?: unknown; budgetUsd?: unknown; attachments?: import("../attachments.ts").AttachmentPart[] },
  ctx: ToolCallContext,
): { text: string; task: Task } | { error: string } {
  const p = hub.projects.find(i.project);
  if (!p || !hub.projects.canUse(p, ctx.agentId)) return { error: `No project “${i.project}”. See project_list.` };
  if (p.archivedAt) return { error: `The project “${p.name}” is in the archive: it takes no tasks. project_restore brings it back, if the person wants that.` };
  if (!i.goal.trim()) return { error: "Give the task a goal: what to change, what done looks like, how to check it." };
  const flow = i.once ? hub.runner.flows.runInline(p, i.once) : hub.runner.flows.runFor(p, i.workflow);
  if ("error" in flow) return { error: flow.error };
  const code = flow.stages.flatMap((s) => s.nodes).find((n) => n.kind === "code");
  // What done means: shown by the coder, checked by the hub before delivery. Only where somebody writes code.
  const criteria = code ? cleanCriteria(i.criteria) : [];
  if (criteria.length) flow.criteria = criteria;
  // A cap of its own (else the project's): the hub stops the task there and asks the person (budget.ts).
  const cap = cleanUsd(i.budgetUsd);
  if (cap) flow.budget = { usd: cap };
  const agentId = i.agent?.trim() || (code?.agent && hub.agents.get(code.agent) ? code.agent : undefined) || ctx.agentId;
  if (!hub.agents.get(agentId)) return { error: `No agent ${agentId}. See task_agents.` };
  const thinking = i.thinking && Object.keys(i.thinking).length ? i.thinking : code?.thinking;
  const t = hub.runner.createTask({
    agentId,
    goal: i.goal,
    title: (i.title?.trim() || i.goal).slice(0, 60),
    parentConversationId: ctx.conversationId,
    parentTaskId: ctx.taskId,
    background: ctx.background,
    createdBy: i.triggerId ? "trigger" : "agent",
    projectId: p.id,
    flow,
    ...(i.triggerId ? { triggerId: i.triggerId } : {}),
    ...(thinking ? { thinking } : {}),
    ...(ctx.tainted ? { tainted: true } : {}),
    ...(i.attachments?.length ? { attachments: i.attachments } : {}),
  });
  if (ctx.conversationId) hub.runner.attachPart(ctx.conversationId, { type: "task", taskId: t.id });
  const busy = hub.store.projectTasks(p.id, ["running"]).filter((x) => x.kind !== "stage").length;
  const wait = busy >= p.maxParallel ? ` ${busy} of the project's tasks are at work (at most ${p.maxParallel}): it waits for one to end.` : "";
  const via = flow.stages.length > 1 || flow.workflowId !== "quick" ? ` It goes through the workflow “${flow.name}”: ${pipelineLine(flow.stages, { remote: p.remote, agentName: (a) => hub.agents.get(a)?.name ?? a })}.` : "";
  const reads = !stageNeedsWorktree(flow.stages[0], (n) => hub.projects.nodeMachine(p, n.machine) !== p.machine);
  const where = reads ? `it reads the project's folder on ${hub.runner.computerName(p.machine)}; a branch and worktree come with its first stage that writes` : `its own branch and worktree on ${hub.runner.computerName(p.machine)}`;
  return { task: t, text: `Task created: ${t.id} “${t.title}” on the project ${p.name} (${where}).${via}${wait} ${criteria.length ? ` Done means ${criteria.length} thing${criteria.length > 1 ? "s" : ""} it has to show before delivery.` : ""} It is queued; its questions and result will arrive here as messages.` };
}
