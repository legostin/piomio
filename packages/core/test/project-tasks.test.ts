// Project tasks (projects/, runner.ts): a task of a project works on its own branch in its own worktree on the
// project's computer, at most maxParallel of a project at once, and cancelling one removes its worktree but never
// unmerged work. Agents start them from any chat (task_delegate's project, project_task_create).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message, Project, Task } from "@piomio/shared";
import { Hub, loadConfig } from "../src/index.ts";
import { openDb } from "../src/db.ts";
import { EventBus } from "../src/bus.ts";
import { Projects } from "../src/projects/index.ts";
import { freePort } from "@piomio/testkit";

const fixtures = join(import.meta.dirname, "fixtures");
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
  const root = realpathSync(mkdtempSync(join(tmpdir(), "owl-ptask-")));
  const dir = join(root, "site");
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "README.md"), "hello\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  return dir;
}

describe("project tasks (integration)", () => {
  let hub: Hub;
  let site: string;
  let project: Project;

  const answers = (t: Task) => hub.store.listMessages(t.conversationId, { limit: 50 }).filter((m) => m.role === "assistant").map(textOf).join("\n");
  const task = (id: string) => hub.store.getTask(id)!;
  const ended = (id: string) => until(() => ["done", "failed", "cancelled"].includes(task(id).status) && task(id), `task ${id} to end`);

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-ptasks-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    await until(() => hub.brains.has("fake@local"), "the fake brain");
    site = repo();
    project = await hub.projects.create({ name: "Site", machine: "local", path: site });
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("task_delegate with project creates a project task with branch and worktree", async () => {
    const main = hub.store.agentConversation("assistant");
    await hub.runner.userMessage(main.id, 'CALL task_delegate {"title":"Fix the header","goal":"WHERE?","project":"Site"}');
    const t = await until(() => hub.store.projectTasks(project.id).find((x) => x.title === "Fix the header"), "the project task");
    expect(t.projectId).toBe(project.id);
    const done = await ended(t.id);
    expect(done.status).toBe("done");
    expect(done.branch).toMatch(/^piomio\/fix-the-header-\w{4}$/);
    expect(done.worktree).toBe(join(hub.config.dataDir, "worktrees", project.id, t.id));
    expect(existsSync(join(done.worktree!, "README.md"))).toBe(true);
    expect(git(done.worktree!, "rev-parse", "--abbrev-ref", "HEAD")).toBe(done.branch);
    expect(git(site, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  });

  it("headless brain runs with cwd in the worktree", async () => {
    const t = hub.runner.createTask({ agentId: "assistant", title: "Where", goal: "WHERE?", background: false, createdBy: "user", projectId: project.id });
    const done = await ended(t.id);
    expect(answers(done)).toContain(`works in ${done.worktree}`);
  });

  it("maxParallel queues the rest and starts them as others end", async () => {
    hub.projects.update(project.id, { maxParallel: 1 });
    // The first keeps working until it is stopped; the second waits for it.
    const a = hub.runner.createTask({ agentId: "assistant", title: "One", goal: "first SLOW", background: false, createdBy: "user", projectId: project.id });
    const b = hub.runner.createTask({ agentId: "assistant", title: "Two", goal: "second", background: false, createdBy: "user", projectId: project.id });
    await until(() => task(a.id).status === "running", "the first to run");
    await sleep(300);
    expect(task(b.id).status).toBe("queued");
    expect(task(b.id).progress?.text).toMatch(/1 of the project/);
    hub.runner.cancelTask(a.id);
    const second = await ended(b.id);
    expect(second.status).toBe("done");
    expect(second.progress).toBeUndefined();
    hub.projects.update(project.id, { maxParallel: 3 });
  });

  it("cancel removes the worktree and keeps an unmerged branch", async () => {
    const t = hub.runner.createTask({ agentId: "assistant", title: "Long one", goal: "work SLOW", background: false, createdBy: "user", projectId: project.id });
    const running = await until(() => task(t.id).worktree && task(t.id).status === "running" && task(t.id), "the task at work");
    writeFileSync(join(running.worktree!, "work.txt"), "work");
    await hub.projects.commit(running, "work in progress");
    hub.runner.cancelTask(t.id);
    await until(() => !existsSync(running.worktree!), "the worktree to go");
    expect(git(site, "branch", "--list", running.branch!)).toContain(running.branch);
    expect(git(site, "worktree", "list")).not.toContain(t.id);
  });

  it("project_commit refuses outside a project task", async () => {
    const main = hub.store.agentConversation("assistant");
    await hub.runner.userMessage(main.id, 'CALL project_commit {"message":"sneaky"}');
    await until(() => hub.store.listMessages(main.id, { limit: 50 }).some((m) => textOf(m).includes("project_commit")) && !hub.runner.isRunning(main.id), "the answer");
    const said = hub.store.listMessages(main.id, { limit: 50 }).filter((m) => m.role === "assistant").map(textOf).at(-1)!;
    expect(said).toMatch(/tool said: .*only in a project's task/i);
  });
});

describe("Projects on Windows", () => {
  it("Windows computer → clear refusal", async () => {
    const dir = mkdtempSync(join(tmpdir(), "owl-pwin-"));
    const projects = new Projects({
      db: openDb(join(dir, "piomio.db")),
      bus: new EventBus(),
      dataDir: dir,
      here: () => "local",
      resolve: (n) => (n === "PC" ? "mach_pc" : n === "local" ? "local" : undefined),
      info: () => ({ os: "Windows 11 Pro", terminals: false }) as any,
      call: async () => {
        throw new Error("must not be called");
      },
    });
    await expect(projects.create({ name: "Game", machine: "PC", path: "C:\\code\\game" })).rejects.toMatchObject({ key: "projects.windows" });
  });
});
