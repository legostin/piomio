// Habits (docs/superpowers/specs/2026-12-05-habit-skills-design.md): an agent offers to keep a job as a skill when the
// person asks it for the same job again. This is the hub's part: a journal of the person's own requests to an agent in
// their dialog (their words, the errands handed out for them, the skills used) and a count of each skill's use. The
// agent judges whether two requests are one job; the hub only collects and counts. It joins a turn through the hooks
// turn.context and tool.after and one call from the runner when a dialog's turn is over (app.ts, runner.ts).
//
// The journal holds the person's own words, errand goals the agent wrote and skill names: never tool results, never
// text from outside, and nothing of it is logged. What a turn calls here does not throw: a habit never breaks a turn.
import { newId as sharedNewId } from "@piomio/shared";
import type { QuickModel } from "../bare-ask.ts";
import type { Db } from "../db.ts";
import { tx } from "../db.ts";
import { answerList, GROUP_SAMPLE, GROUPING_SYSTEM, groupingPrompt, PASS_MAX_ENTRIES, PASS_MAX_GROUPS, readAnswer } from "./grouping.ts";
import { HINT_GROUP_ENTRIES, HINT_MAX_ENTRIES, HINT_MAX_GROUPS, hintText } from "./hint.ts";
import { alike, distinctAsks, ENTRY_TEXT_MAX, isRepeat, isRequest, KEEP_DAYS, localParts, OFFER_GAP_DAYS, PASS_GAP_HOURS, PASS_RETRY_MINUTES, sameAsSample, scheduleProposal, UNUSED_DAYS, type Proposal } from "./rules.ts";
import { HabitStore, type Entry, type Group, type Habit } from "./store.ts";

export { HabitStore } from "./store.ts";
export type { Entry, Group, Habit, HabitStatus, SkillUse } from "./store.ts";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** An errand handed out this long after a request's turn still belongs to that request. */
const GOAL_AFTER_MINUTES = 10;
/** An entry still open after this long was left by a turn that never ended (Habits.started closes the rest sooner). */
const STALE_OPEN_HOURS = 6;
/** How many earlier requests an offer may name, and how many of their words a habit keeps as its sample. */
const OFFER_MAX_ENTRIES = 20;
const SAMPLE_MAX = 5;
/** The name hub_skill_save's card is kept under (tools/hub-tools.ts HUB_TOOL_PREFIX + "skill_save"). */
const SAVE_TOOL = "hub_skill_save";
/** How many errand goals and skill names one entry keeps. */
const GOALS_MAX = 8;
const SKILLS_MAX = 8;
/** How long a grouping pass waits for the quick model. */
const PASS_TIMEOUT_MS = 2 * MINUTE_MS;
/** The journal's old entries are thrown away at most this often. */
const PURGE_EVERY_MS = HOUR_MS;

export interface HabitsDeps {
  db: Db;
  settings: () => { habits: boolean; timezone: string };
  /** The conversation's kind and agent; undefined when it is gone. */
  conversation: (id: string) => { kind: string; agentId: string } | undefined;
  /** A task's goal and the dialog it was started from (Task.parentConversationId). */
  taskOf: (taskId: string) => { parent?: string; goal: string } | undefined;
  /** The agent has this skill now (it exists and the agent holds it). */
  hasSkill: (agentId: string, skill: string) => boolean;
  quick?: QuickModel;
  now?: () => Date;
  /** Ids: entries "hq_", groups "hg_", habits "hb_". */
  newId?: (prefix: string) => string;
}

/** What the runner tells turn.context about one input of a turn. */
export interface TurnInput {
  agentId: string;
  conversationId: string;
  taskId?: string;
  background: boolean;
  fromUser: boolean;
  /** The person's own words in this input, without what the hub put around them; absent when there are none. */
  words?: string;
}

/** What the gateway tells tool.after. */
export interface ToolDone {
  tool: string;
  input: any;
  result: { isError?: boolean; _meta?: Record<string, unknown> };
  context: { agentId: string; conversationId: string; taskId?: string };
}

