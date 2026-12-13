import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttentionItem } from "@piomio/shared";
import { answerApproval, answerBudget, answerDecision, answerReply, approveGate, attention, chooseOption, clearAttention, confirmAll, hubCount, itemsFor, putAway, refreshAttention, replyDraft, setReplyDraft, waiting } from "./attention";
import { toasts } from "./toast";

const item = (id: string, over: Partial<AttentionItem> = {}): AttentionItem => ({
  id,
  kind: "question",
  agentId: "marta",
  conversationId: "c1",
  title: id,
  createdAt: "2026-12-10T10:00:00.000Z",
  path: "/chat/c1",
  ...over,
});

const approval = item("approval:a1", { kind: "approval", approval: { id: "a1" } });

/** A hub that lists `list`, records what is posted to it and fails the paths in `broken`. */
const hub = {
  list: [] as AttentionItem[],
  posted: [] as Array<{ path: string; body: unknown }>,
  broken: new Set<string>(),
  /** Answers to GET /api/attention wait here until released (the oldest first). */
  held: undefined as Array<() => void> | undefined,
};

beforeEach(() => {
  vi.useFakeTimers();
  hub.list = [];
  hub.posted = [];
  hub.broken = new Set();
  hub.held = undefined;
  vi.stubGlobal("fetch", async (path: string, init: { method?: string; body?: string }) => {
    if ((init.method ?? "GET") === "GET") {
      const items = hub.list;
      if (hub.held) await new Promise<void>((r) => hub.held!.push(r));
      return new Response(JSON.stringify({ items }), { status: 200 });
    }
    hub.posted.push({ path, body: JSON.parse(init.body ?? "{}") });
    if (hub.broken.has(path)) return new Response(JSON.stringify({ error: "the hub said no" }), { status: 409 });
    return new Response("{}", { status: 200 });
  });
});

afterEach(() => {
  clearAttention();
  toasts.set([]);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the list of what waits", () => {
  it("is not there until the hub's list is in; the count is the hub's until then", async () => {
    expect(attention.get()).toBeNull();
    hubCount(3);
    expect(waiting.get()).toBe(3);
    hub.list = [approval, item("question:m1", { conversationId: "c2" })];
    await refreshAttention();
    expect(attention.get()).toEqual(hub.list);
    expect(waiting.get()).toBe(2);
    // From now on the list counts, whatever number comes beside it.
    hubCount(9);
    expect(waiting.get()).toBe(2);
    expect(itemsFor("c2").map((i) => i.id)).toEqual(["question:m1"]);
  });

  it("keeps what it shows when the hub cannot be asked", async () => {
    hub.list = [approval];
    await refreshAttention();
    vi.stubGlobal("fetch", async () => new Response("nope", { status: 500 }));
    await refreshAttention();
    expect(attention.get()).toEqual([approval]);
  });

  it("never lets an older answer replace a newer one", async () => {
    hub.held = [];
    hub.list = [approval];
    const older = refreshAttention();
    hub.list = [];
    const newer = refreshAttention();
    await vi.advanceTimersByTimeAsync(0);
    // The newer request is answered first, the older one after it.
    hub.held[1]();
    await newer;
    hub.held[0]();
    await older;
    expect(attention.get()).toEqual([]);
  });
});

describe("an answer", () => {
  beforeEach(async () => {
    hub.list = [approval, item("question:m1", { messageId: "m1", options: ["Yes", "No"], reply: true })];
    await refreshAttention();
  });

  it("takes the item away at once and goes to the route of its kind", async () => {
    const sent = answerApproval(approval, "approve", true);
    expect(attention.get()!.map((i) => i.id)).toEqual(["question:m1"]);
    expect(waiting.get()).toBe(1);
    expect(await sent).toBe(true);
    expect(hub.posted).toEqual([{ path: "/api/approvals/a1", body: { decision: "approve", remember: true } }]);
  });

  it("a yes that lets the task read any site says so", async () => {
    await answerApproval(approval, "approve", false, true);
    expect(hub.posted).toEqual([{ path: "/api/approvals/a1", body: { decision: "approve", remember: false, readWeb: true } }]);
  });

  it("keeps the item away while the hub still lists it for a moment, and shows it again if the hub keeps it", async () => {
    await answerApproval(approval, "deny");
    // Something else changed and the list is read again before the hub has taken the answer.
    await refreshAttention();
    expect(attention.get()!.map((i) => i.id)).toEqual(["question:m1"]);
    // The hub never took it: after the grace it is back.
    await vi.advanceTimersByTimeAsync(6000);
    expect(attention.get()!.map((i) => i.id)).toEqual(["approval:a1", "question:m1"]);
  });

  it("that did not go through is said, and the hub's list comes back", async () => {
    hub.broken.add("/api/approvals/a1");
    expect(await answerApproval(approval, "approve")).toBe(false);
    expect(attention.get()!.map((i) => i.id)).toEqual(["approval:a1", "question:m1"]);
    expect(waiting.get()).toBe(2);
    expect(toasts.get()).toHaveLength(1);
    expect(toasts.get()[0]).toMatchObject({ kind: "error" });
    expect(toasts.get()[0].text).toContain("the hub said no");
  });

  it("with a quick reply is chosen on the question's message", async () => {
    await chooseOption(attention.get()![1], "No");
    expect(hub.posted).toEqual([{ path: "/api/messages/m1/choose", body: { index: 1 } }]);
  });

  it("in words is the person's message in the item's chat, and the words are kept until it went through", async () => {
    const question = attention.get()![1];
    setReplyDraft(question.id, "Do it tomorrow");
    hub.broken.add("/api/conversations/c1/messages");
    expect(await answerReply(question, " Do it tomorrow ")).toBe(false);
    expect(replyDraft(question.id)).toBe("Do it tomorrow");
    hub.broken.clear();
    expect(await answerReply(question, "Do it tomorrow")).toBe(true);
    expect(hub.posted.at(-1)).toEqual({ path: "/api/conversations/c1/messages", body: { text: "Do it tomorrow" } });
    expect(replyDraft(question.id)).toBe("");
  });

  it("without words sends nothing", async () => {
    expect(await answerReply(attention.get()![1], "   ")).toBe(false);
    expect(hub.posted).toEqual([]);
    expect(attention.get()).toHaveLength(2);
  });
});

