// One change in two repositories (the site's flow "repos"). The shop is a folder with `api` and `web`; the person
// asks once, Leo starts one task with a worktree of each on the same branch, changes both and commits with
// project_commit, the checks stage runs a script per repository (the commands Leo named as the proof of "done"),
// Bit reviews on Codex, and the task stops at "You decide" with a review page whose items carry evidence from git and
// from the hub's own runs. The person reads it and accepts; the hub runs the proofs again and delivers: a pull request
// in each repository, CI, the merge in the project's order.

import type { EvidenceContent } from "@piomio/shared";
import type { Workflow } from "@piomio/shared/workflows";
import { t as ui } from "../../i18n";
import { addWorkflow, atGate, begin, checked, codeNode, endStageTask, openNode, pass, reviewNode, stageTask, startTask, taskPath } from "./flow-kit";
import type { Chapter } from "./types";

const API_DIFF = `diff --git a/src/orders/order.ts b/src/orders/order.ts
--- a/src/orders/order.ts
+++ b/src/orders/order.ts
@@ -12,6 +12,8 @@ export interface Order {
   items: OrderItem[];
   total: number;
   customer: Customer;
+  /** When the customer comes for it, ISO. */
+  pickupTime: string;
 }

 export function validate(order: Order, now = new Date()): string[] {
@@ -24,5 +26,7 @@ export function validate(order: Order, now = new Date()): string[] {
   const problems: string[] = [];
   if (!order.items.length) problems.push("empty");
+  if (!order.pickupTime) problems.push("pickupTime: missing");
+  else if (new Date(order.pickupTime) <= now) problems.push("pickupTime: in the past");
   return problems;
 }
diff --git a/src/orders/order.test.ts b/src/orders/order.test.ts
--- a/src/orders/order.test.ts
+++ b/src/orders/order.test.ts
@@ -40,3 +40,9 @@ describe("validate", () => {
     expect(validate({ ...order, items: [] })).toContain("empty");
   });
+
+  it("refuses a pickup time in the past", () => {
+    const past = { ...order, pickupTime: "2020-01-01T10:00:00Z" };
+    expect(validate(past)).toContain("pickupTime: in the past");
+  });
 });
`;

const WEB_DIFF = `diff --git a/src/checkout/Checkout.tsx b/src/checkout/Checkout.tsx
--- a/src/checkout/Checkout.tsx
+++ b/src/checkout/Checkout.tsx
@@ -31,6 +31,7 @@ export function Checkout({ cart }: { cart: Cart }) {
   const [name, setName] = useState("");
   const [phone, setPhone] = useState("");
+  const [pickupTime, setPickupTime] = useState(nextSlot());

   return (
     <form onSubmit={() => placeOrder({ ...cart, customer: { name, phone } })}>
@@ -44,6 +45,8 @@ export function Checkout({ cart }: { cart: Cart }) {
       <Field label="Phone" value={phone} onChange={setPhone} />
+      <TimeField label="Pickup time" value={pickupTime} min={nextSlot()} onChange={setPickupTime} />
+      <input type="hidden" name="pickupTime" value={pickupTime} />
       <button type="submit">Place order</button>
     </form>
   );
`;

const log = (repo: string, files: number, tests: number) => [`> cd ${repo} && npm test`, "", ` Test Files  ${files} passed (${files})`, `      Tests  ${tests} passed (${tests})`, "", "exit code 0"].join("\n");

const PRS = [
  { repo: "api", number: 88, url: "https://github.com/corner-bakery/shop-api/pull/88" },
  { repo: "web", number: 131, url: "https://github.com/corner-bakery/shop-web/pull/131" },
];

