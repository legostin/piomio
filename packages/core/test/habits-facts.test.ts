// What the person sees of a skill (Habits.facts): where it came from, how often it is used and when last, whether its
// last run stopped, and whether it has gone unused for a month. The same facts reach agents in hub_skills_list.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "@piomio/testkit";
import type { Message } from "@piomio/shared";
import { openDb } from "../src/db.ts";
import { Habits } from "../src/habits/index.ts";
import { Hub, loadConfig } from "../src/index.ts";

const DAY = 24 * 60 * 60_000;
const T0 = Date.UTC(2026, 11, 1, 13, 20);
const iso = (ms: number) => new Date(ms).toISOString();

function make() {
  let now = T0;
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
  return { h, tick: (ms: number) => (now += ms), at: () => now };
}

describe("a skill's facts", () => {
  it("are empty for a skill made today and never used", () => {
    const { h } = make();
    expect(h.facts({ name: "traffic-home", created: iso(T0) })).toEqual({ uses: 0, lastRunFailed: false, unused: false });
  });

  it("call a skill unused when it is a month old and was never used", () => {
    const { h } = make();
    expect(h.facts({ name: "traffic-home", created: iso(T0 - 40 * DAY) })).toEqual({ uses: 0, lastRunFailed: false, unused: true });
    expect(h.facts({ name: "traffic-home", created: iso(T0 - 29 * DAY) }).unused).toBe(false);
    // Its age is not known (a skill put into the folder by hand): not called unused before it was ever used.
    expect(h.facts({ name: "traffic-home" }).unused).toBe(false);
    expect(h.facts({ name: "traffic-home", created: "long ago" }).unused).toBe(false);
  });

  it("count the uses and call it unused a month after the last one", () => {
    const { h, tick, at } = make();
    h.used("traffic-home", false);
    const first = at();
    tick(DAY);
    expect(h.facts({ name: "traffic-home", created: iso(T0 - 40 * DAY) })).toEqual({ uses: 1, lastUsedAt: iso(first), lastRunFailed: false, unused: false });
    tick(30 * DAY);
    expect(h.facts({ name: "traffic-home", created: iso(T0 - 40 * DAY) })).toMatchObject({ uses: 1, unused: true });
    h.used("traffic-home", true);
    expect(h.facts({ name: "traffic-home" })).toEqual({ uses: 2, lastUsedAt: iso(at()), lastRunFailed: true, unused: false });
  });

  it("say when a skill was learned from the person's requests", () => {
    const { h } = make();
    expect(h.facts({ name: "traffic-home", origin: { from: "requests", at: iso(T0 - DAY), habit: "hb_1" } })).toEqual({ uses: 0, lastRunFailed: false, unused: false, fromRequests: iso(T0 - DAY) });
    expect(h.facts({ name: "traffic-home", origin: { from: "requests", at: "", habit: "hb_1" } }).fromRequests).toBeUndefined();
  });

  it("start from nothing for a new skill with the name of one that was deleted", () => {
    const { h } = make();
    h.used("traffic-home", false);
    h.skillGone("traffic-home");
    expect(h.facts({ name: "traffic-home" }).uses).toBe(0);
  });

  it("follow a skill to its new name, with the habit it was made from", () => {
    const { h } = make();
    h.store.addHabit({ id: "hb_1", agentId: "ada", conversationId: "c1", status: "saved", skill: "traffic-home", offeredAt: iso(T0), scheduleAsked: false, sample: ["пробки до дома"] });
    h.used("traffic-home", false);
    h.used("way-home", false);
    h.skillRenamed("traffic-home", "way-home");
    expect(h.facts({ name: "way-home" }).uses).toBe(1);
    expect(h.facts({ name: "traffic-home" }).uses).toBe(0);
    expect(h.store.habit("hb_1")?.skill).toBe("way-home");
    const hint = h.context({ agentId: "ada", conversationId: "c1", background: false, fromUser: true, words: "пробки до дома" })?.context;
    expect(hint).toContain('[Habits] You have the skill "way-home"');
  });
});

