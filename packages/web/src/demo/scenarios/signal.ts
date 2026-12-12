// A webhook whose script decides (the site's flow "signal"). The person asks Pio once. Pio sets up the trigger (the
// webhook's address, a script that only reads, the project and the workflow), asks for GitHub's signing secret on a
// card that goes to the vault, and tests the check on sample events. Then deliveries come: a green run is dropped and
// a red run on a branch leaves a note, both with no model; a red run on main wakes a fix, a task in the shop through
// Classic CI. Its goal came from a webhook, so before the push the hub asks on a card; the person allows it, and the
// hub pushes, opens the pull request, waits for CI and merges.
// The page tells of sixty deliveries in a week; three of them play here, one of each kind.

import { t as ui } from "../../i18n";
import type { TriggerRun, TriggerView } from "../../lib/triggers";
import { PROJECT_ID } from "../projects";
import { iso, newId } from "../world";
import { addWorkflow, begin, classicCi, endStageTask, openNode, pass, stageTask, startTask, taskPath } from "./flow-kit";
import type { Chapter } from "./types";

const TRIGGER = "trg_shop_ci";
const PR = { number: 64, url: "https://github.com/corner-bakery/shop/pull/64" };

export const signal: Chapter = {
  id: "signal",
  agent: "pio",
  setup: ({ h, c }) => addWorkflow(h, classicCi(c.chapters.signal.workflow)),
  async play({ d, h, c, clock }) {
    const t = c.chapters.signal;
    const p = h.hub.world.projects;
    const w = classicCi(t.workflow);
    const changed = () => h.hub.pluginEvent("triggers", "changed", { id: TRIGGER });
    await d.open("pio");
    await d.wait(350);
    await d.say(t.ask, undefined, 5);

    // Pio sets the trigger up; the signing secret is typed into a card and goes straight to the vault.
    const r = h.reply("pio");
    await r.think(400);
    const code = script(t.runs.green.why, t.runs.branch.why, t.runs.main.why);
    await r.tool("trigger_create", { kind: "event", name: t.name, verify: "github", project: c.project.name, workflow: w.id, script: code }, "created", 550, "tool", "trigger_create");
    await r.write(t.secretIntro);
    const req = h.hub.secretRequest({ vaultId: t.secretVault, title: t.secretTitle, hint: t.secretHint, conversationId: r.conversationId });
    r.push({ type: "secret_request", requestId: req.id, vaultId: req.vaultId, title: req.title, status: "pending" });
    const saved = h.hub.waitSignal(`secret:${req.id}`);
    await d.fill(() => document.querySelector<HTMLInputElement>(`input[placeholder="${ui("secret.placeholder")}"]`), t.secretValue, "the secret field");
    await d.pressText(ui("secret.save"));
    await clock.until(saved);
    const view: TriggerView = {
      id: TRIGGER,
      kind: "event",
      name: t.name,
      prompt: t.ask,
      agentId: "pio",
      enabled: true,
      maxRunsPerDay: 10,
      project: { id: PROJECT_ID, workflow: w.id },
      verify: { kind: "github", secretRef: `vault://${t.secretVault}` },
      on: [],
      batch: null,
      script: { code, hosts: [] },
      triage: null,
      triagePerDay: null,
      nextRunAt: null,
      webhookUrl: `https://hub.corner-bakery.example/hooks/triggers/${TRIGGER}`,
      whenText: t.when,
      lastErrorText: null,
      state: {},
    };
    p.made.push(view);
    p.runs[TRIGGER] = [];
    changed();
    // The check, tried on a sample of each kind: what each step decided.
    for (const verdict of ["drop", "note", "wake"]) await r.tool("trigger_test", { id: TRIGGER, sample: verdict }, verdict, 300, "tool", "trigger_test");
    await r.write(`\n\n${t.tested}`);
    r.done();
    await d.wait(1100);

    // The trigger's page: the address, the signature check, the script, the project and its workflow, and the journal.
    await d.go("/triggers");
    await d.press(() => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(t.name)), "the trigger in the list");
    await d.wait(1500);
    const arrive = (kind: "green" | "branch" | "main", outcome: "drop" | "note" | "wake", extra: Partial<TriggerRun> = {}) => {
      const run: TriggerRun = {
        id: newId("run"),
        at: iso(),
        reason: "webhook",
        status: "started",
        outcome,
        external: true,
        signals: [{ id: newId("sig"), type: "web.webhook", subject: t.runs[kind].subject }],
        stages: [
          { stage: "script", verdict: outcome, why: t.runs[kind].why, ms: 4 },
          { stage: "outcome", verdict: outcome },
        ],
        ...extra,
      };
      p.runs[TRIGGER].unshift(run);
      view.state = { lastRunAt: run.at, lastStatus: "ok" };
      changed();
    };
    /** The person scrolls down to the journal, so that all of it shows (it is the last block of the page). */
    const toJournal = async () => {
      await d.wait(200);
      const title = [...document.querySelectorAll("h4")].find((x) => x.textContent === ui("triggers.journal.title"));
      title?.closest("section")?.scrollIntoView({ block: "end", behavior: clock.speed > 2 ? "auto" : "smooth" });
    };
    await toJournal();
    await d.wait(500);
    // A green run: the script reads it and drops it. A red run on a branch: a note, nothing starts.
    arrive("green", "drop");
    await toJournal();
    await d.wait(900);
    arrive("branch", "note", { noteId: newId("note") });
    await toJournal();
    await d.wait(900);
    // A red run on main: wake. A task starts in the shop on its own branch, the failed run in its goal.
    const task = startTask(h, { title: t.title, goal: t.goal, branch: "piomio/fix-ci-main", workflow: w, tainted: true });
    p.ship[task.id] = { pr: PR };
    p.words[task.id] = { shipped: t.shipped };
    arrive("main", "wake", { taskId: task.id, taskStatus: "running" });
    await toJournal();
    await d.wait(700);
    await d.press(() => [...document.querySelectorAll("button[aria-expanded]")].find((b) => b.textContent?.includes(ui("triggers.run.started"))), "the run that woke the agent");
    await toJournal();
    await d.wait(1900);

    // The task: Leo finds the cause and fixes it; the checks and the review on Codex pass.
    const shipped = h.hub.waitSignal(`flow:done:${task.id}`);
    await d.pressIfThere(() => document.querySelector(`button[aria-label="${ui("layout.closePanel")}"]`), "the panel's close button", 800);
    await d.go(taskPath(task.id));
    const fix = h.reply("leo", { conversationId: task.conversationId, taskId: task.id });
    await fix.think(400);
    await fix.tool("Bash", { command: "npm test -- checkout" }, "1 failed", 550, "tool", t.coding);
    await fix.tool("Edit", { file: "src/checkout/useCart.ts" }, "ok", 550, "tool", "src/checkout/useCart.ts");
    await fix.tool("project_commit", { message: t.title }, "9be14c2", 350, "tool", "project_commit");
    await fix.write(t.report);
    fix.done();
    pass(h, task.id, "code", { summary: t.summaries.code, cost: { usd: 0.74 } });
    begin(h, task.id, 1);
    await d.wait(900);
    pass(h, task.id, "checks", { summary: t.summaries.checks });
    begin(h, task.id, 2);
    const child = stageTask(h, task, "review", "bit", t.goal);
    const rv = h.reply("bit", { conversationId: child.conversationId, taskId: child.id, brain: "codex" });
    await rv.think(350);
    await rv.tool("Bash", { command: "git diff main...HEAD" }, "1 file changed", 500, "reading", "git diff");
    await rv.write(t.verdict);
    rv.done();
    endStageTask(h, child);
    pass(h, task.id, "review", { summary: t.summaries.review, verdict: "pass", cost: { usd: 0.22 } });
    await d.wait(650);

    // The goal came from outside, so the hub asks before it pushes: a card, and the person allows it.
    const card = h.hub.flows.askShip(task.id, 3);
    if (!card) throw new Error("the task has no ship stage");
    await d.wait(850);
    await d.decide(card, "approve", 2400);
    h.hub.flows.deliver(task.id);
    await d.wait(1500);
    await openNode(d, ui("workflow.kind.ship"));
    await clock.until(shipped);
    await d.wait(1700);
  },
};

/** The trigger's script, as Pio wrote it: it only reads the delivery and returns a verdict (drop, note or wake). */
function script(green: string, branch: string, main: string): string {
  return [
    "const run = signal.data.workflow_run;",
    `if (run.conclusion === "success") return { drop: ${JSON.stringify(green)} };`,
    `if (run.head_branch !== "main") return { note: ${JSON.stringify(branch)} + " · " + run.html_url };`,
    `return { wake: ${JSON.stringify(main)}, context: { run: run.html_url, branch: run.head_branch } };`,
  ].join("\n");
}
