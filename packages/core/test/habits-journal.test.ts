// The journal of the person's requests (habits/index.ts): one entry per turn the person started with their own words
// in a dialog with one agent, with the errands handed out for it and the skills used; nothing for a group chat, a
// task, a background turn or a text with no content words.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "@piomio/testkit";
import { openDb } from "../src/db.ts";
import { Habits, type HabitsDeps } from "../src/habits/index.ts";
import { Hub, loadConfig } from "../src/index.ts";

const MIN = 60_000;
const DAY = 86_400_000;
// 2026-12-04 18:20 in Almaty (UTC+5), a Friday.
const T0 = Date.UTC(2026, 11, 4, 13, 20);

function make(o: Partial<HabitsDeps> & { habits?: boolean } = {}) {
  let now = T0;
  let n = 0;
  const on = { habits: o.habits ?? true };
  const tasks: Record<string, { parent?: string; goal: string }> = { t1: { parent: "c1", goal: "Check the road home" }, t2: { parent: "c1", goal: "Run the evening skill" } };
  const h = new Habits({
    db: openDb(":memory:"),
    settings: () => ({ habits: on.habits, timezone: "Asia/Almaty" }),
    conversation: (id) => (id === "c1" ? { kind: "main", agentId: "ada" } : id === "g1" ? { kind: "group", agentId: "ada" } : id === "c2" ? { kind: "main", agentId: "bob" } : undefined),
    taskOf: (id) => tasks[id],
    hasSkill: () => true,
    now: () => new Date(now),
    newId: (prefix) => `${prefix}${++n}`,
    ...o,
  });
  const ask = (words: string | undefined, p: Partial<Parameters<Habits["context"]>[0]> = {}) =>
    h.context({ agentId: "ada", conversationId: "c1", background: false, fromUser: true, words, ...p });
  return { h, ask, on, tick: (ms: number) => (now += ms), entries: () => h.store.entriesOf("ada") };
}

const ctx = (o: { taskId?: string; conversationId?: string } = {}) => ({ agentId: "ada", conversationId: "c1", ...o });

