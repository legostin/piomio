// Codex through `codex app-server` (JSON-RPC over stdio): thread/start or thread/resume, then a turn/start per turn;
// turn/steer adds the user's input to the turn in progress, which takes it at its next step. The process may stay up
// between turns with the thread open in it, which spares the next turn Codex's start-up (see CodexSession).

import type { BrainEvent, BrainTurn } from "@piomio/shared";
import { brainImageEvents } from "@piomio/shared";
import { EventQueue, runLines, type RunningProcess } from "./proc.ts";
import type { HubAnswer } from "./hub-permission.ts";
import { codexToolName } from "./connections.ts";

/** Codex's v2 notifications as BrainEvents. Pure: easy to test with recorded frames. */
export class CodexAppParser {
  limit?: { resetAt?: string; detail: string };
  failed?: string;
  auth = false;
  /** The thread no longer fits the model's context: it goes on as a fresh thread from the hub's recap. */
  full = false;
  completed = false;
  private streamed = new Set<string>();
  private images = new Set<string>();
  // The turn's tokens, summed over its model calls. Codex's inputTokens holds the cached part too.
  private input = 0;
  private cacheRead = 0;
  private cacheWrite = 0;
  private output = 0;
  /** The thread's running total at the last call counted: Codex may send the same usage again. */
  private seenTotal?: number;
  turnId?: string;

  push(method: string, p: any): BrainEvent[] {
    const out: BrainEvent[] = [];
    if (!p || typeof p !== "object") return out;
    switch (method) {
      case "item/agentMessage/delta":
        if (p.delta) {
          this.streamed.add(p.itemId);
          out.push({ type: "text", delta: String(p.delta) });
        }
        break;
      case "item/started": {
        const it = p.item ?? {};
        if (it.type === "mcpToolCall" || it.type === "dynamicToolCall") out.push({ type: "tool_call", id: it.id, name: codexToolName(it.server, it.tool), input: it.arguments ?? {} });
        if (it.type === "commandExecution") out.push({ type: "tool_call", id: it.id, name: "shell", input: { command: it.command } });
        if (it.type === "webSearch") out.push({ type: "tool_call", id: it.id, name: "WebSearch", input: { query: it.query ?? it.action?.query ?? "" } });
        if (it.type === "fileChange") out.push({ type: "tool_call", id: it.id, name: "apply_patch", input: { files: (it.changes ?? []).map((c: any) => c.path) } });
        break;
      }
      case "item/completed": {
        const it = p.item ?? {};
        if (it.type === "imageGeneration" && it.status === "completed" && typeof it.id === "string" && !this.images.has(it.id)) {
          this.images.add(it.id);
          if (typeof it.result === "string" && it.result) out.push(...brainImageEvents(it.id, it.result));
          else out.push({ type: "warning", message: `Codex generated an image but returned no inline data${it.savedPath ? " (savedPath is present)" : ""}; it was not shown. Save it in the task's workspace and use show_images.` });
        }
        if (it.type === "agentMessage") {
          if (!this.streamed.has(it.id) && it.text) out.push({ type: "text", delta: String(it.text) });
          out.push({ type: "text", delta: "\n" });
        }
        if (it.type === "mcpToolCall") {
          const text = it.result?.content ? it.result.content.map((c: any) => (c?.type === "text" ? c.text : `[${c?.type}]`)).join("\n") : (it.error?.message ?? "");
          out.push({ type: "tool_result", id: it.id, output: String(text), isError: it.status === "failed" || !!it.error });
        }
        if (it.type === "dynamicToolCall") {
          const text = (it.contentItems ?? []).map((c: any) => (c?.type === "inputText" || c?.type === "text" ? c.text : `[${c?.type}]`)).join("\n");
          out.push({ type: "tool_result", id: it.id, output: text, isError: it.success === false });
        }
        if (it.type === "commandExecution") out.push({ type: "tool_result", id: it.id, output: String(it.aggregatedOutput ?? ""), isError: typeof it.exitCode === "number" && it.exitCode !== 0 });
        if (it.type === "fileChange") out.push({ type: "tool_result", id: it.id, output: (it.changes ?? []).map((c: any) => `${c.kind?.type ?? c.kind} ${c.path}`).join("\n") });
        break;
      }
      case "thread/tokenUsage/updated": {
        const last = p.tokenUsage?.last;
        const total = p.tokenUsage?.total?.totalTokens;
        if (last && !(typeof total === "number" && total === this.seenTotal)) {
          if (typeof total === "number") this.seenTotal = total;
          this.input += last.inputTokens ?? 0;
          this.cacheRead += last.cachedInputTokens ?? 0;
          this.cacheWrite += last.cacheWriteInputTokens ?? 0;
          this.output += last.outputTokens ?? 0;
        }
        break;
      }
      case "error":
        if (!p.willRetry) this.fail(p.error);
        break;
      case "turn/completed": {
        if (this.turnId && p.turn?.id && p.turn.id !== this.turnId) break;
        this.completed = true;
        if (p.turn?.status === "failed") this.fail(p.turn.error);
        out.push({ type: "usage", inputTokens: this.input, outputTokens: this.output, cacheReadTokens: this.cacheRead, cacheWriteTokens: this.cacheWrite });
        break;
      }
    }
    return out;
  }

