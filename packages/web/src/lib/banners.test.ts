import { describe, expect, it } from "vitest";
import type { AttentionItem } from "@piomio/shared";
import { answerPlan, atItem, bannerAsk, bannerEvent, bannerLinks, bannerNote, handsOver, newNonce, nextHandOver, type Handed } from "./banners";

const item = (o: Partial<AttentionItem> & { id: string }): AttentionItem => ({ kind: "question", agentId: "desk", conversationId: "c_1", title: "Tea or coffee?", createdAt: "2026-12-12T10:00:00Z", path: "/agent/desk", ...o });
const approval = item({ id: "approval:apr_1", kind: "approval", title: "Run the tests", approval: { id: "apr_1" } });
const question = item({ id: "question:m_1", messageId: "m_1", options: ["Tea", "Coffee"], reply: true });
const task = item({ id: "task:t_1", kind: "task", taskId: "t_1", title: "Window or aisle?", reply: true, path: "/tasks/t_1" });
const decision = item({ id: "decision:d_1", kind: "decision", taskId: "t_1", options: ["A", "B"], decision: { id: "d_1", assumed: "A" } });
const app = { scheme: "piomio", test: false, overlayTitleBar: true, pio: false };
const names = { agentName: (id: string) => (id === "desk" ? "Desk" : id), looking: () => false };
const NONCE = "0123456789abcdef0123456789abcdef";

