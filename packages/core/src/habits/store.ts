// Habits storage (docs/superpowers/specs/2026-12-05-habit-skills-design.md): the journal of the person's own requests
// to an agent, the groups the quick model made of reworded requests, the habits an agent offered to keep as a skill,
// and how often each skill is used. Reads and writes only: the rules are rules.ts, what happens when is index.ts.
// The tables are replicated (cluster.ts).
import type { Db } from "../db.ts";
import { json, tx } from "../db.ts";

/** One request of the person to an agent in their dialog: one turn they started with their own words. */
export interface Entry {
  id: string;
  agentId: string;
  conversationId: string;
  /** When it came, ISO. */
  at: string;
  /** The person's local day ("2026-12-05"), minute of the day (0..1439) and weekday (1 Monday .. 7). */
  day: string;
  minute: number;
  weekday: number;
  /** The person's words, cut. */
  text: string;
  /** Goals of the errands and tasks the agent handed out for it (the agent's words: used to find, never shown). */
  goals: string[];
  /** Skills loaded or run for it through the hub. */
  skills: string[];
  /** The turn ended in an error or was stopped. */
  failed: boolean;
  /** Its turn is still running. */
  open: boolean;
  /** A grouping pass has read it. */
  seen: boolean;
  groupId?: string;
  habitId?: string;
}

/** Requests the quick model judged one job, whatever their words. It only brings entries into the hint. */
export interface Group {
  id: string;
  agentId: string;
  label: string;
}

export type HabitStatus = "offered" | "saved" | "refused";

/** A repeated job an agent offered to keep as a skill, and what the person answered. */
export interface Habit {
  id: string;
  agentId: string;
  conversationId: string;
  status: HabitStatus;
  /** The skill it was saved as. */
  skill?: string;
  /** The save card of the offer. */
  approvalId?: string;
  offeredAt: string;
  /** The question about a schedule has been put to the agent. */
  scheduleAsked: boolean;
  /** A few of its requests' words: they outlive the journal, so a refusal holds after its entries are gone. */
  sample: string[];
}

export interface SkillUse {
  skill: string;
  uses: number;
  lastAt?: string;
  /** The last run through the hub stopped with an error. */
  lastFailed: boolean;
}

const PASS_AT = "habits.passAt";

interface EntryRow {
  id: string;
  agent_id: string;
  conversation_id: string;
  at: string;
  day: string;
  minute: number;
  weekday: number;
  text: string;
  goals: string;
  skills: string;
  failed: number;
  open: number;
  seen: number;
  group_id: string | null;
  habit_id: string | null;
}

interface HabitRow {
  id: string;
  agent_id: string;
  conversation_id: string;
  status: string;
  skill: string | null;
  approval_id: string | null;
  offered_at: string;
  schedule_asked: number;
  sample: string;
}

interface UseRow {
  skill: string;
  uses: number;
  last_at: string | null;
  last_failed: number;
}

function toEntry(r: EntryRow): Entry {
  return {
    id: r.id,
    agentId: r.agent_id,
    conversationId: r.conversation_id,
    at: r.at,
    day: r.day,
    minute: r.minute,
    weekday: r.weekday,
    text: r.text,
    goals: json<string[]>(r.goals, []),
    skills: json<string[]>(r.skills, []),
    failed: !!r.failed,
    open: !!r.open,
    seen: !!r.seen,
    ...(r.group_id ? { groupId: r.group_id } : {}),
    ...(r.habit_id ? { habitId: r.habit_id } : {}),
  };
}

function toHabit(r: HabitRow): Habit {
  return {
    id: r.id,
    agentId: r.agent_id,
    conversationId: r.conversation_id,
    status: r.status as HabitStatus,
    ...(r.skill ? { skill: r.skill } : {}),
    ...(r.approval_id ? { approvalId: r.approval_id } : {}),
    offeredAt: r.offered_at,
    scheduleAsked: !!r.schedule_asked,
    sample: json<string[]>(r.sample, []),
  };
}

function toUse(r: UseRow): SkillUse {
  return { skill: r.skill, uses: r.uses, ...(r.last_at ? { lastAt: r.last_at } : {}), lastFailed: !!r.last_failed };
}

const ENTRY_COLUMNS: Record<string, [column: string, write: (v: any) => string | number | null]> = {
  text: ["text", (v) => String(v)],
  goals: ["goals", (v) => JSON.stringify(v)],
  skills: ["skills", (v) => JSON.stringify(v)],
  failed: ["failed", (v) => (v ? 1 : 0)],
  open: ["open", (v) => (v ? 1 : 0)],
  seen: ["seen", (v) => (v ? 1 : 0)],
  groupId: ["group_id", (v) => v ?? null],
  habitId: ["habit_id", (v) => v ?? null],
};