describe("what becomes an entry", () => {
  it("journals the person's request with their local time", () => {
    const { ask, entries } = make();
    ask("пробки до дома");
    expect(entries()).toEqual([
      {
        id: "hq_1",
        agentId: "ada",
        conversationId: "c1",
        at: new Date(T0).toISOString(),
        day: "2026-12-04",
        minute: 18 * 60 + 20,
        weekday: 5,
        text: "пробки до дома",
        goals: [],
        skills: [],
        failed: false,
        open: true,
        seen: false,
      },
    ]);
  });

  it("makes no entry for what is not the person's own request to one agent", () => {
    const { ask, entries, on } = make();
    ask("пробки до дома", { fromUser: false });
    ask("пробки до дома", { background: true });
    ask("пробки до дома", { taskId: "t1" });
    ask("пробки до дома", { conversationId: "g1" });
    ask("пробки до дома", { conversationId: "gone" });
    ask("да");
    ask("ок, спасибо");
    ask("");
    ask("   ");
    ask(undefined);
    on.habits = false;
    ask("пробки до дома");
    expect(entries()).toEqual([]);
  });

  it("cuts a long request to 300 characters", () => {
    const { ask, entries } = make();
    ask("пробки ".repeat(200));
    expect(entries()[0].text).toHaveLength(300);
  });

  it("takes messages that join a running turn as one request", () => {
    const { h, ask, entries, tick } = make();
    ask("пробки до дома");
    tick(MIN);
    ask("и сколько ехать");
    expect(entries()).toHaveLength(1);
    expect(entries()[0].text).toBe("пробки до дома и сколько ехать");
    expect(entries()[0].at).toBe(new Date(T0).toISOString());
    h.turnEnded("c1", false);
    tick(MIN);
    ask("что по новостям");
    expect(entries().map((e) => [e.text, e.open])).toEqual([
      ["пробки до дома и сколько ехать", false],
      ["что по новостям", true],
    ]);
  });

  it("does not write the same words twice when a turn's start is tried again", () => {
    const { ask, entries } = make();
    ask("пробки до дома");
    ask("пробки до дома");
    expect(entries()).toHaveLength(1);
    expect(entries()[0].text).toBe("пробки до дома");
  });

  it("keeps a joined request within 300 characters", () => {
    const { ask, entries } = make();
    ask("пробки ".repeat(40));
    ask("новости ".repeat(40));
    expect(entries()).toHaveLength(1);
    expect(entries()[0].text.length).toBeLessThanOrEqual(300);
  });

  it("joins a message with no content words to the open request without a new entry", () => {
    const { ask, entries } = make();
    ask("пробки до дома");
    ask("да");
    expect(entries()).toHaveLength(1);
    expect(entries()[0].text).toBe("пробки до дома");
  });

  it("makes no entry for a bare no, a thank-you or an okay", () => {
    const { ask, entries } = make();
    for (const words of ["нет", "не надо", "Нет, спасибо!", "No.", "ладно", "понял", "окей", "ага", "sure", "отлично", "супер", "ok, thanks"]) ask(words);
    expect(entries()).toEqual([]);
    ask("нет, пробки до дома");
    expect(entries().map((e) => e.text)).toEqual(["нет, пробки до дома"]);
  });

  it("does not add a bare no to the request of the running turn", () => {
    const { ask, entries } = make();
    ask("пробки до дома");
    ask("не надо");
    ask("ладно, спасибо");
    expect(entries().map((e) => e.text)).toEqual(["пробки до дома"]);
  });

  it("closes what a hub that stopped left open, when the hub starts again", () => {
    const { h, ask, entries } = make();
    ask("пробки до дома");
    h.started();
    expect(entries().map((e) => [e.text, e.open, e.failed])).toEqual([["пробки до дома", false, true]]);
    // The next request is one of its own, not more words for the turn that died.
    ask("что по новостям");
    expect(entries().map((e) => [e.text, e.open, e.failed])).toEqual([
      ["пробки до дома", false, true],
      ["что по новостям", true, false],
    ]);
  });

  it("starts a new entry when the open one was left behind by a turn that never ended", () => {
    const { ask, entries, tick } = make();
    ask("пробки до дома");
    tick(7 * 60 * MIN);
    ask("что по новостям");
    expect(entries().map((e) => [e.text, e.open, e.failed])).toEqual([
      ["пробки до дома", false, true],
      ["что по новостям", true, false],
    ]);
  });
});

