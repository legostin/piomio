# Habits Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An agent offers to save a skill when the person asks it for the same job again, and offers a schedule when those requests come at the same time of day.

**Architecture:** A core module `packages/core/src/habits/` keeps a journal of the person's requests. It joins a turn through two existing hooks (`turn.context` for the journal and the hint, `tool.after` for errand goals and skill use) and one new call from the runner at the end of a turn. The agent judges likeness and names earlier entries in `hub_skill_save`; the hub counts. Once in 20 hours, after a request, one bare question to the quick model groups reworded requests; a group only feeds the hint.

**Tech Stack:** Node ≥ 24 running TypeScript directly, `node:sqlite`, vitest, the hub's `HookRegistry`, `EventBus`, `QuickModel` (`bare-ask.ts`); React for the Skills page.

**Spec:** `docs/superpowers/specs/2026-12-05-habit-skills-design.md`

## Global Constraints

- Work on a branch `claude/habit-skills` in a worktree (`npm ci` there first); main is protected, the change lands as one PR with green `typecheck`, `test`, `site`, `panel-layout`.
- Imports of local files carry the `.ts` extension; erasable syntax only (no enums, no parameter properties); `import type` for types.
- Text for the model (the hint, the grouping prompt, tool descriptions and results) is English and is not translated. Every string the person sees goes through a catalog, in `en` and `ru`; `packages/core/test/i18n.test.ts` checks parity.
- Nothing is saved without the person's tap: `hub_skill_save` stays in `NO_STANDING_YES`; `Decision` stays `"approve" | "deny"`.
- The journal holds the person's own words, errand goals and skill names: never tool results, never text from outside. Nothing from it goes to logs.
- The numbers, verbatim from the spec: three alike requests in all or two on different local days; 7 days between offers; journal kept 90 days; unused after 30 days; schedule when at least three entries fall inside one 60-minute window on at least three different days, time = their middle rounded to 5 minutes, "weekdays" when all are Monday to Friday, else "every day"; grouping at most once in 20 hours, only after a request.
- Tests write only under `tmpdir()`; unit tests of the module use `openDb(":memory:")`.
- Docs in `docs/guide/{en,ru}/` change in the same PR.

## Review Focus

1. A second message that joins a running turn (or two messages sent in a row) is one request, not two: one journal entry. (Task 4)
2. The person asks again within minutes because the first answer was wrong: that is one request for the count, not a repeat. Alike entries of one conversation less than 30 minutes apart count once. (Task 3)
3. A request at 00:30 local time belongs to that local day and that local minute, whatever UTC says; the person's timezone is the hub setting `timezone`. (Task 3)
4. "да", "ок", "спасибо" and an empty message with only a file are not requests: a text with no content stems makes no entry. (Task 4)
5. The person deleted the skill or took it from the agent after the habit was saved: the hint names no skill the agent does not have, and the habit is not offered again. (Task 5)

---

## File Structure

- `packages/shared/src/stems.ts` (new): word stems and overlap, moved from the memory plugin so core can use them.
- `packages/core/src/habits/rules.ts` (new): pure rules: local time, likeness, the count rule, the schedule rule. No database.
- `packages/core/src/habits/store.ts` (new): the four tables' reads and writes.
- `packages/core/src/habits/hint.ts` (new): the text added before a request.
- `packages/core/src/habits/grouping.ts` (new): the prompt for the quick model and the reading of its answer.
- `packages/core/src/habits/index.ts` (new): class `Habits`: the journal, the hint, the offer's checks, the pass, use counting. The only file the rest of core imports.
- Modified: `db.ts`, `cluster.ts`, `settings.ts`, `app.ts`, `runner.ts`, `prompt.ts`, `skills.ts`, `taught-skills.ts`, `tools/hub-tools.ts`, `server/api.ts`, `locales/{en,ru}.ts` in core; `plugins/memory/server/text.ts`; `packages/web/src/pages/Skills.tsx`, `packages/web/src/i18n/{en,ru}.ts`, `packages/web/src/demo/hub/routes.ts`; `docs/guide/{en,ru}/{agents,tasks,settings,spend}.md`.

---

### Task 1: Stems in shared

**Files:**
- Create: `packages/shared/src/stems.ts`
- Modify: `packages/shared/src/index.ts` (export it), `plugins/memory/server/text.ts`
- Test: `packages/shared/test/stems.test.ts`

**Interfaces:**
- Produces: `words(text): string[]`, `stem(word): string`, `stems(text, max = 64): string[]`, `overlap(a: string[], b: string[]): number` (Jaccard), `containment(a: string[], b: string[]): number`, exported from `@piomio/shared`.

- [ ] **Step 1: Write the failing test**

```ts
import { containment, overlap, stems } from "../src/stems.ts";
it("keeps what the memory plugin's helpers did", () => {
  expect(stems("пробки до дома")).toEqual(["пробк", "дом"]);
  expect(stems("сколько ехать домой")).toContain("дом");
  expect(stems("да")).toEqual([]);
  expect(stems("ок, спасибо")).toEqual([]);
  expect(containment(stems("пробки до дома"), stems("как там на дорогах домой"))).toBe(0.5);
  expect(overlap(["a", "b"], ["b", "c"])).toBeCloseTo(1 / 3);
});
```