describe("the page hands the app what waits", () => {
  it("only from the app's hub window, in an app that takes it", () => {
    expect(handsOver(undefined)).toBe(false);
    expect(handsOver(app)).toBe(false);
    expect(handsOver({ ...app, banners: "k".repeat(43) })).toBe(true);
    expect(handsOver({ ...app, banners: "k".repeat(43), solo: true })).toBe(false);
    expect(handsOver({ ...app, banners: "k".repeat(43), pio: true })).toBe(false);
  });

  it("reads what an item's banner offers as the hub does", () => {
    expect(bannerAsk(approval)).toEqual({ kind: "approval", approval: "apr_1" });
    expect(bannerAsk(question)).toEqual({ kind: "choices", message: "m_1", conversation: "c_1", options: ["Tea", "Coffee"] });
    expect(bannerAsk(task)).toEqual({ kind: "reply", conversation: "c_1" });
    expect(bannerAsk(decision)).toBeUndefined();
    expect(bannerAsk(item({ id: "notice:n_1", kind: "notice" }))).toBeUndefined();
    // Quick replies without their message cannot be tapped from a banner: a typed answer still can.
    expect(bannerAsk(item({ id: "question:x", options: ["Tea"], reply: true }))).toEqual({ kind: "reply", conversation: "c_1" });
  });

  it("writes an item as its banner", () => {
    expect(bannerNote(approval, names.agentName)).toEqual({ id: "approval:apr_1", title: "Desk", body: "Run the tests", path: "/agent/desk", ask: { kind: "approval", approval: "apr_1" } });
    expect(bannerNote(item({ id: "question:q", body: "Both are fresh." }), names.agentName)).toEqual({ id: "question:q", title: "Desk", body: "Tea or coffee?\nBoth are fresh.", path: "/agent/desk" });
    const long = bannerNote(item({ id: "question:m_2", messageId: "m_2", title: "é".repeat(900), options: ["o".repeat(500), "No"] }), () => "");
    expect(long.title).toBe("desk");
    expect(long.body).toHaveLength(400);
    expect(long.body.endsWith("…")).toBe(true);
    expect(long.ask).toMatchObject({ kind: "choices", options: ["o".repeat(120), "No"] });
  });

  it("knows the page an item is on", () => {
    expect(atItem(task, "/tasks/t_1")).toBe(true);
    expect(atItem(task, "/tasks/t_1?m=m_3")).toBe(true);
    expect(atItem(task, "/tasks/t_2")).toBe(false);
    // The default agent's dialog is "/".
    expect(atItem(approval, "/", "desk")).toBe(true);
    expect(atItem(approval, "/agent/desk", "desk")).toBe(true);
    expect(atItem(approval, "/", "other")).toBe(false);
  });

  it("hands over nothing new for what already waited, only how much", () => {
    const first = nextHandOver({ shown: new Set() }, [approval, task], names);
    expect(first.send).toEqual({ show: [], clear: [], count: 2 });
    expect(first.now).toEqual({ known: new Set(["approval:apr_1", "task:t_1"]), shown: new Set(), count: 2 });
    // The same list again: the app has it all.
    expect(nextHandOver(first.now, [approval, task], names).send).toBeUndefined();
  });

  it("shows what starts waiting, and takes it back when it goes", () => {
    let was: Handed = nextHandOver({ shown: new Set() }, [], names).now;
    const arrived = nextHandOver(was, [approval, decision], names);
    // A decision holds nobody up: it counts, with no banner.
    expect(arrived.send).toEqual({ show: [bannerNote(approval, names.agentName)], clear: [], count: 2 });
    expect([...arrived.now.shown]).toEqual(["approval:apr_1"]);
    was = arrived.now;
    const more = nextHandOver(was, [approval, decision, question], names);
    expect(more.send?.show.map((n) => n.id)).toEqual(["question:m_1"]);
    was = more.now;
    const answered = nextHandOver(was, [decision, question], names);
    expect(answered.send).toEqual({ show: [], clear: ["approval:apr_1"], count: 2 });
    expect([...answered.now.shown]).toEqual(["question:m_1"]);
    // A decision that goes had no banner to take back, but the count changes.
    expect(nextHandOver(answered.now, [question], names).send).toEqual({ show: [], clear: [], count: 1 });
  });

  it("shows no banner for what the person is looking at", () => {
    const was = nextHandOver({ shown: new Set() }, [], names).now;
    const seen = nextHandOver(was, [approval, task], { ...names, looking: (i) => i.id === "task:t_1" });
    expect(seen.send?.show.map((n) => n.id)).toEqual(["approval:apr_1"]);
    expect(seen.send?.count).toBe(2);
    // Seen once, it is not news later either.
    expect(nextHandOver(seen.now, [approval, task], names).send).toBeUndefined();
  });

  it("says the count again when the app lost it", () => {
    const was = nextHandOver(nextHandOver({ shown: new Set() }, [approval], names).now, [approval], names).now;
    expect(nextHandOver({ ...was, count: undefined }, [approval], names).send).toEqual({ show: [], clear: [], count: 1 });
  });

  it("writes the links for the app: its key, the nonce, a few banners each", () => {
    const withKey = { ...app, banners: "key-1_2" };
    const one = bannerLinks(withKey, NONCE, { show: [], clear: [], count: 0 });
    expect(one).toEqual([`piomio://banners?key=key-1_2&d=${encodeURIComponent(JSON.stringify({ nonce: NONCE, count: 0 }))}`]);
    const read = (link: string) => JSON.parse(new URL(link).searchParams.get("d")!);
    const notes = Array.from({ length: 9 }, (_, i) => bannerNote(item({ id: `question:m_${i}`, title: "Olá & <b>" }), names.agentName));
    const links = bannerLinks({ ...withKey, scheme: "piomio-test" }, NONCE, { show: notes, clear: ["approval:apr_1"], count: 9 });
    expect(links).toHaveLength(3);
    expect(links.every((l) => l.startsWith("piomio-test://banners?key=key-1_2&d="))).toBe(true);
    expect(links.map((l) => read(l).show.length)).toEqual([4, 4, 1]);
    expect(read(links[0])).toMatchObject({ nonce: NONCE, count: 9, clear: ["approval:apr_1"] });
    expect(read(links[1]).clear).toBeUndefined();
    expect(read(links[2]).show[0]).toEqual(notes[8]);
    // Only taking banners back.
    expect(read(bannerLinks(withKey, NONCE, { show: [], clear: ["a:1"], count: 0 })[0])).toEqual({ nonce: NONCE, count: 0, clear: ["a:1"] });
  });

  it("makes a nonce the app takes", () => {
    const n = newNonce((b) => void b.fill(171));
    expect(n).toBe("ab".repeat(16));
    expect(newNonce()).toMatch(/^[0-9a-f]{32}$/);
    expect(newNonce()).not.toBe(newNonce());
  });
});

