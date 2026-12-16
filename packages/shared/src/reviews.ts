// Reviews: what the person checks at a gate of a project task's workflow, or at the end of a task that changed code.
// The agent that did the work hands in items with evidence (review_submit); the hub keeps facts apart from the agent's
// words; the person ticks or comments each item, then accepts or sends the work back. Design:
// docs/superpowers/specs/2026-12-08-review-page-design.md (Part 3).

import type { LibraryItem } from "./types.ts";
import type { JobStatus, WorkflowRun } from "./workflows.ts";
import type { Check } from "./forges/types.ts";

/** What an item points at: the hub fills the facts (diff, commits, run, ci, pr, file), the rest is the agent's. */
export type EvidenceRef =
  | { kind: "diff"; repo?: string; path?: string; since?: string }
  | { kind: "commits"; repo?: string }
  | { kind: "run"; nodeId: string }
  | { kind: "ci"; repo?: string }
  | { kind: "pr"; repo?: string }
  | { kind: "file"; path: string; repo?: string }
  | { kind: "attachment"; id: string }
  | { kind: "link"; url: string; label?: string }
  | { kind: "note"; text: string };

export const EVIDENCE_KINDS = ["diff", "commits", "run", "ci", "pr", "file", "attachment", "link", "note"] as const;

export interface ReviewItem {
  /** i1, i2… in the order the agent gave them. */
  id: string;
  title: string;
  detail?: string;
  evidence: EvidenceRef[];
  /** The person's tick: accepted. */
  ok?: boolean;
  /** The person's comment: what to change (on a ticked item, a note that sends nothing back). */
  comment?: string;
  /** The previous round's comment on the same item, and the agent's answer to it. */
  prev?: { comment: string; answer?: string };
}

/**
 * replaced: a facts page the agent's own review took the place of; closed: its gate stopped waiting without an answer
 * (skipped, the task finished or was cancelled); superseded: left open while its gate went on without it (another page
 * came for the gate, or the gate passed or was sent back on another one), so no answer to it counts.
 */
export type ReviewStatus = "open" | "accepted" | "sent_back" | "replaced" | "closed" | "superseded";

export interface Review {
  id: string;
  taskId: string;
  /** The gate it belongs to; none for an end-of-task review. */
  nodeId?: string;
  /** The workflow's round when it was made. */
  round: number;
  summary: string;
  doubts?: string;
  items: ReviewItem[];
  /** The agent's answers to the previous round's comments. */
  answers?: Array<{ itemId: string; text: string }>;
  /** Built by the hub from facts alone (no review came from the agent). */
  facts?: true;
  /** The work had read outside content (a web page, an email…) when the page was made: links and commands need a look. */
  tainted?: true;
  status: ReviewStatus;
  /** The person's comment on the whole. */
  note?: string;
  /** A superseded page: the page its gate (or the task's end) went on with, when there is one. */
  supersededBy?: string;
  /** Who answered it: "user", "agent:<id>". */
  by?: string;
  createdAt: string;
  answeredAt?: string;
}

/** What review_submit takes. `was`: the previous review's item this one continues. */
export interface ReviewInput {
  summary: string;
  doubts?: string;
  items: Array<{ title: string; detail?: string; evidence?: EvidenceRef[]; was?: string }>;
  answers?: Array<{ itemId: string; text: string }>;
}

export const REVIEW_LIMITS = { items: 30, evidence: 8, title: 200, detail: 4000, summary: 4000, comment: 4000, note: 4000 };

const str = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
const opt = (v: unknown): string | undefined => str(v, 500);

