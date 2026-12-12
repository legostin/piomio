import { describe, expect, it } from "vitest";
import type { AttentionItem } from "@piomio/shared";
import { arrivals, canPutAway, decisionOptions, dockView, hitHref, interrupts, laterLine, messageInSearch, nextWaitingPath, noticeOf, pastKeys, putAwayRoute, searchWithoutMessage, snippetParts, titleWithCount, waitingByRow, waitingCount } from "./attention";

const item = (id: string, over: Partial<AttentionItem> = {}): AttentionItem => ({
  id,
  kind: "question",
  agentId: "marta",
  conversationId: `c_${id}`,
  title: id,
  createdAt: "2026-12-10T10:00:00.000Z",
  path: `/chat/c_${id}`,
  ...over,
});

const none: ReadonlySet<string> = new Set();

describe("the floating card", () => {
  const a = item("a");
  const b = item("b");
  const c = item("c");

  it("shows the item that has waited longest", () => {
    expect(dockView([a, b, c], { hidden: none, onScreen: none })).toEqual({ list: [a, b, c], index: 0 });
  });

  it("leaves out an item whose own task page is open: its work or its review", () => {
    const gate = { ...item("g"), taskId: "t_1", path: "/projects/p_1/t_1/review/rv_1" };
    expect(dockView([gate, b], { hidden: none, onScreen: none, loc: "/projects/p_1/t_1" }).list).toEqual([b]);
    expect(dockView([gate, b], { hidden: none, onScreen: none, loc: "/projects/p_1/t_1/review/rv_1" }).list).toEqual([b]);
    expect(dockView([gate, b], { hidden: none, onScreen: none, loc: "/projects/p_1/t_2" }).list).toEqual([gate, b]);
  });

  it("leaves out what was closed here and what is in a chat on screen", () => {
    const v = dockView([a, b, c], { hidden: new Set(["a"]), onScreen: new Set(["c_c"]) });
    expect(v.list).toEqual([b]);
    expect(v.index).toBe(0);
  });

  it("stays on its item when another one arrives before it", () => {
    const early = item("early");
    expect(dockView([early, a, b], { hidden: none, onScreen: none, current: "b", was: 1 }).index).toBe(2);
  });

  it("moves to the item that took the answered one's place, or the last one", () => {
    expect(dockView([a, c], { hidden: none, onScreen: none, current: "b", was: 1 }).index).toBe(1);
    expect(dockView([a], { hidden: none, onScreen: none, current: "b", was: 1 }).index).toBe(0);
    expect(dockView([], { hidden: none, onScreen: none, current: "b", was: 1 })).toEqual({ list: [], index: 0 });
  });

  it("never comes up for a decision: the agent went on without it", () => {
    const d = item("d", { kind: "decision", decision: { id: "d1", assumed: "Postgres" }, options: ["Postgres", "SQLite"] });
    expect(dockView([d, a], { hidden: none, onScreen: none }).list).toEqual([a]);
  });
});

describe("what is new on the list", () => {
  it("is nothing on the first list, then what was not there before", () => {
    const a = item("a");
    const b = item("b");
    expect(arrivals(undefined, [a, b])).toEqual([]);
    expect(arrivals(new Set(["a"]), [a, b])).toEqual([b]);
    expect(arrivals(new Set(["a", "b"]), [a])).toEqual([]);
  });
});

describe("the sidebar's marks", () => {
  it("counts a group chat's items on its row and the rest on their agent's", () => {
    const items = [
      item("1", { agentId: "marta", conversationId: "dlg_marta" }),
      item("2", { agentId: "marta", conversationId: "c_task", taskId: "t1" }),
      item("3", { agentId: "leo", conversationId: "g_launch" }),
    ];
    const rows = waitingByRow(items, new Set(["g_launch"]));
    expect([...rows.agents]).toEqual([["marta", 2]]);
    expect([...rows.groups]).toEqual([["g_launch", 1]]);
  });
});

