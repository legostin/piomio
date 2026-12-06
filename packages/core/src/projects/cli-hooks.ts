// What an interactive Claude Code's or Codex's hooks tell the hub (POST /api/cli-hook from piomio-hook,
// mcp-bridge/src/hook.ts), authenticated by its session's token like its MCP calls. The hub decides each tool before it
// runs (Claude Code's PreToolUse, Codex's PermissionRequest: the same decision as the headless CLI's permission prompt
// or approval request, native-permission.ts), follows the task's state (a turn started, waits for the person, ended),
// and builds the task's chat from the transcript lines each hook ships (Claude Code's transcript, Codex's rollout).

import { parseClaudeTranscriptLine, type TranscriptEntry } from "@piomio/brains-cli/claude-interactive";
import { CodexTranscript, codexPermission } from "@piomio/brains-cli/codex-interactive";
import type { MessagePart, ToolCallContext } from "@piomio/shared";
import { newId, parseBrainRef } from "@piomio/shared";
import type { SessionRow, Store } from "../store.ts";
import type { SpendEntry } from "../spend.ts";
import type { NativeAnswer } from "../tools/native-permission.ts";
import { LocalizedError, t } from "../i18n.ts";

export interface CliHookDeps {
  store: Store;
  context(s: SessionRow, callId: string): ToolCallContext;
  decide(ctx: ToolCallContext, tool: string, input: Record<string, unknown>, toolUseId?: string): Promise<NativeAnswer>;
  setCliSession(terminalId: string, cliSession: string): void;
  /** The CLI ended its turn and waits: the person hears it (`said`: its last words), no agent takes a turn for it. */
  turnEnded(taskId: string, question: string, said: string): Promise<unknown>;
  spend(e: SpendEntry): void;
}

/** A user line of the transcript that repeats what the hub typed into the terminal this recently is already in the chat. */
const ECHO_MS = 120_000;
const same = (a: string) => a.replace(/\r\n?/g, "\n").trim();
/** Transcript lines one hook call may carry (the rest come with the next). */
const MAX_LINES = 2000;

const preToolUse = (decision: "allow" | "deny", reason?: string) => ({
  hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision, ...(reason ? { permissionDecisionReason: reason } : {}) },
});

const permissionRequest = (behavior: "allow" | "deny", message?: string) => ({
  hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior, ...(message ? { message } : {}) } },
});

export class CliHooks {
  private readonly d: CliHookDeps;
  /** Transcript lines already in the chat, and API responses already counted (per session; bounded). */
  private seen = new Map<string, Set<string>>();
  /** The assistant message a session's turn is writing into. */
  private open = new Map<string, string>();
  /** Last words Stop put in the chat before their transcript line was written: that line, when it comes, is not added again. */
  private late = new Map<string, string>();
  /** Sessions whose CLI has spoken (any hook) since the hub started. */
  private heardFrom = new Set<string>();
  /** What the hub typed into a task's terminal (the first prompt, the chat's words), by task: their echoes are skipped. */
  private sent = new Map<string, Array<{ text: string; at: number }>>();
  /** A Codex session's rollout reader (it keeps the model its turns run on). */
  private rollouts = new Map<string, CodexTranscript>();

  constructor(d: CliHookDeps) {
    this.d = d;
  }

  private seenOf(sessionId: string): Set<string> {
    let s = this.seen.get(sessionId);
    if (!s) this.seen.set(sessionId, (s = new Set()));
    if (s.size > 20_000) s.clear();
    return s;
  }

  /** The hub typed this into the task's CLI (runner.ts): its echo in the transcript is not a new message. */
  typed(taskId: string, text: string): void {
    const now = Date.now();
    const list = (this.sent.get(taskId) ?? []).filter((x) => now - x.at < ECHO_MS);
    list.push({ text: same(text), at: now });
    this.sent.set(taskId, list.slice(-50));
  }

  /** Whether the CLI of this session has called any hook yet: one that has not may be stuck on a question on its screen. */
  heard(sessionId: string): boolean {
    return this.heardFrom.has(sessionId);
  }

