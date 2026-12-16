// A hub for project workflow tests: the fake brain as every agent, the fake `gh` on PATH, run nodes' commands run for
// real in the worktree (no sandbox), and a project on a real temporary repository with a bare `origin`.
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Message, Project, Task, Workflow } from "@piomio/shared";
import { fakeGh, freePort, type FakeGh, type FakeGhState } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";
import type { FlowOptions } from "../src/projects/workflow.ts";

export const fixtures = join(import.meta.dirname, "fixtures");
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
export const textOf = (m: Message) => m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");

export async function until<T>(fn: () => T | undefined | false | Promise<T | undefined | false>, what: string, timeoutMs = 30_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await fn();
    if (v) return v as T;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** A repository with one commit on main and a bare `origin` next to it. */
/** A plain folder with two repositories, api and web, each with a bare origin (the `local` ones without). */
export function twoRepos(o: { local?: string[] } = {}): { dir: string; origins: Record<string, string> } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "owl-flow-many-")));
  const dir = join(root, "many");
  const origins: Record<string, string> = {};
  for (const n of ["api", "web"]) {
    const d = join(dir, n);
    mkdirSync(d, { recursive: true });
    git(d, "init", "-q", "-b", "main");
    git(d, "config", "user.email", "test@example.com");
    git(d, "config", "user.name", "Test");
    writeFileSync(join(d, "README.md"), `${n}\n`);
    git(d, "add", "-A");
    git(d, "commit", "-q", "-m", "first");
    if (o.local?.includes(n)) continue;
    const origin = join(root, "origins", `${n}.git`);
    mkdirSync(join(root, "origins"), { recursive: true });
    git(root, "clone", "-q", "--bare", d, origin);
    git(d, "remote", "add", "origin", origin);
    git(d, "fetch", "-q", "origin");
    git(d, "remote", "set-head", "origin", "main");
    origins[n] = origin;
  }
  return { dir, origins };
}

/** A commit on an origin's main that a task's branch (made from the local main) does not have. */
export function pushTo(origin: string, file: string, text: string): void {
  const root = mkdtempSync(join(tmpdir(), "owl-base-"));
  git(root, "clone", "-q", origin, "w");
  const w = join(root, "w");
  mkdirSync(dirname(join(w, file)), { recursive: true });
  writeFileSync(join(w, file), text);
  git(w, "add", "-A");
  git(w, "-c", "user.email=base@example.com", "-c", "user.name=Base", "commit", "-q", "-m", `base ${file}`);
  git(w, "push", "-q", "origin", "main");
}

export function repo(name = "site"): { dir: string; origin: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "owl-flow-e2e-")));
  const dir = join(root, name);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "README.md"), "hello\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  const origin = join(root, "origin.git");
  git(root, "clone", "-q", "--bare", dir, origin);
  git(dir, "remote", "add", "origin", origin);
  git(dir, "fetch", "-q", "origin");
  git(dir, "remote", "set-head", "origin", "main");
  return { dir, origin };
}

/**
 * A task's end. Work that changed code and was not merged waits for the person's check at the end (an end review):
 * these tests are not about it, so it is accepted here.
 */
export async function endOf(hub: Hub, id: string, timeoutMs = 60_000): Promise<Task> {
  const t = await until(() => ["done", "failed", "cancelled", "waiting_input"].includes(hub.store.getTask(id)!.status) && hub.store.getTask(id)!, "the task to end", timeoutMs);
  const rid = t.status === "waiting_input" ? t.flow?.endReview?.reviewId : undefined;
  if (!rid) return t;
  await hub.runner.flows.answerReview(rid, "accept", { by: "user" });
  return hub.store.getTask(id)!;
}

export interface FlowHub {
  hub: Hub;
  gh: FakeGh;
  site: { dir: string; origin: string };
  project: Project;
  task(id: string): Task;
  /** A project task started from the assistant's chat; resolves once it exists. */
  start(title: string, goal: string, o?: { workflow?: string }): Promise<Task>;
  stop(): Promise<void>;
}

/** The hub, its fake gh, and a project "Site" (run command build) with `workflow` as its default. */
export async function startFlowHub(o: { workflow?: Workflow; gh?: FakeGhState; flow?: FlowOptions; run?: Record<string, string>; name?: string } = {}): Promise<FlowHub> {
  const gh = fakeGh(o.gh ?? {});
  const restore = gh.install();
  const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
  const config = loadConfig(
    { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
    { dataDir: mkdtempSync(join(tmpdir(), "owl-flow-hub-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
  );
  const hub = new Hub(config);
  await hub.start();
  await until(() => hub.brains.has("fake@local"), "the fake brain");
  hub.runner.flows.configure({ pollMs: 50, noChecksMs: 200, ...o.flow });
  // The sandbox runs the command for real in the worktree (no isolation in the test).
  hub.projects.useSandbox(
    (spec) =>
      new Promise((resolve) =>
        execFile("sh", ["-c", spec.command], { cwd: spec.cwd, encoding: "utf8" }, (e, out, err) =>
          resolve({ code: e ? (typeof (e as { code?: unknown }).code === "number" ? (e as { code: number }).code : 1) : 0, output: `${out}${err}`, timedOut: false, violations: [] }),
        ),
      ),
  );
  const site = repo();
  let project = await hub.projects.create({ name: o.name ?? "Site", machine: "local", path: site.dir, agents: ["assistant"] });
  project = hub.projects.update(project.id, { run: o.run ?? { build: "echo built > out.txt" } });
  if (o.workflow) project = hub.projects.saveWorkflow(project.id, o.workflow);
  const task = (id: string) => hub.store.getTask(id)!;
  return {
    hub,
    gh,
    site,
    project,
    task,
    async start(title, goal, s = {}) {
      const main = hub.store.agentConversation("assistant");
      await hub.runner.userMessage(main.id, `CALL project_task_create ${JSON.stringify({ project: project.name, title, goal, ...(s.workflow ? { workflow: s.workflow } : {}) })}`);
      return until(() => hub.store.projectTasks(project.id).find((x) => x.title === title && x.kind !== "stage"), "the project task");
    },
    async stop() {
      await hub.stop();
      restore();
    },
  };
}
