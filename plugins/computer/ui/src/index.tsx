// UI of the computer plugin: the live view of the app an agent works in (with pause, stop and takeover) for the
// host's floating live-view window, a compact renderer for computer_* calls, and a settings section with each Mac's
// switches for the kinds of apps closed to agents. The backend's "activity" event tells the host when an agent works
// on a computer or asks for the person's hands there, so the window opens on its own.
// React and @piomio/ui come from the host (import map); lucide icons are bundled by scripts/build-ui-plugins.mjs.
// Texts come from .piomio-plugin/locales (ui.* keys) through ui.i18n.t.

import { definePluginUI } from "@piomio/ui";
import { ComputerCall } from "./call.tsx";
import { send, setHost, toLiveActivity, type Activity } from "./host.ts";
import { LimitsSettings } from "./settings.tsx";
import { ComputerView } from "./view.tsx";

export default definePluginUI((ui) => {
  setHost(ui);
  const view = ui.liveView.register({ id: "computer", title: ui.i18n.t("ui.view.title"), icon: "monitor", component: ComputerView });
  const offs = [
    () => view.dispose(),
    ui.plugin.on("activity", (a: Activity) => view.update(toLiveActivity(a))),
    ui.slots.register("chat.toolResult", { id: "computer-call", match: { tool: ["computer_*", "*__computer_*"] }, component: ComputerCall }),
    ui.settings.section({ id: "computer", title: ui.i18n.t("ui.limits.title"), component: LimitsSettings }),
  ];
  // An agent may already be working on a computer when the page loads.
  send({ type: "activity" });
  return () => offs.forEach((off) => off());
});
