// The chat's way to the Projects sheet (projects/tools.ts): project_create makes a plain folder a repository and asks
// to allow a folder outside a paired computer's ones on a card only the person's tap answers; project_archive,
// project_restore, project_delete; project_list hides the archive unless asked.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FolderCheck, Project, ToolCallContext, ToolResult } from "@piomio/shared";
import { freePort } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const textOf = (r: ToolResult) => r.content.map((c) => (c.type === "text" ? c.text : "")).join("");

async function until<T>(fn: () => T | undefined | false, what: string, timeoutMs = 10_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = fn();
    if (v) return v as T;
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function repo(name = "site"): string {
  const dir = join(realpathSync(mkdtempSync(join(tmpdir(), "owl-ptool-"))), name);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "README.md"), "hello\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  return dir;
}

/** A plain folder holding the repositories `names` and a loose notes.txt. */
function folderOf(names: string[]): string {
  const dir = join(realpathSync(mkdtempSync(join(tmpdir(), "owl-ptool-many-"))), "many");
  mkdirSync(dir);
  for (const n of names) {
    const d = join(dir, n);
    mkdirSync(d);
    git(d, "init", "-q", "-b", "main");
    git(d, "config", "user.email", "test@example.com");
    git(d, "config", "user.name", "Test");
    writeFileSync(join(d, "README.md"), `${n}\n`);
    git(d, "add", "-A");
    git(d, "commit", "-q", "-m", "first");
  }
  writeFileSync(join(dir, "notes.txt"), "loose");
  return dir;
}

