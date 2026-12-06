// Archiving and deleting channels (feeds.ts, Hub.archiveFeed / deleteFeed): the channel's menu in the list (the API)
// and the agents' feed tools in the chat, where a delete always waits for the person's yes on a card.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { freePort } from "@piomio/testkit";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Feed } from "@piomio/shared";
import { Hub, loadConfig } from "../src/index.ts";

const fixtures = join(import.meta.dirname, "fixtures");

async function until<T>(fn: () => T | undefined | false, what: string, timeoutMs = 15_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = fn();
    if (v) return v as T;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Minimal browser-like client: one cookie jar, Origin header, CSRF header when known. */
class Client {
  cookie = "";
  csrf = "";
  base: string;
  constructor(base: string) {
    this.base = base;
  }
  async raw(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
    const r = await fetch(this.base + path, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        origin: this.base,
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(this.csrf ? { "x-csrf": this.csrf } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = r.headers.get("set-cookie");
    if (sc) this.cookie = sc.split(";")[0];
    const text = await r.text();
    let json: any = text;
    try {
      json = JSON.parse(text);
    } catch {
      /* not json */
    }
    return { status: r.status, json };
  }
  async req(method: string, path: string, body?: unknown): Promise<any> {
    const r = await this.raw(method, path, body);
    if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.json)}`);
    return r.json;
  }
}

describe("archiving and deleting channels", () => {
  let hub: Hub;
  let web: Client;
  let dataDir: string;

  const list = async (all = false): Promise<Feed[]> => web.req("GET", all ? "/api/feeds?all=1" : "/api/feeds");
  const make = (title: string) => hub.feeds.create({ title, brief: `News about ${title}`, times: ["08:00"] }, { run: false });
  const call = async (name: string, input: unknown, ctx: { conversationId?: string; background?: boolean } = {}) => {
    const r = await hub.tools.get(name)!.invoke(input, {
      sessionId: "s",
      agentId: "assistant",
      callId: "c",
      tainted: false,
      background: ctx.background ?? false,
      workspace: "",
      machineId: "local",
      conversationId: ctx.conversationId ?? hub.store.agentConversation("assistant").id,
    });
    return { text: r.content.map((c) => (c.type === "text" ? c.text : "")).join(""), isError: !!r.isError };
  };
  /** A run of the channel as the hub keeps it, without starting a brain. */
  const run = (f: Feed, status: "running" | "done") =>
    hub.store.createTask({ agentId: f.agentId, goal: "Gather", title: "Gather", background: true, createdBy: "trigger", feedId: f.id, status });

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    dataDir = mkdtempSync(join(tmpdir(), "owl-feed-archive-"));
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir, builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    web = new Client(config.publicUrl);
    await web.req("POST", "/api/auth/setup", { token: hub.auth.setupToken, password: "integration-pass-1" });
    web.csrf = (await web.req("GET", "/api/bootstrap")).csrf;
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("puts a channel in the archive and brings it back as it was", async () => {
    const f = make("Chess");
    hub.feeds.post(f.id, { title: "Carlsen wins", text: "He won again." });
    const open = run(f, "running");
    const events: Feed[] = [];
    const off = hub.bus.on("feed.updated", (e) => events.push(e));
    try {
      expect(await web.req("POST", `/api/feeds/${f.id}/archive`, { archived: true })).toMatchObject({ id: f.id, archived: true });
    } finally {
      off();
    }
    expect(events.some((e) => e.id === f.id && e.archived)).toBe(true);
    expect((await list()).some((x) => x.id === f.id)).toBe(false);
    const kept = (await list(true)).find((x) => x.id === f.id);
    expect(kept).toMatchObject({ archived: true, title: "Chess", lastPost: { title: "Carlsen wins" } });
    expect(kept?.nextRunAt).toBeUndefined();
    expect(hub.store.getTask(open.id)?.status).toBe("cancelled");
    // Nothing gathers it or posts there while it sleeps.
    const gathered = await web.raw("POST", `/api/feeds/${f.id}/run`, {});
    expect(gathered.status).toBe(409);
    expect(gathered.json.error).toBe("“Chess” is in the archive. Bring it back to gather it.");
    expect(hub.feeds.post(f.id, { title: "Late", text: "x" })).toMatchObject({ error: expect.stringMatching(/archive/) });

    const back = await web.req("POST", `/api/feeds/${f.id}/archive`, { archived: false });
    expect(back.archived).toBeUndefined();
    expect(back.nextRunAt).toBeDefined();
    expect((await list()).find((x) => x.id === f.id)?.lastPost?.title).toBe("Carlsen wins");
  });

  it("deletes a channel for good with its posts, runs, settings chat and folder", async () => {
    const chat = hub.store.createConversation({ kind: "setup", purpose: "feed", title: "New channel", agentId: "assistant" });
    const f = hub.feeds.create({ title: "Old news", brief: "Old news", times: ["08:00"] }, { run: false, chatId: chat.id });
    hub.store.setEntity(chat.id, f.id);
    hub.feeds.post(f.id, { title: "One", text: "x" });
    const done = run(f, "done");
    await hub.notifier.notify({ level: "silent", title: "From the run", body: "x", taskId: done.id });
    const folder = join(dataDir, "workspaces", "assistant", `feed-${f.id}`);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "notes.md"), "seen");
    hub.archiveFeed(f.id, true, "user");
    const deleted: string[] = [];
    const chatsGone: string[] = [];
    const off = hub.bus.on("feed.deleted", (e) => deleted.push(e.id));
    const offChat = hub.bus.on("group.deleted", (e) => chatsGone.push(e.conversationId));
    const stop = vi.spyOn(hub.runner, "stopGroup");
    let stopped: unknown[][] = [];
    try {
      expect(await web.req("DELETE", `/api/feeds/${f.id}`)).toEqual({ ok: true });
    } finally {
      off();
      offChat();
      stopped = [...stop.mock.calls];
      stop.mockRestore();
    }
    expect(deleted).toEqual([f.id]);
    // The run's brain sessions close before its rows go; clients forget the settings chat.
    expect(stopped).toContainEqual([done.conversationId, { close: true }]);
    expect(chatsGone).toEqual([chat.id]);
    expect(hub.feeds.get(f.id)).toBeUndefined();
    expect(hub.feeds.posts(f.id)).toHaveLength(0);
    expect(hub.store.getTask(done.id)).toBeUndefined();
    expect(hub.store.getConversation(done.conversationId)).toBeUndefined();
    expect(hub.store.getConversation(chat.id)).toBeUndefined();
    expect(hub.notifier.list(50).some((n) => n.title === "From the run")).toBe(false);
    expect(existsSync(folder)).toBe(false);
    expect(hub.feeds.archivedIds()).not.toContain(f.id);
    expect((await web.raw("DELETE", `/api/feeds/${f.id}`)).status).toBe(404);
  });

  it("archives and restores from the chat, by name or as this channel's settings chat", async () => {
    const chat = hub.store.createConversation({ kind: "setup", purpose: "feed", title: "New channel", agentId: "assistant" });
    const f = hub.feeds.create({ title: "Tennis", brief: "Tennis", times: ["08:00"] }, { run: false, chatId: chat.id });
    expect((await call("feed_archive", { feed: "tennis", archived: true })).text).toMatch(/“Tennis” .* is in the archive/);
    expect(hub.feeds.isArchived(f.id)).toBe(true);
    expect((await call("feed_list", {})).text).toMatch(/Tennis.*\(in the archive\)/);
    expect((await call("feed_archive", { feed: "Tennis", archived: false })).text).toMatch(/back in the Channels list/);
    expect((await call("feed_archive", { archived: true }, { conversationId: chat.id })).isError).toBe(false);
    expect(hub.feeds.isArchived(f.id)).toBe(true);
    hub.archiveFeed(f.id, false, "user");
    expect(hub.tools.get("feed_archive")!.descriptor.askWhenTainted).toBe(true);
  });

  it("deletes from the chat only after the person's yes on a card", async () => {
    const chat = hub.store.createConversation({ kind: "setup", purpose: "feed", title: "New channel", agentId: "assistant" });
    const f = hub.feeds.create({ title: "Scratch", brief: "Scratch", times: ["08:00"] }, { run: false, chatId: chat.id });
    expect((await call("feed_delete", { feed: "Scratch" }, { background: true })).text).toMatch(/not background work/);

    const declined = call("feed_delete", { feed: "Scratch" });
    const card = await until(() => hub.approvals.list(["pending"]).find((a) => a.tool === "feed_delete"), "the delete card");
    expect(card.summary).toBe("Delete the channel “Scratch” for good, with all its posts");
    hub.approvals.resolve(card.id, "deny", { via: "web" });
    expect((await declined).text).toMatch(/declined: nothing was deleted/);
    expect(hub.feeds.get(f.id)).toBeDefined();

    // From its settings chat: the channel goes at once, the chat once the turn there has ended.
    const yes = call("feed_delete", {}, { conversationId: chat.id });
    const again = await until(() => hub.approvals.list(["pending"]).find((a) => a.tool === "feed_delete"), "the second card");
    hub.approvals.resolve(again.id, "approve", { via: "web" });
    expect((await yes).text).toMatch(/this chat goes once your reply ends/);
    expect(hub.feeds.get(f.id)).toBeUndefined();
    await until(() => !hub.store.getConversation(chat.id), "the settings chat to be deleted");
  });
});
