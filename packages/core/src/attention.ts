// What waits for the person, in one list: approval cards, questions a turn is held on, quick replies nobody tapped
// under a chat's last message, tasks that wait for them (a plugin's "need your hands", a workflow's gate), secrets to
// type, and questions notifications asked. Nothing is stored: the list is read from what is open right now, so an item
// is gone once answered, from any device. The clients show the same list and answer in place with the routes that
// already answer each kind. Seeing an item is no answer: a notification's question stays until the person answers it
// or puts it away (Notifier.markDone), and so do an agent's quick replies (SessionRunner.dismissChoices).
//
// Presence: which chats a client has on screen in a focused window with someone at it. What comes into a chat the
// person is looking at needs no banner on their desktop and no push to their phone. A client's word lapses when it
// stops repeating it.

import type { Approval, AttentionItem, Conversation, Message, MessagePart, Task } from "@piomio/shared";
import { openDecisions, truncate } from "@piomio/shared";
import type { ApprovalService } from "./approvals.ts";
import { NO_STANDING_YES } from "./approvals.ts";
import type { EventBus } from "./bus.ts";
import type { Notifier } from "./notifier.ts";
import type { PushNote } from "./push.ts";
import type { SessionRunner } from "./runner.ts";
import type { GoalEngine } from "./goals/engine.ts";
import type { SecretIntake } from "./secrets.ts";
import type { Store } from "./store.ts";

/** A secret card nobody filled for this long was left behind, not waited for. */
const SECRET_WAIT_MS = 3 * 24 * 60 * 60_000;
/** Quick replies nobody tapped for this long were left behind, as a secret card is: the chat moved on without them. */
export const QUESTION_WAIT_MS = 3 * 24 * 60 * 60_000;
/** The person's own chats, where an agent's quick replies are theirs to answer: not a task's thread, not a setup chat (a form in progress). */
const QUESTION_CHATS: Array<Conversation["kind"]> = ["main", "chat", "group"];
/** Changes that follow each other (a turn that ends, its task, its card) are read once. */
const SETTLE_MS = 120;
const TITLE_MAX = 160;
const BODY_MAX = 600;

