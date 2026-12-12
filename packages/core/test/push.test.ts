import { describe, expect, it } from "vitest";
import type { Conversation, Message, Notification } from "@piomio/shared";
import { DESKTOP_NOTIFY_PREFIX, DevicePushes, PushRelay, desktopNotifyLine, fromPushId, messageNote, messagePreview, pushId, pushNote } from "../src/push.ts";
import { loadConfig } from "../src/config.ts";
import { openDb } from "../src/db.ts";
import { EventBus } from "../src/bus.ts";

const base: Notification = { id: "n_1", level: "notify", kind: "alert", title: "Build is green", body: "All 312 tests pass.", createdAt: "2026-11-04T10:00:00.000Z" };
const names = (id: string) => (id === "coder" ? "Coder" : "Assistant");

describe("what a device shows", () => {
  it("opens the agent's dialog, or the task a question is about", () => {
    expect(pushNote(base, "assistant", names)).toMatchObject({ agentId: "assistant", agentName: "Assistant", path: "/agent/assistant" });
    expect(pushNote({ ...base, kind: "question", agentId: "coder", taskId: "t_9" }, "assistant", names).path).toBe("/tasks/t_9");
    // A scheduled report lands in the dialog, not on its run.
    expect(pushNote({ ...base, kind: "report", agentId: "coder", taskId: "t_9" }, "assistant", names).path).toBe("/agent/coder");
    expect(pushNote({ ...base, body: "x".repeat(2000) }, "assistant", names).body.length).toBeLessThanOrEqual(601);
  });

  it("shows an agent's message as its agent, or its group with the agent below", () => {
    const at = "2026-11-04T10:00:00.000Z";
    const m: Message = { id: "m_1", conversationId: "c_1", role: "assistant", parts: [{ type: "text", text: "Tests pass." }], status: "complete", agentId: "coder", createdAt: at };
    const dialog: Conversation = { id: "c_1", kind: "main", title: "coder", agentId: "coder", createdAt: at, updatedAt: at } as Conversation;
    expect(messageNote(m, dialog, names, "Sent a file")).toEqual({ id: "m_1", kind: "message", title: "Coder", body: "Tests pass.", agentId: "coder", conversationId: "c_1", path: "/agent/coder" });
    const group = { ...dialog, kind: "group", title: "Trip" } as Conversation;
    expect(messageNote(m, group, names, "Sent a file")).toMatchObject({ title: "Trip", agentName: "Coder", path: "/chat/c_1" });
    expect(messagePreview({ parts: [{ type: "attachment", path: "a.png", name: "a.png" } as any] }, "Sent a file")).toBe("Sent a file");
    // Only tool calls: nothing to read, no push.
    expect(messageNote({ ...m, parts: [] }, dialog, names, "Sent a file")).toBeUndefined();
  });

  it("hands the desktop app one line it can tell from the log", () => {
    const line = desktopNotifyLine(pushNote(base, "assistant", names), true);
    expect(line.startsWith(DESKTOP_NOTIFY_PREFIX)).toBe(true);
    expect(line.endsWith("\n")).toBe(true);
    expect(line.slice(0, -1)).not.toContain("\n");
    expect(JSON.parse(line.slice(DESKTOP_NOTIFY_PREFIX.length))).toEqual({ id: "n_1", title: "Build is green", body: "All 312 tests pass.", agent: "Assistant", path: "/agent/assistant", silent: true });
  });

  it("uses Piomio's relay unless told otherwise", () => {
    expect(loadConfig({}).pushRelay).toBe("https://relay.piomio.io");
    expect(loadConfig({ PIOMIO_PUSH_RELAY: "https://relay.example/" }).pushRelay).toBe("https://relay.example");
    expect(loadConfig({ PIOMIO_PUSH_RELAY: "off" }).pushRelay).toBeUndefined();
    expect(loadConfig({}).desktopNotify).toBe(false);
    expect(loadConfig({ PIOMIO_DESKTOP: "1" }).desktopNotify).toBe(true);
  });
});

describe("a push's id on its way through the relay", () => {
  it("goes as it is for a message or a notification, and as i-<kind>-<id> for what waits", () => {
    expect(pushId("m_abc123")).toBe("m_abc123");
    expect(pushId("n_9")).toBe("n_9");
    expect(pushId("approval:a1")).toBe("i-approval-a1");
    expect(pushId("decision:t_1:d_2")).toBe("i-decision-t_1-d_2");
    for (const id of ["m_abc123", "approval:a1", "question:m_2", "decision:t_1:d_2"]) expect(fromPushId(pushId(id)!)).toBe(id);
  });

  it("does not go when the phone could not turn it back, or the relay would refuse it", () => {
    // A dash inside would come back as a colon.
    expect(pushId("approval:a-1")).toBeUndefined();
    // Reads as something that waits.
    expect(pushId("i-own")).toBeUndefined();
    expect(pushId("x".repeat(65))).toBeUndefined();
    expect(pushId("question:" + "x".repeat(60))).toBeUndefined();
    expect(pushId("a b")).toBeUndefined();
  });
});