/** One evidence reference as the agent wrote it, or undefined when it is not one. */
function cleanRef(raw: unknown): EvidenceRef | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const repo = opt(r.repo);
  const withRepo = <T extends object>(o: T): T => (repo ? { ...o, repo } : o);
  switch (r.kind) {
    case "diff": {
      const path = opt(r.path);
      const since = typeof r.since === "string" && /^[0-9a-f]{7,40}(,[0-9a-f]{7,40})*$/.test(r.since) ? r.since : undefined;
      return withRepo({ kind: "diff" as const, ...(path ? { path } : {}), ...(since ? { since } : {}) });
    }
    case "commits":
      return withRepo({ kind: "commits" as const });
    case "ci":
      return withRepo({ kind: "ci" as const });
    case "pr":
      return withRepo({ kind: "pr" as const });
    case "run": {
      const nodeId = opt(r.nodeId);
      return nodeId ? { kind: "run", nodeId } : undefined;
    }
    case "file": {
      const path = opt(r.path);
      return path ? withRepo({ kind: "file" as const, path }) : undefined;
    }
    case "attachment": {
      const id = str(r.id, 2000);
      return id ? { kind: "attachment", id } : undefined;
    }
    case "link": {
      const url = str(r.url, 2000);
      if (!url || !/^https?:\/\//i.test(url)) return undefined;
      const label = opt(r.label);
      return { kind: "link", url, ...(label ? { label } : {}) };
    }
    case "note": {
      const text = str(r.text, REVIEW_LIMITS.detail);
      return text ? { kind: "note", text } : undefined;
    }
    default:
      return undefined;
  }
}

/** review_submit's input, checked and cut to the limits; an English error the agent reads when it cannot be. */
export function cleanReviewInput(raw: unknown): ReviewInput | { error: string } {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const summary = str(r.summary, REVIEW_LIMITS.summary);
  if (!summary) return { error: "summary is required" };
  const list = Array.isArray(r.items) ? r.items : [];
  if (!list.length) return { error: "give at least one item" };
  if (list.length > REVIEW_LIMITS.items) return { error: `at most ${REVIEW_LIMITS.items} items` };
  const items: ReviewInput["items"] = [];
  for (const it of list) {
    const o = (it && typeof it === "object" ? it : {}) as Record<string, unknown>;
    const title = str(o.title, REVIEW_LIMITS.title);
    if (!title) return { error: "every item needs a title" };
    const detail = str(o.detail, REVIEW_LIMITS.detail);
    const evidence = (Array.isArray(o.evidence) ? o.evidence : []).map(cleanRef).filter((e): e is EvidenceRef => !!e).slice(0, REVIEW_LIMITS.evidence);
    const was = opt(o.was);
    items.push({ title, ...(detail ? { detail } : {}), ...(evidence.length ? { evidence } : {}), ...(was ? { was } : {}) });
  }
  const doubts = str(r.doubts, REVIEW_LIMITS.summary);
  const answers = (Array.isArray(r.answers) ? r.answers : [])
    .map((a) => {
      const o = (a && typeof a === "object" ? a : {}) as Record<string, unknown>;
      const itemId = opt(o.itemId);
      const text = str(o.text, REVIEW_LIMITS.comment);
      return itemId && text ? { itemId, text } : undefined;
    })
    .filter((a): a is { itemId: string; text: string } => !!a);
  return { summary, ...(doubts ? { doubts } : {}), items, ...(answers.length ? { answers } : {}) };
}

const sameTitle = (a: string, b: string) => a.trim().toLowerCase().replace(/\s+/g, " ") === b.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * The items of a new round's review: fresh ids, and each one that continues an item of the previous review (by `was`,
 * else by its title) carries that item's comment and the agent's answer to it.
 */
export function carryPrev(items: ReviewInput["items"], prev: Review | undefined, answers: ReviewInput["answers"]): ReviewItem[] {
  return items.map((it, i) => {
    const before = prev ? (it.was ? prev.items.find((p) => p.id === it.was) : prev.items.find((p) => sameTitle(p.title, it.title))) : undefined;
    const answer = before ? answers?.find((a) => a.itemId === before.id)?.text : undefined;
    return {
      id: `i${i + 1}`,
      title: it.title,
      ...(it.detail ? { detail: it.detail } : {}),
      evidence: it.evidence ?? [],
      ...(before?.comment ? { prev: { comment: before.comment, ...(answer ? { answer } : {}) } } : {}),
    };
  });
}

