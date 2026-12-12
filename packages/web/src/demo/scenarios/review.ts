// One brain writes, another reviews (the site's flow "review"). The person describes the workflow once, in their own
// words, and Leo saves it; then the task. Leo writes on Claude Code (Opus, high) and names a command for each line of
// "done"; Bit reviews on Codex, changes nothing and asks for one change; the hub sends the work back to Leo with Bit's
// notes, into the task's own chat, where he fixes it; the second review approves; `npm test` returns 0; the task stops
// at "You decide" with a page of three items (the change as git has it, the test log from the hub's own run, both
// review rounds). The person accepts, and the hub runs the proofs again, commits, pushes, opens the pull request and
// merges it.

import type { EvidenceContent } from "@piomio/shared";
import type { Workflow } from "@piomio/shared/workflows";
import { t as ui } from "../../i18n";
import { atGate, begin, checked, codeNode, endStageTask, openNode, pass, reviewNode, stageTask, startTask, taskPath } from "./flow-kit";
import type { Chapter } from "./types";

const DIFF = `diff --git a/src/cart/discount.ts b/src/cart/discount.ts
new file mode 100644
--- /dev/null
+++ b/src/cart/discount.ts
@@ -0,0 +1,14 @@
+import type { Cart, Code } from "./types";
+
+/** A code takes its percent off the total; an order keeps a code once. */
+export function applyCode(cart: Cart, code: Code, now = new Date()): Cart {
+  if (new Date(code.expires) <= now) throw new Error("expired");
+  if (cart.codes.some((c) => c.id === code.id)) return cart;
+  return { ...cart, codes: [...cart.codes, code] };
+}
+
+export function total(cart: Cart): number {
+  const sum = cart.items.reduce((n, i) => n + i.price * i.qty, 0);
+  const off = cart.codes.reduce((n, c) => n + c.percent, 0);
+  return Math.round(sum * (100 - Math.min(off, 100))) / 100;
+}
diff --git a/src/cart/discount.test.ts b/src/cart/discount.test.ts
new file mode 100644
--- /dev/null
+++ b/src/cart/discount.test.ts
@@ -0,0 +1,11 @@
+it("takes the code's percent off the total", () => {
+  expect(total(applyCode(cart, TEN))).toBe(18);
+});
+
+it("refuses an expired code", () => {
+  expect(() => applyCode(cart, OLD)).toThrow("expired");
+});
+
+it("counts a code entered twice once", () => {
+  expect(total(applyCode(applyCode(cart, TEN), TEN))).toBe(18);
+});
`;

const TEST_LOG = ["> npm test", "", " ✓ src/cart/discount.test.ts (3 tests)", " ✓ src/cart/total.test.ts (18 tests)", " ✓ src/checkout/checkout.test.tsx (14 tests)", "", " Test Files  26 passed (26)", "      Tests  229 passed (229)", "", "exit code 0"].join("\n");

const PR = { number: 63, url: "https://github.com/corner-bakery/shop/pull/63" };

