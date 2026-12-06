// An interactive Claude Code's hooks (projects/cli-hooks.ts, POST /api/cli-hook): each tool gets the same decision as
// the headless CLI's permission prompt, an unanswered card ends in a refusal with its reason, a turn's end asks the
// task's starter, and the transcript's usage is counted once per API response.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Approval, Message } from "@piomio/shared";
import { freePort } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const textOf = (m: Message) => m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");

describe("Claude Code's hooks (integration)", () => {
  let hub: Hub;
  let token = "";
  let sessionId = "";
  let taskId = "";
  let ws = "";
  const hook = (event: string, input: Record<string, unknown> = {}, transcript?: string[]) => hub.cliHooks.handle(token, { event, input, ...(transcript ? { transcript } : {}) });
  const decisionOf = (out: unknown) => (out as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason?: string } }).hookSpecificOutput;
  const native = async (tool_name: string, input: unknown) => {
    const ctx = hub.gateway.contextFor(hub.store.getSession(sessionId)!, "c");
    const r = await hub.tools.get("native_permission")!.invoke({ tool_name, input, tool_use_id: "t1" }, ctx);
    return JSON.parse(r.content.map((c) => (c.type === "text" ? c.text : "")).join("")) as { behavior: string };
  };

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-clihooks-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    const main = hub.store.agentConversation("assistant");
    const task = hub.store.createTask({ agentId: "assistant", title: "Header", goal: "fix the header", background: false, createdBy: "user", parentConversationId: main.id, status: "running" });
    taskId = task.id;
    const s = hub.store.createSession({ conversationId: task.conversationId, taskId, agentId: "assistant", brainRef: "fake@local", background: false });
    token = s.token;
    sessionId = s.row.id;
    ws = hub.gateway.contextFor(s.row, "c").workspace;
    mkdirSync(ws, { recursive: true });
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("PreToolUse goes through the same decision as native_permission", async () => {
    const write = { file_path: join(ws, "a.md"), content: "x" };
    expect(decisionOf(await hook("PreToolUse", { tool_name: "Write", tool_input: write, tool_use_id: "toolu_1" })).permissionDecision).toBe("allow");
    expect((await native("Write", write)).behavior).toBe("allow");
    const secret = { file_path: join(homedir(), ".ssh", "id_rsa") };
    const denied = decisionOf(await hook("PreToolUse", { tool_name: "Read", tool_input: secret, tool_use_id: "toolu_2" }));
    expect(denied.permissionDecision).toBe("deny");
    expect(denied.permissionDecisionReason).toMatch(/Not allowed/);
    expect((await native("Read", secret)).behavior).toBe("deny");
    // The hub's own tools are gated by the hub itself.
    expect(decisionOf(await hook("PreToolUse", { tool_name: "mcp__piomio__memory_search", tool_input: {} })).permissionDecision).toBe("allow");
    expect(hub.approvals.list().length).toBe(0);
  });

  it("card expiry answers deny with a reason", async () => {
    hub.settings.update({ approvalMode: "ask" });
    const created = new Promise<Approval>((resolve) => {
      const off = hub.bus.on("approval.created", (a: Approval) => {
        off?.();
        resolve(a);
      });
    });
    const out = hook("PreToolUse", { tool_name: "Read", tool_input: { file_path: join(homedir(), "Documents", "plan.md") }, tool_use_id: "toolu_3" });
    const a = await created;
    expect(hub.store.getTask(taskId)!.status).toBe("waiting_approval");
    hub.approvals.expire(a.id, "timeout");
    const d = decisionOf(await out);
    expect(d.permissionDecision).toBe("deny");
    expect(d.permissionDecisionReason).toMatch(/plan\.md/);
    expect(hub.store.getTask(taskId)!.status).toBe("running");
  });

  it("Stop marks the task waiting with the turn-ended question", async () => {
    await hook("UserPromptSubmit", { prompt: "go" });
    expect(hub.store.getTask(taskId)!.status).toBe("running");
    await hook("Stop", {});
    const t = hub.store.getTask(taskId)!;
    expect(t.status).toBe("waiting_input");
    expect(t.question).toMatch(/turn/i);
    // The person hears it (a notification with what the CLI said last); no agent takes a model turn for it.
    const starter = hub.store.listMessages(t.parentConversationId!, { limit: 50 }).map(textOf).join("\n");
    expect(starter).not.toContain(`Task ${taskId}`);
    expect(hub.runner.isRunning(t.parentConversationId!)).toBe(false);
    const n = hub.notifier.list(50).find((x) => x.taskId === taskId)!;
    expect(n.title).toContain(t.title);
    await hook("UserPromptSubmit", { prompt: "more" });
    expect(hub.store.getTask(taskId)!).toMatchObject({ status: "running" });
    expect(hub.store.getTask(taskId)!.question).toBeUndefined();
  });

  it("transcript usage records spend once per entry", async () => {
    const usage = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 0 };
    const line = (uuid: string, content: unknown[]) => JSON.stringify({ type: "assistant", uuid, message: { id: "msg_1", model: "claude-haiku-5-5", role: "assistant", content, usage } });
    const lines = [line("u1", [{ type: "text", text: "Looking." }]), line("u2", [{ type: "tool_use", id: "toolu_9", name: "Bash", input: { command: "ls" } }])];
    await hook("PostToolUse", {}, lines);
    // Shipped again (a retried hook): nothing doubles.
    await hook("PostToolUse", {}, lines);
    const n = (hub.db.prepare("select count(*) as n, sum(output) as out from spend where session_id = ?").get(sessionId) as { n: number; out: number });
    expect(n).toEqual({ n: 1, out: 5 });
    const t = hub.store.getTask(taskId)!;
    const said = hub.store.listMessages(t.conversationId, { limit: 50 }).filter((m) => m.role === "assistant" && m.parts.every((p) => p.type !== "approval"));
    expect(said.length).toBe(1);
    expect(said[0].parts.map((p) => p.type)).toEqual(["text", "tool_call"]);
  });

  it("a turn's last words reach the chat at Stop, though the CLI writes them to the transcript only later; never twice", async () => {
    const line = (uuid: string, content: unknown[]) => JSON.stringify({ type: "assistant", uuid, message: { id: `msg_${uuid}`, role: "assistant", content } });
    const t = hub.store.getTask(taskId)!;
    const assistant = () => hub.store.listMessages(t.conversationId, { limit: 100 }).filter((m) => m.role === "assistant");
    const count = (s: string) => assistant().filter((m) => textOf(m).includes(s)).length;

    await hook("UserPromptSubmit", { prompt: "fix it" });
    await hook("PostToolUse", {}, [line("w1", [{ type: "tool_use", id: "toolu_w1", name: "Edit", input: {} }])]);
    // Claude Code runs Stop before it writes the final line: the transcript shipped with Stop lacks it.
    await hook("Stop", { last_assistant_message: "Fixed the header." });
    expect(count("Fixed the header.")).toBe(1);
    expect(assistant().some((m) => m.status === "streaming")).toBe(false);
    // The line itself comes with the next hook (an idle notification a minute later).
    await hook("Notification", { message: "Claude is waiting for your input" }, [line("w2", [{ type: "text", text: "Fixed the header." }])]);
    expect(count("Fixed the header.")).toBe(1);
    expect(assistant().some((m) => m.status === "streaming")).toBe(false);

    // When the line did make it in time, Stop adds nothing of its own.
    await hook("UserPromptSubmit", { prompt: "and the footer" });
    await hook("Stop", { last_assistant_message: "Footer too." }, [line("w3", [{ type: "text", text: "Footer too." }])]);
    expect(count("Footer too.")).toBe(1);
  });

  it("bad token → 401", async () => {
    const r = await fetch(`http://127.0.0.1:${hub.config.port}/api/cli-hook`, {
      method: "POST",
      headers: { authorization: "Bearer nope", "content-type": "application/json" },
      body: JSON.stringify({ event: "Stop", input: {} }),
    });
    expect(r.status).toBe(401);
    const ok = await fetch(`http://127.0.0.1:${hub.config.port}/api/cli-hook`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ event: "SessionEnd", input: {} }),
    });
    expect(ok.status).toBe(200);
  });

  describe("Codex's hooks", () => {
    let cx = { token: "", sessionId: "", taskId: "", ws: "" };
    const codexHook = (event: string, input: Record<string, unknown> = {}, transcript?: string[]) => hub.cliHooks.handle(cx.token, { event, input, ...(transcript ? { transcript } : {}) });
    const behavior = (out: unknown) => (out as { hookSpecificOutput: { hookEventName: string; decision: { behavior: string; message?: string } } }).hookSpecificOutput;
    const rollout = readFileSync(join(import.meta.dirname, "..", "..", "brains-cli", "test", "fixtures", "codex-rollout.jsonl"), "utf8").split("\n").filter(Boolean);

    beforeAll(() => {
      hub.settings.update({ approvalMode: "auto" });
      const main = hub.store.agentConversation("assistant");
      const task = hub.store.createTask({ agentId: "assistant", title: "Footer", goal: "fix the footer", background: false, createdBy: "user", parentConversationId: main.id, status: "running" });
      const s = hub.store.createSession({ conversationId: task.conversationId, taskId: task.id, agentId: "assistant", brainRef: "codex@local", background: false });
      cx = { token: s.token, sessionId: s.row.id, taskId: task.id, ws: hub.gateway.contextFor(s.row, "c").workspace };
      mkdirSync(cx.ws, { recursive: true });
    });

    it("PermissionRequest is decided as headless Codex's approval requests are; PreToolUse is not Codex's gate", async () => {
      const inside = behavior(await codexHook("PermissionRequest", { tool_name: "apply_patch", cwd: cx.ws, tool_input: { command: "*** Begin Patch\n*** Add File: notes.md\n+x\n*** End Patch" } }));
      expect(inside).toEqual({ hookEventName: "PermissionRequest", decision: { behavior: "allow" } });
      const secret = behavior(await codexHook("PermissionRequest", { tool_name: "apply_patch", cwd: cx.ws, tool_input: { command: `*** Begin Patch\n*** Update File: ${join(homedir(), ".ssh", "config")}\n*** End Patch` } }));
      expect(secret.decision.behavior).toBe("deny");
      expect(secret.decision.message).toBeTruthy();
      expect(behavior(await codexHook("PermissionRequest", { tool_name: "mcp__piomio__task_tell", tool_input: { text: "x" } })).decision.behavior).toBe("allow");
      // Codex's sandbox and approvals gate its tools: the hub does not decide each one again.
      expect(await codexHook("PreToolUse", { tool_name: "Bash", tool_input: { command: "cat ~/.ssh/id_rsa" } })).toEqual({});
      // Claude Code's PermissionRequest is not where the hub answers it.
      expect(await hook("PermissionRequest", { tool_name: "Bash", tool_input: { command: "ls" } })).toEqual({});
    });

    it("the rollout becomes the task's chat, each request's tokens are counted once, and Stop ends the turn", async () => {
      await codexHook("SessionStart", { session_id: "01a24bf6-3928-7231-b82f-014aa596b7cc", source: "startup" });
      await codexHook("UserPromptSubmit", { prompt: "go" });
      await codexHook("PostToolUse", {}, rollout.slice(0, 7));
      await codexHook("Stop", { last_assistant_message: "Done. PINEAPPLE" }, rollout.slice(7, 11));
      // Shipped again (a retried hook): nothing doubles.
      await codexHook("PostToolUse", {}, rollout.slice(0, 11));
      const t = hub.store.getTask(cx.taskId)!;
      expect(t.status).toBe("waiting_input");
      const msgs = hub.store.listMessages(t.conversationId, { limit: 50 });
      expect(msgs.filter((m) => m.role === "user").map(textOf)).toEqual([expect.stringContaining("Create a file b.txt")]);
      const said = msgs.filter((m) => m.role === "assistant");
      expect(said.length).toBe(1);
      expect(said[0].parts.map((p) => p.type)).toEqual(["text", "tool_call", "tool_result", "text"]);
      expect(said[0].parts[1]).toMatchObject({ type: "tool_call", name: "shell", input: { command: "printf 'x' > b.txt" } });
      expect(textOf(said[0]).match(/PINEAPPLE/g)?.length).toBe(1);
      const spend = hub.db.prepare("select count(*) as n, sum(output) as out from spend where session_id = ?").get(cx.sessionId) as { n: number; out: number };
      expect(spend).toEqual({ n: 2, out: 215 });
      // The person's next words start a turn; Esc in the terminal ends it.
      await codexHook("UserPromptSubmit", { prompt: "more" });
      expect(hub.store.getTask(cx.taskId)!.status).toBe("running");
      await codexHook("Interrupt", {});
      expect(hub.store.getTask(cx.taskId)!.status).toBe("waiting_input");
    });
  });
});