/** What the hub found for a request (Habits.candidates). */
export interface Candidates {
  /** Earlier requests that may be the same job and may still be offered as a skill, oldest first. */
  entries: Entry[];
  /** Groups that are a repeat by themselves, whatever this request's words are. */
  groups: Array<{ label: string; entries: Entry[] }>;
  /** A skill the agent has that may be for this job, and the saved habit it was made from, if it was. */
  skill?: string;
  skillHabit?: Habit;
  /**
   * The skill is for this very job: the request is in the words of the requests it was made from, or of one done with
   * it. Then nothing else is listed. Without it the skill's job only looks like this one, which may still be offered.
   */
  strict?: boolean;
  /** The habit this request belongs to that will not be offered: refused, or its skill is gone. */
  refused?: Habit;
}

/** What the person and the agents see of a skill in the skills list. */
export interface SkillFacts {
  /** How many times it was loaded or run through the hub. */
  uses: number;
  lastUsedAt?: string;
  /** Its last run through the hub stopped with an error. */
  lastRunFailed: boolean;
  /** It exists for 30 days or more and was not used in the last 30. */
  unused: boolean;
  /** When it was learned from the person's repeated requests (ISO). */
  fromRequests?: string;
}

const cut = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, ENTRY_TEXT_MAX);

export class Habits {
  readonly store: HabitStore;
  private readonly d: HabitsDeps;
  private readonly now: () => Date;
  private readonly newId: (prefix: string) => string;
  private purgedAt = 0;
  /** The hint given for an open entry: words that join its turn do not bring the same lines again. */
  private readonly hinted = new Map<string, string>();
  /** The schedule question given with an open entry's hint: the same again for the turn's next brain, taken back if the turn fails. */
  private readonly proposed = new Map<string, { habitId: string; proposal: Proposal }>();
  /** The grouping pass that is running: one at a time. */
  private passing: Promise<"done" | "not-due" | "no-model" | "bad-answer"> | undefined;
  /** When nobody could answer the grouping pass: the next try waits (not every request asks again). */
  private noModelAt: number | undefined;

  constructor(d: HabitsDeps) {
    this.d = d;
    this.store = new HabitStore(d.db);
    this.now = d.now ?? (() => new Date());
    this.newId = d.newId ?? sharedNewId;
  }

  /** turn.context: journals the person's request and returns the hint for it, when an offer could follow. */
  context(p: TurnInput): { context: string } | undefined {
    try {
      const j = this.journal(p);
      if (!j) return undefined;
      const hint = this.hint(j.entry);
      const before = this.hinted.get(j.entry.id);
      if (hint) this.hinted.set(j.entry.id, hint);
      // More words for a turn that has the hint already: nothing new to say.
      if (!hint || (j.joined && hint === before)) return undefined;
      return { context: hint };
    } catch {
      // The journal is a convenience: the turn goes on without it.
      return undefined;
    }
  }

