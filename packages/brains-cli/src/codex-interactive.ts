// Codex in a terminal: a project task's Codex runs as its interactive TUI in a PTY (core terminals.ts), as Claude Code
// does (claude-interactive.ts). It gets what a headless session gets (codex.ts codexConfig: the hub's MCP server, the
// sandbox or the hub's permission profile, approvals, the person's servers turned off), the agent's prompt as
// developer instructions (nothing of the hub's lands in the worktree), and the hub's hooks: every hook event runs
// `piomio-hook <event>` (mcp-bridge/src/hook.ts), which ships the rollout's new lines to the hub. PermissionRequest is
// where the hub answers what Codex would ask the person (the headless app-server's approval requests); Stop ends a turn.
//
// Hooks given with `-c` are not in any file Codex can remember as trusted, so they run with
// --dangerously-bypass-hook-trust (meant for automation that vets its hooks: these are the hub's own). The worktree is
// marked untrusted for this launch: no trust question on its screen, and no project-local config, hooks or exec
// policies from the repository load, while nothing is written to the person's config.toml.

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { BrainSessionOptions } from "@piomio/shared";
import { childEnv, resolveCommand } from "./proc.ts";
import { codexConfig, tomlString, type CodexPolicy } from "./codex.ts";
import { codexToolName } from "./connections.ts";
import { confinedProxyEnv } from "./network.ts";
import { findOnPath, type InteractiveLaunch, type TranscriptEntry } from "./claude-interactive.ts";

export { codexChooser } from "./codex-install.ts";

export interface CodexInteractiveLaunch extends Omit<InteractiveLaunch, "claudePath"> {
  codexPath: string;
  /** The person's sandbox setting for Codex, and more `-c` overrides (a computer in key mode: its gateway). */
  policy?: CodexPolicy;
  /** The person's own Codex MCP servers turned on for agents (BrainSessionOptions.connections). */
  connections?: string[];
}

/** The hook events the hub hears about. PreToolUse is not among them: Codex's sandbox and approvals gate its tools. */
export const CODEX_HOOK_EVENTS = ["SessionStart", "UserPromptSubmit", "PermissionRequest", "PostToolUse", "Stop", "Interrupt"] as const;

/**
 * The mark (OSC 7501) newer Codex (0.174) puts on its screen when it opens a folder it does not trust: "Open
 * restricted" is the first choice, so Enter keeps the folder untrusted and changes no saved trust.
 */
export const CODEX_FOLDER_SCREEN = /\x1b\]7501;state=blocked:app=codex:kind=permission:id=startup\/trust/;

/** Longest a PermissionRequest hook may wait (a card the person has not answered yet); the hub answers well before. */
const PERMISSION_TIMEOUT_S = 3600;
/** Codex lets an Interrupt hook run at most this long. */
const INTERRUPT_TIMEOUT_S = 3;

/** One word for sh -c: Codex runs a hook's command through the shell. */
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

function writePrivate(file: string, content: string): void {
  writeFileSync(file, content, { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    /* windows */
  }
}

/**
 * The folders Codex looks up the worktree's trust by: the worktree itself and, for a linked git worktree, the
 * repository it belongs to (Codex trusts a worktree by its main checkout).
 */
export function trustRoots(workspace: string): string[] {
  const roots = [workspace];
  try {
    const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(join(workspace, ".git"), "utf8"));
    if (m) {
      const gitdir = resolve(workspace, m[1].trim());
      // <main>/.git/worktrees/<name>, or where its commondir says
      const common = existsSync(join(gitdir, "commondir")) ? resolve(gitdir, readFileSync(join(gitdir, "commondir"), "utf8").trim()) : dirname(dirname(gitdir));
      const main = dirname(common);
      if (isAbsolute(main) && main !== workspace) roots.push(main);
    }
  } catch {
    /* not a linked worktree */
  }
  return roots;
}

