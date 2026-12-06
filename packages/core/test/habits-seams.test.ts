// Where the habits journal meets the rest of the hub (runner.ts, tools/gateway.ts, tools/hub-tools.ts): what the
// messages of one turn, the person's stop, another brain, a voice note, a text the hub wrote, outside content and an
// agent whose every change asks do to the journal and to an offer.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "@piomio/testkit";
import type { Message } from "@piomio/shared";
import { Hub, loadConfig } from "../src/index.ts";

const DAY = 24 * 60 * 60_000;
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

async function boot(name: string): Promise<Hub> {
  const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
  const config = loadConfig(
    { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
    { dataDir: mkdtempSync(join(tmpdir(), `piomio-habits-${name}-`)), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
  );
  const hub = new Hub(config);
  await hub.start();
  await until(() => hub.brains.has("fake@local"), "the fake brain to register");
  // Cards are answered by hand here: the tool's own wait is short, the card stays.
  hub.settings.update({ approvalInlineWaitSec: 1 });
  return hub;
}

let seq = 0;
/** What the tests below do in the assistant's dialog of a hub. */
function kit(hub: Hub) {
  const main = hub.store.agentConversation("assistant").id;
  const entries = () => hub.habits.store.entriesOf("assistant");
  const replies = () => hub.store.listMessages(main).filter((m) => m.role === "assistant").map(textOf);
  const lastReply = () => replies().at(-1) ?? "";
  const idle = () => until(() => !hub.runner.isRunning(main) && entries().every((e) => !e.open), "the turn to end");
  /** The next answer of the agent, once its turn is over. */
  const answered = async (send: () => Promise<unknown>) => {
    const before = replies().length;
    await send();
    await until(() => replies().length > before && !hub.runner.isRunning(main), "the answer");
    await idle();
    return lastReply();
  };
  /** The card that waits for the person about saving the skill of this name. */
  const cardOf = (name: string) => hub.approvals.list(["pending"]).find((a) => a.tool === "hub_skill_save" && a.summary.includes(`«${name}»`));
  /** A finished request of an earlier day, as if the person had asked then. */
  const earlier = (text: string, daysAgo: number) => {
    const at = new Date(Date.now() - daysAgo * DAY);
    const id = `hq_e${++seq}`;
    hub.habits.store.addEntry({ id, agentId: "assistant", conversationId: main, at: at.toISOString(), day: at.toISOString().slice(0, 10), minute: 600, weekday: 1, text });
    hub.habits.store.updateEntry(id, { open: false });
    return id;
  };
  return { main, entries, lastReply, idle, answered, cardOf, earlier };
}

// The fake brain's command is the person's request here. It cannot know the id of its own request, so it names two
// earlier ones of different days: the hub counts what is named.
const save = (name: string, ids: string[], about: string) =>
  `${about}\nCALL hub_skill_save ${JSON.stringify({ name, description: about, instructions: `Steps for ${name}: ${about}.`, habit: { entries: ids } })}`;
const voice = (transcript: string, kind: "voice" | "audio" = "voice") => ({
  type: "attachment" as const,
  path: `assistant/attachments/${kind}-${++seq}.ogg`,
  name: `${kind}.ogg`,
  mimeType: "audio/ogg",
  size: 2048,
  kind,
  durationSec: 4,
  transcript,
});

describe("in a hub", () => {
  let hub: Hub;
  let main: string;
  let k: ReturnType<typeof kit>;

  beforeAll(async () => {
    hub = await boot("seams");
    k = kit(hub);
    main = k.main;
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("takes a message that joins a running turn as the same request", async () => {
    const before = k.entries().length;
    await hub.runner.userMessage(main, "пробки до дома SLOW");
    await until(() => k.lastReply().includes("is thinking"), "the turn to run");
    await hub.runner.userMessage(main, "и сколько ехать на машине");
    await until(() => k.lastReply().includes("also heard: и сколько ехать на машине"), "the joined words");
    await k.idle();
    expect(k.entries().slice(before).map((e) => [e.text, e.failed])).toEqual([["пробки до дома SLOW и сколько ехать на машине", false]]);
  });

  it("does not count a request the person stopped", async () => {
    const before = k.entries().length;
    await hub.runner.userMessage(main, "сводка новостей за день SLOW");
    await until(() => k.lastReply().includes("is thinking"), "the turn to run");
    hub.runner.interrupt(main);
    await k.idle();
    expect(k.entries().slice(before)).toMatchObject([{ text: "сводка новостей за день SLOW", open: false, failed: true }]);
  });

  it("does not journal a text the hub wrote for the person's tap", async () => {
    const before = k.entries().length;
    const said = await k.answered(() => hub.runner.userMessage(main, "Try the request to registry.example:443 again with a new permission card", { byHub: true }));
    expect(said).toContain("fake heard: Try the request to registry.example:443 again");
    expect(k.entries()).toHaveLength(before);
  });

  it("journals what the person said in a voice note, with what they typed", async () => {
    const before = k.entries().length;
    await k.answered(() => hub.runner.userMessage(main, "", { attachments: [voice("закажи воду как обычно")] }));
    await k.answered(() => hub.runner.userMessage(main, "и ещё вот что", { attachments: [voice("напомни про стоматолога")] }));
    expect(k.entries().slice(before).map((e) => e.text)).toEqual(["закажи воду как обычно", "и ещё вот что напомни про стоматолога"]);
  });

  it("does not journal an audio file's words, a voice note that came with a channel's note, or one with no speech", async () => {
    const before = k.entries().length;
    await k.answered(() => hub.runner.userMessage(main, "", { attachments: [voice("ла ла ла песня про дорогу домой", "audio")] }));
    await k.answered(() => hub.runner.userMessage(main, "", { attachments: [voice("пробки до дома")], context: "[Forwarded from a channel]" }));
    await k.answered(() => hub.runner.userMessage(main, "", { attachments: [voice("")] }));
    expect(k.entries()).toHaveLength(before);
  });

  it("joins a voice note to the request of the running turn", async () => {
    const before = k.entries().length;
    await hub.runner.userMessage(main, "расписание кино на вечер SLOW");
    await until(() => k.lastReply().includes("is thinking"), "the turn to run");
    await hub.runner.userMessage(main, "", { attachments: [voice("только в центре города")] });
    await until(() => k.lastReply().includes("also heard:"), "the joined words");
    await k.idle();
    expect(k.entries().slice(before).map((e) => e.text)).toEqual(["расписание кино на вечер SLOW только в центре города"]);
  });

  it("records the person's no in words after the agent has read outside content, with no card", async () => {
    const ids = [k.earlier("расписание электричек до дачи", 2), k.earlier("расписание электричек до дачи", 1)];
    await hub.runner.userMessage(main, save("trains", ids, "расписание электричек до дачи в субботу"));
    const card = await until(() => k.cardOf("trains"), "the card");
    await k.idle();
    // The agent has read a page since: each change of the hub asks the person now. Their own no must not.
    const taint = () => {
      for (const s of hub.db.prepare("select id from sessions where conversation_id = ?").all(main) as Array<{ id: string }>) hub.store.updateSession(s.id, { tainted: true });
    };
    taint();
    expect(await k.answered(() => hub.runner.userMessage(main, "CALL hub_habit_dismiss {}"))).toContain("Recorded: this will not be offered again.");
    expect(hub.approvals.get(card.id)?.status).toBe("expired");
    expect(hub.habits.store.habitByApproval(card.id)?.status).toBe("refused");
    // Before any card too, with the requests named.
    const more = [k.earlier("погода на выходные в горах", 2), k.earlier("погода на выходные в горах", 1)];
    taint();
    expect(await k.answered(() => hub.runner.userMessage(main, `CALL hub_habit_dismiss ${JSON.stringify({ entries: more })}`))).toContain("Recorded: this will not be offered again.");
    expect(hub.approvals.list(["pending"])).toEqual([]);
    const habitId = hub.habits.store.entry(more[0])?.habitId;
    expect(habitId && hub.habits.store.habit(habitId)?.status).toBe("refused");
    expect(hub.skills.get("trains")).toBeUndefined();
  });

  // From here the brain `fake` is at its limit: the turns below run on `fake2`, which takes nothing into a running turn.
  it("writes a request once when its turn's start is tried on another brain", async () => {
    const before = k.entries().length;
    const said = await k.answered(() => hub.runner.userMessage(main, "LIMIT курс евро на сегодня"));
    expect(said).toBe("fake2 heard: LIMIT курс евро на сегодня");
    expect(k.entries().slice(before).map((e) => [e.text, e.failed])).toEqual([["LIMIT курс евро на сегодня", false]]);
  });

  it("takes messages written in a row for the next turn as one request", async () => {
    const before = k.entries().length;
    await hub.runner.userMessage(main, "покажи афишу театров SLOW");
    await until(() => k.lastReply().includes("is thinking"), "the turn to run");
    await hub.runner.userMessage(main, "и на завтра тоже");
    await hub.runner.userMessage(main, "только вечерние спектакли");
    await until(() => k.lastReply() === "fake2 heard: только вечерние спектакли", "the next turn", 18_000);
    await k.idle();
    const made = k.entries().slice(before);
    expect(made).toHaveLength(2);
    expect(made[1]).toMatchObject({ text: "и на завтра тоже только вечерние спектакли", open: false, failed: false });
  });
});

// A hub of its own: the fake brain reads its command out of the dialog so far when its session is new, and an agent
// whose rules changed gets a new session.
describe("with an agent whose every change asks", () => {
  let hub: Hub;
  let k: ReturnType<typeof kit>;

  beforeAll(async () => {
    hub = await boot("strict");
    hub.saveAgent({ ...hub.agents.get("assistant")!, policyProfile: "strict" }, "test");
    k = kit(hub);
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("counts the requests and marks the skill when the yes comes on the gateway's card", async () => {
    const ids = [k.earlier("курс тенге к доллару", 2), k.earlier("курс тенге к доллару", 1)];
    await hub.runner.userMessage(k.main, save("rate", ids, "курс тенге к доллару на сегодня"));
    const card = await until(() => k.cardOf("rate"), "the card");
    expect(hub.habits.store.habitsOf("assistant")).toEqual([]);
    await k.idle();
    hub.approvals.resolve(card.id, "approve", { via: "web" });
    await until(() => hub.skills.get("rate"), "the skill");
    const habit = await until(() => hub.habits.store.habitBySkill("rate"), "the habit");
    expect(habit).toMatchObject({ status: "saved", agentId: "assistant", sample: ["курс тенге к доллару"] });
    expect(hub.skills.get("rate")?.origin).toMatchObject({ from: "requests", habit: habit.id });
    await k.idle();
  });

  it("ends the habit for good on a no on the gateway's card", async () => {
    const ids = [k.earlier("прогноз погоды на завтра утром", 2), k.earlier("прогноз погоды на завтра утром", 1)];
    await hub.runner.userMessage(k.main, save("weather", ids, "прогноз погоды на завтра утром в городе"));
    const card = await until(() => k.cardOf("weather"), "the card");
    await k.idle();
    hub.approvals.resolve(card.id, "deny", { via: "web" });
    const refused = await until(() => hub.habits.store.entry(ids[0])?.habitId, "the refusal");
    expect(hub.habits.store.habit(refused)?.status).toBe("refused");
    expect(hub.skills.get("weather")).toBeUndefined();
    await k.idle();
  });
});
