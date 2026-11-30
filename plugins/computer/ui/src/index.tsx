// UI of the computer plugin: the live view of the app an agent works in (with pause, stop and takeover) for the
// host's floating live-view window, and a compact renderer for computer_* calls. The backend's "activity" event tells
// the host when an agent works on a computer, so the window opens on its own.
// React and @piomio/ui come from the host (import map); lucide icons are bundled by scripts/build-ui-plugins.mjs.
// Texts come from .piomio-plugin/locales (ui.* keys) through ui.i18n.t.

import { definePluginUI } from "@piomio/ui";
import type { LiveViewActivity } from "@piomio/ui";
import { ComputerCall } from "./call.tsx";
import { send, setHost, statusOf, type Activity } from "./host.ts";
import { ComputerView } from "./view.tsx";

/** What the host shows in the live view's title bar and how it decides when to open the window. */
export function toLiveActivity(a: Activity): LiveViewActivity {
  const held = a.running ? statusOf({ stopped: !!a.stopped, paused: !!a.paused, control: !!a.control, person: !!a.person, screen: a.attention, readOnly: false }, "activity") : undefined;
  return {
    active: !!a.busy,
    attention: a.attention,
    userControl: !!a.control,
    agentId: a.agentId ?? undefined,
    status: held ?? (a.app ? `${a.app} — ${a.machine ?? ""}` : ""),
  };
}

export default definePluginUI((ui) => {
  setHost(ui);
  const view = ui.liveView.register({ id: "computer", title: ui.i18n.t("ui.view.title"), icon: "monitor", component: ComputerView });
  const offs = [
    () => view.dispose(),
    ui.plugin.on("activity", (a: Activity) => view.update(toLiveActivity(a))),
    ui.slots.register("chat.toolResult", { id: "computer-call", match: { tool: ["computer_*", "*__computer_*"] }, component: ComputerCall }),
  ];
  // An agent may already be working on a computer when the page loads.
  send({ type: "activity" });
  return () => offs.forEach((off) => off());
});
