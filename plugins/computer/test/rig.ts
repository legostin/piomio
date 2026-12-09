// The plugin's parts wired as index.ts wires them, against the testkit's stand-in for a Mac's desktop app and a host
// that notes what the plugin asks of the hub. Tests call the tools as an agent's session would.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import type { PluginHttpRequest, PluginHttpResponse } from "@piomio/plugin-sdk";
import type { ToolCallContext, ToolResult } from "@piomio/shared";
import { AppLink } from "@piomio/node";
import { fakeApp, startFakeComputer, type FakeComputer } from "@piomio/testkit";
import { Asking } from "../server/asking.ts";
import { Engine } from "../server/engine.ts";
import { httpHandler } from "../server/http.ts";
import { Journal } from "../server/journal.ts";
import { Teaching } from "../server/teaching.ts";
import { registerTools } from "../server/tools.ts";
import { View } from "../server/view.ts";

/** Who calls a tool: the session and its agent, in the foreground of a chat unless said otherwise. */
export interface As {
  session?: string;
  agent?: string;
  background?: boolean;
  taskId?: string;
}

export interface Rig {
  fake: FakeComputer;
  engine: Engine;
  view: View;
  teaching: Teaching;
  asking: Asking;
  journal: Journal;
  specs: Map<string, any>;
  emitted: Array<{ channel: string; payload: any }>;
  /** Files sent into a session's workspace: their names, and what was in them. */
  delivered: string[];
  files: Map<string, Buffer>;
  /** Every conversations.tell. */
  told: Array<Record<string, any>>;
  /** Every piece of speech the hub was asked to write down. */
  transcribed: Array<Record<string, any>>;
  /** Every computer.call's params, as the hub gets them. */
  hubCalls: Array<Record<string, any>>;
  /**
   * The vault's login items by id: their fields and the apps (bundle ids) each may be typed into. The stand-in refuses
   * as the hub's vault does: an unknown item, an item that is no login for this plugin, an app the item does not name.
   */
  vault: Map<string, { fields: Record<string, string>; apps: string[] }>;
  /** Every ctx.vault.get: the item asked for and with what. */
  vaultGets: Array<{ ref: string; opts?: Record<string, any> }>;
  /** Every core notify. */
  notified: Array<Record<string, any>>;
  /** Every tasks.waitForPerson. */
  waited: Array<Record<string, any>>;
  /** The hub's tasks by id, for tasks.get (a task that is not here was deleted). */
  tasks: Map<string, { id: string; status: string }>;
  /** The plugin's storage on the hub. */
  storage: Map<string, unknown>;
  /** Every line the plugin logged. */
  logged: string[];
  /** The plugin's own HTTP endpoint, as the person's UI calls it. */
  http(method: string, path: string, body?: unknown, o?: { public?: boolean }): Promise<PluginHttpResponse>;
  /** The plugin's parts stopped and made anew over the same hub and storage, as after a hub restart. */
  restart(): Promise<void>;
  /** Calls a tool as an agent's session; the result's text. */
  tool(name: string, input?: Record<string, unknown>, o?: As): Promise<string>;
  raw(name: string, input?: Record<string, unknown>, o?: As): Promise<ToolResult>;
  close(): Promise<void>;
}

const rigs: Rig[] = [];

afterEach(async () => {
  for (const r of rigs.splice(0)) await r.close();
});

export const mail = () =>
  fakeApp(
    "com.apple.mail",
    "Mail",
    [
      { role: "button", name: "Send", bounds: { x: 10, y: 10, width: 60, height: 20 } },
      { role: "text field", name: "To" },
      { role: "text area", name: "Message", bounds: { x: 10, y: 100, width: 300, height: 150 } },
      { role: "button", name: "Save as Draft" },
      { role: "password field", name: "Password", secure: true, bounds: { x: 10, y: 420, width: 200, height: 20 } },
      { role: "button", name: "Delete", bounds: { x: 100, y: 10, width: 60, height: 20 } },
    ],
    { version: "16.0" },
  );

