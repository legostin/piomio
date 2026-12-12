// "Earlier": what waited for the person and how it ended. The list of what waits (attention.ts) is read from live
// state and keeps nothing, so an item that leaves it would be gone without a trace: a card that expired overnight, a
// question the agent stopped waiting on. When an item leaves, the leader writes one row here with how it ended, read
// at that moment from the item's own record (the approval, the message, the task). Rows are kept about a month.
//
// Read-only for the clients (GET /api/attention/earlier), and nothing here is for agents. What ended while no hub
// was leading is not recorded: nobody saw it leave.

import type { AttentionItem, AttentionOutcome, AttentionPast } from "@piomio/shared";
import { newId } from "@piomio/shared";
import type { ApprovalService } from "./approvals.ts";
import type { EventBus } from "./bus.ts";
import type { Db } from "./db.ts";
import type { GoalEngine } from "./goals/engine.ts";
import type { GoalStore } from "./goals/store.ts";
import type { SecretIntake } from "./secrets.ts";
import type { Store } from "./store.ts";

/** How long a row is kept. */
export const EARLIER_KEPT_MS = 30 * 24 * 60 * 60_000;
/** How many rows the clients show. */
export const EARLIER_SHOWN = 50;

export interface AttentionLogDeps {
  db: Db;
  bus: EventBus;
  store: Store;
  approvals: ApprovalService;
  secrets: SecretIntake;
  goals?: () => GoalStore | undefined;
  goalEngine?: () => GoalEngine | undefined;
  /** How long quick replies wait before they count as left behind (attention.ts). */
  questionWaitMs: number;
  /** How long an action auto mode stopped stays the person's to allow (attention.ts). */
  stopWaitMs: number;
  /** The person put this quiet row away themselves (Attention.putAwayByPerson). */
  putAway?: (itemId: string) => boolean;
  now?: () => number;
}

type Ending = { outcome: AttentionOutcome; via?: string };

/** The surfaces a person answers from, by one name each: the phone app is "device" on an approval and "app" on a message. */
function surface(via: string | undefined): string | undefined {
  if (!via) return undefined;
  if (via === "device" || via === "app") return "phone";
  // Not the person's doing: a rule, auto mode, the timer, the request's own words.
  if (via === "rule" || via === "auto" || via === "timeout" || via === "request") return undefined;
  return via.slice(0, 40);
}

export class AttentionLog {
  private d: AttentionLogDeps;

