// A review's evidence: the references an agent hands in are checked (paths inside the task's worktree, its nodes, the
// agent's library, web links), the hub fetches what they show from git, the flow and the forge, and a review the agent
// never sent is built from facts alone. Design: docs/superpowers/specs/2026-12-08-review-page-design.md (Part 3).

import type { EvidenceRef, JobStatus, LibraryItem, Review, ReviewInput, Task } from "@piomio/shared";
import type { Check } from "@piomio/shared/repo-flow";
import type { Store } from "../store.ts";
import type { LibraryQuery } from "../library.ts";
import type { Projects } from "./index.ts";

/** What a review's evidence reads: the task, its project's git and forge, the agents' libraries (the Hub has all). */
export interface EvidenceHub {
  store: Store;
  projects: Projects;
  library(q?: LibraryQuery): { items: LibraryItem[] };
}
import { t } from "../i18n.ts";
import { nodeLabel } from "./workflow.ts";

/** The most of one diff a review shows (chars). */
export const REVIEW_DIFF_MAX = 400_000;
/** The most of a text file a review shows (chars). */
export const REVIEW_FILE_MAX = 200_000;

export type EvidenceContent =
  | { kind: "diff"; from: "git"; diff: string; truncated: boolean }
  | { kind: "commits"; from: "git"; commits: Array<{ sha: string; subject: string; at: string }> }
  | { kind: "run"; from: "hub"; node: string; status: JobStatus; summary?: string; log?: string }
  | { kind: "ci"; from: "ci"; checks: Check[]; pr?: { number: number; url: string } }
  | { kind: "pr"; from: "forge"; pr?: { number: number; url: string } }
  | { kind: "file"; from: "git"; path: string; text?: string; image?: { mime: string; base64: string }; truncated?: boolean }
  | { kind: "attachment"; from: "agent"; item: LibraryItem }
  | { kind: "link"; from: "agent"; url: string; label?: string }
  | { kind: "note"; from: "agent"; text: string }
  | { kind: "gone"; why: string };

const LIBRARY_MAX = 500;

/** An item of the agent's library by its id, if it is still there. */
function libraryItem(hub: EvidenceHub, agentId: string, id: string): LibraryItem | undefined {
  return hub.library({ agentId, limit: LIBRARY_MAX }).items.find((it) => it.id === id);
}

const relative = (path: string) => !!path && !path.startsWith("/") && !/^[a-zA-Z]:[\\/]/.test(path) && !path.split(/[\\/]/).includes("..");

/**
 * The references a review may keep: a file or diff path inside the worktree, a repository the task has, a node of its
 * flow, an item of the writer's library, a web link. The rest is dropped, each with a line saying why (English: the
 * agent reads it in the tool's result).
 */
export function checkRefs(hub: EvidenceHub, task: Task, writerAgentId: string, items: ReviewInput["items"]): { items: ReviewInput["items"]; dropped: string[] } {
  const dropped: string[] = [];
  const p = task.projectId ? hub.projects.get(task.projectId) : undefined;
  const repos = p && task.worktree ? hub.projects.reviewRepos(task, p) : [];
  const repoOk = (repo?: string) => (repo ? repos.includes(repo) || repos.includes(`./${repo}`) : repos.length === 1);
  const nodes = new Set((task.flow?.stages ?? []).flatMap((s) => s.nodes.map((n) => n.id)));
  const keep = (e: EvidenceRef): string | undefined => {
    switch (e.kind) {
      case "note":
        return undefined;
      case "link":
        return /^https?:\/\//i.test(e.url) ? undefined : "not a web link";
      case "run":
        return nodes.has(e.nodeId) ? undefined : "no such node in this workflow";
      case "attachment":
        return libraryItem(hub, writerAgentId, e.id) ? undefined : "not in your library (send it into the chat with send_files first)";
      case "file":
      case "diff":
      case "commits":
      case "ci":
      case "pr":
        if (!task.worktree) return "this task has no worktree";
        if (!repoOk(e.repo)) return e.repo ? `no repository ${e.repo} in this task` : `name the repository (${repos.join(", ")})`;
        if ((e.kind === "file" || e.kind === "diff") && e.path !== undefined && !relative(e.path)) return "outside the worktree";
        return undefined;
    }
  };
  const words = (e: EvidenceRef) => [e.kind, "path" in e ? e.path : "nodeId" in e ? e.nodeId : "id" in e ? e.id : "url" in e ? e.url : ""].filter(Boolean).join(" ");
  const out = items.map((it) => {
    const evidence = (it.evidence ?? []).filter((e) => {
      const why = keep(e);
      if (why) dropped.push(`${words(e)}: ${why}`);
      return !why;
    });
    return { ...it, evidence };
  });
  return { items: out, dropped };
}

