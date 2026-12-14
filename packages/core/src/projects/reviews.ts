// Reviews a person checks (table reviews, replicated): one per gate attempt or task end. A row keeps its task, gate,
// round, status and times in columns, the rest (summary, doubts, items and their marks, answers, note) as JSON. Every
// write is told on the bus (review.updated) with the whole review, so every device shows the same marks.

import type { Review, ReviewStatus } from "@piomio/shared";
import { newId, nowIso, REVIEW_LIMITS } from "@piomio/shared";
import type { Db } from "../db.ts";
import type { EventBus } from "../bus.ts";
import { LocalizedError } from "../i18n.ts";

interface Row {
  id: string;
  task_id: string;
  node_id: string | null;
  round: number;
  status: string;
  data: string;
  created_at: string;
  answered_at: string | null;
}

type Data = Omit<Review, "id" | "taskId" | "nodeId" | "round" | "status" | "createdAt" | "answeredAt">;

function toReview(r: Row): Review {
  const d = JSON.parse(r.data) as Data;
  return { id: r.id, taskId: r.task_id, ...(r.node_id ? { nodeId: r.node_id } : {}), round: r.round, ...d, status: r.status as ReviewStatus, createdAt: r.created_at, ...(r.answered_at ? { answeredAt: r.answered_at } : {}) };
}

function dataOf(r: Review): Data {
  const { id: _i, taskId: _t, nodeId: _n, round: _r, status: _s, createdAt: _c, answeredAt: _a, ...d } = r;
  return d;
}

export class ReviewStore {
  private readonly db: Db;
  private readonly bus: EventBus;
  constructor(db: Db, bus: EventBus) {
    this.db = db;
    this.bus = bus;
  }

  create(r: Omit<Review, "id" | "createdAt" | "status"> & { status?: ReviewStatus }): Review {
    const review: Review = { ...r, id: newId("rv_"), status: r.status ?? "open", createdAt: nowIso() };
    this.put(review);
    return review;
  }

  get(id: string): Review | undefined {
    const r = this.db.prepare("select * from reviews where id = ?").get(id) as Row | undefined;
    return r ? toReview(r) : undefined;
  }

  /** A task's reviews, oldest first. */
  forTask(taskId: string): Review[] {
    return (this.db.prepare("select * from reviews where task_id = ? order by created_at, rowid").all(taskId) as unknown as Row[]).map(toReview);
  }

  /** The task's review waiting for the person, if any. */
  open(taskId: string): Review | undefined {
    const r = this.db.prepare("select * from reviews where task_id = ? and status = 'open' order by created_at desc, rowid desc limit 1").get(taskId) as Row | undefined;
    return r ? toReview(r) : undefined;
  }

  /** A tick or a comment on one item (null clears it). Only on an open review. */
  mark(id: string, itemId: string, m: { ok?: boolean | null; comment?: string | null }): Review {
    const r = this.mustOpen(id);
    const i = r.items.findIndex((x) => x.id === itemId);
    if (i < 0) throw new LocalizedError("review.notFound", undefined, 404);
    const item = { ...r.items[i] };
    if (m.ok === null) delete item.ok;
    else if (typeof m.ok === "boolean") item.ok = m.ok;
    if (m.comment === null || (typeof m.comment === "string" && !m.comment.trim())) delete item.comment;
    else if (typeof m.comment === "string") item.comment = m.comment.trim().slice(0, REVIEW_LIMITS.comment);
    const next = { ...r, items: r.items.map((x, k) => (k === i ? item : x)) };
    this.put(next);
    return next;
  }

  /** The person's (or an agent's on their words) answer: the review is closed. */
  answer(id: string, status: Exclude<ReviewStatus, "open">, o: { note?: string; by: string }): Review {
    const r = this.mustOpen(id);
    const note = o.note?.trim().slice(0, REVIEW_LIMITS.note);
    const next: Review = { ...r, status, by: o.by, answeredAt: nowIso(), ...(note ? { note } : {}) };
    this.put(next);
    return next;
  }

  /** The task's open reviews no answer will come to (its gate skipped, the task finished or cancelled): closed. */
  closeOpen(taskId: string, by: string): void {
    const rows = this.db.prepare("select * from reviews where task_id = ? and status = 'open'").all(taskId) as unknown as Row[];
    for (const r of rows) this.put({ ...toReview(r), status: "closed", by, answeredAt: nowIso() });
  }

  /** The task's open reviews, oldest first. */
  openOf(taskId: string): Review[] {
    return (this.db.prepare("select * from reviews where task_id = ? and status = 'open' order by created_at, rowid").all(taskId) as unknown as Row[]).map(toReview);
  }

  /** Tasks with a review still open (the sweep that finds stale pages looks at these). */
  tasksWithOpen(): string[] {
    return (this.db.prepare("select distinct task_id from reviews where status = 'open'").all() as Array<{ task_id: string }>).map((r) => r.task_id);
  }

  /** An open review nothing waits on now: "superseded" (pointing at the page its gate went on with, if any) or, the task being over, "closed". */
  supersede(id: string, o: { by: string; current?: string; closed?: boolean }): Review | undefined {
    const r = this.get(id);
    if (!r || r.status !== "open") return undefined;
    const next: Review = o.closed ? { ...r, status: "closed", by: o.by, answeredAt: nowIso() } : { ...r, status: "superseded", by: o.by, answeredAt: nowIso(), ...(o.current ? { supersededBy: o.current } : {}) };
    this.put(next);
    return next;
  }

  /** The agent's own review takes the place of the hub's facts page: the old one is "replaced", the new one open. */
  replace(id: string, next: Omit<Review, "id" | "createdAt" | "status">): Review {
    const old = this.mustOpen(id);
    this.put({ ...old, status: "replaced", answeredAt: nowIso() });
    return this.create(next);
  }

  private mustOpen(id: string): Review {
    const r = this.get(id);
    if (!r) throw new LocalizedError("review.notFound", undefined, 404);
    if (r.status === "superseded") throw new LocalizedError("review.superseded", undefined, 409);
    if (r.status !== "open") throw new LocalizedError("review.closed", undefined, 409);
    return r;
  }

  private put(r: Review): void {
    this.db
      .prepare("insert into reviews(id, task_id, node_id, round, status, data, created_at, answered_at) values (?,?,?,?,?,?,?,?) on conflict(id) do update set status = excluded.status, data = excluded.data, answered_at = excluded.answered_at")
      .run(r.id, r.taskId, r.nodeId ?? null, r.round, r.status, JSON.stringify(dataOf(r)), r.createdAt, r.answeredAt ?? null);
    this.bus.emit("review.updated", r);
  }
}