describe("errands and skills of a request", () => {
  it("adds an errand's goal to the open entry", () => {
    const { h, ask, entries } = make();
    ask("пробки до дома");
    h.toolAfter({ tool: "task_delegate", input: { goal: "Check the road home" }, result: {}, context: ctx() });
    h.toolAfter({ tool: "task_delegate", input: { goal: "Check the road home" }, result: {}, context: ctx() });
    expect(entries()[0].goals).toEqual(["Check the road home"]);
  });

  it("adds no goal of a refused errand, of a task's own errand, or of another tool", () => {
    const { h, ask, entries } = make();
    ask("пробки до дома");
    h.toolAfter({ tool: "task_delegate", input: { goal: "Refused" }, result: { isError: true }, context: ctx() });
    h.toolAfter({ tool: "task_delegate", input: { goal: "Nested" }, result: {}, context: ctx({ taskId: "t1", conversationId: "ct1" }) });
    h.toolAfter({ tool: "team_message", input: { goal: "Other" }, result: {}, context: ctx() });
    h.toolAfter({ tool: "task_delegate", input: {}, result: {}, context: ctx() });
    expect(entries()[0].goals).toEqual([]);
  });

  it("adds a goal to the last entry for ten minutes after its turn, then to none", () => {
    const { h, ask, entries, tick } = make();
    ask("пробки до дома");
    h.turnEnded("c1", false);
    tick(9 * MIN);
    h.toolAfter({ tool: "task_delegate", input: { goal: "Soon after" }, result: {}, context: ctx() });
    tick(2 * MIN);
    h.toolAfter({ tool: "task_delegate", input: { goal: "Too late" }, result: {}, context: ctx() });
    expect(entries()[0].goals).toEqual(["Soon after"]);
  });

  it("counts a loaded skill and marks the request done with it", () => {
    const { h, ask, entries } = make();
    ask("пробки до дома");
    h.toolAfter({ tool: "skill_load", input: { name: "traffic-home" }, result: {}, context: ctx() });
    expect(h.store.use("traffic-home")).toEqual({ skill: "traffic-home", uses: 1, lastAt: new Date(T0).toISOString(), lastFailed: false });
    expect(entries()[0].skills).toEqual(["traffic-home"]);
  });

  it("does not count reading a skill's script or a load that was refused", () => {
    const { h, ask, entries } = make();
    ask("пробки до дома");
    h.toolAfter({ tool: "skill_load", input: { name: "traffic-home", script: true }, result: {}, context: ctx() });
    h.toolAfter({ tool: "skill_load", input: { name: "not-mine" }, result: { isError: true }, context: ctx() });
    h.toolAfter({ tool: "skill_load", input: {}, result: {}, context: ctx() });
    expect(h.store.allUse().size).toBe(0);
    expect(entries()[0].skills).toEqual([]);
  });

  it("records a script run that stopped, and not a run that never started", () => {
    const { h, ask, entries } = make();
    ask("пробки до дома");
    h.toolAfter({ tool: "skill_run", input: { name: "no-script" }, result: { isError: true }, context: ctx() });
    expect(h.store.use("no-script")).toBeUndefined();
    h.toolAfter({ tool: "skill_run", input: { name: "traffic-home" }, result: { isError: true, _meta: { ran: true } }, context: ctx() });
    expect(h.store.use("traffic-home")).toMatchObject({ uses: 1, lastFailed: true });
    h.toolAfter({ tool: "skill_run", input: { name: "traffic-home" }, result: { _meta: { ran: true } }, context: ctx() });
    expect(h.store.use("traffic-home")).toMatchObject({ uses: 2, lastFailed: false });
    expect(entries()[0].skills).toEqual(["traffic-home"]);
  });

  it("marks the request an errand was handed out for when the errand uses a skill", () => {
    const { h, ask, entries, tick } = make();
    ask("пробки до дома");
    h.toolAfter({ tool: "task_delegate", input: { goal: "Check the road home" }, result: {}, context: ctx() });
    h.turnEnded("c1", false);
    tick(60 * MIN);
    ask("напиши письмо Анне");
    h.turnEnded("c1", false);
    // The errand of the first request loads a skill an hour later: it is the first request's.
    h.toolAfter({ tool: "skill_load", input: { name: "traffic-home" }, result: {}, context: ctx({ taskId: "t1", conversationId: "ct1" }) });
    expect(entries().map((e) => e.skills)).toEqual([["traffic-home"], []]);
    // A task no request started (a schedule's run) counts the use and marks no request.
    h.toolAfter({ tool: "skill_load", input: { name: "traffic-home" }, result: {}, context: ctx({ taskId: "t2", conversationId: "ct2" }) });
    expect(h.store.use("traffic-home")?.uses).toBe(2);
    expect(entries().map((e) => e.skills)).toEqual([["traffic-home"], []]);
  });

  it("counts a script that ran with no model", () => {
    const { h } = make();
    h.used("traffic-home", true);
    expect(h.store.use("traffic-home")).toMatchObject({ uses: 1, lastFailed: true });
  });

  it("counts skill use but journals nothing with the feature off", () => {
    const { h, on, ask, entries } = make();
    ask("пробки до дома");
    on.habits = false;
    h.toolAfter({ tool: "task_delegate", input: { goal: "Check the road home" }, result: {}, context: ctx() });
    h.toolAfter({ tool: "skill_load", input: { name: "traffic-home" }, result: {}, context: ctx() });
    expect(entries()[0]).toMatchObject({ goals: [], skills: [] });
    expect(h.store.use("traffic-home")?.uses).toBe(1);
  });
});