export function codexInteractiveLaunch(o: CodexInteractiveLaunch): { argv: string[]; env: Record<string, string>; cwd: string } {
  const dir = join(o.stateDir, "sessions", o.sessionId.replace(/[^\w-]/g, "_"));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tokenFile = join(dir, "token");
  writePrivate(tokenFile, o.mcp.token);
  const asOptions = {
    sessionId: o.sessionId,
    workspace: o.workspace,
    mcp: o.mcp,
    systemPrompt: o.systemPrompt,
    env: o.env,
    ...(o.effort ? { effort: o.effort } : {}),
    ...(o.confine ? { confine: o.confine } : {}),
    ...(o.connections?.length ? { connections: o.connections } : {}),
  } as BrainSessionOptions;
  const hook = (event: string) => {
    const timeout = event === "PermissionRequest" ? PERMISSION_TIMEOUT_S : event === "Interrupt" ? INTERRUPT_TIMEOUT_S : undefined;
    const command = [...o.hookCommand, event].map(quote).join(" ");
    return `hooks.${event}=[{matcher="*",hooks=[{type="command",command=${tomlString(command)}${timeout ? `,timeout=${timeout}` : ""}}]}]`;
  };
  const config = [
    ...codexConfig(asOptions, o.policy ?? {}, tokenFile),
    // The agent's prompt, beside Codex's own instructions (headless sessions write it into AGENTS.md instead).
    `developer_instructions=${tomlString(o.systemPrompt)}`,
    // A table, not a dotted key: a path's quotes would not survive `-c`'s dotted keys.
    `projects={${trustRoots(o.workspace).map((r) => `${tomlString(r)}={trust_level="untrusted"}`).join(",")}}`,
    ...CODEX_HOOK_EVENTS.map(hook),
  ];
  const env = childEnv(process.env, {
    ...o.env,
    ...confinedProxyEnv(asOptions),
    PIOMIO_URL: o.mcp.url,
    PIOMIO_TOKEN_FILE: tokenFile,
    PIOMIO_HOOK_DIR: dir,
  });
  // A script (a wrapper, the tests' fake CLI) runs through this Node.
  const [file, pre] = resolveCommand(findOnPath(o.codexPath, env.PATH), []);
  const argv = [
    file,
    ...pre,
    ...(o.resumeCliSession ? ["resume"] : []),
    "--dangerously-bypass-hook-trust",
    "-C",
    o.workspace,
    ...config.flatMap((c) => ["-c", c]),
    ...(o.model ? ["-m", o.model] : []),
    // What follows is the session and the prompt, whatever they start with.
    "--",
    ...(o.resumeCliSession ? [o.resumeCliSession] : []),
    ...(o.firstPrompt ? [o.firstPrompt] : []),
  ];
  return { argv, env, cwd: o.workspace };
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** The text of a thread item's content list (UserMessage, AgentMessage). */
function contentText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content.map((c: any) => (typeof c?.text === "string" && (c.type === "text" || c.type === "Text") ? c.text : "")).join("");
}

/** A command as the person would type it: `["/bin/zsh", "-lc", "ls"]` is `ls`. */
function commandText(command: unknown): string {
  if (typeof command === "string") return command;
  if (!Array.isArray(command)) return "";
  const words = command.map(String);
  if (words.length === 3 && /(^|\/)(ba|z|da|k)?sh$/.test(words[0]) && /^-l?c$/.test(words[1])) return words[2];
  return words.join(" ");
}

function mcpResultText(it: any): string {
  const content = it.result?.content;
  if (Array.isArray(content)) return content.map((c: any) => (c?.type === "text" ? String(c.text ?? "") : `[${c?.type}]`)).join("\n");
  return String(it.error?.message ?? (it.result === undefined ? "" : JSON.stringify(it.result)));
}

/**
 * The conversation in Codex's rollout (~/.codex/sessions/…/rollout-*.jsonl), line by line: its finished thread items
 * (`event_msg` / `item_completed`: what the person and the agent said, commands, MCP calls, file changes, searches),
 * an older Codex's `user_message` / `agent_message` events, and each model request's tokens (`token_count`). One
 * reader per session: it remembers the model from the turn's context.
 */
export class CodexTranscript {
  model?: string;

  parse(line: string): TranscriptEntry[] {
    if (!line.trim()) return [];
    let o: any;
    try {
      o = JSON.parse(line);
    } catch {
      return [];
    }
    const p = o?.payload;
    if (!p || typeof p !== "object") return [];
    if (o.type === "turn_context" || o.type === "session_meta") {
      if (typeof p.model === "string" && p.model) this.model = p.model;
      return [];
    }
    if (o.type !== "event_msg") return [];
    switch (p.type) {
      case "item_completed":
        return this.item(p.item);
      // An older Codex: no thread items in its rollout.
      case "user_message":
        return typeof p.message === "string" && p.message.trim() ? [{ kind: "user", uuid: `u:${o.timestamp ?? ""}:${p.message.length}`, text: p.message }] : [];
      case "agent_message":
        return typeof p.message === "string" && p.message.trim() ? [{ kind: "assistant", uuid: `a:${o.timestamp ?? ""}:${p.message.length}`, text: p.message }] : [];
      case "token_count": {
        const u = p.info?.last_token_usage;
        const total = p.info?.total_token_usage?.total_tokens;
        if (!u || typeof total !== "number") return [];
        const cached = num(u.cached_input_tokens);
        // The total starts again when the session is resumed: with the time, each request is counted once.
        const id = `tokens:${o.timestamp ?? ""}:${total}`;
        return [
          {
            kind: "assistant",
            uuid: id,
            messageId: id,
            text: "",
            ...(this.model ? { model: this.model } : {}),
            // Codex counts cached input inside input_tokens.
            usage: { input: Math.max(0, num(u.input_tokens) - cached), output: num(u.output_tokens), cacheRead: cached, cacheWrite: num(u.cache_write_input_tokens) },
          },
        ];
      }
    }
    return [];
  }

