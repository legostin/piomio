// The offer of a skill for a repeated request (habits/index.ts check/offered/saved/resolved/dismiss, hub_skill_save's
// `habit`, hub_habit_dismiss): the agent names the earlier requests, the hub counts them before the person is asked;
// nothing is saved without their tap; a no, on the card or in words, ends the habit for good.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "@piomio/testkit";
import type { Message } from "@piomio/shared";
import { openDb } from "../src/db.ts";
import { Habits, type HabitsDeps } from "../src/habits/index.ts";
import { Hub, loadConfig } from "../src/index.ts";
import { skillSaveSummary } from "../src/taught-skills.ts";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
// Tuesday 2026-12-01, 18:20 in Almaty (UTC+5).
const T0 = Date.UTC(2026, 11, 1, 13, 20);

function make(o: Partial<HabitsDeps> = {}) {
  let now = T0;
  let n = 0;
  const has = { skill: true };
  const h = new Habits({
    db: openDb(":memory:"),
    settings: () => ({ habits: true, timezone: "Asia/Almaty" }),
    conversation: (id) => (id.startsWith("c") ? { kind: "main", agentId: id === "c2" ? "bob" : "ada" } : undefined),
    taskOf: () => undefined,
    hasSkill: () => has.skill,
    now: () => new Date(now),
    newId: (prefix) => `${prefix}${++n}`,
    ...o,
  });
  const tick = (ms: number) => (now += ms);
  /** A request whose turn is over. */
  const said = (words: string, p: { failed?: boolean; conversationId?: string; agentId?: string } = {}) => {
    const id = asks(words, p);
    h.turnEnded(p.conversationId ?? "c1", !!p.failed);
    return id;
  };
  /** A request whose turn is still running. */
  const asks = (words: string, p: { conversationId?: string; agentId?: string } = {}) => {
    const conversationId = p.conversationId ?? "c1";
    h.context({ agentId: p.agentId ?? "ada", conversationId, background: false, fromUser: true, words });
    return h.store.lastEntry(conversationId)!.id;
  };
  const why = (r: ReturnType<Habits["check"]>) => (r.ok ? "ok" : r.why);
  return { h, has, tick, said, asks, why, at: () => now };
}

