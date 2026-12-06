// Brains on this machine: Claude Code / Codex / Kimi Code CLIs logged in with the owner's subscriptions.
// Same brain.* contract as plugin processes (packages/plugin-sdk/src/runner.ts), driven over the hub WebSocket.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { BrainConnection, BrainEvent, BrainSessionOptions, BrainTurn, MachineBrainId, MachineInfo, MachineModel, NodeSetup, ProbeResult } from "@piomio/shared";
import { brainWire, cheapestModel, keyProvider, profileFrom } from "@piomio/shared";
import type { BrainProviderImpl, BrainSessionImpl } from "@piomio/plugin-sdk";
import { claudeInteractiveLaunch, codexChooser, codexInteractiveLaunch, createClaudeCodeProvider, createCodexProvider, createKimiProvider } from "@piomio/brains-cli";
import type { Policy, PolicyStore } from "./policy.ts";
import { resolveAllowedPath, resolveWorkspace } from "./guard.ts";
import { checkCommand } from "./exec.ts";
import { hubLocale, tHub } from "./messages.ts";
import type { ModelGateway } from "./gateway.ts";

export const BRAIN_IDS = ["claude-code", "codex", "kimi"] as const;
/** The brains the hub sets up per machine (sign-in or keys, models): Kimi Code only signs in. */
const MACHINE_SETUP_BRAINS: readonly MachineBrainId[] = ["claude-code", "codex"];
export type NodeBrainId = (typeof BRAIN_IDS)[number];

const DEFAULT_COMMANDS: Record<NodeBrainId, string> = { "claude-code": "claude", codex: "codex", kimi: "kimi" };

/**
 * Windows: spawn() without a shell only runs .exe/.com. npm installs CLIs as .cmd shims, so find the
 * command on PATH and, for an npm shim, return the JS entry it wraps (brains-cli runs .js/.mjs via node).
 */
export function resolveCli(command: string, env: NodeJS.ProcessEnv = process.env, platform = process.platform): string {
  if (platform !== "win32" || /\.(m?js|ts)$/i.test(command)) return command;
  const exts = (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .filter(Boolean)
    .map((e) => e.toLowerCase());
  const hasDir = isAbsolute(command) || /[\\/]/.test(command);
  const dirs = hasDir ? [""] : (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean);
  const hasExt = /\.[a-z0-9]+$/i.test(command);
  for (const dir of dirs) {
    for (const ext of hasExt ? [""] : exts) {
      const p = dir ? join(dir, command + ext) : command + ext;
      let isFile = false;
      try {
        isFile = statSync(p).isFile();
      } catch {
        isFile = false;
      }
      if (!isFile) continue;
      if (/\.(cmd|bat)$/i.test(p)) return shimTarget(p) ?? p;
      return p;
    }
  }
  return command;
}

/** Target script of an npm cmd-shim: `"%dp0%\node_modules\pkg\bin\cli.js" %*`. */
export function shimTarget(cmdFile: string): string | undefined {
  try {
    const text = readFileSync(cmdFile, "utf8");
    const m = /"%~?dp0%?\\([^"]+?\.m?js)"/i.exec(text);
    if (!m) return undefined;
    // The shim spells the path with backslashes; split it so the join is right whatever platform reads the shim.
    const target = join(dirname(cmdFile), ...m[1].split(/[\\/]/));
    return existsSync(target) ? target : undefined;
  } catch {
    return undefined;
  }
}

/** Command that runs the stdio MCP bridge with the current Node binary: the checkout's bridge, or this file's `mcp-bridge` command when running as the single-file download. */
export function defaultBridgeCommand(): string[] {
  let entry: string | undefined;
  try {
    entry = fileURLToPath(import.meta.resolve("@piomio/mcp-bridge"));
  } catch {
    entry = fileURLToPath(new URL("../../mcp-bridge/src/index.ts", import.meta.url));
  }
  if (!existsSync(entry)) return [process.execPath, fileURLToPath(import.meta.url), "mcp-bridge"];
  return [process.execPath, "--disable-warning=ExperimentalWarning", entry];
}

/** Command that runs piomio-hook (an interactive Claude Code's hooks): the checkout's, or this file's `hook` command in the single-file download. */
export function defaultHookCommand(): string[] {
  let entry: string | undefined;
  try {
    entry = fileURLToPath(new URL("./hook-bin.ts", import.meta.resolve("@piomio/mcp-bridge/hook")));
  } catch {
    entry = fileURLToPath(new URL("../../mcp-bridge/src/hook-bin.ts", import.meta.url));
  }
  if (!existsSync(entry)) return [process.execPath, fileURLToPath(import.meta.url), "hook"];
  return [process.execPath, "--disable-warning=ExperimentalWarning", entry];
}