  constructor(d: AttentionLogDeps) {
    this.d = d;
    // What an agent or a group chat asked goes with it.
    d.bus.on("agent.removed", (e) => void d.db.prepare("delete from attention_log where agent_id = ?").run(e.agentId));
    d.bus.on("group.deleted", (e) => void d.db.prepare("delete from attention_log where conversation_id = ?").run(e.conversationId));
  }

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  /** How an item that left the list ended, by what its own record says now. Undefined: it did not end, its chat went. */
  ending(item: AttentionItem): Ending | undefined {
    const { store } = this.d;
    if (item.approval) {
      const a = this.d.approvals.get(item.approval.id);
      if (!a || a.status === "pending") return undefined;
      if (a.status === "expired") return { outcome: "expired" };
      const via = surface(a.resolvedVia);
      return { outcome: a.status === "denied" || a.status === "blocked" ? "denied" : "allowed", ...(via ? { via } : {}) };
    }
    if (item.kind === "question") {
      const m = item.messageId ? store.getMessage(item.messageId) : undefined;
      if (!m) return undefined;
      const part = m.parts.find((p) => p.type === "choices");
      const wrote = store.personWroteAfter(m);
      if (wrote || (part?.type === "choices" && part.chosen !== undefined)) {
        const via = surface(wrote?.channel);
        return { outcome: "answered", ...(via ? { via } : {}) };
      }
      if (part?.type === "choices" && part.dismissed) return { outcome: "done" };
      // The reply is still being written: the turn that asked stopped waiting and went on.
      if (m.status === "streaming") return { outcome: "timed_out" };
      if (Date.parse(m.createdAt) <= this.now() - this.d.questionWaitMs) return { outcome: "expired" };
      return { outcome: "withdrawn" };
    }
    if (item.kind === "task") {
      const task = item.taskId ? store.getTask(item.taskId) : undefined;
      if (!task) return undefined;
      return { outcome: task.status === "cancelled" || task.status === "failed" ? "withdrawn" : "answered" };
    }
    if (item.kind === "decision") {
      const task = item.taskId ? store.getTask(item.taskId) : undefined;
      if (!task) return undefined;
      return { outcome: task.flow?.decisions?.find((d) => d.id === item.decision?.id)?.answeredAt ? "answered" : "withdrawn" };
    }
    if (item.kind === "secret") {
      const r = this.d.secrets.get(item.id.slice("secret:".length));
      if (!r) return undefined;
      return { outcome: r.status === "saved" ? "answered" : r.status === "cancelled" ? "done" : "expired" };
    }
    if (item.kind === "notice") {
      const n = this.d.db.prepare("select done_at, message_id from notifications where id = ?").get(item.id.slice("notice:".length)) as { done_at: string | null; message_id: string | null } | undefined;
      const m = n?.message_id ? store.getMessage(n.message_id) : undefined;
      if (!n || !m) return undefined;
      const wrote = store.personWroteAfter(m);
      const via = surface(wrote?.channel);
      if (wrote) return { outcome: "answered", ...(via ? { via } : {}) };
      // Neither answered nor put away: a task that waits speaks for it now (attention.ts), nothing ended.
      return n.done_at ? { outcome: "done" } : undefined;
    }
    if (item.kind === "stop") {
      // An action auto mode stopped: the person allowed it, put the row away, or its day ran out; else the chat went
      // on without it (they wrote there, the task took another turn).
      const a = item.stop ? this.d.approvals.get(item.stop.id) : undefined;
      if (!a) return undefined;
      if (a.status !== "blocked") {
        const via = surface(a.resolvedVia);
        return { outcome: "allowed", ...(via ? { via } : {}) };
      }
      if (this.d.putAway?.(item.id)) return { outcome: "done" };
      return { outcome: Date.parse(a.createdAt) <= this.now() - this.d.stopWaitMs ? "expired" : "withdrawn" };
    }
    // A wait for a brain or a computer is news, not a question: when it is over nothing is recorded.
    if (item.kind === "stall") return undefined;
    if (item.kind === "goal") {
      if (item.goal) {
        const g = this.d.goals?.()?.get(item.goal.id);
        if (!g || g.status === "proposed") return undefined;
        return { outcome: g.status === "dropped" ? "denied" : "allowed" };
      }
      // An agent stopped at today's budget ("goal-budget:<agent>:<date>"): more was given today, or the day ended.
      const today = this.d.goalEngine?.()?.day().date;
      return { outcome: today && item.id.endsWith(`:${today}`) ? "allowed" : "expired" };
    }
    return undefined;
  }

  /** Items left the list of what waits: each gets its row, and rows past their month go. */
  ended(items: AttentionItem[]): void {
    const at = new Date(this.now()).toISOString();
    const add = this.d.db.prepare("insert into attention_log(id, item, kind, agent_id, conversation_id, title, path, outcome, via, since, ended_at) values (?,?,?,?,?,?,?,?,?,?,?)");
    let wrote = false;
    for (const item of items) {
      const how = this.ending(item);
      if (!how) continue;
      add.run(newId("al_"), item.id, item.kind, item.agentId, item.conversationId, item.title, item.path, how.outcome, how.via ?? null, item.createdAt, at);
      wrote = true;
    }
    if (wrote) this.d.db.prepare("delete from attention_log where ended_at < ?").run(new Date(this.now() - EARLIER_KEPT_MS).toISOString());
  }

  /** What ended, the most recent first. */
  list(limit = EARLIER_SHOWN): AttentionPast[] {
    const rows = this.d.db.prepare("select * from attention_log order by ended_at desc, rowid desc limit ?").all(Math.max(1, Math.min(limit, 500))) as any[];
    return rows.map((r) => ({
      id: r.id,
      item: r.item,
      kind: r.kind,
      agentId: r.agent_id,
      title: r.title,
      path: r.path,
      outcome: r.outcome,
      ...(r.via ? { via: r.via } : {}),
      since: r.since,
      endedAt: r.ended_at,
    }));
  }
}