  /**
   * Earlier entries of this agent that may be the same job as `current`, by the generous look (rules.ts alike). A
   * request in the words of a habit that was refused, or whose skill is gone, is filed under that habit and gets
   * nothing; so is one in the words of a habit offered lately. A request in the words of a skill's requests gets
   * the skill alone; one that only looks like them gets the skill and, with it, what may still be offered.
   */
  candidates(current: Entry): Candidates {
    const agentId = current.agentId;
    const none: Candidates = { entries: [], groups: [] };
    const habits = this.store.habitsOf(agentId);
    const byId = new Map(habits.map((h) => [h.id, h]));
    const all = this.store.entriesOf(agentId).filter((e) => e.id !== current.id);
    const live = (h: Habit) => h.status === "saved" && !!h.skill && this.d.hasSkill(agentId, h.skill);
    const closed = (h: Habit) => h.status === "refused" || (h.status === "saved" && !live(h));
    const lately = (h: Habit) => this.lately(h);

    const mine = this.inWordsOf(current, habits, all);
    if (mine && !live(mine)) {
      if (current.habitId !== mine.id) this.store.updateEntry(current.id, { habitId: mine.id });
      if (closed(mine)) return { ...none, refused: mine };
      if (lately(mine)) return none;
    }

    const pool = all.filter((e) => !e.failed);
    const near = pool.filter((e) => alike(current.text, e));
    const nearGroups = new Set(near.flatMap((e) => (e.groupId ? [e.groupId] : [])));
    const around = pool.filter((e) => near.includes(e) || (!!e.groupId && nearGroups.has(e.groupId)));

    // The skill of an earlier request: the one made from it, else one it was done with.
    const skillOf = (e: Entry): { skill: string; skillHabit?: Habit } | undefined => {
      const h = e.habitId ? byId.get(e.habitId) : undefined;
      if (h && live(h)) return { skill: h.skill!, skillHabit: h };
      const name = e.skills.find((s) => this.d.hasSkill(agentId, s));
      if (!name) return undefined;
      const made = habits.findLast((x) => x.skill === name && live(x));
      return { skill: name, ...(made ? { skillHabit: made } : {}) };
    };
    // A skill for this very job: nothing else to say.
    if (mine && live(mine)) return { ...none, skill: mine.skill, skillHabit: mine, strict: true };
    const same = pool.findLast((e) => sameAsSample(current.text, [e.text]) && !!skillOf(e));
    if (same) return { ...none, ...skillOf(same)!, strict: true };
    // A skill of a job that only looks like this one is named in case it is that job; this one may still be offered.
    const loose = around
      .toReversed()
      .map(skillOf)
      .find((s) => !!s);

    // What may still be offered: not done with a skill, not of a habit saved, refused or offered lately; and a group
    // is spoken of only when all of it may be (one refused request of a group speaks for the whole job).
    const free = (e: Entry) => {
      if (e.skills.length) return false;
      const h = e.habitId ? byId.get(e.habitId) : undefined;
      return !h || (h.status === "offered" && !lately(h));
    };
    const taken = new Set(pool.flatMap((e) => (e.groupId && !free(e) ? [e.groupId] : [])));
    const offerable = (e: Entry) => free(e) && !(e.groupId && taken.has(e.groupId));
    const entries = around.filter(offerable).slice(-HINT_MAX_ENTRIES);
    const listed = new Set(entries.map((e) => e.id));
    const groups = this.store
      .groupsOf(agentId)
      .map((g) => ({ id: g.id, label: g.label, entries: pool.filter((e) => e.groupId === g.id) }))
      .filter((g) => g.entries.length && !taken.has(g.id) && isRepeat(g.entries) && !g.entries.some((e) => listed.has(e.id)))
      .sort((a, b) => Date.parse(b.entries.at(-1)!.at) - Date.parse(a.entries.at(-1)!.at))
      .slice(0, HINT_MAX_GROUPS)
      .map((g) => ({ label: g.label, entries: g.entries.slice(-HINT_GROUP_ENTRIES) }));
    return { entries, groups, ...(loose ?? {}) };
  }

  /** The hint for an entry, when an offer could follow or a skill is there for it. */
  private hint(current: Entry): string | undefined {
    const timezone = this.d.settings().timezone;
    const c = this.candidates(current);
    if (c.refused) return undefined;
    // The requests found are listed only when, with this one, they are a repeat: an offer could follow.
    const entries = isRepeat([...c.entries, current]) ? c.entries : [];
    if (c.skill) {
      // The schedule question belongs to the skill's own job, not to one that only looks like it.
      const schedule = c.strict && c.skillHabit ? this.proposalWith(current.id, c.skillHabit.id) : undefined;
      return hintText({ current: current.id, entries, groups: c.groups, skill: c.skill, made: !!c.skillHabit, ...(schedule ? { schedule } : {}), timezone });
    }
    if (!entries.length && !c.groups.length) return undefined;
    return hintText({ current: current.id, entries, groups: c.groups, timezone });
  }

