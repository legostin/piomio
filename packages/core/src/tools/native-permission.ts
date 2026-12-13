// native_permission: where a CLI brain asks before its own tools reach beyond its folder (native-permissions.ts).
// Claude Code calls it as its permission prompt tool ({tool_name, input}); the Codex brain calls it for the approval
// requests its sandbox raises ("codex.command", "codex.fileChange", "codex.permissions"); the Kimi brain for Kimi's
// permission requests ("kimi.<tool>"). The answer is Claude Code's
// format, a JSON text: {"behavior":"allow","updatedInput":…} or {"behavior":"deny","message":…}. When the person
// has to say yes, the hub shows the same approval card as for an external action and waits for it. What Claude Code
// puts to the person rather than asks leave for (AskUserQuestion, a plan to approve: native-questions.ts) goes to
// them in the chat, and the answer is the call's result.
import type { AgentDef, ApprovalAsk, Task, ToolResult } from "@piomio/shared";
import { parseBrainRef, truncate, UNRESTRICTED_PROFILE } from "@piomio/shared";
import { homedir } from "node:os";
import type { ToolRegistry } from "./registry.ts";
import type { ApprovalService } from "../approvals.ts";
import type { RuleStore } from "../policy/rules.ts";
import type { Store } from "../store.ts";
import type { Settings } from "../settings.ts";
import type { AuditLog } from "../audit.ts";
import type { Redactor } from "../vault/redact.ts";
import type { AgentRegistry } from "../agents.ts";
import type { AutoAction, AutoMode } from "../policy/auto.ts";
import type { EgressGiven, EgressGuard } from "../policy/egress.ts";
import { ruleMatches } from "../policy/engine.ts";
import { t } from "../i18n.ts";
import { classifyClaudeTool, classifyKimiTool, confinement, decideNative, grantFolder, realOr, shownPath, simpleCommand, type NativeAction } from "../native-permissions.ts";
import { shownCommand } from "../policy/commands.ts";
import { askPlan, askQuestions, planOf, type AskWhere, type PersonAnswer, type Unanswered } from "../native-questions.ts";
import { foldersOn, localFolders } from "../agent-folders.ts";

export const NATIVE_PERMISSION_TOOL = "native_permission";
/** How long a brain's question waits for the person: the CLI holds its turn meanwhile. */
const WAIT_MS = 10 * 60_000;

export interface NativePermissionDeps {
  registry: ToolRegistry;
  approvals: ApprovalService;
  rules: RuleStore;
  store: Store;
  settings: Settings;
  audit: AuditLog;
  redactor: Redactor;
  agents: AgentRegistry;
  dataDir: string;
  /** More folders the session's brain may use (Claude Code plugin folders). */
  roots: () => string[];
  /** The hub's own id in a cluster ("local" otherwise), to tell which project folders are on the hub's computer. */
  here?: () => string;
  /** Auto mode: decides what would ask the person, when the settings say so. */
  auto?: AutoMode;
  /** The agent's own dialog and task folders on the hub's computer, as real paths (NativeScope.owned). */
  ownedFolders?: (ctx: import("@piomio/shared").ToolCallContext) => string[];
  /** Ordinary file work only in the agent's own folders: needs no vote where the hub's rules have not refused it. */
  ownedFiles?: (action: AutoAction, ctx: import("@piomio/shared").ToolCallContext) => Promise<boolean>;
  /** A machine's name for the reviewer ("local" is this hub's). */
  machineName?: (id: string) => string;
  /** What a tainted session may open on the web without a review (policy/egress.ts), and what the person gave it. */
  egress?: EgressGuard;
  given?: (s: { conversationId: string; taskId?: string }) => EgressGiven;
  /** Puts a question to the person in the reply the session is writing, and waits for their answer (SessionRunner.askPerson). */
  askPerson?: (ctx: import("@piomio/shared").ToolCallContext, text: string, options: string[], waitMs: number) => Promise<PersonAnswer | Unanswered>;
  /** What the brain passed to its own tool in the call asked about, as its reply shows it (SessionRunner.toolCallInput). */
  callInput?: (ctx: import("@piomio/shared").ToolCallContext, toolUseId: string) => unknown;
  /** The agent as a session of its own goal work runs it (goals/engine.ts sessionAgent). */
  sessionAgent?: (agent: AgentDef, task: Task) => AgentDef;
}

