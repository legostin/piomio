// The grouping pass (habits/grouping.ts, Habits.pass): after a request, at most once in 20 hours, the quick model is
// asked which reworded requests are one job. Its answer is checked by the hub and only brings entries into the hint.
import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.ts";
import { ANSWER_MAX, GROUPING_SYSTEM, groupingPrompt, LABEL_MAX, PASS_MAX_ENTRIES, readAnswer } from "../src/habits/grouping.ts";
import { Habits, type Entry, type Group } from "../src/habits/index.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
// Tuesday 2026-12-01, 18:20 in Almaty (UTC+5).
const T0 = Date.UTC(2026, 11, 1, 13, 20);

function make(o: { answer?: string | (() => Promise<string>); quick?: boolean; habits?: boolean } = {}) {
  let now = T0;
  let n = 0;
  const on = { habits: o.habits ?? true };
  const asked: Array<{ prompt: string; system?: string }> = [];
  const reply = { answer: o.answer ?? '{"entries":[]}' };
  const quick = {
    ask: async (prompt: string, q?: { system?: string }) => {
      asked.push({ prompt, ...(q?.system ? { system: q.system } : {}) });
      const text = typeof reply.answer === "string" ? reply.answer : await reply.answer();
      return { text, ref: "fake" };
    },
  };
  const h = new Habits({
    db: openDb(":memory:"),
    settings: () => ({ habits: on.habits, timezone: "Asia/Almaty" }),
    conversation: (id) => (id.startsWith("c") ? { kind: "main", agentId: id === "c2" ? "bob" : "ada" } : undefined),
    taskOf: () => undefined,
    hasSkill: () => true,
    ...(o.quick === false ? {} : { quick }),
    now: () => new Date(now),
    newId: (prefix) => `${prefix}${++n}`,
  });
  const tick = (ms: number) => (now += ms);
  /** A finished request, put into the journal with no pass started (the store's own way in). */
  const entry = (text: string, p: { agentId?: string; conversationId?: string } = {}) => {
    const id = `hq_${++n}`;
    const at = new Date(now);
    h.store.addEntry({ id, agentId: p.agentId ?? "ada", conversationId: p.conversationId ?? "c1", at: at.toISOString(), day: at.toISOString().slice(0, 10), minute: 1100, weekday: 2, text });
    h.store.updateEntry(id, { open: false });
    now += MIN;
    return id;
  };
  return { h, on, asked, reply, tick, entry, at: () => now };
}

const e = (id: string, agentId = "ada", text = "пробки до дома"): Entry => ({
  id,
  agentId,
  conversationId: "c1",
  at: new Date(T0).toISOString(),
  day: "2026-12-01",
  minute: 1100,
  weekday: 2,
  text,
  goals: [],
  skills: [],
  failed: false,
  open: false,
  seen: false,
});
const answer = (entries: unknown[]) => JSON.stringify({ entries });

describe("the question to the quick model", () => {
  it("lists the person's words, never an errand's goal, and the groups made before", () => {
    const entries = [{ ...e("hq_1"), goals: ["open the map of Almaty and read the traffic"] }, e("hq_2", "bob", "сводка новостей")];
    const groups: Array<Group & { sample: string[] }> = [{ id: "hg_1", agentId: "ada", label: "traffic home", sample: ["как там дороги домой", "сколько ехать домой"] }];
    const prompt = groupingPrompt(entries, groups);
    expect(prompt).toContain("hq_1 | ada | Tue 18:20 | пробки до дома");
    expect(prompt).toContain("hq_2 | bob | Tue 18:20 | сводка новостей");
    expect(prompt).toContain("hg_1 | ada | traffic home | «как там дороги домой»; «сколько ехать домой»");
    expect(prompt).not.toContain("open the map");
    expect(prompt).toContain('{"entries":[{"id":"<request id>","group":"<group id>"},{"id":"<request id>","new":"<label>"}]}');
    expect(GROUPING_SYSTEM).toBe("You group a person's requests to their assistants by the job asked for. You answer with one JSON object and nothing else.");
  });

  it("keeps a request on one line whatever its words hold", () => {
    const prompt = groupingPrompt([e("hq_1", "ada", "пробки | до\nдома")], []);
    expect(prompt).toContain("hq_1 | ada | Tue 18:20 | пробки / до дома");
  });
});