  private fail(err: any): void {
    const message = String(err?.message ?? "codex error");
    const info = err?.codexErrorInfo;
    const kind = typeof info === "string" ? info : info && typeof info === "object" ? Object.keys(info)[0] : "";
    if (kind === "usageLimitExceeded" || kind === "rateLimitExceeded" || /usage limit|rate limit|quota|limit reached/i.test(message)) {
      this.limit = { detail: message, resetAt: parseCodexReset(message) };
    } else {
      if (kind === "unauthorized") this.auth = true;
      if (kind === "contextWindowExceeded" || /context window|context length|maximum context/i.test(message)) this.full = true;
      this.failed ??= message;
    }
  }
}

/** A model as `model/list` describes it. */
export interface CodexModel {
  id: string;
  name: string;
  isDefault: boolean;
  efforts: string[];
  defaultEffort?: string;
  /** Codex's own words for it ("Frontier intelligence…", "Older fast and efficient model."). */
  description?: string;
  /** Codex points it to a newer model. */
  upgrade?: boolean;
  /** It takes images. */
  images?: boolean;
}

/** The models this Codex offers (app-server `model/list`), or undefined when it cannot say (old Codex, not signed in). */
export async function listCodexModels(command: string, env: Record<string, string>, cwd?: string, timeoutMs = 15_000): Promise<CodexModel[] | undefined> {
  const proc = runLines(command, ["app-server"], { cwd, env, keepInput: true });
  const write = (o: unknown) => proc.write(`${JSON.stringify(o)}\n`);
  const timer = setTimeout(() => proc.child.kill("SIGKILL"), timeoutMs);
  try {
    write({ id: 1, method: "initialize", params: { clientInfo: { name: "piomio", title: "Piomio", version: "1" }, capabilities: null } });
    write({ method: "initialized" });
    write({ id: 2, method: "model/list", params: {} });
    for await (const line of proc.lines) {
      if (!line.trim().startsWith("{")) continue;
      let m: any;
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      if (m.id !== 2) continue;
      const data: any[] = Array.isArray(m.result?.data) ? m.result.data : [];
      const models = data
        .filter((x) => x && typeof x.id === "string" && !x.hidden)
        .map((x) => ({
          id: String(x.model ?? x.id),
          name: String(x.displayName || x.id),
          isDefault: !!x.isDefault,
          efforts: (x.supportedReasoningEfforts ?? []).map((e: any) => String(e?.reasoningEffort ?? e)).filter(Boolean),
          ...(x.defaultReasoningEffort ? { defaultEffort: String(x.defaultReasoningEffort) } : {}),
          ...(typeof x.description === "string" && x.description ? { description: x.description } : {}),
          ...(x.upgrade ? { upgrade: true } : {}),
          ...(Array.isArray(x.inputModalities) && x.inputModalities.includes("image") ? { images: true } : {}),
        }));
      return models.length ? models : undefined;
    }
    return undefined;
  } finally {
    clearTimeout(timer);
    proc.endInput();
    if (proc.child.exitCode === null) proc.child.kill("SIGTERM");
  }
}