describe("next waiting", () => {
  const items = [item("a", { path: "/agent/marta" }), item("b", { path: "/tasks/t1" }), item("c", { path: "/agent/marta" })];

  it("opens the chat of what has waited longest", () => {
    expect(nextWaitingPath(items, "/")).toBe("/agent/marta");
  });

  it("goes on to the next chat from one that has something waiting, round and round", () => {
    expect(nextWaitingPath(items, "/agent/marta")).toBe("/tasks/t1");
    expect(nextWaitingPath(items, "/tasks/t1")).toBe("/agent/marta");
  });

  it("knows the default agent's dialog by its own address", () => {
    // Only Marta's dialog has something, Marta is the default agent and her dialog is open at "/": nowhere to go.
    expect(nextWaitingPath([items[0]], "/", "marta")).toBeUndefined();
    expect(nextWaitingPath(items, "/", "marta")).toBe("/tasks/t1");
    expect(nextWaitingPath(items, "/tasks/t1", "marta")).toBe("/");
    expect(nextWaitingPath(items, "/agent/marta", "marta")).toBe("/tasks/t1");
  });

  it("leads nowhere when nothing waits, or only in the chat that is open", () => {
    expect(nextWaitingPath([], "/")).toBeUndefined();
    expect(nextWaitingPath([items[1]], "/tasks/t1")).toBeUndefined();
  });
});

describe("an item's parts", () => {
  it("names the notification a notice speaks for", () => {
    expect(noticeOf(item("notice:n_42", { kind: "notice" }))).toBe("n_42");
    expect(noticeOf(item("question:m1"))).toBeUndefined();
  });

  it("lists a decision's options with the agent's own pick first", () => {
    expect(decisionOptions({ options: ["SQLite", "Postgres", "MySQL"], decision: { id: "d", assumed: "Postgres" } })).toEqual(["Postgres", "SQLite", "MySQL"]);
    // The pick is listed even when the options forgot it.
    expect(decisionOptions({ options: ["SQLite"], decision: { id: "d", assumed: "Postgres" } })).toEqual(["Postgres", "SQLite"]);
  });
});

describe("a found message's snippet", () => {
  it("is cut by its marks", () => {
    expect(snippetParts("the launch plan is ready", [[4, 10], [19, 24]])).toEqual([
      { text: "the ", mark: false },
      { text: "launch", mark: true },
      { text: " plan is ", mark: false },
      { text: "ready", mark: true },
    ]);
  });

  it("is whole without marks, and all marked when one covers it", () => {
    expect(snippetParts("plain", [])).toEqual([{ text: "plain", mark: false }]);
    expect(snippetParts("all", [[0, 3]])).toEqual([{ text: "all", mark: true }]);
    expect(snippetParts("", [[0, 3]])).toEqual([]);
  });

  it("takes marks in order and never repeats or loses a letter when they overlap or run past the end", () => {
    const parts = snippetParts("abcdefgh", [[5, 99], [1, 4], [2, 6], [-3, 1]]);
    expect(parts.map((p) => p.text).join("")).toBe("abcdefgh");
    expect(parts).toEqual([
      { text: "a", mark: true },
      { text: "bcd", mark: true },
      { text: "ef", mark: true },
      { text: "gh", mark: true },
    ]);
  });

  it("counts in UTF-16 units, as the hub does", () => {
    // The first letter is outside the basic plane: two units.
    expect(snippetParts("\u{1D4B3} plan", [[3, 7]])).toEqual([
      { text: "\u{1D4B3} ", mark: false },
      { text: "plan", mark: true },
    ]);
  });
});

describe("a found message's address", () => {
  it("names the message in the chat's address", () => {
    expect(hitHref({ path: "/agent/marta", messageId: "msg 1" })).toBe("/agent/marta?m=msg%201");
  });

  it("is read by the chat and taken out again, keeping the rest", () => {
    expect(messageInSearch("m=msg_1&x=1")).toBe("msg_1");
    expect(messageInSearch("x=1")).toBeUndefined();
    expect(searchWithoutMessage("m=msg_1&x=1")).toBe("x=1");
    expect(searchWithoutMessage("m=msg_1")).toBe("");
  });
});

describe("the page's title", () => {
  it("carries the count in front while something waits", () => {
    expect(titleWithCount("Piomio", 3)).toBe("(3) Piomio");
    expect(titleWithCount("(3) Piomio", 1)).toBe("(1) Piomio");
    expect(titleWithCount("(1) Piomio", 0)).toBe("Piomio");
    expect(titleWithCount("Piomio", 250)).toBe("(99+) Piomio");
    expect(titleWithCount("(99+) Piomio", 0)).toBe("Piomio");
  });
});