const answer = (o: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(o) }] });
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);

/** A Codex approval request as an action: the sandbox already let through everything it would. */
function classifyCodex(kind: string, input: Record<string, unknown>, cwd: string): NativeAction {
  if (kind === "codex.command") {
    const net = input.network && typeof input.network === "object" ? (input.network as Record<string, unknown>) : undefined;
    return { kind: "command", tool: kind, command: str(input.command) ?? "", cwd: str(input.cwd) ?? cwd, reason: str(input.reason), network: str(net?.host), ...(str(input.cwd) ? { cwdKnown: true } : {}) };
  }
  if (kind === "codex.fileChange") return { kind: "write", tool: kind, path: str(input.grantRoot) ?? str(input.path) ?? cwd };
  return { kind: "other", tool: kind, input };
}

/** What a brain asks about, as an action. */
function classify(tool: string, input: Record<string, unknown>, workspace: string, reviewSandboxed = false): NativeAction {
  if (tool.startsWith("codex.")) return classifyCodex(tool, input, workspace);
  if (tool.startsWith("kimi.")) return classifyKimiTool(tool.slice(5), input, workspace);
  return classifyClaudeTool(tool, input, workspace, reviewSandboxed);
}

/**
 * Two requests for the same action: the same command or path. What the brain says around it (Claude Code's
 * description, Codex's reason) is new every time it asks.
 */
function actionKey(a: NativeAction, input: unknown): string {
  if (a.kind === "command") return `command:${a.command.trim()}`;
  if (a.kind === "read" || a.kind === "write") return `${a.kind}:${a.path}`;
  // The CLI's prompt for its fetch is new every time; the address is the action.
  if (a.kind === "fetch") return `fetch:${a.url ?? ""}`;
  return `other:${JSON.stringify(input)}`;
}

/** The action for auto mode's reviewer, with why it was not let through at once. */
function autoAction(a: NativeAction, input: unknown, why: string): AutoAction {
  const kind = a.kind === "command" || a.kind === "read" || a.kind === "write" ? a.kind : "tool";
  const effect = a.kind === "fetch" ? ("read" as const) : ("external" as const);
  return { tool: a.tool, input, summary: summary(a), kind, ...(kind === "tool" ? { effect } : {}), ...(a.kind === "command" && a.reason ? { reason: a.reason } : {}), why };
}

function summary(a: NativeAction): string {
  switch (a.kind) {
    case "command":
      return truncate(a.network ? t("native.commandNetwork", { command: a.command, host: a.network }) : t("native.command", { command: a.command }), 300);
    case "read":
      return t("native.read", { path: shownPath(a.path) });
    case "write":
      return t("native.write", { path: shownPath(a.path) });
    case "fetch":
      return a.url ? truncate(t("native.fetch", { url: a.url }), 300) : t("native.other", { tool: a.tool });
    default: {
      const c = connectionTool(a.tool);
      return c ? t("native.connection", c) : t("native.other", { tool: a.tool });
    }
  }
}

/** A tool of one of the CLI's own connections (`mcp__<server>__<tool>`, brain-connections.ts), as a card names it. */
export function connectionTool(tool: string): { connection: string; tool: string } | undefined {
  const m = /^mcp__(.+?)__(.+)$/.exec(tool);
  return m ? { connection: m[1].replace(/^claude_ai_/, "").replace(/_/g, " "), tool: m[2] } : undefined;
}

/** What the card says: the command or path as is, and the agent's own reason when it gave one. */
/** A task's link card offers reading any site (read-web.ts). */
function cardAsk(a: NativeAction, taskId: string | undefined): ApprovalAsk {
  return { ...askOf(a), ...(taskId && a.kind === "fetch" ? { readWeb: true } : {}) };
}

function askOf(a: NativeAction): ApprovalAsk {
  switch (a.kind) {
    case "command":
      return { kind: "command", detail: truncate(a.command, 2000), ...(a.reason ? { reason: truncate(a.reason, 300) } : {}), ...(a.network ? { host: a.network } : {}) };
    case "read":
    case "write":
      return { kind: a.kind, detail: shownPath(a.path) };
    case "fetch":
      return { kind: "tool", detail: truncate(a.url ?? a.tool, 2000) };
    default:
      return { kind: "tool", detail: a.tool };
  }
}

