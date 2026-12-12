// Six tasks handed off in the evening (the site's flow "overnight"). The person sends the list and leaves. Leo starts
// six tasks, each on its own branch with a $4 cap; two are coded at a time, the rest wait in line, and each goes
// through Classic CI. In task 2 Leo leaves a choice to the person and goes on with his own pick; tasks 3 and 4 both
// change src/cart.ts and both pages say so; the review sends task 4 back three times, so it stops; task 6 reaches its
// cap and waits. In the morning "Waiting for you" has it all: the person confirms Leo's pick (task 2 ships), gives
// task 6 another $4, and sends task 4 back with two lines. Tasks 1, 3 and 5 merged by themselves.
// Not played: a brain's plan limit (the task goes on with another brain or waits for the reset).

import type { Task } from "@piomio/shared";
import { t as ui } from "../../i18n";
import { iso } from "../world";
import { addWorkflow, begin, classicCi, job, pass, projectPath, startTask, taskPath } from "./flow-kit";
import type { Chapter } from "./types";

const BRANCHES = ["footer-year", "email-pickup-time", "cart-total-discount", "cart-badge", "404-home-link", "update-dependencies"];
const PRS = [71, 72, 73, 74, 75, 76];

export const overnight: Chapter = {
  id: "overnight",
  agent: "leo",
  // The evening's backlog is the story: the project's own tasks are not in it.
  setup({ h, c }) {
    const p = h.hub.world.projects;
    p.tasks = [];
    p.conversations = [];
    addWorkflow(h, classicCi(c.chapters.overnight.workflow));
  },
  async play({ d, h, c, clock }) {
    const t = c.chapters.overnight;
    const s = t.summaries;
    const flows = h.hub.flows;
    const w = classicCi(t.workflow);
    const goals = t.ask.split("\n").slice(1).map((line) => line.replace(/^\d+\.\s*/, ""));
    await d.open("leo");
    await d.wait(350);
    await d.say(t.ask, undefined, 7);

    const r = h.reply("leo");
    await r.think(400);
    const tasks: Task[] = [];
    for (let i = 0; i < 6; i++) {
      await r.tool("project_task_create", { project: c.project.name, title: t.tasks[i], workflow: w.id, budgetUsd: 4 }, i < 2 ? "started" : "queued", 200, "tool", t.tasks[i]);
      const task = startTask(h, { title: t.tasks[i], goal: goals[i] ?? t.tasks[i], branch: `piomio/${BRANCHES[i]}`, workflow: w, queued: i >= 2, budgetUsd: 4 });
      h.hub.world.projects.ship[task.id] = { pr: { number: PRS[i], url: `https://github.com/corner-bakery/shop/pull/${PRS[i]}` } };
      h.hub.world.projects.words[task.id] = { shipped: `${t.shipped} · #${PRS[i]}` };
      tasks.push(task);
    }
    await r.write(t.started);
    r.done();
    await d.wait(850);
    const [t1, t2, t3, t4, t5, t6] = tasks;
    const merged = [t1, t3, t5].map((x) => h.hub.waitSignal(`flow:done:${x.id}`));

    // The project's page through the night: nobody watches it.
    await d.go(projectPath);
    await d.wait(1250);
    const beat = () => d.wait(480);
    /** Code, the project's checks, the review on Codex; then the hub delivers by itself: push, pull request, CI, merge. */
    const walk = async (task: Task, usd: number) => {
      flows.finish(task.id, "code", { summary: s.code, cost: { usd } });
      await beat();
      flows.finish(task.id, "checks", { summary: s.checks });
      await beat();
      flows.finish(task.id, "review", { summary: s.review, verdict: "pass", cost: { usd: 0.3 } });
    };

    // Task 1 goes through and merges; its place at the coder goes to task 3.
    await walk(t1, 0.42);
    begin(h, t3.id, 0);
    await beat();

    // Task 2: a choice for the person. Leo names his pick and goes on with it; nobody is woken.
    const k = t.decision;
    flows.change(t2.id, (_t, f) => {
      f.decisions = [{ id: "d1", question: k.question, options: [...k.options], assume: k.options[0], why: k.why, stage: "code", askedAt: iso() }];
    });
    flows.note(t2, flows.say("workflow.decisions.asked", { question: k.question, assume: k.options[0] }));
    await d.wait(750);
    pass(h, t2.id, "code", { summary: s.code, cost: { usd: 0.88 } });
    begin(h, t2.id, 1);
    begin(h, t4.id, 0);
    await beat();

    // Tasks 3 and 4 both change src/cart.ts: each agent is told once, and both pages say so.
    for (const [a, b] of [
      [t3, t4],
      [t4, t3],
    ])
      flows.change(a.id, (_t, f) => {
        f.overlap = [{ taskId: b.id, files: ["src/cart.ts"], told: true }];
      });
    pass(h, t2.id, "checks", { summary: s.checks });
    begin(h, t2.id, 2);
    await beat();
    // Task 2 is done up to delivery and holds there: the choice has not been seen yet.
    pass(h, t2.id, "review", { summary: s.review, verdict: "pass", cost: { usd: 0.27 } });
    flows.change(t2.id, (task, f) => {
      f.held = true;
      task.status = "waiting_input";
      task.question = flows.say("workflow.decisions.held", { n: 1 });
    });
    await beat();

    await walk(t3, 0.61);
    begin(h, t5.id, 0);
    await beat();

    // Task 4: the review sends it back, three times at most. Then it stops and waits, the last notes on it.
    const review = ui("workflow.kind.review");
    for (let round = 1; round <= 3; round++) {
      flows.change(t4.id, (_t, f) => {
        f.round = round;
        f.at = 0;
        f.jobs = { code: { status: "running", attempts: round + 1, startedAt: iso(), cost: { usd: 0.5 * round } } };
      });
      flows.note(t4, flows.say("workflow.reworkNote", { stage: review, round, max: 3, summary: t.notes }));
      if (round === 1) await walk(t5, 0.35);
      await beat();
    }
    begin(h, t6.id, 0);
    flows.change(t4.id, (task, f) => {
      f.at = 2;
      f.jobs.code = { ...f.jobs.code, status: "passed", endedAt: iso(), summary: s.code, cost: { usd: 1.9 } };
      f.jobs.checks = { status: "passed", attempts: 4, summary: s.checks };
      f.jobs.review = { status: "failed", attempts: 4, verdict: "changes", summary: t.notes, log: t.notes, cost: { usd: 1.1 } };
      f.stopped = flows.say("workflow.roundsUsed", { stage: review, summary: t.notes, n: 3 });
      task.status = "waiting_input";
      task.question = f.stopped;
    });
    await beat();

    // Task 6 reaches its cap in the middle of a big upgrade: it stops at the next safe point and waits.
    job(h, t6.id, "code", { cost: { usd: 2.1 } });
    await beat();
    job(h, t6.id, "code", { cost: { usd: 3.4 } });
    await beat();
    job(h, t6.id, "code", { cost: { usd: 4.02 } });
    flows.pause(t6.id, 4.02);
    await clock.until(Promise.all(merged));
    await d.wait(1550);

    // The morning: "Waiting for you". Leo's pick in task 2 is confirmed, and the task ships.
    const shipped = h.hub.waitSignal(`flow:done:${t2.id}`);
    await d.press(() => document.querySelector(`button[title="${ui("status.waiting.title")}"]`), "the count of what waits");
    await d.wait(1800);
    await d.press(() => [...document.querySelectorAll("button")].find((b) => !b.disabled && b.offsetParent !== null && b.textContent?.includes(k.options[0])), "Leo's pick on the card");
    await d.wait(1050);
    // Task 6 gets another $4 and goes on.
    await d.pressText(ui("flow.budget.extend", { more: "$4" }));
    await d.wait(1050);
    // Task 4: why it stopped, and two lines for Leo.
    const taken = h.hub.waitSignal(`flow:rework:${t4.id}`);
    await d.press(() => [...document.querySelectorAll("a")].find((a) => a.getAttribute("href")?.endsWith(`/${t4.id}`) && a.textContent?.trim() === ui("attention.open")), "Open on the stopped task's card");
    await d.wait(400);
    await d.pressIfThere(() => document.querySelector(`button[aria-label="${ui("layout.closePanel")}"]`), "the Inbox's close button", 800);
    await d.go(taskPath(t4.id));
    await d.wait(1700);
    await d.pressText(ui("flow.rework"));
    await d.fill(() => document.querySelector<HTMLTextAreaElement>(`textarea[placeholder="${ui("flow.reworkNote")}"]`), t.rework, "the note for the coder");
    await d.pressText(ui("flow.reworkSend"));
    await clock.until(taken);
    const back = h.reply("leo", { conversationId: t4.conversationId, taskId: t4.id });
    await back.think(500);
    await back.write(t.taken);
    back.done();
    await clock.until(shipped);
    await d.wait(1400);
  },
};