/** "... try again in 2 hours 5 minutes" / "in 37 minutes" → ISO time. */
export function parseCodexReset(text: string, now = Date.now()): string | undefined {
  const re = /\bin\s+(?:(\d+)\s*(?:days?|d)\b)?\s*(?:(\d+)\s*(?:hours?|h)\b)?\s*(?:(\d+)\s*(?:minutes?|mins?|m)\b)?/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) && !m[1] && !m[2] && !m[3]) if (m[0].length === 0) re.lastIndex++;
  if (!m) return undefined;
  const ms = ((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3] ?? 0)) * 60_000;
  return new Date(now + ms).toISOString();
}

export interface AppServerSetup {
  command: string;
  /** `-c key=value` overrides, as for `codex exec`. */
  config: string[];
  cwd: string;
  env: Record<string, string>;
  model?: string;
  /** Reasoning effort for the turn (and the thread from then on). */
  effort?: string;
  sandbox: string;
  threadId?: string;
  /** Ask the hub about what the sandbox would not let through; without it every approval is declined. */
  ask?: (tool: string, input: Record<string, unknown>) => Promise<HubAnswer>;
  /** Ask the hub before a tool of one of the person's own MCP servers changes something; without it that is declined. */
  askConnection?: (tool: string, input: Record<string, unknown>) => Promise<HubAnswer>;
  approvalPolicy?: "never" | "on-request";
  /** Thread settings in place of `sandbox`: a permission profile chosen by `-c default_permissions` (codex.ts). */
  profile?: boolean;
  /** A bare thread: kept nowhere, the hub's instructions in place of AGENTS.md (BrainSessionOptions.bare). */
  bare?: { instructions: string };
  /**
   * MCP servers a turn cannot go without (the hub's own): the turn starts once they are up. Codex starts a turn whether
   * its servers came up or not, and a turn without the hub's tools runs blind: the model reports them "missing".
   */
  needs?: string[];
}

type Pending = { resolve: (v: any) => void; reject: (e: any) => void };

/**
 * The answer to one of Codex's approval requests, asking `ask` (the hub) what it is about. Codex's answers have no
 * room for why not: `denied` gets the hub's reason, for the turn to hear it otherwise.
 */
