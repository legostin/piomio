// Search over what was said (GET /api/search): a full-text index of the messages' readable words.
//
// The index is derived data and belongs to this hub's own database file: it is not a numbered migration and no replica
// gets it through replication (cluster.ts MAIN_TABLES names neither table). `search_docs` holds a row per message with
// its readable text; `messages_fts` is the FTS5 index over that text. Plain SQL triggers on `messages` keep both
// current, so rows written by anything that shares the database are indexed too: another process, and a standby
// replica's replicator, which writes replicated rows with ordinary inserts and updates.
//
// A message is found by `search_docs.id`, not by its rowid in `messages`: that table has no integer key of its own,
// and a new replica's copy of the database (VACUUM INTO) numbers such rows anew.

import type { Conversation, Locale, MessageRole, SearchHit, SearchView } from "@piomio/shared";
import type { Db } from "./db.ts";

export interface MessageSearchDeps {
  db: Db;
  /** An agent's name as the person sees it (the dialog's title); nothing for an agent that is gone. */
  agentName: (id: string, locale?: Locale) => string | undefined;
  /** First build: messages indexed per step (500: about 20 ms of the hub's one thread), and the pause between steps (25 ms). */
  chunk?: number;
  pauseMs?: number;
  log?: (m: string) => void;
}

export interface SearchOptions {
  /** 30 by default, 100 at most. */
  limit?: number;
  /** Only this conversation's messages. */
  conversationId?: string;
  /** The language of agents' names in the hits' titles. */
  locale?: Locale;
}

/** Bump when the tables, the triggers or the indexed text change: the index is then dropped and built again. */
const VERSION = "1";
const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;
const MAX_QUERY = 200;
const MAX_TERMS = 12;
const SNIPPET = 160;
/** Words kept before the first match in a snippet. */
const LEAD = 40;

/**
 * What a person can read in a message, from its `parts` JSON: text, the hub's notes and errors, notifications, and
 * attachments' names and transcripts. Tool calls and their output are left out. A quiet message has no text here
 * until it is kept. Parts that are not what Store writes (not JSON, not objects) count as empty, never as an error:
 * a failing trigger would fail the write to `messages` itself.
 */
const bodyOf = (row: "new" | "m") => `case when ${row}.quiet = 0 then (
  select coalesce(group_concat(x.t, char(10)), '') from (
    select case when p.type = 'object' then
      case json_extract(p.value, '$.type')
        when 'text' then json_extract(p.value, '$.text')
        when 'note' then json_extract(p.value, '$.text')
        when 'error' then json_extract(p.value, '$.message')
        when 'notification' then coalesce(json_extract(p.value, '$.title'), '') || char(10) || coalesce(json_extract(p.value, '$.body'), '')
        when 'attachment' then coalesce(json_extract(p.value, '$.name'), '') || char(10) || coalesce(json_extract(p.value, '$.transcript'), '')
      end
    end as t
    from json_each(case when json_valid(${row}.parts) then ${row}.parts else '[]' end) p
  ) x where x.t is not null and trim(x.t, char(10)) <> ''
) else '' end`;

/** The text as indexed: "ё" reads as "е" (the tokenizer folds Latin diacritics only). Used for inserts and deletes alike. */
const indexed = (col: string) => `replace(replace(${col}, 'ё', 'е'), 'Ё', 'Е')`;

const TRIGGERS = ["messages_search_ins", "messages_search_upd", "messages_search_del", "search_docs_ins", "search_docs_upd", "search_docs_del"];

const SCHEMA = `
create table search_docs(id integer primary key, message_id text not null unique, conversation_id text not null, created_at text not null, body text not null);
create virtual table messages_fts using fts5(body, content='search_docs', content_rowid='id', tokenize='unicode61 remove_diacritics 2');

create trigger search_docs_ins after insert on search_docs when new.body <> '' begin
  insert into messages_fts(rowid, body) values (new.id, ${indexed("new.body")});
end;
create trigger search_docs_upd after update of body on search_docs when old.body is not new.body begin
  insert into messages_fts(messages_fts, rowid, body) select 'delete', old.id, ${indexed("old.body")} where old.body <> '';
  insert into messages_fts(rowid, body) select new.id, ${indexed("new.body")} where new.body <> '';
end;
create trigger search_docs_del after delete on search_docs when old.body <> '' begin
  insert into messages_fts(messages_fts, rowid, body) values ('delete', old.id, ${indexed("old.body")});
end;

create trigger messages_search_ins after insert on messages begin
  insert into search_docs(message_id, conversation_id, created_at, body) values (new.id, new.conversation_id, new.created_at, ${bodyOf("new")})
    on conflict(message_id) do update set body = excluded.body, conversation_id = excluded.conversation_id, created_at = excluded.created_at;
end;
create trigger messages_search_upd after update of parts, quiet on messages when old.parts is not new.parts or old.quiet is not new.quiet begin
  insert into search_docs(message_id, conversation_id, created_at, body) values (new.id, new.conversation_id, new.created_at, ${bodyOf("new")})
    on conflict(message_id) do update set body = excluded.body;
end;
create trigger messages_search_del after delete on messages begin
  delete from search_docs where message_id = old.id;
end;
`;