describe("the hub's count before the person is asked", () => {
  it("accepts two earlier requests of one day with the one being answered", () => {
    const { h, said, asks, tick, why } = make();
    const a = said("пробки до дома");
    tick(3 * HOUR);
    const b = said("как там на дорогах домой");
    tick(2 * HOUR);
    const c = asks("сколько ехать домой");
    const r = h.check("ada", "c1", [c, a, b]);
    expect(r.ok && r.entries.map((e) => e.id)).toEqual([a, b, c]);
    expect(why(h.check("ada", "c1", [a, b]))).toMatch(/^Not a repeat yet: /);
  });

  it("accepts one earlier request of another day with the one being answered", () => {
    const { h, said, asks, tick } = make();
    const a = said("пробки до дома");
    tick(DAY);
    const b = asks("пробки до дома");
    expect(h.check("ada", "c1", [a, b]).ok).toBe(true);
    expect(h.check("ada", "c1", [a, b, a, b]).ok).toBe(true);
  });

  it("counts only the requests the agent named: the running turn's request is not added by itself", () => {
    const { h, said, asks, tick, why } = make();
    const a = said("пробки до дома");
    tick(DAY);
    // The turn that runs now answers something else (an errand brought the traffic back meanwhile).
    asks("напиши письмо Анне");
    expect(why(h.check("ada", "c1", [a]))).toMatch(/^Not a repeat yet: /);
  });

  it("counts only what was named once the request's own turn is over (an errand brought the result)", () => {
    const { h, said, tick, why } = make();
    const a = said("пробки до дома");
    tick(DAY);
    const b = said("пробки до дома");
    tick(10 * MIN);
    said("напиши письмо Анне");
    expect(h.check("ada", "c1", [a, b]).ok).toBe(true);
    expect(why(h.check("ada", "c1", [a]))).toBe(
      "Not a repeat yet: the hub counts three requests in all or two on different days, the one you are answering included (name its id too).",
    );
  });

  it("refuses what is not a repeat yet", () => {
    const { h, said, asks, tick, why } = make();
    const a = said("пробки до дома");
    tick(3 * HOUR);
    const b = asks("как там на дорогах домой");
    expect(why(h.check("ada", "c1", [a, b]))).toMatch(/^Not a repeat yet: /);
  });

  it("does not take asking again within minutes for a repeat", () => {
    const { h, said, asks, tick, why } = make();
    const a = said("пробки до дома");
    tick(5 * MIN);
    const b = said("пробки до дома, а не до офиса");
    tick(5 * MIN);
    const c = asks("нет, пробки до дома!");
    expect(why(h.check("ada", "c1", [a, b, c]))).toMatch(/^Not a repeat yet: /);
  });

  it("refuses ids it does not know, and another agent's", () => {
    const { h, said, asks, tick, why } = make();
    const a = said("пробки до дома");
    const other = said("пробки до дома", { conversationId: "c2", agentId: "bob" });
    tick(DAY);
    asks("пробки до дома");
    expect(why(h.check("ada", "c1", [a, "hq_nope"]))).toBe("Unknown entry hq_nope: name only ids from the [Habits] note.");
    expect(why(h.check("ada", "c1", [a, other]))).toBe(`Unknown entry ${other}: name only ids from the [Habits] note.`);
    expect(why(h.check("ada", "c1", [a, 42 as unknown as string]))).toMatch(/^Unknown entry /);
  });

  it("refuses when there is no request to save a skill from", () => {
    const { h, why } = make();
    expect(why(h.check("ada", "c1", []))).toBe("There is no request of the person here to save a skill from.");
    expect(why(h.check("ada", "c1", undefined as unknown as string[]))).toBe("There is no request of the person here to save a skill from.");
  });

  it("refuses a request that failed or was stopped", () => {
    const { h, said, asks, tick, why } = make();
    const a = said("пробки до дома", { failed: true });
    tick(DAY);
    asks("пробки до дома");
    expect(why(h.check("ada", "c1", [a]))).toBe(`${a} did not finish (it failed or was stopped): it does not count.`);
  });

  it("refuses requests done with a skill, or of a habit saved before", () => {
    const { h, said, asks, tick, why } = make();
    const a = said("закажи воду как обычно");
    h.store.updateEntry(a, { skills: ["order-water"] });
    const b = said("сводка новостей за день");
    h.store.addHabit({ id: "hb_s", agentId: "ada", conversationId: "c1", status: "saved", skill: "news", offeredAt: new Date(T0).toISOString(), scheduleAsked: false, sample: [] });
    h.store.updateEntry(b, { habitId: "hb_s" });
    tick(DAY);
    asks("что-нибудь совсем другое");
    expect(why(h.check("ada", "c1", [a]))).toBe(`${a} was done with a skill already.`);
    expect(why(h.check("ada", "c1", [b]))).toBe(`${b} was done with a skill already.`);
  });

  it("refuses for good what the person said no to, also in the same words later", () => {
    const { h, said, asks, tick, why } = make();
    const a = said("пробки до дома");
    h.store.addHabit({ id: "hb_r", agentId: "ada", conversationId: "c1", status: "refused", offeredAt: new Date(T0).toISOString(), scheduleAsked: false, sample: ["пробки до дома"] });
    h.store.updateEntry(a, { habitId: "hb_r" });
    tick(30 * DAY);
    const b = said("пробки до дома");
    tick(DAY);
    asks("пробки до дома");
    const no = "The person said no to a skill for this before: do not offer it again.";
    expect(why(h.check("ada", "c1", [a]))).toBe(no);
    expect(why(h.check("ada", "c1", [b]))).toBe(no);
  });

  it("refuses a second offer inside seven days, and lets it through after", () => {
    const { h, said, asks, tick, why } = make();
    const a = said("пробки до дома");
    tick(DAY);
    const b = said("пробки до дома");
    const ok = h.check("ada", "c1", [a, b]);
    h.offered("ada", "c1", ok.ok ? ok.entries : [], "ap_1");
    tick(3 * DAY);
    asks("пробки до дома");
    expect(why(h.check("ada", "c1", [a, b]))).toBe("A skill for this was offered on 2 Dec: wait for the person's answer.");
    h.turnEnded("c1", false);
    tick(5 * DAY);
    asks("пробки до дома");
    expect(h.check("ada", "c1", [a, b]).ok).toBe(true);
  });

  it("refuses every offer while the person has them turned off (the ids are still in the agent's dialog), and counts again once they are back on", () => {
    const set = { habits: true };
    const { h, said, asks, tick, why } = make({ settings: () => ({ habits: set.habits, timezone: "Asia/Almaty" }) });
    const a = said("пробки до дома");
    tick(DAY);
    const b = asks("пробки до дома");
    set.habits = false;
    expect(why(h.check("ada", "c1", [a, b]))).toBe(
      "The person turned off skills for what they ask again: do not offer one. A skill they ask for themselves is saved without `habit`.",
    );
    // A yes on a card of the gateway's own makes no habit either: the skill is saved as any other.
    expect(h.approved("ada", "c1", [a, b])).toBeUndefined();
    expect(h.store.habitsOf("ada")).toEqual([]);
    set.habits = true;
    expect(h.check("ada", "c1", [a, b]).ok).toBe(true);
  });
});

