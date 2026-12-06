// A project task on Claude Code runs the real CLI in a terminal in its worktree (runner.ts runTerminalTask): the
// person's words are typed into it once and their echo in the transcript is not shown twice; the CLI outlives a hub
// restart (its terminal is adopted again, the task stays running) and, once gone, starts again with --resume.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message, Project, Task } from "@piomio/shared";
import type { PtyOpen } from "@piomio/shared/pty";
import { freePort } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";
import { agentFromMarkdown } from "../src/agents.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const fakeClaude = join(import.meta.dirname, "..", "..", "brains-cli", "test", "fixtures", "fake-claude.mjs");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const textOf = (m: Message) => m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");
const dec = (d: Uint8Array) => Buffer.from(d).toString("utf8");

async function until<T>(fn: () => T | undefined | false | Promise<T | undefined | false>, what: string, timeoutMs = 15_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await fn();
    if (v) return v as T;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** piomio-pty as the hub sees it: records what opens and what is typed; its sessions outlive a hub. */
function fakePty() {
  const exitFns = new Set<(sid: string, code: number) => void>();
  const sessions = new Map<string, { running: boolean; exitCode?: number }>();
  const opened: PtyOpen[] = [];
  const written: Array<{ sid: string; text: string }> = [];
  const pty = {
    opened,
    written,
    sessions,
    isClosed: false,
    async open(o: PtyOpen) {
      opened.push(o);
      sessions.set(o.sid, { running: true });
      return { pid: 7 };
    },
    async write(sid: string, d: Uint8Array) {
      written.push({ sid, text: dec(d) });
    },
    async resize() {},
    async kill(sid: string) {
      pty.exit(sid, 143);
    },
    async list() {
      return [...sessions].map(([sid, s]) => ({ sid, pid: 7, running: s.running, exitCode: s.exitCode }));
    },
    async attach() {
      return { scrollback: new Uint8Array(), end: 0 };
    },
    async detach() {},
    onData() {
      return () => {};
    },
    onExit(fn: (sid: string, code: number) => void) {
      exitFns.add(fn);
      return () => exitFns.delete(fn);
    },
    onClose() {
      return () => {};
    },
    close() {
      exitFns.clear();
    },
    /** The CLI ended there. */
    exit(sid: string, code: number) {
      sessions.set(sid, { running: false, exitCode: code });
      for (const f of exitFns) f(sid, code);
    },
  };
  return pty;
}

function repo(): string {
  const dir = join(realpathSync(mkdtempSync(join(tmpdir(), "owl-pterm-"))), "site");
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "README.md"), "hello\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  return dir;
}