interface Token {
  text: string;
  /** The last word of the query: matches a word that starts with it. */
  prefix: boolean;
}

interface HitRow {
  message_id: string;
  body: string;
  conversation_id: string;
  role: MessageRole;
  agent_id: string | null;
  task_id: string | null;
  created_at: string;
  kind: Conversation["kind"];
  title: string;
  chat_agent: string;
  chat_task: string | null;
  task_title: string | null;
  task_kind: string | null;
  project_id: string | null;
  parent_task_id: string | null;
}

export class MessageSearch {
  private d: MessageSearchDeps;
  private db: Db;
  /** False when the index could not be set up here: searching finds nothing, the hub works on. */
  private ready = false;
  /** First build: the last `messages` rowid indexed in this run, and the timer of the next step. */
  private cursor = 0;
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(d: MessageSearchDeps) {
    this.d = d;
    this.db = d.db;
    try {
      this.install();
      this.ready = true;
    } catch (e) {
      this.log(`[search] no index: ${(e as Error).message}`);
      return;
    }
    if (!this.built()) this.schedule();
  }

  /** True while the first build still goes: a search finds what is indexed so far. */
  building(): boolean {
    return this.ready && !this.stopped && !this.built();
  }

  /** Before the database closes. */
  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** The rest of the first build at once (tests, and a hub that wants the whole index before it answers). */
  buildNow(): void {
    if (!this.ready) return;
    while (!this.built()) this.step();
  }

  /**
   * Messages with all of the person's words, the newest first. Words match whole (any case, "е" for "ё"); the last
   * one matches a word that starts with it. Anything that is not a word is ignored, so no input is an error.
   */
  search(q: string, opts: SearchOptions = {}): SearchView {
    const none: SearchView = { hits: [], more: false };
    if (!this.ready || typeof q !== "string") return none;
    const terms = queryTerms(q);
    if (!terms.length) return none;
    const limit = clampLimit(opts.limit);
    const match = terms.map((words, i) => `"${words.join(" ")}"${i === terms.length - 1 ? "*" : ""}`).join(" AND ");
    const conv = typeof opts.conversationId === "string" && opts.conversationId ? opts.conversationId : undefined;
    let ids: number[];
    try {
      // Sorted on search_docs alone (short columns ahead of the text): a common word matches thousands of messages.
      ids = (
        this.db
          .prepare(
            "select d.id from messages_fts join search_docs d on d.id = messages_fts.rowid " +
              "where messages_fts match ? and exists (select 1 from conversations c where c.id = d.conversation_id)" +
              (conv ? " and d.conversation_id = ?" : "") +
              " order by d.created_at desc, d.id desc limit ?",
          )
          .all(...(conv ? [match, conv, limit + 1] : [match, limit + 1])) as Array<{ id: number }>
      ).map((r) => r.id);
    } catch (e) {
      this.log(`[search] query failed: ${(e as Error).message}`);
      return none;
    }
    const row = this.db.prepare(
      "select d.message_id, d.body, m.conversation_id, m.role, m.agent_id, m.task_id, m.created_at, c.kind, c.title, c.agent_id as chat_agent, " +
        "c.task_id as chat_task, t.title as task_title, t.kind as task_kind, t.project_id, t.parent_task_id " +
        "from search_docs d join messages m on m.id = d.message_id join conversations c on c.id = m.conversation_id " +
        "left join tasks t on t.id = c.task_id where d.id = ?",
    );
    const tokens = terms.flat().map((text, i, all): Token => ({ text, prefix: i === all.length - 1 }));
    const hits: SearchHit[] = [];
    for (const id of ids.slice(0, limit)) {
      const r = row.get(id) as HitRow | undefined;
      if (r) hits.push(this.hit(r, tokens, opts.locale));
    }
    return { hits, more: ids.length > limit };
  }

