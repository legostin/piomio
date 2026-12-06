// Habits storage (habits/store.ts; docs/superpowers/specs/2026-12-05-habit-skills-design.md): the journal of the
// person's requests, the groups the quick model made of them, the habits offered, and the count of each skill's use.
import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.ts";
import { HabitStore, type Entry } from "../src/habits/store.ts";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 5, 12);
const iso = (ms: number) => new Date(ms).toISOString();

function entry(id: string, o: Partial<Entry> = {}) {
  return {
    id,
    agentId: "a",
    conversationId: "c1",
    at: iso(NOW),
    day: "2026-12-05",
    minute: 1080,
    weekday: 6,
    text: "пробки до дома",
    ...o,
  };
}

function make() {
  const db = openDb(":memory:");
  return { db, s: new HabitStore(db) };
}

describe("the journal's entries", () => {
  it("reads back an added entry, open and bare", () => {
    const { s } = make();
    s.addEntry(entry("hq_1"));
    const want = { ...entry("hq_1"), goals: [], skills: [], failed: false, open: true, seen: false };
    expect(s.entry("hq_1")).toEqual(want);
    expect(s.openEntry("c1")).toEqual(want);
    expect(s.lastEntry("c1")).toEqual(want);
    expect(s.entriesOf("a")).toEqual([want]);
    expect(s.entry("hq_none")).toBeUndefined();
    expect(s.openEntry("c2")).toBeUndefined();
  });

  it("updates an entry, and a closed one is no longer the open one", () => {
    const { s } = make();
    s.addEntry(entry("hq_1"));
    s.updateEntry("hq_1", { goals: ["g"], open: false });
    expect(s.entry("hq_1")).toMatchObject({ goals: ["g"], open: false, skills: [], failed: false });
    expect(s.openEntry("c1")).toBeUndefined();
    expect(s.lastEntry("c1")?.id).toBe("hq_1");
    s.updateEntry("hq_1", { text: "t", skills: ["s"], failed: true, seen: true, groupId: "hg_1", habitId: "hb_1" });
    expect(s.entry("hq_1")).toMatchObject({ text: "t", skills: ["s"], failed: true, seen: true, groupId: "hg_1", habitId: "hb_1", goals: ["g"] });
  });

  it("lists an agent's entries oldest first, and the newest ungrouped of all agents", () => {
    const { s } = make();
    s.addEntry(entry("hq_2", { at: iso(NOW - DAY) }));
    s.addEntry(entry("hq_3", { at: iso(NOW) }));
    s.addEntry(entry("hq_1", { at: iso(NOW - 2 * DAY) }));
    s.addEntry(entry("hq_b", { agentId: "b", conversationId: "c2", at: iso(NOW - 3 * DAY) }));
    expect(s.entriesOf("a").map((e) => e.id)).toEqual(["hq_1", "hq_2", "hq_3"]);
    expect(s.lastEntry("c1")?.id).toBe("hq_3");
    s.updateEntry("hq_2", { groupId: "hg_1" });
    expect(s.ungrouped(10).map((e) => e.id)).toEqual(["hq_b", "hq_1", "hq_3"]);
    expect(s.ungrouped(2).map((e) => e.id)).toEqual(["hq_1", "hq_3"]);
    // A request whose turn is still running is not for a pass to read yet.
    expect(s.hasUnseen()).toBe(false);
    for (const id of ["hq_1", "hq_2", "hq_3", "hq_b"]) s.updateEntry(id, { open: false });
    expect(s.hasUnseen()).toBe(true);
    // The ones a pass had no room for: read or not, they are not asked about later.
    s.seenBefore(iso(NOW - DAY));
    expect(["hq_b", "hq_1", "hq_2", "hq_3"].map((id) => s.entry(id)!.seen)).toEqual([true, true, false, false]);
    for (const id of ["hq_2", "hq_3"]) s.updateEntry(id, { seen: true });
    expect(s.hasUnseen()).toBe(false);
  });
});

