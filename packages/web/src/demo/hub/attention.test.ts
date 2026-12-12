import { describe, expect, it } from "vitest";
import type { Approval, AttentionView, SearchView, UiEvent } from "@piomio/shared";
import { contentFor } from "../content";
import { dialogOf, iso, makeWorld, message } from "../world";
import { DemoHub } from "./hub";
import { registerRoutes } from "./routes";

function demo() {
  const hub = new DemoHub(makeWorld(contentFor("en")));
  registerRoutes(hub, "not in the demo");
  const get = async <T>(path: string) => (await hub.handle("GET", new URL(path, "http://demo"), undefined)).body as T;
  return { hub, get };
}

const approval = (id: string): Approval => ({
  id,
  sessionId: "s_demo",
  agentId: "bit",
  conversationId: dialogOf("bit"),
  tool: "shell_run",
  input: {},
  summary: "Push the release branch",
  effect: "external",
  tainted: false,
  status: "pending",
  createdAt: iso(),
});

describe("the demo hub's waiting list", () => {
  it("has the approval cards that wait, and says when the list changes", async () => {
    const { hub, get } = demo();
    const said: number[] = [];
    const heard = hub.emit.bind(hub);
    hub.emit = (e: UiEvent) => {
      if (e.type === "attention.changed") said.push(e.data.count);
      heard(e);
    };
    expect((await get<AttentionView>("/api/attention")).items).toEqual([]);

    hub.raiseApproval(approval("ap_1"));
    const { items } = await get<AttentionView>("/api/attention");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: "approval:ap_1", kind: "approval", agentId: "bit", title: "Push the release branch", path: "/agent/bit", approval: { id: "ap_1" } });

    hub.resolveApproval("ap_1", "approved", false);
    expect((await get<AttentionView>("/api/attention")).items).toEqual([]);
    expect(said).toEqual([1, 0]);
  });

  it("puts a card off with “Later” until it is brought back", async () => {
    const { hub, get } = demo();
    const call = async (method: string, path: string) => (await hub.handle(method, new URL(path, "http://demo"), {})).body as { ok?: boolean; until?: string; back?: boolean };
    hub.raiseApproval(approval("ap_2"));
    const put = await call("POST", "/api/attention/approval%3Aap_2/later");
    expect(put.ok).toBe(true);
    const view = await get<AttentionView>("/api/attention");
    expect(view.items).toEqual([]);
    expect(view.later).toMatchObject([{ item: { id: "approval:ap_2" }, until: put.until }]);
    expect((await call("DELETE", "/api/attention/later")).back).toBe(true);
    expect((await get<AttentionView>("/api/attention")).items).toHaveLength(1);
    expect((await get<AttentionView>("/api/attention")).later).toEqual([]);
  });

  it("has a question a turn is held on until it is answered, and no other quick reply", async () => {
    const { hub, get } = demo();
    const chat = dialogOf("ada");
    const post = async (path: string, body: unknown) => (await hub.handle("POST", new URL(path, "http://demo"), body)).body;
    // A quick reply no turn is held on waits for nobody.
    hub.addMessage(message(chat, "assistant", [{ type: "text", text: "Tea or coffee?" }, { type: "choices", options: ["Tea", "Coffee"] }]));
    expect((await get<AttentionView>("/api/attention")).items).toEqual([]);

    const asked = message(chat, "assistant", [{ type: "text", text: "Anna asks to start at **16:00**.\nWhat do I tell her?" }, { type: "choices", options: ["16:00 works", "Keep it at 15:00"] }]);
    hub.addMessage(asked);
    hub.holdQuestion(asked.id);
    const { items } = await get<AttentionView>("/api/attention");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: `question:${asked.id}`,
      kind: "question",
      agentId: "ada",
      conversationId: chat,
      messageId: asked.id,
      title: "Anna asks to start at 16:00.",
      body: "What do I tell her?",
      path: "/agent/ada",
      options: ["16:00 works", "Keep it at 15:00"],
      reply: true,
    });

    // The quick reply is the person's message in that chat: the question is answered.
    expect(await post(`/api/messages/${asked.id}/choose`, { index: 0 })).toMatchObject({ role: "user", conversationId: chat });
    expect((await get<AttentionView>("/api/attention")).items).toEqual([]);
  });

  it("answers the Inbox with nothing in it", async () => {
    const { get } = demo();
    expect(await get("/api/inbox")).toEqual({ questions: [], entries: [], hasMore: false, behindCount: 0, unread: 0 });
    expect(await get("/api/inbox/behind")).toEqual([]);
  });
});

describe("the demo hub's search", () => {
  it("finds the messages that have the words, the newest first, with the words marked", async () => {
    const { hub, get } = demo();
    const chat = dialogOf("ada");
    hub.world.messages[chat].push(
      message(chat, "user", [{ type: "text", text: "Where is the Zanzibar invoice?" }], { createdAt: iso(60_000) }),
      message(chat, "assistant", [{ type: "text", text: "Found it: the zanzibar trip, paid in May." }], { agentId: "ada", createdAt: iso() }),
    );
    const found = await get<SearchView>("/api/search?q=ZANZIBAR&limit=8");
    expect(found.more).toBe(false);
    expect(found.hits.map((h) => h.role)).toEqual(["assistant", "user"]);
    for (const h of found.hits) {
      expect(h).toMatchObject({ conversationId: chat, path: "/agent/ada", chat: { kind: "main" } });
      expect(h.marks.map(([a, b]) => h.snippet.slice(a, b).toLowerCase())).toEqual(["zanzibar"]);
    }
    expect((await get<SearchView>("/api/search?q=zanzibar&limit=1")).more).toBe(true);
    expect((await get<SearchView>("/api/search?q=%20")).hits).toEqual([]);
  });
});