/** The decision a CLI gets: Claude Code's permission-prompt answer. */
export type NativeAnswer = { behavior: "allow"; updatedInput?: unknown } | { behavior: "deny"; message: string };
/** The same decision as the tool's, for a caller that asks outside the MCP tool. */
export type NativeDecider = (ctx: import("@piomio/shared").ToolCallContext, tool: string, input: Record<string, unknown>, toolUseId?: string) => Promise<NativeAnswer>;

export function registerNativePermission(d: NativePermissionDeps): NativeDecider {
  /** Folders a yes opened for reading, by session: the rest of a repository is read without asking again. */
  const opened = new Map<string, Set<string>>();
  /** Sessions told to write their plan out in the reply: their CLI could not save it for the person to see. */
  const planInReply = new Set<string>();
  const open = (sessionId: string, a: NativeAction) => {
    // The folder where the file really is: a link never opens more (the whole home) than the read did.
    const dir = a.kind === "read" ? grantFolder(realOr(a.path), realOr(homedir())) : undefined;
    if (dir) opened.set(sessionId, (opened.get(sessionId) ?? new Set()).add(dir));
  };
  const handle = async (raw: unknown, ctx: import("@piomio/shared").ToolCallContext): Promise<ToolResult> => {
    const i = (raw ?? {}) as { tool_name?: unknown; input?: unknown; tool_use_id?: unknown };
    const tool = String(i.tool_name ?? "");
    const given = i.input && typeof i.input === "object" ? (i.input as Record<string, unknown>) : {};
    // Codex runs every command as `zsh -lc '<script>'`: the person's rules, the card and the reviewer see the script.
    const input = tool === "codex.command" && typeof given.command === "string" ? { ...given, command: shownCommand(given.command) } : given;
    // Claude Code's questions and plans are for the person, not a permission to decide: they answer in the chat.
    if (tool === "AskUserQuestion" || tool === "ExitPlanMode") {
      const wait = Math.max(WAIT_MS, d.settings.get().approvalInlineWaitSec * 1000);
      const ask = d.askPerson && !ctx.background ? (text: string, options: string[]) => d.askPerson!(ctx, text, options, wait) : undefined;
      const where: AskWhere = { ...(ask ? { ask } : {}), task: !!ctx.taskId };
      const words = { several: t("native.ask.several"), approve: t("native.plan.approve"), decline: t("native.plan.decline"), plan: t("native.plan.ask") };
      const plan = () => {
        const written = typeof i.tool_use_id === "string" ? (d.callInput?.(ctx, i.tool_use_id) as { plan?: unknown } | undefined)?.plan : undefined;
        // Told once; the next call asks the person about the plan in the reply.
        const inReply = planInReply.delete(ctx.sessionId);
        if (ask && !ctx.taskId && !inReply && !planOf(input, written)) planInReply.add(ctx.sessionId);
        return askPlan(input, where, words, { written, inReply });
      };
      const said = tool === "AskUserQuestion" ? await askQuestions(input, where, words) : await plan();
      if (said) {
        d.audit.append(`agent:${ctx.agentId}`, "native.question", tool, { sessionId: ctx.sessionId, answered: said.behavior === "allow", input: d.redactor.value(input) });
        return answer(said);
      }
    }
    // Claude's networked sandbox asks about Bash even when it stays inside the workspace. With egress available,
    // such a command may publish: give it the same review as Codex's `untrusted` command approvals. The CLI's
    // no-network front desk retains its existing handling.
    const action = classify(tool, input, ctx.workspace, !!ctx.taskId);
    const { denyRead } = confinement(d.dataDir, ctx.workspace);
    const readRoots = [...(opened.get(ctx.sessionId) ?? [])];
    const owned = d.ownedFolders?.(ctx) ?? [];
    // Its project folders on the hub's computer are its own too (agent-folders.ts); a paired computer's policy decides there.
    const machine = ctx.machineId ?? "local";
    // A session of the agent's own goal work runs as that goal allows (goals/engine.ts sessionAgent): read-only work
    // has its folders for reading only.
    const own = d.agents.get(ctx.agentId);
    const goalTask = own && ctx.taskId && d.sessionAgent ? d.store.getTask(ctx.taskId) : undefined;
    const agent = own && goalTask?.goalId ? d.sessionAgent!(own, goalTask) : own;
    const folders = machine === "local" ? localFolders(foldersOn(agent?.folders, machine, d.here?.() ?? "local"), { dataDir: d.dataDir }) : { read: [], write: [] };
    let decided = decideNative(action, { workspace: ctx.workspace, roots: [...d.roots(), ...folders.write], readRoots: [...readRoots, ...folders.read], readOnly: folders.read, owned, denied: denyRead });
    // The hub's own refusal stands: its rules already leave the agent's own folders open, so ownership never lifts it.
    if (decided.decision !== "deny" && (await d.ownedFiles?.(autoAction(action, input, decided.reason), ctx))) {
      // Ask mode still asks for a write outside this session; ordinary auto work needs no model vote.
      decided = { decision: d.settings.get().approvalMode === "ask" && decided.decision !== "allow" ? "ask" : "allow", reason: "ordinary file work in the agent's own dialogs and tasks" };
    }
    // The CLI's own fetch after outside content: its address may carry data out (policy/egress.ts).
    const urls = action.kind === "fetch" && action.url ? [action.url] : [];
    if (urls.length && d.egress) {
      if (!ctx.tainted) d.egress.opened(ctx.sessionId, urls);
      else if (decided.decision === "allow") {
        const risk = d.egress.check(ctx.sessionId, urls, () => d.given?.(ctx) ?? { texts: [], knownHost: (h) => d.rules.isKnownTarget(h) });
        if (risk) decided = { decision: "ask", reason: risk.why };
      }
      // Only the address: the CLI's prompt about the page names its site, which is not the agent writing it out.
      d.egress.wrote(ctx.sessionId, { url: urls[0] });
    }
    /** The fetch goes out: opening its address again tells nobody anything new. */
    const out = () => {
      if (urls.length) d.egress?.passed(ctx.sessionId, urls);
      return answer({ behavior: "allow", updatedInput: input });
    };

    // The person's own rules: "deny" always wins; "always allow" (from an approval card) answers for them.
    // A rule for a program ("git push *") covers that program alone, never a script that starts with it; it is
    // matched with a space after the command, so the program without arguments is covered too.
    const command = typeof input.command === "string" ? input.command : "";
    const spaced = { ...input, command: `${command.trim()} ` };
    const rules = d.rules.list().filter((r) => {
      if (!r.conditions.some((c) => c.field === "command" && c.op === "glob")) return ruleMatches(r, tool, ctx.agentId, input);
      return simpleCommand(command) && ruleMatches(r, tool, ctx.agentId, spaced);
    });
    if (rules.some((r) => r.decision === "deny")) decided = { decision: "deny", reason: "denied by the person's rule" };
    // Nothing limits this agent (UNRESTRICTED_PROFILE): what the person's own rules do not forbid goes ahead, the
    // hub's own refusals too.
    else if (agent?.policyProfile === UNRESTRICTED_PROFILE) decided = { decision: "allow", reason: decided.decision === "allow" ? decided.reason : "unrestricted agent" };
    else if (decided.decision === "ask" && rules.some((r) => r.decision === "allow")) {
      decided = { decision: "allow", reason: "allowed by the person's rule" };
      open(ctx.sessionId, action);
    }
    const safe = d.redactor.value(input);
    // The person allowed this very call after auto mode had stopped it.
    const key = actionKey(classify(tool, safe as Record<string, unknown>, ctx.workspace, !!ctx.taskId), safe);
    const same = (stored: unknown) => !!stored && typeof stored === "object" && actionKey(classify(tool, stored as Record<string, unknown>, ctx.workspace, !!ctx.taskId), stored) === key;
    if (decided.decision === "ask" && d.approvals.takeAllowance(ctx.sessionId, tool, same)) decided = { decision: "allow", reason: "the person allowed it after auto mode stopped it" };
    // Background work of an agent that may only suggest has nobody to ask.
    if (decided.decision === "ask" && ctx.background && (agent?.initiative ?? 0) < 2) decided = { decision: "deny", reason: "background work cannot ask the person" };

    // Auto mode decides instead of a card; what it hands over still gets one.
    if (decided.decision === "ask" && d.auto && d.settings.get().approvalMode !== "ask") {
      const ref = d.store.getSession(ctx.sessionId)?.brainRef;
      const where = { sessionId: ctx.sessionId, conversationId: ctx.conversationId, taskId: ctx.taskId, agentId: ctx.agentId, workspace: ctx.workspace, machineId: ctx.machineId, machine: d.machineName?.(ctx.machineId ?? "local") ?? ctx.machineId ?? "local", ...(ref ? { brain: parseBrainRef(ref).brainId } : {}) };
      const verdict = await d.auto.decide(autoAction(action, safe, decided.reason), where);
      if (verdict.decision === "allow") {
        decided = { decision: "allow", reason: `auto mode: allowed at stage ${verdict.stage}` };
        open(ctx.sessionId, action);
      } else if (verdict.decision === "block") {
        d.audit.append(`agent:${ctx.agentId}`, "native.decision", tool, { sessionId: ctx.sessionId, decision: "deny", reason: `auto mode: ${verdict.rule}`, input: safe });
        d.approvals.block({ sessionId: ctx.sessionId, conversationId: ctx.conversationId, taskId: ctx.taskId, agentId: ctx.agentId, tool, input: safe, summary: summary(action), ask: cardAsk(action, ctx.taskId), effect: "external", tainted: ctx.tainted, auto: { rule: verdict.rule, reason: verdict.reason } });
        return answer({ behavior: "deny", message: `Auto mode stopped this: [${verdict.rule}] ${verdict.reason} Find another way that fits what the person asked, or ask them in your reply.` });
      }
    }
    d.audit.append(`agent:${ctx.agentId}`, "native.decision", tool, { sessionId: ctx.sessionId, decision: decided.decision, reason: decided.reason, input: safe });

    if (decided.decision === "allow") return out();
    if (decided.decision === "deny") {
      return answer({ behavior: "deny", message: `Not allowed: ${decided.reason}. Work inside your own folder (${ctx.workspace}), or use the hub's tools for the web.` });
    }

    const text = summary(action);
    const approval = d.approvals.create({
      sessionId: ctx.sessionId,
      conversationId: ctx.conversationId,
      taskId: ctx.taskId,
      agentId: ctx.agentId,
      tool,
      input: safe,
      summary: text,
      ask: cardAsk(action, ctx.taskId),
      effect: "external",
      tainted: ctx.tainted,
    });
    if (ctx.taskId) d.store.updateTask(ctx.taskId, { status: "waiting_approval" });
    const outcome = await d.approvals.wait(approval.id, Math.max(WAIT_MS, d.settings.get().approvalInlineWaitSec * 1000));
    if (ctx.taskId) d.store.updateTask(ctx.taskId, { status: "running" });
    if (outcome === "approved") {
      open(ctx.sessionId, action);
      d.auto?.personSaidYes(ctx.sessionId);
      return out();
    }
    if (outcome === "timeout") {
      // Nothing runs it later: the brain's turn has moved on.
      try {
        d.approvals.resolve(approval.id, "deny", { via: "timeout" });
      } catch {
        /* already answered */
      }
      return answer({ behavior: "deny", message: `The person did not answer in time: ${text}. Ask them in your reply and try again when they say yes.` });
    }
    return answer({ behavior: "deny", message: `The person declined: ${text}.` });
  };
  d.registry.register(
    {
      name: NATIVE_PERMISSION_TOOL,
      owner: "core",
      description: "Internal: your CLI asks here before its own tools reach beyond your folder. Never call it yourself.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: { tool_name: { type: "string" }, input: { type: "object" }, tool_use_id: { type: "string" } },
        required: ["tool_name"],
      },
    },
    handle,
  );
  return async (ctx, tool, input, toolUseId) => {
    const r = await handle({ tool_name: tool, input, ...(toolUseId ? { tool_use_id: toolUseId } : {}) }, ctx);
    const first = r.content[0];
    const text = first && first.type === "text" ? first.text : "";
    try {
      return JSON.parse(text) as NativeAnswer;
    } catch {
      return { behavior: "deny", message: text || "No decision" };
    }
  };
}