describe("pushes to phones", () => {
  /** A relay that records what hubs ask of it; `answers` says what the next calls of a path get (200 otherwise). */
  function setup(o: { clear?: boolean } = {}) {
    const db = openDb(":memory:");
    const bus = new EventBus();
    const asked: Array<{ path: string; body: any }> = [];
    const answers: Record<string, number[]> = {};
    let clock = 1_800_000_000_000;
    const relay = new PushRelay("https://relay.test", (async (url: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(url)).pathname;
      const body = JSON.parse(String(init?.body));
      asked.push({ path, body });
      if (path === "/v1/register") return Response.json({ handle: `h-${body.token.slice(0, 4)}` });
      if (path === "/v1/clear" && o.clear === false) return Response.json({ error: "not found" }, { status: 404 });
      return Response.json({ ok: true }, { status: answers[path]?.shift() ?? 200 });
    }) as typeof fetch);
    const pushes = new DevicePushes({ db, bus, relay, now: () => clock });
    /** A paired phone that turned pushes on (its APNs token is `token` repeated). */
    const pair = async (token: string) => {
      const id = `dev_${token}`;
      db.prepare("insert into devices(id, name, platform, token_hash, public_key, created_at) values (?, 'iPhone', 'ios', ?, 'k', ?)").run(id, `hash-${token}`, "2026-12-12T10:00:00.000Z");
      await pushes.register(id, token.repeat(32), "production");
      return id;
    };
    const cleared = () => asked.filter((a) => a.path === "/v1/clear").map((a) => a.body);
    return { db, pushes, asked, answers, pair, cleared, tick: (ms: number) => (clock += ms) };
  }

  it("names what waits by an id the relay takes", async () => {
    const { pushes, asked, pair } = setup();
    await pair("ab");
    await pushes.send({ id: "approval:a1", kind: "approval" }, { silent: false, badge: 2 });
    await pushes.send({ id: "m_1", kind: "message" }, { silent: true, badge: 3 });
    expect(asked.filter((a) => a.path === "/v1/push").map((a) => a.body)).toEqual([
      { handle: "h-abab", id: "i-approval-a1", kind: "approval", badge: 2 },
      { handle: "h-abab", id: "m_1", kind: "message", badge: 3, silent: true },
    ]);
  });

  it("takes down on every phone what was pushed and no longer waits, and names nothing else", async () => {
    const { pushes, pair, cleared } = setup();
    await pair("ab");
    await pair("cd");
    await pushes.send({ id: "approval:a1", kind: "approval" }, { silent: false, badge: 1 });
    await pushes.send({ id: "m_1", kind: "message" }, { silent: false, badge: 1 });
    // The approval was answered on the Mac; "task:t_9" and its notification never woke a phone.
    await pushes.clear(["approval:a1", "task:t_9", "n_7", "approval:a1"], { badge: 0 });
    expect(cleared()).toEqual([
      { handle: "h-abab", ids: ["i-approval-a1"], badge: 0 },
      { handle: "h-cdcd", ids: ["i-approval-a1"], badge: 0 },
    ]);
    // Once: a second end of the same wait says nothing more.
    await pushes.clear(["approval:a1"], { badge: 0 });
    expect(cleared()).toHaveLength(2);
    // A question's quick replies were pushed under their message's id.
    await pushes.clear(["question:m_1", "m_1"], { badge: 0 });
    expect(cleared().slice(2).map((c) => c.ids)).toEqual([["m_1"], ["m_1"]]);
  });

  it("says nothing when nothing was pushed: no phone, a push the relay did not take, a hub with no relay", async () => {
    const { pushes, pair, cleared, answers, db } = setup();
    await pushes.send({ id: "approval:a0", kind: "approval" }, { silent: false, badge: 0 });
    await pushes.clear(["approval:a0"], { badge: 0 });
    await pair("ab");
    answers["/v1/push"] = [502];
    await pushes.send({ id: "approval:a1", kind: "approval" }, { silent: false, badge: 0 });
    await pushes.clear(["approval:a1"], { badge: 0 });
    expect(cleared()).toEqual([]);

    const quiet = new DevicePushes({ db, bus: new EventBus() });
    await quiet.send({ id: "approval:a2", kind: "approval" }, { silent: false, badge: 0 });
    await expect(quiet.clear(["approval:a2"], { badge: 0 })).resolves.toBeUndefined();
  });

  it("waits for a push still on its way before it takes it down", async () => {
    const { pushes, pair, asked } = setup();
    await pair("ab");
    const going = pushes.send({ id: "approval:a1", kind: "approval" }, { silent: false, badge: 1 });
    const clearing = pushes.clear(["approval:a1"], { badge: 0 });
    await Promise.all([going, clearing]);
    expect(asked.map((a) => a.path)).toEqual(["/v1/register", "/v1/push", "/v1/clear"]);
  });

  it("names at most twenty pushes at a time", async () => {
    const { pushes, pair, cleared } = setup();
    await pair("ab");
    const ids = Array.from({ length: 45 }, (_, i) => `approval:a${i}`);
    for (const id of ids) await pushes.send({ id, kind: "approval" }, { silent: true, badge: 0 });
    await pushes.clear(ids, { badge: 0 });
    expect(cleared().map((c) => c.ids.length)).toEqual([20, 20, 5]);
  });

  it("leaves a relay from before clears alone for an hour, and forgets a phone Apple says is gone", async () => {
    const old = setup({ clear: false });
    await old.pair("ab");
    for (const id of ["approval:a1", "approval:a2", "approval:a3"]) await old.pushes.send({ id, kind: "approval" }, { silent: false, badge: 0 });
    await old.pushes.clear(["approval:a1"], { badge: 0 });
    await old.pushes.clear(["approval:a2"], { badge: 0 });
    expect(old.cleared()).toHaveLength(1);
    old.tick(3600_001);
    await old.pushes.clear(["approval:a3"], { badge: 0 });
    expect(old.cleared()).toHaveLength(2);

    const { pushes, pair, answers, db, cleared } = setup();
    const phone = await pair("ab");
    await pushes.send({ id: "approval:a1", kind: "approval" }, { silent: false, badge: 0 });
    answers["/v1/clear"] = [410];
    await pushes.clear(["approval:a1"], { badge: 0 });
    expect(cleared()).toHaveLength(1);
    expect((db.prepare("select push_handle from devices where id = ?").get(phone) as { push_handle: string | null }).push_handle).toBeNull();
  });
});