  private item(it: any): TranscriptEntry[] {
    if (!it || typeof it !== "object" || typeof it.id !== "string") return [];
    const uuid = it.id;
    const id = it.id;
    switch (it.type) {
      case "UserMessage": {
        const text = contentText(it.content);
        return text.trim() ? [{ kind: "user", uuid, text }] : [];
      }
      case "AgentMessage": {
        const text = contentText(it.content) || (typeof it.text === "string" ? it.text : "");
        return text.trim() ? [{ kind: "assistant", uuid, text }] : [];
      }
      case "CommandExecution": {
        const exit = typeof it.exit_code === "number" ? it.exit_code : undefined;
        return [
          { kind: "tool", uuid, id, name: "shell", input: { command: commandText(it.command) } },
          { kind: "tool_result", uuid, id, text: String(it.aggregated_output ?? it.formatted_output ?? ""), isError: (exit !== undefined && exit !== 0) || it.status === "failed" },
        ];
      }
      case "McpToolCall":
      case "DynamicToolCall":
        return [
          { kind: "tool", uuid, id, name: codexToolName(it.server, it.tool), input: it.arguments ?? {} },
          { kind: "tool_result", uuid, id, text: mcpResultText(it), isError: it.status === "failed" || !!it.error },
        ];
      case "FileChange": {
        const changes = it.changes && typeof it.changes === "object" ? Object.entries(it.changes as Record<string, any>) : [];
        return [
          { kind: "tool", uuid, id, name: "apply_patch", input: { files: changes.map(([path]) => path) } },
          { kind: "tool_result", uuid, id, text: changes.map(([path, c]) => `${c?.type ?? "update"} ${path}`).join("\n"), isError: it.status === "failed" },
        ];
      }
      case "WebSearch":
        return [{ kind: "tool", uuid, id, name: "WebSearch", input: { query: it.query ?? it.action?.query ?? "" } }];
    }
    return [];
  }
}

/**
 * What a Codex PermissionRequest asks, in the names the hub decides headless Codex's approval requests by
 * (codex-app.ts approvalAnswer): a command, a file change, a tool of one of the person's MCP servers. `hub`: one of
 * the hub's own tools, which the hub gates itself.
 */
export function codexPermission(toolName: string, input: Record<string, unknown>, cwd?: string): { tool: string; input: Record<string, unknown> } | "hub" {
  if (toolName === "Bash" || toolName === "exec_command" || toolName === "shell" || toolName === "local_shell") {
    const command = commandText(input.command ?? input.cmd);
    const reason = typeof input.description === "string" ? input.description : typeof input.justification === "string" ? input.justification : undefined;
    return { tool: "codex.command", input: { command, ...(cwd ? { cwd } : {}), ...(reason ? { reason } : {}) } };
  }
  if (toolName === "apply_patch" || toolName === "Edit" || toolName === "Write") {
    const patch = typeof input.command === "string" ? input.command : typeof input.patch === "string" ? input.patch : typeof input.input === "string" ? input.input : "";
    const file = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/m.exec(patch)?.[1]?.trim() ?? (typeof input.file_path === "string" ? input.file_path : undefined);
    const path = file && cwd && !isAbsolute(file) ? resolve(cwd, file) : file;
    return { tool: "codex.fileChange", input: { ...(path ? { path } : cwd ? { grantRoot: cwd } : {}), ...(typeof input.description === "string" ? { reason: input.description } : {}) } };
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(toolName);
  if (mcp) return mcp[1] === "piomio" ? "hub" : { tool: codexToolName(mcp[1], mcp[2]), input };
  return { tool: `codex.${toolName || "tool"}`, input };
}
