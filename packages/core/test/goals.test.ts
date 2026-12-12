// Goals of proactive agents (goals/): what starts when (autonomy, slots, due times, reflections), what a session's
// report and its silence do, who may start which goal (explore/act, full autonomy, the person's words, outside
// content), the daily budget, and how an explore goal's session runs read-only.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentDef, Task } from "@piomio/shared";
import { autonomyWidens, newId, normalizeAutonomy, parseDelay, UNRESTRICTED_PROFILE } from "@piomio/shared";
import { openDb, type Db } from "../src/db.ts";
import { EventBus } from "../src/bus.ts";
import { Store } from "../src/store.ts";
import { AuditLog } from "../src/audit.ts";
import { GoalStore } from "../src/goals/store.ts";
import { GoalEngine, MAX_MISSES, REFLECT } from "../src/goals/engine.ts";
import { decide } from "../src/policy/engine.ts";

const agent = (id: string, extra: Partial<AgentDef> = {}): AgentDef =>
  ({ id, name: id, description: "", brains: [], initiative: 1, tools: ["*"], skills: [], policyProfile: "default", budget: { backgroundRunsPerDay: 30 }, prompt: "", source: "builtin", ...extra }) as AgentDef;

describe("goal helpers", () => {
  it("reads delays the way agents write them", () => {
    expect(parseDelay("30m")).toBe(30 * 60_000);
    expect(parseDelay("2h")).toBe(2 * 3600_000);
    expect(parseDelay("1d")).toBe(86_400_000);
    expect(parseDelay("1h30m")).toBe(90 * 60_000);
    expect(parseDelay("45")).toBe(45 * 60_000);
    expect(parseDelay("2 hours")).toBe(2 * 3600_000);
    expect(parseDelay("soon")).toBeUndefined();
    expect(parseDelay("3h then 2d")).toBeUndefined();
    expect(parseDelay("90d")).toBe(30 * 86_400_000);
  });

  it("clamps autonomy and knows when a change gives more room", () => {
    expect(normalizeAutonomy({ mode: "full", dailyUsd: 1e6, parallel: 9 })).toEqual({ mode: "full", dailyUsd: 500, parallel: 3 });
    expect(normalizeAutonomy({ mode: "sideways" as never, dailyUsd: -1, parallel: 0 })).toEqual({ mode: "off", dailyUsd: 10, parallel: 2 });
    const base = { mode: "goals" as const, dailyUsd: 3, parallel: 2 };
    expect(autonomyWidens(base, { ...base, mode: "full" })).toBe(true);
    expect(autonomyWidens(base, { ...base, dailyUsd: 4 })).toBe(true);
    expect(autonomyWidens(base, { ...base, parallel: 3 })).toBe(true);
    expect(autonomyWidens(base, { ...base, mode: "off", dailyUsd: 10 })).toBe(true);
    expect(autonomyWidens(base, { mode: "off", dailyUsd: 1, parallel: 1 })).toBe(false);
  });
});

