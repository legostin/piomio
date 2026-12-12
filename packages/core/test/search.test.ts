// Search over what was said (search.ts): the FTS5 index of the messages' readable words, the triggers that keep it,
// its first build in the background, what a query may be, and GET /api/search.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { freePort } from "@piomio/testkit";
import { DbReplicator } from "@piomio/replica";
import type { MessagePart, SearchHit } from "@piomio/shared";
import { Hub, loadConfig } from "../src/index.ts";
import { EventBus } from "../src/bus.ts";
import { MAIN_TABLES } from "../src/cluster.ts";
import { openDb, type Db } from "../src/db.ts";
import { MessageSearch, queryTerms } from "../src/search.ts";
import { Store } from "../src/store.ts";

const NAMES: Record<string, string> = { ada: "Ada", pio: "Пио" };
const agentName = (id: string) => NAMES[id];
const text = (t: string): MessagePart[] => [{ type: "text", text: t }];

function make(db: Db = openDb(":memory:")) {
  const store = new Store(db, new EventBus());
  const search = new MessageSearch({ db, agentName, log: () => {} });
  const main = store.agentConversation("ada");
  const say = (t: string, conversationId = main.id) => store.addMessage({ conversationId, role: "assistant", parts: text(t), status: "complete", agentId: "ada" });
  const ids = (q: string, o: Parameters<MessageSearch["search"]>[1] = {}) => search.search(q, o).hits.map((h) => h.messageId);
  return { db, store, search, main, say, ids };
}

/** A message written at a given time, past Store (which stamps "now"). */
function insertAt(db: Db, id: string, conversationId: string, at: string, t: string): void {
  db.prepare("insert into messages(id, conversation_id, role, parts, status, quiet, created_at, updated_at) values (?, ?, 'user', ?, 'complete', 0, ?, ?)").run(id, conversationId, JSON.stringify(text(t)), at, at);
}

