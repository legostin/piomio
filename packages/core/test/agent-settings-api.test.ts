// What the agent's settings page asks of the hub beyond the agent PUT it always had: the person's own way to say who
// holds a skill (the chat has hub_skill_assign), an old model that can be cleared, and a thinking that is saved clean.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";

const fixtures = join(import.meta.dirname, "fixtures");

describe("the agent's settings page and the hub", () => {
  let hub: Hub;
  let put: (path: string, body: unknown) => Promise<Response>;
  let get: (path: string) => Promise<any>;

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const dataDir = mkdtempSync(join(tmpdir(), "piomio-agent-settings-"));
    mkdirSync(join(dataDir, "skills", "post"), { recursive: true });
    writeFileSync(join(dataDir, "skills", "post", "SKILL.md"), "---\nname: post\ndescription: post things\n---\nDo post.");
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir, builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    for (const [id, name] of [["smm", "SMM"], ["leo", "Leo"]]) hub.saveAgent({ ...hub.agents.get("assistant")!, id, name, source: "user" }, "test");

    const base = hub.config.publicUrl;
    const send = (method: string, path: string, body: unknown, headers: Record<string, string> = {}) =>
      fetch(base + path, { method, headers: { "content-type": "application/json", origin: base, ...headers }, body: JSON.stringify(body) });
    const setup = await send("POST", "/api/auth/setup", { token: hub.auth.setupToken, password: "agent-settings-test-pass" });
    const cookie = setup.headers.get("set-cookie")!.split(";")[0]!;
    const csrf = (await (await fetch(base + "/api/bootstrap", { headers: { cookie } })).json()).csrf as string;
    put = (path, body) => send("PUT", path, body, { cookie, "x-csrf": csrf });
    get = async (path) => (await fetch(base + path, { headers: { cookie } })).json();
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("the person gives a skill to an agent and back to the team", async () => {
    expect(await (await put("/api/skills/post/agents", { agents: ["SMM ", "smm"] })).json()).toEqual({ name: "post", agents: ["smm"] });
    expect((await get("/api/skills")).find((s: any) => s.name === "post").agents).toEqual(["smm"]);
    expect(hub.audit.list({ limit: 5 }).some((e) => e.actor === "user" && e.action === "skill.assign")).toBe(true);
    expect((await (await put("/api/skills/post/agents", { agents: [] })).json()).agents).toEqual([]);
  });

  it("refuses a skill or an agent that is not there, and a list that is not one", async () => {
    expect((await put("/api/skills/nope/agents", { agents: [] })).status).toBe(404);
    expect((await put("/api/skills/post/agents", { agents: ["ghost"] })).status).toBe(400);
    expect((await put("/api/skills/post/agents", { agents: "smm" })).status).toBe(400);
    expect((await get("/api/skills")).find((s: any) => s.name === "post").agents).toEqual([]);
  });

  it("the agent PUT clears the old model and keeps only a well-formed thinking", async () => {
    expect((await (await put("/api/agents/leo", { model: "opus" })).json()).model).toBe("opus");
    expect((await (await put("/api/agents/leo", { model: null })).json()).model).toBeUndefined();
    expect(hub.agents.get("leo")?.model).toBeUndefined();
    await put("/api/agents/leo", { model: "opus" });
    expect((await (await put("/api/agents/leo", { model: "  " })).json()).model).toBeUndefined();
    const saved = await (await put("/api/agents/leo", { thinking: { chat: { preset: "deep", junk: 1 }, nope: { preset: "fast" } } })).json();
    expect(saved.thinking).toEqual({ chat: { preset: "deep" } });
    expect((await (await put("/api/agents/leo", { thinking: {} })).json()).thinking).toBeUndefined();
  });
});
