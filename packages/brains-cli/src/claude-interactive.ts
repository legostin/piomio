// Claude Code in a terminal: a project task's CLI runs interactively in a PTY (core terminals.ts) instead of
// `claude -p`. The session folder holds what the headless session gets (the hub's MCP server, the agent's prompt, the
// sandbox), plus the hub's hooks: every hook event runs `piomio-hook <event>` (mcp-bridge/src/hook.ts), which ships
// the transcript's new lines to the hub and, for PreToolUse, prints the hub's decision. So the hub decides each tool
// the way it decides the headless CLI's permission prompts, and builds the task's chat from the transcript.

import { accessSync, chmodSync, constants, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import type { BrainSessionOptions } from "@piomio/shared";
import { childEnv, resolveCommand, textOfToolContent } from "./proc.ts";
import { sandboxSettings } from "./claude-code.ts";
import { confinedNetwork, confinedProxyEnv } from "./network.ts";

export interface InteractiveLaunch {
  sessionId: string;
  /** The brain's state folder on this computer: the session's files go to <stateDir>/sessions/<sessionId>. */
  stateDir: string;
  claudePath: string;
  /** The task's worktree: the CLI's working folder. */
  workspace: string;
  mcp: BrainSessionOptions["mcp"];
  systemPrompt: string;
  /** How to run piomio-hook on this computer; the event name is appended. */
  hookCommand: string[];
  model?: string;
  effort?: string;
  /** The session's environment from the hub (its egress proxy). */
  env: Record<string, string>;
  confine?: BrainSessionOptions["confine"];
  /** The task's first message, typed as the CLI's first prompt. */
  firstPrompt?: string;
  /** The CLI's own session id to continue (its terminal was gone). */
  resumeCliSession?: string;
}

/** The hook events the hub hears about. */
export const CLAUDE_HOOK_EVENTS = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Notification", "Stop", "SessionEnd"] as const;

/** Longest a PreToolUse hook may wait (a card the person has not answered yet); the hub answers well before. */
const PRE_TOOL_TIMEOUT_S = 3600;

const CLAUDE_ENV = { DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1" };

/** The CLI by its full path: a terminal helper starts argv[0] as it is, not through a shell's PATH. */
export function findOnPath(command: string, path: string | undefined): string {
  if (isAbsolute(command) || command.includes("/")) return command;
  for (const dir of (path ?? "").split(delimiter)) {
    if (!dir) continue;
    const file = join(dir, command);
    try {
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      /* not here */
    }
  }
  return command;
}

/** One word for sh -c: Claude Code runs a hook's command through the shell. */
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

function writePrivate(file: string, content: string): void {
  writeFileSync(file, content, { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    /* windows */
  }
}

export function claudeInteractiveLaunch(o: InteractiveLaunch): { argv: string[]; env: Record<string, string>; cwd: string } {
  const dir = join(o.stateDir, "sessions", o.sessionId.replace(/[^\w-]/g, "_"));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const [command, ...args] = o.mcp.bridgeCommand.length ? o.mcp.bridgeCommand : ["piomio-mcp-bridge"];
  const tokenFile = join(dir, "token");
  writePrivate(tokenFile, o.mcp.token);
  writePrivate(join(dir, "mcp.json"), JSON.stringify({ mcpServers: { piomio: { type: "stdio", command, args, env: { PIOMIO_URL: o.mcp.url, PIOMIO_TOKEN_FILE: tokenFile } } } }));
  writePrivate(join(dir, "prompt.md"), o.systemPrompt);
  const asOptions = { confine: o.confine, env: o.env } as BrainSessionOptions;
  const hook = (event: string) => ({ type: "command", command: [...o.hookCommand, event].map(quote).join(" "), ...(event === "PreToolUse" ? { timeout: PRE_TOOL_TIMEOUT_S } : {}) });
  const hooks = Object.fromEntries(CLAUDE_HOOK_EVENTS.map((e) => [e, [{ ...(e === "PreToolUse" || e === "PostToolUse" ? { matcher: "*" } : {}), hooks: [hook(e)] }]]));
  writePrivate(join(dir, "settings.json"), JSON.stringify({ ...(o.confine ? sandboxSettings(o.confine, confinedNetwork(asOptions)?.allowedDomains) : {}), hooks }));
  const env = childEnv(process.env, {
    ...o.env,
    ...confinedProxyEnv(asOptions),
    ...CLAUDE_ENV,
    // A tool question may wait for the person for minutes (tools/native-permission.ts).
    MCP_TOOL_TIMEOUT: String(15 * 60_000),
    PIOMIO_URL: o.mcp.url,
    PIOMIO_TOKEN_FILE: tokenFile,
    PIOMIO_HOOK_DIR: dir,
  });
  // A script (a wrapper, the tests' fake CLI) runs through this Node.
  const [file, pre] = resolveCommand(findOnPath(o.claudePath, env.PATH), []);
  const argv = [
    file,
    ...pre,
    "--settings",
    join(dir, "settings.json"),
    "--mcp-config",
    join(dir, "mcp.json"),
    "--strict-mcp-config",
    "--append-system-prompt-file",
    join(dir, "prompt.md"),
    // Every tool goes through PreToolUse, where the hub decides; nothing is pre-allowed here.
    "--permission-mode",
    "default",
    ...(o.model ? ["--model", o.model] : []),
    ...(o.effort ? ["--effort", o.effort] : []),
    ...(o.resumeCliSession ? ["--resume", o.resumeCliSession] : []),
    ...(o.firstPrompt ? [o.firstPrompt] : []),
  ];
  return { argv, env, cwd: o.workspace };
}

export type TranscriptEntry =
  | { kind: "user"; uuid: string; text: string }
  | {
      kind: "assistant";
      uuid: string;
      /** The API response it belongs to: one response is written as several lines, each with the same usage. */
      messageId?: string;
      text: string;
      model?: string;
      usage?: { input: number; output: number; cacheRead: number; cacheWrite: number };
    }
  | { kind: "tool"; uuid: string; id: string; name: string; input: unknown }
  | { kind: "tool_result"; uuid: string; id: string; text: string; isError: boolean };

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** The conversation in one line of Claude Code's transcript (~/.claude/projects/…/<session>.jsonl); nothing for the rest. */
export function parseClaudeTranscriptLine(line: string): TranscriptEntry[] {
  if (!line.trim()) return [];
  let o: any;
  try {
    o = JSON.parse(line);
  } catch {
    return [];
  }
  if ((o?.type !== "user" && o?.type !== "assistant") || o.isMeta || o.isSidechain || typeof o.uuid !== "string") return [];
  const uuid: string = o.uuid;
  const content = o.message?.content;
  if (o.type === "user") {
    if (typeof content === "string") return content.trim() ? [{ kind: "user", uuid, text: content }] : [];
    if (!Array.isArray(content)) return [];
    const out: TranscriptEntry[] = [];
    const text = content.filter((c: any) => c?.type === "text").map((c: any) => String(c.text ?? "")).join("\n");
    if (text.trim()) out.push({ kind: "user", uuid, text });
    for (const c of content) {
      if (c?.type === "tool_result") out.push({ kind: "tool_result", uuid, id: String(c.tool_use_id ?? ""), text: textOfToolContent(c.content), isError: !!c.is_error });
    }
    return out;
  }
  const blocks: any[] = Array.isArray(content) ? content : [];
  const u = o.message?.usage;
  const usage = u ? { input: num(u.input_tokens), output: num(u.output_tokens), cacheRead: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens) } : undefined;
  const out: TranscriptEntry[] = [
    {
      kind: "assistant",
      uuid,
      ...(typeof o.message?.id === "string" ? { messageId: o.message.id } : {}),
      text: blocks.filter((c) => c?.type === "text").map((c) => String(c.text ?? "")).join(""),
      ...(typeof o.message?.model === "string" ? { model: o.message.model } : {}),
      ...(usage ? { usage } : {}),
    },
  ];
  for (const c of blocks) if (c?.type === "tool_use") out.push({ kind: "tool", uuid, id: String(c.id ?? ""), name: String(c.name ?? ""), input: c.input ?? {} });
  return out;
}
