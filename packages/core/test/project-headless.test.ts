// A project task runs headless like any other task, whatever its agent's brain: Claude Code too works in the task's
// worktree and the task ends done with its result. Project tasks of the old terminal sessions that hung waiting after
// their CLI's turn end done at the hub's start.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message, Project } from "@piomio/shared";
import { freePort } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";
import { agentFromMarkdown } from "../src/agents.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const fakeClaude = join(import.meta.dirname, "..", "..", "brains-cli", "test", "fixtures", "fake-claude.mjs");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const textOf = (m: Message) => m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");

async function until<T>(fn: () => T | undefined | false | Promise<T | undefined | false>, what: string, timeoutMs = 15_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await fn();
    if (v) return v as T;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function repo(): string {
  const dir = join(realpathSync(mkdtempSync(join(tmpdir(), "owl-phead-"))), "site");
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "README.md"), "hello\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  return dir;
}

describe("project tasks run headless (integration)", () => {
  let config: ReturnType<typeof loadConfig>;
  let hub: Hub;
  let project: Project;

  const boot = async () => {
    hub = new Hub(config);
    await hub.start();
    await until(() => hub.brains.has("claude-code@local"), "the Claude Code brain");
    hub.plugins.setSettings("fakeclaude", { command: fakeClaude });
  };
  const get = (id: string) => hub.store.getTask(id)!;

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-pheads-")), builtinPluginsDirs: [join(fixtures, "plugins"), join(fixtures, "claude-plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    await boot();
    hub.saveAgent(agentFromMarkdown("dev", "---\nname: Dev\ndescription: Developer\nbrains: [claude-code@local]\ninitiative: 1\n---\nYou are Dev.", "user"), "user");
    project = await hub.projects.create({ name: "Site", machine: "local", path: repo() });
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("a task of a Claude Code agent works headless in its worktree and ends done with its result", async () => {
    const t = hub.runner.createTask({ agentId: "dev", title: "Where", goal: "WHERE?", background: false, createdBy: "user", projectId: project.id });
    const done = await until(() => ["done", "failed"].includes(get(t.id).status) && get(t.id), "the task to end");
    expect(done.status).toBe("done");
    expect(done.worktree).toBe(join(hub.config.dataDir, "worktrees", project.id, t.id));
    // The CLI's own folder, links resolved (macOS's /var is /private/var).
    const where = `works in ${realpathSync(done.worktree!)}`;
    expect(done.result).toContain(where);
    const said = hub.store.listMessages(done.conversationId, { limit: 50 }).filter((m) => m.role === "assistant").map(textOf).join("\n");
    expect(said).toContain(where);
    expect(hub.store.activeSession(done.conversationId, "dev")?.brainRef).toBe("claude-code@local");
  });

  it("a hung task of the old terminal sessions ends done at the hub's start, once; one that asked something still waits", async () => {
    const hung = hub.runner.createTask({ agentId: "dev", title: "Hung", goal: "x", background: false, createdBy: "user", projectId: project.id });
    const kept = hub.runner.createTask({ agentId: "dev", title: "Hung, no result", goal: "x", background: false, createdBy: "user", projectId: project.id });
    const asked = hub.runner.createTask({ agentId: "dev", title: "Asked", goal: "x", background: false, createdBy: "user", projectId: project.id });
    await until(() => [hung, kept, asked].every((t) => ["done", "failed"].includes(get(t.id).status)), "the tasks to run");
    const db = hub.store.db;
    const leave = (id: string, result: string | null, question: string | null) =>
      db.prepare("update tasks set status = 'waiting_input', terminal_id = ?, result = ?, question = ? where id = ?").run(`term_${id}`, result, question, id);
    leave(hung.id, "The header is blue now.", null);
    leave(kept.id, null, null);
    leave(asked.id, null, "Which shade of blue?");
    await hub.stop();
    await boot();
    expect(get(hung.id)).toMatchObject({ status: "done", result: "The header is blue now." });
    expect(get(kept.id).status).toBe("done");
    expect(get(kept.id).result).toMatch(/no longer run in a terminal/);
    expect(get(asked.id)).toMatchObject({ status: "waiting_input", question: "Which shade of blue?" });
    // Once: a done task stays as it is at the next start.
    hub.store.updateTask(hung.id, { result: "Read by the person." });
    await hub.stop();
    await boot();
    expect(get(hung.id)).toMatchObject({ status: "done", result: "Read by the person." });
  });
});
