// Builtin computer-use plugin: agents work in the apps of a Mac through its Piomio desktop app (the hub's own, or a
// paired computer's), with a live view, takeover and a card for what has consequences.
// Spec: docs/superpowers/specs/2026-11-27-computer-use-design.md

import type { PluginContext, PluginModule } from "@piomio/plugin-sdk";
import { Engine } from "./engine.ts";
import { registerTools } from "./tools.ts";
import { View } from "./view.ts";

let engine: Engine | null = null;
let view: View | null = null;

function settings(s: Record<string, any> | undefined) {
  const wait = Number(s?.takeoverWaitSec);
  return { takeoverWaitSec: Number.isFinite(wait) && wait >= 0 ? Math.min(wait, 120) : 10 };
}

const plugin: PluginModule = {
  async activate(ctx: PluginContext) {
    const e = new Engine(ctx);
    engine = e;
    e.settings = settings(ctx.settings);
    registerTools(ctx, e);
    const v = new View(e, ctx);
    view = v;
    ctx.ui.onMessage((m) => v.onMessage(m));
    ctx.onSettingsChange((s) => (e.settings = settings(s)));
  },
  async deactivate() {
    view?.dispose();
    engine?.dispose();
    view = null;
    engine = null;
  },
};

export default plugin;
