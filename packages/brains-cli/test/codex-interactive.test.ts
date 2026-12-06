// Codex in a terminal (codex-interactive.ts): the command line a project task's PTY starts its TUI with (the headless
// session's config, the hub's hooks, the agent's prompt, an untrusted worktree), its rollout read back, and what its
// PermissionRequest asks in the hub's terms.
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CodexTranscript, codexInteractiveLaunch, codexPermission, trustRoots } from "../src/index.ts";

const launch = (over: Record<string, unknown> = {}) => {
  const stateDir = mkdtempSync(join(tmpdir(), "owl-cxi-"));
  const workspace = mkdtempSync(join(tmpdir(), "owl-cxi-ws-"));
  const r = codexInteractiveLaunch({
    sessionId: "s_abc",
    stateDir,
    codexPath: "/usr/local/bin/codex",
    workspace,
    mcp: { url: "http://127.0.0.1:8080/mcp", token: "tok-secret", bridgeCommand: ["node", "bridge.ts"] },
    systemPrompt: 'You are Dev.\nSay "hi".',
    hookCommand: ["/usr/bin/node", "/opt/piomio hook.ts"],
    model: "gpt-5.6-sol",
    effort: "high",
    env: { HTTPS_PROXY: "http://tok:x@127.0.0.1:8089", HOME: "/home/me" },
    confine: { denyRead: ["/home/me/.ssh"], allowRead: [], allowWrite: [workspace], permissionTool: "native_permission", network: { allowedDomains: ["*"] } },
    policy: { sandbox: () => "danger-full-access" },
    firstPrompt: "--Task: fix the header",
    ...over,
  });
  const configs = r.argv.flatMap((a, i) => (r.argv[i - 1] === "-c" ? [a] : []));
  return { ...r, stateDir, workspace, configs, dir: join(stateDir, "sessions", "s_abc") };
};

describe("codexInteractiveLaunch", () => {
  it("starts the TUI in the worktree with the hub's server, sandbox, hooks, prompt and an untrusted folder", () => {
    const l = launch();
    expect(l.cwd).toBe(l.workspace);
    expect(l.argv[0]).toBe("/usr/local/bin/codex");
    expect(l.argv).not.toContain("exec");
    expect(l.argv).not.toContain("resume");
    expect(l.argv).toContain("--dangerously-bypass-hook-trust");
    expect(l.argv[l.argv.indexOf("-C") + 1]).toBe(l.workspace);
    expect(l.argv[l.argv.indexOf("-m") + 1]).toBe("gpt-5.6-sol");
    // The prompt comes after `--`: one that starts with dashes is not taken for an option.
    expect(l.argv.slice(-2)).toEqual(["--", "--Task: fix the header"]);
    // The headless session's config: the hub's MCP server with its token in a file, the hub answers approvals,
    // the permission profile, the fast tier off.
    expect(l.configs).toContain(`mcp_servers.piomio.env={PIOMIO_URL="http://127.0.0.1:8080/mcp",PIOMIO_TOKEN_FILE=${JSON.stringify(join(l.dir, "token"))}}`);
    expect(l.configs).toContain(`approval_policy="on-request"`);
    expect(l.configs).toContain(`default_permissions="piomio"`);
    expect(l.configs).toContain(`permissions.piomio.extends=":workspace"`);
    expect(l.configs.find((c) => c.startsWith("permissions.piomio.filesystem="))).toContain(`"/home/me/.ssh"="deny"`);
    expect(l.configs).toContain("features.fast_mode=false");
    expect(l.configs).toContain("features.plugins=false");
    expect(l.configs).toContain(`model_reasoning_effort="high"`);
    expect(l.configs).toContain(`developer_instructions="You are Dev.\\nSay \\"hi\\"."`);
    expect(l.configs).toContain(`projects={${JSON.stringify(l.workspace)}={trust_level="untrusted"}}`);
    for (const event of ["SessionStart", "UserPromptSubmit", "PermissionRequest", "PostToolUse", "Stop", "Interrupt"]) {
      const hook = l.configs.find((c) => c.startsWith(`hooks.${event}=`));
      expect(hook).toContain(`command=${JSON.stringify(`'/usr/bin/node' '/opt/piomio hook.ts' '${event}'`)}`);
    }
    expect(l.configs.find((c) => c.startsWith("hooks.PreToolUse="))).toBeUndefined();
    expect(l.configs.find((c) => c.startsWith("hooks.PermissionRequest="))).toContain("timeout=3600");
    // The token is in a 0600 file, never on the command line or in the environment.
    expect(JSON.stringify(l.argv)).not.toContain("tok-secret");
    expect(Object.values(l.env).join(" ")).not.toContain("tok-secret");
    expect(readFileSync(join(l.dir, "token"), "utf8")).toBe("tok-secret");
    expect(statSync(join(l.dir, "token")).mode & 0o777).toBe(0o600);
    expect(l.env).toMatchObject({ PIOMIO_URL: "http://127.0.0.1:8080/mcp", PIOMIO_TOKEN_FILE: join(l.dir, "token"), PIOMIO_HOOK_DIR: l.dir, HOME: "/home/me" });
    // Nothing of the hub's is written into the worktree (headless Codex's AGENTS.md).
    expect(() => statSync(join(l.workspace, "AGENTS.md"))).toThrow();
  });

  it("resumes the CLI's own session, unconfined it asks nobody, and key mode reaches the gateway", () => {
    const l = launch({
      resumeCliSession: "01a24bf6-3928-7231-b82f-014aa596b7cc",
      firstPrompt: "Carry on",
      model: undefined,
      confine: undefined,
      policy: { sandbox: () => "workspace-write", extraConfig: () => [`model_provider="piomio"`] },
    });
    expect(l.argv[1]).toBe("resume");
    expect(l.argv.slice(-3)).toEqual(["--", "01a24bf6-3928-7231-b82f-014aa596b7cc", "Carry on"]);
    expect(l.argv).not.toContain("-m");
    expect(l.configs).toContain(`approval_policy="never"`);
    expect(l.configs).toContain(`sandbox_mode="workspace-write"`);
    expect(l.configs).toContain(`model_provider="piomio"`);
  });

  it("marks a linked worktree's repository untrusted too", () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "owl-cxi-git-")));
    const repo = join(base, "site");
    mkdirSync(repo);
    const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, stdio: "pipe" });
    git(repo, "init", "-q", "-b", "main");
    writeFileSync(join(repo, "a.txt"), "a");
    git(repo, "add", "-A");
    git(repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "a");
    const wt = join(base, "wt");
    git(repo, "worktree", "add", "-q", "-b", "task", wt);
    expect(trustRoots(wt)).toEqual([wt, repo]);
    expect(trustRoots(repo)).toEqual([repo]);
  });
});