- [ ] **Step 2: Run it** — `npx vitest run packages/shared/test/stems.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Move** `STOP`, `words`, `stem`, `NEGATIONS`, `stems`, `overlap`, `containment` from `plugins/memory/server/text.ts` to `stems.ts` unchanged (export `NEGATIONS` too: `negated` stays in the plugin and uses it). In `text.ts` replace them with `export { words, stem, stems, overlap, containment } from "@piomio/shared";`.
- [ ] **Step 4: Run** `npx vitest run packages/shared/test/stems.test.ts plugins/memory`. Expected: PASS, the memory plugin's tests unchanged.
- [ ] **Step 5: Commit** — `refactor: word stems move to shared`

---

### Task 2: Storage

**Files:**
- Modify: `packages/core/src/db.ts` (append one migration), `packages/core/src/cluster.ts` (`MAIN_TABLES`)
- Create: `packages/core/src/habits/store.ts`
- Modify: `packages/core/test/{group,team,task-routing,notifications}.test.ts` (their schema-rewind steps name the last migration: move them one on)
- Test: `packages/core/test/habits-store.test.ts`

**Interfaces:**
- Produces:

```ts
export interface Entry { id: string; agentId: string; conversationId: string; at: string; day: string; minute: number; weekday: number;
  text: string; goals: string[]; skills: string[]; failed: boolean; open: boolean; seen: boolean; groupId?: string; habitId?: string }
export interface Group { id: string; agentId: string; label: string }
export type HabitStatus = "offered" | "saved" | "refused";
export interface Habit { id: string; agentId: string; conversationId: string; status: HabitStatus; skill?: string; approvalId?: string;
  offeredAt: string; scheduleAsked: boolean; sample: string[] }
export interface SkillUse { skill: string; uses: number; lastAt?: string; lastFailed: boolean }

export class HabitStore {
  constructor(db: Db);
  addEntry(e: Omit<Entry, "goals" | "skills" | "failed" | "open" | "seen">): void;
  updateEntry(id: string, patch: Partial<Pick<Entry, "text" | "goals" | "skills" | "failed" | "open" | "seen" | "groupId" | "habitId">>): void;
  entry(id: string): Entry | undefined;
  openEntry(conversationId: string): Entry | undefined;      // the conversation's entry still open
  lastEntry(conversationId: string): Entry | undefined;      // its newest, open or not
  entriesOf(agentId: string): Entry[];                       // oldest first
  ungrouped(limit: number): Entry[];                         // every agent's entries with no group, newest `limit`, oldest first
  hasUnseen(): boolean;
  addGroup(g: Group): void; groupsOf(agentId: string): Group[]; allGroups(): Group[];
  addHabit(h: Habit): void; habit(id: string): Habit | undefined; habitsOf(agentId: string): Habit[];
  habitByApproval(approvalId: string): Habit | undefined; habitBySkill(skill: string): Habit | undefined;
  updateHabit(id: string, patch: Partial<Pick<Habit, "status" | "skill" | "approvalId" | "scheduleAsked">>): void;
  used(skill: string, at: string, failed: boolean): void;    // uses + 1
  use(skill: string): SkillUse | undefined; allUse(): Map<string, SkillUse>;
  purge(before: string): number;                             // entries older than `before`; then groups left with no entry
  deleteAgent(agentId: string): void;                        // its entries, groups and habits
  passAt(): string | undefined; setPassAt(at: string): void; // meta key "habits.passAt"
}
```

- [ ] **Step 1: Write the failing test** (`habits-store.test.ts`, on `openDb(":memory:")`): an entry added comes back from `entry`, `openEntry` and `entriesOf` with `goals: []`, `skills: []`, `failed: false`, `open: true`, `seen: false`; `updateEntry(id, { goals: ["g"], open: false })` is read back and `openEntry` is then undefined; `used("s", t, false)` twice gives `uses: 2`; `purge` removes an entry dated 91 days ago, keeps one dated 89 days ago, and removes a group whose only entries went; `purge` never removes a habit; `deleteAgent("a")` leaves agent "b"'s rows; `setPassAt` is read by `passAt`.
- [ ] **Step 2: Run it** — `npx vitest run packages/core/test/habits-store.test.ts`. Expected: FAIL.
- [ ] **Step 3: Add the migration** as the last item of `MIGRATIONS`, with a comment saying what it is and that it is replicated:

```sql
create table habit_entries(id text primary key, agent_id text not null, conversation_id text not null, at text not null,
  day text not null, minute integer not null, weekday integer not null, text text not null,
  goals text not null default '[]', skills text not null default '[]', failed integer not null default 0,
  open integer not null default 1, seen integer not null default 0, group_id text, habit_id text);
create index habit_entries_agent on habit_entries(agent_id, at);
create index habit_entries_conv on habit_entries(conversation_id, at);
create table habit_groups(id text primary key, agent_id text not null, label text not null);
create table habits(id text primary key, agent_id text not null, conversation_id text not null, status text not null,
  skill text, approval_id text, offered_at text not null, schedule_asked integer not null default 0, sample text not null default '[]');
