// A review's evidence (projects/evidence.ts): the agent's references are checked against the task's worktree, flow and
// library; the hub shows git's own diff, commits and files, says when something is gone, cuts what is too big, and
// builds a review from facts when no agent sent one.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Project, Review, Task, WorkflowRun } from "@piomio/shared";
import { freePort } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";
import { checkRefs, evidenceContent, factsItems, REVIEW_DIFF_MAX } from "../src/projects/evidence.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function repo(): string {
  const dir = join(realpathSync(mkdtempSync(join(tmpdir(), "owl-evidence-"))), "site");
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "README.md"), "hello\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  return dir;
}

describe("review evidence", () => {
  let hub: Hub;
  let project: Project;
  let task: Task;

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-evidence-hub-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    project = await hub.projects.create({ name: "Site", machine: "local", path: repo(), agents: ["assistant"] });
    project = hub.projects.saveWorkflow(project.id, { id: "", name: "Code, test, gate", maxRounds: 2, stages: [{ id: "code", nodes: [{ id: "code", kind: "code" }] }, { id: "checks", nodes: [{ id: "test", kind: "run", commands: ["echo ok"] }] }, { id: "you", nodes: [{ id: "you", kind: "gate" }] }] });
    const flow = hub.runner.flows.runFor(project, "Code, test, gate") as WorkflowRun;
    flow.jobs.test = { status: "passed", attempts: 1, startedAt: new Date().toISOString(), summary: "tests 6/6", log: "6 passed" };
    task = hub.store.createTask({ agentId: "assistant", title: "Cache", goal: "Add a cache", background: true, createdBy: "user", projectId: project.id, flow });
    const made = await hub.projects.prepareWorktree(task, project);
    task = hub.store.updateTask(task.id, { worktree: made.worktree, branch: made.branch })!;
    mkdirSync(join(task.worktree!, "src"));
    writeFileSync(join(task.worktree!, "src", "cache.ts"), "export const ttl = 5;\n");
    git(task.worktree!, "add", "-A");
    git(task.worktree!, "commit", "-q", "-m", "cache: ttl");
    writeFileSync(join(task.worktree!, "notes.md"), "# Notes\n");
    git(task.worktree!, "add", "-A");
    git(task.worktree!, "commit", "-q", "-m", "notes");
    // A report the agent sent into its chat: in its library.
    mkdirSync(join(hub.config.dataDir, "workspaces", "assistant"), { recursive: true });
    writeFileSync(join(hub.config.dataDir, "workspaces", "assistant", "report.md"), "# Report\n");
    const conv = hub.store.agentConversation("assistant");
    hub.store.addMessage({ conversationId: conv.id, role: "assistant", agentId: "assistant", parts: [{ type: "attachment", path: "assistant/report.md", name: "report.md", mimeType: "text/markdown" }], status: "complete" });
  }, 60_000);

  afterAll(async () => {
    await hub?.stop();
  });

  const review = (items: Review["items"]): Review => hub.reviews.create({ taskId: task.id, nodeId: "you", round: 0, summary: "s", items });

  it("keeps good references and drops the rest, saying why", () => {
    const item = hub.library({ agentId: "assistant" }).items.find((i) => i.name === "report.md")!;
    const r = checkRefs(hub, task, "assistant", [
      {
        title: "Cache",
        evidence: [
          { kind: "diff", path: "src/cache.ts" },
          { kind: "file", path: "notes.md" },
          { kind: "run", nodeId: "test" },
          { kind: "attachment", id: item.id },
          { kind: "link", url: "https://example.com" },
          { kind: "file", path: "../etc/passwd" },
          { kind: "run", nodeId: "nope" },
          { kind: "attachment", id: "someone/else.md" },
          { kind: "link", url: "javascript:alert(1)" },
          { kind: "diff", repo: "api" },
        ],
      },
    ]);
    expect(r.items[0].evidence!.map((e) => e.kind)).toEqual(["diff", "file", "run", "attachment", "link"]);
    expect(r.dropped).toEqual([
      "file ../etc/passwd: outside the worktree",
      "run nope: no such node in this workflow",
      "attachment someone/else.md: not in your library (send it into the chat with send_files first)",
      "link javascript:alert(1): not a web link",
      "diff: no repository api in this task",
    ]);
  });

  it("shows git's diff, commits and files; says when a file is gone", async () => {
    const r = review([{ id: "i1", title: "Cache", evidence: [{ kind: "diff", path: "src/cache.ts" }, { kind: "commits" }, { kind: "file", path: "notes.md" }, { kind: "run", nodeId: "test" }, { kind: "note", text: "mine" }] }]);
    const diff = await evidenceContent(hub, r, "i1", 0);
    expect(diff).toMatchObject({ kind: "diff", from: "git", truncated: false });
    expect((diff as { diff: string }).diff).toContain("+export const ttl = 5;");
    expect((diff as { diff: string }).diff).not.toContain("Notes");
    const commits = await evidenceContent(hub, r, "i1", 1);
    expect(commits).toMatchObject({ kind: "commits", from: "git" });
    expect((commits as { commits: Array<{ subject: string }> }).commits.map((c) => c.subject)).toEqual(["notes", "cache: ttl"]);
    expect(await evidenceContent(hub, r, "i1", 2)).toEqual({ kind: "file", from: "git", path: "notes.md", text: "# Notes\n" });
    expect(await evidenceContent(hub, r, "i1", 3)).toMatchObject({ kind: "run", from: "hub", status: "passed", summary: "tests 6/6", log: "6 passed" });
    expect(await evidenceContent(hub, r, "i1", 4)).toEqual({ kind: "note", from: "agent", text: "mine" });
    expect(await evidenceContent(hub, r, "i1", 9)).toMatchObject({ kind: "gone" });
    // A later commit deleted the file the review points at.
    rmSync(join(task.worktree!, "notes.md"));
    git(task.worktree!, "commit", "-qam", "drop notes");
    expect(await evidenceContent(hub, r, "i1", 2)).toMatchObject({ kind: "gone" });
  });

  it("says a binary file is binary", async () => {
    writeFileSync(join(task.worktree!, "blob.bin"), Buffer.from([1, 0, 2, 0, 3]));
    const r = review([{ id: "i1", title: "Blob", evidence: [{ kind: "file", path: "blob.bin" }] }]);
    expect(await evidenceContent(hub, r, "i1", 0)).toEqual({ kind: "file", from: "git", path: "blob.bin", binary: true });
  });

  it("cuts a huge diff and says so", async () => {
    writeFileSync(join(task.worktree!, "big.lock"), "x".repeat(REVIEW_DIFF_MAX + 50_000).replace(/x{100}/g, (m) => `${m}\n`));
    git(task.worktree!, "add", "-A");
    git(task.worktree!, "commit", "-q", "-m", "a lockfile");
    const r = review([{ id: "i1", title: "All", evidence: [{ kind: "diff" }] }]);
    const d = await evidenceContent(hub, r, "i1", 0);
    expect(d).toMatchObject({ kind: "diff", truncated: true });
    expect((d as { diff: string }).diff.length).toBeLessThanOrEqual(REVIEW_DIFF_MAX + 2);
  });

  it("builds a review from facts: the changes and each run node", async () => {
    const items = await factsItems(hub, hub.store.getTask(task.id)!);
    expect(items[0]).toEqual({ title: "Changes in Site", evidence: [{ kind: "diff" }, { kind: "commits" }] });
    expect(items[1]).toEqual({ title: "Script: tests 6/6", evidence: [{ kind: "run", nodeId: "test" }] });
  });

  it("since a commit the person saw: diff items carry since, and the diff starts there", async () => {
    const now = hub.store.getTask(task.id)!;
    const seen = git(now.worktree!, "rev-parse", "HEAD");
    writeFileSync(join(now.worktree!, "later.md"), "# Later\n");
    git(now.worktree!, "add", "-A");
    git(now.worktree!, "commit", "-q", "-m", "later");
    const items = await factsItems(hub, now, { since: { ".": { sha: seen, patch: "" } } });
    expect(items[0].evidence[0]).toEqual({ kind: "diff", since: seen });
    const d = await hub.projects.reviewDiff(now, project, { since: seen, max: REVIEW_DIFF_MAX });
    expect(d.diff).toContain("later.md");
    expect(d.diff).not.toContain("cache.ts");
    const shown = await evidenceContent(hub, review([{ id: "i1", title: "Since", evidence: [{ kind: "diff", since: seen }] }]), "i1", 0);
    expect((shown as { diff: string }).diff).toContain("later.md");
    expect((shown as { diff: string }).diff).not.toContain("cache.ts");
  });
});