describe("in a hub", () => {
  let hub: Hub;
  let main: string;
  let base: string;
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
  const idle = () => until(() => !hub.runner.isRunning(main) && hub.habits.store.entriesOf("assistant").every((e) => !e.open), "the turn to end");
  const lastReply = () => textOf(hub.store.listMessages(main).findLast((m) => m.role === "assistant")!);

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "piomio-habits-facts-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    base = `http://127.0.0.1:${port}`;
    await until(() => hub.brains.has("fake@local"), "the fake brain to register");
    main = hub.store.agentConversation("assistant").id;
    hub.settings.update({ approvalInlineWaitSec: 1 });
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("gives the web's list and the agents' list the facts of a skill made from requests and used once", async () => {
    // Two requests of two earlier days: the hub counts the ones the call names.
    const ids = [2, 1].map((daysAgo) => {
      const at = new Date(Date.now() - daysAgo * DAY);
      const id = `hq_f${daysAgo}`;
      hub.habits.store.addEntry({ id, agentId: "assistant", conversationId: main, at: at.toISOString(), day: at.toISOString().slice(0, 10), minute: 600, weekday: 1, text: "пробки до дома" });
      hub.habits.store.updateEntry(id, { open: false });
      return id;
    });
    const call = { name: "traffic-home", description: "Пробки до дома", instructions: "Open the map, read the travel time home.", habit: { entries: ids } };
    await hub.runner.userMessage(main, `пробки до дома по карте\nCALL hub_skill_save ${JSON.stringify(call)}`);
    const card = await until(() => hub.approvals.list(["pending"]).find((a) => a.tool === "hub_skill_save"), "the card");
    await idle();
    hub.approvals.resolve(card.id, "approve", { via: "web" });
    await until(() => hub.skills.get("traffic-home"), "the skill");
    await idle();
    expect(Date.parse(hub.skills.get("traffic-home")!.created!)).toBeGreaterThan(Date.now() - 60_000);

    await hub.runner.userMessage(main, 'CALL skill_load {"name":"traffic-home"}');
    await until(() => hub.habits.store.use("traffic-home")?.uses === 1, "the use to be counted");
    await idle();

    let cookie = "";
    await fetch(base + "/api/auth/setup", { method: "POST", headers: { origin: base, "content-type": "application/json" }, body: JSON.stringify({ token: hub.auth.setupToken, password: "integration-pass-1" }) }).then((r) => {
      cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
    });
    const skills = (await (await fetch(base + "/api/skills", { headers: { origin: base, cookie } })).json()) as any[];
    const mine = skills.find((s) => s.name === "traffic-home");
    expect(mine).toMatchObject({ uses: 1, lastRunFailed: false, unused: false, agents: ["assistant"] });
    expect(Date.parse(mine.lastUsedAt)).toBeGreaterThan(Date.now() - 60_000);
    expect(Date.parse(mine.fromRequests)).toBeGreaterThan(Date.now() - 60_000);
    // A skill nobody made from requests and nobody used says so.
    const other = skills.find((s) => s.name !== "traffic-home");
    if (other) expect(other).toMatchObject({ uses: 0, lastRunFailed: false, unused: false });

    await hub.runner.userMessage(main, "CALL hub_skills_list {}");
    await until(() => lastReply().startsWith("tool said: ["), "the list");
    const listed = JSON.parse(lastReply().replace(/^tool said: /, "")) as any[];
    expect(listed.find((s) => s.name === "traffic-home")).toMatchObject({ uses: 1, lastUsedAt: mine.lastUsedAt, lastRunFailed: false, unused: false, fromRequests: mine.fromRequests });
    await idle();
  });

  it("forgets the uses of a skill that was deleted", async () => {
    await hub.runner.userMessage(main, 'CALL hub_skill_delete {"name":"traffic-home"}');
    await until(() => !hub.skills.get("traffic-home") && !hub.habits.store.use("traffic-home"), "the skill and its count to go");
    await idle();
  });
});