describe("an Earlier row", () => {
  it("says its kind and how it ended, and where the answer came from when the page has a word for that", async () => {
    const { pastKeys } = await import("./attention");
    expect(pastKeys({ kind: "approval", outcome: "allowed", via: "phone" })).toEqual({ kind: "inbox.earlier.kind.approval", outcome: "inbox.earlier.outcome.allowed", via: "inbox.earlier.via.phone" });
    expect(pastKeys({ kind: "question", outcome: "timed_out" })).toEqual({ kind: "inbox.earlier.kind.question", outcome: "inbox.earlier.outcome.timed_out" });
    // A channel the page has no word for is not shown as a raw id.
    expect(pastKeys({ kind: "question", outcome: "answered", via: "matrix" })).toEqual({ kind: "inbox.earlier.kind.question", outcome: "inbox.earlier.outcome.answered" });
  });

  it("has every kind, outcome and surface in both catalogs", async () => {
    const en = (await import("../i18n/en")).default;
    const ru = (await import("../i18n/ru")).default;
    const keys = [
      "inbox.earlier",
      ...["approval", "question", "task", "secret", "notice", "decision", "goal"].map((k) => `inbox.earlier.kind.${k}`),
      ...["allowed", "denied", "answered", "done", "expired", "timed_out", "withdrawn"].map((k) => `inbox.earlier.outcome.${k}`),
      ...["web", "phone", "telegram", "console"].map((k) => `inbox.earlier.via.${k}`),
    ];
    for (const k of keys) {
      expect((en as Record<string, string>)[k], k).toBeTruthy();
      expect((ru as Record<string, string>)[k], k).toBeTruthy();
    }
  });
});

describe("quiet rows", () => {
  const stop = item("stop:ap_1", { kind: "stop", quiet: true, stop: { id: "ap_1", rule: "money", reason: "It would spend money" } });
  const stall = item("stall:t_1", { kind: "stall", quiet: true, taskId: "t_1", path: "/tasks/t_1" });
  const ask = item("q");

  it("never come up by themselves: no floating card, no system notification", () => {
    expect(interrupts(stop)).toBe(false);
    expect(interrupts(stall)).toBe(false);
    expect(interrupts(ask)).toBe(true);
    expect(interrupts(item("d", { kind: "decision" }))).toBe(false);
    expect(dockView([stop, stall, ask], { hidden: none, onScreen: none }).list).toEqual([ask]);
    expect(arrivals(new Set(), [stop, stall, ask]).filter(interrupts)).toEqual([ask]);
  });

  it("count only when the person can act: a stopped action does, a wait for a brain does not", () => {
    expect(waitingCount([stop, stall, ask])).toBe(2);
    expect(waitingCount([stall])).toBe(0);
    const rows = waitingByRow([stop, stall, ask, { ...stall, id: "stall:t_2", agentId: "otto" }], none);
    expect(rows.agents.get("marta")).toBe(2);
    expect(rows.agents.has("otto")).toBe(false);
  });

  it("are not where “next waiting” leads when nothing there is answered", () => {
    expect(nextWaitingPath([stall], "/")).toBeUndefined();
    expect(nextWaitingPath([stall, ask], "/")).toBe("/chat/c_q");
    expect(nextWaitingPath([stop], "/")).toBe("/chat/c_stop:ap_1");
  });

  it("are put away with Done, each kind by its own route", () => {
    expect(canPutAway(stop)).toBe(true);
    expect(canPutAway(stall)).toBe(true);
    expect(canPutAway(item("a", { kind: "approval" }))).toBe(false);
    expect(putAwayRoute(stop)).toEqual({ path: "/api/attention/stop%3Aap_1/done", body: {} });
    expect(putAwayRoute(item("notice:n_1", { kind: "notice" }))).toEqual({ path: "/api/inbox/done", body: { ids: ["n_1"] } });
    expect(putAwayRoute(item("question:m_1", { messageId: "m_1" }))).toEqual({ path: "/api/messages/m_1/dismiss", body: {} });
    expect(putAwayRoute(item("a", { kind: "approval" }))).toBeUndefined();
  });

  it("have their words in “Earlier”", () => {
    expect(pastKeys({ kind: "stop", outcome: "allowed", via: "web" })).toEqual({ kind: "inbox.earlier.kind.stop", outcome: "inbox.earlier.outcome.allowed", via: "inbox.earlier.via.web" });
  });
});

describe("put off with “Later”", () => {
  it("says how many were put off and when the first is back", () => {
    expect(laterLine([])).toBeUndefined();
    expect(laterLine([{ until: "2026-12-13T08:00:00.000Z" }, { until: "2026-12-12T19:30:00.000Z" }])).toEqual({ n: 2, next: "2026-12-12T19:30:00.000Z" });
  });
});