const HABIT_COLUMNS: Record<string, [column: string, write: (v: any) => string | number | null]> = {
  status: ["status", (v) => String(v)],
  skill: ["skill", (v) => v ?? null],
  approvalId: ["approval_id", (v) => v ?? null],
  scheduleAsked: ["schedule_asked", (v) => (v ? 1 : 0)],
};

export class HabitStore {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  // ---------- the journal ----------

  addEntry(e: Omit<Entry, "goals" | "skills" | "failed" | "open" | "seen">): void {
    this.db
      .prepare(
        "insert into habit_entries(id, agent_id, conversation_id, at, day, minute, weekday, text, group_id, habit_id) values (?,?,?,?,?,?,?,?,?,?)",
      )
      .run(e.id, e.agentId, e.conversationId, e.at, e.day, e.minute, e.weekday, e.text, e.groupId ?? null, e.habitId ?? null);
  }

  updateEntry(id: string, patch: Partial<Pick<Entry, "text" | "goals" | "skills" | "failed" | "open" | "seen" | "groupId" | "habitId">>): void {
    this.update("habit_entries", ENTRY_COLUMNS, id, patch);
  }

  entry(id: string): Entry | undefined {
    const r = this.db.prepare("select * from habit_entries where id = ?").get(id) as EntryRow | undefined;
    return r && toEntry(r);
  }

  /** The conversation's entry whose turn is still running. */
  openEntry(conversationId: string): Entry | undefined {
    const r = this.db.prepare("select * from habit_entries where conversation_id = ? and open = 1 order by at desc, rowid desc limit 1").get(conversationId) as
      | EntryRow
      | undefined;
    return r && toEntry(r);
  }

  /** The conversation's newest entry, open or not. */
  lastEntry(conversationId: string): Entry | undefined {
    const r = this.db.prepare("select * from habit_entries where conversation_id = ? order by at desc, rowid desc limit 1").get(conversationId) as
      | EntryRow
      | undefined;
    return r && toEntry(r);
  }

  /** Every entry still open is closed as not done: its turn went with the hub that ran it. */
  closeOpen(): void {
    this.db.exec("update habit_entries set open = 0, failed = 1 where open = 1");
  }

  /** An agent's entries, oldest first. */
  entriesOf(agentId: string): Entry[] {
    return (this.db.prepare("select * from habit_entries where agent_id = ? order by at, rowid").all(agentId) as unknown as EntryRow[]).map(toEntry);
  }

  /** Every agent's entries with no group: the newest `limit`, oldest first. */
  ungrouped(limit: number): Entry[] {
    const rows = this.db.prepare("select * from habit_entries where group_id is null order by at desc, rowid desc limit ?").all(limit) as unknown as EntryRow[];
    return rows.reverse().map(toEntry);
  }

  /** A pass read the newest ungrouped entries: the older ones it had no room for are not read later either. */
  seenBefore(at: string): void {
    this.db.prepare("update habit_entries set seen = 1 where seen = 0 and open = 0 and at < ?").run(at);
  }

  /** Is there an entry no grouping pass has read? */
  hasUnseen(): boolean {
    return !!this.db.prepare("select 1 from habit_entries where seen = 0 and open = 0 limit 1").get();
  }

  // ---------- groups ----------

  addGroup(g: Group): void {
    this.db.prepare("insert into habit_groups(id, agent_id, label) values (?,?,?)").run(g.id, g.agentId, g.label);
  }

  groupsOf(agentId: string): Group[] {
    return (this.db.prepare("select id, agent_id, label from habit_groups where agent_id = ? order by rowid").all(agentId) as any[]).map(toGroup);
  }

  allGroups(): Group[] {
    return (this.db.prepare("select id, agent_id, label from habit_groups order by rowid").all() as any[]).map(toGroup);
  }

  // ---------- habits ----------

  addHabit(h: Habit): void {
    this.db
      .prepare("insert into habits(id, agent_id, conversation_id, status, skill, approval_id, offered_at, schedule_asked, sample) values (?,?,?,?,?,?,?,?,?)")
      .run(h.id, h.agentId, h.conversationId, h.status, h.skill ?? null, h.approvalId ?? null, h.offeredAt, h.scheduleAsked ? 1 : 0, JSON.stringify(h.sample));
  }

  habit(id: string): Habit | undefined {
    const r = this.db.prepare("select * from habits where id = ?").get(id) as HabitRow | undefined;
    return r && toHabit(r);
  }