describe("each kind's own answer", () => {
  it("a notification's question is answered in its chat, and with that it is done", async () => {
    await answerReply(item("notice:n_7", { kind: "notice", reply: true }), "Yes, go on");
    expect(hub.posted).toEqual([
      { path: "/api/conversations/c1/messages", body: { text: "Yes, go on" } },
      { path: "/api/inbox/done", body: { ids: ["n_7"] } },
    ]);
  });

  it("a notification's question is put away without an answer; nothing else can be", async () => {
    const notice = item("notice:n_8", { kind: "notice", reply: true });
    hub.list = [notice, approval];
    await refreshAttention();
    expect(await putAway(notice)).toBe(true);
    expect(hub.posted).toEqual([{ path: "/api/inbox/done", body: { ids: ["n_8"] } }]);
    expect(attention.get()).toEqual([approval]);
    expect(await putAway(approval)).toBe(false);
    expect(hub.posted).toHaveLength(1);
    expect(attention.get()).toEqual([approval]);
  });

  it("an agent's quick replies are tapped on their message, or put away there with no answer", async () => {
    const asked = item("question:m_5", { messageId: "m_5", options: ["Tea", "Coffee"], reply: true });
    const other = item("question:m_6", { messageId: "m_6", options: ["Yes", "No"], reply: true });
    hub.list = [asked, other, approval];
    await refreshAttention();
    expect(await chooseOption(asked, "Coffee")).toBe(true);
    expect(await putAway(other)).toBe(true);
    expect(hub.posted).toEqual([
      { path: "/api/messages/m_5/choose", body: { index: 1 } },
      { path: "/api/messages/m_6/dismiss", body: {} },
    ]);
    expect(attention.get()).toEqual([approval]);
    // A question with no message of its own has nothing to put away.
    expect(await putAway(item("question:c9", { reply: true }))).toBe(false);
    expect(hub.posted).toHaveLength(2);
  });

  it("a gate is approved on its task; words go to its chat and send the work back", async () => {
    const gate = item("task:t1", { kind: "task", taskId: "t1", gate: true, reply: true });
    await approveGate(gate);
    await answerReply(gate, "The header is still wrong");
    expect(hub.posted).toEqual([
      { path: "/api/tasks/t1/flow", body: { action: "approve" } },
      { path: "/api/conversations/c1/messages", body: { text: "The header is still wrong" } },
    ]);
  });

  it("held work is approved as it stands: its open decisions and unshown lines of done go with it", async () => {
    await confirmAll(item("task:t1", { kind: "task", taskId: "t1", held: true, reply: true }));
    expect(hub.posted).toEqual([{ path: "/api/tasks/t1/flow", body: { action: "approve" } }]);
  });

  it("a task stopped at its budget goes on or stays stopped, by the button", async () => {
    const paused = item("task:t2", { kind: "task", taskId: "t2", budget: { spent: 5.2, cap: 5, step: 5 }, reply: true });
    await answerBudget(paused, "extend");
    await answerBudget(paused, "stop");
    expect(hub.posted).toEqual([
      { path: "/api/tasks/t2/budget", body: { action: "extend" } },
      { path: "/api/tasks/t2/budget", body: { action: "stop" } },
    ]);
  });

  it("a decision goes to its task, never to the chat: the agent's pick as it is, anything else as the person's answer", async () => {
    const decision = item("decision:t1:d1", { kind: "decision", taskId: "t1", decision: { id: "d1", assumed: "Postgres" }, options: ["Postgres", "SQLite"], reply: true });
    await chooseOption(decision, "Postgres");
    await chooseOption(decision, "SQLite");
    await answerReply(decision, "Use the one staging has");
    await answerDecision(decision);
    expect(hub.posted).toEqual([
      { path: "/api/tasks/t1/decisions/d1", body: {} },
      { path: "/api/tasks/t1/decisions/d1", body: { answer: "SQLite" } },
      { path: "/api/tasks/t1/decisions/d1", body: { answer: "Use the one staging has" } },
      { path: "/api/tasks/t1/decisions/d1", body: {} },
    ]);
  });
});
