// Which open tasks of a project change the same files (projects/overlap.ts), on real temporary repositories with the
// fake brain: tasks wait at a gate with their worktrees, the test writes in them and the hub looks. Different files
// share nothing; the same file lists both tasks, tells each agent once (into its turn, or with its next one) and keeps
// `flow.overlap`, which goes when a task reverts the file or ends; a project of many repositories names files with the
// repository's path first; a worktree that went away is no error.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message, Project, Task, WorkflowRun } from "@piomio/shared";
import { freePort } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";
import { changedFiles } from "../src/projects/overlap.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const textOf = (m: Message) => m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");

async function until<T>(fn: () => T | undefined | false | Promise<T | undefined | false>, what: string, timeoutMs = 30_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await fn();
    if (v) return v as T;
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function gitRepo(dir: string): string {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "README.md"), "hello\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  return dir;
}
const root = () => realpathSync(mkdtempSync(join(tmpdir(), "owl-overlap-repo-")));
const GATED = { name: "Code then look", maxRounds: 3, stages: [{ id: "code", nodes: [{ id: "code", kind: "code" as const }] }, { id: "you", nodes: [{ id: "you", kind: "gate" as const }] }] };

describe("tasks that change the same files (integration)", () => {
  let hub: Hub;
  let project: Project;
  let steered: Array<{ conversationId: string; text: string }> = [];
  let takes = true;

  const task = (id: string) => hub.store.getTask(id)!;
  const o = () => hub.projects.overlap;
  const look = async (...ids: string[]) => {
    for (const id of ids) await o().touch(id, { force: true });
  };
  /** A task of the project waiting at its gate, its worktree made. */
  const atGate = async (p: Project, title: string): Promise<Task> => {
    const t = hub.runner.createTask({ agentId: "assistant", title, goal: `Do ${title}.`, background: true, createdBy: "user", projectId: p.id, flow: hub.runner.flows.runFor(p, "Code then look") as WorkflowRun });
    return until(() => task(t.id).status === "waiting_input" && task(t.id).flow?.jobs.you?.status === "waiting" && task(t.id).worktree && task(t.id), `${title} at its gate`);
  };
  const heard = (t: Task) => hub.store.listMessages(t.conversationId, { limit: 200 }).filter((m) => m.role === "assistant").map(textOf).filter((x) => x.includes("is changing the same files"));

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), PIOMIO_LANG: "en", TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-overlap-hub-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    await until(() => hub.brains.has("fake@local"), "the fake brain");
    hub.runner.flows.configure({ pollMs: 50, noChecksMs: 200 });
    // No turn runs at a gate: the test says whether a running turn took the line, and sees what it was given.
    const real = (hub.runner as any).steerInto.bind(hub.runner);
    (hub.runner as any).steerInto = async (conversationId: string, text: string, opts?: unknown) => {
      if (!text.includes("is changing the same files")) return real(conversationId, text, opts);
      if (takes) steered.push({ conversationId, text });
      return takes;
    };
    project = await hub.projects.create({ name: "Site", machine: "local", path: gitRepo(join(root(), "site")), agents: ["assistant"] });
    project = hub.projects.saveWorkflow(project.id, GATED);
  }, 60_000);

  afterAll(async () => {
    await hub?.stop();
  });

  it("reads what a worktree changed against its base, committed or not, and runs no hook of the repository", async () => {
    const dir = gitRepo(join(root(), "plain"));
    git(dir, "checkout", "-q", "-b", "work");
    writeFileSync(join(dir, "committed.ts"), "1\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "one");
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "loose.ts"), "2\n");
    writeFileSync(join(dir, "README.md"), "changed\n");
    writeFileSync(join(dir, ".git", "hooks", "post-index-change"), "#!/bin/sh\ntouch ../hook-ran\n", { mode: 0o755 });
    expect(await changedFiles(dir, "main")).toEqual(["README.md", "committed.ts", "src/loose.ts"]);
    expect(existsSync(join(dir, "..", "hook-ran")) || existsSync(join(dir, "hook-ran"))).toBe(false);
    await expect(changedFiles(dir, "--output=x")).rejects.toThrow();
    await expect(changedFiles(join(dir, "nowhere"), "main")).rejects.toThrow();
  });

  it("different files: no overlap; the same file: both listed, both told once, flow.overlap set", async () => {
    const a = await atGate(project, "Header");
    const b = await atGate(project, "Footer");
    writeFileSync(join(a.worktree!, "a.ts"), "a\n");
    writeFileSync(join(b.worktree!, "b.ts"), "b\n");
    git(b.worktree!, "add", "-A");
    git(b.worktree!, "commit", "-q", "-m", "b");
    await look(a.id, b.id);
    expect(o().overlaps(project.id)).toEqual([]);
    expect(o().overlapFor(a.id)).toEqual([]);
    expect(task(a.id).flow?.overlap).toBeUndefined();
    expect(steered).toEqual([]);

    // One has it uncommitted, the other committed.
    writeFileSync(join(a.worktree!, "shared.ts"), "from a\n");
    writeFileSync(join(b.worktree!, "shared.ts"), "from b\n");
    git(b.worktree!, "add", "-A");
    git(b.worktree!, "commit", "-q", "-m", "shared");
    const events: string[] = [];
    hub.bus.on("task.updated", (t: Task) => events.push(t.id));
    await look(a.id, b.id);
    expect(o().overlaps(project.id)).toEqual([{ file: "shared.ts", tasks: [a.id, b.id] }]);
    expect(o().overlapFor(a.id)).toEqual([{ taskId: b.id, title: "Footer", files: ["shared.ts"] }]);
    expect(o().overlapFor(b.id)).toEqual([{ taskId: a.id, title: "Header", files: ["shared.ts"] }]);
    expect(task(a.id).flow!.overlap).toEqual([{ taskId: b.id, files: ["shared.ts"], told: true }]);
    expect(task(b.id).flow!.overlap).toEqual([{ taskId: a.id, files: ["shared.ts"], told: true }]);
    expect(events).toEqual(expect.arrayContaining([a.id, b.id]));
    expect(steered.map((s) => s.conversationId).sort()).toEqual([a.conversationId, b.conversationId].sort());
    expect(steered.find((s) => s.conversationId === a.conversationId)!.text).toBe(`[System] Task “Footer” (${b.id}) is changing the same files: shared.ts. Keep your change to these files minimal, or coordinate through your starter.`);
    // Looking again tells nobody again, also when the shared files grow.
    writeFileSync(join(a.worktree!, "b.ts"), "a too\n");
    await look(a.id, b.id, a.id);
    expect(steered).toHaveLength(2);
    expect(task(a.id).flow!.overlap).toEqual([{ taskId: b.id, files: ["b.ts", "shared.ts"], told: true }]);
    expect(o().shipOrder(project.id)).toEqual([a.id, b.id]);

    // The page's route and the agents' list say the same.
    const base = `http://127.0.0.1:${hub.config.port}`;
    const { token, session } = hub.auth.createSession("main");
    const got = (await (await fetch(`${base}/api/projects/${project.id}/overlap`, { headers: { cookie: `piomio_session=${token}`, origin: base, "x-csrf": session.csrf } })).json()) as any;
    expect(got.files).toEqual([{ file: "b.ts", tasks: [a.id, b.id] }, { file: "shared.ts", tasks: [a.id, b.id] }]);
    expect(got.tasks[a.id]).toEqual([{ taskId: b.id, title: "Footer", files: ["b.ts", "shared.ts"] }]);
    expect(got.shipOrder).toEqual([a.id, b.id]);
    const sid = hub.store.createSession({ conversationId: hub.store.agentConversation("assistant").id, agentId: "assistant", brainRef: "fake@local", background: false }).row.id;
    const listed = JSON.stringify((await hub.gateway.call(sid, "project_tasks", { project: "Site" })).content);
    expect(listed).toContain("also touched by: Footer (2 files: b.ts, shared.ts)");
    expect(listed).toContain("also touched by: Header (2 files: b.ts, shared.ts)");
  }, 60_000);

  it("no turn to join: the line comes with the task's next turn, once; the overlap goes when the file is reverted or a task ends", async () => {
    const [a, b] = hub.store.projectTasks(project.id).filter((t) => t.kind !== "stage").sort((x, y) => x.createdAt.localeCompare(y.createdAt) || x.title.localeCompare(y.title)).reverse();
    expect([a.title, b.title].sort()).toEqual(["Footer", "Header"]);
    takes = false;
    const c = await atGate(project, "Menu");
    // A look has read the files when one of them changes: a forced look waits for the look after it, which sees the file.
    const scan = o() as any;
    const files = scan.files.bind(scan);
    let read!: () => void;
    let release!: () => void;
    const wasRead = new Promise<void>((r) => (read = r));
    const held = new Promise<void>((r) => (release = r));
    scan.files = async (...a: unknown[]) => {
      const r = await files(...a);
      scan.files = files;
      read();
      await held;
      return r;
    };
    const running = o().touch(c.id, { force: true });
    await wasRead;
    writeFileSync(join(c.worktree!, "shared.ts"), "from c\n");
    const fresh = look(c.id);
    release();
    await fresh;
    await running;
    expect(task(c.id).flow!.overlap!.map((x) => x.told)).toEqual([undefined, undefined]);
    expect(steered).toHaveLength(2);
    // The person sends it back to work: its turn starts with the line, and its flow says it was told.
    await hub.runner.userMessage(c.conversationId, "Make the menu wider");
    await until(() => heard(c).length === 1, "the line in its turn");
    expect(heard(c)[0]).toMatch(/is changing the same files: shared\.ts\. Keep your change to these files minimal/);
    expect(task(c.id).flow!.overlap!.every((x) => x.told)).toBe(true);
    await until(() => task(c.id).status === "waiting_input" && task(c.id).flow?.jobs.you?.status === "waiting", "it back at its gate");
    await hub.runner.userMessage(c.conversationId, "And taller");
    await until(() => hub.store.listMessages(c.conversationId, { limit: 200 }).filter((m) => m.role === "assistant").length >= 3 && task(c.id).status === "waiting_input" && task(c.id).flow?.jobs.you?.status === "waiting", "its next turn");
    expect(heard(c)).toHaveLength(1);

    // One of them takes its change back: it shares nothing; the other two still do.
    const header = [a, b].find((t) => t.title === "Header")!;
    const footer = [a, b].find((t) => t.title === "Footer")!;
    rmSync(join(header.worktree!, "shared.ts"));
    rmSync(join(header.worktree!, "b.ts"));
    await look(header.id);
    expect(task(header.id).flow!.overlap).toBeUndefined();
    expect(task(footer.id).flow!.overlap!.map((x) => x.taskId)).toEqual([c.id]);
    expect(task(c.id).flow!.overlap!.map((x) => x.taskId)).toEqual([footer.id]);
    // The other ends: nobody shares anything.
    await hub.runner.cancelTask(footer.id);
    await until(() => !task(c.id).flow?.overlap && !task(footer.id).flow?.overlap, "the overlap to go");
    expect(o().overlaps(project.id)).toEqual([]);
    expect(o().shipOrder(project.id)).toEqual([]);

    // A worktree that went away under the hub: no error, and nothing shared.
    rmSync(task(c.id).worktree!, { recursive: true, force: true });
    await expect(o().touch(c.id, { force: true })).resolves.toBeUndefined();
    await expect(o().refresh(project.id)).resolves.toBeUndefined();
    expect(o().overlapFor(c.id)).toEqual([]);
  }, 60_000);

  it("a project of many repositories: files carry the repository's path", async () => {
    const dir = root();
    gitRepo(join(dir, "api"));
    gitRepo(join(dir, "web"));
    let many = await hub.projects.create({ name: "Many", machine: "local", path: dir, agents: ["assistant"] });
    expect(many.repos!.map((r) => r.path)).toEqual(["api", "web"]);
    many = hub.projects.saveWorkflow(many.id, GATED);
    takes = true;
    steered = [];
    const a = await atGate(many, "Orders");
    const b = await atGate(many, "Payments");
    mkdirSync(join(a.worktree!, "api", "src"), { recursive: true });
    mkdirSync(join(b.worktree!, "api", "src"), { recursive: true });
    writeFileSync(join(a.worktree!, "api", "src", "db.ts"), "a\n");
    writeFileSync(join(b.worktree!, "api", "src", "db.ts"), "b\n");
    writeFileSync(join(a.worktree!, "web", "page.ts"), "a\n");
    writeFileSync(join(b.worktree!, "web", "other.ts"), "b\n");
    // The same name in another repository is another file.
    writeFileSync(join(b.worktree!, "api", "page.ts"), "b\n");
    await look(a.id, b.id);
    expect(o().overlaps(many.id)).toEqual([{ file: "api/src/db.ts", tasks: [a.id, b.id] }]);
    expect(task(a.id).flow!.overlap).toEqual([{ taskId: b.id, files: ["api/src/db.ts"], told: true }]);
    expect(steered).toHaveLength(2);
    await hub.runner.cancelTask(a.id);
    await hub.runner.cancelTask(b.id);
  }, 60_000);
});
