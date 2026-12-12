// Deleting tasks from the chat: any agent that has the task tools deletes a task that is over, or everything that
// finished long ago, when the person asks in their own words. The same as "Delete" in a task's menu and on the Tasks
// page's "Earlier" row, which stay as the other way. A deleted task does not come back, so the person confirms on a
// card every time, whatever their rules say.
import type { Task, ToolCallContext, ToolDescriptor, ToolResult } from "@piomio/shared";
import type { ToolRegistry } from "./registry.ts";
import type { ApprovalService } from "../approvals.ts";
import { errorText, hubLocale, t } from "../i18n.ts";

export interface TaskToolDeps {
  registry: ToolRegistry;
  task: (id: string) => Task | undefined;
  /** Runner.deleteTask / deleteTasks, as the agent. */
  remove: (id: string) => Promise<void>;
  removeMany: (ids: string[]) => Promise<{ deleted: string[]; kept: Array<{ id: string; error: string }> }>;
  /** The tasks the lists show that ended and have not changed for this many days. */
  endedDaysAgo: (days: number) => Task[];
  approvals: ApprovalService;
  /** How long a tool waits for the person's answer on its card. */
  approvalWaitMs: () => number;
}

const text = (t: string, isError = false): ToolResult => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });
const OPEN = ["queued", "running", "waiting_approval", "waiting_input", "paused", "interrupted"];
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function registerTaskTools(d: TaskToolDeps): void {
  const reg = (spec: Omit<ToolDescriptor, "owner">, fn: (input: any, ctx: ToolCallContext) => ToolResult | Promise<ToolResult>) =>
    d.registry.register({ ...spec, owner: "core" }, async (input, ctx) => fn(input ?? {}, ctx));

  /** The person's yes on a card; a string says why nothing is deleted. */
  const confirmed = async (summary: string, input: unknown, ctx: ToolCallContext): Promise<true | string> => {
    if (ctx.approved) return true;
    const approval = d.approvals.create({ sessionId: ctx.sessionId, conversationId: ctx.conversationId, taskId: ctx.taskId, agentId: ctx.agentId, tool: "task_delete", input, summary, effect: "external", tainted: ctx.tainted });
    const outcome = await d.approvals.wait(approval.id, d.approvalWaitMs());
    if (outcome === "timeout") {
      try {
        d.approvals.resolve(approval.id, "deny", { via: "timeout" });
      } catch {
        /* already answered */
      }
      return "The user did not answer the card in time: nothing was deleted.";
    }
    if (outcome !== "approved") return "The user declined: nothing was deleted.";
    d.approvals.markExecuted(approval.id, text("Deleted."));
    return true;
  };

  reg(
    {
      name: "task_delete",
      description:
        "Delete a task that is over (done, failed or cancelled) for good when the user asks: its thread, its notifications and its folder go with it, and a project task's worktree too " +
        "(a branch that is not merged stays in the repository). A task that is still going is not deleted: task_cancel stops it first. " +
        "Give `taskId` for one task, or `finishedDaysAgo` to clear every task that finished at least that many days ago (30 is what the Tasks page calls “Earlier”); " +
        "tasks that still have a worktree are left for the user to delete one by one. The user always confirms on a card, whatever their rules say.",
      effect: "local-write",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string", description: "The task to delete" },
          finishedDaysAgo: { type: "integer", minimum: 1, description: "Instead of taskId: delete every task that finished at least this many days ago" },
        },
      },
    },
    async (i, ctx) => {
      if (ctx.background) return text("Deleting tasks needs the user's yes in a chat with them, not background work.", true);
      const locale = hubLocale();
      if (typeof i.taskId === "string" && i.taskId.trim()) {
        const task = d.task(i.taskId.trim());
        if (!task || task.kind === "stage") return text(`No task ${i.taskId}.`, true);
        if (task.id === ctx.taskId) return text("A task cannot delete itself.", true);
        if (OPEN.includes(task.status)) return text(`Task ${task.id} “${task.title}” is still going (${task.status}): stop it with task_cancel first, then delete it.`, true);
        const ok = await confirmed(t(task.worktree ? "task.deleteCardWorktree" : "task.deleteCard", { title: task.title }), i, ctx);
        if (ok !== true) return text(ok, true);
        try {
          await d.remove(task.id);
        } catch (e) {
          return text(`Task ${task.id} was not deleted: ${errorText(e, locale)}`, true);
        }
        return text(`Task ${task.id} “${task.title}” deleted.`);
      }
      const days = typeof i.finishedDaysAgo === "number" ? Math.floor(i.finishedDaysAgo) : NaN;
      if (!(days >= 1)) return text("Give taskId, or finishedDaysAgo (a whole number of days, 1 or more).", true);
      const old = d.endedDaysAgo(days).filter((x) => x.id !== ctx.taskId);
      const ago = `over ${plural(days, "day")} ago`;
      if (!old.length) return text(`No tasks finished ${ago}.`);
      const ok = await confirmed(t("task.deleteOldCard", { n: old.length, days }), i, ctx);
      if (ok !== true) return text(ok, true);
      const r = await d.removeMany(old.map((x) => x.id));
      const kept = r.kept.length ? ` ${plural(r.kept.length, "task")} stayed: ${r.kept.slice(0, 10).map((k) => `${k.id} (${k.error})`).join("; ")}${r.kept.length > 10 ? "; …" : ""}` : "";
      return text(`Deleted ${plural(r.deleted.length, "task")} that finished ${ago}.${kept}`);
    },
  );
}
