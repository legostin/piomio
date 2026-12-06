// piomio-hook (hook.ts): ships each transcript line once (whole lines only), prints the hub's PreToolUse answer, and
// refuses the tool when the hub cannot be reached.
import { describe, expect, it } from "vitest";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hookUrl, runHook, transcriptSince } from "../src/hook.ts";

const session = () => {
  const dir = mkdtempSync(join(tmpdir(), "owl-hook-"));
  writeFileSync(join(dir, "token"), "tok\n");
  const transcript = join(dir, "t.jsonl");
  writeFileSync(transcript, "");
  return { dir, transcript, env: { PIOMIO_URL: "http://127.0.0.1:1/mcp", PIOMIO_TOKEN_FILE: join(dir, "token"), PIOMIO_HOOK_DIR: dir } };
};

describe("piomio-hook", () => {
  it("talks to the hub's hook address", () => {
    expect(hookUrl("http://127.0.0.1:8080/mcp").href).toBe("http://127.0.0.1:8080/api/cli-hook");
    expect(hookUrl("https://hub.example.ts.net/mcp/").href).toBe("https://hub.example.ts.net/api/cli-hook");
  });

  it("ships whole transcript lines once, and the rest with the next call", async () => {
    const s = session();
    const sent: { url: string; token: string; body: any }[] = [];
    const post = async (url: URL, token: string, body: string) => {
      sent.push({ url: url.href, token, body: JSON.parse(body) });
      return { status: 200, text: "{}" };
    };
    appendFileSync(s.transcript, '{"a":1}\n{"b":2}\n{"c":');
    const stdin = JSON.stringify({ session_id: "x", transcript_path: s.transcript, tool_response: "big output" });
    expect(await runHook({ event: "PostToolUse", stdin, env: s.env, post })).toBe("");
    expect(sent[0]).toMatchObject({ url: "http://127.0.0.1:1/api/cli-hook", token: "tok", body: { event: "PostToolUse", transcript: ['{"a":1}', '{"b":2}'] } });
    expect(sent[0].body.input.tool_response).toBeUndefined();
    appendFileSync(s.transcript, "3}\n");
    await runHook({ event: "Stop", stdin, env: s.env, post });
    expect(sent[1].body.transcript).toEqual(['{"c":3}']);
    await runHook({ event: "Stop", stdin, env: s.env, post });
    expect(sent[2].body.transcript).toEqual([]);
    expect(JSON.parse(readFileSync(join(s.dir, "transcript.offset"), "utf8"))[s.transcript]).toBe(readFileSync(s.transcript).length);
  });

  it("does not move past lines the hub did not take", async () => {
    const s = session();
    appendFileSync(s.transcript, '{"a":1}\n');
    const stdin = JSON.stringify({ transcript_path: s.transcript });
    expect(await runHook({ event: "PostToolUse", stdin, env: s.env, post: async () => ({ status: 503, text: "" }) })).toBe("");
    expect(transcriptSince(s.transcript, 0).lines).toEqual(['{"a":1}']);
    let shipped: string[] = [];
    await runHook({ event: "PostToolUse", stdin, env: s.env, post: async (_u, _t, b) => ((shipped = JSON.parse(b).transcript), { status: 200, text: "{}" }) });
    expect(shipped).toEqual(['{"a":1}']);
  });

  it("prints the hub's decision for a tool, and refuses it when the hub is unreachable", async () => {
    const s = session();
    const stdin = JSON.stringify({ tool_name: "Bash", tool_input: { command: "ls" } });
    const allow = { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "allow" } };
    expect(JSON.parse(await runHook({ event: "PreToolUse", stdin, env: s.env, post: async () => ({ status: 200, text: JSON.stringify(allow) }) }))).toEqual(allow);
    const down = JSON.parse(await runHook({ event: "PreToolUse", stdin, env: s.env }));
    expect(down.hookSpecificOutput).toMatchObject({ hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("does not run") });
    expect(await runHook({ event: "Stop", stdin, env: s.env })).toBe("");
    const refused = JSON.parse(await runHook({ event: "PreToolUse", stdin, env: s.env, post: async () => ({ status: 401, text: '{"error":"x"}' }) }));
    expect(refused.hookSpecificOutput.permissionDecision).toBe("deny");
  });

  it("refuses what Codex asks permission for when the hub is unreachable, in Codex's PermissionRequest form", async () => {
    const s = session();
    const stdin = JSON.stringify({ tool_name: "Bash", tool_input: { command: "touch b.txt" } });
    const allow = { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } };
    expect(JSON.parse(await runHook({ event: "PermissionRequest", stdin, env: s.env, post: async () => ({ status: 200, text: JSON.stringify(allow) }) }))).toEqual(allow);
    const down = JSON.parse(await runHook({ event: "PermissionRequest", stdin, env: s.env }));
    expect(down).toEqual({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: expect.stringContaining("does not run") } } });
  });
});