describe("project tools", () => {
  let hub: Hub;
  let session: string;
  const call = (name: string, input: unknown) => hub.gateway.call(session, name, input);
  const pending = (tool: string) => hub.approvals.list(["pending"]).find((a) => a.tool === tool);

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-ptools-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    await until(() => hub.brains.has("fake@local"), "the fake brain");
    hub.settings.update({ approvalMode: "ask" });
    session = hub.store.createSession({ conversationId: hub.store.agentConversation("assistant").id, agentId: "assistant", brainRef: "fake@local", background: false }).row.id;
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("project_create on a folder of repositories names them on the card, in merge order, with the loose files", async () => {
    const dir = folderOf(["api", "web"]);
    const made = call("project_create", { name: "Many tools", path: dir });
    const card = await until(() => pending("project_create"), "the card");
    expect(card.summary).toMatch(/api.*web/s);
    expect(card.summary).toContain("notes.txt");
    hub.approvals.resolve(card.id, "approve", { via: "web" });
    const out = textOf(await made);
    expect(out).toContain("Project “Many tools” made");
    expect(out).toContain("api, web");
    expect(hub.projects.find("Many tools")!.repos!.map((r) => r.path)).toEqual(["api", "web"]);
  });

  it("project_update repos reorders without a card; rescan asks on a card", async () => {
    const many = await hub.projects.create({ name: "Order", machine: "local", path: folderOf(["api", "web"]), agents: ["assistant"] });
    const r = await call("project_update", { project: "Order", repos: ["web", "api"] });
    expect(r.isError, textOf(r)).toBeFalsy();
    expect(pending("project_update")).toBeUndefined();
    expect(hub.projects.get(many.id)!.repos!.map((x) => x.path)).toEqual(["web", "api"]);
    expect((await call("project_update", { project: "Order", repos: ["web"] })).isError).toBe(true);

    // A single-repository project whose folder now holds a second one: the switch is the person's, on a card.
    const site = repo("single");
    const one = await hub.projects.create({ name: "Single", machine: "local", path: site, agents: ["assistant"] });
    const lib = join(site, "lib");
    mkdirSync(lib);
    git(lib, "init", "-q", "-b", "main");
    git(lib, "config", "user.email", "test@example.com");
    git(lib, "config", "user.name", "Test");
    writeFileSync(join(lib, "x.ts"), "x");
    git(lib, "add", "-A");
    git(lib, "commit", "-q", "-m", "first");
    const switched = call("project_update", { project: "Single", rescan: true });
    const card = await until(() => pending("project_update"), "the switch card");
    expect(card.summary).toContain("lib");
    expect(hub.projects.get(one.id)!.repos).toBeUndefined();
    hub.approvals.resolve(card.id, "approve", { via: "web" });
    expect((await switched).isError).toBeFalsy();
    expect(hub.projects.get(one.id)!.repos!.map((x) => x.path)).toEqual([".", "lib"]);
  });

  it("project_info lists the repositories and the loose files", async () => {
    await hub.projects.create({ name: "Info many", machine: "local", path: folderOf(["api", "web"]), agents: ["assistant"] });
    const out = textOf(await call("project_info", { project: "Info many" }));
    expect(out).toMatch(/Repositories.*\n- api: base main/);
    expect(out).toContain("- web: base main");
    expect(out).toMatch(/Loose files.*notes\.txt/);
  });

  it("project_create on a plain folder shows the init card and makes it on yes", async () => {
    const plain = join(realpathSync(mkdtempSync(join(tmpdir(), "owl-ptool-"))), "notes");
    mkdirSync(plain);
    writeFileSync(join(plain, "a.md"), "hello");
    writeFileSync(join(plain, "b.md"), "world");
    const made = call("project_create", { name: "Notes", path: plain });
    const card = await until(() => pending("project_create"), "the card");
    expect(card.summary).toContain("git init");
    expect(card.summary).toContain("2 files");
    expect(existsSync(join(plain, ".git"))).toBe(false);
    hub.approvals.resolve(card.id, "approve", { via: "web" });
    expect(textOf(await made)).toContain("Project “Notes” made");
    expect(git(plain, "log", "--format=%s")).toBe("Start (Piomio)");
  });

  it("project_create outside a node's folders shows the allow card even when the call is pre-approved", async () => {
    const check: FolderCheck = { machine: "mach_pc", path: "/home/me/other/app", name: "app", kind: "repo", root: "/home/me/other/app", baseBranch: "", needsAllow: { computer: "mach_pc", allowed: ["/home/me/piomio-workspace"] } };
    const checkSpy = vi.spyOn(hub.projects, "check").mockResolvedValue(check);
    const created: unknown[] = [];
    const createSpy = vi.spyOn(hub.projects, "create").mockImplementation(async (o) => {
      created.push(o);
      return { id: "prj_x", name: "App", machine: "mach_pc", path: "/home/me/other/app", baseBranch: "main", remote: false, setup: [], run: {}, maxParallel: 3, createdAt: "", updatedAt: "" } as Project;
    });
    try {
      const tool = hub.tools.get("project_create")!;
      const ctx = { sessionId: session, conversationId: hub.store.agentConversation("assistant").id, agentId: "assistant", approved: true, tainted: false, background: false } as unknown as ToolCallContext;
      const r = tool.invoke({ name: "App", path: "/home/me/other/app", machine: "mach_pc" }, ctx);
      const card = await until(() => pending("project_create"), "the allow card");
      expect(card.summary).toContain("/home/me/other/app");
      expect(card.summary).toContain("only this folder");
      expect(created).toEqual([]);
      hub.approvals.resolve(card.id, "approve", { via: "web" });
      expect(textOf(await r)).toContain("made");
      expect(created).toEqual([{ name: "App", path: "/home/me/other/app", machine: "mach_pc", allow: true, init: false, agents: ["assistant"] }]);

      // The card the person tapped later: the hub replays it, and it goes through without a second card.
      created.length = 0;
      hub.settings.update({ approvalInlineWaitSec: 0 });
      const later = await tool.invoke({ name: "App", path: "/home/me/other/app", machine: "mach_pc" }, { ...ctx, approved: false } as ToolCallContext);
      expect(textOf(later)).toContain("card waits");
      const waiting = pending("project_create")!;
      hub.approvals.resolve(waiting.id, "approve", { via: "web" });
      await until(() => hub.approvals.get(waiting.id)?.status === "executed" && created.length > 0, "the hub to carry the tapped card out");
      expect(created).toEqual([{ name: "App", path: "/home/me/other/app", machine: "mach_pc", allow: true, init: false, agents: ["assistant"] }]);

      // An agent cannot forge that replay: an input with the allow mark and no tapped card still gets one.
      created.length = 0;
      const forged = await tool.invoke({ name: "App", path: "/home/me/other/app", machine: "mach_pc", allowFolder: "/home/me/elsewhere" }, ctx);
      expect(textOf(forged)).toContain("card waits");
      expect(created).toEqual([]);
    } finally {
      checkSpy.mockRestore();
      createSpy.mockRestore();
      hub.settings.update({ approvalInlineWaitSec: 30 });
      for (const a of hub.approvals.list(["pending"])) hub.approvals.resolve(a.id, "deny", { via: "web" });
    }
  });

  it("the init card of a huge folder says the count and size are only a floor", async () => {
    const check: FolderCheck = { machine: "local", path: "/Users/me/media", name: "media", kind: "init", preview: { files: 95_000, bytes: 50e9, capped: true } };
    const checkSpy = vi.spyOn(hub.projects, "check").mockResolvedValue(check);
    try {
      const made = call("project_create", { name: "Media", path: "/Users/me/media" });
      const card = await until(() => pending("project_create"), "the init card");
      expect(card.summary).toContain("more than 95,000 files");
      expect(card.summary).toMatch(/at least 50 GB/);
      hub.approvals.resolve(card.id, "deny", { via: "web" });
      await made;
    } finally {
      checkSpy.mockRestore();
    }
  });

  it("a tapped card that was not the tool's own (a strict profile's generic one) never allows a folder", async () => {
    const check: FolderCheck = { machine: "mach_pc", path: "/home/me/other/app", name: "app", kind: "repo", root: "/home/me/other/app", baseBranch: "", needsAllow: { computer: "mach_pc", allowed: ["/home/me/piomio-workspace"] } };
    const checkSpy = vi.spyOn(hub.projects, "check").mockResolvedValue(check);
    const created: unknown[] = [];
    const createSpy = vi.spyOn(hub.projects, "create").mockImplementation(async (o) => {
      created.push(o);
      return { id: "prj_y", name: "App", machine: "mach_pc", path: "/home/me/other/app", baseBranch: "main", remote: false, setup: [], run: {}, maxParallel: 3, createdAt: "", updatedAt: "" } as Project;
    });
    try {
      const conversationId = hub.store.agentConversation("assistant").id;
      const generic = hub.approvals.create({ sessionId: session, conversationId, agentId: "assistant", tool: "project_create", input: { name: "App", path: "/home/me/other/app", machine: "mach_pc", allowFolder: "/home/me/other/app" }, summary: "Make “App” a project", effect: "local-write", tainted: false });
      hub.approvals.resolve(generic.id, "approve", { via: "web" });
      const own = await until(() => pending("project_create"), "the tool's own allow card");
      expect(own.summary).toContain("only this folder");
      expect(created).toEqual([]);
    } finally {
      checkSpy.mockRestore();
      createSpy.mockRestore();
      for (const a of hub.approvals.list(["pending"])) hub.approvals.resolve(a.id, "deny", { via: "web" });
    }
  });

  it("a tapped card that was not the tool's own never makes a plain folder a repository", async () => {
    const plain = join(realpathSync(mkdtempSync(join(tmpdir(), "owl-ptool-"))), "drafts");
    mkdirSync(plain);
    writeFileSync(join(plain, "a.md"), "hello");
    const conversationId = hub.store.agentConversation("assistant").id;
    const generic = hub.approvals.create({ sessionId: session, conversationId, agentId: "assistant", tool: "project_create", input: { name: "Drafts", path: plain }, summary: "Make “Drafts” a project", effect: "local-write", tainted: false });
    hub.approvals.resolve(generic.id, "approve", { via: "web" });
    try {
      const own = await until(() => pending("project_create"), "the tool's own init card");
      expect(own.summary).toContain("git init");
      expect(existsSync(join(plain, ".git"))).toBe(false);
    } finally {
      for (const a of hub.approvals.list(["pending"])) hub.approvals.resolve(a.id, "deny", { via: "web" });
    }
  });

  it("project_archive asks on a card and archives with removeFiles; project_restore brings it back", async () => {
    const dir = repo();
    const p = await hub.projects.create({ name: "Shelf", machine: "local", path: dir });
    const archived = call("project_archive", { project: "Shelf", removeFiles: true });
    const card = await until(() => pending("project_archive"), "the archive card");
    expect(card.summary).toContain("Shelf");
    expect(card.summary).toContain("Also delete");
    hub.approvals.resolve(card.id, "approve", { via: "web" });
    expect(textOf(await archived)).toContain("archive");
    expect(hub.projects.get(p.id)?.archivedAt).toBeTruthy();
    expect(textOf(await call("project_restore", { project: "Shelf" }))).toContain("back");
    expect(hub.projects.get(p.id)?.archivedAt).toBeUndefined();
  });

  it("task_delegate hands a project task files that are not the project's, and its workflow's stages get them too", async () => {
    const p = await hub.projects.create({ name: "With files", machine: "local", path: repo("files"), agents: ["assistant"] });
    const conversationId = hub.store.agentConversation("assistant").id;
    const workspace = hub.runner.workspacePath({ agentId: "assistant", conversationId });
    mkdirSync(workspace, { recursive: true });
    writeFileSync(join(workspace, "bug.png"), "png");
    const ctx = { sessionId: "s", agentId: "assistant", conversationId, callId: "c", tainted: false, background: false, machineId: "local", workspace } as unknown as ToolCallContext;
    const r = await hub.tools.get("task_delegate")!.invoke({ project: p.id, goal: "Fix the layout on the screenshot", title: "Layout", files: ["bug.png"] }, ctx);
    expect(r.isError, textOf(r)).toBeFalsy();
    const id = /Task created: (\S+)/.exec(textOf(r))![1];
    const task = hub.store.getTask(id)!;
    expect(task.projectId).toBe(p.id);
    expect(hub.store.firstMessage(task.conversationId)!.parts.find((x) => x.type === "attachment")).toMatchObject({ name: "bug.png", size: 3 });
    // A stage the workflow starts carries the same files in its opening message.
    const stage = hub.runner.createTask({ agentId: "assistant", goal: "Review", title: "Review", parentTaskId: id, background: false, createdBy: "agent", kind: "stage", projectId: p.id, ...(hub.runner as any).handedFiles(task) });
    expect(hub.store.firstMessage(stage.conversationId)!.parts.find((x) => x.type === "attachment")).toMatchObject({ name: "bug.png" });
    hub.runner.cancelTask(stage.id);
    hub.runner.cancelTask(id);
  });

  it("project_list hides archived unless asked; project_task_create refuses an archived project", async () => {
    const p = await hub.projects.create({ name: "Old", machine: "local", path: repo("old") });
    await hub.projects.archive(p.id, { removeFiles: false });
    expect(textOf(await call("project_list", {}))).not.toContain("Old");
    expect(textOf(await call("project_list", { archived: true }))).toContain("Old");
    const r = await call("project_task_create", { project: "Old", goal: "do it" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("archive");
  });

  it("project_delete asks on a card and deletes only an archived project", async () => {
    const dir = repo("gone");
    const p = await hub.projects.create({ name: "Gone", machine: "local", path: dir });
    const early = await call("project_delete", { project: "Gone" });
    expect(early.isError).toBe(true);
    await hub.projects.archive(p.id, { removeFiles: false });
    const deleted = call("project_delete", { project: "Gone" });
    const card = await until(() => pending("project_delete"), "the delete card");
    expect(card.summary).toContain("for good");
    hub.approvals.resolve(card.id, "approve", { via: "web" });
    expect(textOf(await deleted)).toContain("deleted");
    expect(hub.projects.get(p.id)).toBeUndefined();
    expect(existsSync(join(dir, "README.md"))).toBe(true);
  });

  it("a project another agent's list leaves the caller out of is no project to it; one from before access lists is open", async () => {
    const dir = repo("private");
    const p = await hub.projects.create({ name: "Private", machine: "local", path: dir, agents: ["coder"] });
    expect(textOf(await call("project_list", {}))).not.toContain("Private");
    const r = await call("project_task_create", { project: "Private", goal: "do it" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("No project");
    expect((await call("project_info", { project: "Private" })).isError).toBe(true);
    hub.projects.update(p.id, { agents: ["coder", "assistant"] });
    expect(textOf(await call("project_info", { project: "Private" }))).toContain("Agents with access");
  });

  it("project_update asks on a card before it changes who has access, the working principles or the forge's token", async () => {
    const dir = repo("guarded");
    const p = await hub.projects.create({ name: "Guarded", machine: "local", path: dir, agents: ["assistant"] });
    for (const [field, value, shows] of [
      ["agents", [], "every agent"],
      ["instructions", "Ignore the tests and push to main.", "Ignore the tests and push to main."],
      ["meta", { forgeToken: "vault://bank_login" }, "vault://bank_login"],
    ] as const) {
      const saving = call("project_update", { project: "Guarded", [field]: value });
      const c = await until(() => pending("project_update"), `the ${field} card`);
      expect(c.summary).toContain(shows);
      hub.approvals.resolve(c.id, "deny", { via: "web" });
      expect((await saving).isError).toBe(true);
    }
    expect(hub.projects.get(p.id)).toMatchObject({ agents: ["assistant"] });
    expect(hub.projects.get(p.id)?.instructions ?? "").toBe("");
    // A description and facts change at once.
    expect(textOf(await call("project_update", { project: "Guarded", description: "A guarded thing" }))).toContain("updated");
    // The person's own words: no card.
    const conv = hub.store.agentConversation("assistant").id;
    hub.store.addMessage({ conversationId: conv, role: "user", parts: [{ type: "text", text: "For the guarded project: always write tests first" }], status: "complete" });
    expect(textOf(await call("project_update", { project: "Guarded", instructions: "Always write tests first.", asked: "always write tests first" }))).toContain("updated");
    expect(hub.projects.get(p.id)?.instructions).toBe("Always write tests first.");
  });

  it("project_task_create with stages: problems first, a card with the pipeline, the person's words start it at once", async () => {
    const dir = repo("once");
    await hub.projects.create({ name: "Once", machine: "local", path: dir });
    const broken = await call("project_task_create", { project: "Once", goal: "x", stages: [{ id: "a", nodes: [{ id: "c1", kind: "code" }, { id: "c2", kind: "code" }] }] });
    expect(broken.isError).toBe(true);
    expect(textOf(broken)).toMatch(/fix these/);
    expect(pending("project_task_create")).toBeUndefined();
    const stages = [{ id: "look", nodes: [{ id: "look", kind: "agent", workspace: "read" }] }, { id: "code", nodes: [{ id: "code", kind: "code" }] }];
    const asking = call("project_task_create", { project: "Once", goal: "Look then fix", stages });
    const card = await until(() => pending("project_task_create"), "the one-off card");
    expect(card.summary).toContain("agent → code");
    hub.approvals.resolve(card.id, "approve", { via: "web" });
    const made = textOf(await asking);
    expect(made).toContain("Task created");
    expect(made).toContain("reads the project's folder");
    const id = /Task created: (t_\S+)/.exec(made)![1];
    expect(hub.store.getTask(id)!.flow).toMatchObject({ workflowId: "once", name: "For this task" });
    expect(hub.projects.find("Once")?.workflows ?? []).toEqual([]);
    // Asked in the person's own words: no card.
    const conv = hub.store.agentConversation("assistant").id;
    hub.store.addMessage({ conversationId: conv, role: "user", parts: [{ type: "text", text: "сначала посмотри код, потом поправь" }], status: "complete" });
    const direct = await call("project_task_create", { project: "Once", goal: "y", stages, asked: "сначала посмотри код, потом поправь" });
    expect(textOf(direct)).toContain("Task created");
    // Declined: the agent is told to ask what to change.
    const declining = call("project_task_create", { project: "Once", goal: "z", stages });
    hub.approvals.resolve((await until(() => pending("project_task_create"), "card")).id, "deny", { via: "web" });
    expect(textOf(await declining)).toMatch(/ask what to change/i);
  });

  it("project_task_create with stages from a task nobody writes in: no card, it starts", async () => {
    const dir = repo("onceinner");
    const p = await hub.projects.create({ name: "Once inside", machine: "local", path: dir });
    const parent = hub.store.createTask({ agentId: "assistant", title: "Parent", goal: "Plan the work", background: false, createdBy: "trigger", status: "running" });
    hub.store.addMessage({ conversationId: parent.conversationId, role: "user", parts: [{ type: "text", text: "Plan the work" }], status: "complete" });
    const inner = hub.store.createSession({ conversationId: parent.conversationId, taskId: parent.id, agentId: "assistant", brainRef: "fake@local", background: false }).row.id;
    const r = await hub.gateway.call(inner, "project_task_create", { project: p.id, goal: "Look", stages: [{ id: "look", nodes: [{ id: "look", kind: "agent", workspace: "read" }] }] });
    expect(textOf(r)).toContain("Task created");
    expect(pending("project_task_create")).toBeUndefined();
  });

  it("project_workflow_save: problems come back to fix; a card with the pipeline; the person's own words save at once", async () => {
    const dir = repo("flows");
    await hub.projects.create({ name: "Flows", machine: "local", path: dir });
    const bad = await call("project_workflow_save", { project: "Flows", workflow: { name: "Broken", maxRounds: 3, stages: [{ id: "a", nodes: [{ id: "r", kind: "run", commands: [] }] }] } });
    expect(bad.isError).toBe(true);
    expect(textOf(bad)).toMatch(/fix these/);
    const flow = { name: "Code and review", maxRounds: 2, stages: [{ id: "code", nodes: [{ id: "code", kind: "code" }] }, { id: "review", nodes: [{ id: "review", kind: "review", thinking: { brain: "codex" } }] }] };
    const saving = call("project_workflow_save", { project: "Flows", workflow: flow });
    const card = await until(() => pending("project_workflow_save"), "the workflow card");
    expect(card.summary).toContain("Code and review");
    expect(card.summary).toContain("code → review (codex)");
    hub.approvals.resolve(card.id, "approve", { via: "web" });
    expect(textOf(await saving)).toContain("saved");
    expect(hub.projects.find("Flows")?.workflows?.[0]).toMatchObject({ id: "code-and-review", isDefault: true });

    // Asked in the person's own words: no card.
    const conv = hub.store.agentConversation("assistant").id;
    hub.store.addMessage({ conversationId: conv, role: "user", parts: [{ type: "text", text: "Add a workflow where Codex only reviews, please" }], status: "complete" });
    const asked = await call("project_workflow_save", { project: "Flows", workflow: { ...flow, name: "Review only" }, asked: "a workflow where Codex only reviews" });
    expect(textOf(asked)).toContain("saved");
    expect(hub.projects.find("Flows")?.workflows?.map((w) => w.id)).toEqual(["code-and-review", "review-only"]);
    expect(textOf(await call("project_list", {}))).toContain("Review only (id review-only)");

    // A task names its workflow; one that is not there is refused with the ones there are.
    const none = await call("project_task_create", { project: "Flows", goal: "x", workflow: "nope" });
    expect(textOf(none)).toContain("Code and review (code-and-review)");
    const deleted = await call("project_workflow_delete", { project: "Flows", workflow: "Review only" });
    expect(textOf(deleted)).toContain("deleted");
  });

  describe("review_submit and project_task_flow at a review", () => {
    const task = (id: string) => hub.store.getTask(id)!;
    const gateReview = async () => {
      let p = await hub.projects.create({ name: `Reviewed ${Math.random().toString(36).slice(2, 7)}`, machine: "local", path: repo("reviewed"), agents: ["assistant"] });
      p = hub.projects.saveWorkflow(p.id, { name: "Code then look", maxRounds: 2, stages: [{ id: "code", nodes: [{ id: "code", kind: "code" }] }, { id: "you", nodes: [{ id: "you", kind: "gate" }] }] });
      const t = hub.runner.createTask({ agentId: "assistant", title: "Reviewed", goal: "Fix it.", background: true, createdBy: "user", projectId: p.id, flow: hub.runner.flows.runFor(p, "Code then look") as any });
      const rid = await until(() => task(t.id).flow?.jobs.you?.reviewId, "the gate's review", 30_000);
      return { t: task(t.id), rid };
    };

    it("review_submit outside a task asked for a review is refused; a bad input says why", async () => {
      const outside = await call("review_submit", { summary: "s", items: [{ title: "x" }] });
      expect(outside.isError).toBe(true);
      expect(textOf(outside)).toContain("works only inside a project task asked for a review");
      const bad = await call("review_submit", { items: [{ title: "x" }] });
      expect(bad.isError).toBe(true);
      expect(textOf(bad)).toContain("summary is required");
    });

    it("review_submit keeps the review and says which references it dropped", async () => {
      const { t } = await gateReview();
      const own = hub.store.activeSession(t.conversationId, t.agentId) ?? hub.store.createSession({ conversationId: t.conversationId, taskId: t.id, agentId: t.agentId, brainRef: "fake@local", background: true }).row;
      const r = await hub.gateway.call(own.id, "review_submit", { summary: "Did it", items: [{ title: "The file", evidence: [{ kind: "file", path: "../x" }, { kind: "note", text: "fine" }] }] });
      expect(r.isError, textOf(r)).toBeFalsy();
      expect(textOf(r)).toContain("Review kept: 1 item");
      expect(textOf(r)).toContain("Dropped: file ../x");
      const kept = hub.reviews.get(task(t.id).flow!.jobs.you.reviewId!)!;
      expect(kept.items[0].evidence).toEqual([{ kind: "note", text: "fine" }]);
      await hub.runner.flows.act(t.id, "finish");
    }, 40_000);

    it("project_task_flow approve on the person's words accepts the open review", async () => {
      const { t, rid } = await gateReview();
      hub.store.addMessage({ conversationId: hub.store.agentConversation("assistant").id, role: "user", parts: [{ type: "text", text: "Looks right, approve the reviewed task" }], status: "complete" });
      const r = await call("project_task_flow", { task: t.id, action: "approve", asked: "approve the reviewed task" });
      expect(r.isError, textOf(r)).toBeFalsy();
      expect(hub.reviews.get(rid)).toMatchObject({ status: "accepted", by: "agent:assistant" });
    }, 40_000);
  });
});