describe("CodexTranscript", () => {
  it("reads a real rollout: what was said, commands, tools, file changes and each request's tokens", () => {
    const r = new CodexTranscript();
    const lines = readFileSync(join(import.meta.dirname, "fixtures", "codex-rollout.jsonl"), "utf8").split("\n");
    const entries = lines.flatMap((l) => r.parse(l));
    expect(entries.map((e) => (e.kind === "assistant" && e.usage ? "usage" : e.kind))).toEqual([
      "user",
      "assistant",
      "tool",
      "tool_result",
      "usage",
      "assistant",
      "usage",
      "user",
      "tool",
      "tool_result",
      "tool",
      "tool_result",
      "assistant",
      "usage",
    ]);
    expect(entries[0]).toMatchObject({ kind: "user", uuid: "01a24bf6-4bfd-7ea2-84a9-fd3e325eca93", text: expect.stringContaining("Create a file b.txt") });
    expect(entries[1]).toMatchObject({ kind: "assistant", text: "I’m creating `b.txt` with the requested content using an escalated shell command." });
    expect(entries[2]).toMatchObject({ kind: "tool", id: "exec-62e15e1d-050d-4236-a38c-795a81462c1d", name: "shell", input: { command: "printf 'x' > b.txt" } });
    expect(entries[3]).toMatchObject({ kind: "tool_result", text: "", isError: false });
    // Cached input is part of Codex's input_tokens.
    expect(entries[6]).toMatchObject({ kind: "assistant", text: "", model: "gpt-5.6-luna", usage: { input: 380, cacheRead: 21120, output: 38, cacheWrite: 0 } });
    expect(entries[8]).toMatchObject({ kind: "tool", name: "task_status", input: { taskId: "t_1", last: 5 } });
    expect(entries[9]).toMatchObject({ kind: "tool_result", text: "Task t_1: working", isError: false });
    expect(entries[10]).toMatchObject({ kind: "tool", name: "apply_patch", input: { files: ["/work/site/chat/socket.ts"] } });
    expect(entries[11]).toMatchObject({ kind: "tool_result", text: "update /work/site/chat/socket.ts" });
    expect(entries[12]).toMatchObject({ kind: "assistant", text: "`b.txt` PINEAPPLE" });
    // Each request once, also after a resume starts the totals again.
    const usage = entries.filter((e) => e.kind === "assistant" && e.usage).map((e) => e.uuid);
    expect(new Set(usage).size).toBe(3);
  });

  it("reads an older Codex's messages and skips the rest", () => {
    const r = new CodexTranscript();
    expect(r.parse(JSON.stringify({ timestamp: "t1", type: "event_msg", payload: { type: "user_message", message: "Hello" } }))).toEqual([{ kind: "user", uuid: "u:t1:5", text: "Hello" }]);
    expect(r.parse(JSON.stringify({ timestamp: "t2", type: "event_msg", payload: { type: "agent_message", message: "Hi" } }))).toEqual([{ kind: "assistant", uuid: "a:t2:2", text: "Hi" }]);
    expect(r.parse(JSON.stringify({ type: "response_item", payload: { type: "message", role: "developer", content: [] } }))).toEqual([]);
    expect(r.parse("not json")).toEqual([]);
    expect(r.parse("")).toEqual([]);
  });
});

describe("codexPermission", () => {
  it("asks in the hub's names for headless Codex's approval requests", () => {
    expect(codexPermission("Bash", { command: "printf 'x' > b.txt", description: "May I create b.txt?" }, "/work/site")).toEqual({
      tool: "codex.command",
      input: { command: "printf 'x' > b.txt", cwd: "/work/site", reason: "May I create b.txt?" },
    });
    expect(codexPermission("apply_patch", { command: "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-a\n+b\n*** End Patch" }, "/work/site")).toEqual({
      tool: "codex.fileChange",
      input: { path: "/work/site/src/a.ts" },
    });
    expect(codexPermission("mcp__piomio__task_tell", { text: "x" })).toBe("hub");
    expect(codexPermission("mcp__linear__create_issue", { title: "x" })).toEqual({ tool: "mcp__linear__create_issue", input: { title: "x" } });
    expect(codexPermission("view_image", { path: "/x.png" })).toEqual({ tool: "codex.view_image", input: { path: "/x.png" } });
  });
});
