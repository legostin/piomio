// The plugin's parts wired as index.ts wires them, against the testkit's stand-in for a Mac's desktop app and a host
// that notes what the plugin asks of the hub. Tests call the tools as an agent's session would.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import type { ToolCallContext, ToolResult } from "@piomio/shared";
import { AppLink } from "@piomio/node";
import { fakeApp, startFakeComputer, type FakeComputer } from "@piomio/testkit";
import { Engine } from "../server/engine.ts";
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
 * `version`: what the Mac's desktop app can do (2 records what the person shows; 1 is an app from before). `speech`:
 * whether the hub can write speech down.
 */
export async function rig(o: { online?: boolean; wait?: number; version?: 1 | 2; speech?: boolean } = {}): Promise<Rig> {
  const version = o.version ?? 2;
  const fake = await startFakeComputer({
    version,
    apps: [
      mail(),
      fakeApp("com.apple.Notes", "Notes", [{ role: "button", name: "New Note" }]),
      fakeApp("com.apple.Terminal", "Terminal", [], { closed: "terminal" }),
      fakeApp("com.apple.Safari", "Safari", [{ role: "link", name: "News" }], { readOnly: true }),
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
        throw new Error(`core method ${method} not in permissions.core`);
      },
    },
    ui: { emit: (channel: string, payload: any) => emitted.push({ channel, payload }) },
    log: { info() {}, warn() {}, error() {} },
  };
  const engine = new Engine(host as any);
  engine.settings = { takeoverWaitSec: o.wait ?? 0.3 };
  const journal = new Journal({ dir: join(mkdtempSync(join(tmpdir(), "computer-journal-")), "journal") });
  const teaching = new Teaching(engine, host as any, journal);
  registerTools({ core: host.core, tools: { register: (t: any) => specs.set(t.name, t) } } as any, engine, teaching);
  const view = new View(engine, host as any, teaching);
  const ctx = (c: As = {}): ToolCallContext => ({
    sessionId: c.session ?? "s1", conversationId: "c1", agentId: c.agent ?? "clerk", callId: "call", tainted: false, background: c.background === true, workspace: "/tmp/ws", machineId: "local",
    ...(c.taskId ? { taskId: c.taskId } : {}),
  });
  const raw: Rig["raw"] = (name, input, c) => specs.get(name).handler(input ?? {}, ctx(c));
  const r: Rig = {
    fake, engine, view, teaching, journal, specs, emitted, delivered, files, told, transcribed, hubCalls, raw,
    tool: async (name, input, c) => (await raw(name, input, c)).content.map((p: any) => (p.type === "text" ? p.text : `[${p.type}]`)).join("\n"),
    close: async () => {
      view.dispose();
      teaching.dispose();
      engine.dispose();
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