export const repos: Chapter = {
  id: "repos",
  agent: "leo",
  // The shop as a folder of two repositories, and the workflow the person once described in the chat.
  setup({ h, c }) {
    const t = c.chapters.repos;
    const p = h.hub.world.projects.project;
    p.path = "~/code/shop";
    p.repos = PRS.map((x) => ({ path: x.repo, baseBranch: "main", remote: true, forge: "github" as const, repoUrl: x.url.replace(/\/pull\/\d+$/, "") }));
    addWorkflow(h, workflow(t.workflow, t.checks));
  },
  async play({ d, h, c, clock }) {
    const t = c.chapters.repos;
    const w = workflow(t.workflow, t.checks);
    await d.open("leo");
    await d.wait(350);
    await d.say(t.ask, undefined, 3);

    const r = h.reply("leo");
    await r.think(450);
    await r.tool("project_task_create", { project: c.project.name, title: t.title, workflow: w.id }, "started", 600, "tool", c.project.name);
    const task = startTask(h, { title: t.title, goal: t.ask, branch: "piomio/pickup-time", workflow: w, criteria: [...t.criteria] });
    h.hub.world.projects.ship[task.id] = { prs: PRS };
    h.hub.world.projects.words[task.id] = { shipped: t.shipped };
    await r.write(t.started);
    r.done();
    await d.wait(950);

    // The task's page: Leo has both repositories before him and changes them in one turn.
    const shipped = h.hub.waitSignal(`flow:done:${task.id}`);
    await d.go(taskPath(task.id));
    const code = h.reply("leo", { conversationId: task.conversationId, taskId: task.id });
    await code.think(500);
    await code.tool("Edit", { file: "api/src/orders/order.ts" }, "ok", 650, "tool", t.coding[0]);
    await code.tool("Edit", { file: "web/src/checkout/Checkout.tsx" }, "ok", 650, "tool", t.coding[1]);
    await code.tool("project_commit", { message: t.title }, "api 3f2c1d9 · web a41be07", 500, "tool", "project_commit");
    await code.write(t.report);
    code.done();
    pass(h, task.id, "code", { summary: t.summaries.code, cost: { usd: 1.46 } });
    await d.wait(500);

    // The checks: a script per repository, at once. They are the commands of "done", so the hub ticks both lines.
    begin(h, task.id, 1);
    await d.wait(1200);
    pass(h, task.id, "api-tests", { summary: t.summaries.tests, log: log("api", 31, 188) });
    checked(h, task.id, "c1", "cd api && npm test", t.how);
    await d.wait(450);
    pass(h, task.id, "web-tests", { summary: t.summaries.tests, log: log("web", 25, 223) });
    checked(h, task.id, "c2", "cd web && npm test", t.how);
    await d.wait(950);

    // The review, on another brain: it reads both changes and changes nothing.
    begin(h, task.id, 2);
    const child = stageTask(h, task, "review", "bit", t.ask);
    const rv = h.reply("bit", { conversationId: child.conversationId, taskId: child.id, brain: "codex" });
    await rv.think(350);
    await rv.tool("Bash", { command: "git -C api diff main...HEAD" }, "2 files changed", 600, "reading", t.reviewing[0]);
    await rv.tool("Bash", { command: "git -C web diff main...HEAD" }, "1 file changed", 600, "reading", t.reviewing[1]);
    await rv.tool("workflow_verdict", { verdict: "pass" }, "ok", 200, "tool", "workflow_verdict");
    await rv.write(t.verdict);
    rv.done();
    endStageTask(h, child);
    pass(h, task.id, "review", { summary: t.summaries.review, verdict: "pass", cost: { usd: 0.38 } });
    await d.wait(800);

    // "You decide": the task waits with a page to check, each item with its evidence.
    atGate(h, task.id, 3, ui("workflow.kind.gate"));
    await d.wait(1000);
    const shows: EvidenceContent[][] = [
      [{ kind: "diff", from: "git", diff: API_DIFF, truncated: false }],
      [{ kind: "diff", from: "git", diff: WEB_DIFF, truncated: false }],
      [
        { kind: "run", from: "hub", node: "api-tests", status: "passed", summary: t.summaries.tests, log: log("api", 31, 188) },
        { kind: "run", from: "hub", node: "web-tests", status: "passed", summary: t.summaries.tests, log: log("web", 25, 223) },
      ],
    ];
    h.hub.flows.openReview(
      task.id,
      "you",
      {
        summary: t.page.summary,
        items: [
          { ...t.page.items[0], evidence: [{ kind: "diff", repo: "api" }] },
          { ...t.page.items[1], evidence: [{ kind: "diff", repo: "web" }] },
          { ...t.page.items[2], evidence: [{ kind: "run", nodeId: "api-tests" }, { kind: "run", nodeId: "web-tests" }] },
        ],
      },
      shows,
    );
    // The person reads the change in both repositories, then the runs, and accepts.
    await d.wait(1850);
    await d.pressIfThere(() => document.querySelector('[data-item="i2"]'), "the second item of the review");
    await d.wait(1750);
    await d.pressIfThere(() => document.querySelector('[data-item="i3"]'), "the third item of the review");
    await d.wait(1600);
    await d.pressText(ui("review.acceptAll"));
    // The hub's own steps from here: the proofs again, a pull request in each repository, CI, api merged, then web.
    await d.wait(2600);
    await openNode(d, ui("workflow.kind.ship"));
    await clock.until(shipped);
    await d.wait(1850);
  },
};

function workflow(name: string, checks: [string, string]): Workflow {
  return {
    id: "review-look",
    name,
    maxRounds: 3,
    stages: [
      { id: "code", nodes: [codeNode()] },
      {
        id: "checks",
        nodes: [
          { id: "api-tests", kind: "run", title: checks[0], commands: ["cd api && npm test"] },
          { id: "web-tests", kind: "run", title: checks[1], commands: ["cd web && npm test"] },
        ],
      },
      { id: "review", nodes: [reviewNode()] },
      { id: "you", nodes: [{ id: "you", kind: "gate" }] },
      { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: true, waitCi: true, merge: true, method: "squash" } }] },
    ],
  };
}