describe("the offer and its answers", () => {
  const offer = (t: ReturnType<typeof make>) => {
    const a = t.said("пробки до дома");
    t.tick(DAY);
    const b = t.asks("что по пробкам до дома");
    const ok = t.h.check("ada", "c1", [a, b]);
    if (!ok.ok) throw new Error(ok.why);
    return { a, b, habit: t.h.offered("ada", "c1", ok.entries, "ap_1") };
  };

  it("makes a habit of the requests when the card goes up", () => {
    const t = make();
    const { a, b, habit } = offer(t);
    expect(habit).toEqual({
      id: "hb_3",
      agentId: "ada",
      conversationId: "c1",
      status: "offered",
      approvalId: "ap_1",
      offeredAt: new Date(t.at()).toISOString(),
      scheduleAsked: false,
      sample: ["пробки до дома", "что по пробкам до дома"],
    });
    expect([a, b].map((id) => t.h.store.entry(id)?.habitId)).toEqual(["hb_3", "hb_3"]);
    expect(t.h.offeredFor("ada", [a])?.id).toBe("hb_3");
    expect(t.h.offeredFor("ada", [b, "hq_nope"])?.id).toBe("hb_3");
    expect(t.h.offeredFor("bob", [a])).toBeUndefined();
    expect(t.h.offeredFor("ada", [])).toBeUndefined();
  });

  it("keeps at most five of the requests' words as the habit's sample", () => {
    const t = make();
    const ids = [1, 2, 3, 4, 5, 6, 7].map((i) => {
      t.tick(DAY);
      return t.said(`пробки до дома ${i}`);
    });
    const ok = t.h.check("ada", "c1", ids);
    const habit = t.h.offered("ada", "c1", ok.ok ? ok.entries : [], "ap_1");
    expect(habit.sample).toEqual([3, 4, 5, 6, 7].map((i) => `пробки до дома ${i}`));
  });

  it("is saved with the skill's name", () => {
    const t = make();
    const { habit } = offer(t);
    t.h.saved(habit.id, "traffic-home");
    expect(t.h.store.habit(habit.id)).toMatchObject({ status: "saved", skill: "traffic-home" });
    expect(t.h.offeredFor("ada", [habit.id])).toBeUndefined();
  });

  it("is refused for good by a no on the card", () => {
    const t = make();
    const { habit } = offer(t);
    t.h.resolved({ id: "ap_1", tool: "hub_skill_save", status: "denied" });
    expect(t.h.store.habit(habit.id)?.status).toBe("refused");
  });

  it("stays an offer made when the card expires unanswered", () => {
    const t = make();
    const { habit } = offer(t);
    t.h.resolved({ id: "ap_1", tool: "hub_skill_save", status: "expired" });
    expect(t.h.store.habit(habit.id)?.status).toBe("offered");
  });

  it("is not touched by another tool's card, an unknown card, or a no after it was saved", () => {
    const t = make();
    const { habit } = offer(t);
    t.h.resolved({ id: "ap_1", tool: "web_fetch", status: "denied" });
    t.h.resolved({ id: "ap_2", tool: "hub_skill_save", status: "denied" });
    expect(t.h.store.habit(habit.id)?.status).toBe("offered");
    t.h.saved(habit.id, "traffic-home");
    t.h.resolved({ id: "ap_1", tool: "hub_skill_save", status: "denied" });
    expect(t.h.store.habit(habit.id)?.status).toBe("saved");
  });

  it("is refused by a no in words while its card waits, and the card's id comes back to be withdrawn", () => {
    const t = make();
    const { habit } = offer(t);
    const r = t.h.dismiss("ada", "c1");
    expect(r.habit?.id).toBe(habit.id);
    expect(r.approvalId).toBe("ap_1");
    expect(t.h.store.habit(habit.id)?.status).toBe("refused");
  });

  it("records a no in words given before any card, over the requests named", () => {
    const t = make();
    const a = t.said("пробки до дома");
    t.tick(DAY);
    const b = t.said("что по пробкам до дома");
    // The no is a message of the person too: its words are not the job's.
    const no = t.asks("не хочу это сохранять как навык");
    const r = t.h.dismiss("ada", "c1", [a, b, "hq_nope"]);
    expect(r.approvalId).toBeUndefined();
    expect(r.habit).toMatchObject({ status: "refused", agentId: "ada", sample: ["пробки до дома", "что по пробкам до дома"] });
    expect([a, b, no].map((id) => t.h.store.entry(id)?.habitId)).toEqual([r.habit!.id, r.habit!.id, undefined]);
    t.h.turnEnded("c1", false);
    t.tick(DAY);
    const c = t.asks("пробки до дома");
    expect(t.why(t.h.check("ada", "c1", [a, b, c]))).toBe("The person said no to a skill for this before: do not offer it again.");
  });

  it("is dropped when the save failed after the yes: the agent may offer it again", () => {
    const t = make();
    const { a, b, habit } = offer(t);
    t.h.resolved({ id: "ap_1", tool: "hub_skill_save", status: "failed" });
    expect(t.h.store.habit(habit.id)).toBeUndefined();
    expect([a, b].map((id) => t.h.store.entry(id)?.habitId)).toEqual([undefined, undefined]);
    expect(t.h.check("ada", "c1", [a, b]).ok).toBe(true);
  });

  it("is refused by a no on a card the hub made no habit for (an agent whose every change asks)", () => {
    const t = make();
    const a = t.said("пробки до дома");
    t.tick(DAY);
    const b = t.asks("что по пробкам до дома");
    t.h.resolved({ id: "ap_9", tool: "hub_skill_save", status: "denied", agentId: "ada", conversationId: "c1", input: { name: "traffic-home", habit: { entries: [a, b] } } });
    expect(t.h.store.habitsOf("ada")).toMatchObject([{ status: "refused", conversationId: "c1", sample: ["пробки до дома", "что по пробкам до дома"] }]);
    expect(t.why(t.h.check("ada", "c1", [a, b]))).toBe("The person said no to a skill for this before: do not offer it again.");
  });

  it("is not made by a no on the card of a skill that names no requests, or of another agent's requests", () => {
    const t = make();
    const a = t.said("пробки до дома");
    t.h.resolved({ id: "ap_9", tool: "hub_skill_save", status: "denied", agentId: "ada", conversationId: "c1", input: { name: "traffic-home" } });
    t.h.resolved({ id: "ap_8", tool: "hub_skill_save", status: "denied", agentId: "bob", conversationId: "c2", input: { name: "traffic-home", habit: { entries: [a] } } });
    t.h.resolved({ id: "ap_7", tool: "hub_skill_save", status: "denied", input: { habit: { entries: "no" } } });
    expect(t.h.store.habitsOf("ada")).toEqual([]);
    expect(t.h.store.habitsOf("bob")).toEqual([]);
  });

  it("is made and saved at once when the yes came on a card the hub made no habit for", () => {
    const t = make();
    const a = t.said("пробки до дома");
    t.tick(DAY);
    const b = t.asks("что по пробкам до дома");
    const habit = t.h.approved("ada", "c1", [a, b]);
    expect(habit).toMatchObject({ status: "offered", agentId: "ada", sample: ["пробки до дома", "что по пробкам до дома"] });
    expect(habit?.approvalId).toBeUndefined();
    expect(t.h.offeredFor("ada", [a])?.id).toBe(habit!.id);
    // Not a repeat: the skill is saved as any other, no habit.
    const c = t.said("сводка новостей за день");
    expect(t.h.approved("ada", "c1", [c])).toBeUndefined();
  });

  it("records nothing for a no about nothing", () => {
    const t = make();
    expect(t.h.dismiss("ada", "c1")).toEqual({});
    expect(t.h.dismiss("ada", "c1", ["hq_nope"])).toEqual({});
    expect(t.h.store.habitsOf("ada")).toEqual([]);
  });

  it("refuses the habit of the requests named when the dialog has more than one offer", () => {
    const t = make();
    const first = offer(t);
    t.h.turnEnded("c1", false);
    const n1 = t.said("сводка новостей за день");
    t.tick(DAY);
    const n2 = t.asks("сводка новостей за день");
    const ok = t.h.check("ada", "c1", [n1, n2]);
    const news = t.h.offered("ada", "c1", ok.ok ? ok.entries : [], "ap_2");
    expect(t.h.dismiss("ada", "c1", [first.a]).habit?.id).toBe(first.habit.id);
    expect(t.h.store.habit(news.id)?.status).toBe("offered");
    expect(t.h.dismiss("ada", "c1").habit?.id).toBe(news.id);
    expect(n2).toBeTruthy();
  });
});

