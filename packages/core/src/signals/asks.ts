// Questions to the person about a thread, for a trigger that asks instead of waking its agent. A question waits a
// grace period first (the person may answer in the conversation themselves: then nothing is sent), takes in what else
// the conversation brings meanwhile, and goes out with the trigger's other due questions in one message, one push.
// Quiet hours hold questions until they end; past the trigger's hourly cap they wait for the hour to free. A question
// already sent changes in place, silently. The person writing in the thread, or its chat closing to agents, settles it.
//
// State lives with the trigger (threads.ts, trigger_state), so it survives a restart and a leader change: resume()
// arms the timers again. Everything that changes a trigger's questions runs under the trigger's lock; ask() is called
// by a run that already holds it.

import { randomBytes } from "node:crypto";
import type { TriggerEngine } from "./engine.ts";
import type { AskStatus } from "@piomio/shared";
import type { AskDelivery, AskItem } from "./host.ts";
import { LocalizedError } from "../i18n.ts";
import { ASKS_DONE_KEY, ASKS_DONE_MAX, ASKS_KEY, ASKS_SENT_KEY, PERSON_MS, THREAD_PREFIX, pruned, threadKey, type PendingAsk, type ThreadEntry, type ThreadState } from "./threads.ts";
import type { Trigger } from "./types.ts";

const HOUR_MS = 3600_000;
/** A question that could not go out is tried again this much later. */
const RETRY_MS = 60_000;
/** How often the threads past keeping are looked for. */
const SWEEP_MS = 6 * HOUR_MS;
/** Signals one question keeps (their ids), the newest. */
const ASK_SIGNALS = 50;