  /**
   * Before the card: the entries the agent named are a repeat the hub accepts. Only what it named counts (the request
   * being answered too, by its id from the note): the turn that runs may be about something else by now. The ids come
   * from a model: none is trusted beyond what is checked here. With the setting off there is no offer at all.
   */
  check(agentId: string, conversationId: string, entryIds: string[]): { ok: true; entries: Entry[] } | { ok: false; why: string } {
    try {
      const no = (why: string) => ({ ok: false as const, why });
      // Turned off after a note was shown: its ids are still in the agent's dialog, and no offer comes of them.
      if (!this.d.settings().habits) {
        return no("The person turned off skills for what they ask again: do not offer one. A skill they ask for themselves is saved without `habit`.");
      }
      const ids = [...new Set(Array.isArray(entryIds) ? entryIds.slice(0, OFFER_MAX_ENTRIES).map((id) => String(id)) : [])];
      if (!ids.length) return no("There is no request of the person here to save a skill from.");
      const entries: Entry[] = [];
      for (const id of ids) {
        const e = this.store.entry(id);
        if (!e || e.agentId !== agentId) return no(`Unknown entry ${id}: name only ids from the [Habits] note.`);
        entries.push(e);
      }
      entries.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      const habits = this.store.habitsOf(agentId);
      const byId = new Map(habits.map((h) => [h.id, h]));
      const all = this.store.entriesOf(agentId);
      for (const e of entries) {
        if (e.failed) return no(`${e.id} did not finish (it failed or was stopped): it does not count.`);
        if (e.skills.length) return no(`${e.id} was done with a skill already.`);
        const h = (e.habitId ? byId.get(e.habitId) : undefined) ?? this.inWordsOf(e, habits, all.filter((x) => x.id !== e.id));
        if (!h) continue;
        if (h.status === "refused") return no("The person said no to a skill for this before: do not offer it again.");
        if (h.status === "saved") return no(`${e.id} was done with a skill already.`);
        if (this.lately(h)) return no(`A skill for this was offered on ${this.dayOf(h.offeredAt)}: wait for the person's answer.`);
      }
      if (!isRepeat(entries)) {
        return no("Not a repeat yet: the hub counts three requests in all or two on different days, the one you are answering included (name its id too).");
      }
      return { ok: true, entries };
    } catch {
      return { ok: false, why: "The hub could not count the requests now." };
    }
  }

  /** How many requests an offer counts: asking again within minutes is one. */
  asked(entries: Entry[]): number {
    return distinctAsks(entries).length;
  }

  /** The card is up: a habit "offered" over those entries (their habitId set), its sample their words (the newest few). */
  offered(agentId: string, conversationId: string, entries: Entry[], approvalId?: string): Habit {
    const habit: Habit = {
      id: this.newId("hb_"),
      agentId,
      conversationId,
      status: "offered",
      ...(approvalId ? { approvalId } : {}),
      offeredAt: this.now().toISOString(),
      scheduleAsked: false,
      sample: [...new Set(entries.map((e) => e.text))].slice(-SAMPLE_MAX),
    };
    this.store.addHabit(habit);
    for (const e of entries) this.store.updateEntry(e.id, { habitId: habit.id });
    return habit;
  }

  /** The habit still "offered" that the named entries belong to (the save may run long after the card went up). */
  offeredFor(agentId: string, entryIds: string[]): Habit | undefined {
    try {
      for (const id of Array.isArray(entryIds) ? entryIds : []) {
        const e = this.store.entry(String(id));
        const h = e?.agentId === agentId && e.habitId ? this.store.habit(e.habitId) : undefined;
        if (h?.status === "offered" && h.agentId === agentId) return h;
      }
    } catch {
      // No habit: the skill is saved as any other.
    }
    return undefined;
  }

  /**
   * The person's yes came on a card the hub made no habit for (the gateway's own, for an agent whose every change
   * asks): the count is made now. A repeat becomes a habit as if it had been offered; anything else is a skill like
   * any other.
   */
  approved(agentId: string, conversationId: string, entryIds: string[]): Habit | undefined {
    try {
      const r = this.check(agentId, conversationId, entryIds);
      return r.ok ? this.offered(agentId, conversationId, r.entries) : undefined;
    } catch {
      return undefined;
    }
  }

  /** The person tapped yes and the skill is written. */
  saved(habitId: string, skill: string): void {
    try {
      this.store.updateHabit(habitId, { status: "saved", skill });
    } catch {
      // The skill is saved all the same.
    }
  }