create table skill_use(skill text primary key, uses integer not null default 0, last_at text, last_failed integer not null default 0);
```

- [ ] **Step 4: Add to `MAIN_TABLES`** in `cluster.ts`: `habit_entries`, `habit_groups`, `habits` (pk `["id"]` each) and `skill_use` (pk `["skill"]`), before `meta`.
- [ ] **Step 5: Implement `HabitStore`.** Ids come from the caller. `sample`, `goals`, `skills` are JSON columns read with `json()` from `db.ts`.
- [ ] **Step 6: Fix the four schema-rewind tests** so each still rewinds to the migration it means.
- [ ] **Step 7: Run** `npx vitest run packages/core/test/habits-store.test.ts packages/core/test/group.test.ts packages/core/test/team.test.ts packages/core/test/task-routing.test.ts packages/core/test/notifications.test.ts packages/core/test/cluster.test.ts`. Expected: PASS.
- [ ] **Step 8: Commit** — `feat: tables for the journal of requests, habits and skill use`

---

### Task 3: The rules

**Files:**
- Create: `packages/core/src/habits/rules.ts`
- Test: `packages/core/test/habits-rules.test.ts`

**Interfaces:**
- Consumes: `stems`, `containment`, `overlap` from `@piomio/shared`; `Entry` from Task 2.
- Produces:

```ts
export const KEEP_DAYS = 90, OFFER_GAP_DAYS = 7, UNUSED_DAYS = 30, PASS_GAP_HOURS = 20;
export const ENTRY_TEXT_MAX = 300, SAME_ASK_MINUTES = 30, ALIKE_MIN = 0.5, REFUSED_MIN = 0.5;
/** day "2026-12-05", minute of the day 0..1439, weekday 1 (Monday) .. 7, all in `timezone`. */
export function localParts(at: Date, timezone: string): { day: string; minute: number; weekday: number };
/** Loose likeness for the hint: containment of the request's stems and the entry's (its text and goals) ≥ ALIKE_MIN. */
export function alike(text: string, e: Pick<Entry, "text" | "goals">): boolean;
/** Strict likeness to a refused habit's sample: Jaccard overlap with any sample text ≥ REFUSED_MIN. */
export function sameAsSample(text: string, sample: string[]): boolean;
/** Entries of one conversation less than SAME_ASK_MINUTES after the last one kept count once (the earliest stays). */
export function distinctAsks<T extends Pick<Entry, "conversationId" | "at">>(entries: T[]): T[];
/** Three in all, or two on different local days, after distinctAsks. */
export function isRepeat(entries: Pick<Entry, "conversationId" | "at" | "day">[]): boolean;
export interface Proposal { time: string; days: "weekdays" | "daily"; cron: string }   // time "18:30"
export function scheduleProposal(entries: Pick<Entry, "day" | "minute" | "weekday">[]): Proposal | undefined;
```

- [ ] **Step 1: Write the failing tests**

```ts
it("reads local time in the person's timezone", () => {
  expect(localParts(new Date("2026-12-04T19:30:00Z"), "Asia/Almaty")).toEqual({ day: "2026-12-05", minute: 30, weekday: 6 });
});
it("is generous about likeness and leaves the judging to the agent", () => {
  const e = (text: string, goals: string[] = []) => ({ text, goals });
  expect(alike("как там на дорогах домой", e("пробки до дома"))).toBe(true);
  expect(alike("сколько ехать домой", e("пробки до дома"))).toBe(true);
  expect(alike("что с дорогой", e("пробки до дома", ["Check the road home: дорога, пробки"]))).toBe(true);
  expect(alike("напиши письмо Анне", e("пробки до дома"))).toBe(false);
});
it("counts a re-ask within minutes once", () => {
  const at = (iso: string, conversationId = "c") => ({ conversationId, at: iso, day: iso.slice(0, 10) });
  expect(isRepeat([at("2026-12-01T10:00:00Z"), at("2026-12-01T10:05:00Z"), at("2026-12-01T10:12:00Z")])).toBe(false);
  expect(isRepeat([at("2026-12-01T10:00:00Z"), at("2026-12-01T14:00:00Z")])).toBe(false);
  expect(isRepeat([at("2026-12-01T10:00:00Z"), at("2026-12-01T14:00:00Z"), at("2026-12-01T19:00:00Z")])).toBe(true);
  expect(isRepeat([at("2026-12-01T10:00:00Z"), at("2026-12-02T10:00:00Z")])).toBe(true);
});
it("proposes a schedule only for three days inside one hour", () => {
  const e = (day: string, minute: number, weekday: number) => ({ day, minute, weekday });
  expect(scheduleProposal([e("2026-12-01", 1100, 2), e("2026-12-02", 1115, 3), e("2026-12-03", 1124, 4)]))
    .toEqual({ time: "18:35", days: "weekdays", cron: "35 18 * * 1-5" });
  expect(scheduleProposal([e("2026-12-04", 540, 5), e("2026-12-05", 545, 6), e("2026-12-06", 550, 7)])?.days).toBe("daily");
  expect(scheduleProposal([e("2026-12-01", 1100, 2), e("2026-12-01", 1110, 2), e("2026-12-02", 1115, 3)])).toBeUndefined();
  expect(scheduleProposal([e("2026-12-01", 600, 2), e("2026-12-02", 700, 3), e("2026-12-03", 800, 4)])).toBeUndefined();
});
```

- [ ] **Step 2: Run** `npx vitest run packages/core/test/habits-rules.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `localParts` with `Intl.DateTimeFormat` (`en-CA`, `hourCycle: "h23"`, the timezone). `scheduleProposal`: the window is the 60 minutes starting at some entry's minute that holds the most entries (the earliest on a tie); it does not wrap past midnight; the time is the mean of the minutes in it rounded to 5; the cron is `M H * * 1-5` or `M H * * *`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** — `feat: the rules of a habit: likeness, the count, the schedule`

---

### Task 4: The journal

**Files:**
- Create: `packages/core/src/habits/index.ts`
- Modify: `packages/core/src/settings.ts` (`habits: boolean`, default `true`), `packages/core/src/tools/hub-tools.ts` (`AGENT_SETTABLE` += `"habits"`, its line in `settings_update`'s description, its check next to `channelMirror`'s), `packages/core/src/app.ts` (construct, register hooks, `deleteAgent`), `packages/core/src/runner.ts` (`RunnerDeps.habits`, calls)
- Test: `packages/core/test/habits-journal.test.ts`

