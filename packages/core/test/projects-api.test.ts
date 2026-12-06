// The Projects sheet's API (server/api.ts): a folder is listed, checked, added (made a repository after the person's
// yes), archived, restored and deleted; the person's own repository is never touched.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FolderCheck, Project } from "@piomio/shared";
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
});
