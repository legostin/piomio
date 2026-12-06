// Local policy: the machine owner (not the hub) decides which folders, commands and brains are available.
// ~/.piomio-node/policy.json is created with safe defaults on first run and re-read whenever it changes.

import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, parse, resolve, sep } from "node:path";
import { privateDirs, SYSTEM_DIRS } from "@piomio/shared/private-dirs";
import { ensureHome, policyFile, UserError } from "./home.ts";
import { t } from "./messages.ts";

export type CodexSandbox = "read-only" | "workspace-write" | "danger-full-access";

export interface Policy {
  /** Every fs.* path and exec cwd must resolve inside one of these. */
  allowedDirs: string[];
  exec: {
    enabled: boolean;
    /** Command globs (`*`, `?`). Empty or missing = any command. */
    allowCommands?: string[];
    /** Shell for exec.run (default: /bin/sh, cmd.exe on Windows). */
    shell?: string;
    /** Upper bound for a single command (ms). */
    maxTimeoutMs?: number;
  };
  fs: { read: boolean; write: boolean };
  brains: {
    /**
     * `connections`: the hub may turn on, for its agents, what this computer's owner connected in the CLI itself (its
     * MCP servers, the account's connectors). False: sessions here get the hub's tools alone, whatever the hub asks.
     */
    "claude-code": { enabled: boolean; command?: string; allowedTools: string[]; connections: boolean };
    codex: { enabled: boolean; command?: string; sandbox: CodexSandbox; connections: boolean };
    /** Kimi Code has no sandbox: its commands follow `exec`, its writes `fs.write` and the allowed folders. */
    kimi: { enabled: boolean; command?: string };
  };
  /** Brain sessions run in <workspacesRoot>/<agent>/<task-or-conversation>. */
  workspacesRoot: string;
  /**
   * The person may turn commands (exec.enabled) on and off here from the hub's chat, with their yes on a card
   * (node.policy). False: this computer's permissions change only in this file.
   */
  hubChanges: boolean;
  /**
   * Repositories outside the allowed folders that the hub's projects may use (git only: detect, worktrees, commits,
   * init), each added from the hub with the person's yes (node.policy). Agents' file and command tools don't get them.
   */
  projectRepos: string[];
}

/** Claude Code built-in tools allowed by default: file tools and web, but no Bash. */
export const DEFAULT_NODE_CLAUDE_TOOLS = ["Read", "Write", "Edit", "MultiEdit", "Glob", "Grep", "LS", "WebFetch", "WebSearch", "TodoWrite", "Task", "Skill", "mcp__piomio"];

export const DEFAULT_MAX_TIMEOUT_MS = 30 * 60_000;

export function defaultPolicy(userHome = homedir()): Policy {
  const ws = join(userHome, "piomio-workspace");
  return {
    allowedDirs: [ws],
    exec: { enabled: false, allowCommands: [] },
    fs: { read: true, write: true },
    brains: {
      "claude-code": { enabled: true, allowedTools: [...DEFAULT_NODE_CLAUDE_TOOLS], connections: true },
      codex: { enabled: true, sandbox: "workspace-write", connections: true },
      kimi: { enabled: true },
    },
    workspacesRoot: ws,
    hubChanges: true,
    projectRepos: [],
  };
}

const SANDBOXES: CodexSandbox[] = ["read-only", "workspace-write", "danger-full-access"];

function expandPath(p: unknown, userHome: string, field: string): string {
  if (typeof p !== "string" || !p.trim()) throw new Error(t("policy.expectedPath", { field }));
  let s = p.trim();
  if (s === "~" || s.startsWith("~/") || s.startsWith("~\\")) s = join(userHome, s.slice(1));
  if (!isAbsolute(s)) throw new Error(t("policy.mustBeAbsolute", { field, path: p }));
  return resolve(s);
}

const bool = (v: unknown, d: boolean, field: string): boolean => {
  if (v === undefined) return d;
  if (typeof v !== "boolean") throw new Error(t("policy.expectedBool", { field }));
  return v;
};

const strList = (v: unknown, field: string): string[] | undefined => {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new Error(t("policy.expectedStrings", { field }));
  return v as string[];
};