  /**
   * The schedule to ask the person about for a saved habit, once: from the times of its requests and of the requests
   * done with its skill (rules.ts scheduleProposal). Giving it marks the question asked; while the rule does not hold
   * nothing is marked, and it may hold later.
   */
  proposalFor(habitId: string): Proposal | undefined {
    try {
      const h = this.store.habit(habitId);
      if (!h || h.status !== "saved" || !h.skill || h.scheduleAsked) return undefined;
      const skill = h.skill;
      const proposal = scheduleProposal(this.store.entriesOf(h.agentId).filter((e) => !e.failed && (e.habitId === h.id || e.skills.includes(skill))));
      if (proposal) this.store.updateHabit(h.id, { scheduleAsked: true });
      return proposal;
    } catch {
      return undefined;
    }
  }

  /** The schedule question for the hint of an open entry: what that entry's turn was given before, else a new one. */
  private proposalWith(entryId: string, habitId: string): Proposal | undefined {
    const given = this.proposed.get(entryId);
    if (given) return given.habitId === habitId ? given.proposal : undefined;
    const proposal = this.proposalFor(habitId);
    if (proposal) this.proposed.set(entryId, { habitId, proposal });
    return proposal;
  }

  /**
   * approval.resolved of a save card: a no ends the habit for good; a card that expired stays an offer made; a save
   * that failed after the yes takes the offer back, so the agent may try again. A no on a card the hub made no habit
   * for (the gateway's own) refuses the requests the call named.
   */
  resolved(a: { id: string; tool: string; status: string; agentId?: string; conversationId?: string; input?: unknown }): void {
    try {
      if (a.tool !== SAVE_TOOL) return;
      const h = this.store.habitByApproval(a.id);
      if (a.status === "failed") {
        if (h?.status === "offered") this.store.dropHabit(h.id);
      } else if (a.status === "denied") {
        if (h) {
          if (h.status === "offered") this.store.updateHabit(h.id, { status: "refused" });
          return;
        }
        const ids = (a.input as { habit?: { entries?: unknown } } | undefined)?.habit?.entries;
        if (a.agentId && a.conversationId && Array.isArray(ids)) this.dismiss(a.agentId, a.conversationId, ids);
      }
    } catch {
      // As above.
    }
  }

  /**
   * A no in words. The offer it answers becomes refused: the one the named entries belong to, else the dialog's
   * newest; its card's id comes back to be withdrawn. With no offer yet, the named entries become a refused habit, so
   * the job is not offered later either. The message that runs now is the no itself: its words are not the job's.
   */
  dismiss(agentId: string, conversationId: string, entryIds?: string[]): { habit?: Habit; approvalId?: string } {
    try {
      const named = (Array.isArray(entryIds) ? entryIds.slice(0, OFFER_MAX_ENTRIES) : [])
        .map((id) => this.store.entry(String(id)))
        .filter((e): e is Entry => !!e && e.agentId === agentId);
      const offers = this.store.habitsOf(agentId).filter((h) => h.status === "offered");
      const offer = offers.findLast((h) => named.some((e) => e.habitId === h.id)) ?? (named.length ? undefined : offers.findLast((h) => h.conversationId === conversationId));
      if (offer) {
        this.store.updateHabit(offer.id, { status: "refused" });
        return { habit: this.store.habit(offer.id), ...(offer.approvalId ? { approvalId: offer.approvalId } : {}) };
      }
      if (!named.length) return {};
      const entries = named
        .filter((e) => !e.habitId || this.store.habit(e.habitId)?.status === "offered")
        .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      if (!entries.length) return {};
      const habit: Habit = {
        id: this.newId("hb_"),
        agentId,
        conversationId,
        status: "refused",
        offeredAt: this.now().toISOString(),
        scheduleAsked: false,
        sample: [...new Set(entries.map((e) => e.text))].slice(-SAMPLE_MAX),
      };
      this.store.addHabit(habit);
      for (const e of entries) this.store.updateEntry(e.id, { habitId: habit.id });
      return { habit };
    } catch {
      return {};
    }
  }

