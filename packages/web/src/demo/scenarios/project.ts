// A project task through its pipeline. The catering page stopped at "You decide" a minute ago: the person asks Pio
// how it goes, then opens the task. Its coder left one choice with its own pick and went on, "Done means" lists what
// the hub checked itself and what is the coder's word, and the checks behind the gate finish while the person looks.
// They keep the coder's pick and approve; the hub runs the checks of "done" once more and delivers: commit, push,
// pull request, merge.

import { t as ui } from "../../i18n";
import { buttonByText } from "../director/dom";
import { AHEAD_LOG, GATE_TASK_ID, gateJustReached, PROJECT_ID } from "../projects";
import type { Chapter } from "./types";

export const project: Chapter = {
  id: "project",
  agent: "pio",
  setup: ({ h }) => gateJustReached(h.hub.world.projects),
  async play({ d, h, c, clock }) {
    const t = c.chapters.project;
    const k = c.project.catering;
    await d.open("pio");
    await d.wait(500);
    await d.say(t.ask);

    const r = h.reply("pio");
    await r.think(500);
    await r.tool("project_tasks", { project: c.project.name }, "…", 800, "tool", c.project.name);
    await r.write(t.status);
    r.done();
    await d.wait(2000);

    // The task's page: its way through the workflow, the coder's choice, what done means, the gate.
    const shipped = h.hub.waitSignal(`flow:done:${GATE_TASK_ID}`);
    await d.go(`/projects/${PROJECT_ID}/${GATE_TASK_ID}`);
    await d.wait(2800);
    // The checks behind the gate finish while the person looks: their result stands with the decision.
    h.hub.flows.finish(GATE_TASK_ID, "checks", { summary: k.ahead, log: AHEAD_LOG });
    await d.wait(2400);

    // The coder's choice: the work is already built on its pick, so a tap on it confirms.
    await d.pressIfThere(() => buttonByText(ui("flow.decisions.open", { n: 1 })), "the line of the coder's choice");
    await d.wait(2600);
    await d.pressIfThere(() => [...document.querySelectorAll("button")].find((b) => !b.disabled && b.textContent?.includes(ui("flow.decisions.assumed"))), "the coder's pick");
    await d.wait(1500);
    // What done means, each line with its proof.
    await d.pressIfThere(() => buttonByText(ui("flow.criteria.line", { n: 2, checked: 1 })), "the line of what done means");
    await d.wait(3000);
    // Approved: the checks that ran ahead count at once, and the hub goes on to delivery by itself.
    await d.pressIfThere(() => buttonByText(ui("flow.approve")), "the gate's Approve");
    await clock.until(shipped);
    await d.wait(2600);
  },
};