/**
 * Whether an open review is still the page the flow waits on: its gate waits and points at it, or (no gate) the task's
 * end review is it. Any other open review is stale: nothing will take its answer.
 */
export function reviewIsCurrent(f: Pick<WorkflowRun, "jobs" | "endReview"> | undefined, r: Pick<Review, "id" | "nodeId">): boolean {
  if (!f) return false;
  if (r.nodeId) {
    const j = f.jobs[r.nodeId];
    return j?.status === "waiting" && j.reviewId === r.id;
  }
  return f.endReview?.reviewId === r.id;
}

/** The page a stale review gave way to: what its gate (or the task's end) points at now, if that is another page. */
export function currentReviewOf(f: Pick<WorkflowRun, "jobs" | "endReview"> | undefined, r: Pick<Review, "id" | "nodeId">): string | undefined {
  const id = r.nodeId ? f?.jobs[r.nodeId]?.reviewId : f?.endReview?.reviewId;
  return id && id !== r.id ? id : undefined;
}

export function reviewCounts(r: Pick<Review, "items">): { unticked: number; comments: number } {
  return { unticked: r.items.filter((i) => !i.ok).length, comments: r.items.filter((i) => i.comment?.trim()).length };
}

/** Send back is open when an item is not accepted or there is a note on the whole. */
export function canSendBack(r: Pick<Review, "items">, note?: string): boolean {
  return r.items.some((i) => !i.ok) || !!note?.trim();
}

function refWords(e: EvidenceRef): string {
  switch (e.kind) {
    case "diff":
    case "file":
      return [e.kind, [e.repo, e.path].filter(Boolean).join("/")].filter(Boolean).join(" ");
    case "commits":
    case "ci":
    case "pr":
      return [e.kind, e.repo].filter(Boolean).join(" ");
    case "run":
      return `run ${e.nodeId}`;
    case "attachment":
      return `attachment ${e.id}`;
    case "link":
      return `link ${e.url}`;
    case "note":
      return "note";
  }
}

/** What the agent hears when the person sends the work back: each item not accepted, then the note on the whole. */
export function sendBackText(r: Review): string {
  const lines = ["The person checked your work and sent it back. Change what each item says, then end your turn; on the next review answer each comment (review_submit answers)."];
  const back = r.items.filter((i) => !i.ok);
  if (back.length) {
    lines.push("");
    for (const i of back) {
      lines.push(`- ${i.title} (item ${i.id}): ${i.comment?.trim() || "not accepted, no comment"}`);
      if (i.evidence.length) lines.push(`  evidence: ${i.evidence.map(refWords).join("; ")}`);
    }
  }
  if (r.note?.trim()) lines.push("", `On the whole: ${r.note.trim()}`);
  return lines.join("\n");
}

/** What one evidence reference of a review shows now, and where it comes from (the hub reads it when the page opens it). */
export type EvidenceContent =
  | { kind: "diff"; from: "git"; diff: string; truncated: boolean }
  | { kind: "commits"; from: "git"; commits: Array<{ sha: string; subject: string; at: string }> }
  | { kind: "run"; from: "hub"; node: string; status: JobStatus; summary?: string; log?: string }
  | { kind: "ci"; from: "ci"; checks: Check[]; pr?: { number: number; url: string } }
  | { kind: "pr"; from: "forge"; pr?: { number: number; url: string } }
  | { kind: "file"; from: "git"; path: string; text?: string; image?: { mime: string; base64: string }; binary?: true; truncated?: boolean }
  | { kind: "attachment"; from: "agent"; item: LibraryItem }
  | { kind: "link"; from: "agent"; url: string; label?: string }
  | { kind: "note"; from: "agent"; text: string }
  | { kind: "gone"; why: string };