describe("the card's words", () => {
  const skill = { name: "traffic-home", description: "Пробки до дома", allow: [] };

  it("says a skill comes from the person's requests, and how many", () => {
    expect(skillSaveSummary(skill, "en", undefined, 3)).toBe("Save the skill «traffic-home»: Пробки до дома · From your requests: you asked for this 3 times");
    expect(skillSaveSummary(skill, "ru", undefined, 3)).toBe("Сохранить навык «traffic-home»: Пробки до дома · Из ваших просьб: вы просили об этом 3 раза");
    expect(skillSaveSummary(skill, "ru", undefined, 5)).toContain("5 раз");
    expect(skillSaveSummary(skill, "en")).toBe("Save the skill «traffic-home»: Пробки до дома");
  });
});

describe("in a hub", () => {
  let hub: Hub;
  let main: string;
  const fixtures = join(import.meta.dirname, "fixtures");
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const textOf = (m: Message) => m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");
  async function until<T>(fn: () => T | undefined | false, what: string, timeoutMs = 15_000): Promise<T> {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
      const v = fn();
      if (v) return v as T;
      await sleep(50);
    }
    throw new Error(`timed out waiting for ${what}`);
  }

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "piomio-habits-offer-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    await until(() => hub.brains.has("fake@local"), "the fake brain to register");
    main = hub.store.agentConversation("assistant").id;
    // Cards are answered by hand here: the tool's own wait is short, the card stays.
    hub.settings.update({ approvalInlineWaitSec: 1 });
  });

  afterAll(async () => {
    await hub?.stop();
  });

  let seq = 0;
  /** A finished request of an earlier day, as if the person had asked then. */
  const earlier = (text: string, daysAgo: number) => {
    const at = new Date(Date.now() - daysAgo * DAY);
    const id = `hq_e${++seq}`;
    hub.habits.store.addEntry({ id, agentId: "assistant", conversationId: main, at: at.toISOString(), day: at.toISOString().slice(0, 10), minute: 600, weekday: 1, text });
    hub.habits.store.updateEntry(id, { open: false });
    return id;
  };
  const pending = () => hub.approvals.list(["pending"]).filter((a) => a.tool === "hub_skill_save");
  const idle = () => until(() => !hub.runner.isRunning(main) && hub.habits.store.entriesOf("assistant").every((e) => !e.open), "the turn to end");
  const lastReply = () => textOf(hub.store.listMessages(main).findLast((m) => m.role === "assistant")!);
  // The fake brain's command is the person's request here, so each one has words of its own: two commands alike
  // would be one habit to the hub, as two alike requests are. The command cannot know the id of its own request, so
  // it names two earlier ones of different days: the hub counts what is named.
  const save = (name: string, entries: string[], about: string) =>
    `${about}\nCALL hub_skill_save ${JSON.stringify({ name, description: about, instructions: `Steps for ${name}: ${about}.`, habit: { entries } })}`;

  it("puts the earlier requests before a repeated one", async () => {
    const id = earlier("курс тенге к доллару", 1);
    await hub.runner.userMessage(main, "WHOLE? курс тенге к доллару");
    await idle();
    expect(lastReply()).toContain("[Habits] Earlier requests of the person to you that may be the same job as this one");
    expect(lastReply()).toContain(id);
  });

  it("asks the person on a card, saves on their yes, and marks where the skill came from", async () => {
    const ids = [earlier("пробки до дома", 2), earlier("пробки до дома", 1)];
    await hub.runner.userMessage(main, save("traffic-home", ids, "пробки до дома по карте города"));
    const card = await until(() => pending()[0], "the card");
    expect(card.summary).toContain("traffic-home");
    expect(card.summary).toContain("From your requests: you asked for this 2 times");
    const habit = hub.habits.store.habitByApproval(card.id)!;
    expect(habit).toMatchObject({ status: "offered", agentId: "assistant", conversationId: main });
    expect(hub.skills.get("traffic-home")).toBeUndefined();
    await idle();
    hub.approvals.resolve(card.id, "approve", { via: "web" });
    await until(() => hub.skills.get("traffic-home"), "the skill");
    expect(hub.skills.get("traffic-home")?.origin).toMatchObject({ from: "requests", habit: habit.id });
    expect(Date.parse(hub.skills.get("traffic-home")!.origin!.at)).toBeGreaterThan(Date.now() - MIN);
    await until(() => hub.habits.store.habit(habit.id)?.status === "saved", "the habit to be saved");
    expect(hub.habits.store.habit(habit.id)?.skill).toBe("traffic-home");
    expect(hub.skills.holders!.get("traffic-home")).toEqual(["assistant"]);
    await idle();
  });

  it("points the next alike request at the skill", async () => {
    await hub.runner.userMessage(main, "WHOLE? пробки до дома");
    // The agent's word after the yes above may still be on its way: this request then waits its turn behind it.
    await until(() => lastReply().includes('[Habits] You have the skill "traffic-home", made from requests like this one.'), "the note about the skill");
    await idle();
  });

  it("saves nothing on a no, and never asks about that habit again", async () => {
    const ids = [earlier("сводка новостей за день", 2), earlier("сводка новостей за день", 1)];
    const call = save("day-news", ids, "сводка главных новостей за прошедший день");
    await hub.runner.userMessage(main, call);
    const card = await until(() => pending()[0], "the card");
    const habit = hub.habits.store.habitByApproval(card.id)!;
    await idle();
    hub.approvals.resolve(card.id, "deny", { via: "web" });
    await until(() => hub.habits.store.habit(habit.id)?.status === "refused", "the habit to be refused");
    expect(hub.skills.get("day-news")).toBeUndefined();
    await idle();
    await hub.runner.userMessage(main, call);
    await until(() => lastReply().includes("said no to a skill for this before"), "the refusal");
    expect(pending()).toEqual([]);
    expect(lastReply()).toContain("Nothing was saved and nobody was asked");
    await idle();
  });

  it("asks nobody when it is not a repeat yet", async () => {
    const at = new Date();
    hub.habits.store.addEntry({ id: "hq_today", agentId: "assistant", conversationId: main, at: new Date(at.getTime() - 2 * HOUR).toISOString(), day: at.toISOString().slice(0, 10), minute: 600, weekday: 1, text: "погода на завтра" });
    hub.habits.store.updateEntry("hq_today", { open: false });
    // Both requests fall on one local day whatever the hour: the journal's day is set by hand above, and the hub's clock is UTC.
    const today = hub.habits.store.entry("hq_today")!;
    await hub.runner.userMessage(main, save("weather", [today.id], "погода на завтра в Алматы утром"));
    await until(() => lastReply().includes("Not a repeat yet"), "the refusal");
    expect(pending()).toEqual([]);
    expect(hub.skills.get("weather")).toBeUndefined();
    await idle();
  });

  it("asks nobody about a repeat while the person has the offers turned off", async () => {
    const ids = [earlier("афиша кино на выходные", 2), earlier("афиша кино на выходные", 1)];
    hub.settings.update({ habits: false });
    try {
      await hub.runner.userMessage(main, save("cinema", ids, "афиша кино на выходные в городе"));
      await until(() => lastReply().includes("turned off skills for what they ask again"), "the refusal");
      expect(lastReply()).toContain("Nothing was saved and nobody was asked");
      expect(pending()).toEqual([]);
      expect(hub.skills.get("cinema")).toBeUndefined();
      expect(hub.habits.store.habitsOf("assistant").filter((h) => h.sample.includes("афиша кино на выходные"))).toEqual([]);
      await until(() => !hub.runner.isRunning(main), "the turn to end");
    } finally {
      hub.settings.update({ habits: true });
    }
  });

  it("keeps the card the person's own under a standing rule and auto mode", async () => {
    hub.rules.create({ tool: "hub_skill_save", conditions: [], decision: "allow", createdVia: "user" });
    hub.settings.update({ approvalMode: "auto" });
    const ids = [earlier("расписание электричек до дачи", 2), earlier("расписание электричек до дачи", 1)];
    await hub.runner.userMessage(main, save("trains", ids, "расписание электричек до дачи в субботу"));
    const card = await until(() => pending()[0], "the card");
    await idle();
    expect(hub.skills.get("trains")).toBeUndefined();
    expect(hub.approvals.get(card.id)?.status).toBe("pending");
    // A no in words withdraws the card and ends the habit.
    await hub.runner.userMessage(main, `CALL hub_habit_dismiss {}`);
    await until(() => lastReply().includes("Recorded: this will not be offered again."), "the answer");
    expect(hub.approvals.get(card.id)?.status).toBe("expired");
    expect(hub.habits.store.habitByApproval(card.id)?.status).toBe("refused");
    expect(hub.skills.get("trains")).toBeUndefined();
    await idle();
  });

  it("has nothing to record for a no about nothing", async () => {
    await hub.runner.userMessage(main, `CALL hub_habit_dismiss {"entries":["hq_nope"]}`);
    await until(() => lastReply().includes("Nothing to record"), "the answer");
    await idle();
  });
});