export const review: Chapter = {
  id: "review",
  agent: "leo",
  async play({ d, h, c, clock }) {
    const t = c.chapters.review;
    const w = workflow(t.workflow);
    await d.open("leo");
    await d.wait(300);

    // The workflow, once, in the person's words: asked for in so many words, it is saved at once.
    await d.say(t.asks[0], undefined, 3);
    const save = h.reply("leo");
    await save.think(300);
    await save.tool("project_workflow_save", { project: c.project.name, name: t.workflow }, "saved", 450, "tool", "project_workflow_save");
    const p = h.hub.world.projects.project;
    p.workflows = [...(p.workflows ?? []), w];
    h.hub.emit({ type: "project.updated", data: p });
    await save.write(t.saved);
    save.done();
    await d.wait(550);

    await d.say(t.asks[1], undefined, 3);
    const r = h.reply("leo");
    await r.think(300);
    await r.tool("project_task_create", { project: c.project.name, title: t.title, workflow: w.id }, "started", 450, "tool", c.project.name);
    const task = startTask(h, { title: t.title, goal: t.asks[1], branch: "piomio/discount-codes", workflow: w, criteria: [...t.criteria] });
    h.hub.world.projects.ship[task.id] = { pr: PR };
    h.hub.world.projects.words[task.id] = { shipped: t.shipped };
    await r.write(t.started);
    r.done();
    await d.wait(700);

    const shipped = h.hub.waitSignal(`flow:done:${task.id}`);
    await d.go(taskPath(task.id));
    const mine = { conversationId: task.conversationId, taskId: task.id };

    // Leo writes, and names a command for each line of "done": the hub runs both itself.
    const code = h.reply("leo", mine);
    await code.think(350);
    await code.tool("Edit", { file: "src/cart/discount.ts" }, "ok", 500, "tool", t.coding[0]);
    await code.tool("Edit", { file: "src/cart/discount.test.ts" }, "ok", 450, "tool", t.coding[1]);
    await code.tool("project_task_proof", { criterion: "c1", command: "npm test -- discount" }, "exit code 0", 300, "tool", "project_task_proof");
    checked(h, task.id, "c1", "npm test -- discount", t.how);
    await code.tool("project_task_proof", { criterion: "c2", command: "npm test -- expired" }, "exit code 0", 300, "tool", "project_task_proof");
    checked(h, task.id, "c2", "npm test -- expired", t.how);
    await code.write(t.report);
    code.done();
    pass(h, task.id, "code", { summary: t.summaries.code, cost: { usd: 1.18 } });
    await d.wait(450);

    // Bit reads the diff on Codex, changes nothing and asks for one change.
    begin(h, task.id, 1);
    const first = stageTask(h, task, "review", "bit", t.asks[1]);
    const rv = h.reply("bit", { conversationId: first.conversationId, taskId: first.id, brain: "codex" });
    await rv.think(300);
    await rv.tool("Bash", { command: "git diff main...HEAD" }, "2 files changed", 500, "reading", t.reviewing);
    await rv.tool("Bash", { command: "npm test -- cart" }, "21 passed", 450, "tool", "npm test -- cart");
    await rv.tool("workflow_verdict", { verdict: "changes" }, "ok", 200, "tool", "workflow_verdict");
    await rv.write(t.changesSaid);
    rv.done();
    endStageTask(h, first);
    await d.wait(950);

    // The hub sends the work back to Leo with Bit's notes, in the task's own chat: he fixes it there.
    h.hub.flows.change(task.id, (_t, f) => {
      f.round = 1;
      f.at = 0;
      f.jobs.review = { status: "pending", attempts: 1, cost: { usd: 0.31 } };
      f.jobs.code = { ...f.jobs.code, status: "running", attempts: 2, startedAt: new Date().toISOString(), endedAt: undefined };
      delete f.proved;
    });
    h.hub.flows.note(task, h.hub.flows.say("workflow.reworkNote", { stage: ui("workflow.kind.review"), round: 1, max: w.maxRounds, summary: t.changes }));
    await d.wait(800);
    const fix = h.reply("leo", mine);
    await fix.think(350);
    await fix.tool("Edit", { file: "src/cart/discount.ts" }, "ok", 500, "tool", t.fixing);
    await fix.tool("project_commit", { message: "One code per order" }, "c7d02ab", 300, "tool", "project_commit");
    await fix.write(t.fixed);
    fix.done();
    pass(h, task.id, "code", { cost: { usd: 1.52 } });
    await d.wait(350);

    // The second round: the new diff is approved.
    begin(h, task.id, 1);
    const second = stageTask(h, task, "review", "bit", t.asks[1]);
    const ok = h.reply("bit", { conversationId: second.conversationId, taskId: second.id, brain: "codex" });
    await ok.think(300);
    await ok.tool("Bash", { command: "git diff main...HEAD" }, "2 files changed", 450, "reading", t.reviewing);
    await ok.tool("workflow_verdict", { verdict: "pass" }, "ok", 200, "tool", "workflow_verdict");
    await ok.write(t.approvedSaid);
    ok.done();
    endStageTask(h, second);
    pass(h, task.id, "review", { summary: t.summaries.review, verdict: "pass", cost: { usd: 0.54 } });
    await d.wait(500);

    // npm test, run by the hub: exit code 0.
    begin(h, task.id, 2);
    await d.wait(1000);
    pass(h, task.id, "test", { summary: t.summaries.test, log: TEST_LOG });
    await d.wait(600);

    // "You decide", with a page of three items.
    atGate(h, task.id, 3, ui("workflow.kind.gate"));
    await d.wait(800);
    const shows: EvidenceContent[][] = [
      [{ kind: "diff", from: "git", diff: DIFF, truncated: false }],
      [{ kind: "run", from: "hub", node: "test", status: "passed", summary: t.summaries.test, log: TEST_LOG }],
      [{ kind: "run", from: "hub", node: "review", status: "passed", summary: t.summaries.review, log: [`1. ${t.changes}`, `2. ${t.summaries.review}`].join("\n") }],
    ];
    h.hub.flows.openReview(
      task.id,
      "you",
      {
        summary: t.page.summary,
        items: [
          { ...t.page.items[0], evidence: [{ kind: "diff" }] },
          { ...t.page.items[1], evidence: [{ kind: "run", nodeId: "test" }] },
          { ...t.page.items[2], evidence: [{ kind: "run", nodeId: "review" }] },
        ],
      },
      shows,
    );
    await d.wait(1500);
    await d.pressIfThere(() => document.querySelector('[data-item="i2"]'), "the second item of the review");
    await d.wait(1250);
    await d.pressIfThere(() => document.querySelector('[data-item="i3"]'), "the third item of the review");
    await d.wait(1250);
    await d.pressText(ui("review.acceptAll"));
    await d.wait(2400);
    await openNode(d, ui("workflow.kind.ship"));
    await clock.until(shipped);
    await d.wait(1500);
  },
};

function workflow(name: string): Workflow {
  return {
    id: "opus-codex",
    name,
    maxRounds: 3,
    stages: [
      { id: "code", nodes: [codeNode()] },
      { id: "review", nodes: [reviewNode()] },
      { id: "test", nodes: [{ id: "test", kind: "run", commands: ["test"] }] },
      { id: "you", nodes: [{ id: "you", kind: "gate" }] },
      { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: true, waitCi: false, merge: true, method: "squash" } }] },
    ],
  };
}
