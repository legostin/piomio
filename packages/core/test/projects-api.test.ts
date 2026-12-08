// The Projects sheet's API (server/api.ts): a folder is listed, checked, added (made a repository after the person's
// yes), archived, restored and deleted; the person's own repository is never touched.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FolderCheck, Project, ProjectSession, Task } from "@piomio/shared";
import { freePort } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

describe("projects API", () => {
  let hub: Hub;
  let base: string;
  let headers: Record<string, string>;
  const get = async (path: string) => fetch(`${base}${path}`, { headers });
  const send = async (method: string, path: string, body?: unknown) => fetch(`${base}${path}`, { method, headers, body: JSON.stringify(body ?? {}) });

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-papi-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    base = `http://127.0.0.1:${hub.config.port}`;
    const { token, session } = hub.auth.createSession("main");
    headers = { cookie: `piomio_session=${token}`, origin: base, "x-csrf": session.csrf, "content-type": "application/json" };
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("adds a plain folder with init, archives, restores and deletes it over the API", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "owl-papi-f-")));
    const notes = join(root, "notes");
    mkdirSync(notes);
    writeFileSync(join(notes, "a.md"), "hello");

    const folders = (await (await get(`/api/projects/folders?machine=local&path=${encodeURIComponent(root)}`)).json()) as { path: string; entries: Array<{ name: string; repo: boolean }> };
    expect(folders.path).toBe(root);
    expect(folders.entries).toEqual([{ name: "notes", path: notes, repo: false }]);

    const check = (await (await get(`/api/projects/check?machine=local&path=${encodeURIComponent(notes)}`)).json()) as FolderCheck;
    expect(check).toMatchObject({ kind: "init", name: "notes", preview: { files: 1, bytes: 5 } });

    const refused = await get(`/api/projects/check?machine=local&path=${encodeURIComponent(hub.config.dataDir)}`);
    expect(refused.status).toBe(200);
    expect(((await refused.json()) as FolderCheck).kind).toBe("refused");

    const no = await send("POST", "/api/projects", { machine: "local", path: notes });
    expect(no.status).toBe(400);
    expect(((await no.json()) as { error: string }).error).toContain("not a git repository");

    const add = await send("POST", "/api/projects", { machine: "local", path: notes, init: true });
    expect(add.status).toBe(200);
    const p = (await add.json()) as Project;
    expect(p).toMatchObject({ name: "notes", path: notes, baseBranch: "main" });
    expect(git(notes, "log", "--format=%s")).toBe("Start (Piomio)");

    expect(await (await get(`/api/projects/${p.id}/archive-summary`)).json()).toEqual({ atWork: 0, worktrees: 0, branches: 0, unmerged: 0, reachable: true });
    expect((await send("DELETE", `/api/projects/${p.id}`)).status).toBe(409);

    const archived = (await (await send("POST", `/api/projects/${p.id}/archive`, { removeFiles: true })).json()) as Project;
    expect(archived.archivedAt).toBeTruthy();
    expect(((await (await get("/api/projects")).json()) as Project[]).find((x) => x.id === p.id)?.archivedAt).toBeTruthy();

    const restored = (await (await send("POST", `/api/projects/${p.id}/restore`)).json()) as Project;
    expect(restored.archivedAt).toBeUndefined();

    await send("POST", `/api/projects/${p.id}/archive`, { removeFiles: false });
    expect((await send("DELETE", `/api/projects/${p.id}`)).status).toBe(200);
    expect((await get(`/api/projects/${p.id}`)).status).toBe(404);
    expect(existsSync(join(notes, "a.md"))).toBe(true);
    expect(existsSync(join(notes, ".git"))).toBe(true);
  });

  it("a folder of repositories: added in an order; rescan reports without changing; repos reorders; info lists each repository", async () => {
    const root = join(realpathSync(mkdtempSync(join(tmpdir(), "owl-papi-many-"))), "many");
    for (const n of ["a", "b"]) {
      const d = join(root, n);
      mkdirSync(d, { recursive: true });
      git(d, "init", "-q", "-b", "main");
      git(d, "config", "user.email", "test@example.com");
      git(d, "config", "user.name", "Test");
      writeFileSync(join(d, "README.md"), `${n}\n`);
      git(d, "add", "-A");
      git(d, "commit", "-q", "-m", "first");
    }
    writeFileSync(join(root, "notes.txt"), "loose");
    const check = (await (await get(`/api/projects/check?machine=local&path=${encodeURIComponent(root)}`)).json()) as FolderCheck;
    expect(check).toMatchObject({ kind: "repos", repos: [{ path: "a" }, { path: "b" }], loose: ["notes.txt"] });
    const p = (await (await send("POST", "/api/projects", { machine: "local", path: root, repos: ["b", "a"] })).json()) as Project;
    expect(p.repos!.map((x) => x.path)).toEqual(["b", "a"]);
    const id = p.id;

    const r = (await (await send("POST", `/api/projects/${id}/rescan`)).json()) as { repos: Array<{ path: string }>; loose: string[] };
    expect(r.repos.map((x) => x.path)).toEqual(["a", "b"]);
    expect(r.loose).toEqual(["notes.txt"]);
    expect(hub.projects.get(id)!.repos!.map((x) => x.path)).toEqual(["b", "a"]);

    expect((await send("POST", `/api/projects/${id}/repos`, { order: ["a", "b"] })).status).toBe(200);
    expect(((await (await get(`/api/projects/${id}`)).json()) as { project: Project }).project.repos!.map((x) => x.path)).toEqual(["a", "b"]);
    expect((await send("POST", `/api/projects/${id}/repos`, { order: ["a"] })).status).toBe(400);
    expect(((await (await send("PATCH", `/api/projects/${id}`, { repos: ["b", "a"] })).json()) as Project).repos!.map((x) => x.path)).toEqual(["b", "a"]);

    const info = (await (await get(`/api/projects/${id}/info`)).json()) as { repos: Array<{ path: string; detected: { lastCommit?: { subject: string } } }>; loose: string[] };
    expect(info.repos.map((x) => x.path)).toEqual(["b", "a"]);
    expect(info.repos[0].detected.lastCommit?.subject).toBe("first");
    expect(info.loose).toEqual(["notes.txt"]);
  });

  it("lists each active project's open sessions with the brain each thinks with", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "owl-papi-s-")));
    git(dir, "init", "-q", "-b", "main");
    writeFileSync(join(dir, "a.txt"), "a");
    git(dir, "add", "-A");
    git(dir, "-c", "user.email=t@e.st", "-c", "user.name=T", "commit", "-q", "-m", "first");
    const p = await hub.projects.create({ name: "Sessions", machine: "local", path: dir });
    const conv = (id: string) => hub.store.createConversation({ kind: "task", agentId: "assistant", title: id }).id;
    const row = (id: string, status: string, conversationId: string) =>
      hub.db
        .prepare("insert into tasks(id, agent_id, conversation_id, title, goal, created_by, status, project_id, created_at, updated_at) values (?, 'assistant', ?, ?, 'g', 'user', ?, ?, ?, ?)")
        .run(id, conversationId, `Title ${id}`, status, p.id, `2026-12-06T00:00:0${id.at(-1)}.000Z`, `2026-12-06T00:00:0${id.at(-1)}.000Z`);
    const c1 = conv("t1");
    row("task_sess0001", "waiting_input", c1);
    hub.store.createSession({ conversationId: c1, agentId: "assistant", brainRef: "codex@local", background: false });
    row("task_sess0002", "queued", conv("t2"));
    row("task_sess0003", "done", conv("t3"));
    const list = (await (await get("/api/projects/sessions")).json()) as Array<{ id: string; projectId: string; title: string; status: string; brain?: string }>;
    const mine = list.filter((s) => s.projectId === p.id);
    expect(mine).toEqual([
      { id: "task_sess0002", projectId: p.id, title: "Title task_sess0002", status: "queued", brain: "fake" },
      { id: "task_sess0001", projectId: p.id, title: "Title task_sess0001", status: "waiting_input", brain: "codex" },
    ]);
    await hub.projects.archive(p.id, { removeFiles: false });
    expect(((await (await get("/api/projects/sessions")).json()) as Array<{ projectId: string }>).some((s) => s.projectId === p.id)).toBe(false);
  });

  it("a refusal is said in the person's language", async () => {
    const r = await fetch(`${base}/api/projects/check?machine=local&path=${encodeURIComponent(hub.config.dataDir)}`, { headers: { ...headers, "x-piomio-locale": "ru" } });
    const c = (await r.json()) as FolderCheck;
    expect(c.kind).toBe("refused");
    expect(c.kind === "refused" && c.reason).toContain("данные самого Piomio");
  });

  it("taking a computer's permission back needs that computer", async () => {
    expect((await send("DELETE", `/api/machines/mach_nope/project-repos?path=${encodeURIComponent("/home/me/code")}`)).status).toBe(409);
  });

  describe("workflows over the API", () => {
    let p: Project;
    const json = async <T>(r: Response): Promise<T> => {
      expect(r.status, await r.clone().text()).toBeLessThan(300);
      return (await r.json()) as T;
    };
    const flow = { name: "Code then me", maxRounds: 2, stages: [{ id: "code", nodes: [{ id: "code", kind: "code" }] }, { id: "you", nodes: [{ id: "you", kind: "gate" }] }] };

    beforeAll(async () => {
      const dir = join(realpathSync(mkdtempSync(join(tmpdir(), "owl-papi-w-"))), "site");
      mkdirSync(dir);
      git(dir, "init", "-q", "-b", "main");
      git(dir, "config", "user.email", "t@e.com");
      git(dir, "config", "user.name", "T");
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "site", version: "2.1.0" }));
      git(dir, "add", "-A");
      git(dir, "commit", "-q", "-m", "first");
      p = await hub.projects.create({ name: "Flowsite", machine: "local", path: dir });
    });

    it("PATCH keeps a description and facts; info says what the repository says of itself", async () => {
      const now = await json<Project>(await send("PATCH", `/api/projects/${p.id}`, { description: "The company site", meta: { links: [{ label: "Prod", url: "https://example.com" }], bogus: 1 } }));
      expect(now).toMatchObject({ description: "The company site", meta: { links: [{ label: "Prod", url: "https://example.com" }] } });
      expect((now.meta as Record<string, unknown>).bogus).toBeUndefined();
      const info = await json<{ project: Project; detected: { version?: string; stack?: string[] }; stats: Record<string, number> }>(await get(`/api/projects/${p.id}/info`));
      expect(info.detected).toMatchObject({ version: "2.1.0", stack: ["Node.js"] });
      expect(info.stats).toEqual({ working: 0, needsYou: 0, done: 0, failed: 0 });
    });

    it("templates come in the reader's language, all valid", async () => {
      const list = await json<Array<{ id: string; name: string; workflow: { stages: unknown[] } }>>(await fetch(`${base}/api/workflow-templates?project=${p.id}`, { headers: { ...headers, "x-piomio-locale": "ru" } }));
      expect(list.map((x) => x.id)).toContain("classic-ci");
      expect(list.find((x) => x.id === "code-review")?.name).toBe("Код + ревью");
      for (const t of list) expect((await json<{ problems: unknown[] }>(await send("POST", `/api/projects/${p.id}/workflows/validate`, t.workflow))).problems, t.id).toEqual([]);
    });

    it("validate names the problems; POST, PUT and DELETE keep the project's list", async () => {
      const v = await json<{ problems: Array<{ key: string }> }>(await send("POST", `/api/projects/${p.id}/workflows/validate`, { name: "x", maxRounds: 3, stages: [{ id: "s", nodes: [{ id: "ship", kind: "ship", ship: { pr: true, waitCi: true, merge: true } }] }] }));
      expect(v.problems.map((x) => x.key)).toContain("noRemote");
      const bad = await send("POST", `/api/projects/${p.id}/workflows`, { name: "", maxRounds: 3, stages: [] });
      expect(bad.status).toBe(400);
      let now = await json<Project>(await send("POST", `/api/projects/${p.id}/workflows`, { ...flow, id: "ignored" }));
      expect(now.workflows?.map((w) => [w.id, !!w.isDefault])).toEqual([["code-then-me", true]]);
      now = await json<Project>(await send("PUT", `/api/projects/${p.id}/workflows/code-then-me`, { ...flow, maxRounds: 4 }));
      expect(now.workflows?.[0].maxRounds).toBe(4);
      expect((await send("PUT", `/api/projects/${p.id}/workflows/nope`, flow)).status).toBe(404);
      now = await json<Project>(await send("POST", `/api/projects/${p.id}/workflows`, { ...flow, name: "Spare" }));
      now = await json<Project>(await send("DELETE", `/api/projects/${p.id}/workflows/spare`));
      expect(now.workflows?.map((w) => w.id)).toEqual(["code-then-me"]);
    });

    it("draft: the quick model's broken answer is sent back once with its problems", async () => {
      const asked: string[] = [];
      const real = hub.workflowModel;
      const answers = [
        `{"workflow": {"name": "Bad", "maxRounds": 3, "stages": [{"id": "a", "nodes": [{"id": "r", "kind": "run", "commands": []}]}]}}`,
        `Here: {"workflow": ${JSON.stringify({ ...flow, name: "From words" })}, "said": "Made it"}`,
      ];
      hub.workflowModel = { ask: async (prompt) => (asked.push(prompt), { text: answers.shift() ?? "", ref: "fake" }) };
      try {
        const r = await json<{ workflow: { name: string }; said?: string }>(await send("POST", `/api/projects/${p.id}/workflows/draft`, { text: "code, then I look" }));
        expect(r).toMatchObject({ workflow: { name: "From words" }, said: "Made it" });
        expect(asked).toHaveLength(2);
        expect(asked[1]).toContain("run node has no commands");
        answers.push("no json", "still none");
        expect((await send("POST", `/api/projects/${p.id}/workflows/draft`, { text: "x" })).status).toBe(422);
      } finally {
        hub.workflowModel = real;
      }
    });

    it("a task from the project's page goes through its workflow; the side column shows its stage; the person approves", async () => {
      const t = await json<Task>(await send("POST", `/api/projects/${p.id}/tasks`, { goal: "Fix the footer" }));
      expect(t.flow?.workflowId).toBe("code-then-me");
      const waiting = async () => {
        for (let i = 0; i < 150; i++) {
          const s = (await json<ProjectSession[]>(await get("/api/projects/sessions"))).find((x) => x.id === t.id);
          if (s?.stage?.status === "waiting") return s;
          await new Promise((r) => setTimeout(r, 100));
        }
        throw new Error("the gate never waited");
      };
      expect((await waiting()).stage).toEqual({ title: "You decide", status: "waiting" });
      expect((await send("POST", `/api/tasks/${t.id}/flow`, { action: "nope" })).status).toBe(400);
      expect((await send("POST", `/api/tasks/${t.id}/flow`, { action: "skip", node: "code" })).status).toBe(409);
      const done = await json<Task>(await send("POST", `/api/tasks/${t.id}/flow`, { action: "approve" }));
      expect(done.status).toBe("done");
      expect((await send("POST", `/api/projects/${p.id}/tasks`, { goal: "x", workflow: "nope" })).status).toBe(404);
    });
  });
});
