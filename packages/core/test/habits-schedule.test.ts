// The schedule question of a habit (habits/index.ts proposalFor, rules.ts scheduleProposal): when the requests of a
// saved habit come at one time of day, the agent is told once to ask the person, with buttons, whether to send it by
// itself. The hub makes no trigger: the agent does, after the person's yes.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "@piomio/testkit";
import { openDb } from "../src/db.ts";
import { Habits } from "../src/habits/index.ts";
import { hintText, scheduleLine } from "../src/habits/hint.ts";
import { Hub, loadConfig } from "../src/index.ts";

const DAY = 24 * 60 * 60_000;
const SKILL = "traffic-home";
const LINE_1835 =
  "The person asked for this around 18:35 on weekdays: ask them once whether to send it by itself at that time, and call show_choices for the yes and no buttons under your question " +
  "(without that call there are no buttons). " +
  'On yes: trigger_create {name, kind: "schedule", cron: "35 18 * * 1-5", skill: "traffic-home", prompt: to do the skill and give the result here}. On no, leave it.';

function make() {
  let now = 0;
  let n = 0;
  const h = new Habits({
    db: openDb(":memory:"),
    settings: () => ({ habits: true, timezone: "Asia/Almaty" }),
    conversation: (id) => (id.startsWith("c") ? { kind: "main", agentId: "ada" } : undefined),
    taskOf: () => undefined,
    hasSkill: () => true,
    now: () => new Date(now),
    newId: (prefix) => `${prefix}${++n}`,
  });
  /** The clock: a day of December 2026 (the 1st is a Tuesday) and a time in Almaty (UTC+5). */
  const at = (day: number, hh: number, mm: number) => (now = Date.UTC(2026, 11, day, hh - 5, mm));
  const input = (words: string) => ({ agentId: "ada", conversationId: "c1", background: false, fromUser: true, words });
  /** A request whose turn is still running: the hint it got, and its id. */
  const asks = (words: string) => {
    const hint = h.context(input(words))?.context;
    return { hint, id: h.store.lastEntry("c1")!.id };
  };
  /** A request whose turn is over. */
  const said = (words: string) => {
    const r = asks(words);
    h.turnEnded("c1", false);
    return r;
  };
  /** A request done with the skill, its turn over. */
  const done = (words: string) => {
    const r = asks(words);
    h.toolAfter({ tool: "skill_load", input: { name: SKILL }, result: {}, context: { agentId: "ada", conversationId: "c1" } });
    h.turnEnded("c1", false);
    return r;
  };
  /** The person's yes on the card of the request being answered, with it and the earlier ones named. */
  const save = (named: string[]) => {
    const r = h.check("ada", "c1", named);
    if (!r.ok) throw new Error(r.why);
    const habit = h.offered("ada", "c1", r.entries, "ap1");
    h.saved(habit.id, SKILL);
    h.turnEnded("c1", false);
    return habit.id;
  };
  return { h, at, input, asks, said, done, save };
}

/** A habit saved from requests at three times of three days, the last one being answered when the card went up. */
function saved(times: Array<[day: number, hh: number, mm: number]>) {
  const m = make();
  const ids: string[] = [];
  for (const [i, t] of times.entries()) {
    m.at(...t);
    ids.push(i < times.length - 1 ? m.said("пробки до дома").id : m.asks("пробки до дома").id);
  }
  return { ...m, habit: m.save(ids) };
}

describe("the words about a schedule", () => {
  it("tell the agent to ask once with buttons, and how to make the trigger on a yes", () => {
    expect(scheduleLine({ time: "18:35", days: "weekdays", cron: "35 18 * * 1-5" }, SKILL)).toBe(LINE_1835);
    expect(scheduleLine({ time: "08:05", days: "daily", cron: "5 8 * * *" }, SKILL)).toContain("around 08:05 on every day: ask them once whether to send it by itself");
  });

  it("are the last line of the skill's hint", () => {
    const text = hintText({ entries: [], groups: [], skill: SKILL, made: true, timezone: "UTC", schedule: { time: "18:35", days: "weekdays", cron: "35 18 * * 1-5" } });
    expect(text.split("\n")).toEqual([expect.stringContaining('[Habits] You have the skill "traffic-home"'), LINE_1835]);
  });
});