export interface AskInput {
  type: string;
  summary: string;
  title: string;
  plain?: boolean;
  signals: Array<{ id: string; type: string }>;
  /** When the newest of them came in (ISO): the person writing in the thread after it has answered it already. */
  newestAt?: string;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class ThreadAsks {
  private e: TriggerEngine;
  private timers = new Map<string, NodeJS.Timeout>();
  private stopped = false;
  private sweeper?: NodeJS.Timeout;

  constructor(e: TriggerEngine) {
    this.e = e;
  }

  private get store() {
    return this.e.ctx.store;
  }

  private get delivery(): AskDelivery | undefined {
    return this.e.ctx.asks;
  }

  /** The thread's state, or undefined. */
  thread(triggerId: string, thread: string): ThreadState | undefined {
    const s = this.store.stateGet(triggerId, threadKey(thread)) as ThreadState | undefined;
    return s && typeof s === "object" && Array.isArray(s.history) ? s : undefined;
  }

  /** The thread's state, or its key gone when nothing about it is left to remember (no question, no research, no recent history or reply). */
  saveThread(triggerId: string, s: ThreadState): void {
    const now = this.e.now();
    const kept = { ...s, history: pruned(s.history, now) };
    if (!kept.ask && !kept.taskId && !kept.history.length && !(kept.personAt && now - Date.parse(kept.personAt) < PERSON_MS)) this.store.stateDelete(triggerId, threadKey(s.thread));
    else this.store.stateSet(triggerId, threadKey(s.thread), kept);
  }

  /** Every trigger's threads looked over: what is past keeping goes (a start, and every few hours). */
  async sweep(): Promise<void> {
    for (const t of this.e.list()) {
      const keys = this.store.stateKeys(t.id, THREAD_PREFIX);
      if (!keys.length) continue;
      await this.e.withLock(t.id, async () => {
        for (const key of keys) {
          const s = this.thread(t.id, key.slice(THREAD_PREFIX.length));
          if (s) this.saveThread(t.id, s);
          else this.store.stateDelete(t.id, key);
        }
      });
    }
  }

  /** A line in the thread's history. */
  record(triggerId: string, thread: string, type: string, entry: Omit<ThreadEntry, "at">): void {
    const s = this.thread(triggerId, thread) ?? { thread, type, history: [] };
    s.history.push({ at: new Date(this.e.now()).toISOString(), ...entry });
    this.saveThread(triggerId, s);
  }

  private index(triggerId: string): Record<string, string> {
    const v = this.store.stateGet(triggerId, ASKS_KEY);
    return v && typeof v === "object" ? { ...(v as Record<string, string>) } : {};
  }

  private setIndex(triggerId: string, idx: Record<string, string>): void {
    if (Object.keys(idx).length) this.store.stateSet(triggerId, ASKS_KEY, idx);
    else this.store.stateDelete(triggerId, ASKS_KEY);
  }

  /** The thread's question settles: out of the index, off the state. */
  private settle(triggerId: string, s: ThreadState): void {
    if (!s.ask) return;
    const idx = this.index(triggerId);
    delete idx[s.ask.id];
    this.setIndex(triggerId, idx);
    delete s.ask;
  }

  /**
   * A run decided to ask the person (call it under the trigger's lock). A question already pending in the thread takes
   * the new summary and signals: a waiting one keeps its time, a sent one changes in place without a push.
   */
  async ask(t: Trigger, thread: string, a: AskInput): Promise<void> {
    const now = this.e.now();
    const s = this.thread(t.id, thread) ?? { thread, type: a.type, history: [] };
    s.title = a.title;
    // The person wrote there after what this run looked at (during the batch window, or while it waited its turn).
    if (!s.ask && a.newestAt && s.personAt && s.personAt >= a.newestAt) {
      this.saveThread(t.id, s);
      return;
    }
    if (s.ask) {
      s.ask.summary = a.summary;
      s.ask.title = a.title;
      if (a.plain) s.ask.plain = true;
      else delete s.ask.plain;
      s.ask.signals = [...s.ask.signals, ...a.signals].slice(-ASK_SIGNALS);
      if (s.ask.status === "sent" && s.ask.messageId) this.deliver(() => this.delivery?.update(s.ask!.messageId!, s.ask!.id, { body: a.summary }));
    } else {
      const ask: PendingAsk = {
        id: `q_${randomBytes(8).toString("hex")}`,
        status: "waiting",
        createdAt: new Date(now).toISOString(),
        sendAt: new Date(now + (t.ask?.graceSec ?? 0) * 1000).toISOString(),
        summary: a.summary,
        title: a.title,
        ...(a.plain ? { plain: true } : {}),
        signals: a.signals.slice(-ASK_SIGNALS),
      };
      s.ask = ask;
      s.history.push({ at: ask.createdAt, what: "asked", summary: a.summary });
      this.setIndex(t.id, { ...this.index(t.id), [ask.id]: thread });
    }
    this.saveThread(t.id, s);
    this.arm(t.id);
  }

  /** The person wrote in a thread of signals of `type`: a question still waiting is dropped, a sent one is answered. */
  async activity(type: string, thread: string, at?: string): Promise<void> {
    for (const t of this.listening(type)) {
      await this.e.withLock(t.id, async () => {
        // Kept even for a thread nothing is known of yet: a run of what came just before may still be on its way.
        const s = this.thread(t.id, thread) ?? { thread, type, history: [] };
        s.personAt = at ?? new Date(this.e.now()).toISOString();
        if (s.ask) {
          const ask = s.ask;
          if (ask.status === "sent" && ask.messageId) this.deliver(() => this.delivery?.update(ask.messageId!, ask.id, { status: "answered" }));
          s.history.push({ at: s.personAt, what: "answered" });
          this.settle(t.id, s);
        }
        this.saveThread(t.id, s);
        this.arm(t.id);
      });
    }
  }

  /** The thread's chat closed to agents: its question closes and its state goes. */
  async closed(type: string, thread: string): Promise<void> {
    for (const t of this.listening(type)) {
      await this.e.withLock(t.id, async () => {
        // What it said that still waits for a look goes first.
        this.e.pipeline.dropThread(t.id, thread);
        const s = this.thread(t.id, thread);
        if (!s) return;
        const ask = s.ask;
        if (ask?.status === "sent" && ask.messageId) this.deliver(() => this.delivery?.update(ask.messageId!, ask.id, { status: "closed" }));
        this.settle(t.id, s);
        this.store.stateDelete(t.id, threadKey(thread));
        this.arm(t.id);
      });
    }
  }

  /**
   * The person's answer to a question: Research starts the trigger agent's task on the conversation (tainted: it is
   * outside content), Not needed closes it. `token`: a button's signature (a channel's tap); the person's own app
   * passes none. An answer to a question already settled says how it went and does nothing.
   */
  async answer(askId: string, value: "research" | "dismiss", token?: string): Promise<{ status: AskStatus; taskId?: string }> {
    if (token !== undefined && token !== this.token(askId, value)) throw new LocalizedError("approval.badSignature", undefined, 403);
    const t = this.e.list().find((x) => this.index(x.id)[askId] !== undefined || this.done(x.id)[askId] !== undefined);
    if (!t) throw new LocalizedError("asks.notFound", undefined, 404);
    return this.e.withLock(t.id, async () => {
      const was = this.done(t.id)[askId];
      if (was) return { status: was.status, ...(was.taskId ? { taskId: was.taskId } : {}) };
      const thread = this.index(t.id)[askId];
      const s = thread !== undefined ? this.thread(t.id, thread) : undefined;
      const ask = s?.ask;
      if (!s || !ask || ask.id !== askId) throw new LocalizedError("asks.notFound", undefined, 404);
      let out: { status: AskStatus; taskId?: string };
      if (value === "research") {
        const run = await this.e.fire(
          t,
          "manual",
          { pipeline: { summary: ask.summary, context: { thread: s.thread, source: s.type, conversation: ask.title }, signals: ask.signals, external: true } },
          { force: true, tainted: true },
        );
        if (!run.taskId) throw new Error(run.detail ?? "the research could not start");
        out = { status: "researching", taskId: run.taskId };
        s.taskId = run.taskId;
        s.history.push({ at: new Date(this.e.now()).toISOString(), what: "researched" });
      } else {
        out = { status: "dismissed" };
        s.history.push({ at: new Date(this.e.now()).toISOString(), what: "dismissed", summary: ask.summary.slice(0, 300) });
      }
      if (ask.messageId) this.deliver(() => this.delivery?.update(ask.messageId!, ask.id, { status: out.status, ...(out.taskId ? { taskId: out.taskId } : {}) }));
      this.settle(t.id, s);
      this.remember(t.id, askId, out);
      this.saveThread(t.id, s);
      this.arm(t.id);
      return out;
    });
  }

  private done(triggerId: string): Record<string, { status: AskStatus; taskId?: string }> {
    const v = this.store.stateGet(triggerId, ASKS_DONE_KEY);
    return v && typeof v === "object" ? (v as Record<string, { status: AskStatus; taskId?: string }>) : {};
  }

  private remember(triggerId: string, askId: string, out: { status: AskStatus; taskId?: string }): void {
    const entries = Object.entries({ ...this.done(triggerId), [askId]: out }).slice(-ASKS_DONE_MAX);
    this.store.stateSet(triggerId, ASKS_DONE_KEY, Object.fromEntries(entries));
  }

  /** The signature of a button for `askId`. */
  token(askId: string, value: "research" | "dismiss"): string {
    return this.delivery?.sign(`ask:${askId}:${value}`) ?? "";
  }

  /** Every trigger's due questions, now (the timers do this by themselves; tests and a resume call it). */
  async flushDue(): Promise<void> {
    for (const t of this.e.list()) if (Object.keys(this.index(t.id)).length) await this.e.withLock(t.id, () => this.flush(t.id));
  }

  /** The timers again, from what the triggers keep (a start, a leader change). */
  resume(): void {
    this.stopped = false;
    for (const t of this.e.list()) this.arm(t.id);
    const sweep = () => void this.sweep().catch((err) => this.e.ctx.log.warn(`asks: the sweep failed: ${message(err)}`));
    sweep();
    clearInterval(this.sweeper);
    this.sweeper = setInterval(sweep, SWEEP_MS);
    this.sweeper.unref?.();
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.sweeper);
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  // ---------- internals ----------

  private listening(type: string): Trigger[] {
    return this.e.list().filter((t) => (t.on ?? []).some((o) => o.type === type));
  }

  private deliver(fn: () => void): void {
    try {
      fn();
    } catch (e) {
      this.e.ctx.log.warn(`asks: a question could not be changed: ${message(e)}`);
    }
  }

  /** The trigger's waiting questions, oldest first. */
  private waiting(triggerId: string): ThreadState[] {
    const out: ThreadState[] = [];
    for (const thread of new Set(Object.values(this.index(triggerId)))) {
      const s = this.thread(triggerId, thread);
      if (s?.ask?.status === "waiting") out.push(s);
    }
    return out.sort((a, b) => (a.ask!.createdAt < b.ask!.createdAt ? -1 : a.ask!.createdAt > b.ask!.createdAt ? 1 : 0));
  }

  /** Under the trigger's lock: what is due goes out together, unless quiet hours or the hour's cap hold it. */
  private async flush(triggerId: string): Promise<void> {
    if (this.stopped) return;
    const t = this.e.get(triggerId);
    const delivery = this.delivery;
    if (!t || !delivery) return;
    if (!t.enabled || !t.ask) {
      // Turned off, or no longer asking, while its questions waited: none of them goes out.
      for (const s of this.waiting(triggerId)) {
        this.settle(triggerId, s);
        this.saveThread(triggerId, s);
      }
      this.arm(triggerId);
      return;
    }
    const now = this.e.now();
    const due = this.waiting(triggerId).filter((s) => Date.parse(s.ask!.sendAt) <= now);
    if (due.length) {
      const hold = this.holdUntil(t, now, delivery);
      if (hold !== undefined) {
        for (const s of due) {
          s.ask!.sendAt = new Date(hold).toISOString();
          this.saveThread(triggerId, s);
        }
      } else {
        const items: AskItem[] = due.map((s) => ({ id: s.ask!.id, title: s.ask!.title, body: s.ask!.summary }));
        let sent: { messageId: string; notificationId: string } | undefined;
        try {
          sent = delivery.post({ agentId: t.agentId, triggerId, triggerName: t.name, items });
        } catch (e) {
          this.e.ctx.log.warn(`asks: trigger ${triggerId}: its questions could not be sent, tried again in a minute: ${message(e)}`);
          for (const s of due) {
            s.ask!.sendAt = new Date(now + RETRY_MS).toISOString();
            this.saveThread(triggerId, s);
          }
        }
        if (sent) {
          for (const s of due) {
            Object.assign(s.ask!, { status: "sent", messageId: sent.messageId, notificationId: sent.notificationId });
            this.saveThread(triggerId, s);
          }
          this.store.stateSet(triggerId, ASKS_SENT_KEY, [...this.sentTimes(triggerId, now), new Date(now).toISOString()]);
        }
      }
    }
    this.arm(triggerId);
  }

  /** The question messages sent within the last hour (ms). */
  private sentTimes(triggerId: string, now: number): string[] {
    const v = this.store.stateGet(triggerId, ASKS_SENT_KEY);
    return (Array.isArray(v) ? v : []).filter((x): x is string => typeof x === "string" && now - Date.parse(x) < HOUR_MS);
  }

  /** When due questions may go, if not now: the end of quiet hours, or when the hour's cap frees a slot. */
  private holdUntil(t: Trigger, now: number, delivery: AskDelivery): number | undefined {
    const quiet = delivery.quietEndsAt(new Date(now));
    if (quiet && quiet.getTime() > now) return quiet.getTime();
    const sent = this.sentTimes(t.id, now);
    const cap = t.ask?.perHour ?? 6;
    if (sent.length >= cap) return Math.min(...sent.map((x) => Date.parse(x))) + HOUR_MS;
    return undefined;
  }

  private arm(triggerId: string): void {
    clearTimeout(this.timers.get(triggerId));
    this.timers.delete(triggerId);
    if (this.stopped) return;
    const next = Math.min(...this.waiting(triggerId).map((s) => Date.parse(s.ask!.sendAt)));
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => {
      if (this.timers.get(triggerId) === timer) this.timers.delete(triggerId);
      void this.e.withLock(triggerId, () => this.flush(triggerId)).catch((err) => this.e.ctx.log.error(`asks: trigger ${triggerId}: ${message(err)}`));
    }, Math.max(0, next - this.e.now()));
    timer.unref?.();
    this.timers.set(triggerId, timer);
  }
}
