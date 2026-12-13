import { DatabaseSync } from "node:sqlite";
import { chmodSync, existsSync, mkdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";

export type Db = DatabaseSync;

const MIGRATIONS: string[] = [
  `
  create table meta(key text primary key, value text);
  create table settings(key text primary key, value text not null);
  create table conversations(id text primary key, kind text not null, title text not null, agent_id text not null, task_id text, created_at text not null, updated_at text not null);
  create table messages(id text primary key, conversation_id text not null, role text not null, parts text not null, status text not null, agent_id text, task_id text, brain_ref text, channel text, created_at text not null);
  create index messages_conv on messages(conversation_id, created_at);
  create table tasks(id text primary key, conversation_id text not null, parent_conversation_id text, parent_task_id text, agent_id text not null, title text not null, goal text not null, status text not null, brain_ref text, created_by text not null, trigger_id text, background integer not null default 0, result text, error text, resume_at text, created_at text not null, updated_at text not null);
  create index tasks_status on tasks(status);
  create table sessions(id text primary key, conversation_id text not null, task_id text, agent_id text not null, brain_ref text not null, resume_token text, tainted integer not null default 0, status text not null, background integer not null default 0, token_hash text, created_at text not null, updated_at text not null);
  create index sessions_conv on sessions(conversation_id);
  create index sessions_token on sessions(token_hash);
  create table approvals(id text primary key, session_id text not null, conversation_id text not null, task_id text, agent_id text not null, tool text not null, input text not null, summary text not null, effect text not null, tainted integer not null, status text not null, result text, created_at text not null, resolved_at text, resolved_via text, reminded integer not null default 0);
  create index approvals_status on approvals(status);
  create table approved_targets(value text primary key, created_at text not null);
  create table rules(id text primary key, tool text not null, agent_id text, conditions text not null, decision text not null, note text, created_at text not null, created_via text not null);
  create table audit(seq integer primary key autoincrement, ts text not null, actor text not null, action text not null, target text, data text, prev_hash text not null, hash text not null);
  create table notifications(id text primary key, level text not null, title text not null, body text not null, agent_id text, task_id text, trigger_id text, conversation_id text, created_at text not null, delivered_at text, feedback text, digested integer not null default 0);
  create table plugins(id text primary key, dir text not null, source text not null, enabled integer not null, granted text not null, commit_hash text, installed_at text not null, settings text not null default '{}');
  create table plugin_kv(plugin_id text not null, key text not null, value text not null, primary key(plugin_id, key));
  create table machines(id text primary key, name text not null, public_key text not null, info text, last_seen_at text, created_at text not null, revoked integer not null default 0);
  create table pairing_codes(code text primary key, name text, expires_at text not null, used integer not null default 0);
  create table auth(key text primary key, value text not null);
  create table auth_sessions(id text primary key, kind text not null, csrf text not null, created_at text not null, expires_at text not null);
  create table passkeys(id text primary key, public_key text not null, counter integer not null, transports text, name text, created_at text not null);
  create table brain_limits(brain_ref text primary key, until text not null, detail text);
  create table usage(day text not null, agent_id text not null, kind text not null, count integer not null default 0, tokens integer not null default 0, primary key(day, agent_id, kind));
  `,
  // Vault items the user granted a plugin beyond its manifest (security console only).
  `alter table plugins add column extra_vault text not null default '[]';`,
  // Secrets the hub asked for in the chat (values never stored here, only where they went).
  `create table secret_requests(id text primary key, vault_id text not null, title text not null, hint text, link text, plugin_id text, setting text,
    conversation_id text, status text not null, created_at text not null, resolved_at text);`,
  // One long-lived dialog per agent: find it by agent, and remember what the user has read (unread counts).
  // History from before counts as read.
  `
  alter table conversations add column read_at text;
  update conversations set read_at = updated_at;
  create index conversations_kind_agent on conversations(kind, agent_id);
  `,
  // New agents put together in the chat: the card shows the live draft; the agent exists once it is created.
  `create table agent_drafts(id text primary key, conversation_id text not null, data text not null, status text not null, agent_id text,
    created_at text not null, updated_at text not null);`,
  // Phones paired with the hub: a bearer token (hash only) and the phone's Secure Enclave key for approvals.
  `
  create table devices(id text primary key, name text not null, platform text not null, model text, token_hash text not null,
    public_key text not null, created_at text not null, last_seen_at text, revoked integer not null default 0);
  create index devices_token on devices(token_hash);
  create table device_pairing_codes(code text primary key, expires_at text not null, used integer not null default 0);
  `,
  // Group chats: the agents taking part (JSON array, the lead first; agent_id holds the lead too).
  `alter table conversations add column members text;`,
  // A task's open question to whoever started it (task_ask).
  `alter table tasks add column question text;`,
  // Threads between teammates (team_message: kind "message"), and tasks started from a session that read outside content.
  `
  alter table tasks add column kind text;
  alter table tasks add column tainted integer not null default 0;
  alter table tasks add column from_agent text;
  `,
  // One-time invites for any device (invites.ts); pairing_codes and device_pairing_codes are no longer written.
  `create table invites(code text primary key, expires_at text not null, used_at text, used_by text);`,
  // Channels (feeds.ts) and the tasks that gather them.
  `
  create table feeds(id text primary key, title text not null, brief text not null, agent_id text not null, times text not null,
    weekdays text not null default '[]', sources text not null default '[]', enabled integer not null default 1, read_at text,
    last_run_at text, next_run_at text, created_at text not null, updated_at text not null);
  create table feed_posts(id text primary key, feed_id text not null, title text not null, text text not null, url text, source text,
    image text, created_at text not null);
  create index feed_posts_feed on feed_posts(feed_id, created_at);
  alter table tasks add column feed_id text;
  `,
  // Setup chats ("New channel", "Add agent") and what they became.
  `
  alter table conversations add column purpose text;
  alter table conversations add column entity text;
  alter table feeds add column chat_id text;
  `,
  // Pages agents make (pages.ts): the code, data and compiled script are files under <dataDir>/pages/<id>/.
  `
  create table pages(id text primary key, token text not null, title text not null, summary text, cover text, agent_id text not null,
    conversation_id text, state text not null default '{}', version integer not null default 1,
    last_error text, created_at text not null, updated_at text not null);
  `,
  // What an approval asks, for the card to say it plainly (ApprovalAsk).
  `alter table approvals add column ask text;`,
  // The brain and depth chosen for a task by whoever started it (Task.thinking, JSON).
  `alter table tasks add column thinking text;`,
  // The model that answered a reply and the effort it was asked for (Message.model, Message.effort).
  `
  alter table messages add column model text;
  alter table messages add column effort text;
  `,
  // The cluster (docs/superpowers/specs/2026-10-30-cluster-design.md): what the person set for each machine, what its
  // key-mode brains spent, and the hub's replicas.
  `
  create table machine_settings(machine_id text primary key, data text not null, updated_at text not null);
  create table machine_spend(day text not null, machine_id text not null, brain_id text not null, provider text not null, model text not null,
    input_tokens integer not null default 0, output_tokens integer not null default 0, usd real not null default 0,
    primary key(day, machine_id, brain_id, provider, model));
  create table replicas(id text primary key, name text not null, public_key text not null, urls text not null default '[]', node_urls text not null default '[]',
    priority integer not null, created_at text not null, revoked integer not null default 0);
  `,
  // A secret card may ask for a site's login (username and password, kept for that domain): { domain, username? }.
  `alter table secret_requests add column login text;`,
  // The skill a task follows (Task.skill): a trigger's run of a skill the person taught.
  `alter table tasks add column skill text;`,
  // Notifications as an Inbox (docs/superpowers/specs/2026-10-31-notifications-inbox-design.md): what each one is for
  // the person, why it was held back, its chat message, when it was read, the digest it went into and the newer one
  // that replaced it; and how a task's result reaches the person (Task.deliver). What came before counts as read.
  `
  alter table notifications add column kind text not null default 'item';
  alter table notifications add column reason text;
  alter table notifications add column message_id text;
  alter table notifications add column read_at text;
  alter table notifications add column digest_id text;
  alter table notifications add column superseded_by text;
  update notifications set level = 'silent' where level not in ('silent', 'digest', 'notify', 'ask');
  update notifications set kind = case level when 'notify' then 'alert' when 'ask' then 'question' else 'item' end;
  update notifications set read_at = coalesce(delivered_at, created_at);
  create index notifications_kind on notifications(kind, created_at);
  alter table tasks add column deliver text;
  `,
  // Who has a skill (skills.ts SkillHolders): JSON list of agent ids; no row = the whole team.
  `create table skill_agents(skill text primary key, agents text not null);`,
  // A long goal's rounds so far (the /goal command, Task.kind "goal").
  `alter table tasks add column rounds integer not null default 0;`,
  // Why auto mode stopped an action (Approval.auto, JSON; docs/superpowers/specs/2026-11-02-auto-mode-design.md).
  `alter table approvals add column auto text;`,
  // What the hub may fetch when a chat shows a picture (policy/pictures.ts): "shown" or "held", per address.
  `create table pictures(url text primary key, state text not null, at text not null);`,
  // A quiet turn's reply (Message.quiet): hidden while it streams, kept or deleted when it ends.
  `alter table messages add column quiet integer not null default 0;`,
  // A phone's push handle from the push relay (push.ts): its APNs token sealed by the relay, null while pushes are off.
  `alter table devices add column push_handle text;`,
  // Verified same-user host identity: executor ids remain stable, including tasks and workspace routes.
  `create table machine_hosts(machine_id text primary key, host_id text not null);`,
  `alter table tasks add column machine_id text;`,
  // When a message last changed (Message.updatedAt): a device that kept a dialog asks only for what changed since.
  // Older rows (and rows an older replica writes) have none and count from created_at.
  `alter table messages add column updated_at text;
  create index messages_conv_changed on messages(conversation_id, coalesce(updated_at, created_at));`,
  `
  create table if not exists trigger_runs(id text primary key, trigger_id text not null, at text not null, data text not null);
  create index if not exists trigger_runs_by_trigger on trigger_runs(trigger_id, at);
  create table if not exists signal_notes(id text primary key, agent_id text not null, trigger_id text not null, at text not null, external integer not null, data text not null);
  create index if not exists signal_notes_by_agent on signal_notes(agent_id, at);
  create table if not exists trigger_state(trigger_id text not null, key text not null, value text not null, primary key(trigger_id, key));
  `,
  `create index if not exists signal_notes_by_at on signal_notes(at);
  create index if not exists signal_notes_by_trigger on signal_notes(trigger_id, at);`,
  // The machine that serves a hub replica's computer while another replica leads (own-node.ts): its own daemon, or
  // a piomio-node it verified on the same host. Agents bound to that computer think there whoever leads.
  `alter table replicas add column machine_id text;`,
  // The work rules the hub applied before a task's first run (Task.rule): ids, "none", or null while it has not looked.
  `alter table tasks add column rule text;`,
  // What a task last told its starter (task_tell: Task.progress), and whether it owes them an answer (task_message).
  `
  alter table tasks add column progress text;
  alter table tasks add column progress_at text;
  alter table tasks add column owes_reply integer not null default 0;
  `,
  // A session's life (session-life.ts): the system prompt it started with and a fingerprint of what it was opened with
  // (the same prompt for its whole life), a fingerprint of the team and rules it was told, how big its context is (the
  // prompt of its last model call, and of the first one of this life), and when it was last used. Rows from before
  // (and from an older replica) have none: they are opened with a new prompt, and all of their context counts.
  `alter table sessions add column system_prompt text;
  alter table sessions add column stamp text;
  alter table sessions add column briefed text;
  alter table sessions add column context_tokens integer;
  alter table sessions add column base_tokens integer;
  alter table sessions add column used_at text;`,
  // Where a turn's tokens went: the model's output, and the input's parts read from and written to the prompt cache.
  `alter table usage add column output integer not null default 0;
  alter table usage add column cache_read integer not null default 0;
  alter table usage add column cache_write integer not null default 0;`,
  // What each turn spent, for the conversation or task it was in (spend.ts): the model and effort, tokens by kind and
  // dollars at API prices (the brain's own figure, or estimated from list prices). Bare sessions have no conversation.
  // Replicated (cluster.ts): ids are unique across replicas, so turns recorded by different leaders never collide.
  `create table spend(id text primary key, at text not null, agent_id text not null, conversation_id text,
    task_id text, session_id text, brain_ref text not null, model text, effort text, purpose text,
    input integer not null default 0, cache_read integer not null default 0, cache_write integer not null default 0,
    output integer not null default 0, usd real, estimated integer not null default 0);
  create index spend_at on spend(at);
  create index spend_conv on spend(conversation_id, at);`,
  // A task that starts with its skill's script, run by the hub with no model (Task.script, JSON {input}).
  `alter table tasks add column script text;`,
  // The computers a skill belongs to (skills.ts SkillMachines): JSON list of computer ids; no row = not bound.
  `create table skill_machines(skill text primary key, machines text not null);`,
  // Data streams (streams/store.ts): what agents, scripts, triggers and plugins write for dashboards and for triggers
  // on a condition. A series' points are kept as chunks: a row is a run of points from `start` (its first point's
  // time, ms) with their summary, `data` the points packed; only the leading hub writes, so rows never collide. A
  // set's items are a row per key. Replicated (cluster.ts).
  `create table streams(id text primary key, name text not null unique, kind text not null, title text not null, unit text,
    owner text not null, external integer not null default 0, retention_days integer not null default 30,
    created_at text not null, updated_at text not null);
  create table stream_chunks(stream_id text not null, start integer not null, n integer not null, min real not null,
    max real not null, sum real not null, last_at integer not null, last real not null, data text not null,
    primary key(stream_id, start));
  create table stream_items(stream_id text not null, key text not null, at text not null, external integer not null default 0,
    data text not null, primary key(stream_id, key));`,
  // What an invite is for (invites.ts): a device (a computer or a phone) or a replica of the hub, which gets all the
  // hub holds. Invites from before were all for devices.
  `alter table invites add column kind text not null default 'device';`,
  // Terminals of project tasks' CLI sessions and shell tabs, kept by a helper on a computer. Unused since project tasks
  // run headless; the table stays (as tasks.terminal_id does) so the migrations below keep their numbers.
  `create table terminals(id text primary key, machine text not null, kind text not null, task_id text,
    project_id text, title text not null, status text not null, exit_code integer, cli_session text,
    created_at text not null, updated_at text not null);
  create index terminals_task on terminals(task_id);`,
  // Projects (projects/): a repository on one computer that agents work on in parallel, a branch and worktree per task.
  // A project task is an ordinary task with these four columns.
  `create table projects(id text primary key, name text not null, machine text not null, path text not null,
    base_branch text not null, remote integer not null default 0, setup text not null default '[]', setup_approved text,
    run text not null default '{}', instructions text, lead text, agents text, max_parallel integer not null default 3,
    created_at text not null, updated_at text not null);
  alter table tasks add column project_id text;
  alter table tasks add column branch text;
  alter table tasks add column worktree text;
  alter table tasks add column terminal_id text;
  create index tasks_project on tasks(project_id);`,
  // Habits (habits/store.ts): the journal of the person's own requests to an agent in their dialog (their words, the
  // goals of the errands handed out for them, the skills used), the groups the quick model made of reworded requests,
  // the habits an agent offered to keep as a skill with what the person answered, and how often each skill is used.
  // Replicated (cluster.ts): an offer must work after another hub takes the lead.
  `create table habit_entries(id text primary key, agent_id text not null, conversation_id text not null, at text not null,
    day text not null, minute integer not null, weekday integer not null, text text not null,
    goals text not null default '[]', skills text not null default '[]', failed integer not null default 0,
    open integer not null default 1, seen integer not null default 0, group_id text, habit_id text);
  create index habit_entries_agent on habit_entries(agent_id, at);
  create index habit_entries_conv on habit_entries(conversation_id, at);
  create table habit_groups(id text primary key, agent_id text not null, label text not null);
  create table habits(id text primary key, agent_id text not null, conversation_id text not null, status text not null,
    skill text, approval_id text, offered_at text not null, schedule_asked integer not null default 0, sample text not null default '[]');
  create table skill_use(skill text primary key, uses integer not null default 0, last_at text, last_failed integer not null default 0);`,
  // An archived project (projects/): out of the list, back on Restore.
  `alter table projects add column archived_at text;`,
  // Project workflows (projects/workflow.ts): a project's pipelines, what it is and its detected/set facts (JSON), and
  // each task's way through its workflow (JSON).
  `alter table projects add column workflows text;
  alter table projects add column description text;
  alter table projects add column meta text;
  alter table tasks add column flow text;`,
  // Projects of many repositories: a project's repositories in merge order (JSON), and the ones a task has (JSON).
  `alter table projects add column repos text;
  alter table tasks add column repos text;`,
  // Reviews (projects/reviews.ts): what the person checks at a gate or a task's end; the rest of a review is JSON in data.
  `create table reviews(id text primary key, task_id text not null, node_id text, round integer not null, status text not null,
    data text not null, created_at text not null, answered_at text);
  create index reviews_task on reviews(task_id);`,
  // Goals of proactive agents (goals/): an agent's goals, their log, how freely each agent picks its own work, and the
  // task sessions that work on them (Task.goalId; "reflect" for a look over its goals).
  `create table goals(id text primary key, agent_id text not null, title text not null, outcome text not null, why text,
    kind text not null, horizon text not null, status text not null, origin text not null, priority integer not null default 2,
    progress integer, state text, next text, next_at text, waiting text, task_id text, held text,
    spent_usd real not null default 0, sessions integer not null default 0, misses integer not null default 0, last_session_at text,
    tainted integer not null default 0,
    created_at text not null, updated_at text not null, approved_at text, done_at text);
  create index goals_agent on goals(agent_id, status);
  create table goal_events(id text primary key, goal_id text not null, at text not null, kind text not null, text text not null,
    task_id text, usd real, by text not null);
  create index goal_events_goal on goal_events(goal_id, at);
  create table agent_autonomy(agent_id text primary key, mode text not null, daily_usd real not null, parallel integer not null,
    last_reflect_at text, extra text, updated_at text not null);
  alter table tasks add column goal_id text;
  create index tasks_goal on tasks(goal_id);`,
  // A goal's log line in the hub's own words also names them (GoalEvent.say): each screen shows it in its own language.
  `alter table goal_events add column say text;`,
  // A notification's question stands in "Waiting for you" until it is answered or dismissed (done_at), not until it is
  // seen. The ones already seen left the list under the old rule: they stay out of it.
  `alter table notifications add column done_at text;
  update notifications set done_at = coalesce(read_at, delivered_at, created_at) where kind = 'question' and (read_at is not null
    or exists (select 1 from messages m join conversations c on c.id = m.conversation_id where m.id = notifications.message_id and c.read_at is not null and m.created_at <= c.read_at));`,
  // "Earlier" under "Waiting for you" (attention-log.ts): what waited for the person and how it ended, kept about a month.
  `create table attention_log(id text primary key, item text not null, kind text not null, agent_id text not null, conversation_id text, title text not null, path text not null, outcome text not null, via text, since text not null, ended_at text not null);
  create index attention_log_ended on attention_log(ended_at);`,
  // "Later" on something that waits for the person (attention.ts): out of the list on every device until `until`;
  // `done`: a quiet row put away for good. And a task's open question that went to whoever started it (task_ask), not
  // to the person: kept with the task, so a restart does not show it to the person as theirs.
  `create table attention_later(item text primary key, until text not null, done integer not null default 0, created_at text not null);
  alter table tasks add column asks_starter integer not null default 0;`,
  // The person let a task read any public site (read-web.ts): its sessions connect and fetch without cards; its
  // child tasks too while it holds the grant.
  `alter table tasks add column read_web integer not null default 0;`,
];

/**
 * The hub's database in its data dir. The project was Owlbot until 2026-10-31 and the file owlbot.db: a hub that finds
 * only that one takes it over under the new name, its -wal and -shm first, so a stop midway loses nothing.
 */
export function hubDbFile(dataDir: string): string {
  const file = join(dataDir, "piomio.db");
  const old = join(dataDir, "owlbot.db");
  if (!existsSync(file) && existsSync(old)) {
    for (const s of ["-wal", "-shm"]) if (existsSync(old + s)) renameSync(old + s, file + s);
    renameSync(old, file);
  }
  return file;
}

export function openDb(file: string): Db {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  if (file !== ":memory:") {
    // Hub-only: plugin and agent users share the data volume. SQLite gives -wal/-shm the same mode.
    try {
      chmodSync(file, 0o600);
    } catch {
      /* windows */
    }
  }
  db.exec("pragma journal_mode = wal; pragma foreign_keys = on; pragma busy_timeout = 5000;");
  db.exec("create table if not exists schema_version(v integer not null)");
  const row = db.prepare("select v from schema_version").get() as { v: number } | undefined;
  let v = row?.v ?? 0;
  if (!row) db.prepare("insert into schema_version(v) values (0)").run();
  v = repairSwappedMigrations(db, v);
  while (v < MIGRATIONS.length) {
    db.exec("begin");
    try {
      db.exec(MIGRATIONS[v]);
      v++;
      db.prepare("update schema_version set v = ?").run(v);
      db.exec("commit");
    } catch (e) {
      db.exec("rollback");
      throw e;
    }
  }
  return db;
}

const DEVICES_MIGRATION = MIGRATIONS.findIndex((m) => m.includes("create table devices("));
const MEMBERS_MIGRATION = MIGRATIONS.findIndex((m) => m.includes("add column members"));

/**
 * Desktop builds of claude/desktop-app made before the phones' support was merged (2026-10-27) ran the group chats'
 * migration where the phones' one is now: such a database has the members column but no devices table. It gets the
 * phones' tables and counts as having run both.
 */
function repairSwappedMigrations(db: Db, v: number): number {
  if (v !== DEVICES_MIGRATION + 1 || MEMBERS_MIGRATION !== DEVICES_MIGRATION + 1) return v;
  const members = db.prepare("select 1 from pragma_table_info('conversations') where name = 'members'").get();
  const devices = db.prepare("select 1 from sqlite_master where type = 'table' and name = 'devices'").get();
  if (!members || devices) return v;
  db.exec("begin");
  try {
    db.exec(MIGRATIONS[DEVICES_MIGRATION]);
    db.prepare("update schema_version set v = ?").run(MEMBERS_MIGRATION + 1);
    db.exec("commit");
  } catch (e) {
    db.exec("rollback");
    throw e;
  }
  return MEMBERS_MIGRATION + 1;
}

export function json<T>(s: string | null | undefined, fallback: T): T {
  if (s === null || s === undefined || s === "") return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

export function tx<T>(db: Db, fn: () => T): T {
  db.exec("begin");
  try {
    const r = fn();
    db.exec("commit");
    return r;
  } catch (e) {
    db.exec("rollback");
    throw e;
  }
}