/** Hub-provided env is applied only for harmless keys: anything else could redirect credentials or inject code. */
const SAFE_ENV = /^(TZ|LANG|LANGUAGE|LC_[A-Z]+)$/;

/**
 * Model names and resume ids become CLI arguments (`--model x`, `codex exec resume <id>`): a value starting
 * with "-" could be parsed as a flag (e.g. a sandbox bypass), so only plain tokens are accepted.
 */
const SAFE_ARG = /^[A-Za-z0-9][\w.:/@[\]-]{0,199}$/;

/**
 * What Kimi Code may do on this machine without asking (it has no sandbox): commands as `exec` allows them, writes
 * where `fs.write` and the allowed folders (and its own workspace) allow them; nothing else it would ask about.
 */
export function kimiAllowed(policy: Policy, tool: string, input: Record<string, unknown>, workspace: string): boolean {
  try {
    if (tool === "Bash") return !!checkCommand(input.command, policy);
    if (tool === "Write" || tool === "Edit") return policy.fs.write && !!resolveAllowedPath(input.path ?? input.file_path, [workspace, ...policy.allowedDirs], { base: workspace });
  } catch {
    return false;
  }
  return false;
}

function safeArg(v: unknown, field: string): string | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string" || !SAFE_ARG.test(v)) throw new Error(`Invalid ${field}: ${String(v).slice(0, 80)}`);
  return v;
}

export interface BrainHostOptions {
  home: string;
  policy: PolicyStore;
  /** The loopback gateway key-mode brains reach their providers through (gateway.ts). */
  gateway?: ModelGateway;
  /** The hub URL this node paired with; the MCP bridge talks to `${hubUrl}/mcp`. */
  hubUrl?: string;
  bridgeCommand?: string[];
  log?: (msg: string) => void;
  /** The user's own PATH (their login shell's), read before each probe; a service starts with a short one. */
  userPath?: { refresh(): Promise<boolean>; dirs(): string[] };
  /** How long a turn waits for the person's files to come over from the hub (file sync); 20 s by default. */
  filesWaitMs?: number;
  /** A file of the hub's `workspaces` (path under it, sha256), read from the hub now (BrainTurn.files). */
  fetchFile?: (path: string, sha: string) => Promise<Uint8Array | undefined>;
  /**
   * Keeps a session's own tools in the computer's sandbox (a hub replica's own daemon: core own-node.ts); undefined
   * (for a brain, or for every one) leaves the session to this computer's policy alone.
   */
  confine?: (workspace: string, brainId: string) => BrainSessionOptions["confine"];
}