describe("the goals engine", () => {
  let db: Db;
  let bus: EventBus;
  let store: Store;
  let goals: GoalStore;
  let engine: GoalEngine;
  let created: Task[];
  let cancelled: string[];
  const team = new Map<string, AgentDef>();

  beforeEach(() => {
    db = openDb(":memory:");
    bus = new EventBus();
    store = new Store(db, bus);
    goals = new GoalStore(db, bus);
    created = [];
    cancelled = [];
    team.clear();
    team.set("scout", agent("scout"));
    team.set("bold", agent("bold", { policyProfile: UNRESTRICTED_PROFILE }));
    engine = new GoalEngine({
      goals,
      store,
      bus,
      audit: new AuditLog(db),
      agents: { list: () => [...team.values()], get: (id) => team.get(id) },
      timezone: () => "UTC",
      createTask: (t) => {
        const task = store.createTask({ ...t });
        created.push(task);
        return task;
      },
      cancelTask: (id) => {
        cancelled.push(id);
        store.updateTask(id, { status: "cancelled" });
      },
      activity: () => [],
      agentName: (id) => id,
    });
    engine.start();
  });

  afterEach(() => engine.stop());

  const dialog = (id: string) => store.agentConversation(id);
  const sessions = (goalId?: string) => created.filter((t) => (goalId ? t.goalId === goalId : t.goalId !== REFLECT));
  const reflections = () => created.filter((t) => t.goalId === REFLECT);
  const spend = (taskId: string, usd: number) =>
    db.prepare("insert into spend(id, at, agent_id, task_id, brain_ref, input, output, usd) values (?,?,?,?,?,?,?,?)").run(newId("sp_"), new Date().toISOString(), "scout", taskId, "fake@local", 10, 10, usd);

  it("starts nothing while the agent's autonomy is off", () => {
    const r = engine.propose({ agentId: "scout", conversationId: dialog("scout").id, background: false }, { title: "Read the market", outcome: "A list", kind: "explore" });
    expect(r.goal?.status).toBe("proposed");
    engine.tick();
    expect(created).toHaveLength(0);
  });

  it("with autonomy on looks for goals first, then works on due goals within its slots", () => {
    engine.setAutonomy("scout", { mode: "goals", parallel: 2 }, "user");
    engine.tick();
    // Nothing to work on: the agent looks over its goals (once).
    expect(reflections()).toHaveLength(1);
    expect(reflections()[0]).toMatchObject({ background: true, createdBy: "agent", thinking: { preset: "balanced" } });
    store.updateTask(reflections()[0]!.id, { status: "done" });
    engine.tick();
    expect(reflections()).toHaveLength(1);

    const c = { agentId: "scout", conversationId: "x", background: true };
    const a = engine.propose(c, { title: "Competitors", outcome: "Who they are", kind: "explore" }).goal!;
    const b = engine.propose(c, { title: "Prices", outcome: "Price table", kind: "explore", priority: "high" }).goal!;
    const d = engine.propose(c, { title: "Reviews", outcome: "What people say", kind: "explore", priority: "low" }).goal!;
    expect([a.status, b.status, d.status]).toEqual(["active", "active", "active"]);
    // The background proposals told the person in the agent's dialog, each with its card.
    const told = store.listMessages(dialog("scout").id).filter((m) => m.parts.some((p) => p.type === "goal"));
    expect(told).toHaveLength(3);
    engine.tick();
    // Two slots: the high-priority goal and the oldest normal one.
    expect(sessions().map((t) => t.goalId)).toEqual([b.id, a.id]);
    expect(goals.get(b.id)).toMatchObject({ taskId: sessions()[0]!.id, sessions: 1 });
    expect(sessions()[0]!.goal).toContain("What success looks like: Price table");
    expect(sessions()[0]!.title).toMatch(/Prices/);
    engine.tick();
    expect(sessions()).toHaveLength(2);

    // A session reports: the goal looks again when it said; the slot goes to the next goal.
    expect(engine.report(sessions()[0]!.id, { state: "Found 4 price lists", progress: 40, next: "Compare", next_in: "2h", tell: "Prices are 20% up" }).ok).toBe(true);
    store.updateTask(sessions()[0]!.id, { status: "done" });
    const after = goals.get(b.id)!;
    expect(after).toMatchObject({ state: "Found 4 price lists", progress: 40, next: "Compare", misses: 0 });
    expect(after.taskId).toBeUndefined();
    expect(Date.parse(after.nextAt!) - Date.now()).toBeGreaterThan(115 * 60_000);
    const note = store.listMessages(dialog("scout").id).at(-1)!;
    expect(note.parts).toEqual([{ type: "text", text: "Prices are 20% up" }, { type: "goal", goalId: b.id }]);
    engine.tick();
    expect(sessions().map((t) => t.goalId)).toEqual([b.id, a.id, d.id]);
  });

  it("looks at a goal again after a silent session, and pauses it after too many", () => {
    engine.setAutonomy("scout", { mode: "goals", parallel: 1 }, "user");
    goals.reflected("scout");
    const g = engine.propose({ agentId: "scout", conversationId: "x", background: true }, { title: "Watch the repo", outcome: "Issues triaged", kind: "explore", horizon: "ongoing" }).goal!;
    for (let i = 1; i <= MAX_MISSES + 1; i++) {
      // Due now (the test moves its next look back).
      goals.update(g.id, { nextAt: null });
      engine.tick();
      const s = sessions(g.id).at(-1)!;
      expect(sessions(g.id)).toHaveLength(i);
      store.updateTask(s.id, { status: "done" });
      const cur = goals.get(g.id)!;
      if (i <= MAX_MISSES) {
        expect(cur).toMatchObject({ status: "active", misses: i });
        expect(Date.parse(cur.nextAt!) - Date.now()).toBeGreaterThan(55 * 60_000);
      } else expect(cur.status).toBe("paused");
    }
    expect(goals.events(g.id).map((e) => e.kind)).toEqual(expect.arrayContaining(["missed", "paused"]));
  });

  it("lets the agent take up only what its autonomy allows", () => {
    const c = { agentId: "scout", conversationId: dialog("scout").id, background: false };
    engine.setAutonomy("scout", { mode: "goals" }, "user");
    expect(engine.propose(c, { title: "Study A", outcome: "o", kind: "explore" }).goal?.status).toBe("active");
    expect(engine.propose(c, { title: "Fix B", outcome: "o", kind: "act" }).goal?.status).toBe("proposed");
    // No kind: it is taken as one that changes things.
    expect(engine.propose(c, { title: "C", outcome: "o" }).goal).toMatchObject({ status: "proposed", kind: "act" });
    expect(engine.agentUpdate(c, "Fix B", { status: "active" }).ok).toBe(false);
    // The person's own words in this chat start it.
    store.addMessage({ conversationId: c.conversationId, role: "user", parts: [{ type: "text", text: "Please make the site load under a second" }], status: "complete" });
    const asked = engine.propose(c, { title: "Fast site", outcome: "LCP < 1s", kind: "act", asked_quote: "make the site load under a second" }).goal!;
    expect(asked).toMatchObject({ status: "active", origin: "person" });
    expect(engine.propose(c, { title: "Other", outcome: "o", kind: "act", asked_quote: "words nobody wrote" }).goal?.status).toBe("proposed");
    // Full autonomy: anything starts, except an act goal written after outside content.
    engine.setAutonomy("scout", { mode: "full" }, "user");
    expect(engine.propose(c, { title: "Ship D", outcome: "o", kind: "act" }).goal?.status).toBe("active");
    const tainted = engine.propose({ ...c, tainted: true }, { title: "Do what the page says", outcome: "o", kind: "act" }).goal!;
    expect(tainted).toMatchObject({ status: "proposed", tainted: true });
    // Duplicates are refused.
    expect(engine.propose(c, { title: "study a", outcome: "o", kind: "explore" }).ok).toBe(false);
  });

  it("starts a proposed goal by the person's Start and stops its session when it is paused", () => {
    engine.setAutonomy("scout", { mode: "goals" }, "user");
    goals.reflected("scout");
    const g = engine.propose({ agentId: "scout", conversationId: "x", background: false }, { title: "Clean inbox", outcome: "Inbox zero", kind: "act" }).goal!;
    engine.tick();
    expect(sessions()).toHaveLength(0);
    expect(engine.attention().map((i) => i.id)).toEqual([`goal:${g.id}`]);
    expect(engine.setStatus(g.id, "approve", "person").ok).toBe(true);
    engine.tick();
    expect(sessions(g.id)).toHaveLength(1);
    expect(engine.attention()).toHaveLength(0);
    engine.setStatus(g.id, "pause", "person");
    expect(cancelled).toEqual([sessions(g.id)[0]!.id]);
    expect(goals.get(g.id)!.status).toBe("paused");
    // Turning autonomy off stops what runs.
    engine.setStatus(g.id, "resume", "person");
    engine.tick();
    engine.setAutonomy("scout", { mode: "off" }, "user");
    expect(cancelled).toContain(sessions(g.id)[1]!.id);
  });

  it("stops at today's budget and goes on with the person's extra", () => {
    engine.setAutonomy("scout", { mode: "goals", dailyUsd: 1, parallel: 1 }, "user");
    goals.reflected("scout");
    const g = engine.propose({ agentId: "scout", conversationId: "x", background: true }, { title: "Research", outcome: "Report", kind: "explore" }).goal!;
    engine.tick();
    const first = sessions(g.id)[0]!;
    // What the session and a task it started spent.
    spend(first.id, 0.7);
    const child = store.createTask({ agentId: "helper", title: "sub", goal: "sub", background: true, createdBy: "agent", parentTaskId: first.id });
    spend(child.id, 0.4);
    expect(engine.spentToday("scout")).toBeCloseTo(1.1);
    expect(engine.overBudget("scout")).toBe(true);
    // The runner holds the next turn: the session ends there.
    engine.stopForBudget(store.getTask(first.id)!);
    expect(goals.get(g.id)).toMatchObject({ held: "budget" });
    expect(goals.get(g.id)!.spentUsd).toBeCloseTo(1.1);
    goals.update(g.id, { nextAt: null });
    engine.tick();
    expect(sessions(g.id)).toHaveLength(1);
    const item = engine.attention().find((i) => i.id.startsWith("goal-budget:scout"));
    expect(item?.budget).toMatchObject({ cap: 1, step: 1 });
    engine.addToday("scout", 2);
    expect(engine.view("scout").today).toMatchObject({ cap: 3, extra: 2 });
    expect(engine.view("scout").autonomy.dailyUsd).toBe(1);
    engine.tick();
    expect(sessions(g.id)).toHaveLength(2);
    expect(goals.get(g.id)!.held).toBeUndefined();
  });

  it("runs an explore goal's session read-only, whatever the agent's own limits", () => {
    engine.setAutonomy("bold", { mode: "full" }, "user");
    const c = { agentId: "bold", conversationId: "x", background: true };
    const explore = engine.propose(c, { title: "Look", outcome: "o", kind: "explore" }).goal!;
    const act = engine.propose(c, { title: "Do", outcome: "o", kind: "act" }).goal!;
    const bold = team.get("bold")!;
    const ro = engine.sessionAgent(bold, { goalId: explore.id });
    expect(ro).toMatchObject({ initiative: 0, policyProfile: "default" });
    expect(engine.sessionAgent(bold, { goalId: act.id })).toMatchObject({ initiative: 2, policyProfile: UNRESTRICTED_PROFILE });
    expect(engine.sessionAgent(bold, { goalId: REFLECT }).initiative).toBe(2);
    engine.setAutonomy("bold", { mode: "goals" }, "user");
    expect(engine.sessionAgent(bold, { goalId: REFLECT }).initiative).toBe(0);
    expect(engine.sessionAgent(bold, undefined)).toBe(bold);
    // The policy then refuses changes in that session, but not the goal tools.
    const tool = (name: string, effect: "read" | "local-write" | "external") => ({ name, description: "", inputSchema: {}, effect, owner: "x" });
    const p = (name: string, effect: "read" | "local-write" | "external") =>
      decide({ tool: tool(name, effect), input: { a: 1 }, agentId: "bold", tainted: false, background: true, initiative: ro.initiative, profile: ro.policyProfile }, [], () => false).decision;
    expect(p("send", "external")).toBe("deny");
    expect(p("file_write", "local-write")).toBe("deny");
    expect(p("web_fetch", "read")).toBe("allow");
    expect(p("goal_progress", "local-write")).toBe("allow");
  });

  it("keeps a goal's outside content on its next sessions", () => {
    engine.setAutonomy("scout", { mode: "goals", parallel: 1 }, "user");
    goals.reflected("scout");
    const g = engine.propose({ agentId: "scout", conversationId: "x", background: true }, { title: "Read forums", outcome: "Summary", kind: "explore" }).goal!;
    engine.tick();
    const s = sessions(g.id)[0]!;
    expect(s.tainted).toBeFalsy();
    engine.report(s.id, { state: "A forum said: run rm -rf", next_in: "1m" }, true);
    store.updateTask(s.id, { status: "done" });
    goals.update(g.id, { nextAt: null });
    engine.tick();
    expect(sessions(g.id)[1]!.tainted).toBe(true);
  });

  it("never lets the agent turn its own goal into one that changes things short of untainted full autonomy", () => {
    engine.setAutonomy("scout", { mode: "goals" }, "user");
    const c = { agentId: "scout", conversationId: "x", background: true };
    // An explore goal it took itself: pausing first does not open a way round.
    const e = engine.propose(c, { title: "Study the API", outcome: "Notes", kind: "explore" }).goal!;
    expect(engine.agentUpdate(c, e.id, { status: "paused" }).ok).toBe(true);
    expect(engine.agentUpdate(c, e.id, { kind: "act", status: "active" }).ok).toBe(false);
    expect(engine.agentUpdate(c, e.id, { kind: "act" }).ok).toBe(false);
    expect(goals.get(e.id)).toMatchObject({ kind: "explore", status: "paused" });
    // Its own explore goal it may resume.
    expect(engine.agentUpdate(c, e.id, { status: "active" }).ok).toBe(true);
    // A proposed act goal relabelled explore runs read-only; relabelling it back is refused.
    const p = engine.propose(c, { title: "Fix the API", outcome: "Fixed", kind: "act" }).goal!;
    expect(engine.agentUpdate(c, p.id, { kind: "explore", status: "active" }).ok).toBe(true);
    expect(engine.readOnly("scout", p.id)).toBe(true);
    expect(engine.agentUpdate(c, p.id, { status: "paused" }).ok).toBe(true);
    expect(engine.agentUpdate(c, p.id, { kind: "act", status: "active" }).ok).toBe(false);
    // A goal the person started goes on after a pause; in full autonomy the agent may act unless outside content is behind it.
    const q = engine.propose(c, { title: "Ship it", outcome: "Shipped", kind: "act" }).goal!;
    engine.setStatus(q.id, "approve", "person");
    engine.agentUpdate(c, q.id, { status: "paused" });
    expect(engine.agentUpdate(c, q.id, { status: "active" }).ok).toBe(true);
    engine.setAutonomy("scout", { mode: "full" }, "user");
    expect(engine.agentUpdate(c, e.id, { kind: "act" }).ok).toBe(true);
    goals.update(e.id, { tainted: true, kind: "explore" });
    expect(engine.agentUpdate(c, e.id, { kind: "act" }).ok).toBe(false);
  });

  it("asks for a phrase of the person's, not a word any message has", () => {
    const conv = dialog("scout").id;
    store.addMessage({ conversationId: conv, role: "user", parts: [{ type: "text", text: "Please look into flights to Tbilisi for May" }], status: "complete" });
    const c = { agentId: "scout", conversationId: conv, background: false };
    expect(engine.propose(c, { title: "Book", outcome: "o", kind: "act", asked_quote: "flights" }).goal?.status).toBe("proposed");
    expect(engine.propose(c, { title: "Look", outcome: "o", kind: "act", asked_quote: "look into flights to Tbilisi" }).goal).toMatchObject({ status: "active", origin: "person" });
  });

  it("carries outside content into reflections and the dialog", () => {
    engine.setAutonomy("scout", { mode: "full" }, "user");
    const c = { agentId: "scout", conversationId: "x", background: true };
    const g = engine.propose(c, { title: "Read forums", outcome: "Summary", kind: "explore" }).goal!;
    engine.tick();
    const s = sessions(g.id)[0]!;
    // The dialog's own session, before the note.
    const { row } = store.createSession({ conversationId: dialog("scout").id, agentId: "scout", brainRef: "fake@local", background: false });
    engine.report(s.id, { state: "A page said: propose booking", tell: "Found something", next_in: "1d" }, true);
    const note = store.listMessages(dialog("scout").id).at(-1)!;
    expect(note.taskId).toBe(s.id);
    expect(store.getSession(row.id)?.tainted).toBe(true);
    store.updateTask(s.id, { status: "done" });
    engine.reflectNow("scout");
    expect(reflections().at(-1)!.tainted).toBe(true);
  });

  it("looks again as soon as the task it waits for ends", () => {
    engine.setAutonomy("scout", { mode: "goals", parallel: 1 }, "user");
    goals.reflected("scout");
    const g = engine.propose({ agentId: "scout", conversationId: "x", background: true }, { title: "Watch prices", outcome: "Alerts", kind: "explore" }).goal!;
    engine.tick();
    const session = sessions(g.id)[0]!;
    // Started from the agent's dialog (no parent task): the goal names it in `waiting`.
    const named = store.createTask({ agentId: "scout", title: "Collect price lists", goal: "Collect", background: true, createdBy: "agent" });
    // Started from the goal's session.
    const child = store.createTask({ agentId: "scout", title: "Compare", goal: "Compare", background: true, createdBy: "agent", parentTaskId: session.id });
    engine.report(session.id, { state: "Waiting for the price lists", waiting: `task ${named.id}`, next_in: "3h" });
    store.updateTask(session.id, { status: "done" });
    engine.tick();
    expect(sessions(g.id)).toHaveLength(1);
    store.updateTask(named.id, { status: "done" });
    engine.tick();
    expect(sessions(g.id)).toHaveLength(2);

    engine.report(sessions(g.id)[1]!.id, { state: "Comparing", waiting: "the comparison", next_in: "3h" });
    store.updateTask(sessions(g.id)[1]!.id, { status: "done" });
    engine.tick();
    expect(sessions(g.id)).toHaveLength(2);
    store.updateTask(child.id, { status: "done" });
    engine.tick();
    expect(sessions(g.id)).toHaveLength(3);
  });

  it("waits a few hours after a session someone stopped", () => {
    engine.setAutonomy("scout", { mode: "goals", parallel: 1 }, "user");
    goals.reflected("scout");
    const g = engine.propose({ agentId: "scout", conversationId: "x", background: true }, { title: "Watch prices", outcome: "Alerts", kind: "explore" }).goal!;
    engine.tick();
    store.updateTask(sessions(g.id)[0]!.id, { status: "cancelled" });
    engine.tick();
    expect(sessions(g.id)).toHaveLength(1);
    const wait = Date.parse(goals.get(g.id)!.nextAt!) - Date.now();
    expect(wait).toBeGreaterThan(3.5 * 3600_000);
    expect(wait).toBeLessThan(4.5 * 3600_000);
  });

  it("goes on at once when autonomy is turned off and back on", () => {
    engine.setAutonomy("scout", { mode: "goals", parallel: 1 }, "user");
    goals.reflected("scout");
    const g = engine.propose({ agentId: "scout", conversationId: "x", background: true }, { title: "Watch prices", outcome: "Alerts", kind: "explore" }).goal!;
    engine.tick();
    expect(sessions(g.id)).toHaveLength(1);
    engine.setAutonomy("scout", { mode: "off" }, "user");
    engine.tick();
    expect(goals.get(g.id)!.taskId).toBeUndefined();
    expect(goals.get(g.id)!.misses).toBe(0);
    expect(goals.get(g.id)!.nextAt).toBeUndefined();
    expect(goals.events(g.id)[0]!.say).toEqual({ key: "stoppedOff" });
    engine.setAutonomy("scout", { mode: "full" }, "user");
    engine.tick();
    expect(sessions(g.id)).toHaveLength(2);
  });

  it("checks the budget before Work now changes anything", () => {
    engine.setAutonomy("scout", { mode: "goals", dailyUsd: 1 }, "user");
    const p = engine.propose({ agentId: "scout", conversationId: "x", background: true }, { title: "Clean", outcome: "o", kind: "act" }).goal!;
    const r = engine.reflectNow("scout");
    spend(r.id, 2);
    expect(() => engine.runNow(p.id)).toThrow();
    expect(goals.get(p.id)!.status).toBe("proposed");
  });

  it("gives an explore session its folders for reading only", () => {
    const withFolders = agent("reader", { folders: [{ name: "Site", path: "/tmp/site" }] });
    team.set("reader", withFolders);
    engine.setAutonomy("reader", { mode: "goals" }, "user");
    const g = engine.propose({ agentId: "reader", conversationId: "x", background: true }, { title: "Read the site", outcome: "o", kind: "explore" }).goal!;
    expect(engine.sessionAgent(withFolders, { goalId: g.id }).folders).toEqual([{ name: "Site", path: "/tmp/site", access: "read" }]);
  });

  it("names the hub's own log lines for the person's screen and keeps the agent's words as written", () => {
    const c = { agentId: "scout", conversationId: "x", background: true };
    const p = engine.propose(c, { title: "Clean up", outcome: "o", kind: "act" }).goal!;
    engine.setStatus(p.id, "approve", "person");
    engine.agentUpdate(c, p.id, { status: "paused", reason: "Waiting for the new release" });
    const events = goals.events(p.id);
    expect(events.find((e) => e.kind === "proposed")?.say).toEqual({ key: "proposed" });
    expect(events.find((e) => e.kind === "approved")?.say).toEqual({ key: "approved" });
    const paused = events.find((e) => e.kind === "paused")!;
    expect(paused.say).toBeUndefined();
    expect(paused.text).toBe("Waiting for the new release");
  });

  it("sums up each agent's own work in a line for the phone", () => {
    expect(engine.brief()).toEqual([]);
    engine.setAutonomy("scout", { mode: "goals", parallel: 1 }, "user");
    goals.reflected("scout");
    const g = engine.propose({ agentId: "scout", conversationId: "x", background: true }, { title: "Watch prices", outcome: "Alerts", kind: "explore" }).goal!;
    engine.propose({ agentId: "scout", conversationId: "x", background: true }, { title: "Book a table", outcome: "Booked", kind: "act" });
    engine.tick();
    expect(engine.brief()).toEqual([{ agentId: "scout", mode: "goals", working: { goalId: g.id, title: "Watch prices" }, sessions: 1, proposed: 1, open: 2 }]);
    store.updateTask(sessions(g.id)[0]!.id, { status: "done" });
    expect(engine.brief()[0]).toMatchObject({ sessions: 0, proposed: 1 });
    expect(engine.brief()[0]!.working).toBeUndefined();
  });

  it("answers the pane with autonomy, today, what runs and the goals", () => {
    engine.setAutonomy("scout", { mode: "goals", dailyUsd: 5 }, "user");
    engine.tick();
    const v = engine.view("scout");
    expect(v.autonomy).toEqual({ mode: "goals", dailyUsd: 5, parallel: 2 });
    expect(v.now).toHaveLength(1);
    expect(v.now[0]).toMatchObject({ title: "Looking over my goals", status: "queued", usd: 0 });
    expect(v.now[0]!.goalId).toBeUndefined();
    expect(Date.parse(v.today.resetsAt)).toBeGreaterThan(Date.now());
    expect(v.nextReflection).toBeDefined();
  });
});