describe("project tasks in a terminal (integration)", () => {
  const pty = fakePty();
  let config: ReturnType<typeof loadConfig>;
  let hub: Hub;
  let project: Project;
  let task: Task;

  const boot = async () => {
    hub = new Hub(config);
    // The hub's own piomio-pty: the fake (the real one is a Go binary).
    (hub.terminals as any).d.localPty = async () => pty;
    await hub.start();
    await until(() => hub.brains.has("claude-code@local") && hub.brains.has("fake@local"), "the brains");
    hub.plugins.setSettings("fakeclaude", { command: fakeClaude });
  };
  const get = (id: string) => hub.store.getTask(id)!;
  /** The hooks of the task's CLI, as piomio-hook posts them (the session's token from its folder). */
  const hook = (t: Task, event: string, input: Record<string, unknown> = {}, transcript?: string[]) => {
    const s = hub.store.activeSession(t.conversationId, t.agentId)!;
    const token = readFileSync(join(hub.config.dataDir, "terminals", "claude-code", "sessions", s.id, "token"), "utf8");
    return hub.cliHooks.handle(token, { event, input, ...(transcript ? { transcript } : {}) });
  };
  const typed = (sid: string) => pty.written.filter((w) => w.sid === sid).map((w) => w.text);

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-pterms-")), builtinPluginsDirs: [join(fixtures, "plugins"), join(fixtures, "terminal-plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    await boot();
    hub.saveAgent(agentFromMarkdown("dev", "---\nname: Dev\ndescription: Developer\nbrains: [claude-code@local]\ninitiative: 1\n---\nYou are Dev.", "user"), "user");
    hub.saveAgent(agentFromMarkdown("dev2", "---\nname: Dev2\ndescription: Developer\nbrains: [fake@local]\ninitiative: 1\n---\nYou are Dev2.", "user"), "user");
    project = await hub.projects.create({ name: "Site", machine: "local", path: repo() });
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("a project task on claude-code opens an agent terminal in its worktree", async () => {
    task = hub.runner.createTask({ agentId: "dev", title: "Fix the header", goal: "Make the header blue", background: false, createdBy: "user", projectId: project.id });
    const t = await until(() => get(task.id).terminalId && get(task.id), "its terminal");
    expect(t.status).toBe("running");
    const term = hub.terminals.get(t.terminalId!)!;
    expect(term).toMatchObject({ kind: "agent", taskId: t.id, projectId: project.id, status: "running", machine: "local" });
    const o = pty.opened.find((x) => x.sid === term.id)!;
    expect(o.cwd).toBe(t.worktree);
    expect(o.argv).toContain(fakeClaude);
    expect(o.argv).toContain("--settings");
    expect(o.argv).not.toContain("-p");
    expect(o.argv.at(-1)).toContain("Make the header blue");
    const settings = JSON.parse(readFileSync(o.argv[o.argv.indexOf("--settings") + 1], "utf8"));
    expect(settings.hooks.PreToolUse[0].hooks[0].command).toMatch(/hook-bin\.ts' 'PreToolUse'$/);
    expect(o.env.PIOMIO_URL).toBe(`${hub.config.internalUrl}/mcp`);
    // The CLI finds its login and itself as the brain plugin's headless sessions do.
    expect(o.env.HOME).toBe(hub.config.brainHome);
    for (const dir of [...hub.userPath.dirs(), ...hub.cliTools.binDirs()]) expect(o.env.PATH.split(":")).toContain(dir);
    // Nothing ran headless for it.
    expect(hub.store.listMessages(t.conversationId, { limit: 50 }).filter((m) => m.role === "assistant")).toEqual([]);
  });

  it("a CLI that says nothing after it opens (a question on its screen) puts its task to the person", async () => {
    (hub.runner as any).cliStartWaitMs = 300;
    try {
      const quiet = hub.runner.createTask({ agentId: "dev", title: "Quiet start", goal: "Hello", background: false, createdBy: "user", projectId: project.id });
      const waiting = await until(() => get(quiet.id).status === "waiting_input" && get(quiet.id), "the task to wait for the person");
      expect(waiting.question).toMatch(/terminal/i);
      expect(hub.notifier.list(50).some((n) => n.taskId === quiet.id)).toBe(true);
      // The person answered it in the terminal: the CLI's first hook puts the task back to work.
      await hook(waiting, "SessionStart", { session_id: "cli-quiet" });
      await hook(waiting, "UserPromptSubmit", { prompt: "Hello" });
      expect(get(quiet.id)).toMatchObject({ status: "running" });
      expect(get(quiet.id).question).toBeUndefined();
      hub.runner.cancelTask(quiet.id);
    } finally {
      (hub.runner as any).cliStartWaitMs = 20_000;
    }
  });

  it("a non-Claude brain runs headless in the worktree", async () => {
    const before = pty.opened.length;
    const t = hub.runner.createTask({ agentId: "dev2", title: "Where", goal: "WHERE?", background: false, createdBy: "user", projectId: project.id });
    const done = await until(() => ["done", "failed"].includes(get(t.id).status) && get(t.id), "the headless task");
    expect(done.status).toBe("done");
    expect(done.terminalId).toBeUndefined();
    const said = hub.store.listMessages(done.conversationId, { limit: 50 }).filter((m) => m.role === "assistant").map(textOf).join("\n");
    expect(said).toContain(`works in ${done.worktree}`);
    expect(pty.opened.length).toBe(before);
  });

  it("a chat message mid-turn is typed once and not echoed twice", async () => {
    const t = get(task.id);
    await hook(t, "SessionStart", { session_id: "cli-123" });
    await hook(t, "UserPromptSubmit", { prompt: "Make the header blue" });
    await hub.runner.userMessage(t.conversationId, "Use #0055ff");
    await until(() => typed(t.terminalId!).some((w) => w.includes("Use #0055ff")), "the words in the terminal");
    await sleep(200);
    expect(typed(t.terminalId!).filter((w) => w.includes("Use #0055ff"))).toEqual(["\x1b[200~Use #0055ff\x1b[201~"]);
    expect(typed(t.terminalId!)).toContain("\r");
    // The CLI writes what was typed into its transcript; the chat already has it.
    const echo = JSON.stringify({ type: "user", uuid: "u-echo", message: { role: "user", content: "Use #0055ff" } });
    // So is the first prompt the terminal started with.
    const first = pty.opened.find((x) => x.sid === t.terminalId)!.argv.at(-1)!;
    const goal = JSON.stringify({ type: "user", uuid: "u-goal", message: { role: "user", content: first } });
    const before = hub.store.listMessages(t.conversationId, { limit: 50 }).filter((m) => m.role === "user").length;
    await hook(t, "PostToolUse", {}, [goal, echo]);
    const users = hub.store.listMessages(t.conversationId, { limit: 50 }).filter((m) => m.role === "user");
    expect(users.length).toBe(before);
    expect(users.filter((m) => textOf(m).includes("Use #0055ff")).length).toBe(1);
    await hook(t, "Stop", {});
    expect(get(t.id).status).toBe("waiting_input");
    // A turn that ended asks nothing: no question, so the task reads as the person's turn, not "awaiting a reply".
    expect(get(t.id).question).toBeUndefined();
  });

  it("hub restart re-adopts a running PTY; task stays running", async () => {
    const t = get(task.id);
    await hook(t, "UserPromptSubmit", { prompt: "go" });
    expect(get(t.id).status).toBe("running");
    // The turn has begun in the chat when the hub goes.
    const said = JSON.stringify({ type: "assistant", uuid: "u-restart", message: { id: "msg_restart", role: "assistant", content: [{ type: "text", text: "Looking at the header" }] } });
    await hook(t, "PreToolUse", { tool_name: "mcp__piomio__task_progress", tool_input: {} }, [said]);
    const open = hub.store.listMessages(t.conversationId, { limit: 50 }).find((m) => textOf(m) === "Looking at the header")!;
    expect(open.status).toBe("streaming");
    const opened = pty.opened.length;
    await hub.stop();
    await boot();
    await sleep(1500);
    // The CLI goes on with that turn: its message is not "interrupted by the restart".
    const kept = hub.store.getMessage(open.id)!;
    expect(kept.status).toBe("complete");
    expect(kept.parts.some((p) => p.type === "error")).toBe(false);
    const after = get(t.id);
    expect(after.status).toBe("running");
    expect(after.terminalId).toBe(t.terminalId);
    expect(hub.terminals.get(t.terminalId!)?.status).toBe("running");
    expect(pty.opened.length).toBe(opened);
    // The adopted CLI still reaches the task: the person's words are typed into the same terminal.
    await hub.runner.userMessage(t.conversationId, "Also the footer");
    await until(() => typed(t.terminalId!).some((w) => w.includes("Also the footer")), "the words after the restart");
  });

  it("a gone PTY restarts with --resume", async () => {
    const t = get(task.id);
    pty.exit(t.terminalId!, 1);
    await until(() => hub.terminals.get(t.terminalId!)?.status === "exited", "the terminal to exit");
    const waiting = await until(() => get(t.id).status === "waiting_input" && get(t.id), "the task to wait");
    expect(waiting.question).toMatch(/exited/i);
    await hub.runner.userMessage(t.conversationId, "Carry on");
    const again = await until(() => get(t.id).terminalId !== t.terminalId && get(t.id).terminalId && get(t.id), "a new terminal");
    const o = pty.opened.find((x) => x.sid === again.terminalId)!;
    expect(o.argv[o.argv.indexOf("--resume") + 1]).toBe("cli-123");
    expect(o.argv.at(-1)).toContain("Carry on");
    expect(o.cwd).toBe(again.worktree);
    expect(get(t.id).status).toBe("running");
  });

  it("after a reboot (the helper lost the CLI) a task that waits gets its Claude Code back, resumed, with no words", async () => {
    const t = get(task.id);
    await hook(t, "Stop", {});
    expect(get(t.id).status).toBe("waiting_input");
    const opened = pty.opened.length;
    await hub.stop();
    // The computer restarted: piomio-pty starts empty.
    pty.sessions.clear();
    await boot();
    const back = await until(() => get(t.id).terminalId !== t.terminalId && hub.terminals.get(get(t.id).terminalId!)?.status === "running" && get(t.id), "its terminal back");
    expect(pty.opened.length).toBe(opened + 1);
    const o = pty.opened.at(-1)!;
    expect(o.sid).toBe(back.terminalId);
    expect(o.argv.slice(-2)).toEqual(["--resume", "cli-123"]);
    expect(o.cwd).toBe(back.worktree);
    // Nothing was said to it: the task still waits for the person.
    await sleep(500);
    expect(get(t.id).status).toBe("waiting_input");
    expect(typed(back.terminalId!)).toEqual([]);
  });

  it("a CLI the person closed is not brought back by a restart", async () => {
    const t = get(task.id);
    pty.exit(t.terminalId!, 0);
    await until(() => get(t.id).question?.match(/exited/i), "the task to wait");
    const opened = pty.opened.length;
    await hub.stop();
    await boot();
    await sleep(1500);
    expect(pty.opened.length).toBe(opened);
    expect(hub.terminals.get(get(t.id).terminalId!)?.status).toBe("exited");
    // The person's words start it again, for the tests after this one.
    await hub.runner.userMessage(t.conversationId, "Back to it");
    await until(() => get(t.id).terminalId !== t.terminalId && hub.terminals.get(get(t.id).terminalId!)?.status === "running", "its terminal again");
  });

  it("words for a task whose computer is out of reach wait, and are typed once it is back", async () => {
    const t = get(task.id);
    const opened = pty.opened.length;
    hub.terminals.machineOffline("local");
    expect(hub.terminals.get(t.terminalId!)?.status).toBe("unreachable");
    await hub.runner.userMessage(t.conversationId, "Check the links too");
    await sleep(500);
    expect(typed(t.terminalId!).some((w) => w.includes("Check the links too"))).toBe(false);
    // Nothing else started for them meanwhile: no second CLI, no headless turn.
    expect(pty.opened.length).toBe(opened);
    // Back: the helper still runs it (what Terminals does when a computer returns).
    await (hub.terminals as any).reconcileLocal();
    await until(() => typed(t.terminalId!).some((w) => w.includes("Check the links too")), "the words once it is back");
    expect(typed(t.terminalId!).filter((w) => w.includes("Check the links too")).length).toBe(1);
  });

  it("closing a shell tab ends its shell; the agent's terminal is not closed that way", async () => {
    hub.settings.update({ hubCommands: true });
    const base = `http://127.0.0.1:${hub.config.port}`;
    const { token, session } = hub.auth.createSession("main");
    const headers = { cookie: `piomio_session=${token}`, origin: base, "x-csrf": session.csrf, "content-type": "application/json" };
    const t = get(task.id);
    const shell = (await (await fetch(`${base}/api/terminals`, { method: "POST", headers, body: JSON.stringify({ taskId: t.id }) })).json()) as { id: string; kind: string };
    expect(shell.kind).toBe("shell");
    const close = (id: string) => fetch(`${base}/api/terminals/${encodeURIComponent(id)}`, { method: "DELETE", headers, body: "{}" });
    expect((await close(shell.id)).status).toBe(200);
    await until(() => hub.terminals.get(shell.id)?.status === "exited", "the shell to end");
    expect((await close(t.terminalId!)).status).toBe(400);
    expect(hub.terminals.get(t.terminalId!)?.status).not.toBe("exited");
    expect((await close("nope")).status).toBe(404);
  });

  it("archiving ends the project's shell tabs, and an archived project opens no new one", async () => {
    hub.settings.update({ hubCommands: true });
    const other = await hub.projects.create({ name: "Shells", machine: "local", path: repo() });
    const t0 = hub.runner.createTask({ agentId: "dev", title: "With a shell", goal: "Work on it", background: false, createdBy: "user", projectId: other.id });
    const t = await until(() => get(t0.id).terminalId && get(t0.id).worktree && get(t0.id), "its terminal");
    const base = `http://127.0.0.1:${hub.config.port}`;
    const { token, session } = hub.auth.createSession("main");
    const headers = { cookie: `piomio_session=${token}`, origin: base, "x-csrf": session.csrf, "content-type": "application/json" };
    const open = () => fetch(`${base}/api/terminals`, { method: "POST", headers, body: JSON.stringify({ taskId: t.id }) });
    const shell = (await (await open()).json()) as { id: string };
    await hub.projects.archive(other.id, { removeFiles: false });
    await until(() => hub.terminals.get(shell.id)?.status === "exited", "the shell to end");
    expect((await open()).status).toBe(409);
  });

  it("archiving with its files stops the task's CLI before its worktree goes", async () => {
    const other = await hub.projects.create({ name: "Other", machine: "local", path: repo() });
    const t0 = hub.runner.createTask({ agentId: "dev", title: "Archive me", goal: "Work on it", background: false, createdBy: "user", projectId: other.id });
    const t = await until(() => get(t0.id).terminalId && get(t0.id).worktree && get(t0.id), "its terminal");
    const seen: boolean[] = [];
    const kill = pty.kill;
    pty.kill = async (sid: string) => {
      if (sid === t.terminalId) seen.push(existsSync(t.worktree!));
      return kill(sid);
    };
    try {
      await hub.projects.archive(other.id, { removeFiles: true });
    } finally {
      pty.kill = kill;
    }
    expect(seen).toEqual([true]);
    expect(existsSync(t.worktree!)).toBe(false);
    expect(get(t.id).status).toBe("cancelled");
    expect(hub.projects.get(other.id)?.archivedAt).toBeTruthy();
  });
});
