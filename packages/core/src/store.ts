// Repositories for conversations, messages, tasks and brain sessions.

import { createHash, randomBytes } from "node:crypto";
import type { Conversation, Message, MessagePart, Task, TaskStatus } from "@piomio/shared";
import { newId, nowIso, parseThinkingChoice } from "@piomio/shared";
import { json, type Db } from "./db.ts";
import type { EventBus } from "./bus.ts";
import { t } from "./i18n.ts";

export interface SessionRow {
  id: string;
  conversationId: string;
  taskId?: string;
  agentId: string;
  brainRef: string;
  resumeToken?: string;
  tainted: boolean;
  status: "active" | "closed";
  background: boolean;
  /** Its life (session-life.ts): the prompt it started with, what it was opened with and told, its size, its last use. */
  systemPrompt?: string;
  stamp?: string;
  briefed?: string;
  contextTokens?: number;
  baseTokens?: number;
  usedAt?: string;
  createdAt: string;
  updatedAt: string;
}

/** What `updateSession` changes; null clears a field. */
export interface SessionPatch {
  resumeToken?: string | null;
  tainted?: boolean;
  status?: SessionRow["status"];
  brainRef?: string;
  systemPrompt?: string | null;
  stamp?: string | null;
  briefed?: string | null;
  contextTokens?: number | null;
  baseTokens?: number | null;
  usedAt?: string | null;
}