/** Fills missing fields with defaults, expands ~ and validates types. Throws a readable error. */
export function normalizePolicy(raw: any, userHome = homedir()): Policy {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(t("policy.expectedObject"));
  const d = defaultPolicy(userHome);
  const allowedDirs = raw.allowedDirs === undefined ? d.allowedDirs : (strList(raw.allowedDirs, "allowedDirs") ?? []).map((p, i) => expandPath(p, userHome, `allowedDirs[${i}]`));
  const exec = raw.exec ?? {};
  const fs = raw.fs ?? {};
  const brains = raw.brains ?? {};
  const cc = brains["claude-code"] ?? {};
  const cx = brains.codex ?? {};
  const km = brains.kimi ?? {};
  const sandbox = cx.sandbox ?? d.brains.codex.sandbox;
  if (!SANDBOXES.includes(sandbox)) throw new Error(t("policy.sandbox", { values: SANDBOXES.join(", ") }));
  const maxTimeoutMs = exec.maxTimeoutMs === undefined ? undefined : Number(exec.maxTimeoutMs);
  if (maxTimeoutMs !== undefined && !(maxTimeoutMs > 0)) throw new Error(t("policy.maxTimeout"));
  const command = (v: unknown, field: string) => {
    if (v === undefined || v === null || v === "") return undefined;
    if (typeof v !== "string") throw new Error(t("policy.expectedString", { field }));
    return v.startsWith("~") ? expandPath(v, userHome, field) : v;
  };
  return {
    allowedDirs,
    exec: {
      enabled: bool(exec.enabled, false, "exec.enabled"),
      allowCommands: strList(exec.allowCommands, "exec.allowCommands") ?? [],
      ...(exec.shell ? { shell: String(exec.shell) } : {}),
      ...(maxTimeoutMs ? { maxTimeoutMs } : {}),
    },
    fs: { read: bool(fs.read, true, "fs.read"), write: bool(fs.write, true, "fs.write") },
    brains: {
      "claude-code": {
        enabled: bool(cc.enabled, true, "brains.claude-code.enabled"),
        ...(command(cc.command, "brains.claude-code.command") ? { command: command(cc.command, "brains.claude-code.command") } : {}),
        allowedTools: strList(cc.allowedTools, "brains.claude-code.allowedTools") ?? [...DEFAULT_NODE_CLAUDE_TOOLS],
        connections: bool(cc.connections, true, "brains.claude-code.connections"),
      },
      codex: {
        enabled: bool(cx.enabled, true, "brains.codex.enabled"),
        ...(command(cx.command, "brains.codex.command") ? { command: command(cx.command, "brains.codex.command") } : {}),
        sandbox,
        connections: bool(cx.connections, true, "brains.codex.connections"),
      },
      kimi: {
        enabled: bool(km.enabled, true, "brains.kimi.enabled"),
        ...(command(km.command, "brains.kimi.command") ? { command: command(km.command, "brains.kimi.command") } : {}),
      },
    },
    workspacesRoot: raw.workspacesRoot === undefined ? (allowedDirs[0] ?? d.workspacesRoot) : expandPath(raw.workspacesRoot, userHome, "workspacesRoot"),
    hubChanges: bool(raw.hubChanges, true, "hubChanges"),
    projectRepos: (strList(raw.projectRepos, "projectRepos") ?? []).map((p, i) => expandPath(p, userHome, `projectRepos[${i}]`)),
  };
}

/** Holds the current policy; re-reads the file when its mtime/size changes. A broken edit keeps the last good policy. */
/** The real path: links followed in the part that exists, the rest as given. */
const realOr = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    const up = dirname(p);
    return up === p ? p : join(realOr(up), basename(p));
  }
};
/** `p` is `dir` or inside it. */
const within = (p: string, dir: string): boolean => p === dir || p.startsWith(dir.endsWith(sep) ? dir : dir + sep);

export class PolicyStore {
  readonly file: string;
  readonly userHome: string;
  private current: Policy;
  private stamp = "";
  private listeners: Array<(p: Policy) => void> = [];
  private log: (msg: string) => void;
  private lastError?: string;

  constructor(home: string, opts: { userHome?: string; log?: (msg: string) => void } = {}) {
    this.file = policyFile(home);
    this.userHome = opts.userHome ?? homedir();
    this.log = opts.log ?? (() => {});
    if (!existsSync(this.file)) {
      ensureHome(home);
      const p = defaultPolicy(this.userHome);
      writeFileSync(this.file, JSON.stringify(p, null, 2) + "\n", { mode: 0o600 });
      this.log(t("policy.created", { file: this.file }));
    }
    this.current = this.read(true)!;
    try {
      mkdirSync(this.current.workspacesRoot, { recursive: true });
    } catch (e: any) {
      this.log(t("policy.mkdirFailed", { dir: this.current.workspacesRoot, error: e.message }));
    }
  }

  private statStamp(): string {
    try {
      const s = statSync(this.file);
      return `${s.mtimeMs}:${s.size}:${s.ino}`;
    } catch {
      return "missing";
    }
  }

  private read(initial: boolean): Policy | undefined {
    const stamp = this.statStamp();
    try {
      const p = normalizePolicy(JSON.parse(readFileSync(this.file, "utf8")), this.userHome);
      this.stamp = stamp;
      this.lastError = undefined;
      return p;
    } catch (e: any) {
      const msg = t("policy.keepPrevious", { file: this.file, error: e.message });
      if (initial) throw new UserError(t("policy.errorIn", { file: this.file, error: e.message }));
      this.stamp = stamp;
      if (msg !== this.lastError) this.log(msg);
      this.lastError = msg;
      return undefined;
    }
  }