async function until(fn: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const marked = (h: SearchHit) => h.marks.map(([s, e]) => h.snippet.slice(s, e));

describe("finding messages by their words", () => {
  it("finds by a whole word, and by the start of the last one", () => {
    const { say, ids } = make();
    const a = say("The quarterly report is ready");
    say("Nothing to see here");
    expect(ids("report")).toEqual([a.id]);
    expect(ids("quarterly rep")).toEqual([a.id]);
    expect(ids("rep")).toEqual([a.id]);
    // Only the last word is a prefix, and never a word's middle.
    expect(ids("quart report")).toEqual([]);
    expect(ids("eport")).toEqual([]);
  });

  it("does not mind the case, in Cyrillic and in Latin, nor «ё» for «е»", () => {
    const { say, ids } = make();
    const a = say("Зарядка от ноутбука лежит в сумке");
    const b = say("Ёлка уже стоит, Café открыто");
    expect(ids("НОУТБУК")).toEqual([a.id]);
    expect(ids("ноутбука")).toEqual([a.id]);
    expect(ids("Зарядка НОУТБУКА")).toEqual([a.id]);
    expect(ids("елка")).toEqual([b.id]);
    expect(ids("ЁЛКА")).toEqual([b.id]);
    expect(ids("cafe")).toEqual([b.id]);
    expect(ids("CAFÉ")).toEqual([b.id]);
  });

  it("wants every word", () => {
    const { say, ids } = make();
    const both = say("budget for the Lisbon trip");
    say("budget for the office");
    say("a trip to Lisbon");
    expect(ids("budget lisbon")).toEqual([both.id]);
    expect(ids("lisbon budget")).toEqual([both.id]);
    expect(ids("budget lisbon paris")).toEqual([]);
  });

  it("reads a word with punctuation inside as its words side by side", () => {
    const { say, ids } = make();
    const a = say("We moved to node.js last year");
    say("js on one node only");
    expect(ids("node.js")).toEqual([a.id]);
    expect(queryTerms("  Node.JS  Ёж ")).toEqual([["node", "js"], ["еж"]]);
  });

  it("puts the newest first", () => {
    const { db, main, ids } = make();
    insertAt(db, "m_mid", main.id, "2026-03-02T10:00:00.000Z", "invoice two");
    insertAt(db, "m_new", main.id, "2026-03-03T10:00:00.000Z", "invoice three");
    insertAt(db, "m_old", main.id, "2026-03-01T10:00:00.000Z", "invoice one");
    expect(ids("invoice")).toEqual(["m_new", "m_mid", "m_old"]);
  });

  it("gives 30 at most unless asked, 100 at the very most, and says when there are more", () => {
    const { db, main, search } = make();
    db.exec("begin");
    for (let i = 0; i < 120; i++) insertAt(db, `m_${i}`, main.id, new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(), `ticket number ${i}`);
    db.exec("commit");
    const first = search.search("ticket");
    expect(first.hits).toHaveLength(30);
    expect(first.more).toBe(true);
    expect(first.hits[0].messageId).toBe("m_119");
    expect(search.search("ticket", { limit: 5 }).hits.map((h) => h.messageId)).toEqual(["m_119", "m_118", "m_117", "m_116", "m_115"]);
    expect(search.search("ticket", { limit: 1000 }).hits).toHaveLength(100);
    expect(search.search("ticket", { limit: 120 }).more).toBe(true);
    for (const bad of [0, -3, Number.NaN, "x" as unknown as number]) expect(search.search("ticket", { limit: bad }).hits).toHaveLength(30);
    const exact = search.search("ticket 7");
    expect(exact.hits.map((h) => h.messageId)).toEqual(["m_79", "m_78", "m_77", "m_76", "m_75", "m_74", "m_73", "m_72", "m_71", "m_70", "m_7"]);
    expect(exact.more).toBe(false);
  });

  it("looks in one conversation when asked", () => {
    const { store, say, ids, main } = make();
    const group = store.createConversation({ kind: "group", title: "Launch", agentId: "ada", members: ["ada", "pio"] });
    const a = say("the launch checklist");
    const b = say("launch is on Friday", group.id);
    expect(ids("launch")).toEqual([b.id, a.id]);
    expect(ids("launch", { conversationId: group.id })).toEqual([b.id]);
    expect(ids("launch", { conversationId: main.id })).toEqual([a.id]);
    expect(ids("launch", { conversationId: "c_none" })).toEqual([]);
  });
});

describe("the index follows the messages", () => {
  it("indexes a changed message anew", () => {
    const { store, say, ids } = make();
    const m = say("draft about pelicans");
    store.updateMessage(m.id, { parts: text("final text about herons") });
    expect(ids("pelicans")).toEqual([]);
    expect(ids("herons")).toEqual([m.id]);
    // A reply as it streams: each flush is found by its words so far.
    const s = store.addMessage({ conversationId: m.conversationId, role: "assistant", parts: [], status: "streaming" });
    expect(ids("flamingo")).toEqual([]);
    store.updateMessage(s.id, { parts: text("a flam") });
    expect(ids("flam")).toEqual([s.id]);
    store.updateMessage(s.id, { parts: text("a flamingo stands"), status: "complete" });
    expect(ids("flamingo stands")).toEqual([s.id]);
    // What changes no words (a status, a model) leaves the index alone.
    store.updateMessage(s.id, { status: "error", model: "x" });
    expect(ids("flamingo")).toEqual([s.id]);
  });

  it("forgets a deleted message, and a deleted chat's messages", () => {
    const { db, store, say, ids } = make();
    const m = say("remember the albatross");
    const kept = say("albatross again");
    store.deleteMessage(m.id);
    expect(ids("albatross")).toEqual([kept.id]);
    const task = store.createTask({ agentId: "ada", title: "Birds", goal: "count", createdBy: "user", background: false });
    say("albatross in the task", task.conversationId);
    expect(ids("albatross")).toHaveLength(2);
    store.deleteTaskData(task.id);
    expect(ids("albatross")).toEqual([kept.id]);
    // A conversation gone without its messages: they are not found either.
    db.prepare("delete from conversations where id = ?").run(kept.conversationId);
    expect(ids("albatross")).toEqual([]);
    expect((db.prepare("select count(*) as n from search_docs").get() as { n: number }).n).toBe(1);
  });

  it("reads what a person can read, not the tools' input and output", () => {
    const { store, main, ids } = make();
    const m = store.addMessage({
      conversationId: main.id,
      role: "assistant",
      status: "complete",
      parts: [
        { type: "text", text: "Here is the weather" },
        { type: "tool_call", id: "1", name: "web_fetch", input: { url: "https://example.com/zeppelin" } },
        { type: "tool_result", id: "1", output: "zeppelin raw page mongoose" },
        { type: "notification", level: "notify", title: "Storm warning", body: "Hail after noon" },
        { type: "attachment", path: "a/b/voice.m4a", name: "voicenote.m4a", transcript: "buy some turmeric" },
        { type: "error", message: "The brain timed out" },
        { type: "note", text: "Switched to the careful model" },
        { type: "approval", approvalId: "ap", summary: "Send the kraken", status: "pending" },
      ],
    });
    for (const q of ["weather", "storm warning", "hail", "voicenote", "turmeric", "timed out", "careful"]) expect(ids(q), q).toEqual([m.id]);
    for (const q of ["zeppelin", "mongoose", "web_fetch", "kraken", "tool_result", "notify"]) expect(ids(q), q).toEqual([]);
  });

  it("leaves a quiet message out until it is kept", () => {
    const { store, main, ids } = make();
    const m = store.addMessage({ conversationId: main.id, role: "assistant", parts: text("a quiet remark about saffron"), status: "complete", quiet: true });
    expect(ids("saffron")).toEqual([]);
    store.updateMessage(m.id, { quiet: false });
    expect(ids("saffron")).toEqual([m.id]);
  });

  it("never fails a write over parts it cannot read", () => {
    const { db, main, ids } = make();
    const ins = db.prepare("insert into messages(id, conversation_id, role, parts, status, quiet, created_at) values (?, ?, 'user', ?, 'complete', 0, '2026-01-01T00:00:00.000Z')");
    ins.run("m_bad", main.id, "not json at all");
    ins.run("m_odd", main.id, JSON.stringify(["walrus", 5, null, { type: "text" }, { type: "text", text: 7 }, { text: "walrus" }]));
    ins.run("m_obj", main.id, JSON.stringify({ type: "text", text: "walrus" }));
    expect(ids("walrus")).toEqual([]);
    db.prepare("update messages set parts = ? where id = 'm_bad'").run(JSON.stringify(text("a walrus at last")));
    expect(ids("walrus")).toEqual(["m_bad"]);
  });
});

describe("what a query may be", () => {
  it("takes FTS syntax as plain words, and no words as nothing", () => {
    const { say, ids, search } = make();
    const m = say("foo and bar walk into a column:filter");
    say("only foo here");
    for (const q of ['foo* OR (bar', '"foo', 'foo" "bar', "NEAR(foo bar)", "^foo", "col:foo", "foo AND", "foo -bar", "foo + bar", "{foo bar}", "foo*bar", "(((", 'foo "" bar']) {
      expect(() => search.search(q), q).not.toThrow();
    }
    // "OR" and "NEAR" are words to look for, "-" excludes nothing, "col:" names no column.
    expect(ids("foo* OR (bar")).toEqual([]);
    expect(ids("NEAR(foo bar)")).toEqual([]);
    expect(ids('"foo" (bar)')).toEqual([m.id]);
    expect(ids("foo* AND (bar")).toEqual([m.id]);
    expect(ids("column:filter")).toEqual([m.id]);
    expect(ids("foo -bar")).toEqual([m.id]);
    for (const q of ["", "   ", "f", "*", '"', "()", "- + :", "… !"]) expect(search.search(q), JSON.stringify(q)).toEqual({ hits: [], more: false });
    expect(search.search(undefined as unknown as string)).toEqual({ hits: [], more: false });
    expect(() => search.search("word ".repeat(500))).not.toThrow();
  });
});

describe("a hit", () => {
  it("marks the matched words in a snippet around the first of them", () => {
    const { say, search } = make();
    const filler = "Lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor. ";
    say(`${filler}${filler}Потом   мы\n\nкупили НОУТБУКИ и зарядку, а старый ноутбук отдали.\t${filler}${filler}`);
    const [h] = search.search("зарядку ноутбук").hits;
    expect(marked(h)).toEqual(["НОУТБУК", "зарядку", "ноутбук"]);
    expect(h.snippet.startsWith("…")).toBe(true);
    expect(h.snippet.endsWith("…")).toBe(true);
    expect(h.snippet).not.toMatch(/\s\s|\n|\t/);
    expect(h.snippet.length).toBeLessThanOrEqual(162);
    expect(h.snippet.length).toBeGreaterThan(100);
    expect(h.snippet).toContain("мы купили НОУТБУКИ и зарядку");

    say("Short and whole: the ёлка stays");
    const [s] = search.search("елка").hits;
    expect(s.snippet).toBe("Short and whole: the ёлка stays");
    expect(s.marks).toEqual([[21, 25]]);

    say(`${filler}${filler}${filler}the very last word is zanzibar`);
    const [end] = search.search("zanz").hits;
    expect(marked(end)).toEqual(["zanz"]);
    expect(end.snippet.endsWith("zanzibar")).toBe(true);
    expect(end.snippet.length).toBeGreaterThan(100);
  });

  it("says which chat it is in and where the UI shows it", () => {
    const { db, store, say, search } = make();
    const hit = (q: string) => search.search(q).hits[0];
    const m = say("okapi in the dialog");
    expect(hit("okapi")).toEqual({
      messageId: m.id,
      conversationId: m.conversationId,
      role: "assistant",
      agentId: "ada",
      snippet: "okapi in the dialog",
      marks: [[0, 5]],
      createdAt: m.createdAt,
      chat: { kind: "main", title: "Ada" },
      path: "/agent/ada",
    });
    // The person's own message: the chat's agent.
    const odd = store.agentConversation("team/пио");
    store.addMessage({ conversationId: odd.id, role: "user", parts: text("tapir from me"), status: "complete" });
    expect(hit("tapir")).toMatchObject({ role: "user", agentId: "team/пио", chat: { kind: "main", title: "team/пио" }, path: `/agent/${encodeURIComponent("team/пио")}` });

    const group = store.createConversation({ kind: "group", title: "Zoo crew", agentId: "ada", members: ["ada", "pio"] });
    store.addMessage({ conversationId: group.id, role: "assistant", parts: text("quokka in the group"), status: "complete", agentId: "pio" });
    expect(hit("quokka")).toMatchObject({ agentId: "pio", chat: { kind: "group", title: "Zoo crew" }, path: `/chat/${group.id}` });

    const setup = store.createConversation({ kind: "setup", title: "New channel", agentId: "ada", purpose: "feed" });
    say("numbat in the setup chat", setup.id);
    expect(hit("numbat")).toMatchObject({ chat: { kind: "setup", title: "New channel" }, path: `/chat/${setup.id}` });

    const task = store.createTask({ agentId: "ada", title: "Count the wombats", goal: "count", createdBy: "user", background: false });
    store.updateConversation(task.conversationId, { title: "an older title" });
    say("wombat in the task", task.conversationId);
    expect(hit("wombat")).toMatchObject({ taskId: task.id, chat: { kind: "task", title: "Count the wombats" }, path: `/tasks/${task.id}` });

    db.prepare("insert into projects(id, name, machine, path, base_branch, created_at, updated_at) values ('p_1', 'Site', 'local', '/x', 'main', 't', 't')").run();
    const job = store.createTask({ agentId: "ada", title: "Sign-in page", goal: "build", createdBy: "user", background: false, projectId: "p_1" });
    say("dingo in the project task", job.conversationId);
    expect(hit("dingo")).toMatchObject({ taskId: job.id, chat: { kind: "task", title: "Sign-in page" }, path: `/projects/p_1/${job.id}` });
    // A workflow step's own thread opens with the project task it belongs to.
    const stage = store.createTask({ agentId: "pio", title: "Review", goal: "review", createdBy: "agent", background: false, kind: "stage", projectId: "p_1", parentTaskId: job.id });
    say("echidna in the review step", stage.conversationId);
    expect(hit("echidna")).toMatchObject({ taskId: stage.id, chat: { kind: "task", title: "Review" }, path: `/projects/p_1/${job.id}` });

    // A task's report in the dialog keeps the task's id; the chat is still the dialog.
    store.addMessage({ conversationId: m.conversationId, role: "assistant", parts: text("bilby report"), status: "complete", agentId: "ada", taskId: task.id });
    expect(hit("bilby")).toMatchObject({ taskId: task.id, chat: { kind: "main", title: "Ada" }, path: "/agent/ada" });
  });
});

describe("the first build", () => {
  function seeded(n: number) {
    const db = openDb(":memory:");
    const store = new Store(db, new EventBus());
    const main = store.agentConversation("ada");
    for (let i = 0; i < n; i++) insertAt(db, `m_${i}`, main.id, new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(), `heron sighting ${i}`);
    return { db, store, main };
  }

  it("indexes the messages that were there, in the background, a few at a time", async () => {
    const { db, store, main } = seeded(25);
    const search = new MessageSearch({ db, agentName, chunk: 4, pauseMs: 2, log: () => {} });
    // The hub answers at once: nothing is indexed yet.
    expect(search.building()).toBe(true);
    expect(search.search("heron").hits).toEqual([]);
    // What is written while it builds is found right away, and counted once.
    const fresh = store.addMessage({ conversationId: main.id, role: "user", parts: text("a heron just now"), status: "complete" });
    expect(search.search("heron").hits.map((h) => h.messageId)).toEqual([fresh.id]);
    store.updateMessage("m_20", { parts: text("heron sighting twenty, corrected") });
    await until(() => search.search("heron", { limit: 100 }).hits.length > 2, "the first steps");
    await until(() => !search.building(), "the first build");
    const all = search.search("heron", { limit: 100 });
    expect(all.hits).toHaveLength(26);
    expect(new Set(all.hits.map((h) => h.messageId)).size).toBe(26);
    expect(search.search("corrected").hits.map((h) => h.messageId)).toEqual(["m_20"]);
    expect((db.prepare("select count(*) as n from search_docs").get() as { n: number }).n).toBe(26);
    search.stop();
  });

  it("carries on after a stop midway, and is not done twice", () => {
    const { db } = seeded(10);
    const first = new MessageSearch({ db, agentName, chunk: 3, pauseMs: 60_000, log: () => {} });
    (first as unknown as { step(): void }).step();
    expect(first.search("heron").hits).toHaveLength(3);
    first.stop();
    expect(first.building()).toBe(false);
    const second = new MessageSearch({ db, agentName, chunk: 3, pauseMs: 60_000, log: () => {} });
    expect(second.building()).toBe(true);
    second.buildNow();
    expect(second.building()).toBe(false);
    expect(second.search("heron").hits).toHaveLength(10);
    second.stop();
    const third = new MessageSearch({ db, agentName, log: () => {} });
    expect(third.building()).toBe(false);
    expect(third.search("heron").hits).toHaveLength(10);
  });

  it("has nothing to build in a new hub, and keeps the index in the database file", () => {
    const file = join(mkdtempSync(join(tmpdir(), "piomio-search-")), "piomio.db");
    const a = make(openDb(file));
    expect(a.search.building()).toBe(false);
    const m = a.say("persisted ibis");
    a.search.stop();
    a.db.close();
    const db = openDb(file);
    const search = new MessageSearch({ db, agentName, log: () => {} });
    expect(search.building()).toBe(false);
    expect(search.search("ibis").hits.map((h) => h.messageId)).toEqual([m.id]);
    // A lost piece (a trigger dropped by hand): all of it is made and built again.
    db.exec("drop trigger messages_search_upd");
    const again = new MessageSearch({ db, agentName, log: () => {} });
    expect(again.building()).toBe(true);
    again.buildNow();
    expect(again.search("ibis").hits.map((h) => h.messageId)).toEqual([m.id]);
    again.stop();
    db.close();
  });
});

describe("replicas", () => {
  const replica = (origin: string) => {
    const x = make();
    const repl = new DbReplicator({ db: x.db, origin, tables: MAIN_TABLES });
    repl.install();
    // The dialog was made before the replicator looked: it is logged from here.
    x.store.touchConversation(x.main.id);
    return { ...x, repl };
  };
  const sync = (from: ReturnType<typeof replica>, to: ReturnType<typeof replica>) => {
    from.repl.drain();
    return to.repl.apply(from.repl.changesSince(to.repl.vector()).entries);
  };

  it("each keeps its own index: replicated rows are indexed where they land, the index itself never travels", () => {
    const lead = replica("lead");
    const standby = replica("standby");
    sync(lead, standby);
    const m = lead.say("the capybara memo");
    const gone = lead.say("capybara to delete");
    sync(lead, standby);
    expect(standby.ids("capybara")).toEqual([gone.id, m.id]);
    expect(standby.search.search("capybara").hits[1]).toMatchObject({ chat: { kind: "main", title: "Ada" }, path: "/agent/ada" });

    lead.store.updateMessage(m.id, { parts: text("the manatee memo") });
    lead.store.deleteMessage(gone.id);
    // A change of status alone rewrites the whole row on the standby: its words did not change, nor does its index.
    const docs = () => standby.db.prepare("select id, body from search_docs order by id").all();
    sync(lead, standby);
    const before = docs();
    lead.store.updateMessage(m.id, { status: "error" });
    expect(sync(lead, standby).applied).toBeGreaterThan(0);
    expect(docs()).toEqual(before);
    expect(standby.ids("capybara")).toEqual([]);
    expect(standby.ids("manatee")).toEqual([m.id]);

    // And back: the standby takes the lead and writes.
    const back = standby.say("the standby's narwhal");
    sync(standby, lead);
    expect(lead.ids("narwhal")).toEqual([back.id]);

    for (const r of [lead, standby]) {
      const logged = (r.db.prepare("select distinct tbl from repl_log").all() as Array<{ tbl: string }>).map((x) => x.tbl);
      expect(logged).toContain("messages");
      expect(logged.filter((t) => t.startsWith("search_") || t.startsWith("messages_fts"))).toEqual([]);
      expect(r.db.prepare("select 1 from repl_pending where tbl like 'search_%' or tbl like 'messages_fts%'").get()).toBeUndefined();
    }
  });

  it("a new replica's copy of the database finds the same messages", () => {
    const lead = replica("lead");
    const first = lead.say("pangolin one");
    const second = lead.say("pangolin two");
    const third = lead.say("the axolotl");
    // Gaps in the rowids: VACUUM INTO numbers the copy's messages anew.
    lead.store.deleteMessage(first.id);
    const file = join(mkdtempSync(join(tmpdir(), "piomio-search-")), "copy.db");
    lead.repl.snapshot(file);
    const db = new DatabaseSync(file);
    const copy = new MessageSearch({ db, agentName, log: () => {} });
    expect(copy.building()).toBe(false);
    expect(copy.search("pangolin").hits.map((h) => [h.messageId, h.snippet])).toEqual([[second.id, "pangolin two"]]);
    expect(copy.search("axolotl").hits.map((h) => [h.messageId, h.snippet])).toEqual([[third.id, "the axolotl"]]);
    db.close();
  });
});

describe("GET /api/search", () => {
  let hub: Hub;
  let base = "";
  let cookie = "";

  const get = async (path: string) => {
    const r = await fetch(base + path, { headers: { origin: base, ...(cookie ? { cookie } : {}) } });
    return { status: r.status, body: r.status === 200 ? ((await r.json()) as { hits: SearchHit[]; more: boolean }) : undefined };
  };

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const fixtures = join(import.meta.dirname, "fixtures");
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "piomio-search-hub-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    base = config.publicUrl;
    const r = await fetch(`${base}/api/auth/setup`, {
      method: "POST",
      headers: { origin: base, "content-type": "application/json" },
      body: JSON.stringify({ token: hub.auth.setupToken, password: "integration-pass-1" }),
    });
    expect(r.status).toBe(200);
    cookie = r.headers.get("set-cookie")!.split(";")[0];
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("answers the signed-in person, with the agent's name on its dialog", async () => {
    const conv = hub.store.agentConversation("assistant");
    const m = hub.store.addMessage({ conversationId: conv.id, role: "assistant", parts: text("Счёт за Ноутбуки оплачен"), status: "complete", agentId: "assistant" });
    const other = hub.store.createConversation({ kind: "chat", title: "Old chat", agentId: "assistant" });
    hub.store.addMessage({ conversationId: other.id, role: "user", parts: text("ноутбук в другом чате"), status: "complete" });

    const r = await get(`/api/search?q=${encodeURIComponent("счет ноутбук")}`);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      hits: [
        {
          messageId: m.id,
          conversationId: conv.id,
          role: "assistant",
          agentId: "assistant",
          snippet: "Счёт за Ноутбуки оплачен",
          marks: [
            [0, 4],
            [8, 15],
          ],
          createdAt: m.createdAt,
          chat: { kind: "main", title: "Тестовый ассистент" },
          path: "/agent/assistant",
        },
      ],
      more: false,
    });
    const two = await get(`/api/search?q=${encodeURIComponent("НОУТБУК")}&limit=1`);
    expect(two.body!.hits.map((h) => h.conversationId)).toEqual([other.id]);
    expect(two.body!.more).toBe(true);
    const one = await get(`/api/search?q=${encodeURIComponent("ноутбук")}&conversation=${conv.id}`);
    expect(one.body!.hits.map((h) => h.messageId)).toEqual([m.id]);
  });

  it("finds nothing for what is not a query, and is closed to strangers", async () => {
    for (const q of ["", "?q=", "?q=%22", "?q=a", "?q=foo*%20OR%20(bar", "?q=x&q=y", "?q=ноутбук&limit=abc&conversation=", "?limit=5"]) {
      const r = await get(`/api/search${q}`);
      expect(r.status, q).toBe(200);
      if (!q.includes("limit=abc")) expect(r.body, q).toEqual({ hits: [], more: false });
    }
    expect((await get("/api/search?q=ноутбук&limit=abc&conversation=")).body!.hits).toHaveLength(2);
    cookie = "";
    expect((await get("/api/search?q=ноутбук")).status).toBe(401);
  });
});