  private hit(r: HitRow, tokens: Token[], locale?: Locale): SearchHit {
    const agentId = r.agent_id ?? r.chat_agent;
    const taskId = r.task_id ?? r.chat_task ?? undefined;
    const title =
      r.kind === "main" ? (this.d.agentName(r.chat_agent, locale) ?? r.title) : r.kind === "task" ? (r.task_title ?? r.title) : r.title;
    return {
      messageId: r.message_id,
      conversationId: r.conversation_id,
      role: r.role,
      ...(agentId ? { agentId } : {}),
      ...(taskId ? { taskId } : {}),
      ...snippetOf(r.body, tokens),
      createdAt: r.created_at,
      chat: { kind: r.kind, title },
      path: chatPath(r),
    };
  }

  // ---------- the index ----------

  private install(): void {
    if (this.state("version") === VERSION && this.complete()) return;
    this.db.exec("begin immediate");
    try {
      for (const name of TRIGGERS) this.db.exec(`drop trigger if exists ${name}`);
      this.db.exec("drop table if exists messages_fts; drop table if exists search_docs;");
      this.db.exec("create table if not exists search_state(key text primary key, value text not null) without rowid; delete from search_state;");
      this.db.exec(SCHEMA);
      this.db.prepare("insert into search_state(key, value) values ('version', ?)").run(VERSION);
      // Nothing to read yet (a new hub): the triggers carry it from here.
      if (!this.db.prepare("select 1 from messages limit 1").get()) this.db.exec("insert into search_state(key, value) values ('built', '1')");
      this.db.exec("commit");
    } catch (e) {
      this.db.exec("rollback");
      throw e;
    }
  }

  /** Every table and trigger is in place (a copy made halfway, a hand edit: then all of it is made again). */
  private complete(): boolean {
    const have = new Set((this.db.prepare("select name from sqlite_master where type in ('table', 'trigger')").all() as Array<{ name: string }>).map((r) => r.name));
    return ["search_docs", "messages_fts", ...TRIGGERS].every((n) => have.has(n));
  }

  private state(key: string): string | undefined {
    if (!this.db.prepare("select 1 from sqlite_master where type = 'table' and name = 'search_state'").get()) return undefined;
    return (this.db.prepare("select value from search_state where key = ?").get(key) as { value: string } | undefined)?.value;
  }

  private built(): boolean {
    return this.state("built") === "1";
  }

  private schedule(): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.stopped) return;
      try {
        // A transaction left open across an await is somebody else's: the step waits its turn.
        if (!this.db.isTransaction && !this.built()) this.step();
        if (!this.built()) this.schedule();
      } catch (e) {
        this.log(`[search] first build stopped: ${(e as Error).message}`);
      }
    }, this.d.pauseMs ?? 25);
    this.timer.unref();
  }

  /**
   * One step of the first build: the next messages by rowid that the triggers have not indexed already. A run that
   * was cut short starts over from the first row and skips what is there.
   */
  private step(): void {
    const chunk = Math.max(1, this.d.chunk ?? 500);
    this.db.exec("begin immediate");
    try {
      const last = (this.db.prepare("select max(rowid) as r from (select rowid from messages where rowid > ? order by rowid limit ?)").get(this.cursor, chunk) as { r: number | null }).r;
      if (last === null) {
        this.db.exec("insert into search_state(key, value) values ('built', '1') on conflict(key) do update set value = '1'");
      } else {
        this.db
          .prepare(
            `insert into search_docs(message_id, conversation_id, created_at, body) select m.id, m.conversation_id, m.created_at, ${bodyOf("m")} ` +
              "from messages m where m.rowid > ? and m.rowid <= ? on conflict(message_id) do nothing",
          )
          .run(this.cursor, last);
        this.cursor = last;
      }
      this.db.exec("commit");
    } catch (e) {
      this.db.exec("rollback");
      throw e;
    }
  }

  private log(m: string): void {
    (this.d.log ?? console.error)(m);
  }
}

function clampLimit(limit: unknown): number {
  const n = Math.floor(Number(limit));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_LIMIT) : DEFAULT_LIMIT;
}