describe("the schedule of a saved habit", () => {
  it("is proposed once when its requests came at one time of day on three days", () => {
    const { h, habit } = saved([[1, 18, 20], [2, 18, 35], [3, 18, 44]]);
    expect(h.proposalFor(habit)).toEqual({ time: "18:35", days: "weekdays", cron: "35 18 * * 1-5" });
    expect(h.store.habit(habit)?.scheduleAsked).toBe(true);
    expect(h.proposalFor(habit)).toBeUndefined();
  });

  it("is not proposed for requests hours apart, and that does not use up the one question", () => {
    const { h, habit } = saved([[1, 18, 20], [2, 12, 0], [3, 15, 0]]);
    expect(h.proposalFor(habit)).toBeUndefined();
    expect(h.store.habit(habit)?.scheduleAsked).toBe(false);
  });

  it("is not proposed for a habit that is not saved, or that the hub does not know", () => {
    const m = make();
    m.at(1, 18, 20);
    const a = m.said("пробки до дома").id;
    m.at(2, 18, 35);
    const b = m.said("пробки до дома").id;
    m.at(3, 18, 44);
    m.asks("пробки до дома");
    const r = m.h.check("ada", "c1", [a, b]);
    const habit = m.h.offered("ada", "c1", r.ok ? r.entries : [], "ap1");
    expect(m.h.proposalFor(habit.id)).toBeUndefined();
    expect(m.h.store.habit(habit.id)?.scheduleAsked).toBe(false);
    m.h.resolved({ id: "ap1", tool: "hub_skill_save", status: "denied" });
    expect(m.h.proposalFor(habit.id)).toBeUndefined();
    expect(m.h.proposalFor("hb_nope")).toBeUndefined();
  });

  it("comes with the skill's hint once the requests done with the skill come at one time of day", () => {
    const { h, at, done, asks, habit } = saved([[1, 18, 20], [2, 12, 0], [3, 15, 0]]);
    at(4, 8, 0);
    expect(done("пробки до дома").hint).not.toContain("show_choices");
    at(5, 8, 10);
    expect(done("пробки до дома").hint).not.toContain("show_choices");
    at(6, 8, 5);
    // Two done with the skill so far: the one being asked now is not counted before it is done.
    expect(done("пробки до дома").hint).not.toContain("show_choices");
    at(7, 8, 20);
    const next = done("пробки до дома").hint!;
    expect(next).toContain('[Habits] You have the skill "traffic-home"');
    expect(next).toContain("around 08:05 on every day: ask them once whether to send it by itself at that time, and call show_choices");
    expect(next).toContain('cron: "5 8 * * *", skill: "traffic-home"');
    expect(h.store.habit(habit)?.scheduleAsked).toBe(true);
    at(8, 8, 0);
    const later = asks("пробки до дома").hint!;
    expect(later).toContain('[Habits] You have the skill "traffic-home"');
    expect(later).not.toContain("show_choices");
  });

  it("does not count a request that failed", () => {
    const { h, at, asks, done } = saved([[1, 18, 20], [2, 12, 0], [3, 15, 0]]);
    at(4, 8, 0);
    done("пробки до дома");
    at(5, 8, 10);
    done("пробки до дома");
    at(6, 8, 5);
    asks("пробки до дома");
    h.toolAfter({ tool: "skill_load", input: { name: SKILL }, result: {}, context: { agentId: "ada", conversationId: "c1" } });
    h.turnEnded("c1", true);
    at(7, 8, 20);
    expect(asks("пробки до дома").hint).not.toContain("show_choices");
  });

  it("is not asked with a request that only looks like the skill's job", () => {
    const { h, at, done, asks, habit } = saved([[1, 18, 20], [2, 12, 0], [3, 15, 0]]);
    for (const [day, mm] of [[4, 0], [5, 10], [6, 5]] as const) {
      at(day, 8, mm);
      done("пробки до дома");
    }
    at(7, 8, 20);
    const other = asks("пробки до офиса утром").hint!;
    expect(other).toContain('[Habits] You have the skill "traffic-home"');
    expect(other).not.toContain("show_choices");
    expect(h.store.habit(habit)?.scheduleAsked).toBe(false);
    h.turnEnded("c1", false);
    at(8, 8, 0);
    expect(asks("пробки до дома").hint).toContain("show_choices");
  });

  it("keeps the line when the turn's start is tried on another brain, and says it once to words that join the turn", () => {
    const { h, at, done, asks, input } = saved([[1, 18, 20], [2, 12, 0], [3, 15, 0]]);
    for (const [day, mm] of [[4, 0], [5, 10], [6, 5]] as const) {
      at(day, 8, mm);
      done("пробки до дома");
    }
    at(7, 8, 20);
    expect(asks("пробки до дома").hint).toContain("show_choices");
    // The same words again: the first brain failed, the next one gets the same note.
    expect(h.context(input("пробки до дома"))?.context).toContain("show_choices");
    // More words while the turn runs: nothing new to say.
    expect(h.context(input("и сколько ехать"))).toBeUndefined();
  });

  it("asks again after a turn that failed with the question in it", () => {
    const { h, at, done, asks, habit } = saved([[1, 18, 20], [2, 12, 0], [3, 15, 0]]);
    for (const [day, mm] of [[4, 0], [5, 10], [6, 5]] as const) {
      at(day, 8, mm);
      done("пробки до дома");
    }
    at(7, 8, 20);
    expect(asks("пробки до дома").hint).toContain("show_choices");
    h.turnEnded("c1", true);
    expect(h.store.habit(habit)?.scheduleAsked).toBe(false);
    at(8, 8, 0);
    expect(asks("пробки до дома").hint).toContain("show_choices");
    h.turnEnded("c1", false);
    expect(h.store.habit(habit)?.scheduleAsked).toBe(true);
    at(9, 8, 0);
    expect(asks("пробки до дома").hint).not.toContain("show_choices");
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
      { dataDir: mkdtempSync(join(tmpdir(), "piomio-habits-schedule-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    await until(() => hub.brains.has("fake@local"), "the fake brain to register");
    main = hub.store.agentConversation("assistant").id;
    hub.settings.update({ approvalInlineWaitSec: 1 });
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("tells the agent to ask about a schedule as the skill is saved, and makes no trigger itself", async () => {
    // Three requests of three earlier days at one time of day: the rule holds whatever the hour of this run.
    const ids = [3, 2, 1].map((daysAgo, n) => {
      const at = new Date(Date.now() - daysAgo * DAY);
      const id = `hq_s${n}`;
      hub.habits.store.addEntry({ id, agentId: "assistant", conversationId: main, at: at.toISOString(), day: at.toISOString().slice(0, 10), minute: 600, weekday: n + 1, text: "пробки до дома" });
      hub.habits.store.updateEntry(id, { open: false });
      return id;
    });
    const triggers = () => hub.triggers.engine?.list() ?? [];
    const before = triggers().length;
    const call = { name: "traffic-home", description: "Пробки до дома", instructions: "Open the map, read the travel time home.", habit: { entries: ids } };
    await hub.runner.userMessage(main, `пробки до дома\nCALL hub_skill_save ${JSON.stringify(call)}`);
    const card = await until(() => hub.approvals.list(["pending"]).find((a) => a.tool === "hub_skill_save"), "the card");
    await until(() => !hub.runner.isRunning(main), "the turn to end");
    hub.approvals.resolve(card.id, "approve", { via: "web" });
    const done = await until(() => {
      const a = hub.approvals.get(card.id);
      return a?.status === "executed" && a;
    }, "the save");
    const said = JSON.stringify(done.result);
    expect(said).toContain('Saved the skill \\"traffic-home\\"');
    expect(said).toContain("show_choices");
    expect(said).toContain('cron: \\"');
    expect(said).toContain('skill: \\"traffic-home\\"');
    expect(hub.habits.store.habitByApproval(card.id)).toMatchObject({ status: "saved", scheduleAsked: true });
    expect(triggers().length).toBe(before);
    await until(() => !hub.runner.isRunning(main), "the turn to end");
  });
});