/** What one evidence reference of a review shows now, from where it comes. */
export async function evidenceContent(hub: EvidenceHub, review: Review, itemId: string, n: number): Promise<EvidenceContent> {
  const item = review.items.find((i) => i.id === itemId);
  const e = item?.evidence[n];
  if (!e) return { kind: "gone", why: "no such evidence" };
  const task = hub.store.getTask(review.taskId);
  const p = task?.projectId ? hub.projects.get(task.projectId) : undefined;
  try {
    switch (e.kind) {
      case "note":
        return { kind: "note", from: "agent", text: e.text };
      case "link":
        return { kind: "link", from: "agent", url: e.url, ...(e.label ? { label: e.label } : {}) };
      case "attachment": {
        // Checked against the writer's library when the review came: its id names it in whichever agent's library.
        const it = findInAny(hub, e.id);
        return it ? { kind: "attachment", from: "agent", item: it } : { kind: "gone", why: "no longer in the library" };
      }
      case "run": {
        const job = task?.flow?.jobs[e.nodeId];
        if (!job) return { kind: "gone", why: "no such node" };
        return { kind: "run", from: "hub", node: e.nodeId, status: job.status, ...(job.summary ? { summary: job.summary } : {}), ...(job.log ? { log: job.log } : {}) };
      }
      case "pr":
        return { kind: "pr", from: "forge", ...(task?.flow?.pr ? { pr: task.flow.pr } : {}) };
      case "ci": {
        const pr = task?.flow?.pr;
        if (!task || !p || !pr || !task.worktree) return { kind: "ci", from: "ci", checks: [] };
        return { kind: "ci", from: "ci", checks: (await hub.projects.prChecks(task, p, pr.number)).checks, pr };
      }
      case "diff":
      case "commits":
      case "file": {
        if (!task || !p || !task.worktree) return { kind: "gone", why: "the task's worktree is gone" };
        if (e.kind === "commits") return { kind: "commits", from: "git", commits: await hub.projects.commits(task, p, { ...(e.repo ? { repo: e.repo } : {}) }) };
        if (e.kind === "diff") {
          const d = await hub.projects.reviewDiff(task, p, { ...(e.repo ? { repo: e.repo } : {}), ...(e.path ? { path: e.path } : {}), max: REVIEW_DIFF_MAX });
          return { kind: "diff", from: "git", diff: d.diff, truncated: d.truncated };
        }
        const f = await hub.projects.readFile(task, p, { ...(e.repo ? { repo: e.repo } : {}), path: e.path, max: REVIEW_FILE_MAX });
        if ("gone" in f) return { kind: "gone", why: `${e.path} is not in the worktree now` };
        return { kind: "file", from: "git", path: e.path, ...(f.text !== undefined ? { text: f.text } : {}), ...(f.image ? { image: f.image } : {}), ...(f.truncated ? { truncated: true } : {}) };
      }
    }
  } catch (err) {
    return { kind: "gone", why: (err as Error).message };
  }
}

/** A library item by id in any agent's library (a review made by a stage child of another agent). */
function findInAny(hub: EvidenceHub, id: string): LibraryItem | undefined {
  return hub.library({ limit: LIBRARY_MAX }).items.find((it) => it.id === id);
}

/**
 * The review the hub builds when no agent sent one: the changes of each repository (diff and commits), each run node of
 * this round, the pull request with its checks; a task with no worktree, its result.
 */
export async function factsItems(hub: EvidenceHub, task: Task): Promise<ReviewInput["items"]> {
  const items: ReviewInput["items"] = [];
  const f = task.flow;
  const p = task.projectId ? hub.projects.get(task.projectId) : undefined;
  if (p && task.worktree) {
    const changed = await hub.projects.changed(task, p).catch(() => []);
    const all = hub.projects.reviewRepos(task, p);
    for (const r of changed) {
      const repo = all.length > 1 ? r.path : undefined;
      items.push({ title: t("review.changesIn", { repo: r.path === "." ? p.name : r.path }), evidence: [{ kind: "diff", ...(repo ? { repo } : {}) }, { kind: "commits", ...(repo ? { repo } : {}) }] });
    }
  }
  for (const s of f?.stages ?? []) {
    for (const n of s.nodes) {
      const j = f!.jobs[n.id];
      if (n.kind !== "run" || !j || j.status === "pending" || !j.startedAt) continue;
      items.push({ title: [nodeLabel(n), j.summary].filter(Boolean).join(": ").slice(0, 200), evidence: [{ kind: "run", nodeId: n.id }] });
    }
  }
  if (f?.pr) items.push({ title: t("review.pullRequest", { n: f.pr.number }), evidence: [{ kind: "pr" }, { kind: "ci" }] });
  if (!items.length) items.push({ title: t("review.result"), evidence: [{ kind: "note", text: task.result?.trim() || "—" }] });
  return items;
}