**Interfaces:**
- Consumes: `HabitStore`, `localParts`, `ENTRY_TEXT_MAX`, `KEEP_DAYS`.
- Produces:

```ts
export interface HabitsDeps {
  db: Db;
  settings: () => { habits: boolean; timezone: string };
  /** The conversation's kind and agent; undefined when it is gone. */
  conversation: (id: string) => { kind: string; agentId: string } | undefined;
  /** The dialog a task was started from (Task.parentConversationId). */
  parentOf: (taskId: string) => string | undefined;
  /** The agent has this skill now (it exists and the agent holds it). */
  hasSkill: (agentId: string, skill: string) => boolean;
  quick?: QuickModel;
  now?: () => Date;
  newId?: (prefix: string) => string;   // newId from @piomio/shared by default; entries "hq_", groups "hg_", habits "hb_"
}
export class Habits {
  constructor(d: HabitsDeps);
  readonly store: HabitStore;
  /** turn.context: journals the person's request and returns the hint (Task 5), or undefined. */
  context(p: { agentId: string; conversationId: string; taskId?: string; background: boolean; text: string; fromUser: boolean }): { context: string } | undefined;
  /** tool.after: an errand's goal, a skill used. Never throws, returns nothing. */
  toolAfter(p: { tool: string; input: any; result: { isError?: boolean }; context: { agentId: string; conversationId: string; taskId?: string } }): void;
  /** A skill's script ran with no model (runner.ts, a task that starts with its script). */
  used(skill: string, failed: boolean): void;
  /** The runner, when a dialog's turn is over. */
  turnEnded(conversationId: string, failed: boolean): void;
  deleteAgent(agentId: string): void;
}
```

- [ ] **Step 1: Write the failing tests** (a `Habits` on `openDb(":memory:")`, `conversation` returning `{ kind: "main", agentId: "ada" }` for "c1" and `{ kind: "group", … }` for "g1", a fixed `now`, timezone "Asia/Almaty"):
  - `context({ agentId: "ada", conversationId: "c1", background: false, fromUser: true, text: "пробки до дома" })` makes one open entry with that text, `day`/`minute`/`weekday` local.
  - No entry for: `fromUser: false`; `background: true`; a `taskId`; the group conversation; the text "да"; the text ""; the setting `habits: false`.
  - A text of 1,000 characters is stored cut to 300.
  - A second `context` call for "c1" while its entry is open makes no new entry and appends the words to the open entry's text (space-joined, still cut to 300). After `turnEnded("c1", false)` the next call makes a second entry.
  - `toolAfter({ tool: "task_delegate", input: { goal: "Check the road home" }, result: {}, context: { agentId: "ada", conversationId: "c1" } })` adds the goal to the open entry; with no open entry it adds it to the conversation's last entry when that is under 10 minutes old, else does nothing.
  - `toolAfter` for `skill_load` with `input.name: "traffic-home"` counts a use and adds the name to the open entry's `skills`; for `skill_run` with `result.isError` the use has `lastFailed: true`; called from a task (`context.taskId: "t1"`, `parentOf("t1") === "c1"`) it marks c1's last entry. `skill_load` with `input.script: true` is not a use.
  - `turnEnded("c1", true)` closes the entry with `failed: true`; `turnEnded` for a conversation with no open entry does nothing; it also purges entries older than 90 days.
  - `deleteAgent("ada")` removes its entries.
- [ ] **Step 2: Run** `npx vitest run packages/core/test/habits-journal.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the class as far as these tests ask (`context` returns undefined for now). Every public method catches its own errors: a habit never breaks a turn.
- [ ] **Step 4: Wire it.** In `app.ts`, next to where the runner is built (the `quick:` line near 438): `this.habits = new Habits({...})` with `quick: quickModel({...})` built as the other quick models there are, `hasSkill` from `this.skills.get` and `this.skills.holders` (no holders row = the whole team has it); `this.hooks.register("turn.context", "habits", async (p) => this.habits.context(p as any))` and the same for `"tool.after"` → `toolAfter`; pass `habits: this.habits` in `RunnerDeps`; call `this.habits.deleteAgent(id)` in `Hub.deleteAgent` after `store.deleteAgentData`. In `runner.ts`: in `runTurn`, when `conv.kind === "main"` and the turn was not a task's, call `this.d.habits?.turnEnded(conv.id, failed)` in the `finally`, `failed` being a throw, `r.error` or `r.broken`; wherever a turn is interrupted at the person's stop (`a.stopped = true`, two places) call `this.d.habits?.turnEnded(conversationId, true)` first; at the script run of a task (`runSkillScript` near line 1306) call `this.d.habits?.used(skillName, !run.ok)` with the run's own success flag.
- [ ] **Step 5: Add one hub test** to the file, set up as `packages/core/test/errands.test.ts` is: `await hub.runner.userMessage(main, "пробки до дома")`, then `hub.habits.store.entriesOf("assistant")` has one entry, closed, not failed; after `hub.settings.update({ habits: false })` a second message adds none.
- [ ] **Step 6: Run** the file. Expected: PASS. Run `npm run typecheck`. Expected: clean.
- [ ] **Step 7: Commit** — `feat: the hub journals the person's requests to an agent`

---

### Task 5: The hint

**Files:**
- Create: `packages/core/src/habits/hint.ts`
- Modify: `packages/core/src/habits/index.ts` (`context` returns it)
- Test: `packages/core/test/habits-hint.test.ts`