describe("the app's word about a banner", () => {
  it("is read, and anything else is not", () => {
    expect(bannerEvent({ type: "answer", id: "approval:apr_1", nonce: NONCE, action: "approve", path: "/agent/desk" })).toEqual({ type: "answer", id: "approval:apr_1", nonce: NONCE, action: "approve", path: "/agent/desk" });
    expect(bannerEvent({ type: "answer", id: "q", nonce: NONCE, action: "choose", index: 1, extra: true })).toEqual({ type: "answer", id: "q", nonce: NONCE, action: "choose", index: 1 });
    expect(bannerEvent({ type: "answer", id: "q", nonce: NONCE, action: "reply", text: "Later" })).toEqual({ type: "answer", id: "q", nonce: NONCE, action: "reply", text: "Later" });
    expect(bannerEvent({ type: "failed", id: "n_1", message: "Approval not found" })).toEqual({ type: "failed", id: "n_1", message: "Approval not found" });
    expect(bannerEvent({ type: "failed", id: "n_1" })).toEqual({ type: "failed", id: "n_1" });
    expect(bannerEvent({ type: "feed", from: "hub" })).toEqual({ type: "feed", from: "hub" });
    expect(bannerEvent({ type: "feed", from: "page" })).toEqual({ type: "feed", from: "page" });
    for (const odd of [null, "answer", 7, {}, { type: "feed" }, { type: "feed", from: "x" }, { type: "failed" }, { type: "failed", id: "" }, { type: "answer", id: "q", action: "approve" }, { type: "answer", id: "q", nonce: NONCE, action: "run" }, { type: "answer", nonce: NONCE, action: "approve" }, { type: "notifications", state: "allowed" }]) {
      expect(bannerEvent(odd), JSON.stringify(odd)).toBeUndefined();
    }
  });

  it("answers an item on the page's own list, as that item offers", () => {
    const list = [approval, question, task, decision];
    const e = (o: object) => ({ type: "answer" as const, nonce: NONCE, ...o }) as never;
    expect(answerPlan(e({ id: "approval:apr_1", action: "approve" }), list, NONCE)).toEqual({ do: "approval", item: approval, decision: "approve" });
    expect(answerPlan(e({ id: "approval:apr_1", action: "deny" }), list, NONCE)).toEqual({ do: "approval", item: approval, decision: "deny" });
    expect(answerPlan(e({ id: "question:m_1", action: "choose", index: 1 }), list, NONCE)).toEqual({ do: "choose", item: question, option: "Coffee" });
    expect(answerPlan(e({ id: "question:m_1", action: "reply", text: "  Water  " }), list, NONCE)).toEqual({ do: "reply", item: question, text: "Water" });
    expect(answerPlan(e({ id: "task:t_1", action: "reply", text: "Aisle" }), list, NONCE)).toEqual({ do: "reply", item: task, text: "Aisle" });
  });

  it("refuses a banner that is not this page's own", () => {
    const e = { type: "answer" as const, id: "approval:apr_1", nonce: "f".repeat(32), action: "approve" as const, path: "/agent/other" };
    // Somebody else's nonce: nothing is answered, and the person is shown the item where the page has it.
    expect(answerPlan(e, [approval], NONCE)).toEqual({ refuse: "foreign", path: "/agent/desk" });
    expect(answerPlan({ ...e, id: "approval:apr_9" }, [approval], NONCE)).toEqual({ refuse: "foreign", path: "/agent/other" });
    expect(answerPlan({ ...e, nonce: "" }, [approval], NONCE)).toEqual({ refuse: "foreign", path: "/agent/desk" });
  });

  it("refuses what no longer waits or what the item does not offer", () => {
    const e = (o: object) => ({ type: "answer" as const, nonce: NONCE, ...o }) as never;
    expect(answerPlan(e({ id: "approval:apr_1", action: "approve", path: "/agent/desk" }), [question], NONCE)).toEqual({ refuse: "gone", path: "/agent/desk" });
    expect(answerPlan(e({ id: "approval:apr_1", action: "approve" }), [], NONCE)).toEqual({ refuse: "gone" });
    for (const odd of [
      { id: "question:m_1", action: "approve" },
      { id: "approval:apr_1", action: "reply", text: "yes" },
      { id: "approval:apr_1", action: "choose", index: 0 },
      { id: "question:m_1", action: "choose", index: 2 },
      { id: "question:m_1", action: "choose", index: -1 },
      { id: "question:m_1", action: "choose" },
      { id: "question:m_1", action: "reply", text: "   " },
      { id: "task:t_1", action: "choose", index: 0 },
      // A decision is answered in the app, never from a banner.
      { id: "decision:d_1", action: "choose", index: 0 },
      { id: "decision:d_1", action: "reply", text: "B" },
    ]) {
      expect(answerPlan(e(odd), [approval, question, task, decision], NONCE), JSON.stringify(odd)).toMatchObject({ refuse: "gone" });
    }
  });
});
