// Claude Code in a terminal (claude-interactive.ts): the session folder and command line a project task's PTY starts
// it with (sandbox, the hub's hooks, the hub's MCP server, the agent's prompt), and its transcript read back.
import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeInteractiveLaunch, parseClaudeTranscriptLine } from "../src/index.ts";

const launch = (over: Record<string, unknown> = {}) => {
  const stateDir = mkdtempSync(join(tmpdir(), "owl-cci-"));
  const workspace = mkdtempSync(join(tmpdir(), "owl-cci-ws-"));
  const r = claudeInteractiveLaunch({
    sessionId: "s_abc",
    stateDir,
    claudePath: "/usr/local/bin/claude",
    workspace,
    mcp: { url: "http://127.0.0.1:8080/mcp", token: "tok-secret", bridgeCommand: ["node", "bridge.ts"] },
    systemPrompt: "You are Dev.",
    hookCommand: ["/usr/bin/node", "/opt/piomio hook.ts"],
    model: "opus",
    effort: "high",
    env: { HTTPS_PROXY: "http://tok:x@127.0.0.1:8089", HOME: "/home/me" },
    confine: { denyRead: ["/home/me/.ssh"], allowRead: [], allowWrite: [workspace], network: { allowedDomains: ["*"] } },
    firstPrompt: "Task: fix the header",
    ...over,
  });
  return { ...r, stateDir, workspace, dir: join(stateDir, "sessions", "s_abc") };
};

describe("claudeInteractiveLaunch", () => {
  it("argv and settings carry sandbox, hooks, mcp and prompt", () => {
    const l = launch();
    expect(l.cwd).toBe(l.workspace);
    expect(l.argv[0]).toBe("/usr/local/bin/claude");
    const arg = (flag: string) => l.argv[l.argv.indexOf(flag) + 1];
    expect(arg("--settings")).toBe(join(l.dir, "settings.json"));
    expect(arg("--mcp-config")).toBe(join(l.dir, "mcp.json"));
    expect(l.argv).toContain("--strict-mcp-config");
    expect(arg("--append-system-prompt-file")).toBe(join(l.dir, "prompt.md"));
    expect(arg("--model")).toBe("opus");
    expect(arg("--effort")).toBe("high");
    expect(l.argv.at(-1)).toBe("Task: fix the header");
    expect(l.argv).not.toContain("-p");
    expect(readFileSync(join(l.dir, "prompt.md"), "utf8")).toBe("You are Dev.");
    // The token is in a 0600 file, never on the command line or in the environment.
    expect(JSON.stringify(l.argv)).not.toContain("tok-secret");
    expect(Object.values(l.env).join(" ")).not.toContain("tok-secret");
    expect(readFileSync(join(l.dir, "token"), "utf8")).toBe("tok-secret");
    expect(statSync(join(l.dir, "token")).mode & 0o777).toBe(0o600);
    const mcp = JSON.parse(readFileSync(join(l.dir, "mcp.json"), "utf8"));
    expect(mcp.mcpServers.piomio).toMatchObject({ command: "node", args: ["bridge.ts"], env: { PIOMIO_URL: "http://127.0.0.1:8080/mcp", PIOMIO_TOKEN_FILE: join(l.dir, "token") } });
    const settings = JSON.parse(readFileSync(join(l.dir, "settings.json"), "utf8"));
    expect(settings.sandbox).toMatchObject({ enabled: true, failIfUnavailable: true, filesystem: { denyRead: ["/home/me/.ssh"] } });
    for (const event of ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "Notification", "Stop", "SessionEnd"]) {
      const hook = settings.hooks[event][0].hooks[0];
      expect(hook.type).toBe("command");
      expect(hook.command).toBe(`'/usr/bin/node' '/opt/piomio hook.ts' '${event}'`);
    }
    expect(settings.hooks.PreToolUse[0]).toMatchObject({ matcher: "*", hooks: [{ timeout: 3600 }] });
    expect(l.env).toMatchObject({ DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1", PIOMIO_URL: "http://127.0.0.1:8080/mcp", PIOMIO_TOKEN_FILE: join(l.dir, "token"), PIOMIO_HOOK_DIR: l.dir });
    expect(l.env.HTTPS_PROXY).toBe("http://tok:x@127.0.0.1:8089");
  });

  it("resumes the CLI's own session, and starts with no prompt when there is none", () => {
    const l = launch({ resumeCliSession: "5e957cf1-246d-4cc0-a7c8-3930de8961df", firstPrompt: undefined, model: undefined, effort: undefined });
    expect(l.argv[l.argv.indexOf("--resume") + 1]).toBe("5e957cf1-246d-4cc0-a7c8-3930de8961df");
    expect(l.argv).not.toContain("--model");
    expect(l.argv.at(-1)).toBe("5e957cf1-246d-4cc0-a7c8-3930de8961df");
  });
});

describe("parseClaudeTranscriptLine", () => {
  it("parses a real transcript sample", () => {
    const lines = readFileSync(join(import.meta.dirname, "fixtures", "claude-transcript.jsonl"), "utf8").split("\n");
    const entries = lines.flatMap(parseClaudeTranscriptLine);
    expect(entries.map((e) => e.kind)).toEqual(["user", "assistant", "tool", "tool_result", "assistant"]);
    expect(entries[0]).toMatchObject({ kind: "user", text: "Run the bash command: echo hello. Then answer in one short sentence." });
    expect(entries[1]).toMatchObject({ kind: "assistant", text: "", model: "claude-haiku-5-5", messageId: "msg_011CgqjHcK9AppYV3sTj58d9" });
    expect(entries[2]).toMatchObject({ kind: "tool", id: "toolu_012oMTvbrufoLsBpxy2zH72V", name: "Bash", input: { command: "echo hello" } });
    expect(entries[3]).toMatchObject({ kind: "tool_result", id: "toolu_012oMTvbrufoLsBpxy2zH72V", text: "hello", isError: false });
    const last = entries[4];
    expect(last.kind === "assistant" && last.text).toContain("hello");
    expect(last.kind === "assistant" && last.usage).toMatchObject({ input: expect.any(Number), output: expect.any(Number), cacheRead: expect.any(Number), cacheWrite: expect.any(Number) });
    expect(new Set(entries.map((e) => e.uuid)).size).toBe(4);
  });

  it("ignores what is not a line of the conversation", () => {
    expect(parseClaudeTranscriptLine("")).toEqual([]);
    expect(parseClaudeTranscriptLine("{not json")).toEqual([]);
    expect(parseClaudeTranscriptLine(JSON.stringify({ type: "summary", summary: "x" }))).toEqual([]);
    expect(parseClaudeTranscriptLine(JSON.stringify({ type: "user", uuid: "u", isMeta: true, message: { role: "user", content: "caveat" } }))).toEqual([]);
    expect(parseClaudeTranscriptLine(JSON.stringify({ type: "assistant", uuid: "a", isSidechain: true, message: { content: [{ type: "text", text: "sub-agent" }] } }))).toEqual([]);
  });
});