  /** An agent's habits, oldest offer first. */
  habitsOf(agentId: string): Habit[] {
    return (this.db.prepare("select * from habits where agent_id = ? order by offered_at, rowid").all(agentId) as unknown as HabitRow[]).map(toHabit);
  }

  habitByApproval(approvalId: string): Habit | undefined {
    const r = this.db.prepare("select * from habits where approval_id = ? order by offered_at desc limit 1").get(approvalId) as HabitRow | undefined;
    return r && toHabit(r);
  }

  /** The saved habit a skill was made from. */
  habitBySkill(skill: string): Habit | undefined {
    const r = this.db.prepare("select * from habits where skill = ? order by offered_at desc limit 1").get(skill) as HabitRow | undefined;
    return r && toHabit(r);
  }

  /** An offer that came to nothing is taken back: its requests may be offered again. */
  dropHabit(id: string): void {
    tx(this.db, () => {
      this.db.prepare("update habit_entries set habit_id = null where habit_id = ?").run(id);
      this.db.prepare("delete from habits where id = ?").run(id);
    });
  }

  updateHabit(id: string, patch: Partial<Pick<Habit, "status" | "skill" | "approvalId" | "scheduleAsked">>): void {
    this.update("habits", HABIT_COLUMNS, id, patch);
  }

  // ---------- skill use ----------

  /** One more use of a skill through the hub. */
  used(skill: string, at: string, failed: boolean): void {
    this.db
      .prepare(
        "insert into skill_use(skill, uses, last_at, last_failed) values (?, 1, ?, ?) on conflict(skill) do update set uses = uses + 1, last_at = excluded.last_at, last_failed = excluded.last_failed",
      )
      .run(skill, at, failed ? 1 : 0);
  }

  use(skill: string): SkillUse | undefined {
    const r = this.db.prepare("select * from skill_use where skill = ?").get(skill) as UseRow | undefined;
    return r && toUse(r);
  }

  /** A skill is deleted: a new one of its name starts from nothing. */
  forgetUse(skill: string): void {
    this.db.prepare("delete from skill_use where skill = ?").run(skill);
  }

  /** A skill got a new name: its count and the habit it was made from follow it. */
  renameSkill(from: string, to: string): void {
    tx(this.db, () => {
      this.db.prepare("delete from skill_use where skill = ?").run(to);
      this.db.prepare("update skill_use set skill = ? where skill = ?").run(to, from);
      this.db.prepare("update habits set skill = ? where skill = ?").run(to, from);
    });
  }

  allUse(): Map<string, SkillUse> {
    const rows = this.db.prepare("select * from skill_use").all() as unknown as UseRow[];
    return new Map(rows.map((r) => [r.skill, toUse(r)]));
  }

  // ---------- upkeep ----------

  /** Drops entries older than `before` (ISO), then the groups left with no entry. Habits stay: a no holds for good. */
  purge(before: string): number {
    return tx(this.db, () => {
      const n = Number(this.db.prepare("delete from habit_entries where at < ?").run(before).changes);
      if (n) this.db.exec("delete from habit_groups where id not in (select group_id from habit_entries where group_id is not null)");
      return n;
    });
  }

  /** An agent is deleted: its entries, groups and habits go with it. */
  deleteAgent(agentId: string): void {
    tx(this.db, () => {
      for (const table of ["habit_entries", "habit_groups", "habits"]) this.db.prepare(`delete from ${table} where agent_id = ?`).run(agentId);
    });
  }

  /** When the last grouping pass ran (ISO). */
  passAt(): string | undefined {
    return (this.db.prepare("select value from meta where key = ?").get(PASS_AT) as { value: string } | undefined)?.value;
  }

  setPassAt(at: string): void {
    this.db.prepare("insert into meta(key, value) values (?, ?) on conflict(key) do update set value = excluded.value").run(PASS_AT, at);
  }

  private update(table: string, columns: typeof ENTRY_COLUMNS, id: string, patch: Record<string, unknown>): void {
    const sets: string[] = [];
    const values: Array<string | number | null> = [];
    for (const [key, value] of Object.entries(patch)) {
      const c = columns[key];
      if (!c || value === undefined) continue;
      sets.push(`${c[0]} = ?`);
      values.push(c[1](value));
    }
    if (sets.length) this.db.prepare(`update ${table} set ${sets.join(", ")} where id = ?`).run(...values, id);
  }
}

function toGroup(r: { id: string; agent_id: string; label: string }): Group {
  return { id: r.id, agentId: r.agent_id, label: r.label };
}
