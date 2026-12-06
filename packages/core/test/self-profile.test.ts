// Every agent changes its own profile when the user asks in its dialog (profile_update): the edit lands in its
// definition, its next reply runs on the new instructions, and after outside content the user approves it first.
// Uses the scripted fake brain (test/fixtures/plugins/fakebrain): "CALL <tool> <json>", "PROMPT?".
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { freePort } from "@piomio/testkit";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hub, loadConfig } from "../src/index.ts";
import { agentFromMarkdown, agentToMarkdown, localizedAgent, patchAgent } from "../src/agents.ts";

const fixtures = join(import.meta.dirname, "fixtures");

async function until<T>(fn: () => Promise<T | undefined | false> | T | undefined | false, what: string, timeoutMs = 15_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await fn();
    if (v) return v as T;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe("an agent edits its own profile", () => {
  let hub: Hub;
  let base = "";
  let cookie = "";
  let csrf = "";
  let conv = "";

  const req = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> => {
    const r = await fetch(base + path, {
      method,
      headers: { origin: base, ...(cookie ? { cookie } : {}), ...(csrf ? { "x-csrf": csrf } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = r.headers.get("set-cookie");
    if (sc) cookie = sc.split(";")[0];
    const text = await r.text();
    try {
      return { status: r.status, json: JSON.parse(text) };
    } catch {
      return { status: r.status, json: text };
    }
  };
  const ok = async (method: string, path: string, body?: unknown) => {
    const r = await req(method, path, body);
    if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.json)}`);
    return r.json;
  };
  const messages = async (): Promise<any[]> => ok("GET", `/api/conversations/${conv}/messages`);
  /** Send a message and wait for the fake brain's finished reply to it; returns the reply's text. */
  const say = async (text: string, reply: RegExp): Promise<string> => {
    const sent = await ok("POST", `/api/conversations/${conv}/messages`, { text });
    const m = await until(async () => {
      const msgs = await messages();
      const after = msgs.slice(msgs.findIndex((x) => x.id === sent.id) + 1);
      return after.find((x) => x.role === "assistant" && x.status !== "streaming" && x.parts.some((p: any) => p.type === "text" && reply.test(p.text)));
    }, `reply matching ${reply}`);
    return m.parts.find((p: any) => p.type === "text" && reply.test(p.text)).text;
  };
  const sessions = () => hub.db.prepare("select id from sessions where conversation_id = ?").all(conv) as Array<{ id: string }>;

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-self-profile-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    base = config.publicUrl;
    await until(() => hub.brains.has("fake@local"), "fake brain");
    await ok("POST", "/api/auth/setup", { token: hub.auth.setupToken, password: "integration-pass-1" });
    csrf = (await ok("GET", "/api/bootstrap")).csrf;
    // A team member, not the default agent.
    hub.saveAgent(agentFromMarkdown("lyapa", "---\nname: Ляпа\ndescription: Она помогает с текстами\nbrains: [fake@local]\n---\nТы Ляпа, она пишет тексты.", "user"), "user");
    conv = hub.store.agentConversation("lyapa").id;
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("reads its own profile with the exact instructions", async () => {
    const r = await say("CALL profile_update {}", /^tool said: \{/);
    expect(JSON.parse(r.slice("tool said: ".length))).toMatchObject({ id: "lyapa", name: "Ляпа", description: "Она помогает с текстами", prompt: "Ты Ляпа, она пишет тексты." });
    expect(await say("PROMPT?", /prompt:/)).toBe("fake prompt: Ты Ляпа, она пишет тексты. | in system prompt: true");
  });

  it("does not get the hub administration tools", async () => {
    expect(await say('CALL hub_agent_save {"id":"lyapa","description":"x"}', /^tool said:/)).toMatch(/not available/);
    expect(hub.agents.get("lyapa")?.description).toBe("Она помогает с текстами");
  });

  it("changes its description and instructions; the next reply runs on them in the same session", async () => {
    const r = await say('CALL profile_update {"description":"Он помогает с текстами","prompt":"Ты Ляпа, он пишет тексты."}', /^tool said:/);
    expect(r).toMatch(/Saved: description, prompt/);
    expect(hub.agents.get("lyapa")).toMatchObject({ description: "Он помогает с текстами", prompt: "Ты Ляпа, он пишет тексты.", source: "user" });
    expect(await say("PROMPT?", /prompt:/)).toBe("fake prompt: Ты Ляпа, он пишет тексты. | in system prompt: true");
    // Reopened on the same brain: the same session row, so the brain resumes the conversation.
    expect(sessions()).toHaveLength(1);
  });

  it("rejects an empty name and a bad avatar", async () => {
    expect(await say('CALL profile_update {"name":"  "}', /^tool said:/)).toMatch(/name cannot be empty/);
    expect(await say('CALL profile_update {"avatar":{"color":"plaid","shape":"blob"}}', /^tool said:/)).toMatch(/Invalid avatar/);
    expect(hub.agents.get("lyapa")?.name).toBe("Ляпа");
  });

  it("writes the requests its empty dialog offers, whole or not at all", async () => {
    const starters = ["Поправь этот абзац", "Придумай заголовок для поста", "Сократи текст вдвое"];
    expect(await say(`CALL profile_update ${JSON.stringify({ starters })}`, /^tool said:/)).toMatch(/Saved: starters/);
    expect(hub.agents.get("lyapa")?.starters).toEqual(starters);
    expect(JSON.parse((await say("CALL profile_update {}", /^tool said: \{/)).slice("tool said: ".length)).starters).toEqual(starters);
    // The agent list the UI reads carries them.
    expect(((await ok("GET", "/api/agents")) as any[]).find((a) => a.id === "lyapa").starters).toEqual(starters);

    expect(await say(`CALL profile_update ${JSON.stringify({ starters: ["ok", "x".repeat(81)] })}`, /^tool said:/)).toMatch(/starters: at most 3 different requests/);
    expect(await say(`CALL profile_update ${JSON.stringify({ starters: ["a", "b", "c", "d"] })}`, /^tool said:/)).toMatch(/starters: at most 3 different requests/);
    expect(hub.agents.get("lyapa")?.starters).toEqual(starters);

    // The form's way to the same field.
    expect((await req("PUT", "/api/agents/lyapa", { starters: ["two\nlines"] })).status).toBe(400);
    expect((await ok("PUT", "/api/agents/lyapa", { starters: [" Проверь запятые "] })).starters).toEqual(["Проверь запятые"]);
    expect(hub.agents.get("lyapa")).toMatchObject({ name: "Ляпа", prompt: "Ты Ляпа, он пишет тексты." });

    expect(await say('CALL profile_update {"starters":[]}', /^tool said:/)).toMatch(/Saved: starters/);
    expect(hub.agents.get("lyapa")?.starters).toBeUndefined();
  });

  it("after outside content, reads freely but changes only with the user's approval", async () => {
    for (const s of sessions()) hub.store.updateSession(s.id, { tainted: true });
    expect(await say("CALL profile_update {}", /^tool said: \{/)).toContain("Ляпа");
    expect(hub.approvals.list(["pending"])).toHaveLength(0);

    await ok("POST", `/api/conversations/${conv}/messages`, { text: 'CALL profile_update {"name":"Ляп"}' });
    const pending = await until(() => hub.approvals.list(["pending"]).find((a) => a.tool === "profile_update"), "approval");
    expect(pending).toMatchObject({ agentId: "lyapa", tainted: true, input: { name: "Ляп" } });
    expect(pending.summary).toMatch(/profile|профиль/);
    expect(hub.agents.get("lyapa")?.name).toBe("Ляпа");

    hub.approvals.resolve(pending.id, "approve", { via: "console" });
    await until(() => hub.agents.get("lyapa")?.name === "Ляп", "approved rename");
  });

  it("a translated agent keeps its other language", () => {
    const a = agentFromMarkdown("x", "---\nname: Writer\ndescription: Writes\ni18n:\n  ru:\n    name: Писатель\n    description: Пишет\n---\nHi", "user");
    const ru = patchAgent(a, { description: "Пишет тексты", prompt: "Hello" }, "ru");
    expect(ru).toMatchObject({ name: "Writer", description: "Writes", prompt: "Hello", i18n: { ru: { name: "Писатель", description: "Пишет тексты" } } });
    expect(patchAgent(a, { description: "Writes texts" }, "en")).toMatchObject({ description: "Writes texts", i18n: { ru: { description: "Пишет" } } });
  });

  describe("starters", () => {
    const file = [
      "---",
      "name: Writer",
      "description: Writes",
      'starters: ["Fix this paragraph", "Write a headline for my post", "Cut this text in half"]',
      "i18n:",
      "  ru:",
      "    name: Писатель",
      '    starters: ["Поправь этот абзац", "Придумай заголовок для поста", "Сократи текст вдвое"]',
      "---",
      "Hi",
    ].join("\n");
    const en = ["Fix this paragraph", "Write a headline for my post", "Cut this text in half"];
    const ru = ["Поправь этот абзац", "Придумай заголовок для поста", "Сократи текст вдвое"];

    it("are kept in the agent's file, in every language it has", () => {
      const a = agentFromMarkdown("writer", file, "user");
      expect(a.starters).toEqual(en);
      expect(a.i18n?.ru?.starters).toEqual(ru);
      const again = agentFromMarkdown("writer", agentToMarkdown(a), "user");
      expect(again).toEqual(a);
      // No starters, no field.
      const plain = agentFromMarkdown("x", "---\nname: X\n---\nHi", "user");
      expect(plain).not.toHaveProperty("starters");
      expect(agentToMarkdown(plain)).not.toContain("starters");
    });

    it("that do not fit are left out of a file instead of failing the agent", () => {
      const long = "x".repeat(81);
      const a = agentFromMarkdown("x", `---\nname: X\nstarters:\n  - "  One  "\n  - ""\n  - ${long}\n  - "two\\nlines"\n  - 5\n  - Two\n  - Three\n  - Four\ni18n:\n  ru:\n    starters: [${long}]\n---\nHi`, "user");
      expect(a).toMatchObject({ name: "X", prompt: "Hi", starters: ["One", "Two", "Three"] });
      expect(a.i18n?.ru).toEqual({});
      expect(agentFromMarkdown("x", "---\nname: X\nstarters: Find flights\n---\nHi", "user")).not.toHaveProperty("starters");
      // Written out the same way, whatever the object held.
      expect(agentFromMarkdown("x", agentToMarkdown({ ...a, starters: ["One", long, ""] }), "user").starters).toEqual(["One"]);
    });

    it("reach the UI in its language, the definition's own where there is no translation", () => {
      const a = agentFromMarkdown("writer", file, "user");
      expect(localizedAgent(a, "ru")).toMatchObject({ name: "Писатель", description: "Writes", starters: ru });
      expect(localizedAgent(a, "en").starters).toEqual(en);
      const half = agentFromMarkdown("writer", file.replace(/\n {4}starters: .*/, ""), "user");
      expect(localizedAgent(half, "ru")).toMatchObject({ name: "Писатель", starters: en });
    });

    it("are edited in the reader's language and taken away in every language", () => {
      const a = agentFromMarkdown("writer", file, "user");
      const edited = patchAgent(a, { starters: [" Найди опечатки ", "x".repeat(81)] }, "ru");
      expect(edited).toMatchObject({ starters: en, i18n: { ru: { name: "Писатель", starters: ["Найди опечатки"] } } });
      expect(patchAgent(a, { starters: ["Find typos"] }, "en")).toMatchObject({ starters: ["Find typos"], i18n: { ru: { starters: ru } } });
      // Untouched by a patch of something else.
      expect(patchAgent(a, { prompt: "Hello" }, "ru")).toMatchObject({ prompt: "Hello", starters: en, i18n: { ru: { starters: ru } } });
      const none = patchAgent(a, { starters: [] }, "ru");
      expect(none).not.toHaveProperty("starters");
      expect(none.i18n).toEqual({ ru: { name: "Писатель" } });
      expect(agentToMarkdown(none)).not.toContain("starters");
    });

    it("come with every agent the hub ships, in English and Russian (the always-on companion has none)", () => {
      const root = join(import.meta.dirname, "../../..");
      const dirs = [join(root, "agents"), ...readdirSync(join(root, "plugins")).map((p) => join(root, "plugins", p, "agents"))].filter((d) => existsSync(d));
      const shipped = dirs.flatMap((d) => readdirSync(d).filter((f) => f.endsWith(".md")).map((f) => agentFromMarkdown(f.slice(0, -3), readFileSync(join(d, f), "utf8"), "builtin")));
      expect(shipped.map((a) => a.id)).toEqual(expect.arrayContaining(["assistant", "researcher"]));
      for (const a of shipped) {
        if (a.companion) continue;
        expect(a.starters, a.id).toHaveLength(3);
        expect(a.i18n?.ru?.starters, a.id).toHaveLength(3);
        for (const s of a.i18n!.ru!.starters!) expect(s, a.id).toMatch(/[а-яё]/i);
      }
    });
  });
});