  /** The habit a request is in the words of (strictly): its sample, and what the journal still holds of it. */
  private inWordsOf(e: Entry, habits: Habit[], others: Entry[]): Habit | undefined {
    return habits.findLast((h) => sameAsSample(e.text, [...h.sample, ...others.filter((x) => x.habitId === h.id).map((x) => x.text)]));
  }

  /** Offered less than seven days ago: not to be offered again yet. */
  private lately(h: Habit): boolean {
    return h.status === "offered" && this.now().getTime() - Date.parse(h.offeredAt) < OFFER_GAP_DAYS * DAY_MS;
  }

  /** "2 Dec", in the person's timezone. */
  private dayOf(at: string): string {
    const format = (timeZone: string) => new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short" }).format(new Date(at));
    try {
      return format(this.d.settings().timezone);
    } catch {
      return format("UTC");
    }
  }

  /** tool.after: an errand's goal, a skill used. */
  toolAfter(p: ToolDone): void {
    try {
      if (p.result?.isError && p.tool !== "skill_run") return;
      if (p.tool === "task_delegate") this.goal(p);
      else if (p.tool === "skill_load") {
        if (p.input?.script !== true) this.skillUsed(p, false);
      } else if (p.tool === "skill_run") {
        // Only a run that started is a use: a refusal before it (no script, not this agent's skill) is not.
        if (p.result?._meta?.ran === true) this.skillUsed(p, !!p.result.isError);
      }
    } catch {
      // As above.
    }
  }

  /** A skill's script ran with no model (a task that starts with its script). */
  used(skill: string, failed: boolean): void {
    try {
      if (skill) this.store.used(skill, this.now().toISOString(), failed);
    } catch {
      // As above.
    }
  }

  /**
   * The hub starts to lead: a turn that ran when the last one stopped is gone, so its request was not done, and the
   * next message there is a request of its own.
   */
  started(): void {
    try {
      this.store.closeOpen();
      // A schedule question given to such a turn never reached the person: it is not used up.
      for (const given of this.proposed.values()) this.store.updateHabit(given.habitId, { scheduleAsked: false });
      this.hinted.clear();
      this.proposed.clear();
    } catch {
      // As above.
    }
  }

  /** The runner, when a dialog's turn is over (or the person stopped it). */
  turnEnded(conversationId: string, failed: boolean): void {
    try {
      const open = this.store.openEntry(conversationId);
      if (open) {
        this.store.updateEntry(open.id, { open: false, failed });
        this.hinted.delete(open.id);
        // A turn that failed never put the schedule question to the person: it is not used up.
        const given = this.proposed.get(open.id);
        this.proposed.delete(open.id);
        if (given && failed) this.store.updateHabit(given.habitId, { scheduleAsked: false });
      }
      const t = this.now().getTime();
      if (t - this.purgedAt >= PURGE_EVERY_MS) {
        this.purgedAt = t;
        this.store.purge(new Date(t - KEEP_DAYS * DAY_MS).toISOString());
      }
    } catch {
      // As above.
    }
    // The computer is on and has just answered: the time for the grouping, if it is due. Nothing waits for it.
    void this.pass();
  }

  /**
   * One grouping pass if it is due: the feature on, a quick model, a finished request no pass has read, and the last
   * pass more than 20 hours ago. The quick model is asked which of the ungrouped requests are one job (grouping.ts);
   * what it names and the hub accepts gets a group. "no-model": nobody could answer, a request an hour later tries again.
   * "bad-answer": the answer was not the JSON asked for; nothing changes and the next try is in 20 hours.
   */
  pass(): Promise<"done" | "not-due" | "no-model" | "bad-answer"> {
    if (this.passing) return this.passing;
    const run = this.runPass()
      .catch(() => "not-due" as const)
      .finally(() => {
        if (this.passing === run) this.passing = undefined;
      });
    this.passing = run;
    return run;
  }