describe("the answer, checked", () => {
  const entries = [e("hq_1"), e("hq_2"), e("hq_3"), e("hq_4", "bob"), e("hq_5", "bob")];
  const groups: Group[] = [
    { id: "hg_1", agentId: "ada", label: "traffic home" },
    { id: "hg_2", agentId: "bob", label: "day news" },
  ];

  it("takes an existing group of the same agent and a new label that two entries share", () => {
    expect(readAnswer(answer([{ id: "hq_1", group: "hg_1" }, { id: "hq_2", new: "rate of the tenge" }, { id: "hq_3", new: "rate of the tenge" }]), entries, groups)).toEqual([
      { entryId: "hq_1", groupId: "hg_1" },
      { entryId: "hq_2", newLabel: "rate of the tenge" },
      { entryId: "hq_3", newLabel: "rate of the tenge" },
    ]);
  });

  it("drops an id that was not listed, and takes an id once", () => {
    expect(readAnswer(answer([{ id: "hq_nope", group: "hg_1" }, { id: "hq_1", group: "hg_1" }, { id: "hq_1", group: "hg_1" }, { id: 7, group: "hg_1" }, null]), entries, groups)).toEqual([{ entryId: "hq_1", groupId: "hg_1" }]);
  });

  it("drops a group of another agent, and a group it does not know", () => {
    expect(readAnswer(answer([{ id: "hq_1", group: "hg_2" }, { id: "hq_2", group: "hg_nope" }]), entries, groups)).toEqual([]);
  });

  it("drops a new label that one entry only carries", () => {
    expect(readAnswer(answer([{ id: "hq_1", new: "traffic" }, { id: "hq_2", new: "weather" }]), entries, groups)).toEqual([]);
  });

  it("drops a label that is not one short line", () => {
    const long = "x".repeat(200);
    expect(readAnswer(answer([{ id: "hq_1", new: long }, { id: "hq_2", new: long }]), entries, groups)).toEqual([]);
    expect(readAnswer(answer([{ id: "hq_1", new: "traffic\nhome" }, { id: "hq_2", new: "traffic\nhome" }]), entries, groups)).toEqual([]);
    expect(readAnswer(answer([{ id: "hq_1", new: "  " }, { id: "hq_2", new: "  " }]), entries, groups)).toEqual([]);
    const most = "y".repeat(LABEL_MAX);
    expect(readAnswer(answer([{ id: "hq_1", new: most }, { id: "hq_2", new: most }]), entries, groups)).toHaveLength(2);
  });

  it("judges each agent's part of one new label alone", () => {
    expect(readAnswer(answer([{ id: "hq_1", new: "news" }, { id: "hq_4", new: "news" }, { id: "hq_5", new: "news" }]), entries, groups)).toEqual([
      { entryId: "hq_4", newLabel: "news" },
      { entryId: "hq_5", newLabel: "news" },
    ]);
  });

  it("reads the JSON out of the words around it", () => {
    const text = `Here is the grouping:\n\`\`\`json\n${answer([{ id: "hq_1", group: "hg_1" }])}\n\`\`\`\nDone.`;
    expect(readAnswer(text, entries, groups)).toEqual([{ entryId: "hq_1", groupId: "hg_1" }]);
  });

  it("gives nothing for no JSON, a JSON of another shape, or an answer too long", () => {
    expect(readAnswer("I could not group them.", entries, groups)).toEqual([]);
    expect(readAnswer('{"entries":"hq_1"}', entries, groups)).toEqual([]);
    expect(readAnswer("[1,2]", entries, groups)).toEqual([]);
    expect(readAnswer(answer([{ id: "hq_1", group: "hg_1" }]) + " ".repeat(ANSWER_MAX), entries, groups)).toEqual([]);
  });
});