**Interfaces:**
- Consumes: `alike`, `sameAsSample`, `isRepeat`, `OFFER_GAP_DAYS`; store reads.
- Produces:

```ts
export const HINT_MAX_ENTRIES = 6, HINT_MAX_GROUPS = 3, HINT_MAX_CHARS = 1500;
export interface HintInput { entries: Entry[]; groups: Array<{ label: string; entries: Entry[] }>; skill?: string; timezone: string }
export function hintText(i: HintInput): string;
// in Habits (index.ts), used by Task 6 too:
/** Earlier entries of this agent that may be the same job as `current`, by the generous look. */
candidates(current: Entry): { entries: Entry[]; groups: Array<{ label: string; entries: Entry[] }>; skill?: string; refused?: Habit };
```

What `candidates` does, in order:
1. Pool: this agent's other entries, not failed.
2. `refused`: a refused habit of this agent whose `sample` is `sameAsSample` to the current text, or that an entry of the current entry's group belongs to. When found: the current entry joins that habit (`habitId`), and the result is empty but for `refused`. A saved habit whose skill the agent no longer has is treated the same way.
3. `skill`: the skill of a saved habit that an alike pool entry belongs to, or a skill name in an alike pool entry's `skills`, when `hasSkill(agent, name)`.
4. `entries`: pool entries that are `alike` to the current text, plus the other entries of their groups; minus entries of a habit offered less than 7 days ago, of a refused habit, of a saved habit, and entries with `skills`. Newest `HINT_MAX_ENTRIES`.
5. `groups`: up to `HINT_MAX_GROUPS` of this agent's groups, newest entry first, whose free entries (as in 4) are `isRepeat` by themselves and that are not already in `entries`.

`context` returns a hint when `skill` is set, or `groups` is not empty, or `isRepeat([...entries, current])`.

The hint's text, exactly (lines for parts that are absent are left out; an entry line is `- <id> · <weekday, day month, HH:MM in the timezone> · «<text>»`):

```
[Habits] Earlier requests of the person to you that may be the same job as this one:
- hq_… · Wed, 2 Dec, 18:34 · «что по пробкам до дома»
Requests the hub grouped as one job, whatever this request's words are:
- "traffic on the way home": hq_… · Tue, 1 Dec, 18:20 · «как там на дорогах домой»; hq_… · …
If this request is the same job as some of them (the same thing wanted, the same givens), then in the turn that gives the person the result (also when an errand brings it back) add one line in their language offering to keep it as a skill, and call hub_skill_save with habit {entries: [the ids you mean]}. The hub counts them and refuses when it is not a repeat yet. If it is not the same job, say nothing about this. If the person says no in words, call hub_habit_dismiss.
```

With a skill, instead of the lists and the offer paragraph:

```
[Habits] You have the skill "<name>", made from requests like this one. If this is that job, do it with the skill through the hub: skill_load <name>, or skill_run <name> when it has a script.
```

- [ ] **Step 1: Write the failing tests** (entries made through `context` + `turnEnded` with a moving `now`):
  - First request "пробки до дома": `context` returns undefined.
  - The same day, three hours later, "как там на дорогах домой": undefined (two on one day). A third the same evening, "сколько ехать домой": the hint, listing the two earlier ids and the offer paragraph.
  - Second request on another day: the hint (two on different days).
  - Review Focus 2: three alike requests within 12 minutes in one conversation: undefined.
  - A failed earlier entry is not listed and does not count.
  - Entries of a habit offered 3 days ago are not listed; offered 8 days ago they are.
  - A refused habit with sample ["пробки до дома"]: "пробки до дома сейчас" returns undefined and the new entry has that habit's id.
  - A group "traffic home" of two entries on different days, and a request "что на Аль-Фараби" that is alike to neither: the hint with the group's line.
  - A saved habit with skill "traffic-home" and `hasSkill` true: the skill hint, and nothing about offering. Review Focus 5: with `hasSkill` false: undefined, and the entry joins the habit.
  - An entry found through its errand goal is listed with the person's words only: the goal's text is nowhere in the hint.
  - The hint never exceeds `HINT_MAX_CHARS`: with 40 alike entries of 300 characters it lists at most 6 and is cut at a line.
  - With `habits: false`: undefined.