  /** Current policy (re-reads the file if it changed since the last call). */
  get(): Policy {
    if (this.statStamp() !== this.stamp) {
      const p = this.read(false);
      if (p && JSON.stringify(p) !== JSON.stringify(this.current)) {
        this.current = p;
        this.log(t("policy.reloaded"));
        for (const cb of this.listeners) {
          try {
            cb(p);
          } catch {
            /* ignore */
          }
        }
      }
    }
    return this.current;
  }

  /**
   * Commands on this computer on or off (exec.enabled), asked from the hub's chat with the person's yes. Only that
   * field changes in the file; the rest stays as the person wrote it. Refused when the file says hubChanges: false.
   */
  setCommands(on: boolean): Policy {
    const current = this.get();
    if (!current.hubChanges) throw new Error("The owner of this computer keeps its permissions on the computer itself (hubChanges: false in its policy.json).");
    const raw = JSON.parse(readFileSync(this.file, "utf8"));
    raw.exec = { ...(raw.exec ?? {}), enabled: on };
    normalizePolicy(raw, this.userHome);
    writeFileSync(this.file, JSON.stringify(raw, null, 2) + "\n", { mode: 0o600 });
    this.log(t(on ? "policy.commandsOn" : "policy.commandsOff"));
    return this.get();
  }

  /**
   * A repository the person allowed for the hub's projects (with their yes on the hub), or taken back. Only that list
   * changes in the file. Refused when the owner keeps permissions here, and for this computer's home or anything above
   * it, piomio-node's own folder, the person's credential folders (inside one or holding one, links followed) and
   * system folders.
   */
  setProjectRepo(path: string, on: boolean): Policy {
    const current = this.get();
    if (!current.hubChanges) throw new Error("The owner of this computer keeps its permissions on the computer itself (hubChanges: false in its policy.json).");
    const abs = resolve(expandPath(path, this.userHome, "projectRepo"));
    const own = dirname(this.file);
    if (on) {
      if (abs === own || abs.startsWith(own + sep)) throw new Error(`${abs} is piomio-node's own folder`);
      if (abs === parse(abs).root || this.userHome === abs || this.userHome.startsWith(abs + sep)) throw new Error(`${abs} is too wide: name the project's own folder`);
      const real = realOr(abs);
      const home = realOr(this.userHome);
      const secret = privateDirs(home).map(realOr).find((d) => within(real, d) || within(d, real));
      if (secret) throw new Error(`${abs} holds the person's credentials (${secret}), which no agent opens`);
      if (SYSTEM_DIRS.some((d) => within(real, d) && !within(real, home))) throw new Error(`${abs} is a system folder, not a project`);
    }
    const raw = JSON.parse(readFileSync(this.file, "utf8"));
    const list: string[] = (Array.isArray(raw.projectRepos) ? raw.projectRepos : []).filter((p: unknown): p is string => typeof p === "string");
    const rest = list.filter((p) => resolve(expandPath(p, this.userHome, "projectRepo")) !== abs);
    raw.projectRepos = on ? [...rest, abs] : rest;
    normalizePolicy(raw, this.userHome);
    writeFileSync(this.file, JSON.stringify(raw, null, 2) + "\n", { mode: 0o600 });
    this.log(t(on ? "policy.projectRepoOn" : "policy.projectRepoOff", { path: abs }));
    return this.get();
  }

  onChange(cb: (p: Policy) => void): void {
    this.listeners.push(cb);
  }

  /** Poll the file so changes are noticed even without requests. Returns a stop function. */
  watch(intervalMs = 2000): () => void {
    const t = setInterval(() => this.get(), intervalMs);
    t.unref();
    return () => clearInterval(t);
  }
}

const yes = (v: boolean) => t(v ? "policy.summary.yes" : "policy.summary.no");

export function policySummary(p: Policy): string[] {
  const cc = p.brains["claude-code"];
  return [
    t("policy.summary.dirs", { dirs: p.allowedDirs.length ? p.allowedDirs.join(", ") : t("policy.summary.none") }),
    t("policy.summary.workspaces", { dir: p.workspacesRoot }),
    t("policy.summary.files", { read: yes(p.fs.read), write: yes(p.fs.write) }),
    t("policy.summary.commands", {
      commands: p.exec.enabled
        ? p.exec.allowCommands?.length
          ? t("policy.summary.onlyCommands", { list: p.exec.allowCommands.join(", ") })
          : t("policy.summary.anyCommand")
        : t("policy.summary.noCommands"),
    }),
    t("policy.summary.hubChanges", { state: yes(p.hubChanges) }),
    t("policy.summary.projectRepos", { dirs: p.projectRepos.length ? p.projectRepos.join(", ") : t("policy.summary.none") }),
    t("policy.summary.claude", { state: cc.enabled ? t("policy.summary.claudeOn", { tools: cc.allowedTools.join(", ") }) : t("policy.summary.off") }),
    t("policy.summary.codex", { state: p.brains.codex.enabled ? t("policy.summary.codexOn", { sandbox: p.brains.codex.sandbox }) : t("policy.summary.off") }),
    t("policy.summary.kimi", { state: p.brains.kimi.enabled ? t("policy.summary.kimiOn") : t("policy.summary.off") }),
  ];
}