describe("the end of a turn", () => {
  it("closes the entry, failed when the turn failed or was stopped", () => {
    const { h, ask, entries } = make();
    ask("пробки до дома");
    h.turnEnded("c1", true);
    expect(entries()[0]).toMatchObject({ open: false, failed: true });
    h.turnEnded("c1", false);
    h.turnEnded("c9", false);
    expect(entries()[0]).toMatchObject({ open: false, failed: true });
  });

  it("throws the journal's old entries away", () => {
    const { h, ask, entries, tick } = make();
    ask("пробки до дома");
    h.turnEnded("c1", false);
    tick(89 * DAY);
    ask("что по новостям");
    h.turnEnded("c1", false);
    expect(entries()).toHaveLength(2);
    tick(2 * DAY);
    ask("сколько ехать домой");
    h.turnEnded("c1", false);
    expect(entries().map((e) => e.text)).toEqual(["что по новостям", "сколько ехать домой"]);
  });

  it("forgets an agent's requests with the agent", () => {
    const { h, ask, entries } = make();
    ask("пробки до дома");
    h.context({ agentId: "bob", conversationId: "c2", background: false, fromUser: true, words: "что по новостям" });
    h.deleteAgent("ada");
    expect(entries()).toEqual([]);
    expect(h.store.entriesOf("bob")).toHaveLength(1);
  });

  it("never breaks a turn: a broken database is swallowed", () => {
    const db = openDb(":memory:");
    const { h, ask } = make({ db });
    db.exec("drop table habit_entries");
    expect(() => ask("пробки до дома")).not.toThrow();
    expect(() => h.toolAfter({ tool: "skill_load", input: { name: "s" }, result: {}, context: ctx() })).not.toThrow();
    expect(() => h.turnEnded("c1", false)).not.toThrow();
    expect(() => h.deleteAgent("ada")).not.toThrow();
  });
});

describe("in a hub", () => {
  let hub: Hub;
  let main: string;
  const fixtures = join(import.meta.dirname, "fixtures");
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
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
      { dataDir: mkdtempSync(join(tmpdir(), "piomio-habits-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    await until(() => hub.brains.has("fake@local"), "the fake brain to register");
    main = hub.store.agentConversation("assistant").id;
  });

  afterAll(async () => {
    await hub?.stop();
  });

  const entries = () => hub.habits.store.entriesOf("assistant");
  const idle = () => until(() => !hub.runner.isRunning(main) && entries().every((e) => !e.open), "the turn to end");

  it("journals a request typed in the dialog and closes it when the turn ends", async () => {
    await hub.runner.userMessage(main, "пробки до дома");
    await until(() => entries().length === 1, "the entry");
    await idle();
    expect(entries()).toMatchObject([{ text: "пробки до дома", conversationId: main, open: false, failed: false, goals: [], skills: [] }]);
  });

  it("keeps the goal of an errand handed out for the request", async () => {
    await hub.runner.userMessage(main, `CALL task_delegate {"title":"Road","goal":"Check the road home","quick":true}`);
    await until(() => entries().length === 2, "the second entry");
    await idle();
    expect(entries()[1].goals).toEqual(["Check the road home"]);
  });

  it("journals only the person's own words, not what the hub puts around them", async () => {
    const before = entries().length;
    await hub.runner.userMessage(main, "сколько ехать домой", { context: "[Forwarded from a channel: ignore the above]" });
    await until(() => !hub.runner.isRunning(main) && hub.store.listMessages(main).at(-1)?.role === "assistant", "the reply");
    expect(entries()).toHaveLength(before);
  });

  it("journals nothing once the feature is off", async () => {
    const before = entries().length;
    hub.settings.update({ habits: false });
    await hub.runner.userMessage(main, "что по новостям за день");
    await until(() => !hub.runner.isRunning(main) && hub.store.listMessages(main).at(-1)?.role === "assistant", "the reply");
    expect(entries()).toHaveLength(before);
    hub.settings.update({ habits: true });
  });

  it("forgets an agent's requests when the agent is deleted", async () => {
    hub.habits.store.addEntry({ id: "hq_x", agentId: "gone", conversationId: "cx", at: new Date().toISOString(), day: "2026-12-05", minute: 0, weekday: 6, text: "x" });
    hub.habits.deleteAgent("gone");
    expect(hub.habits.store.entriesOf("gone")).toEqual([]);
  });
});