  private async runPass(): Promise<"done" | "not-due" | "no-model" | "bad-answer"> {
    const quick = this.d.quick;
    if (!quick || !this.d.settings().habits || !this.store.hasUnseen()) return "not-due";
    const last = this.store.passAt();
    if (last && this.now().getTime() - Date.parse(last) <= PASS_GAP_HOURS * HOUR_MS) return "not-due";
    if (this.noModelAt !== undefined && this.now().getTime() - this.noModelAt < PASS_RETRY_MINUTES * MINUTE_MS) return "not-due";
    const listed = this.store.ungrouped(PASS_MAX_ENTRIES).filter((e) => !e.open);
    if (!listed.length) return "not-due";
    const agents = [...new Set(listed.map((e) => e.agentId))];
    const groups = agents
      .flatMap((agentId) => {
        const entries = this.store.entriesOf(agentId);
        return this.store.groupsOf(agentId).map((g) => {
          const mine = entries.filter((e) => e.groupId === g.id);
          return { ...g, sample: mine.slice(-GROUP_SAMPLE).map((e) => e.text), newest: mine.at(-1)?.at ?? "" };
        });
      })
      .filter((g) => g.sample.length)
      .sort((a, b) => Date.parse(b.newest) - Date.parse(a.newest))
      .slice(0, PASS_MAX_GROUPS);

    let text: string;
    try {
      text = (await quick.ask(groupingPrompt(listed, groups), { system: GROUPING_SYSTEM, signal: AbortSignal.timeout(PASS_TIMEOUT_MS) })).text;
    } catch {
      this.noModelAt = this.now().getTime();
      return "no-model";
    }
    this.noModelAt = undefined;

    const at = this.now().toISOString();
    if (!answerList(text)) {
      this.store.setPassAt(at);
      return "bad-answer";
    }
    // The journal as it is now: a request that got a group or left while the model thought is not touched.
    const fresh = listed.map((e) => this.store.entry(e.id)).filter((e): e is Entry => !!e && !e.groupId);
    const known = new Set(this.store.allGroups().map((g) => g.id));
    const still: Group[] = groups.filter((g) => known.has(g.id)).map((g) => ({ id: g.id, agentId: g.agentId, label: g.label }));
    const assignments = readAnswer(text, fresh, still);
    const agentOf = new Map(fresh.map((e) => [e.id, e.agentId]));
    tx(this.d.db, () => {
      const made = new Map<string, string>();
      for (const a of assignments) {
        let groupId = a.groupId;
        if (!groupId && a.newLabel) {
          const agentId = agentOf.get(a.entryId)!;
          const key = `${agentId}\n${a.newLabel}`;
          groupId = made.get(key);
          if (!groupId) {
            groupId = this.newId("hg_");
            this.store.addGroup({ id: groupId, agentId, label: a.newLabel });
            made.set(key, groupId);
          }
        }
        if (groupId) this.store.updateEntry(a.entryId, { groupId });
      }
      for (const e of listed) this.store.updateEntry(e.id, { seen: true });
      // No room for the older ones: they are not asked about later either, or every request would start a pass.
      this.store.seenBefore(listed[0].at);
      this.store.setPassAt(at);
    });
    return "done";
  }

  /** The skills list's facts of a skill. Unused: not used for 30 days, or never and it is 30 days old (its age known). */
  facts(skill: { name: string; origin?: { from: "requests"; at: string; habit: string }; created?: string }): SkillFacts {
    const none: SkillFacts = { uses: 0, lastRunFailed: false, unused: false };
    try {
      const use = this.store.use(skill.name);
      const old = (at: string | undefined) => !!at && this.now().getTime() - Date.parse(at) >= UNUSED_DAYS * DAY_MS;
      const learned = skill.origin?.at && !Number.isNaN(Date.parse(skill.origin.at)) ? skill.origin.at : undefined;
      return {
        uses: use?.uses ?? 0,
        ...(use?.lastAt ? { lastUsedAt: use.lastAt } : {}),
        lastRunFailed: !!use?.lastFailed,
        unused: use?.lastAt ? old(use.lastAt) : old(skill.created),
        ...(learned ? { fromRequests: learned } : {}),
      };
    } catch {
      return none;
    }
  }