/**
 * `version`: what the Mac's desktop app can do (3 types from the vault, asks the person and has the switches; 2
 * records what the person shows; 1 is an app from before). `speech`: whether the hub can write speech down.
 */
export async function rig(o: { online?: boolean; wait?: number; version?: 1 | 2 | 3; speech?: boolean } = {}): Promise<Rig> {
  const version = o.version ?? 2;
  // An app that knows the switches says which one each app belongs to.
  const kind = <K extends string>(k: K) => (version >= 3 ? { kind: k } : {});
  const fake = await startFakeComputer({
    version,
    apps: [
      mail(),
      fakeApp("com.apple.Notes", "Notes", [{ role: "button", name: "New Note" }]),
      fakeApp("com.apple.Terminal", "Terminal", [{ role: "text area", name: "shell", focused: true }], { closed: "terminal", ...kind("terminals") } as any),
      fakeApp("com.apple.Safari", "Safari", [{ role: "link", name: "News" }, { role: "text field", name: "Address", focused: true }, { role: "password field", name: "Password", secure: true }], { readOnly: true, ...kind("browsers") } as any),
      fakeApp("com.apple.TextEdit", "TextEdit", [{ role: "button", name: "Bold", bounds: { x: 10, y: 10, width: 30, height: 20 } }, { role: "text area", name: "", bounds: { x: 0, y: 40, width: 800, height: 500 } }]),
      fakeApp("com.apple.Numbers", "Numbers", [], { running: false, windows: [] }),
    ],
  });
  const link = AppLink.fromEnv(fake.env)!;
  const specs = new Map<string, any>();
  const emitted: Rig["emitted"] = [];
  const delivered: string[] = [];
  const files = new Map<string, Buffer>();
  const told: Rig["told"] = [];
  const transcribed: Rig["transcribed"] = [];
  const hubCalls: Rig["hubCalls"] = [];
  const vault: Rig["vault"] = new Map();
  const vaultGets: Rig["vaultGets"] = [];
  const notified: Rig["notified"] = [];
  const waited: Rig["waited"] = [];
  const tasks: Rig["tasks"] = new Map();
  const storage: Rig["storage"] = new Map();
  const logged: string[] = [];
  const log = (level: string) => (...args: unknown[]) => void logged.push(`${level} ${args.map(String).join(" ")}`);
  const host = {
    core: {
      call: async (method: string, p: any) => {
        if (method === "computer.list") return [{ id: "local", name: "MacBook", online: o.online !== false, computerUse: { platform: "darwin", version } }];
        if (method === "computer.call") {
          hubCalls.push(p);
          return link.call(p.method, p.params, p.timeoutMs);
        }
        // Clerk and Scout may use every tool or this plugin's; Poet only writes.
        if (method === "agents.list") return [{ id: "clerk", name: "Clerk" }, { id: "scout", name: "Scout", tools: ["computer_*", "memory_*"] }, { id: "poet", name: "Poet", tools: ["memory_*"] }];
        if (method === "files.deliver") {
          delivered.push(p.name);
          files.set(p.name, Buffer.from(p.data, "base64"));
          return { path: `downloads/${p.name}` };
        }
        if (method === "conversations.tell") {
          told.push(p);
          return { conversationId: p.conversationId ?? "c1", delivered: "dialog" };
        }
        if (method === "speech.transcribe") {
          if (p.check === true) return { available: o.speech !== false };
          transcribed.push(p);
          return { text: `words ${transcribed.length}` };
        }
        if (method === "notify") {
          notified.push(p);
          return { id: `n${notified.length}`, level: p.level };
        }
        if (method === "tasks.waitForPerson") {
          const t = tasks.get(p.taskId);
          // As the hub does: a finished task waits for nobody.
          if (t && (t.status === "done" || t.status === "failed" || t.status === "cancelled")) throw new Error(`Task ${p.taskId} is ${t.status}: it waits for nobody.`);
          waited.push(p);
          if (t) t.status = p.over === true ? "running" : "waiting_input";
          return {};
        }
        if (method === "tasks.get") return tasks.get(p.id) ?? null;
        throw new Error(`core method ${method} not in permissions.core`);
      },
    },
    ui: { emit: (channel: string, payload: any) => emitted.push({ channel, payload }) },
    log: { info: log("info"), warn: log("warn"), error: log("error") },
    vault: {
      get: async (ref: string, opts?: Record<string, any>) => {
        vaultGets.push({ ref, ...(opts ? { opts } : {}) });
        const id = String(ref).replace(/^vault:\/\//, "");
        const item = vault.get(id);
        if (!item) throw new Error(`No vault item vault://${id}`);
        if (opts?.app && !item.apps.some((a) => a.toLowerCase() === String(opts.app).toLowerCase())) throw new Error(`Access to vault://${id} denied: app ${opts.app} is not allowed for this item`);
        return { ...item.fields };
      },
    },
    storage: {
      get: async (key: string) => storage.get(key),
      set: async (key: string, value: unknown) => void storage.set(key, JSON.parse(JSON.stringify(value))),
      delete: async (key: string) => void storage.delete(key),
      list: async (prefix = "") => [...storage].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
    },
  };
  const journal = new Journal({ dir: join(mkdtempSync(join(tmpdir(), "computer-journal-")), "journal") });
  /** The plugin's parts, wired as index.ts wires them. */
  const start = () => {
    const engine = new Engine(host as any);
    engine.settings = { takeoverWaitSec: o.wait ?? 0.3 };
    const teaching = new Teaching(engine, host as any, journal);
    const asking = new Asking(engine, host as any, teaching, host.storage);
    specs.clear();
    registerTools({ core: host.core, vault: host.vault, tools: { register: (t: any) => specs.set(t.name, t) } } as any, engine, teaching, asking);
    const view = new View(engine, host as any, teaching, asking);
    return { engine, teaching, asking, view, http: httpHandler(engine, asking) };
  };
  let parts = start();
  const { engine, teaching, asking, view } = parts;
  const ctx = (c: As = {}): ToolCallContext => ({
    sessionId: c.session ?? "s1", conversationId: "c1", agentId: c.agent ?? "clerk", callId: "call", tainted: false, background: c.background === true, workspace: "/tmp/ws", machineId: "local",
    ...(c.taskId ? { taskId: c.taskId } : {}),
  });
  const raw: Rig["raw"] = (name, input, c) => specs.get(name).handler(input ?? {}, ctx(c));
  const stop = () => {
    parts.view.dispose();
    parts.asking.dispose();
    parts.teaching.dispose();
    parts.engine.dispose();
  };
  const r: Rig = {
    fake, engine, view, teaching, asking, journal, specs, emitted, delivered, files, told, transcribed, hubCalls, raw,
    vault, vaultGets, notified, waited, tasks, storage, logged,
    tool: async (name, input, c) => (await raw(name, input, c)).content.map((p: any) => (p.type === "text" ? p.text : `[${p.type}]`)).join("\n"),
    http: async (method, path, body, c) => parts.http({ method, path, query: {}, headers: {}, body, public: c?.public === true, locale: "en" } as PluginHttpRequest),
    restart: async () => {
      stop();
      await new Promise((res) => setTimeout(res, 20));
      parts = start();
      Object.assign(r, { engine: parts.engine, view: parts.view, teaching: parts.teaching, asking: parts.asking });
      await parts.asking.resume();
    },
    close: async () => {
      stop();
      // What the parts still had on its way to the Mac lands before the line drops.
      await new Promise((res) => setTimeout(res, 20));
      link.close();
      await fake.close();
    },
  };
  rigs.push(r);
  return r;
}

export const open = (r: Rig, app = "Mail", c?: As) => r.tool("app", { app, machine: "local", description: "answer the letter" }, c);
