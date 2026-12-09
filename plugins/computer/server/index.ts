// Builtin computer-use plugin: agents work in the apps of a Mac through its Piomio desktop app (the hub's own, or a
// paired computer's), with a live view, takeover and a card for what has consequences; the person shows a task in an
// app and the agent makes a skill of it; an agent signs in with a login from the vault, asks the person for their
// hands and waits, and the person opens the closed kinds of apps per Mac.
// Specs: docs/superpowers/specs/2026-11-27-computer-use-design.md, 2026-11-30-computer-use-access-design.md

import { join } from "node:path";
import type { PluginContext, PluginModule } from "@piomio/plugin-sdk";
import { Asking } from "./asking.ts";
import { Engine } from "./engine.ts";
import { httpHandler } from "./http.ts";
import { Journal } from "./journal.ts";
import { Teaching } from "./teaching.ts";
import { registerTools } from "./tools.ts";
import { View } from "./view.ts";

let engine: Engine | null = null;
let view: View | null = null;
let teaching: Teaching | null = null;
let asking: Asking | null = null;

function settings(s: Record<string, any> | undefined) {
  const wait = Number(s?.takeoverWaitSec);
  return { takeoverWaitSec: Number.isFinite(wait) && wait >= 0 ? Math.min(wait, 120) : 10 };
}

const plugin: PluginModule = {
  async activate(ctx: PluginContext) {
    const e = new Engine(ctx);
    engine = e;
    e.settings = settings(ctx.settings);
    const t = new Teaching(e, ctx, new Journal({ dir: join(ctx.dataDir, "journal") }));
    teaching = t;
    const a = new Asking(e, ctx, t, ctx.storage);
    asking = a;
    registerTools(ctx, e, t, a);
    const v = new View(e, ctx, t, a);
    view = v;
    ctx.ui.onMessage((m) => v.onMessage(m));
    ctx.http.handle(httpHandler(e, a));
    ctx.onSettingsChange((s) => (e.settings = settings(s)));
    ctx.events.on("agent.removed", (p) => {
      if (typeof p?.agentId === "string") void a.agentRemoved(p.agentId).catch((err) => ctx.log.warn(`requests of ${p.agentId} were not taken down: ${err?.message ?? err}`));
    });
    // Requests to the person that were up when the hub stopped are followed again.
    await a.resume();
  },
  async deactivate() {
    view?.dispose();
    asking?.dispose();
    teaching?.dispose();
    engine?.dispose();
    view = null;
    asking = null;
    teaching = null;
    engine = null;
  },
};

export default plugin;