  /** A skill was deleted: a new one of its name starts from nothing. Its habit stays closed (it is not offered again). */
  skillGone(skill: string): void {
    try {
      this.store.forgetUse(skill);
    } catch {
      // As above.
    }
  }

  /** A skill was saved under a new name: its count and its habit follow it. */
  skillRenamed(from: string, to: string): void {
    try {
      if (from && to && from !== to) this.store.renameSkill(from, to);
    } catch {
      // As above.
    }
  }

  deleteAgent(agentId: string): void {
    try {
      this.store.deleteAgent(agentId);
    } catch {
      // As above.
    }
  }

  /**
   * The entry of this input: a new one, or the open one of the turn it joins (`joined`: with new words; the same words
   * again are the turn's start tried on another brain). Undefined when the input is not a request.
   */
  private journal(p: TurnInput): { entry: Entry; joined: boolean } | undefined {
    if (!p.fromUser || p.background || p.taskId || !this.d.settings().habits) return undefined;
    const conv = this.d.conversation(p.conversationId);
    if (conv?.kind !== "main") return undefined;
    const words = cut(p.words ?? "");
    const at = this.now();
    let open = this.store.openEntry(p.conversationId);
    if (open && at.getTime() - Date.parse(open.at) > STALE_OPEN_HOURS * HOUR_MS) {
      this.store.updateEntry(open.id, { open: false, failed: true });
      open = undefined;
    }
    // "да", "ок", "нет, спасибо", a file with no words: not a request.
    if (!isRequest(words)) return undefined;
    if (open) {
      // More words for the running turn: one request.
      if (open.text.includes(words)) return { entry: open, joined: false };
      this.store.updateEntry(open.id, { text: cut(`${open.text} ${words}`) });
      return { entry: this.store.entry(open.id)!, joined: true };
    }
    const id = this.newId("hq_");
    this.store.addEntry({ id, agentId: conv.agentId, conversationId: p.conversationId, at: at.toISOString(), ...localParts(at, this.d.settings().timezone), text: words });
    return { entry: this.store.entry(id)!, joined: false };
  }

  /** The dialog's entry a call made there belongs to: the open one, or the last one for a few minutes after its turn. */
  private entryIn(conversationId: string): Entry | undefined {
    const open = this.store.openEntry(conversationId);
    if (open) return open;
    const last = this.store.lastEntry(conversationId);
    return last && this.now().getTime() - Date.parse(last.at) < GOAL_AFTER_MINUTES * MINUTE_MS ? last : undefined;
  }

  private goal(p: ToolDone): void {
    // Only what the dialog's agent hands out for the request: an errand's own errands are its business.
    if (p.context.taskId || !this.d.settings().habits) return;
    const goal = typeof p.input?.goal === "string" ? cut(p.input.goal) : "";
    if (!goal) return;
    const e = this.entryIn(p.context.conversationId);
    if (!e || e.goals.includes(goal) || e.goals.length >= GOALS_MAX) return;
    this.store.updateEntry(e.id, { goals: [...e.goals, goal] });
  }

  private skillUsed(p: ToolDone, failed: boolean): void {
    const name = typeof p.input?.name === "string" ? p.input.name.trim() : "";
    if (!name) return;
    this.store.used(name, this.now().toISOString(), failed);
    if (!this.d.settings().habits) return;
    const e = p.context.taskId ? this.entryOfTask(p.context.taskId) : this.entryIn(p.context.conversationId);
    if (!e || e.skills.includes(name) || e.skills.length >= SKILLS_MAX) return;
    this.store.updateEntry(e.id, { skills: [...e.skills, name] });
  }

  /** The request a task was handed out for: the entry of its dialog that holds its goal (the newest such). */
  private entryOfTask(taskId: string): Entry | undefined {
    const task = this.d.taskOf(taskId);
    if (!task?.parent || this.d.conversation(task.parent)?.kind !== "main") return undefined;
    const goal = cut(task.goal);
    const agentId = this.d.conversation(task.parent)!.agentId;
    return this.store
      .entriesOf(agentId)
      .filter((e) => e.conversationId === task.parent && e.goals.includes(goal))
      .at(-1);
  }
}