describe("a pass", () => {
  it("groups what the model named, marks all it read, and notes its time", async () => {
    const m = make();
    const a = m.entry("пробки до дома");
    const b = m.entry("как там на дорогах домой");
    const c = m.entry("курс тенге");
    m.reply.answer = answer([{ id: a, new: "traffic home" }, { id: b, new: "traffic home" }]);
    expect(await m.h.pass()).toBe("done");
    expect(m.asked).toHaveLength(1);
    expect(m.asked[0].system).toBe(GROUPING_SYSTEM);
    const groups = m.h.store.groupsOf("ada");
    expect(groups).toMatchObject([{ agentId: "ada", label: "traffic home" }]);
    expect(m.h.store.entry(a)?.groupId).toBe(groups[0].id);
    expect(m.h.store.entry(b)?.groupId).toBe(groups[0].id);
    expect(m.h.store.entry(c)?.groupId).toBeUndefined();
    expect([a, b, c].map((id) => m.h.store.entry(id)?.seen)).toEqual([true, true, true]);
    expect(m.h.store.passAt()).toBe(new Date(m.at()).toISOString());
  });

  it("puts a new request into a group made before", async () => {
    const m = make();
    const a = m.entry("пробки до дома");
    const b = m.entry("как там на дорогах домой");
    m.reply.answer = answer([{ id: a, new: "traffic home" }, { id: b, new: "traffic home" }]);
    await m.h.pass();
    const group = m.h.store.groupsOf("ada")[0];
    m.tick(21 * HOUR);
    const c = m.entry("сколько ехать домой");
    m.reply.answer = answer([{ id: c, group: group.id }]);
    expect(await m.h.pass()).toBe("done");
    expect(m.asked[1].prompt).toContain(`${group.id} | ada | traffic home | «`);
    expect(m.asked[1].prompt).not.toContain(`${a} | ada`);
    expect(m.h.store.entry(c)?.groupId).toBe(group.id);
    expect(m.h.store.groupsOf("ada")).toHaveLength(1);
  });

  it("is not due inside 20 hours, nor without a request it has not read", async () => {
    const m = make();
    m.entry("пробки до дома");
    expect(await m.h.pass()).toBe("done");
    m.tick(HOUR);
    m.entry("курс тенге");
    expect(await m.h.pass()).toBe("not-due");
    expect(m.asked).toHaveLength(1);
    m.tick(21 * HOUR);
    expect(await m.h.pass()).toBe("done");
    expect(m.asked).toHaveLength(2);
    m.tick(21 * HOUR);
    expect(await m.h.pass()).toBe("not-due");
    expect(m.asked).toHaveLength(2);
    m.entry("погода завтра");
    expect(await m.h.pass()).toBe("done");
    expect(m.asked).toHaveLength(3);
  });

  it("changes nothing on an answer that is not JSON, and tries again only after 20 hours", async () => {
    const m = make({ answer: "Sorry, I cannot do that." });
    const a = m.entry("пробки до дома");
    m.entry("как там на дорогах домой");
    expect(await m.h.pass()).toBe("bad-answer");
    expect(m.h.store.allGroups()).toEqual([]);
    expect(m.h.store.entry(a)?.seen).toBe(false);
    expect(m.h.store.passAt()).toBe(new Date(m.at()).toISOString());
    m.tick(HOUR);
    expect(await m.h.pass()).toBe("not-due");
    m.tick(20 * HOUR);
    m.reply.answer = answer([]);
    expect(await m.h.pass()).toBe("done");
    expect(m.h.store.entry(a)?.seen).toBe(true);
  });

  it("is skipped when no model answers, and tried again an hour later at the earliest", async () => {
    const m = make({ answer: () => Promise.reject(new Error("no quick model is signed in")) });
    const a = m.entry("пробки до дома");
    expect(await m.h.pass()).toBe("no-model");
    expect(m.h.store.passAt()).toBeUndefined();
    expect(m.h.store.entry(a)?.seen).toBe(false);
    m.reply.answer = answer([]);
    m.tick(30 * MIN);
    expect(await m.h.pass()).toBe("not-due");
    expect(m.asked).toHaveLength(1);
    m.tick(31 * MIN);
    expect(await m.h.pass()).toBe("done");
    expect(m.h.store.entry(a)?.seen).toBe(true);
  });

  it("is not due with no quick model, or with habits off", async () => {
    const none = make({ quick: false });
    none.entry("пробки до дома");
    expect(await none.h.pass()).toBe("not-due");
    const off = make({ habits: false });
    off.entry("пробки до дома");
    expect(await off.h.pass()).toBe("not-due");
    expect(off.asked).toEqual([]);
  });

  it("asks about the newest requests only, and does not come back for the ones it left", async () => {
    const m = make();
    const ids = Array.from({ length: PASS_MAX_ENTRIES + 5 }, (_, i) => m.entry(`просьба номер ${i}`));
    expect(await m.h.pass()).toBe("done");
    const lines = m.asked[0].prompt.split("\n").filter((l) => /^hq_\d+ \| /.test(l));
    expect(lines).toHaveLength(PASS_MAX_ENTRIES);
    expect(lines.at(-1)).toContain(`${ids.at(-1)} | ada`);
    expect(m.asked[0].prompt).not.toContain(`${ids[0]} | ada`);
    m.tick(21 * HOUR);
    expect(await m.h.pass()).toBe("not-due");
  });

  it("leaves a request whose turn is still running for the next pass", async () => {
    const m = make();
    m.entry("пробки до дома");
    m.h.context({ agentId: "ada", conversationId: "c1", background: false, fromUser: true, words: "курс тенге к доллару" });
    const open = m.h.store.openEntry("c1")!;
    expect(await m.h.pass()).toBe("done");
    expect(m.asked[0].prompt).not.toContain(open.id);
    expect(m.h.store.entry(open.id)?.seen).toBe(false);
  });

  it("does not group a request that got its group or left the journal while the model thought", async () => {
    const m = make();
    const a = m.entry("пробки до дома");
    const b = m.entry("как там на дорогах домой");
    const c = m.entry("сколько ехать домой", { agentId: "bob", conversationId: "c2" });
    const d = m.entry("дорога домой долгая?", { agentId: "bob", conversationId: "c2" });
    m.reply.answer = async () => {
      m.h.deleteAgent("bob");
      m.h.store.addGroup({ id: "hg_mine", agentId: "ada", label: "by hand" });
      m.h.store.updateEntry(a, { groupId: "hg_mine" });
      return answer([{ id: a, new: "traffic home" }, { id: b, new: "traffic home" }, { id: c, new: "way home" }, { id: d, new: "way home" }]);
    };
    expect(await m.h.pass()).toBe("done");
    expect(m.h.store.entry(a)?.groupId).toBe("hg_mine");
    expect(m.h.store.entry(b)?.groupId).toBeUndefined();
    expect(m.h.store.allGroups().map((g) => g.id)).toEqual(["hg_mine"]);
  });

  it("starts after a request's turn without being waited for, one at a time", async () => {
    let release!: (text: string) => void;
    const m = make({ answer: () => new Promise<string>((r) => (release = r)) });
    const a = m.entry("пробки до дома");
    const b = m.entry("как там на дорогах домой");
    m.h.context({ agentId: "ada", conversationId: "c1", background: false, fromUser: true, words: "сколько ехать домой" });
    m.h.turnEnded("c1", false);
    m.h.turnEnded("c1", false);
    await Promise.resolve();
    expect(m.asked).toHaveLength(1);
    // The turn is over and the model is still thinking: nothing waits for it.
    expect(m.h.store.allGroups()).toEqual([]);
    const running = m.h.pass();
    release(answer([{ id: a, new: "traffic home" }, { id: b, new: "traffic home" }]));
    expect(await running).toBe("done");
    expect(m.asked).toHaveLength(1);
    expect(m.h.store.groupsOf("ada")).toHaveLength(1);
  });

  it("brings a group's requests into the hint of a request in other words", async () => {
    const m = make();
    const a = m.entry("пробки до дома");
    m.tick(24 * HOUR);
    const b = m.entry("как там на дорогах");
    m.reply.answer = answer([{ id: a, new: "traffic home" }, { id: b, new: "traffic home" }]);
    await m.h.pass();
    m.tick(24 * HOUR);
    const hint = m.h.context({ agentId: "ada", conversationId: "c1", background: false, fromUser: true, words: "долго ли ехать сегодня вечером" })?.context;
    expect(hint).toContain('- "traffic home": ');
    expect(hint).toContain(a);
    expect(hint).toContain(b);
  });
});