export async function approvalAnswer(
  method: string,
  params: Record<string, any>,
  ask?: (tool: string, input: Record<string, unknown>) => Promise<HubAnswer>,
  denied?: (why: string) => void,
  connection?: { ask?: (tool: string, input: Record<string, unknown>) => Promise<HubAnswer>; call?: (server: string) => { tool?: string; input?: unknown } | undefined },
): Promise<unknown> {
  const via = async (asker: typeof ask, tool: string, input: Record<string, unknown>): Promise<boolean> => {
    if (!asker) return false;
    const a = await asker(tool, input);
    if (!a.allow && a.message) denied?.(a.message);
    return a.allow;
  };
  const hub = (tool: string, input: Record<string, unknown>) => via(ask, tool, input);
  const command = Array.isArray(params.command) ? params.command.join(" ") : typeof params.command === "string" ? params.command : "";
  const net = params.networkApprovalContext && typeof params.networkApprovalContext === "object" ? { host: params.networkApprovalContext.host } : undefined;
  switch (method) {
    case "item/commandExecution/requestApproval": {
      const yes = await hub("codex.command", { command, cwd: params.cwd, reason: params.reason, ...(net ? { network: net } : {}) });
      return { decision: yes ? "accept" : "decline" };
    }
    case "item/fileChange/requestApproval": {
      const yes = await hub("codex.fileChange", { grantRoot: params.grantRoot, reason: params.reason });
      return { decision: yes ? "accept" : "decline" };
    }
    case "item/permissions/requestApproval": {
      const wanted = (params.permissions ?? {}) as { network?: unknown; fileSystem?: unknown };
      const yes = await hub("codex.permissions", { reason: params.reason, permissions: wanted });
      return { permissions: yes ? { ...(wanted.network ? { network: wanted.network } : {}), ...(wanted.fileSystem ? { fileSystem: wanted.fileSystem } : {}) } : {}, scope: "turn" };
    }
    case "execCommandApproval": {
      const yes = await hub("codex.command", { command, cwd: params.cwd, reason: params.reason });
      return { decision: yes ? "approved" : { denied: { rejection: "The person did not allow it." } } };
    }
    case "applyPatchApproval": {
      const yes = await hub("codex.fileChange", { grantRoot: params.grantRoot, reason: params.reason });
      return { decision: yes ? "approved" : { denied: { rejection: "The person did not allow it." } } };
    }
    // A tool of one of the person's own MCP servers wants to change something (default_tools_approval_mode="writes",
    // codex-isolation.ts). Codex asks in MCP's elicitation form; any other elicitation has nobody here to fill it in.
    case "mcpServer/elicitation/request": {
      const meta = params._meta && typeof params._meta === "object" ? params._meta : {};
      if (meta.codex_approval_kind !== "mcp_tool_call" || typeof params.serverName !== "string") return { action: "decline", content: null, _meta: null };
      const call = connection?.call?.(params.serverName);
      const input = meta.tool_params ?? call?.input;
      const yes = await via(connection?.ask, codexToolName(params.serverName, call?.tool ?? meta.tool_name), input && typeof input === "object" ? input : {});
      return { action: yes ? "accept" : "decline", content: yes ? {} : null, _meta: null };
    }
    default:
      return { decision: "decline" };
  }
}

/** This Codex has no app-server at all (an old one): the caller uses `codex exec`. */
export class AppServerUnsupported extends Error {}

/**
 * The app-server did not start this time (it exited or said nothing): a passing failure, not an old Codex. The caller
 * starts it again or reports it; it never drops to `codex exec`, whose commands have no network.
 */
export class AppServerStartFailed extends Error {}

/**
 * The hub's tools did not come up in this Codex (its bridge to the hub failed or timed out): nothing reached the model.
 * Like any failure at start the caller starts Codex once more, and then says so instead of running a turn without them.
 */
export class HubToolsDidNotStart extends AppServerStartFailed {}

/** How long a Codex that says nothing about its MCP servers gets before it is asked (an older Codex never says). */
const SERVERS_QUIET_MS = 5_000;
/** The longest wait for the servers: longer than the start-up timeout the hub's server gets (codex.ts). */
const SERVERS_MAX_MS = 75_000;
const SERVER_SETTLED = new Set(["ready", "failed", "cancelled"]);

/** What clap says when the subcommand does not exist: the only sign of a Codex without an app-server. */
const NO_APP_SERVER = /unrecognized subcommand|unexpected argument '?app-server|invalid subcommand|no such (?:sub)?command/i;

/**
 * A `codex app-server` with one thread open in it, taking turns one at a time: `run()` yields BrainEvents until a turn
 * completes and `steer()` adds input while it runs. `threadId` is the thread to resume (or the one it started).
 */
export class CodexAppServer {
  threadId?: string;
  /** The turn in progress, or the last one. */
  parser = new CodexAppParser();
  private proc?: RunningProcess;
  /** The process is gone, or going: the next turn needs another. */
  private gone = false;
  private reading?: Promise<void>;
  private opening?: Promise<void>;
  /** The thread it was asked to resume was gone and it started another: the next turn brings the recap. */
  private lostThread = false;
  /** The model the open thread thinks with. */
  private threadModel?: string;
  private nextId = 0;
  private pending = new Map<number, Pending>();
  private events?: EventQueue<BrainEvent>;
  private started = false;
  private finished = true;
  private s: AppServerSetup;
  /** The latest call to each MCP server, by server (for its approval request). */
  private mcpCalls = new Map<string, { tool?: string; input?: unknown }>();
  /** How each MCP server's start went, by name, as Codex reports it. */
  private servers = new Map<string, { status: string; error?: string }>();
  private serversChanged?: () => void;