  /** A CLI starts again for this session (a new terminal, a resumed one): it has said nothing yet. */
  starting(sessionId: string): void {
    this.heardFrom.delete(sessionId);
  }

  private echo(taskId: string | undefined, text: string): boolean {
    const list = taskId ? this.sent.get(taskId) : undefined;
    if (!list) return false;
    const now = Date.now();
    const i = list.findIndex((x) => now - x.at < ECHO_MS && x.text === same(text));
    if (i < 0) return false;
    list.splice(i, 1);
    return true;
  }

  /** `token`: the session's bearer token. Returns what the hook prints (PreToolUse's decision), or {}. */
  async handle(token: string | undefined, body: { event?: unknown; input?: unknown; transcript?: unknown }): Promise<unknown> {
    const session = token ? this.d.store.sessionByToken(token) : undefined;
    if (!session) throw new LocalizedError("auth.required", undefined, 401);
    this.heardFrom.add(session.id);
    const event = String(body.event ?? "");
    const input = body.input && typeof body.input === "object" ? (body.input as Record<string, unknown>) : {};
    const lines = Array.isArray(body.transcript) ? body.transcript.filter((l): l is string => typeof l === "string").slice(0, MAX_LINES) : [];
    const task = session.taskId ? this.d.store.getTask(session.taskId) : undefined;
    const codex = parseBrainRef(session.brainRef).brainId === "codex";
    this.transcript(session, lines.flatMap(codex ? this.rollout(session.id) : parseClaudeTranscriptLine));

    switch (event) {
      case "SessionStart":
        if (task?.terminalId && typeof input.session_id === "string") this.d.setCliSession(task.terminalId, input.session_id);
        return {};
      case "UserPromptSubmit":
        // A new turn: what the last one wrote is finished (it may have come with a hook after Stop).
        this.close(session.id);
        this.late.delete(session.id);
        if (task && (task.status === "waiting_input" || task.question)) this.d.store.updateTask(task.id, { status: "running", question: undefined });
        return {};
      case "PreToolUse": {
        // Codex's sandbox and approvals gate its tools (PermissionRequest).
        if (codex) return {};
        const tool = String(input.tool_name ?? "");
        // The hub's own tools: the hub gates them itself, as the headless CLI's allowed list says.
        if (tool.startsWith("mcp__piomio__")) return preToolUse("allow");
        const toolInput = input.tool_input && typeof input.tool_input === "object" ? (input.tool_input as Record<string, unknown>) : {};
        const id = typeof input.tool_use_id === "string" ? input.tool_use_id : undefined;
        const ctx = this.d.context(session, id ?? newId("call_"));
        const a = await this.d.decide(ctx, tool, toolInput, id);
        return a.behavior === "allow" ? preToolUse("allow") : preToolUse("deny", a.message);
      }
      case "PermissionRequest": {
        // What Codex would ask the person (its sandbox did not let it through), decided as headless Codex's approval
        // requests are. Claude Code asks in PreToolUse.
        if (!codex) return {};
        const toolInput = input.tool_input && typeof input.tool_input === "object" ? (input.tool_input as Record<string, unknown>) : {};
        const asked = codexPermission(String(input.tool_name ?? ""), toolInput, typeof input.cwd === "string" ? input.cwd : undefined);
        if (asked === "hub") return permissionRequest("allow");
        const a = await this.d.decide(this.d.context(session, newId("call_")), asked.tool, asked.input);
        return a.behavior === "allow" ? permissionRequest("allow") : permissionRequest("deny", a.message || "The person did not allow it.");
      }
      case "Interrupt":
        // Codex's turn was stopped (Esc): it waits for the next words, with nothing new to tell the person.
        this.close(session.id);
        if (task && task.status === "running") this.d.store.updateTask(task.id, { status: "waiting_input", question: t("project.turnEnded") });
        return {};
      case "Notification": {
        const message = typeof input.message === "string" ? input.message.trim() : "";
        if (task && message) this.d.store.updateTask(task.id, { status: "waiting_input", question: message.slice(0, 2000) });
        return {};
      }
      case "Stop": {
        const open = this.open.get(session.id);
        let said = (open ? this.d.store.getMessage(open)?.parts : undefined)?.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("").trim() ?? "";
        // Claude Code runs Stop before it writes the turn's final line to the transcript; the hook's input carries it.
        const last = typeof input.last_assistant_message === "string" ? same(input.last_assistant_message) : "";
        if (last && !same(said).endsWith(last)) {
          this.append(session, { type: "text", text: last });
          this.late.set(session.id, last);
          said = last;
        }
        this.close(session.id);
        if (task && task.status === "running") {
          const question = t("project.turnEnded");
          this.d.store.updateTask(task.id, { status: "waiting_input", question });
          await this.d.turnEnded(task.id, question, said.slice(0, 1000));
        }
        return {};
      }
      case "SessionEnd":
        this.close(session.id);
        return {};
      default:
        return {};
    }
  }

