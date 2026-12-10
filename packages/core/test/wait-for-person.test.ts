// A task that waits for the person (core tasks.waitForPerson, spec 2026-11-30 computer-use-access): a plugin asked
// them for what only they can do on their Mac. The task gets the question task_ask gives it, with no message to
// whoever started it; its turn's end is then no finish and no report, and a /goal gets no next round. What the person
// did (conversations.tell with the task's id) or their own words in its thread end the wait. Runs the scripted fake
// brain ("CALL <tool> <json>") and a stand-in computer plugin whose computer_ask_person makes the core call.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message, Task, TaskStatus } from "@piomio/shared";
import { freePort } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";
import { createCoreCall } from "../src/core-call.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const ASK = `CALL computer_ask_person {"what":"Type the code from your phone in Spotify"}`;
const QUESTION = "Type the code from your phone in Spotify";
const DID = "[Computer] The person did what you asked on Mac: 1) typed in «Code». Take a new computer_snapshot and continue.";

async function until<T>(fn: () => T | undefined | false, what: string, timeoutMs = 15_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = fn();
    if (v) return v as T;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const textOf = (m: Message) => m.parts.map((p) => (p.type === "text" ? p.text : "")).join("");

describe("a task that waits for the person", () => {
  let hub: Hub;
  let main = "";
  let core: ReturnType<typeof createCoreCall>;

  const task = (id: string) => hub.store.getTask(id)!;
  const status = (id: string, want: TaskStatus) => until(() => (task(id).status === want ? task(id) : undefined), `task ${id} to be ${want} (it is ${task(id).status})`);
  const thread = (t: Task) => hub.store.listMessages(t.conversationId, { limit: 500 });
  const answers = (t: Task) => thread(t).filter((m) => m.role === "assistant" && m.status !== "streaming").map(textOf);
  const idle = (conversationId: string) => until(() => !hub.runner.isRunning(conversationId), "the turn to end");
  /** The reports of a task the person started: its "done" notifications. */
  const reports = (id: string) => (hub.db.prepare("select count(*) as n from notifications where task_id = ?").get(id) as { n: number }).n;
  const mine = (title: string, goal = ASK, over: Partial<Parameters<Hub["runner"]["createTask"]>[0]> = {}) => hub.runner.createTask({ agentId: "assistant", title, goal, background: false, createdBy: "user", ...over });
  const waiting = async (t: Task) => {
    const w = await status(t.id, "waiting_input");
    await idle(t.conversationId);
    return w;
  };

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-wait-person-")), builtinPluginsDirs: [join(fixtures, "plugins"), join(fixtures, "app-login-plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    hub.settings.update({ language: "en" });
    await until(() => hub.brains.has("fake@local") && hub.tools.get("computer_ask_person"), "the fake brain and the stand-in computer plugin");
    main = hub.store.agentConversation("assistant").id;
    core = createCoreCall(hub);
  }, 60_000);

  afterAll(async () => {
    await hub?.stop();
  }, 30_000);

  it("ends its turn waiting, with the question and no report; what the person did wakes it, and it reports once", async () => {
    const t = mine("Sign in to Spotify");
    const w = await waiting(t);
    expect(w.question).toBe(QUESTION);
    expect(answers(t).at(-1)).toContain("tool said: The person is asked on the Mac");
    expect(reports(t.id)).toBe(0);
    // It stays so: nothing takes another turn, nothing finishes it.
    await sleep(400);
    expect(task(t.id)).toMatchObject({ status: "waiting_input", question: QUESTION });
    expect(answers(t)).toHaveLength(1);

    expect(await core("computer", "conversations.tell", { taskId: t.id, text: DID })).toEqual({ conversationId: t.conversationId, delivered: "task" });
    const done = await status(t.id, "done");
    expect(done.question).toBeUndefined();
    expect(thread(t).some((m) => m.role === "system" && textOf(m) === DID)).toBe(true);
    expect(answers(t)).toHaveLength(2);
    expect(answers(t).at(-1)).toContain("Take a new computer_snapshot and continue.");
    await until(() => reports(t.id) === 1, "the report");
    await sleep(300);
    expect(reports(t.id)).toBe(1);
    expect(task(t.id).status).toBe("done");
  });

  it("says nothing to whoever started the task: no question for them, and one result at the end", async () => {
    const before = hub.store.listMessages(main, { limit: 500 }).length;
    const t = mine("Sign in for the dialog", ASK, { createdBy: "agent", parentConversationId: main });
    await waiting(t);
    await sleep(300);
    const since = () => hub.store.listMessages(main, { limit: 500 }).slice(before).map(textOf);
    expect(since().filter((x) => x.includes(t.id))).toEqual([]);
    await core("computer", "conversations.tell", { taskId: t.id, text: DID });
    await status(t.id, "done");
    await until(() => since().some((x) => x.startsWith(`[System] Task ${t.id} “Sign in for the dialog” is finished.`)), "the result in the dialog");
    await idle(main);
    expect(since().filter((x) => x.includes(`Task ${t.id}`) && x.includes("is finished")).length).toBe(1);
    expect(since().some((x) => x.includes("asks you"))).toBe(false);
  });

  it("a /goal is not given another round while it waits; the person's answer sends it on", async () => {
    const g = mine("Goal: sign in", ASK, { kind: "goal" });
    const w = await waiting(g);
    expect(w).toMatchObject({ kind: "goal", question: QUESTION, rounds: 1 });
    await sleep(600);
    expect(task(g.id)).toMatchObject({ status: "waiting_input", rounds: 1 });
    expect(answers(g)).toHaveLength(1);
    expect(reports(g.id)).toBe(0);
    // Their answer takes a turn; the goal is not reached yet, so the rounds go on after it by themselves.
    await core("computer", "conversations.tell", { taskId: g.id, text: DID });
    await until(() => answers(g).length >= 2, "the turn their answer started");
    expect(answers(g)[1]).toContain("Take a new computer_snapshot and continue.");
    await until(() => answers(g).length >= 3 && (task(g.id).rounds ?? 0) >= 3, "the goal's next round");
    expect(reports(g.id)).toBe(0);
    hub.runner.cancelTask(g.id);
    await idle(g.conversationId);
    expect(task(g.id)).toMatchObject({ status: "cancelled" });
  });

  it("a cancelled task stays cancelled: the note goes to its starter, no turn runs, and it cannot be put to wait", async () => {
    const t = mine("Sign in, then cancelled");
    await waiting(t);
    expect(hub.runner.cancelTask(t.id)?.status).toBe("cancelled");
    // Nobody is waited for any more.
    expect(task(t.id).question).toBeUndefined();
    const turns = answers(t).length;
    const r = (await core("computer", "conversations.tell", { taskId: t.id, text: DID })) as { delivered: string; conversationId: string };
    expect(r.delivered).toBe("dialog");
    expect(r.conversationId).not.toBe(t.conversationId);
    await sleep(400);
    await idle(r.conversationId);
    expect(task(t.id).status).toBe("cancelled");
    expect(answers(t)).toHaveLength(turns);
    expect(reports(t.id)).toBe(0);
    await expect(core("computer", "tasks.waitForPerson", { taskId: t.id, question: "Again" })).rejects.toThrow(/is cancelled: it waits for nobody/);
    expect(task(t.id)).toMatchObject({ status: "cancelled" });
    expect(task(t.id).question).toBeUndefined();
  });

  it("refuses a task that is not there or is finished, and a wait with no question; nothing changes", async () => {
    await expect(core("computer", "tasks.waitForPerson", { taskId: "t_nope", question: "x" })).rejects.toThrow(/No task t_nope/);
    const t = mine("Quick", "say hello");
    await status(t.id, "done");
    await until(() => reports(t.id) === 1, "its report");
    await expect(core("computer", "tasks.waitForPerson", { taskId: t.id, question: "Type it" })).rejects.toThrow(/is done: it waits for nobody/);
    expect(task(t.id)).toMatchObject({ status: "done" });
    expect(task(t.id).question).toBeUndefined();
    const failed = hub.store.createTask({ agentId: "assistant", goal: "x", title: "Failed", background: false, createdBy: "user", status: "failed" });
    await expect(core("computer", "tasks.waitForPerson", { taskId: failed.id, question: "Type it" })).rejects.toThrow(/is failed/);
    const open = hub.store.createTask({ agentId: "assistant", goal: "x", title: "Paused", background: false, createdBy: "user", status: "paused" });
    await expect(core("computer", "tasks.waitForPerson", { taskId: open.id, question: "   " })).rejects.toThrow(/question is required/);
    expect(task(open.id).question).toBeUndefined();
  });

  it("with no turn running, the task keeps its state and gets the question: it waits after its next turn", async () => {
    for (const s of ["paused", "interrupted", "waiting_input", "waiting_approval"] as const) {
      const t = hub.store.createTask({ agentId: "assistant", goal: "x", title: `Is ${s}`, background: false, createdBy: "user", status: s });
      expect(await core("computer", "tasks.waitForPerson", { taskId: t.id, question: ` ${QUESTION} ` })).toEqual({});
      expect(task(t.id)).toMatchObject({ status: s, question: QUESTION });
      expect(thread(t)).toEqual([]);
      hub.store.updateTask(t.id, { status: "cancelled" });
    }
    // A long question is cut, not refused.
    const long = hub.store.createTask({ agentId: "assistant", goal: "x", title: "Long", background: false, createdBy: "user", status: "paused" });
    await core("computer", "tasks.waitForPerson", { taskId: long.id, question: "x".repeat(5000) });
    expect(task(long.id).question!.length).toBeLessThanOrEqual(2000);
    hub.store.updateTask(long.id, { status: "cancelled" });
  });

  it("the person's own words in the task's thread end the wait too", async () => {
    const t = mine("Sign in, answered in the chat");
    await waiting(t);
    await hub.runner.userMessage(t.conversationId, "done, I typed it", { channel: "web" });
    const done = await status(t.id, "done");
    expect(done.question).toBeUndefined();
    expect(answers(t).at(-1)).toContain("done, I typed it");
    await until(() => reports(t.id) === 1, "the report");
  });

  it("asking again in the turn their answer started waits again", async () => {
    const t = mine("Two codes");
    await waiting(t);
    await core("computer", "conversations.tell", { taskId: t.id, text: `${DID}\nCALL computer_ask_person {"what":"Now the second code"}` });
    await until(() => (task(t.id).question === "Now the second code" && task(t.id).status === "waiting_input" ? true : undefined), "the second wait");
    await idle(t.conversationId);
    expect(reports(t.id)).toBe(0);
    await core("computer", "conversations.tell", { taskId: t.id, text: DID });
    await status(t.id, "done");
    await until(() => reports(t.id) === 1, "the report");
  });

  it("a question a task asked whoever started it (task_ask) is still theirs to answer: a plugin's note or the person's words in the thread do not end it", async () => {
    const t = mine("Which branch", `CALL task_ask {"question":"Which branch?"}`, { createdBy: "agent", parentConversationId: main });
    const w = await waiting(t);
    expect(w.question).toBe("Which branch?");
    await idle(main);
    // The hub's own setting asked the starter; the plugin's method did not.
    expect(hub.store.listMessages(main, { limit: 500 }).some((m) => textOf(m).includes(`Task ${t.id}`) && textOf(m).includes("asks you: Which branch?"))).toBe(true);
    await core("browser", "conversations.tell", { taskId: t.id, text: "[System] The person showed: 1) clicked «Branches»" });
    await until(() => answers(t).length === 2, "the turn the note started");
    await idle(t.conversationId);
    expect(await status(t.id, "waiting_input")).toMatchObject({ question: "Which branch?" });
    await hub.runner.userMessage(t.conversationId, "look at the list first", { channel: "web" });
    await until(() => answers(t).length === 3, "the turn the person's words started");
    await idle(t.conversationId);
    expect(await status(t.id, "waiting_input")).toMatchObject({ question: "Which branch?" });
    // Its starter's answer ends it, as before.
    await hub.runner.messageTask(t.id, "main", { agentId: "assistant", conversationId: main });
    expect((await status(t.id, "done")).question).toBeUndefined();
    await idle(main);
  });
});