/** The person's files reach this machine with the hub's file sync, every few seconds: wait for them a little. */
export async function filesArrived(workspace: string, files: string[], waitMs: number): Promise<boolean> {
  const missing = () => files.some((f) => !existsSync(join(workspace, f)));
  const end = Date.now() + waitMs;
  while (missing() && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
  return !missing();
}

/**
 * The turn's files the session's folder does not hold yet, fetched from the hub and put in place before the brain
 * starts; file sync later finds the same bytes. What cannot be fetched is left to the sync (filesArrived).
 */
export async function bringFiles(workspace: string, files: NonNullable<BrainTurn["files"]>, fetch: NonNullable<BrainHostOptions["fetchFile"]>): Promise<void> {
  for (const f of files) {
    const abs = resolve(workspace, f.path);
    const rel = relative(workspace, abs);
    if (!rel || rel.startsWith("..") || isAbsolute(rel) || !/^[0-9a-f]{64}$/.test(f.sha)) continue;
    if (existsSync(abs) && createHash("sha256").update(readFileSync(abs)).digest("hex") === f.sha) continue;
    const bytes = await fetch(f.source, f.sha).catch(() => undefined);
    if (!bytes || createHash("sha256").update(bytes).digest("hex") !== f.sha) continue;
    mkdirSync(dirname(abs), { recursive: true });
    const part = `${abs}.${process.pid}.part`;
    writeFileSync(part, bytes);
    renameSync(part, abs);
  }
}

export class BrainHost {
  private o: BrainHostOptions;
  private providers = new Map<NodeBrainId, BrainProviderImpl>();
  private sessions = new Map<string, { brainId: NodeBrainId; session: BrainSessionImpl; workspace: string; owner?: unknown }>();
  private lastProbe = new Map<NodeBrainId, ProbeResult>();
  /** What the hub set for this machine (node.setup): sign-in per brain, allowed models, keys (memory only). */
  private setup: NodeSetup | undefined;
  /** The Codex the policy names, else the newest on this machine (Codex offers newer models only to newer clients). */
  private codex = codexChooser();

  constructor(o: BrainHostOptions) {
    this.o = o;
    const policy = () => o.policy.get();
    const stateDir = (id: string) => join(o.home, "brains", id);
    const log = (m: string) => o.log?.(m);
    const codex = this.codex;
    this.providers.set(
      "claude-code",
      createClaudeCodeProvider({
        command: () => resolveCli(policy().brains["claude-code"].command ?? DEFAULT_COMMANDS["claude-code"]),
        allowedTools: () => policy().brains["claude-code"].allowedTools,
        // Commands allowed on this computer: Claude Code's Bash asks the hub (auto mode, the person) instead of failing.
        asks: () => policy().exec.enabled,
        stateDir: stateDir("claude-code"),
        log,
        locale: hubLocale,
      }),
    );
    this.providers.set(
      "codex",
      createCodexProvider({
        // The Codex policy names, else the newest on this machine (Codex offers newer models only to newer clients).
        command: () => resolveCli(codex(policy().brains.codex.command)),
        sandbox: () => policy().brains.codex.sandbox,
        extraConfig: () => this.codexProviderConfig(),
        stateDir: stateDir("codex"),
        log,
        locale: hubLocale,
      }),
    );
    this.providers.set(
      "kimi",
      createKimiProvider({
        command: () => policy().brains.kimi.command ?? DEFAULT_COMMANDS.kimi,
        // No sandbox around Kimi: the owner's policy answers what it asks before running.
        allow: (tool, input, workspace) => kimiAllowed(policy(), tool, input, workspace),
        stateDir: stateDir("kimi"),
        log,
        locale: hubLocale,
      }),
    );
  }

  /** The hub's setup for this machine; the gateway takes the keys, models and limit at once. */
  applySetup(setup: NodeSetup): void {
    this.setup = setup;
    const wires: Parameters<ModelGateway["configure"]>[0]["wires"] = {};
    for (const id of MACHINE_SETUP_BRAINS) {
      const b = setup.brains[id];
      if (b?.auth === "key") wires[brainWire(id)] = { models: b.models, providers: b.providers ?? [] };
    }
    this.o.gateway?.configure({ wires, ...(setup.limit ? { limit: { usd: setup.limit.usd, spent: setup.limit.spent } } : {}) });
    this.lastProbe.clear();
  }

  /** What the hub set for this brain here; Kimi Code has no setup in the hub (its own sign-in, any model). */
  private brainSetup(id: NodeBrainId): NodeSetup["brains"][MachineBrainId] {
    return id === "kimi" ? undefined : this.setup?.brains[id];
  }

  /** Key mode: the hub gives this brain provider keys, through the gateway. */
  private keyMode(id: NodeBrainId): id is MachineBrainId {
    return this.brainSetup(id)?.auth === "key" && !!this.o.gateway?.port;
  }

  private allowed(id: NodeBrainId): MachineModel[] {
    return this.brainSetup(id)?.models ?? [];
  }

  /** Codex in key mode talks to the gateway as a model provider of its own; the session token comes in its env. */
  private codexProviderConfig(): string[] {
    if (!this.keyMode("codex")) return [];
    return [
      `model_provider="piomio"`,
      `model_providers.piomio.name="Piomio"`,
      `model_providers.piomio.base_url="http://127.0.0.1:${this.o.gateway!.port}/v1"`,
      `model_providers.piomio.env_key="PIOMIO_GATEWAY_KEY"`,
      `model_providers.piomio.wire_api="responses"`,
    ];
  }

  /** What the hub's setup changes in a probe: who signs in, and which models the router may pick. */
  private shaped(id: NodeBrainId, r: ProbeResult): ProbeResult {
    const allowed = this.allowed(id);
    const b = this.brainSetup(id);
    if (!this.setup || !b) return r;
    if (this.keyMode(id)) {
      const keyed = (b.providers ?? []).map((p) => keyProvider(p.id)?.label ?? p.id);
      const authenticated = r.available && keyed.length > 0 && allowed.length > 0 && !this.setup.sealed;
      const detail = !r.available
        ? r.detail
        : this.setup.sealed
          ? tHub("brains.keyWaitsVault")
          : keyed.length
            ? tHub("brains.keyVia", { providers: keyed.join(", ") })
            : tHub("brains.keyMissing");
      return { ...r, authenticated, detail, ...modelsOf(allowed) };
    }
    if (!allowed.length) return r;
    return { ...r, ...modelsOf(allowed) };
  }

  private enabled(id: string): id is NodeBrainId {
    return (BRAIN_IDS as readonly string[]).includes(id) && this.o.policy.get().brains[id as NodeBrainId].enabled;
  }

  private provider(id: string): BrainProviderImpl {
    if (!(BRAIN_IDS as readonly string[]).includes(id)) throw new Error(`Unknown brain: ${id}`);
    if (!this.enabled(id)) throw new Error(`Brain ${id} is disabled on this machine (policy.json)`);
    return this.providers.get(id as NodeBrainId)!;
  }

  /** Probe every known brain; disabled ones are reported as unavailable. */
  async probeAll(): Promise<MachineInfo["clis"]> {
    if (this.o.userPath) {
      await this.o.userPath.refresh();
      // Only directories this PATH lacks come back, so it grows once per directory; the CLIs' children see it too.
      const add = this.o.userPath.dirs();
      if (add.length) process.env.PATH = [process.env.PATH, ...add].filter(Boolean).join(delimiter);
    }
    return Promise.all(
      BRAIN_IDS.map(async (id) => {
        if (!this.enabled(id)) {
          const r = { available: false, authenticated: false, detail: tHub("brains.disabled") };
          this.lastProbe.set(id, r);
          return { brainId: id, ...r };
        }
        let r: ProbeResult;
        try {
          r = this.shaped(id, await this.providers.get(id)!.probe());
        } catch (e: any) {
          r = { available: false, authenticated: false, detail: e?.message ?? String(e) };
        }
        this.lastProbe.set(id, r);
        return { brainId: id, ...r };
      }),
    );
  }

  /** Brains to announce in node.hello: enabled and installed (as of the last probe). */
  available(): Array<{ id: string; label: string }> {
    return BRAIN_IDS.filter((id) => this.enabled(id) && this.lastProbe.get(id)?.available).map((id) => ({ id, label: this.providers.get(id)!.label }));
  }

  async probe(p: { brainId: string; variant?: string }): Promise<ProbeResult> {
    const r = this.shaped(p.brainId as NodeBrainId, await this.provider(p.brainId).probe(p.variant));
    this.lastProbe.set(p.brainId as NodeBrainId, r);
    return r;
  }

  /** This computer's owner lets the hub turn on what they connected in the CLI itself (policy.json). */
  private connectionsAllowed(id: NodeBrainId): boolean {
    const b = this.o.policy.get().brains[id];
    return "connections" in b && b.connections;
  }

  /** What the owner connected in this brain's CLI, for the hub to offer with a switch; none when the policy forbids it. */
  async connections(p: { brainId: string }): Promise<{ connections: BrainConnection[]; supported: boolean }> {
    const provider = this.provider(p.brainId);
    if (!provider.connections || !this.connectionsAllowed(p.brainId as NodeBrainId)) return { connections: [], supported: false };
    return { connections: await provider.connections({}), supported: true };
  }

  async create(p: { brainId: string; opts: BrainSessionOptions }, owner?: unknown, hubUrl?: string): Promise<{ workspace: string }> {
    const provider = this.provider(p.brainId);
    const opts = p.opts;
    if (!opts?.sessionId || typeof opts.sessionId !== "string") throw new Error("sessionId is required");
    const policy = this.o.policy.get();
    const workspace = resolveWorkspace(opts.workspace, policy.workspacesRoot);
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(opts.env ?? {})) if (SAFE_ENV.test(k) && typeof v === "string") env[k] = v;
    const brainId = p.brainId as NodeBrainId;
    // The router picks among the allowed models; anything else (an older hub, the person's exact pick) takes the cheapest.
    const allowed = this.allowed(brainId);
    let model = safeArg(opts.model, "model");
    if (allowed.length && !allowed.some((m) => m.id === model)) model = cheapestModel(allowed)?.id;
    if (this.keyMode(brainId)) Object.assign(env, this.keyEnv(brainId, opts.sessionId, model));
    const local: BrainSessionOptions = {
      ...opts,
      model,
      effort: safeArg(opts.effort, "effort"),
      variant: safeArg(opts.variant, "variant"),
      resume: safeArg(opts.resume, "resume"),
      workspace,
      mcp: {
        // The MCP of the replica that opened the session (the daemon's own config otherwise).
        url: (hubUrl ?? this.o.hubUrl) ? `${(hubUrl ?? this.o.hubUrl)!.replace(/\/$/, "")}/mcp` : String(opts.mcp?.url ?? ""),
        token: String(opts.mcp?.token ?? ""),
        bridgeCommand: this.o.bridgeCommand ?? defaultBridgeCommand(),
      },
      // Hub-side paths mean nothing here.
      skillsDir: undefined,
      claudePluginDirs: [],
      // Names only, and only where the owner's policy lets the hub turn the CLI's own connections on.
      connections: this.connectionsAllowed(brainId) && Array.isArray(opts.connections) ? opts.connections.filter((n) => typeof n === "string" && n.length <= 200).slice(0, 100) : undefined,
      env,
      // This computer's own sandbox for the session, when the daemon keeps one (a hub replica's own daemon).
      ...(this.o.confine ? { confine: this.o.confine(workspace, brainId) } : {}),
    };
    const old = this.sessions.get(opts.sessionId);
    if (old) await Promise.resolve(old.session.close()).catch(() => {});
    const session = await provider.createSession(local);
    this.sessions.set(opts.sessionId, { brainId, session, workspace, owner });
    return { workspace };
  }

  /**
   * A project task's Claude Code or Codex in a terminal (pty.openAgent): what `create` gives a headless session (the
   * workspace under this computer's root, its own MCP bridge, safe arguments, this computer's sandbox and model
   * gateway), plus the hub's hooks. Returns the command line the terminal starts. A hub from before Codex terminals
   * names no brain: Claude Code.
   */
  interactiveLaunch(l: Record<string, any>, hubUrl?: string): { argv: string[]; env: Record<string, string>; cwd: string } {
    const named = l?.brainId ?? "claude-code";
    if (named !== "claude-code" && named !== "codex") throw new Error(`pty.openAgent: ${String(named).slice(0, 40)} does not run in a terminal here`);
    const brainId: "claude-code" | "codex" = named;
    this.provider(brainId);
    if (typeof l?.sessionId !== "string" || !/^[\w-]{1,80}$/.test(l.sessionId)) throw new Error("sessionId is required");
    const policy = this.o.policy.get();
    const workspace = resolveWorkspace(l.workspace, policy.workspacesRoot);
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(l.env ?? {})) if (SAFE_ENV.test(k) && typeof v === "string") env[k] = v;
    const allowed = this.allowed(brainId);
    let model = safeArg(l.model, "model");
    if (allowed.length && !allowed.some((m) => m.id === model)) model = cheapestModel(allowed)?.id;
    if (this.keyMode(brainId)) Object.assign(env, this.keyEnv(brainId, l.sessionId, model));
    const url = (hubUrl ?? this.o.hubUrl) ? `${(hubUrl ?? this.o.hubUrl)!.replace(/\/$/, "")}/mcp` : String(l.mcp?.url ?? "");
    const common = {
      sessionId: l.sessionId,
      stateDir: join(this.o.home, "brains", brainId),
      workspace,
      mcp: { url, token: String(l.mcp?.token ?? ""), bridgeCommand: this.o.bridgeCommand ?? defaultBridgeCommand() },
      systemPrompt: typeof l.systemPrompt === "string" ? l.systemPrompt : "",
      hookCommand: defaultHookCommand(),
      model,
      effort: safeArg(l.effort, "effort"),
      env,
      ...(this.o.confine ? { confine: this.o.confine(workspace, brainId) } : {}),
      ...(typeof l.firstPrompt === "string" && l.firstPrompt ? { firstPrompt: l.firstPrompt } : {}),
      ...(l.resumeCliSession ? { resumeCliSession: safeArg(l.resumeCliSession, "resume") } : {}),
    };
    if (brainId === "codex") {
      // Names only, and only where the owner's policy lets the hub turn the CLI's own connections on.
      const connections = this.connectionsAllowed("codex") && Array.isArray(l.connections) ? l.connections.filter((n: unknown) => typeof n === "string" && n.length <= 200).slice(0, 100) : [];
      return codexInteractiveLaunch({
        ...common,
        codexPath: resolveCli(this.codex(policy.brains.codex.command)),
        policy: { sandbox: () => policy.brains.codex.sandbox, extraConfig: () => this.codexProviderConfig() },
        ...(connections.length ? { connections } : {}),
      });
    }
    return claudeInteractiveLaunch({
      ...common,
      claudePath: resolveCli(policy.brains["claude-code"].command ?? DEFAULT_COMMANDS["claude-code"]),
    });
  }

  /** The env a key-mode session gets: the gateway and its own token, never a key. */
  private keyEnv(id: MachineBrainId, sessionId: string, model: string | undefined): Record<string, string> {
    const token = this.o.gateway!.open(sessionId, id);
    if (id === "codex") return { PIOMIO_GATEWAY_KEY: token, OPENAI_API_KEY: "", CODEX_API_KEY: "" };
    const allowed = this.allowed(id);
    const cheap = cheapestModel(allowed)?.id ?? model ?? "";
    const main = model ?? cheap;
    return {
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${this.o.gateway!.port}`,
      ANTHROPIC_AUTH_TOKEN: token,
      ANTHROPIC_API_KEY: "",
      CLAUDE_CODE_OAUTH_TOKEN: "",
      // Claude Code's own aliases and helpers name models of their own: they stay on the allowed ones.
      ANTHROPIC_MODEL: main,
      ANTHROPIC_DEFAULT_OPUS_MODEL: main,
      ANTHROPIC_DEFAULT_SONNET_MODEL: main,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: cheap,
      ANTHROPIC_SMALL_FAST_MODEL: cheap,
      CLAUDE_CODE_SUBAGENT_MODEL: main,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    };
  }

  async send(p: { sessionId: string; turn: BrainTurn }, emit: (event: BrainEvent) => void): Promise<void> {
    const s = this.sessions.get(p.sessionId);
    if (!s) throw new Error(`Unknown brain session: ${p.sessionId}`);
    try {
      await this.bring(s.workspace, p.turn);
      for await (const event of s.session.send(p.turn)) emit(event);
    } catch (e: any) {
      emit({ type: "error", message: e?.message ?? String(e), fatal: true });
    }
  }

  /** More input for the turn in progress; false sends it as the next turn. */
  async steer(p: { sessionId: string; turn: BrainTurn }): Promise<boolean> {
    const s = this.sessions.get(p.sessionId);
    if (s) await this.bring(s.workspace, p.turn);
    return !!(s?.session.steer && (await s.session.steer(p.turn)));
  }

  /** The person's files for a turn: straight from the hub when it says which, else as file sync brings them. */
  private async bring(workspace: string, turn: BrainTurn): Promise<void> {
    if (turn.files?.length && this.o.fetchFile) await bringFiles(workspace, turn.files, this.o.fetchFile);
    // The hub's note tells the brain to look again if a file is late: the turn goes on either way.
    if (turn.attachments?.length) await filesArrived(workspace, turn.attachments, this.o.filesWaitMs ?? 20_000);
  }

  /** Get ready for a turn soon (a dialog the person opened). */
  async warm(p: { sessionId: string }): Promise<void> {
    await this.sessions.get(p.sessionId)?.session.warm?.();
  }

  async interrupt(p: { sessionId: string }): Promise<void> {
    await this.sessions.get(p.sessionId)?.session.interrupt();
  }

  async close(p: { sessionId: string }): Promise<void> {
    const s = this.sessions.get(p.sessionId);
    this.sessions.delete(p.sessionId);
    this.o.gateway?.close(p.sessionId);
    if (!s) return;
    await s.session.close();
    // Per-session private files (MCP token, prompt) live under the brain's state dir.
    try {
      rmSync(join(this.o.home, "brains", s.brainId, "sessions", p.sessionId.replace(/[^\w-]/g, "_")), { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  async closeAll(owner?: unknown): Promise<void> {
    const ids = [...this.sessions].filter(([, s]) => owner === undefined || s.owner === owner).map(([id]) => id);
    await Promise.all(ids.map((sessionId) => this.close({ sessionId }).catch(() => {})));
  }

  get sessionCount(): number {
    return this.sessions.size;
  }
}

/** A probe's models from the allowed list: ids, and profiles with their prices for the router. */
function modelsOf(allowed: MachineModel[]): Pick<ProbeResult, "models" | "catalog" | "model"> {
  const cheap = cheapestModel(allowed);
  return {
    models: allowed.map((m) => m.id),
    ...(cheap ? { model: cheap.id } : {}),
    catalog: allowed.map((m) => profileFrom({ id: m.id, ...(m.price ? { price: m.price } : {}) })),
  };
}