/** Where the hub's UI shows the chat (web App.tsx routes). A workflow step's own thread opens with its project task. */
function chatPath(r: HitRow): string {
  if (r.kind === "main") return `/agent/${encodeURIComponent(r.chat_agent)}`;
  if (r.kind === "task" && r.chat_task) {
    const task = r.task_kind === "stage" && r.parent_task_id ? r.parent_task_id : r.chat_task;
    return r.project_id ? `/projects/${encodeURIComponent(r.project_id)}/${encodeURIComponent(task)}` : `/tasks/${encodeURIComponent(task)}`;
  }
  return `/chat/${encodeURIComponent(r.conversation_id)}`;
}

// ---------- words ----------

/** A word as the index's tokenizer sees it: letters and digits, with the marks that sit on them. */
const WORD = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu;

/**
 * A word as the index compares it: lower case, no Latin diacritics, "ё" as "е". "й" stays itself (the tokenizer keeps
 * it apart from "и").
 */
function fold(word: string): string {
  return word
    .toLowerCase()
    .replaceAll("ё", "е")
    .replaceAll("й", "")
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replaceAll("", "й");
}

/**
 * The person's words as FTS5 phrases, each a list of folded words: "node.js" is the phrase "node js". Quoting them
 * leaves FTS5's own syntax (AND, OR, NEAR, *, ^, :, brackets) nothing to say. Fewer than two letters or digits in all
 * is not a query.
 */
export function queryTerms(q: string): string[][] {
  const terms: string[][] = [];
  for (const raw of q.slice(0, MAX_QUERY).split(/\s+/)) {
    const words = (raw.match(WORD) ?? []).map(fold).filter(Boolean);
    if (words.length) terms.push(words);
    if (terms.length === MAX_TERMS) break;
  }
  return terms.flat().join("").length >= 2 ? terms : [];
}

/**
 * About SNIPPET characters of the text around the first matched word, whitespace collapsed, cut at word edges with
 * "…"; `marks` are the matched words' [start, end) ranges in it (UTF-16 offsets, as String.prototype.slice takes them).
 */
export function snippetOf(body: string, tokens: Token[]): { snippet: string; marks: Array<[number, number]> } {
  const text = body.replace(/\s+/g, " ").trim();
  const found: Array<[number, number]> = [];
  for (const m of text.matchAll(WORD)) {
    const len = matchLength(m[0], tokens);
    if (len) found.push([m.index, m.index + len]);
  }
  let from = 0;
  if (found.length && found[0][0] > LEAD) {
    from = found[0][0] - LEAD;
    // Not mid-word: on to the next word's start, unless that would step over the match.
    const space = text.indexOf(" ", from);
    if (space !== -1 && space < found[0][0]) from = space + 1;
  }
  let to = Math.min(text.length, from + SNIPPET);
  if (to < text.length) {
    const space = text.lastIndexOf(" ", to);
    const firstEnd = found.length ? found[0][1] : from;
    if (space > from && space >= firstEnd) to = space;
  }
  // A long text's end: the window moves back to stay full.
  if (to === text.length && to - from < SNIPPET && from > 0) {
    from = Math.max(0, to - SNIPPET);
    const space = text.indexOf(" ", from);
    if (from > 0 && space !== -1 && (!found.length || space < found[0][0])) from = space + 1;
  }
  const head = from > 0 ? "…" : "";
  const snippet = head + text.slice(from, to) + (to < text.length ? "…" : "");
  const marks: Array<[number, number]> = [];
  for (const [s, e] of found) {
    if (s >= from && e <= to) marks.push([s - from + head.length, e - from + head.length]);
  }
  return { snippet, marks };
}

/** How much of the word a token matches, in the word's own characters: all of it, the prefix's part, or 0. */
function matchLength(word: string, tokens: Token[]): number {
  const w = fold(word);
  let best = 0;
  for (const t of tokens) {
    if (w === t.text) return word.length;
    if (!t.prefix || !w.startsWith(t.text)) continue;
    // The shortest start of the word that folds to the prefix (a mark or a surrogate pair may sit inside).
    let k = Math.min(word.length, t.text.length);
    while (k < word.length && (fold(word.slice(0, k)).length < t.text.length || /^[\p{M}\udc00-\udfff]/u.test(word.slice(k)))) k++;
    best = Math.max(best, k);
  }
  return best;
}