const convFrom = (r: any): Conversation => ({
  id: r.id,
  kind: r.kind,
  title: r.title,
  agentId: r.agent_id,
  ...(r.kind === "group" ? { members: json<string[]>(r.members, [r.agent_id]) } : {}),
  ...(r.purpose ? { purpose: r.purpose } : {}),
  ...(r.entity ? { entity: r.entity } : {}),
  taskId: r.task_id ?? undefined,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const msgFrom = (r: any): Message => ({
  id: r.id,
  conversationId: r.conversation_id,
  role: r.role,
  parts: json<MessagePart[]>(r.parts, []),
  status: r.status,
  agentId: r.agent_id ?? undefined,
  taskId: r.task_id ?? undefined,
  brainRef: r.brain_ref ?? undefined,
  ...(r.model ? { model: r.model } : {}),
  ...(r.effort ? { effort: r.effort } : {}),
  channel: r.channel ?? undefined,
  ...(r.quiet ? { quiet: true } : {}),
  createdAt: r.created_at,
  updatedAt: r.updated_at ?? r.created_at,
});

const taskFrom = (r: any): Task => ({
  id: r.id,
  conversationId: r.conversation_id,
  parentConversationId: r.parent_conversation_id ?? undefined,
  parentTaskId: r.parent_task_id ?? undefined,
  agentId: r.agent_id,
  title: r.title,
  goal: r.goal,
  status: r.status,
  machineId: r.machine_id ?? undefined,
  brainRef: r.brain_ref ?? undefined,
  createdBy: r.created_by,
  triggerId: r.trigger_id ?? undefined,
  background: !!r.background,
  result: r.result ?? undefined,
  error: r.error ?? undefined,
  resumeAt: r.resume_at ?? undefined,
  question: r.question ?? undefined,
  ...(r.progress ? { progress: { text: r.progress, at: r.progress_at ?? r.updated_at } } : {}),
  ...(r.owes_reply ? { owesReply: true } : {}),
  ...(r.read_web ? { readWeb: true } : {}),
  ...(r.kind === "message" || r.kind === "goal" || r.kind === "errand" || r.kind === "stage" ? { kind: r.kind as NonNullable<Task["kind"]> } : {}),
  ...(r.kind === "goal" ? { rounds: r.rounds ?? 0 } : {}),
  ...(r.from_agent ? { from: r.from_agent } : {}),
  ...(r.tainted ? { tainted: true } : {}),
  ...(r.feed_id ? { feedId: r.feed_id } : {}),
  ...(r.goal_id ? { goalId: r.goal_id } : {}),
  ...(r.skill ? { skill: r.skill } : {}),
  ...(r.script ? { script: json<NonNullable<Task["script"]>>(r.script, { input: {} }) } : {}),
  ...(r.deliver === "report" || r.deliver === "digest" ? { deliver: r.deliver as "report" | "digest" } : {}),
  ...(r.rule ? { rule: r.rule } : {}),
  ...(r.project_id ? { projectId: r.project_id } : {}),
  ...(r.branch ? { branch: r.branch } : {}),
  ...(r.worktree ? { worktree: r.worktree } : {}),
  ...(r.flow ? { flow: json<NonNullable<Task["flow"]>>(r.flow, undefined as never) } : {}),
  ...(r.repos ? { repos: json<string[]>(r.repos, []) } : {}),
  ...(parseThinkingChoice(json(r.thinking, undefined)) ? { thinking: parseThinkingChoice(json(r.thinking, undefined)) } : {}),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const sessionFrom = (r: any): SessionRow => ({
  id: r.id,
  conversationId: r.conversation_id,
  taskId: r.task_id ?? undefined,
  agentId: r.agent_id,
  brainRef: r.brain_ref,
  resumeToken: r.resume_token ?? undefined,
  tainted: !!r.tainted,
  status: r.status,
  background: !!r.background,
  ...(r.system_prompt ? { systemPrompt: r.system_prompt } : {}),
  ...(r.stamp ? { stamp: r.stamp } : {}),
  ...(r.briefed ? { briefed: r.briefed } : {}),
  ...(typeof r.context_tokens === "number" ? { contextTokens: r.context_tokens } : {}),
  ...(typeof r.base_tokens === "number" ? { baseTokens: r.base_tokens } : {}),
  ...(r.used_at ? { usedAt: r.used_at } : {}),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

/** A session's life in its row (SessionPatch → column). */
const LIFE_COLUMNS = [
  ["systemPrompt", "system_prompt"],
  ["stamp", "stamp"],
  ["briefed", "briefed"],
  ["contextTokens", "context_tokens"],
  ["baseTokens", "base_tokens"],
  ["usedAt", "used_at"],
] as const;

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export class Store {
  db: Db;
  bus: EventBus;
  constructor(db: Db, bus: EventBus) {
    this.db = db;
    this.bus = bus;
  }

  // ---------- conversations ----------

  /** A group's lead is its first member: `agentId` is taken from `members` then. */
  createConversation(c: { kind: Conversation["kind"]; title: string; agentId: string; members?: string[]; taskId?: string; id?: string; purpose?: Conversation["purpose"] }): Conversation {
    const now = nowIso();
    const members = c.kind === "group" ? (c.members?.length ? c.members : [c.agentId]) : undefined;
    const agentId = members ? members[0] : c.agentId;
    const conv: Conversation = {
      id: c.id ?? newId("c_"),
      kind: c.kind,
      title: c.title,
      agentId,
      ...(members ? { members } : {}),
      ...(c.purpose ? { purpose: c.purpose } : {}),
      taskId: c.taskId,
      createdAt: now,
      updatedAt: now,
    };
    // read_at stays empty: everything that arrives in a new conversation is unread until the user looks.
    this.db
      .prepare("insert into conversations(id, kind, title, agent_id, members, task_id, purpose, created_at, updated_at) values (?,?,?,?,?,?,?,?,?)")
      .run(conv.id, conv.kind, conv.title, conv.agentId, members ? JSON.stringify(members) : null, conv.taskId ?? null, c.purpose ?? null, now, now);
    this.bus.emit("conversation.updated", conv);
    return conv;
  }

  /** A setup chat became what it made (a channel, an agent). */
  setEntity(id: string, entity: string): Conversation | undefined {
    this.db.prepare("update conversations set entity = ? where id = ?").run(entity, id);
    const c = this.getConversation(id);
    if (c) this.bus.emit("conversation.updated", c);
    return c;
  }

  getConversation(id: string): Conversation | undefined {
    const r = this.db.prepare("select * from conversations where id = ?").get(id);
    return r ? convFrom(r) : undefined;
  }

  /**
   * The agent's one long-lived dialog with the user, created on first use. The dialog of an install from before
   * per-agent dialogs (id "main") stays with the agent it belongs to, so its history carries on.
   */
  agentConversation(agentId: string): Conversation {
    return this.agentDialog(agentId) ?? this.createConversation({ kind: "main", title: agentId, agentId });
  }

  /** The agent's dialog with the user when it has one already: looking at it makes none. */
  agentDialog(agentId: string): Conversation | undefined {
    const r = this.db.prepare("select * from conversations where kind = 'main' and agent_id = ? order by created_at limit 1").get(agentId);
    return r ? convFrom(r) : undefined;
  }

  listConversations(limit = 100): Conversation[] {
    return this.db.prepare("select * from conversations order by updated_at desc limit ?").all(limit).map(convFrom);
  }

  /** Every group chat, the latest activity first. */
  listGroups(): Conversation[] {
    return this.db.prepare("select * from conversations where kind = 'group' order by updated_at desc").all().map(convFrom);
  }

  touchConversation(id: string): void {
    this.db.prepare("update conversations set updated_at = ? where id = ?").run(nowIso(), id);
  }

  /** The user has seen the conversation up to `at` (a message's createdAt; default: now). The marker only moves forward. */
  markRead(id: string, at?: string): void {
    const ms = at === undefined ? Date.now() : Date.parse(at);
    if (!Number.isFinite(ms)) return;
    const ts = new Date(Math.min(ms, Date.now())).toISOString();
    this.db.prepare("update conversations set read_at = ? where id = ? and (read_at is null or read_at < ?)").run(ts, id, ts);
  }

  /** The last finished message from the agent or the system counts as unread again (the marker moves back to it). */
  markUnread(id: string): void {
    const last = this.db
      .prepare("select created_at from messages where conversation_id = ? and role != 'user' and status != 'streaming' order by created_at desc limit 1")
      .get(id) as { created_at: string } | undefined;
    if (!last) return;
    const ts = new Date(Date.parse(last.created_at) - 1).toISOString();
    this.db.prepare("update conversations set read_at = ? where id = ? and (read_at is null or read_at > ?)").run(ts, id, ts);
  }

  /**
   * Everything a deleted agent leaves: its dialog and the threads of its tasks with their messages, sessions and
   * approvals, its tasks and its notifications. Group chats keep their history; the agent leaves their members.
   * Returns the conversations removed.
   */
  deleteAgentData(agentId: string): string[] {
    const convs = (
      this.db.prepare("select id from conversations where agent_id = ? and kind != 'group'").all(agentId) as Array<{ id: string }>
    ).map((r) => r.id);
    const taskConvs = (this.db.prepare("select conversation_id as id from tasks where agent_id = ?").all(agentId) as Array<{ id: string }>).map((r) => r.id);
    const ids = [...new Set([...convs, ...taskConvs])];
    this.db.exec("begin");
    try {
      for (const id of ids) {
        for (const table of ["messages", "sessions", "approvals"]) this.db.prepare(`delete from ${table} where conversation_id = ?`).run(id);
        this.db.prepare("delete from conversations where id = ?").run(id);
      }
      this.db.prepare("delete from tasks where agent_id = ?").run(agentId);
      this.db.prepare("delete from sessions where agent_id = ?").run(agentId);
      this.db.prepare("delete from approvals where agent_id = ? and status = 'pending'").run(agentId);
      this.db.prepare("delete from notifications where agent_id = ?").run(agentId);
      for (const g of this.listGroups()) {
        const members = (g.members ?? [g.agentId]).filter((m) => m !== agentId);
        if (members.length && members.length !== (g.members ?? [g.agentId]).length) this.updateConversation(g.id, { members });
      }
      this.db.exec("commit");
    } catch (e) {
      this.db.exec("rollback");
      throw e;
    }
    return ids;
  }

  /**
   * Everything a deleted group chat leaves: its messages, sessions and approvals, the tasks started there (and the tasks
   * those started) with their threads, and the notifications of all of them. Returns the conversations removed.
   */
  deleteGroupData(conversationId: string): string[] {
    const ids = [conversationId];
    const tasks: string[] = [];
    for (let i = 0; i < ids.length; i++) {
      for (const r of this.db.prepare("select id, conversation_id from tasks where parent_conversation_id = ?").all(ids[i]) as Array<{ id: string; conversation_id: string }>) {
        tasks.push(r.id);
        if (!ids.includes(r.conversation_id)) ids.push(r.conversation_id);
      }
    }
    this.db.exec("begin");
    try {
      for (const id of ids) {
        for (const table of ["messages", "sessions", "approvals", "notifications"]) this.db.prepare(`delete from ${table} where conversation_id = ?`).run(id);
        this.db.prepare("delete from conversations where id = ?").run(id);
      }
      for (const id of tasks) {
        this.db.prepare("delete from notifications where task_id = ?").run(id);
        this.db.prepare("delete from tasks where id = ?").run(id);
      }
      this.db.exec("commit");
    } catch (e) {
      this.db.exec("rollback");
      throw e;
    }
    return ids;
  }

  /**
   * Finished errands (Task kind "errand") last changed before `before`, with no unfinished task of their own: their
   * threads may go.
   */
  staleErrands(before: string): Task[] {
    return this.db
      .prepare(
        "select * from tasks t where t.kind = 'errand' and t.status in ('done', 'failed', 'cancelled') and t.updated_at < ? " +
          "and not exists (select 1 from tasks c where c.parent_task_id = t.id and c.status not in ('done', 'failed', 'cancelled')) limit 100",
      )
      .all(before)
      .map(taskFrom);
  }

  /** Errands still going (not finished) created before `before`, or asking whoever started them: they become ordinary tasks. */
  errandsToPromote(before: string): Task[] {
    return this.db
      .prepare("select * from tasks where kind = 'errand' and status not in ('done', 'failed', 'cancelled') and (created_at < ? or status = 'waiting_input' or question is not null)")
      .all(before)
      .map(taskFrom);
  }

  /** Whether a message outside `exceptConversation` points at a file under `prefix` (a `file:` source under the workspaces root). */
  filesReferenced(prefix: string, exceptConversation: string): boolean {
    const like = `%${prefix.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    return !!this.db.prepare("select 1 from messages where conversation_id != ? and parts like ? escape '\\' limit 1").get(exceptConversation, like);
  }

  /** A task's thread goes for good: its conversation with messages, sessions, approvals and notifications, and the task. */
  deleteTaskData(taskId: string): void {
    this.deleteTasks([taskId]);
  }

  /** The tasks a task started: from its thread, or as its own steps. */
  childTasks(task: Pick<Task, "id" | "conversationId">): Task[] {
    return this.db.prepare("select * from tasks where (parent_task_id = ? or parent_conversation_id = ?) and id != ?").all(task.id, task.conversationId, task.id).map(taskFrom);
  }

  /**
   * Tasks go for good, all or none: each one's conversation with its messages, sessions, approvals and notifications,
   * its reviews and the task. Tasks left behind that were started from them no longer point at what is gone (their
   * last change stays as it was). Returns those tasks.
   */
  deleteTasks(taskIds: string[]): Task[] {
    const tasks = taskIds.map((id) => this.getTask(id)).filter((t): t is Task => !!t);
    const left = new Set<string>();
    this.db.exec("begin");
    try {
      for (const task of tasks) {
        for (const table of ["messages", "sessions", "approvals", "notifications"]) this.db.prepare(`delete from ${table} where conversation_id = ?`).run(task.conversationId);
        this.db.prepare("delete from conversations where id = ?").run(task.conversationId);
        this.db.prepare("delete from notifications where task_id = ?").run(task.id);
        this.db.prepare("delete from reviews where task_id = ?").run(task.id);
        this.db.prepare("delete from tasks where id = ?").run(task.id);
      }
      for (const task of tasks) {
        for (const c of this.childTasks(task)) left.add(c.id);
        this.db.prepare("update tasks set parent_task_id = null where parent_task_id = ?").run(task.id);
        this.db.prepare("update tasks set parent_conversation_id = null where parent_conversation_id = ?").run(task.conversationId);
      }
      this.db.exec("commit");
    } catch (e) {
      this.db.exec("rollback");
      throw e;
    }
    return [...left].map((id) => this.getTask(id)).filter((t): t is Task => !!t);
  }

  /**
   * The tasks the lists show (taskList) that ended and last changed before `before`, the oldest first: what
   * "finished long ago" means when the person asks to clear it.
   */
  endedBefore(before: string, limit = 500): Task[] {
    return this.db
      .prepare("select * from tasks where status in ('done', 'failed', 'cancelled') and (kind is null or kind not in ('stage', 'errand')) and updated_at < ? order by updated_at limit ?")
      .all(before, limit)
      .map(taskFrom);
  }

  /** The conversations of a channel's runs (their threads). */
  feedRunConversations(feedId: string): string[] {
    return (this.db.prepare("select conversation_id from tasks where feed_id = ?").all(feedId) as Array<{ conversation_id: string }>).map((r) => r.conversation_id);
  }

  /** A deleted channel's runs go with their threads (deleteTaskData). Returns the conversations removed. */
  deleteFeedRuns(feedId: string): string[] {
    const runs = this.db.prepare("select id, conversation_id from tasks where feed_id = ?").all(feedId) as Array<{ id: string; conversation_id: string }>;
    for (const r of runs) this.deleteTaskData(r.id);
    return runs.map((r) => r.conversation_id);
  }

  /** Finished messages from the agent or the system after the user's read marker. */
  unreadCount(id: string): number {
    const r = this.db
      .prepare(
        "select count(*) as n from messages m join conversations c on c.id = m.conversation_id " +
          "where m.conversation_id = ? and m.role != 'user' and m.status != 'streaming' and m.quiet = 0 and m.created_at > coalesce(c.read_at, '')",
      )
      .get(id) as { n: number };
    return r.n;
  }

  /** Unread agents' messages across the person's dialogs and group chats: the app icon's badge. */
  unreadChats(): number {
    const r = this.db
      .prepare(
        "select count(*) as n from messages m join conversations c on c.id = m.conversation_id " +
          "where c.kind in ('main', 'group') and m.role != 'user' and m.status != 'streaming' and m.quiet = 0 and m.created_at > coalesce(c.read_at, '')",
      )
      .get() as { n: number };
    return r.n;
  }

  /** New `members` of a group also set its lead (`agentId`), the first of them. */
  updateConversation(id: string, patch: { title?: string; agentId?: string; members?: string[] }): Conversation | undefined {
    if (patch.title !== undefined) this.db.prepare("update conversations set title = ? where id = ?").run(patch.title, id);
    if (patch.members?.length) {
      this.db.prepare("update conversations set members = ?, agent_id = ? where id = ?").run(JSON.stringify(patch.members), patch.members[0], id);
    } else if (patch.agentId !== undefined) this.db.prepare("update conversations set agent_id = ? where id = ?").run(patch.agentId, id);
    const c = this.getConversation(id);
    if (c) this.bus.emit("conversation.updated", c);
    return c;
  }

  // ---------- messages ----------

  addMessage(m: Omit<Message, "id" | "createdAt"> & { id?: string }): Message {
    const at = nowIso();
    const msg: Message = { ...m, id: m.id ?? newId("m_"), createdAt: at, updatedAt: at };
    this.db
      .prepare("insert into messages(id, conversation_id, role, parts, status, agent_id, task_id, brain_ref, model, effort, channel, quiet, created_at, updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(msg.id, msg.conversationId, msg.role, JSON.stringify(msg.parts), msg.status, msg.agentId ?? null, msg.taskId ?? null, msg.brainRef ?? null, msg.model ?? null, msg.effort ?? null, msg.channel ?? null, msg.quiet ? 1 : 0, msg.createdAt, at);
    this.touchConversation(msg.conversationId);
    this.bus.emit("message.created", msg);
    return msg;
  }

  updateMessage(id: string, patch: { parts?: MessagePart[]; status?: Message["status"]; brainRef?: string; model?: string; quiet?: boolean }, emit = true): Message | undefined {
    if (patch.parts) this.db.prepare("update messages set parts = ? where id = ?").run(JSON.stringify(patch.parts), id);
    if (patch.quiet !== undefined) this.db.prepare("update messages set quiet = ? where id = ?").run(patch.quiet ? 1 : 0, id);
    if (patch.status) this.db.prepare("update messages set status = ? where id = ?").run(patch.status, id);
    if (patch.brainRef) this.db.prepare("update messages set brain_ref = ? where id = ?").run(patch.brainRef, id);
    if (patch.model) this.db.prepare("update messages set model = ? where id = ?").run(patch.model, id);
    this.db.prepare("update messages set updated_at = ? where id = ?").run(nowIso(), id);
    const m = this.getMessage(id);
    if (m && emit) this.bus.emit("message.updated", m);
    return m;
  }

  /** A message taken back (a quiet turn that had nothing to say): clients drop it. */
  deleteMessage(id: string): void {
    const m = this.getMessage(id);
    if (!m) return;
    this.db.prepare("delete from messages where id = ?").run(id);
    this.bus.emit("message.deleted", { id, conversationId: m.conversationId });
  }

  getMessage(id: string): Message | undefined {
    const r = this.db.prepare("select * from messages where id = ?").get(id);
    return r ? msgFrom(r) : undefined;
  }

  /**
   * The newest `limit` messages, oldest first: those before `before` (an older page), or those that changed after
   * `since` (what a device that kept the dialog has not seen; `limit` of them means there may be more).
   */
  listMessages(conversationId: string, opts: { limit?: number; before?: string; since?: string } = {}): Message[] {
    const limit = opts.limit ?? 200;
    const rows = opts.before
      ? this.db.prepare("select * from messages where conversation_id = ? and created_at < ? order by created_at desc limit ?").all(conversationId, opts.before, limit)
      : opts.since
        ? this.db
            .prepare("select * from messages where conversation_id = ? and coalesce(updated_at, created_at) > ? order by created_at desc limit ?")
            .all(conversationId, opts.since, limit)
        : this.db.prepare("select * from messages where conversation_id = ? order by created_at desc limit ?").all(conversationId, limit);
    return rows.map(msgFrom).reverse();
  }

  /**
   * The messages with quick replies that stand last in a chat of these kinds: an agent's finished message, not older
   * than `since`, with nothing after it from the agent or the person. A quiet look and the hub's own lines are not
   * "after": the buttons are still the last thing said.
   */
  lastWithChoices(kinds: Array<Conversation["kind"]>, since: string): Message[] {
    return this.db
      .prepare(
        "select m.* from conversations c join messages m on m.id = (" +
          "select x.id from messages x where x.conversation_id = c.id and x.role != 'system' and x.quiet = 0 order by x.created_at desc, x.rowid desc limit 1) " +
          `where c.kind in (${kinds.map(() => "?").join(", ")}) and c.updated_at >= ? and m.role = 'assistant' and m.status = 'complete' and m.created_at >= ? ` +
          "and instr(m.parts, '\"choices\"') > 0 order by m.created_at, m.rowid",
      )
      .all(...kinds, since, since)
      .map(msgFrom);
  }

  /** The person's first message in the conversation after `after` (a message there): what answered it, and from where (`channel`). */
  personWroteAfter(after: Pick<Message, "id" | "conversationId" | "createdAt">): Message | undefined {
    const r = this.db
      .prepare(
        "select u.* from messages u where u.conversation_id = ? and u.role = 'user' and u.agent_id is null and u.id != ? " +
          "and (u.created_at > ? or (u.created_at = ? and u.rowid > (select rowid from messages where id = ?))) order by u.created_at, u.rowid limit 1",
      )
      .get(after.conversationId, after.id, after.createdAt, after.createdAt, after.id);
    return r ? msgFrom(r) : undefined;
  }

  /** Whether any message of the conversation has `text` in its parts' JSON (a file's path). */
  messagesMention(conversationId: string, text: string): boolean {
    return !!this.db.prepare("select 1 from messages where conversation_id = ? and instr(parts, ?) > 0 limit 1").get(conversationId, text);
  }

  /** The conversation's first message (a task's goal, a thread's opening message). */
  firstMessage(conversationId: string): Message | undefined {
    const r = this.db.prepare("select * from messages where conversation_id = ? order by created_at, rowid limit 1").get(conversationId);
    return r ? msgFrom(r) : undefined;
  }

  /** Mark leftover streaming messages as errored (after a crash). */
  failStreamingMessages(): void {
    const rows = this.db.prepare("select * from messages where status = 'streaming'").all().map(msgFrom);
    for (const m of rows) {
      this.updateMessage(m.id, { status: "error", parts: [...m.parts, { type: "error", message: t("message.interruptedByRestart") }] }, false);
    }
    const inputs = this.db.prepare("select * from messages where role = 'user' and instr(parts, 'input_status') > 0").all().map(msgFrom);
    for (const m of inputs) {
      if (!m.parts.some((p) => p.type === "input_status" && (p.state === "sending" || p.state === "queued"))) continue;
      this.updateMessage(m.id, { parts: m.parts.map((p) => p.type === "input_status" && (p.state === "sending" || p.state === "queued") ? { ...p, state: "failed" } : p) }, false);
    }
  }

  // ---------- tasks ----------

  createTask(t: Omit<Task, "id" | "createdAt" | "updatedAt" | "status" | "conversationId"> & { status?: TaskStatus }): Task {
    const id = newId("t_");
    const conv = this.createConversation({ kind: "task", title: t.title, agentId: t.agentId, taskId: id });
    const now = nowIso();
    const task: Task = { ...t, id, conversationId: conv.id, status: t.status ?? "queued", createdAt: now, updatedAt: now };
    this.db
      .prepare(
        "insert into tasks(id, conversation_id, parent_conversation_id, parent_task_id, agent_id, title, goal, status, brain_ref, created_by, trigger_id, background, result, error, resume_at, kind, tainted, from_agent, feed_id, thinking, skill, script, deliver, machine_id, project_id, branch, worktree, flow, repos, goal_id, created_at, updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        task.id,
        task.conversationId,
        task.parentConversationId ?? null,
        task.parentTaskId ?? null,
        task.agentId,
        task.title,
        task.goal,
        task.status,
        task.brainRef ?? null,
        task.createdBy,
        task.triggerId ?? null,
        task.background ? 1 : 0,
        null,
        null,
        null,
        task.kind ?? null,
        task.tainted ? 1 : 0,
        task.from ?? null,
        task.feedId ?? null,
        task.thinking ? JSON.stringify(task.thinking) : null,
        task.skill ?? null,
        task.script ? JSON.stringify(task.script) : null,
        task.deliver ?? null,
        task.machineId ?? null,
        task.projectId ?? null,
        task.branch ?? null,
        task.worktree ?? null,
        task.flow ? JSON.stringify(task.flow) : null,
        task.repos?.length ? JSON.stringify(task.repos) : null,
        task.goalId ?? null,
        now,
        now,
      );
    this.bus.emit("task.updated", task);
    return task;
  }

  getTask(id: string): Task | undefined {
    const r = this.db.prepare("select * from tasks where id = ?").get(id);
    return r ? taskFrom(r) : undefined;
  }

  /** The task, or a running task it was started from (up to six levels), holds the person's read-any-site grant. */
  taskReadsWeb(taskId: string): boolean {
    let task = this.getTask(taskId);
    for (let depth = 0; task && depth <= 6; depth++) {
      if (task.readWeb && !["done", "failed", "cancelled"].includes(task.status)) return true;
      task = task.parentTaskId ? this.getTask(task.parentTaskId) : undefined;
    }
    return false;
  }

  listTasks(opts: { status?: TaskStatus[]; limit?: number } = {}): Task[] {
    const limit = opts.limit ?? 200;
    if (opts.status?.length) {
      const q = `select * from tasks where status in (${opts.status.map(() => "?").join(",")}) order by created_at desc, rowid desc limit ?`;
      return this.db.prepare(q).all(...opts.status, limit).map(taskFrom);
    }
    return this.db.prepare("select * from tasks order by created_at desc, rowid desc limit ?").all(limit).map(taskFrom);
  }

  /**
   * The tasks the interface lists (GET /api/tasks), newest first: every one still open (queued, running, waiting,
   * paused, interrupted) whatever its age, then the latest ended ones up to `limit` in all. What no list shows is left
   * out by the query, so it takes no place under the limit: a workflow's stage runs, and errands that ended (the chat
   * shows an errand only while it goes).
   */
  taskList(limit = 200): Task[] {
    const ended = "status in ('done', 'failed', 'cancelled')";
    const open = this.db.prepare(`select *, rowid as _row from tasks where not ${ended} and (kind is null or kind != 'stage')`).all();
    const rest = this.db
      .prepare(`select *, rowid as _row from tasks where ${ended} and (kind is null or kind not in ('stage', 'errand')) order by updated_at desc, rowid desc limit ?`)
      .all(Math.max(0, limit - open.length));
    return [...open, ...rest]
      .sort((a: any, b: any) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : b._row - a._row))
      .map(taskFrom);
  }

  /** A project's tasks (projects/), newest first. */
  projectTasks(projectId: string, status?: TaskStatus[]): Task[] {
    const rows = this.db.prepare("select * from tasks where project_id = ? order by created_at desc").all(projectId).map(taskFrom);
    return status ? rows.filter((t) => status.includes(t.status)) : rows;
  }

  /**
   * An agent's own tasks that ended, the latest to end first: not its replies in threads (kind "message") or a
   * channel's gathering runs. Asked of the table, so other agents' newer tasks do not push them past the limit.
   */
  finishedTasks(agentId: string, limit: number): Task[] {
    const q = "select * from tasks where agent_id = ? and status in ('done', 'failed') and (kind is null or kind != 'message') and feed_id is null order by updated_at desc limit ?";
    return this.db.prepare(q).all(agentId, limit).map(taskFrom);
  }

  /**
   * The task's open question went to whoever started it (task_ask), not to the person. Kept with the task: after a
   * restart the question is still the starter's, and the list of what waits for the person does not show it twice
   * (the task's own item and the quick replies of the dialog that passed it on).
   */
  taskAsksStarter(id: string): boolean {
    return !!(this.db.prepare("select asks_starter as a from tasks where id = ?").get(id) as { a: number } | undefined)?.a;
  }

  setTaskAsksStarter(id: string, on: boolean): void {
    this.db.prepare("update tasks set asks_starter = ? where id = ?").run(on ? 1 : 0, id);
  }

  /**
   * The tasks that may start now, the oldest first: every queued one, and paused ones that have a time to go on at
   * (the caller compares it). Oldest first with no cut-off by age, so a long line of newer tasks cannot starve one.
   */
  startableTasks(limit = 2000): Task[] {
    return this.db
      .prepare("select * from tasks where status = 'queued' or (status = 'paused' and resume_at is not null) order by created_at, rowid limit ?")
      .all(limit)
      .map(taskFrom);
  }

  /** The message that carries an approval's card or line in a conversation (the newest, if it was shown twice). */
  approvalMessage(conversationId: string, approvalId: string): Message | undefined {
    const r = this.db
      .prepare("select * from messages where conversation_id = ? and instr(parts, ?) > 0 order by created_at desc, rowid desc limit 1")
      .get(conversationId, `"approvalId":${JSON.stringify(approvalId)}`);
    return r ? msgFrom(r) : undefined;
  }

  /** An agent wrote in the conversation after this message (a later turn): the conversation went on. */
  agentWroteAfter(after: Pick<Message, "id" | "conversationId" | "createdAt">): boolean {
    return !!this.db
      .prepare(
        "select 1 from messages u where u.conversation_id = ? and u.role = 'assistant' and u.id != ? " +
          "and (u.created_at > ? or (u.created_at = ? and u.rowid > (select rowid from messages where id = ?))) limit 1",
      )
      .get(after.conversationId, after.id, after.createdAt, after.createdAt, after.id);
  }

  updateTask(id: string, patch: Partial<Pick<Task, "status" | "brainRef" | "machineId" | "result" | "error" | "resumeAt" | "title" | "question" | "tainted" | "rounds" | "kind" | "rule" | "thinking" | "progress" | "owesReply" | "readWeb" | "branch" | "worktree" | "flow" | "repos">>): Task | undefined {
    const cols: Record<string, string> = { status: "status", brainRef: "brain_ref", machineId: "machine_id", result: "result", error: "error", resumeAt: "resume_at", title: "title", question: "question", rounds: "rounds", kind: "kind", rule: "rule", branch: "branch", worktree: "worktree" };
    for (const [k, col] of Object.entries(cols)) {
      if (k in patch) this.db.prepare(`update tasks set ${col} = ? where id = ?`).run((patch as any)[k] ?? null, id);
    }
    if ("thinking" in patch) this.db.prepare("update tasks set thinking = ? where id = ?").run(patch.thinking && Object.keys(patch.thinking).length ? JSON.stringify(patch.thinking) : null, id);
    // A question set or cleared here is nobody's in particular: task_ask marks its own after this (taskAsksStarter).
    if ("question" in patch) this.db.prepare("update tasks set asks_starter = 0 where id = ? and asks_starter != 0").run(id);
    if (patch.tainted !== undefined) this.db.prepare("update tasks set tainted = ? where id = ?").run(patch.tainted ? 1 : 0, id);
    if ("progress" in patch) this.db.prepare("update tasks set progress = ?, progress_at = ? where id = ?").run(patch.progress?.text ?? null, patch.progress?.at ?? null, id);
    if (patch.owesReply !== undefined) this.db.prepare("update tasks set owes_reply = ? where id = ?").run(patch.owesReply ? 1 : 0, id);
    if (patch.readWeb !== undefined) this.db.prepare("update tasks set read_web = ? where id = ?").run(patch.readWeb ? 1 : 0, id);
    if ("flow" in patch) this.db.prepare("update tasks set flow = ? where id = ?").run(patch.flow ? JSON.stringify(patch.flow) : null, id);
    if ("repos" in patch) this.db.prepare("update tasks set repos = ? where id = ?").run(patch.repos?.length ? JSON.stringify(patch.repos) : null, id);
    this.db.prepare("update tasks set updated_at = ? where id = ?").run(nowIso(), id);
    const t = this.getTask(id);
    if (t) this.bus.emit("task.updated", t);
    return t;
  }

  // ---------- brain sessions ----------

  createSession(s: { conversationId: string; taskId?: string; agentId: string; brainRef: string; background: boolean; tainted?: boolean }): { row: SessionRow; token: string } {
    const id = newId("s_");
    const token = randomBytes(32).toString("base64url");
    const now = nowIso();
    this.db
      .prepare(
        "insert into sessions(id, conversation_id, task_id, agent_id, brain_ref, resume_token, tainted, status, background, token_hash, created_at, updated_at) values (?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run(id, s.conversationId, s.taskId ?? null, s.agentId, s.brainRef, null, s.tainted ? 1 : 0, "active", s.background ? 1 : 0, hashToken(token), now, now);
    return { row: this.getSession(id)!, token };
  }

  /** Issue a fresh MCP token for an existing session (tokens are not stored in plain text). */
  rotateSessionToken(id: string): string {
    const token = randomBytes(32).toString("base64url");
    this.db.prepare("update sessions set token_hash = ?, updated_at = ? where id = ?").run(hashToken(token), nowIso(), id);
    return token;
  }

  getSession(id: string): SessionRow | undefined {
    const r = this.db.prepare("select * from sessions where id = ?").get(id);
    return r ? sessionFrom(r) : undefined;
  }

  sessionByToken(token: string): SessionRow | undefined {
    const r = this.db.prepare("select * from sessions where token_hash = ? and status = 'active'").get(hashToken(token));
    return r ? sessionFrom(r) : undefined;
  }

  activeSession(conversationId: string, agentId: string): SessionRow | undefined {
    const r = this.db
      .prepare("select * from sessions where conversation_id = ? and agent_id = ? and status = 'active' order by created_at desc limit 1")
      .get(conversationId, agentId);
    return r ? sessionFrom(r) : undefined;
  }

  /** Whether a session in the conversation, open or closed, read outside content. */
  conversationTainted(conversationId: string): boolean {
    return !!this.db.prepare("select 1 from sessions where conversation_id = ? and tainted = 1 limit 1").get(conversationId);
  }

  updateSession(id: string, patch: SessionPatch): void {
    if (patch.resumeToken !== undefined) this.db.prepare("update sessions set resume_token = ? where id = ?").run(patch.resumeToken, id);
    if (patch.tainted !== undefined) this.db.prepare("update sessions set tainted = ? where id = ?").run(patch.tainted ? 1 : 0, id);
    if (patch.status) this.db.prepare("update sessions set status = ? where id = ?").run(patch.status, id);
    if (patch.brainRef) this.db.prepare("update sessions set brain_ref = ? where id = ?").run(patch.brainRef, id);
    for (const [key, column] of LIFE_COLUMNS) {
      if (patch[key] !== undefined) this.db.prepare(`update sessions set ${column} = ? where id = ?`).run(patch[key], id);
    }
    this.db.prepare("update sessions set updated_at = ? where id = ?").run(nowIso(), id);
  }
}