/** The first line of a question as its title, the rest as its body. */
function split(text: string): { title: string; body?: string } {
  const lines = text.trim().split(/\n+/);
  const title = truncate((lines[0] ?? "").replace(/^[#>*\s]+/, "").trim(), TITLE_MAX);
  const rest = lines.slice(1).join("\n").trim();
  return { title, ...(rest ? { body: truncate(rest, BODY_MAX) } : {}) };
}

/** A message's quick replies while they wait for the person: nobody tapped one, and they were not put away. */
export function openChoices(m: Pick<Message, "parts"> | undefined): Extract<MessagePart, { type: "choices" }> | undefined {
  const part = m?.parts.find((p) => p.type === "choices");
  return part?.type === "choices" && part.chosen === undefined && !part.dismissed && part.options.length ? part : undefined;
}

/**
 * What a message with quick replies asks: the buttons sit under its last line that asks (ends with a question mark),
 * else its first line names it; the other lines are the body. With no words, the options themselves.
 */
function asked(m: Pick<Message, "parts">, options: string[]): { title: string; body?: string } {
  const lines = m.parts
    .flatMap((p) => (p.type === "text" ? p.text.split("\n") : []))
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) return { title: truncate(options.join(" · "), TITLE_MAX) };
  const at = Math.max(0, lines.findLastIndex((l) => /[?？]\s*[*_)»"”]*$/.test(l)));
  const rest = lines.filter((_, i) => i !== at).join("\n");
  // The line as plain words: without the Markdown that opens it (a heading, a quote, a list) or wraps it in bold.
  const title = lines[at]!.replace(/^[#>*_\s-]+|[*_\s]+$/g, "");
  return { title: truncate(title || lines[at]!, TITLE_MAX), ...(rest ? { body: truncate(rest, BODY_MAX) } : {}) };
}

export interface AttentionDeps {
  bus: EventBus;
  store: Store;
  approvals: ApprovalService;
  secrets: SecretIntake;
  notifier: Notifier;
  runner: () => SessionRunner | undefined;
  /** Agents' goals (goals/engine.ts): proposals to start, and an agent stopped at today's budget. */
  goals?: () => GoalEngine | undefined;
  /** The chat sleeps (a group in the archive, the dialog of an agent that is archived or gone): nothing in it waits for an answer. */
  asleep?: (c: Conversation) => boolean;
  /** Items left the list: the record of how each ended (attention-log.ts). */
  ended?: (items: AttentionItem[]) => void;
  now?: () => number;
}

export class Attention {
  private d: AttentionDeps;
  private known = new Map<string, AttentionItem>();
  private timer: NodeJS.Timeout | undefined;
  private offs: Array<() => void> = [];
  private stopped = true;
  /** A new item came (it was not waiting a moment ago). Not called for what already waited when the hub started. */
  onAdded?: (item: AttentionItem) => void;
  /** Items stopped waiting: answered, expired, or their chat went. */
  onRemoved?: (items: AttentionItem[]) => void;

  constructor(d: AttentionDeps) {
    this.d = d;
  }

  /** Where the hub's UI shows a conversation or a task. */
  private path(c: Conversation | undefined, task: Task | undefined, agentId: string): string {
    if (task?.projectId) return `/projects/${encodeURIComponent(task.projectId)}/${task.id}`;
    if (task && (!c || c.kind === "task")) return `/tasks/${task.id}`;
    if (c && c.kind !== "main") return `/chat/${c.id}`;
    return `/agent/${encodeURIComponent(c?.agentId ?? agentId)}`;
  }

  private fromApproval(a: Approval): AttentionItem | undefined {
    const c = this.d.store.getConversation(a.conversationId);
    if (!c) return undefined;
    const task = a.taskId ? this.d.store.getTask(a.taskId) : undefined;
    return {
      id: `approval:${a.id}`,
      kind: "approval",
      agentId: a.agentId,
      conversationId: a.conversationId,
      ...(a.taskId ? { taskId: a.taskId } : {}),
      title: truncate(a.summary, TITLE_MAX),
      ...(a.ask?.reason ? { body: truncate(a.ask.reason, BODY_MAX) } : {}),
      createdAt: a.createdAt,
      path: this.path(c, task, a.agentId),
      approval: { id: a.id, ...(a.ask ? { ask: a.ask } : {}), ...(NO_STANDING_YES.has(a.tool) ? { once: true } : {}), ...(a.tainted ? { tainted: true } : {}) },
    };
  }

  /** Everything that waits for the person now, the oldest first. */
  list(): AttentionItem[] {
    const { store, approvals, secrets, notifier } = this.d;
    const runner = this.d.runner();
    const out: AttentionItem[] = [];

    for (const a of approvals.list(["pending"], 200)) {
      const item = this.fromApproval(a);
      if (item) out.push(item);
    }

    for (const q of runner?.heldQuestions() ?? []) {
      const c = store.getConversation(q.conversationId);
      if (!c) continue;
      // Put away with "Done": the turn still takes the answer, the list no longer shows the question.
      if (q.messageId && store.getMessage(q.messageId)?.parts.some((p) => p.type === "choices" && p.dismissed)) continue;
      const task = c.taskId ? store.getTask(c.taskId) : undefined;
      out.push({
        id: `question:${q.messageId ?? q.conversationId}`,
        kind: "question",
        agentId: c.agentId,
        conversationId: c.id,
        ...(c.taskId ? { taskId: c.taskId } : {}),
        ...(q.messageId ? { messageId: q.messageId } : {}),
        ...split(q.text),
        createdAt: q.askedAt,
        path: this.path(c, task, c.agentId),
        ...(q.options.length ? { options: q.options } : {}),
        reply: true,
      });
    }

    // A task that waits for the person: what a plugin asked them to do, or a workflow's gate. A question put to
    // whoever started the task is that agent's to answer, and a stage task reports to its workflow.
    const waitingTasks = new Set<string>();
    for (const task of store.listTasks({ status: ["waiting_input"], limit: 200 })) {
      if (!task.question || task.kind === "stage" || task.kind === "message" || !runner?.asksPerson(task)) continue;
      const c = store.getConversation(task.conversationId);
      if (!c) continue;
      waitingTasks.add(task.id);
      const f = task.flow;
      const stage = f && f.at < f.stages.length ? f.stages[f.at] : undefined;
      const waitingGate = stage?.nodes.find((n) => n.kind === "gate" && f!.jobs[n.id]?.status === "waiting");
      // The page the person checks the work on (at a decision stage, or at the task's end): the item leads there, and
      // its approval is the page's "accept".
      const reviewId = waitingGate ? f!.jobs[waitingGate.id]?.reviewId : f && f.at >= f.stages.length ? f.endReview?.reviewId : undefined;
      const gate = !!waitingGate || !!reviewId;
      const evidence = gate || f?.held ? (runner?.flows.evidenceLines(task) ?? []) : [];
      out.push({
        id: `task:${task.id}`,
        kind: "task",
        agentId: task.agentId,
        conversationId: c.id,
        taskId: task.id,
        title: truncate(task.title, TITLE_MAX),
        body: truncate(task.question, BODY_MAX),
        createdAt: task.updatedAt,
        path: reviewId && task.projectId ? `/projects/${encodeURIComponent(task.projectId)}/${encodeURIComponent(task.id)}/review/${encodeURIComponent(reviewId)}` : this.path(c, task, task.agentId),
        ...(gate ? { gate: true } : {}),
        ...(f?.held ? { held: true } : {}),
        ...(f?.budget?.paused ? { budget: { spent: f.budget.spent ?? 0, cap: f.budget.cap ?? 0, step: f.budget.step ?? f.budget.cap ?? 0, ...(f.budget.declined ? { declined: true } : {}) } } : {}),
        ...(evidence.length ? { evidence } : {}),
        reply: true,
      });
    }

    // Choices a project task's coder left to the person and went on with its own pick: answered any time before delivery.
    for (const task of store.listTasks({ status: ["running", "waiting_input", "waiting_approval", "queued"], limit: 300 })) {
      if (task.kind === "stage" || !task.flow?.decisions?.length) continue;
      const c = store.getConversation(task.conversationId);
      if (!c) continue;
      for (const d of openDecisions(task.flow)) {
        out.push({
          id: `decision:${task.id}:${d.id}`,
          kind: "decision",
          agentId: task.agentId,
          conversationId: c.id,
          taskId: task.id,
          title: truncate(d.question.split("\n")[0], TITLE_MAX),
          body: truncate(task.title, BODY_MAX),
          createdAt: d.askedAt,
          path: this.path(c, task, task.agentId),
          options: d.options?.length ? d.options : [d.assume],
          decision: { id: d.id, assumed: d.assume, ...(d.why ? { why: d.why } : {}) },
          reply: true,
        });
      }
    }

    const since = new Date((this.d.now?.() ?? Date.now()) - SECRET_WAIT_MS).toISOString();
    for (const r of secrets.open(since)) {
      const c = r.conversationId ? store.getConversation(r.conversationId) : undefined;
      if (!c) continue;
      const task = c.taskId ? store.getTask(c.taskId) : undefined;
      out.push({
        id: `secret:${r.id}`,
        kind: "secret",
        agentId: c.agentId,
        conversationId: c.id,
        ...(c.taskId ? { taskId: c.taskId } : {}),
        title: truncate(r.title, TITLE_MAX),
        ...(r.hint ? { body: truncate(r.hint, BODY_MAX) } : {}),
        createdAt: r.createdAt,
        path: this.path(c, task, c.agentId),
      });
    }

    // A question a notification asked, until it is answered or dismissed; one that speaks for a task already listed says nothing new.
    for (const n of notifier.waitingQuestions()) {
      if (n.taskId && waitingTasks.has(n.taskId)) continue;
      const c = n.conversationId ? store.getConversation(n.conversationId) : undefined;
      if (!c) continue;
      out.push({
        id: `notice:${n.id}`,
        kind: "notice",
        agentId: n.agentId ?? c.agentId,
        conversationId: c.id,
        ...(n.taskId ? { taskId: n.taskId } : {}),
        ...(n.messageId ? { messageId: n.messageId } : {}),
        title: truncate(n.title, TITLE_MAX),
        ...(n.body ? { body: truncate(n.body, BODY_MAX) } : {}),
        createdAt: n.createdAt,
        path: this.path(c, undefined, n.agentId ?? c.agentId),
        reply: true,
      });
    }

    out.push(...(this.d.goals?.()?.attention() ?? []));

    // Quick replies nobody tapped under the last message of one of the person's chats: the agent asked and stopped.
    // A message that is in the list already (a held question), or whose card there speaks for it (an approval, a
    // secret, a goal, a task that waits, a notification's question, waiting or put away), is not listed again.
    const ids = new Set(out.map((i) => i.id));
    const sinceAsked = new Date((this.d.now?.() ?? Date.now()) - QUESTION_WAIT_MS).toISOString();
    for (const m of store.lastWithChoices(QUESTION_CHATS, sinceAsked)) {
      const part = openChoices(m);
      if (!part || ids.has(`question:${m.id}`)) continue;
      const spoken = m.parts.some(
        (p) =>
          p.type === "notification" ||
          (p.type === "approval" && ids.has(`approval:${p.approvalId}`)) ||
          (p.type === "secret_request" && ids.has(`secret:${p.requestId}`)) ||
          (p.type === "goal" && ids.has(`goal:${p.goalId}`)) ||
          (p.type === "task" && ids.has(`task:${p.taskId}`)),
      );
      if (spoken) continue;
      const c = store.getConversation(m.conversationId);
      if (!c || this.d.asleep?.(c)) continue;
      out.push({
        id: `question:${m.id}`,
        kind: "question",
        agentId: m.agentId ?? c.agentId,
        conversationId: c.id,
        messageId: m.id,
        ...asked(m, part.options),
        createdAt: m.createdAt,
        path: this.path(c, undefined, m.agentId ?? c.agentId),
        options: part.options,
        reply: true,
      });
    }

    return out.sort((a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : a.createdAt < b.createdAt ? -1 : 1));
  }

  count(): number {
    return this.known.size;
  }

  /** The question a message's quick replies are in the list right now, if they are. */
  question(messageId: string): AttentionItem | undefined {
    return this.list().find((i) => i.id === `question:${messageId}`);
  }

  get(id: string): AttentionItem | undefined {
    return this.known.get(id);
  }

  /** Follow the hub's events from now on. What already waits is taken as known: nobody is told of it again. */
  start(): void {
    this.stop();
    this.stopped = false;
    this.known = new Map(this.list().map((i) => [i.id, i]));
    const touch = () => this.soon();
    const { bus } = this.d;
    this.offs = [
      bus.on("approval.created", touch),
      bus.on("approval.resolved", touch),
      bus.on("task.updated", touch),
      bus.on("secret.request", touch),
      bus.on("inbox.changed", touch),
      bus.on("attention.touched", touch),
      bus.on("group.deleted", touch),
      bus.on("goals.updated", touch),
      // A chat went to the archive or came back, with what was asked in it.
      bus.on("group.updated", touch),
      bus.on("agents.updated", touch),
      // The person's words in a chat answer what was asked there (a notification's question, an agent's quick
      // replies); an agent's finished message may end with quick replies, or follow the ones that waited. A message
      // still being written changes many times a second and asks nothing yet.
      bus.on("message.created", (m) => {
        if (m?.role !== "system" && m?.status !== "streaming") touch();
      }),
      bus.on("message.updated", (m) => {
        if (m?.role === "assistant" && m.status !== "streaming") touch();
      }),
      bus.on("message.deleted", touch),
    ];
  }

  stop(): void {
    this.stopped = true;
    for (const off of this.offs) off();
    this.offs = [];
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private soon(): void {
    if (this.timer || this.stopped) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.refresh();
    }, SETTLE_MS);
    this.timer.unref?.();
  }

  /** Read the list again and say what changed. */
  refresh(): void {
    if (this.stopped) return;
    let now = new Map(this.list().map((i) => [i.id, i]));
    // A task that waited for the person went on: the question a notification asked for that wait is answered with it.
    const wentOn = [...this.known.values()].filter((i) => i.kind === "task" && i.taskId && !now.has(i.id)).map((i) => i.taskId!);
    if (wentOn.length && this.d.notifier.settleTasks(wentOn)) now = new Map(this.list().map((i) => [i.id, i]));
    const added = [...now.values()].filter((i) => !this.known.has(i.id));
    const removed = [...this.known.values()].filter((i) => !now.has(i.id));
    this.known = now;
    if (!added.length && !removed.length) return;
    if (removed.length) this.d.ended?.(removed);
    this.d.bus.emit("attention.changed", { count: now.size });
    if (removed.length) this.onRemoved?.(removed);
    for (const item of added) this.onAdded?.(item);
  }
}

/** What an item's banner offers on the person's desktop: yes or no, quick replies, or a typed answer. */
export type AttentionAsk =
  | { kind: "approval"; approval: string }
  | { kind: "choices"; message: string; conversation: string; options: string[] }
  | { kind: "reply"; conversation: string };

export function askOf(item: AttentionItem | undefined): AttentionAsk | undefined {
  if (!item) return undefined;
  if (item.approval) return { kind: "approval", approval: item.approval.id };
  // A decision's answer is not a chat message: it is given in the app (the banner opens it).
  if (item.kind === "decision") return undefined;
  if (item.kind === "question" && item.messageId && item.options?.length) return { kind: "choices", message: item.messageId, conversation: item.conversationId, options: item.options };
  if (item.reply) return { kind: "reply", conversation: item.conversationId };
  return undefined;
}

/** An item as the person's devices show it: the agent on top, what it asks below. */
export function attentionNote(item: AttentionItem, agentName: (id: string) => string): PushNote {
  const ask = askOf(item);
  return {
    id: item.id,
    kind: item.kind === "approval" ? "approval" : "question",
    title: agentName(item.agentId),
    body: [item.title, item.body].filter(Boolean).join("\n"),
    agentId: item.agentId,
    ...(item.taskId ? { taskId: item.taskId } : {}),
    conversationId: item.conversationId,
    path: item.path,
    ...(ask ? { ask } : {}),
  };
}

/**
 * How long a client's word that the person is looking holds. A page says it again every minute while it is true
 * (packages/web lib/presence.ts) and takes it back itself; a page that went silent with its socket still up (frozen,
 * its computer asleep) must not keep banners and pushes away for good.
 */
export const PRESENCE_TTL_MS = 3 * 60_000;

/** Which chats each connected client shows to the person right now (a focused window, the chat on screen, someone at it). */
export class Presence {
  private seen = new Map<object, { chats: Set<string>; at: number }>();
  private now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** A client said what it shows: the chats on screen while its window is in front and someone is at it, none otherwise. */
  set(client: object, conversations: unknown, focused: unknown): void {
    const list = focused === true && Array.isArray(conversations) ? conversations.filter((c): c is string => typeof c === "string" && c.length < 200).slice(0, 8) : [];
    if (list.length) this.seen.set(client, { chats: new Set(list), at: this.now() });
    else this.seen.delete(client);
  }

  drop(client: object): void {
    this.seen.delete(client);
  }

  /** The person has this chat in front of them on some device, by a word no older than PRESENCE_TTL_MS. */
  watching(conversationId: string | undefined): boolean {
    if (!conversationId) return false;
    const now = this.now();
    for (const [client, said] of this.seen) {
      if (now - said.at > PRESENCE_TTL_MS) this.seen.delete(client);
      else if (said.chats.has(conversationId)) return true;
    }
    return false;
  }
}