- [ ] **Step 2: Run** `npx vitest run packages/core/test/habits-hint.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `hintText` and `candidates`; `context` journals first, then returns `{ context: hintText(…) }`.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** — `feat: before a repeated request the agent sees the earlier ones`

---

### Task 6: The offer

**Files:**
- Modify: `packages/core/src/taught-skills.ts` (`SkillSave.habit`, `parseSkillSave`, the frontmatter), `packages/core/src/skills.ts` (`Skill.origin`), `packages/core/src/tools/hub-tools.ts` (`skill_save`, new `habit_dismiss`), `packages/core/src/habits/index.ts`, `packages/core/src/prompt.ts`, `packages/core/src/app.ts` (bus listener), `packages/core/src/locales/{en,ru}.ts`
- Test: `packages/core/test/habits-offer.test.ts`

**Interfaces:**
- Consumes: `candidates`, `isRepeat`, store.
- Produces:

```ts
// taught-skills.ts
export interface SkillSave { /* … */ habit?: { entries: string[] } }       // up to 20 ids
// skills.ts — frontmatter `from: requests`, `habit: <id>`, `learned: <ISO date>`
export interface Skill { /* … */ origin?: { from: "requests"; at: string; habit: string } }
// Habits
/** Before the card: the named entries with the conversation's current request are a repeat the hub accepts. */
check(agentId: string, conversationId: string, entryIds: string[]): { ok: true; entries: Entry[] } | { ok: false; why: string };
/** The card is up: a habit "offered" over those entries (their habitId set), its sample their texts (up to 5). */
offered(agentId: string, conversationId: string, entries: Entry[], approvalId: string): Habit;
/** The habit with status "offered" that the named entries belong to (the save may run long after the card went up). */
offeredFor(agentId: string, entryIds: string[]): Habit | undefined;
saved(habitId: string, skill: string): void;
/** approval.resolved of a hub_skill_save card: denied → refused; expired → stays offered. */
resolved(a: { id: string; tool: string; status: string }): void;
/** A no in words: the conversation's offered habit becomes refused (its card's approval id is returned to expire); with none, `entries` and the current request become a refused habit. */
dismiss(agentId: string, conversationId: string, entryIds?: string[]): { habit?: Habit; approvalId?: string };
```

`check` refuses, with these reasons for the model:
- an id that is not an entry of this agent → `"Unknown entry <id>: name only ids from the [Habits] note."`
- an entry failed, has `skills`, or belongs to a saved habit → `"<id> was done with a skill already."`
- an entry belongs to a refused habit, or `candidates(current).refused` → `"The person said no to a skill for this before: do not offer it again."`
- an entry belongs to a habit offered less than 7 days ago → `"A skill for this was offered on <date>: wait for the person's answer."`
- `!isRepeat([...named, current])` → `"Not a repeat yet: the hub counts three requests in all or two on different days."`
- no entry in the conversation (`lastEntry`) → `"There is no request of the person here to save a skill from."`

- [ ] **Step 1: Write the failing unit tests** for `check` (each refusal above, and the two passing shapes: two earlier entries on one day plus the current; one earlier entry on another day plus the current), `offered` (entries carry the habit id, sample has their texts), `resolved` (`denied` → `refused`; `expired` → still `offered`; another tool's approval → nothing), `dismiss` (both forms), `saved`.
- [ ] **Step 2: Run** `npx vitest run packages/core/test/habits-offer.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** them in `Habits`.
- [ ] **Step 4: `hub_skill_save`.** Add to its schema `habit: { type: "object", properties: { entries: { type: "array", items: { type: "string" } } }, description: "For a skill made from the person's repeated requests: the ids of the earlier requests you consider the same job, from the [Habits] note" }`. Add to its description, after the first sentence: `"Also the way to keep a job the person asks for again and again (the [Habits] note before their request lists the earlier ones): pass `habit` with their ids; the hub checks that it is a repeat before the person is asked. When an errand or a teammate did the work, write the skill from that task's record; where the record does not show how, say what to produce and with which givens rather than inventing steps. "`. In the handler, after the existing pre-checks and before `hub.approvals.create`: when `skill.habit` and not `ctx.approved`, `const c = hub.habits.check(ctx.agentId, ctx.conversationId, skill.habit.entries)`; not ok → `text("Nothing was saved and nobody was asked: " + c.why, true)`. After `approvals.create`: `hub.habits.offered(ctx.agentId, ctx.conversationId, c.entries, approval.id)`. In `save()` (it also runs on the deferred path, with `ctx.approved`): when the input carries `habit`, `const h = hub.habits.offeredFor(ctx.agentId, skill.habit.entries)`; with one, pass its id to `saveTaughtSkill`, which then writes `from: "requests"`, `habit: <id>`, `learned: <now>` into the frontmatter, and call `hub.habits.saved(h.id, skill.name)` after the save. `skills.ts` reads those three keys into `Skill.origin`, only for skills of the user's own skills folder, as it does `taught`.
- [ ] **Step 5: `hub_habit_dismiss`.** `reg({ name: "habit_dismiss", effect: "local-write", description: "The person said no, in words, to keeping a repeated job as a skill: record it so it is never offered again. With a card waiting, the card is withdrawn. `entries`: the ids from the [Habits] note, when you had not called hub_skill_save yet.", inputSchema: obj({ entries: { type: "array", items: { type: "string" } } }) }, …)`: calls `dismiss`, expires the returned approval with `hub.approvals.expire(id)`, answers `"Recorded: this will not be offered again."`.
- [ ] **Step 6: The bus.** In `app.ts`: `this.bus.on("approval.resolved", (a) => a && this.habits.resolved(a))`.
- [ ] **Step 7: The prompt line** in `prompt.ts` (the code-mode block): replace `"(they ask for the same thing a second time, or say it is regular)"` with `"(a [Habits] note before their request says they asked before, or they say it is regular)"` and add after `hub_skill_save` with `script` the words `", with `habit` when the note listed earlier requests"`.
- [ ] **Step 8: Strings.** The card's summary for a skill from requests gets one more line under the existing one: key `skills.fromRequests`, en `"From your requests: you asked for this {count, plural, one {# time} other {# times}}"`, ru `"Из ваших просьб: вы просили об этом {count, plural, one {# раз} few {# раза} many {# раз} other {# раза}}"`; `skillSaveSummary` appends it when the input has `habit` (count = named entries + 1).
- [ ] **Step 9: Write the hub test** (set up as `errands.test.ts`): two requests "пробки до дома" on different days (move the journal's clock by inserting the first entry through `hub.habits.store.addEntry` dated yesterday), then `hub.runner.userMessage(main, 'CALL hub_skill_save {"name":"traffic-home","description":"Пробки до дома","instructions":"…","habit":{"entries":["<id>"]}}')`: a pending approval for `hub_skill_save` exists and a habit is `offered`; `hub.approvals.resolve(id, "approve", { via: "web" })` → the skill exists, its `origin.from` is `"requests"`, the habit is `saved`. A second scenario: `resolve(id, "deny", …)` → no skill, the habit is `refused`, and the same `CALL` again is answered with "said no" and creates no approval. A third: `habit` with one same-day entry → "Not a repeat yet", no approval. A fourth: a rule that would allow `hub_skill_save` and auto mode on still leave the card pending (it stays in `NO_STANDING_YES`).
- [ ] **Step 10: Run** `npx vitest run packages/core/test/habits-offer.test.ts packages/core/test/i18n.test.ts packages/core/test/skill-holders.test.ts` and `npm run typecheck`. Expected: PASS, clean.
- [ ] **Step 11: Commit** — `feat: an agent offers a skill for a repeated request; the hub counts`

---

### Task 7: The schedule

**Files:**
- Modify: `packages/core/src/habits/index.ts`, `packages/core/src/habits/hint.ts`, `packages/core/src/tools/hub-tools.ts`
- Test: `packages/core/test/habits-schedule.test.ts`

**Interfaces:**
- Consumes: `scheduleProposal`, `Proposal`.
- Produces:

```ts
/** The schedule to ask about for a saved habit, once: its entries and the entries done with its skill; marks it asked. */
proposalFor(habitId: string): Proposal | undefined;   // undefined when asked before, or the rule does not hold
```

The words the agent gets, exactly, appended to `hub_skill_save`'s "Saved the skill…" result and, later, as a last line of the skill hint:

```
The person asked for this around <time> on <weekdays|every day>: ask them once, with show_choices, whether to send it by itself at that time. On yes: trigger_create {name, kind: "schedule", cron: "<cron>", skill: "<name>", prompt: to do the skill and give the result here}. On no, leave it.
```

- [ ] **Step 1: Write the failing tests:** a saved habit whose three entries are at 18:20, 18:35, 18:44 on three weekdays → `proposalFor` returns `{ time: "18:35", days: "weekdays", cron: "35 18 * * 1-5" }` and, called again, undefined; entries on three days but hours apart → undefined, and still undefined-but-not-asked, so that after two more requests done with the skill at 08:00 and 08:10 on new days plus one at 08:05 the skill hint for the next alike request carries the schedule line once; the hub test of Task 6's first scenario with entries inside one hour on three days: the approved save's result text contains `cron: "` and `show_choices`, and the hub has made no trigger by itself (`trigger_list` is as before).
- [ ] **Step 2: Run** `npx vitest run packages/core/test/habits-schedule.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `saved()` is followed in `hub-tools.ts` by `proposalFor(habit.id)` and the line is appended to the result; `context` asks `proposalFor` when it is about to return the skill hint and appends the line. Nothing else creates a trigger: the agent does, with `trigger_create`, after the person's yes.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** — `feat: an agent asks to send a habit by itself when it comes at one time of day`

---

### Task 8: The grouping

**Files:**
- Create: `packages/core/src/habits/grouping.ts`
- Modify: `packages/core/src/habits/index.ts`
- Test: `packages/core/test/habits-grouping.test.ts`

**Interfaces:**
- Consumes: `QuickModel` (`ask(prompt, { system }) → { text }`), store, `PASS_GAP_HOURS`.
- Produces:

```ts
export const PASS_MAX_ENTRIES = 150, PASS_MAX_GROUPS = 40, LABEL_MAX = 60, ANSWER_MAX = 16 * 1024;
export const GROUPING_SYSTEM = "You group a person's requests to their assistants by the job asked for. You answer with one JSON object and nothing else.";
export function groupingPrompt(entries: Entry[], groups: Array<Group & { sample: string[] }>): string;
export interface Assignment { entryId: string; groupId?: string; newLabel?: string }
/** The model's answer, checked: unknown ids, groups of another agent, labels that are not one short line, and new groups of fewer than two entries are dropped. */
export function readAnswer(text: string, entries: Entry[], groups: Group[]): Assignment[];
// Habits
/** One pass if it is due: entries no pass has seen, the last pass more than 20 hours ago, the feature on, a quick model. */
pass(): Promise<"done" | "not-due" | "no-model" | "bad-answer">;
```

The prompt: a line per ungrouped entry `<id> | <agent id> | <weekday HH:MM> | <text>` (the person's words only, never goals), a line per group `<group id> | <agent id> | <label> | <up to 3 of its texts>`, and the instruction: put an entry into an existing group of the same agent, or into a new group with a label of a few English words when at least two listed entries of one agent ask for the same job (the same thing wanted with the same givens, whatever the words), or leave it out; requests that only share a topic are not one job. The answer: `{"entries":[{"id":"…","group":"<group id>"},{"id":"…","new":"<label>"}]}`.

- [ ] **Step 1: Write the failing tests** with a fake `quick` whose `ask` returns a set text and counts calls:
  - Three ungrouped entries of "ada" and the answer naming two of them with `"new":"traffic home"`: `pass()` is `"done"`, one group exists with that label, both entries carry its id, all three are `seen`, `passAt` is now.
  - A second `pass()` an hour later: `"not-due"`, `ask` not called. After 21 hours with no new entry: `"not-due"`. After 21 hours with a new entry: `ask` is called once.
  - `readAnswer` drops: an id that was not listed; `group` of another agent's group; a `new` label used by one entry only; a label of 200 characters or with a line break; entries of two agents under one `new` label (each agent's part is judged alone). Text around the JSON is tolerated; no JSON, or more than `ANSWER_MAX`, gives `[]`.
  - A non-JSON answer: `"bad-answer"`, no group, entries stay unseen, `passAt` is set (the next try is in 20 hours).
  - `ask` throws: `"no-model"`, `passAt` not set, nothing changed.
  - No `quick`, or `habits: false`: `"not-due"`.
  - The prompt holds no goal text and at most `PASS_MAX_ENTRIES` entry lines (the newest).
  - `turnEnded` starts a pass without waiting for it, and two `turnEnded` in a row start one pass, not two.
- [ ] **Step 2: Run** `npx vitest run packages/core/test/habits-grouping.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `turnEnded` calls `void this.pass()` after closing the entry; one pass at a time through a stored promise.
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** — `feat: after a request, at most once in 20 hours, the quick model groups reworded requests`

---

### Task 9: What the person sees

**Files:**
- Modify: `packages/core/src/habits/index.ts`, `packages/core/src/skills.ts` (`Skill.created?: string` from the frontmatter key `created` that `saveTaughtSkill` writes), `packages/core/src/tools/hub-tools.ts` (`skills_list`), `packages/core/src/server/api.ts` (`/api/skills`), `packages/web/src/pages/Skills.tsx`, `packages/web/src/i18n/{en,ru}.ts`, `packages/web/src/demo/hub/routes.ts`
- Test: `packages/core/test/habits-facts.test.ts`

**Interfaces:**
- Produces:

```ts
export interface SkillFacts { uses: number; lastUsedAt?: string; lastRunFailed: boolean; unused: boolean; fromRequests?: string }  // fromRequests: the ISO date it was learned
/** unused: it exists for 30 days or more and was not used in the last 30. */
facts(skill: { name: string; origin?: Skill["origin"]; created?: string }): SkillFacts;
```

- [ ] **Step 1: Write the failing tests:** `facts` for a skill never used and made today → `{ uses: 0, lastRunFailed: false, unused: false }`; made 40 days ago and never used → `unused: true`; used 31 days ago → `unused: true`; used yesterday → `false`; with `origin` → `fromRequests`. Hub test: `GET /api/skills` and `hub_skills_list` carry `uses`, `lastUsedAt`, `lastRunFailed`, `unused`, `fromRequests` for a saved skill.
- [ ] **Step 2: Run** `npx vitest run packages/core/test/habits-facts.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `facts`; spread it into each item of `/api/skills` and `skills_list` (add to that tool's description: `", how many times it was used and when last, whether it has gone unused for a month, and whether it was made from the person's repeated requests"`).
- [ ] **Step 4: The Skills page.** Under a skill's description, one muted line built from catalog strings, parts joined with " · " and left out when absent:
  - `skills.fromRequests`: en `"From your requests, {date}"`, ru `"Из ваших просьб, {date}"`
  - `skills.used`: en `"Used {count, plural, one {# time} other {# times}}, last {date}"`, ru `"Использован {count, plural, one {# раз} few {# раза} many {# раз} other {# раза}}, последний раз {date}"`
  - `skills.neverUsed`: en `"Not used yet"`, ru `"Ещё не использовался"`
  - `skills.lastRunStopped` (warning tone): en `"The last run stopped"`, ru `"Последний запуск остановился"`
  - `skills.unused` (a badge): en `"Unused for a month"`, ru `"Не используется месяц"`
  Give the demo hub's skills (`demo/hub/routes.ts`) these fields, one of them from requests.
- [ ] **Step 5: Run** the test file, `npm run typecheck`, `npm run build`. Expected: PASS, clean, built. Then open the Skills page in the preview (`preview_start`), check the line in both languages and take a screenshot for the PR.
- [ ] **Step 6: Commit** — `feat: the skills list shows where a skill came from and whether it is used`

---

### Task 10: Docs and the whole check

**Files:**
- Modify: `docs/guide/{en,ru}/agents.md`, `tasks.md`, `settings.md`, `spend.md`

- [ ] **Step 1: Write the docs** (follow `docs/guide/README.md`), the same content in both languages:
  - `agents.md`, in the part about skills: an agent offers to keep a job as a skill when you ask for it the third time, or the second on another day; nothing is saved without your tap; a no ends it for good; what the skills list shows; that an offer for a job you word differently each time may come an ask or two later.
  - `tasks.md`: after such a skill is saved the agent may ask whether to send it by itself, when you asked at the same time of day on three days; yes makes an ordinary schedule you can change or delete.
  - `settings.md`: the setting `habits` (on by default), turned off in a chat ("stop offering skills for what I repeat") or with `hub_settings_update`; what it stops: the journal, the offers, the grouping.
  - `spend.md`, where the quick model's questions are listed: the grouping of requests, at most once in 20 hours and only after a request of yours; it reads your own words only.
- [ ] **Step 2: Run everything:** `npm run typecheck && npm test && npm run build`. Expected: all green. Fix what is not.
- [ ] **Step 3: A live check on a throwaway hub** (as the memory note "Live check: throwaway hub + real browser" describes: a node script with a `Hub` on a temp data dir and a real signed-in brain): ask the assistant "что по пробкам до дома?" with the journal holding two alike requests of earlier days inside one hour; expect the answer with the offer line and a `hub_skill_save` card; approve it; expect the question about the schedule with buttons. Stop the hub and delete its data dir.
- [ ] **Step 4: Commit** — `docs: habits` — and open the PR (title "Habits: an agent offers a skill when a request repeats"), with the screenshot and what the live check showed.