describe("groups, habits and skill use", () => {
  it("keeps groups by agent", () => {
    const { s } = make();
    s.addGroup({ id: "hg_1", agentId: "a", label: "traffic home" });
    s.addGroup({ id: "hg_2", agentId: "b", label: "news" });
    expect(s.groupsOf("a")).toEqual([{ id: "hg_1", agentId: "a", label: "traffic home" }]);
    expect(s.allGroups().map((g) => g.id).sort()).toEqual(["hg_1", "hg_2"]);
  });

  it("keeps a habit and finds it by its card and by its skill", () => {
    const { s } = make();
    const h = { id: "hb_1", agentId: "a", conversationId: "c1", status: "offered" as const, approvalId: "ap_1", offeredAt: iso(NOW), scheduleAsked: false, sample: ["пробки до дома"] };
    s.addHabit(h);
    expect(s.habit("hb_1")).toEqual(h);
    expect(s.habitsOf("a")).toEqual([h]);
    expect(s.habitByApproval("ap_1")).toEqual(h);
    expect(s.habitBySkill("traffic-home")).toBeUndefined();
    s.updateHabit("hb_1", { status: "saved", skill: "traffic-home", scheduleAsked: true });
    expect(s.habitBySkill("traffic-home")).toEqual({ ...h, status: "saved", skill: "traffic-home", scheduleAsked: true });
    expect(s.habit("hb_none")).toBeUndefined();
  });

  it("counts a skill's uses", () => {
    const { s } = make();
    expect(s.use("s")).toBeUndefined();
    s.used("s", iso(NOW - DAY), true);
    s.used("s", iso(NOW), false);
    expect(s.use("s")).toEqual({ skill: "s", uses: 2, lastAt: iso(NOW), lastFailed: false });
    s.used("t", iso(NOW), true);
    expect(s.allUse().get("t")).toEqual({ skill: "t", uses: 1, lastAt: iso(NOW), lastFailed: true });
    expect(s.allUse().size).toBe(2);
  });

  it("remembers when the last grouping pass ran", () => {
    const { s } = make();
    expect(s.passAt()).toBeUndefined();
    s.setPassAt(iso(NOW));
    s.setPassAt(iso(NOW + DAY));
    expect(s.passAt()).toBe(iso(NOW + DAY));
  });
});

describe("what is thrown away", () => {
  it("purges old entries and the groups left empty, never a habit", () => {
    const { s } = make();
    s.addGroup({ id: "hg_old", agentId: "a", label: "old" });
    s.addGroup({ id: "hg_live", agentId: "a", label: "live" });
    s.addEntry(entry("hq_old", { at: iso(NOW - 91 * DAY) }));
    s.addEntry(entry("hq_new", { at: iso(NOW - 89 * DAY) }));
    s.updateEntry("hq_old", { groupId: "hg_old", habitId: "hb_1" });
    s.updateEntry("hq_new", { groupId: "hg_live" });
    s.addHabit({ id: "hb_1", agentId: "a", conversationId: "c1", status: "refused", offeredAt: iso(NOW - 91 * DAY), scheduleAsked: false, sample: ["x"] });
    expect(s.purge(iso(NOW - 90 * DAY))).toBe(1);
    expect(s.entriesOf("a").map((e) => e.id)).toEqual(["hq_new"]);
    expect(s.groupsOf("a").map((g) => g.id)).toEqual(["hg_live"]);
    expect(s.habit("hb_1")?.status).toBe("refused");
    expect(s.purge(iso(NOW - 90 * DAY))).toBe(0);
  });

  it("deletes one agent's rows and leaves another's", () => {
    const { s } = make();
    for (const agentId of ["a", "b"]) {
      s.addEntry(entry(`hq_${agentId}`, { agentId, conversationId: `c_${agentId}` }));
      s.addGroup({ id: `hg_${agentId}`, agentId, label: "l" });
      s.addHabit({ id: `hb_${agentId}`, agentId, conversationId: `c_${agentId}`, status: "offered", offeredAt: iso(NOW), scheduleAsked: false, sample: [] });
    }
    s.deleteAgent("a");
    expect(s.entriesOf("a")).toEqual([]);
    expect(s.groupsOf("a")).toEqual([]);
    expect(s.habitsOf("a")).toEqual([]);
    expect(s.entriesOf("b")).toHaveLength(1);
    expect(s.groupsOf("b")).toHaveLength(1);
    expect(s.habitsOf("b")).toHaveLength(1);
  });
});