  private rollout(sessionId: string): (line: string) => TranscriptEntry[] {
    let r = this.rollouts.get(sessionId);
    if (!r) {
      if (this.rollouts.size > 500) this.rollouts.clear();
      this.rollouts.set(sessionId, (r = new CodexTranscript()));
    }
    const reader = r;
    return (line) => reader.parse(line);
  }

  private close(sessionId: string): void {
    const id = this.open.get(sessionId);
    this.open.delete(sessionId);
    if (id) this.d.store.updateMessage(id, { status: "complete" });
  }

  /** New transcript entries into the task's chat (each once), and each API response's usage into the spend once. */
  private transcript(s: SessionRow, entries: TranscriptEntry[]): void {
    if (!entries.length) return;
    const seen = this.seenOf(s.id);
    for (const e of entries) {
      const key = `${e.uuid}:${e.kind}:${"id" in e ? e.id : ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (e.kind === "assistant" && e.usage) {
        const response = `spend:${e.messageId ?? e.uuid}`;
        if (!seen.has(response)) {
          seen.add(response);
          this.d.spend({
            agentId: s.agentId,
            brainRef: s.brainRef,
            conversationId: s.conversationId,
            ...(s.taskId ? { taskId: s.taskId } : {}),
            sessionId: s.id,
            ...(e.model ? { model: e.model } : {}),
            inputTokens: e.usage.input + e.usage.cacheRead + e.usage.cacheWrite,
            outputTokens: e.usage.output,
            cacheReadTokens: e.usage.cacheRead,
            cacheWriteTokens: e.usage.cacheWrite,
          });
        }
      }
      if (e.kind === "user") {
        this.close(s.id);
        // What the hub typed into the terminal is already in the chat.
        if (this.echo(s.taskId, e.text)) continue;
        this.d.store.addMessage({ conversationId: s.conversationId, role: "user", parts: [{ type: "text", text: e.text }], status: "complete", ...(s.taskId ? { taskId: s.taskId } : {}) });
        continue;
      }
      if (e.kind === "assistant" && e.text.trim() && this.late.get(s.id) === same(e.text)) {
        this.late.delete(s.id);
        continue;
      }
      const part: MessagePart | undefined =
        e.kind === "assistant"
          ? e.text.trim()
            ? { type: "text", text: e.text }
            : undefined
          : e.kind === "tool"
            ? { type: "tool_call", id: e.id, name: e.name, input: e.input }
            : { type: "tool_result", id: e.id, output: e.text.slice(0, 20_000), ...(e.isError ? { isError: true } : {}) };
      if (part) this.append(s, part);
    }
  }

  /** One assistant message per turn: its text and tool steps in order, as the headless chat shows them. */
  private append(s: SessionRow, part: MessagePart): void {
    const id = this.open.get(s.id);
    const cur = id ? this.d.store.getMessage(id) : undefined;
    if (cur) {
      this.d.store.updateMessage(cur.id, { parts: [...cur.parts, part] });
      return;
    }
    const m = this.d.store.addMessage({ conversationId: s.conversationId, role: "assistant", agentId: s.agentId, parts: [part], status: "streaming", ...(s.taskId ? { taskId: s.taskId } : {}) });
    this.open.set(s.id, m.id);
  }
}