  constructor(s: AppServerSetup) {
    this.s = s;
    this.threadId = s.threadId;
  }

  /** The process is there (or starting) and can take a turn. */
  alive(): boolean {
    return !this.gone && (!this.proc || this.proc.child.exitCode === null);
  }

  /** How the next turn thinks. */
  think(how: { model?: string; effort?: string }): void {
    this.s = { ...this.s, ...how };
  }

  private request<T = any>(method: string, params: unknown): Promise<T> {
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      if (!this.proc?.write(`${JSON.stringify({ id, method, params })}\n`)) {
        this.pending.delete(id);
        reject(new Error("codex app-server is not running"));
      }
    });
  }

  private notify(method: string): void {
    this.proc?.write(`${JSON.stringify({ method })}\n`);
  }

  private onLine(line: string): void {
    if (!line.trim().startsWith("{")) return;
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (m.id !== undefined && !m.method) {
      const p = this.pending.get(m.id);
      this.pending.delete(m.id);
      if (m.error) p?.reject(Object.assign(new Error(String(m.error.message ?? "error")), { rpc: m.error }));
      else p?.resolve(m.result);
      return;
    }
    if (m.id !== undefined && m.method) {
      const approval = /requestApproval|Approval$/.test(m.method) || m.method === "mcpServer/elicitation/request";
      if (!approval) {
        this.proc?.write(`${JSON.stringify({ id: m.id, error: { code: -32601, message: "not supported by Piomio" } })}\n`);
        return;
      }
      // Confined, the hub decides (and may ask the person); otherwise approval_policy is "never" and this is a no.
      let why: string | undefined;
      void approvalAnswer(m.method, m.params ?? {}, this.s.ask, (w) => (why = w), { ask: this.s.askConnection, call: (server) => this.mcpCalls.get(server) }).then((result) => {
        this.proc?.write(`${JSON.stringify({ id: m.id, result })}\n`);
        // The reason joins the turn as the next thing the agent reads.
        if (why) void this.steer({ text: `[System] ${why}` });
      });
      return;
    }
    if (m.method === "mcpServer/startupStatus/updated" && typeof m.params?.name === "string") {
      this.servers.set(m.params.name, { status: String(m.params.status ?? ""), ...(m.params.error ? { error: String(m.params.error) } : {}) });
      this.serversChanged?.();
      return;
    }
    if (m.method === "thread/started" && m.params?.thread?.id) this.threadId = m.params.thread.id;
    // The call a server's approval request is about: Codex's request names the server, the started item the tool.
    if (m.method === "item/started" && m.params?.item?.type === "mcpToolCall" && typeof m.params.item.server === "string") {
      this.mcpCalls.set(m.params.item.server, { tool: m.params.item.tool, input: m.params.item.arguments });
    }
    // Between turns Codex's own notes (its MCP servers starting, rate limits) concern no turn.
    if (this.finished) return;
    for (const e of this.parser.push(m.method, m.params)) this.events?.push(e);
    if (m.method === "turn/completed" && this.parser.completed) this.finish();
  }

  private finish(): void {
    if (this.finished) return;
    this.finished = true;
    this.events?.end();
  }

  private input(turn: BrainTurn): unknown[] {
    const items: unknown[] = [{ type: "text", text: turn.text, text_elements: [] }];
    for (const a of turn.attachments ?? []) if (/\.(png|jpe?g|gif|webp)$/i.test(a)) items.push({ type: "localImage", path: a });
    return items;
  }

  /**
   * Starts the process and opens the thread, once; a turn before that is done waits for it. Rejects with
   * AppServerUnsupported when this Codex has no app-server (nothing has been sent to the model then).
   */
  open(): Promise<void> {
    return (this.opening ??= this.connect());
  }

  private async connect(): Promise<void> {
    const args = ["app-server"];
    for (const c of this.s.config) args.push("-c", c);
    const proc = runLines(this.s.command, args, { cwd: this.s.cwd, env: this.s.env, keepInput: true });
    this.proc = proc;
    this.reading = (async () => {
      for await (const line of proc.lines) this.onLine(line);
      this.gone = true;
      for (const p of this.pending.values()) p.reject(new Error("codex app-server exited"));
      this.pending.clear();
      this.finish();
    })();
    try {
      await this.request("initialize", { clientInfo: { name: "piomio", title: "Piomio", version: "1" }, capabilities: null });
    } catch {
      const exit = await Promise.race([proc.exited, new Promise<null>((r) => setTimeout(() => r(null), 2000))]);
      this.gone = true;
      proc.child.kill("SIGKILL");
      const said = proc.stderr().trim().split("\n").slice(-3).join("\n");
      if (exit && NO_APP_SERVER.test(said)) throw new AppServerUnsupported(said);
      throw new AppServerStartFailed(said || (exit ? "codex app-server exited at start" : "codex app-server did not answer"));
    }
    this.notify("initialized");
    // A `sandbox` here would win over the permission profile the config chose. The Fast tier stays off (codex.ts).
    const thread = {
      cwd: this.s.cwd,
      approvalPolicy: this.s.approvalPolicy ?? (this.s.ask ? "on-request" : "never"),
      ...(this.s.profile ? {} : { sandbox: this.s.sandbox }),
      ...(this.s.model ? { model: this.s.model } : {}),
      ...(this.s.bare ? { ephemeral: true, baseInstructions: this.s.bare.instructions } : {}),
      serviceTier: null,
    };
    let r: any;
    if (this.threadId) r = await this.request("thread/resume", { threadId: this.threadId, ...thread }).catch(() => undefined);
    // The thread to resume is gone: a fresh one, which starts from the hub's recap when it sent one.
    if (!r && this.threadId) this.lostThread = true;
    if (!r) r = await this.request("thread/start", thread);
    this.threadId = r?.thread?.id ?? this.threadId;
    // The profile closes what no agent may read; a Codex that ran without it would see the whole computer.
    if (this.s.profile && r?.sandbox?.type === "dangerFullAccess") throw new Error("Codex did not take the hub's permission profile: the turn was not started");
    // The model the thread answers with (its default when none was asked for).
    this.threadModel = typeof r?.model === "string" && r.model ? r.model : this.s.model;
    await this.serversUp();
  }

  /** Waits for the servers the turn needs; throws HubToolsDidNotStart when one failed or never came up. */
  private async serversUp(): Promise<void> {
    const needs = this.s.needs ?? [];
    if (!needs.length) return;
    const since = Date.now();
    await new Promise<void>((resolve) => {
      const check = () => {
        const waited = Date.now() - since;
        const settled = needs.every((n) => SERVER_SETTLED.has(this.servers.get(n)?.status ?? ""));
        const silent = !needs.some((n) => this.servers.has(n));
        if (settled || this.gone || (silent && waited >= SERVERS_QUIET_MS) || waited >= SERVERS_MAX_MS) {
          clearInterval(timer);
          this.serversChanged = undefined;
          resolve();
        }
      };
      const timer = setInterval(check, 250);
      this.serversChanged = check;
      check();
    });
    // Nothing heard: this Codex is asked (it answers once its servers have started); one too old to know goes on.
    if (!needs.some((n) => this.servers.has(n))) {
      const list = await this.request("mcpServerStatus/list", { threadId: this.threadId, detail: "toolsAndAuthOnly" }).catch(() => undefined);
      for (const x of Array.isArray(list?.data) ? list.data : []) {
        if (typeof x?.name !== "string" || !needs.includes(x.name)) continue;
        const up = !!x.serverInfo || Object.keys(x.tools ?? {}).length > 0;
        this.servers.set(x.name, up ? { status: "ready" } : { status: "failed", error: "no tools" });
      }
    }
    for (const n of needs) {
      const st = this.servers.get(n);
      if (!st || st.status === "ready") continue;
      const why = st.error ?? (st.status === "starting" ? `still starting after ${Math.round(SERVERS_MAX_MS / 1000)} s` : st.status);
      throw new HubToolsDidNotStart(`${n}: ${why}`);
    }
  }

  /**
   * One turn, in the process and thread already open or opened now. Throws AppServerUnsupported and
   * AppServerStartFailed as `open()` does, before anything was sent to the model.
   */
  async *run(turn: BrainTurn): AsyncGenerator<BrainEvent> {
    this.parser = new CodexAppParser();
    const events = new EventQueue<BrainEvent>();
    this.events = events;
    this.finished = false;
    try {
      await this.open();
      if (this.lostThread && turn.recap) turn = { ...turn, text: `${turn.recap}\n\n---\n${turn.text}` };
      this.lostThread = false;
      // A thread already open takes another model with the turn.
      const switching = !!this.s.model && this.s.model !== this.threadModel;
      if (switching) this.threadModel = this.s.model;
      if (this.threadModel) events.push({ type: "model", model: this.threadModel });
      const t = await this.request("turn/start", { threadId: this.threadId, input: this.input(turn), ...(switching ? { model: this.s.model } : {}), ...(this.s.effort ? { effort: this.s.effort } : {}) });
      this.parser.turnId = t?.turn?.id;
      this.started = true;
    } catch (e) {
      if (e instanceof AppServerUnsupported || e instanceof AppServerStartFailed) {
        this.finish();
        throw e;
      }
      events.push({ type: "error", message: String((e as Error)?.message ?? e), fatal: true });
      this.finish();
    }
    try {
      for await (const e of events) yield e;
    } finally {
      this.started = false;
      this.finish();
    }
  }

  /** Let the process go: its input closes and it leaves, or is killed after a moment. */
  async stop(): Promise<void> {
    this.gone = true;
    const proc = this.proc;
    if (!proc) return;
    proc.endInput();
    const exited = await Promise.race([proc.exited, new Promise<null>((r) => setTimeout(() => r(null), 3000).unref())]);
    if (!exited) proc.child.kill("SIGKILL");
    await this.reading?.catch(() => {});
  }

  /** stderr so far, for failures people read. */
  stderr(): string {
    return this.proc?.stderr() ?? "";
  }

  /** Add input to the turn in progress; false when there is none (or Codex refused it). */
  async steer(turn: BrainTurn): Promise<boolean> {
    const turnId = this.parser.turnId;
    if (!this.started || this.finished || !turnId || !this.threadId) return false;
    try {
      await this.request("turn/steer", { threadId: this.threadId, expectedTurnId: turnId, input: this.input(turn) });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Stop the turn in progress. `keep`: the process stays for the next turn if the turn ends within a moment, as Codex
   * says it does; otherwise (a turn not started yet, or one that goes on) the process is stopped too, and the turn ends.
   */
  async interrupt(keep = false): Promise<void> {
    const turnId = this.parser.turnId;
    const running = this.started && !!turnId && !!this.threadId;
    if (running) await Promise.race([this.request("turn/interrupt", { threadId: this.threadId, turnId }).catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
    if (keep && running) {
      const end = Date.now() + STOP_GRACE_MS;
      while (!this.finished && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
      if (this.finished) return;
    }
    this.gone = true;
    const c = this.proc?.child;
    if (!c || c.exitCode !== null) return;
    c.kill("SIGINT");
    setTimeout(() => {
      if (c.exitCode === null) c.kill("SIGKILL");
    }, 5000).unref();
  }
}

/** How long a stopped turn may take to end before its process goes too. */
const STOP_GRACE_MS = 5000;
