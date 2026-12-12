// Project tasks (projects/, runner.ts): a task of a project works on its own branch in its own worktree on the
// project's computer, at most maxParallel of a project at once, and cancelling one removes its worktree but never
// unmerged work. Agents start them from any chat (task_delegate's project, project_task_create).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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

  it("a setup that cannot run on the project's computer is said in the task's chat, and the task goes on", async () => {
    const real = hub.projects.prepareWorktree.bind(hub.projects);
    const problem = "The setup commands of “Site” did not run: the sandbox cannot start here.";
    const spy = vi.spyOn(hub.projects, "prepareWorktree").mockImplementation(async (t, p) => ({ ...(await real(t, p)), setupOutput: "Setup could not run: sandbox unavailable (namespaces): x", setupProblem: problem }));
    try {
      const t = hub.runner.createTask({ agentId: "assistant", title: "No setup", goal: "hello", background: false, createdBy: "user", projectId: project.id });
      const done = await ended(t.id);
      expect(done.status).toBe("done");
      const said = hub.store.listMessages(done.conversationId, { limit: 50 }).filter((m) => m.role === "system").flatMap((m) => m.parts);
      expect(said).toContainEqual({ type: "error", message: problem });
    } finally {
      spy.mockRestore();
    }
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

  it("the Projects tab reads projects with their tasks", async () => {
    const base = `http://127.0.0.1:${hub.config.port}`;
    const { token, session } = hub.auth.createSession("main");
    const headers = { cookie: `piomio_session=${token}`, origin: base, "x-csrf": session.csrf };
    const list = (await (await fetch(`${base}/api/projects`, { headers })).json()) as Project[];
    expect(list.map((p) => p.name)).toContain("Site");
    const one = (await (await fetch(`${base}/api/projects/${project.id}`, { headers })).json()) as { project: Project; tasks: Task[] };
    expect(Object.keys(one).sort()).toEqual(["project", "tasks"]);
    expect(one.project.id).toBe(project.id);
    expect(one.tasks.length).toBeGreaterThan(0);
    expect(one.tasks.every((t) => t.projectId === project.id)).toBe(true);
    expect((await fetch(`${base}/api/projects/nope`, { headers })).status).toBe(404);
    // The shell tabs are gone with the terminal.
    expect((await fetch(`${base}/api/terminals`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: "{}" })).status).toBe(404);
  });

  it("a task started before a repository was added keeps its list; the next task gets the new one", async () => {
    const dir = join(realpathSync(mkdtempSync(join(tmpdir(), "owl-ptask-many-"))), "many");
    const add = (n: string) => {
      const d = join(dir, n);
      mkdirSync(d, { recursive: true });
      git(d, "init", "-q", "-b", "main");
      git(d, "config", "user.email", "test@example.com");
      git(d, "config", "user.name", "Test");
      writeFileSync(join(d, "README.md"), `${n}\n`);
      git(d, "add", "-A");
      git(d, "commit", "-q", "-m", "first");
    };
    add("a");
    add("b");
    const many = await hub.projects.create({ name: "Many tasks", machine: "local", path: dir });
    const a = hub.runner.createTask({ agentId: "assistant", title: "First", goal: "WHERE?", background: true, createdBy: "user", projectId: many.id });
    await until(() => task(a.id).worktree, "the first task's workspace");
    add("c");
    const b = hub.runner.createTask({ agentId: "assistant", title: "Second", goal: "WHERE?", background: true, createdBy: "user", projectId: many.id });
    await until(() => task(b.id).worktree, "the second task's workspace");
    expect(task(a.id).repos).toEqual(["a", "b"]);
    expect(task(b.id).repos).toEqual(["a", "b", "c"]);
    expect(hub.projects.get(many.id)!.repos!.map((r) => r.path)).toEqual(["a", "b", "c"]);
    expect(existsSync(join(task(b.id).worktree!, "c", "README.md"))).toBe(true);
    await ended(a.id);
    await ended(b.id);
  });

  it("project_commit refuses outside a project task", async () => {
    const main = hub.store.agentConversation("assistant");
    await hub.runner.userMessage(main.id, 'CALL project_commit {"message":"sneaky"}');
    await until(() => hub.store.listMessages(main.id, { limit: 50 }).some((m) => textOf(m).includes("project_commit")) && !hub.runner.isRunning(main.id), "the answer");
    const said = hub.store.listMessages(main.id, { limit: 50 }).filter((m) => m.role === "assistant").map(textOf).at(-1)!;
    expect(said).toMatch(/tool said: .*only in a project's task/i);
  });
  it("project_create shows the repository's base branch on its card; a refused folder gets no card", async () => {
    hub.settings.update({ approvalMode: "ask" });
    const session = hub.store.createSession({ conversationId: hub.store.agentConversation("assistant").id, agentId: "assistant", brainRef: "fake@local", background: false }).row.id;
    const refused = await hub.gateway.call(session, "project_create", { name: "Loose", path: hub.config.dataDir });
    expect(refused.isError).toBe(true);
    expect(hub.approvals.list(["pending"]).filter((a) => a.tool === "project_create")).toEqual([]);
    const other = repo();
    git(other, "branch", "-m", "trunk");
    const made = hub.gateway.call(session, "project_create", { name: "Blog", path: other });
    const card = await until(() => hub.approvals.list(["pending"]).find((a) => a.tool === "project_create"), "the card");
    expect(card.summary).toContain("trunk");
    expect(card.summary).not.toContain("?");
    hub.approvals.resolve(card.id, "approve", { via: "web" });
    expect(JSON.stringify(await made)).toContain("tasks branch from trunk");
    hub.settings.update({ approvalMode: "auto" });
  });

  it("project_update puts new run commands on a card with the exact commands, and saves them only after the yes", async () => {
    const session = hub.store.createSession({ conversationId: hub.store.agentConversation("assistant").id, agentId: "assistant", brainRef: "fake@local", background: false }).row.id;
    const changed = hub.gateway.call(session, "project_update", { project: "Site", run: { dev: "npm run dev -- --port 4000" } });
    const card = await until(() => hub.approvals.list(["pending"]).find((a) => a.tool === "project_update"), "the card");
    expect(card.summary).toContain("npm run dev -- --port 4000");
    expect(hub.projects.get(project.id)!.run).toEqual({});
    hub.approvals.resolve(card.id, "approve", { via: "web" });
    await changed;
    expect(hub.projects.get(project.id)!.run).toEqual({ dev: "npm run dev -- --port 4000" });
    // Taking a command away asks nobody.
    await hub.gateway.call(session, "project_update", { project: "Site", run: {} });
    expect(hub.projects.get(project.id)!.run).toEqual({});
  });

  it("a project task on a paired computer decides its CLI's own tools against its worktree there", () => {
    const remote: Project = { ...project, id: "prj_remote", name: "Remote", machine: "mach_pc", path: "/home/me/code/remote", setup: [], run: {} };
    hub.store.db
      .prepare("insert into projects(id, name, machine, path, base_branch, remote, setup, run, max_parallel, created_at, updated_at) values (?,?,?,?,?,0,'[]','{}',3,?,?)")
      .run(remote.id, remote.name, remote.machine, remote.path, "main", remote.createdAt, remote.updatedAt);
    const t = hub.store.createTask({ agentId: "assistant", title: "There", goal: "x", background: false, createdBy: "user", projectId: remote.id, status: "paused" });
    const worktree = "/home/me/.piomio-node/workspaces/projects/prj_remote/" + t.id;
    hub.store.updateTask(t.id, { worktree });
    expect(hub.runner.sessionWorkspace({ agentId: "assistant", taskId: t.id, conversationId: t.conversationId, brainRef: "claude-code@mach_pc" })).toBe(worktree);
    // Another computer's brain is not in that worktree.
    expect(hub.runner.sessionWorkspace({ agentId: "assistant", taskId: t.id, conversationId: t.conversationId, brainRef: "claude-code@local" })).not.toBe(worktree);
  });

  it("a task of an archived project is not retried, and one queued as it was archived starts nowhere", async () => {
    const other = await hub.projects.create({ name: "Frozen", machine: "local", path: repo() });
    const t = hub.runner.createTask({ agentId: "assistant", title: "Queued", goal: "hello", background: false, createdBy: "user", projectId: other.id });
    (hub.projects as any).store.put({ ...hub.projects.get(other.id)!, archivedAt: "2026-12-06T00:00:00.000Z" });
    const done = await ended(t.id);
    expect(done.status).not.toBe("done");
    expect(hub.store.getTask(t.id)?.worktree).toBeUndefined();
    expect(() => hub.runner.retryTask(t.id)).toThrow(expect.objectContaining({ key: "projects.archived" }));
  });

  it("a task cannot be created in an archived project; restored, it can", async () => {
    const other = await hub.projects.create({ name: "Shelved", machine: "local", path: repo() });
    await hub.projects.archive(other.id, { removeFiles: false });
    expect(() => hub.runner.createTask({ agentId: "assistant", title: "Nope", goal: "hello", background: false, createdBy: "user", projectId: other.id })).toThrow(
      expect.objectContaining({ key: "projects.archived" }),
    );
    hub.projects.restore(other.id);
    const t = hub.runner.createTask({ agentId: "assistant", title: "Yes", goal: "hello", background: false, createdBy: "user", projectId: other.id });
    expect((await ended(t.id)).status).toBe("done");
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
      info: () => ({ os: "Windows 11 Pro" }) as any,
      call: async () => {
        throw new Error("must not be called");
      },
    });
    await expect(projects.create({ name: "Game", machine: "PC", path: "C:\\code\\game" })).rejects.toMatchObject({ key: "projects.windows" });
  });
});
