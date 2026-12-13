// The pages for one kind of reader each (/<lang>/for/<audience>/): a solo engineer, an engineer on a team, someone who
// keeps the hub on a server. Each answers "what does this do for me, where do I stay in control, and what does it not
// do", in blocks built from what the product does and nothing else. The words are in the catalogs (`for.*`); here is
// what does not translate: the clocks, who acts, the commands and names shown as chips, the numbers, the docs sections
// behind each block and the flows that show it step by step.
//
// A block's title and lead are `for.<audience>.<block>.title` and `.lead`. The clock times are an example, as on the
// flows page. When a mechanism changes, change its block with it; audiences.test.ts checks that every docs section
// named here exists in every language the docs are written in, and that no word of these pages is left unused.

import type { MessageKey } from "./i18n";
import { DOCS, type DocRef, type FlowAmount, type FlowId, type FlowStep } from "./flows";
import { AUDIENCE_IDS, type AudienceId } from "./pages";

export { AUDIENCE_IDS, type AudienceId };

const doc = (slug: string, label: MessageKey, en: string, ru: string): DocRef => ({ slug, label, anchor: { en, ru } });

/** The docs sections these pages point at beside the flows' own (flows.ts DOCS). */
export const AUDIENCE_DOCS = {
  setup: doc("projects", "for.doc.setup", "setup-commands-ask-first", "команды-подготовки-сначала-спрашивают"),
  history: doc("projects", "for.doc.history", "how-the-work-went", "как-шла-работа"),
  who: doc("projects", "for.doc.who", "who-can-use-a-project", "кто-может-работать-с-проектом"),
  forges: doc("projects", "for.doc.forges", "gitlab-and-bitbucket", "gitlab-и-bitbucket"),
  notYet: doc("projects", "for.doc.notYet", "what-it-does-not-do-yet", "чего-пока-нет"),
  templates: doc("workflows", "for.doc.templates", "templates", "шаблоны"),
  far: doc("workflows", "for.doc.far", "how-far-tasks-go-without-you", "как-далеко-задачи-идут-без-тебя"),
  brainOrder: doc("brains", "for.doc.brainOrder", "which-brain-answers", "какой-интеллект-отвечает"),
  brainsOwn: doc("brains", "for.doc.brainsOwn", "each-computer-signs-in-on-its-own", "каждый-компьютер-входит-сам"),
  brainServer: doc("brains", "for.doc.brainServer", "on-a-server", "на-сервере"),
  dollars: doc("spend", "for.doc.dollars", "what-the-dollars-mean", "что-значат-доллары"),
  auto: doc("approvals", "for.doc.auto", "auto-mode", "автомод"),
  signIn: doc("security", "for.doc.signIn", "signing-in", "вход"),
  vault: doc("security", "for.doc.vault", "the-vault", "хранилище-vault"),
  secretsCmd: doc("security", "for.doc.secretsCmd", "secrets-for-commands", "секреты-для-команд"),
  sandbox: doc("security", "for.doc.sandbox", "the-sandbox-by-kind-of-install", "песочница-в-каждом-виде-установки"),
  sealed: doc("security", "for.doc.sealed", "sealed-after-a-restart", "запечатано-после-перезапуска"),
  leaves: doc("security", "for.doc.leaves", "what-leaves-your-computers", "что-уходит-с-твоих-компьютеров"),
  console: doc("security", "for.doc.console", "the-chat-and-the-security-console", "чат-и-пульт-безопасности"),
  composio: doc("tasks", "for.doc.composio", "events-from-apps-connected-through-composio", "события-приложений-через-composio"),
  trackers: doc("kanban", "for.doc.trackers", "linear-and-other-trackers", "linear-и-другие-трекеры"),
  twoWays: doc("server", "for.doc.twoWays", "two-ways-to-use-a-server", "два-способа"),
  needs: doc("server", "for.doc.needs", "what-you-need", "что-нужно"),
  installer: doc("server", "for.doc.installer", "what-the-installer-does", "что-делает-установщик"),
  ports: doc("server", "for.doc.ports", "ports", "порты"),
  backups: doc("server", "for.doc.backups", "backups", "резервные-копии"),
  serverUpdates: doc("updates", "for.doc.serverUpdates", "a-server-installed-with-installsh", "сервер-установленный-через-installsh"),
  machineUpdates: doc("machines", "for.doc.machineUpdates", "updates", "обновления"),
  policy: doc("machines", "for.doc.policy", "what-agents-may-do-there", "что-агентам-там-можно"),
  files: doc("machines", "for.doc.files", "what-you-see-on-the-hub", "что-видно-на-хабе"),
  link: doc("anywhere", "for.doc.link", "what-goes-through-the-link", "что-ходит-по-ссылке"),
  passwords: doc("anywhere", "for.doc.passwords", "wrong-passwords", "неверные-пароли"),
  proxy: doc("anywhere", "for.doc.proxy", "your-own-tailscale-or-proxy-instead", "свой-tailscale-или-прокси-вместо-этого"),
  phoneReach: doc("phone", "for.doc.phoneReach", "how-the-phone-reaches-the-hub", "как-телефон-достаёт-до-хаба"),
} as const satisfies Record<string, DocRef>;

const A = AUDIENCE_DOCS;

/** A small diagram of a block (sections/AudienceFigures.tsx). */
export type FigureId = "lanes" | "budget" | "stats" | "boundary" | "proof" | "ship" | "shapes" | "ports";

export interface PointsCard {
  title: MessageKey;
  items: MessageKey[];
  /** Ticks for what holds or what you get; dots for the rest. */
  check?: boolean;
}

/** One piece of a block, in the order the page shows them. */
export type Part =
  /** What the person types, as on the flows page. */
  | { kind: "ask"; text: MessageKey }
  /** Steps by the clock, in the flows' own timeline. */
  | { kind: "timeline"; steps: FlowStep[] }
  /** One or two cards of points, side by side on a wide screen. */
  | { kind: "points"; cards: PointsCard[] }
  /** A table: the rows' question, then one answer per column; `mark` is the column that stands out. */
  | { kind: "table"; corner: MessageKey; cols: MessageKey[]; mark?: number; rows: Array<{ head: MessageKey; cells: MessageKey[] }> }
  | { kind: "figure"; id: FigureId }
  /** A command to copy, with what it does under it. */
  | { kind: "command"; code: "install"; note: MessageKey };

export interface Block {
  id: string;
  parts: Part[];
  /** The flows that show this block step by step (anchors of /<lang>/flows/). */
  flows?: FlowId[];
  docs: DocRef[];
}

export interface Audience {
  id: AudienceId;
  /** Two or three marks for the card on the landing page: names that read the same in every language. */
  marks: string[];
  /** Three numbers the product backs, under the page's title. */
  ledger: Array<[FlowAmount, MessageKey]>;
  /** The server guide's button under the lead (the page that is the how-to of this one). */
  guide?: true;
  blocks: Block[];
}

export const AUDIENCES: readonly Audience[] = [
  {
    // One person, several repositories: projects.md, workflows.md, tasks.md "Limits", brains.md "Which brain answers",
    // spend.md "What the dollars mean".
    id: "solo",
    marks: ["site/", "api/", "cli/"],
    ledger: [
      [{ n: 4 }, "for.solo.l1"],
      [{ n: 2 }, "for.solo.l2"],
      [{ n: 3 }, "for.solo.l3"],
    ],
    blocks: [
      {
        // workflows.md "Making a workflow", "When a stage fails", "Checking the work", "Shipping", "Schedules and
        // triggers that start project tasks"; tasks.md "Limits".
        id: "week",
        parts: [
          { kind: "ask", text: "for.solo.week.ask" },
          {
            kind: "timeline",
            steps: [
              { day: "flows.day.mon", time: "09:10", who: "person", text: "for.solo.week.s1" },
              { day: "flows.day.mon", time: "09:11", who: "hub", text: "for.solo.week.s2", code: ["3 × piomio/…", "$3"] },
              { day: "flows.day.mon", time: "09:48", who: "hub", text: "for.solo.week.s3", code: ["npm test", "exit 1", "exit 0"] },
              { day: "flows.day.mon", time: "10:05", who: "bit", text: "for.solo.week.s4", code: ["Codex", "git diff"] },
              { day: "flows.day.mon", time: "10:40", who: "hub", text: "for.solo.week.s5" },
              { day: "flows.day.mon", time: "12:30", who: "person", text: "for.solo.week.s6", presses: ["for.press.sendBack", "flows.press.acceptAll"] },
              { day: "flows.day.mon", time: "12:31", who: "hub", text: "for.solo.week.s7", code: ["PR", "CI", "squash"] },
              { day: "flows.day.mon", time: "12:40", who: "person", text: "for.solo.week.s8" },
              { day: "flows.day.allWeek", time: "02:00", who: "hub", text: "for.solo.week.s9", code: ["npm test", "exit 0"] },
              { day: "flows.day.thu", time: "02:35", who: "hub", text: "for.solo.week.s10", code: ["npm test", "exit 1", "3 / 3"] },
              { day: "flows.day.thu", time: "08:40", who: "person", text: "for.solo.week.s11" },
            ],
          },
          {
            kind: "points",
            cards: [
              { title: "flows.stops", items: ["for.solo.week.stop1", "for.solo.week.stop2", "for.solo.week.stop3"] },
              { title: "flows.gets", items: ["for.solo.week.get1", "for.solo.week.get2", "for.solo.week.get3"], check: true },
            ],
          },
        ],
        flows: ["overnight", "review", "repos"],
        docs: [DOCS.making, A.templates, DOCS.fails, DOCS.review, DOCS.triggerProject],
      },
      {
        // projects.md (the first paragraph, "A folder of repositories", "Tasks"), tasks.md "Limits", workflows.md "Tasks
        // that change the same files", "Stages that only read".
        id: "parallel",
        parts: [
          { kind: "figure", id: "lanes" },
          { kind: "points", cards: [{ title: "for.holds", items: ["for.solo.parallel.p1", "for.solo.parallel.p2", "for.solo.parallel.p3", "for.solo.parallel.p4", "for.solo.parallel.p5"], check: true }] },
        ],
        flows: ["repos", "overnight"],
        docs: [DOCS.repos, DOCS.overlap, DOCS.limits, A.setup],
      },
      {
        // workflows.md "Done with proof", "Questions that do not stop the work", "A budget for a task", "Shipping" (its
        // last paragraph); approvals.md "Auto mode".
        id: "control",
        parts: [
          {
            kind: "table",
            corner: "for.table.what",
            cols: ["for.table.self", "for.table.you"],
            mark: 1,
            rows: [
              { head: "for.solo.control.r1", cells: ["for.solo.control.r1.self", "for.solo.control.r1.you"] },
              { head: "for.solo.control.r2", cells: ["for.solo.control.r2.self", "for.solo.control.r2.you"] },
              { head: "for.solo.control.r3", cells: ["for.solo.control.r3.self", "for.solo.control.r3.you"] },
              { head: "for.solo.control.r4", cells: ["for.solo.control.r4.self", "for.solo.control.r4.you"] },
              { head: "for.solo.control.r5", cells: ["for.solo.control.r5.self", "for.solo.control.r5.you"] },
              { head: "for.solo.control.r6", cells: ["for.solo.control.r6.self", "for.solo.control.r6.you"] },
            ],
          },
          { kind: "figure", id: "budget" },
        ],
        flows: ["overnight", "phone"],
        docs: [DOCS.proof, DOCS.decisions, DOCS.budget, A.far, A.auto, DOCS.outside],
      },
      {
        // brains.md (the first paragraph, "Which brain answers"), spend.md, workflows.md "What each node spent",
        // projects.md "How the work went" (the line is the docs' own example).
        id: "cost",
        parts: [
          { kind: "points", cards: [{ title: "for.solo.cost.title2", items: ["for.solo.cost.p1", "for.solo.cost.p2", "for.solo.cost.p3", "for.solo.cost.p4"], check: true }] },
          { kind: "figure", id: "stats" },
        ],
        docs: [A.brainOrder, A.dollars, DOCS.nodeSpend, A.history],
      },
      {
        // projects.md "What it does not do yet", workflows.md "Tasks that change the same files" (its last line), "A
        // budget for a task" (its last line), approvals.md "The brains' own commands and files" (the note at its end).
        id: "limits",
        parts: [
          {
            kind: "points",
            cards: [
              { title: "for.not", items: ["for.solo.limits.n1", "for.solo.limits.n2", "for.solo.limits.n3", "for.solo.limits.n4", "for.solo.limits.n5"] },
              { title: "for.still", items: ["for.solo.limits.y1", "for.solo.limits.y2", "for.solo.limits.y3", "for.solo.limits.y4"] },
            ],
          },
        ],
        docs: [A.notYet, A.sandbox, A.forges, A.brainsOwn],
      },
    ],
  },
  {
    // One person's hub inside a team's process: auth.ts ("Single-user authentication"), security.md "Signing in",
    // projects.md "GitLab and Bitbucket", workflows.md "Shipping".
    id: "team",
    marks: ["gh", "glab", "PR"],
    ledger: [
      [{ n: 1 }, "for.team.l1"],
      [{ n: 3 }, "for.team.l2"],
      [{ min: 90 }, "for.team.l3"],
    ],
    blocks: [
      {
        // security.md "Signing in", "The vault", "What leaves your computers"; brains.md "Each computer signs in on its
        // own"; projects.md "Who can use a project" (agents, not people); telegram.md "Only your chat".
        id: "yours",
        parts: [
          { kind: "figure", id: "boundary" },
          {
            kind: "table",
            corner: "for.table.what",
            cols: ["for.team.yours.mine", "for.team.yours.theirs"],
            mark: 0,
            rows: [
              { head: "for.team.yours.r1", cells: ["for.team.yours.r1.mine", "for.team.yours.r1.theirs"] },
              { head: "for.team.yours.r2", cells: ["for.team.yours.r2.mine", "for.team.yours.r2.theirs"] },
              { head: "for.team.yours.r3", cells: ["for.team.yours.r3.mine", "for.team.yours.r3.theirs"] },
              { head: "for.team.yours.r4", cells: ["for.team.yours.r4.mine", "for.team.yours.r4.theirs"] },
            ],
          },
        ],
        docs: [A.signIn, A.vault, A.brainsOwn, A.who, A.leaves],
      },
      {
        // workflows.md "Making a workflow", "What a stage can do", "When a stage fails", "Checking the work", "Done with
        // proof", "Shipping". The ship node's switches: shared/src/workflows.ts ShipOptions, the builder's "Merge by
        // itself". The pull request's text: core/src/projects/workflow.ts shipNode.
        id: "pr",
        parts: [
          { kind: "ask", text: "for.team.pr.ask" },
          {
            kind: "timeline",
            steps: [
              { time: "10:00", who: "person", text: "for.team.pr.s1" },
              { time: "10:00", who: "hub", text: "for.team.pr.s2", code: ["piomio/invoice-pdf", "PR, CI"] },
              { time: "10:41", who: "leo", text: "for.team.pr.s3", code: ["Claude Code · Opus · high", "npm test", "exit 0"] },
              { time: "10:42", who: "bit", text: "for.team.pr.s4", code: ["Codex", "git diff"] },
              { time: "10:50", who: "hub", text: "for.team.pr.s5" },
              { time: "11:06", who: "hub", text: "for.team.pr.s6", code: ["npm test", "exit 0"] },
              { time: "11:40", who: "person", text: "for.team.pr.s7", presses: ["flows.press.acceptAll"] },
              { time: "11:41", who: "hub", text: "for.team.pr.s8", code: ["git push", "PR #214"] },
              { time: "11:52", who: "hub", text: "for.team.pr.s9", code: ["lint", "exit 1"] },
              { time: "12:20", who: "person", text: "for.team.pr.s10", presses: ["flows.press.acceptAll"] },
              { time: "12:27", who: "hub", text: "for.team.pr.s11", code: ["PR #214", "CI"] },
              { time: "12:30", who: "person", text: "for.team.pr.s12" },
            ],
          },
          {
            kind: "points",
            cards: [
              { title: "flows.stops", items: ["for.team.pr.stop1", "for.team.pr.stop2", "for.team.pr.stop3"] },
              { title: "flows.gets", items: ["for.team.pr.get1", "for.team.pr.get2", "for.team.pr.get3"], check: true },
            ],
          },
        ],
        flows: ["review", "repos", "phone"],
        docs: [DOCS.making, DOCS.stage, DOCS.review, DOCS.ship, A.forges],
      },
      {
        // workflows.md "Templates", "What a stage can do" (the review node), "When a stage fails", "Done with proof".
        id: "review",
        parts: [
          { kind: "points", cards: [{ title: "for.team.review.title2", items: ["for.team.review.p1", "for.team.review.p2", "for.team.review.p3", "for.team.review.p4", "for.team.review.p5"], check: true }] },
          { kind: "figure", id: "proof" },
        ],
        flows: ["review"],
        docs: [A.templates, DOCS.fails, DOCS.proof, DOCS.nodeSpend],
      },
      {
        // workflows.md "Shipping" (waiting for the checks; CI_POLL_MS in core/src/projects/workflow.ts), tasks.md "What a
        // trigger does before it wakes an agent", "Webhooks signed by the sender", "Events from apps connected through
        // Composio", kanban.md "Linear and other trackers", anywhere.md "What goes through the link".
        id: "signals",
        parts: [
          {
            kind: "table",
            corner: "for.team.signals.corner",
            cols: ["for.team.signals.how", "for.team.signals.then"],
            mark: 1,
            rows: [
              { head: "for.team.signals.r1", cells: ["for.team.signals.r1.how", "for.team.signals.r1.then"] },
              { head: "for.team.signals.r2", cells: ["for.team.signals.r2.how", "for.team.signals.r2.then"] },
              { head: "for.team.signals.r3", cells: ["for.team.signals.r3.how", "for.team.signals.r3.then"] },
              { head: "for.team.signals.r4", cells: ["for.team.signals.r4.how", "for.team.signals.r4.then"] },
            ],
          },
          { kind: "points", cards: [{ title: "for.team.signals.title2", items: ["for.team.signals.p1", "for.team.signals.p2", "for.team.signals.p3"] }] },
        ],
        flows: ["signal"],
        docs: [DOCS.triggerCheck, DOCS.signed, DOCS.triggerProject, A.composio, A.trackers, DOCS.outside],
      },
      {
        // projects.md "GitLab and Bitbucket", "Who can use a project"; security.md "Secrets for commands"; approvals.md
        // "Auto mode"; workflows.md "A budget for a task".
        id: "rights",
        parts: [
          { kind: "figure", id: "ship" },
          { kind: "points", cards: [{ title: "for.holds", items: ["for.team.rights.p1", "for.team.rights.p2", "for.team.rights.p3", "for.team.rights.p4", "for.team.rights.p5"], check: true }] },
        ],
        docs: [A.forges, A.secretsCmd, A.auto, A.who, DOCS.budget],
      },
      {
        // What is per person and what is missing: no accounts or roles (auth.ts), the overlap notice covers one hub's
        // tasks (workflows.md), the forges' functions read checks and not review comments (shared/src/forges), commits
        // are made with --no-verify (shared/src/repo.ts repoCommit), projects.md "What it does not do yet".
        id: "limits",
        parts: [
          {
            kind: "points",
            cards: [
              { title: "for.not", items: ["for.team.limits.n1", "for.team.limits.n2", "for.team.limits.n3", "for.team.limits.n4", "for.team.limits.n5", "for.team.limits.n6"] },
              { title: "for.still", items: ["for.team.limits.y1", "for.team.limits.y2", "for.team.limits.y3", "for.team.limits.y4"] },
            ],
          },
        ],
        docs: [A.notYet, A.leaves, DOCS.overlap, DOCS.ship],
      },
    ],
  },
  {
    // The hub on a server that stays on: server.md, machines.md "The hub on several computers", anywhere.md,
    // updates.md, security.md "A server install".
    id: "self-hosted",
    marks: ["install.sh", "systemd", "piomio replica join"],
    guide: true,
    ledger: [
      [{ n: 1 }, "for.self-hosted.l1"],
      [{ min: 30 }, "for.self-hosted.l2"],
      [{ min: 1 }, "for.self-hosted.l3"],
    ],
    blocks: [
      {
        // server.md "Two ways to use a server", "What the installer does"; machines.md "The hub on several computers",
        // "What agents may do there".
        id: "shapes",
        parts: [
          { kind: "figure", id: "shapes" },
          {
            kind: "table",
            corner: "for.table.what",
            cols: ["for.self-hosted.shapes.a", "for.self-hosted.shapes.b", "for.self-hosted.shapes.c"],
            rows: [
              { head: "for.self-hosted.shapes.r1", cells: ["for.self-hosted.shapes.r1.a", "for.self-hosted.shapes.r1.b", "for.self-hosted.shapes.r1.c"] },
              { head: "for.self-hosted.shapes.r2", cells: ["for.self-hosted.shapes.r2.a", "for.self-hosted.shapes.r2.b", "for.self-hosted.shapes.r2.c"] },
              { head: "for.self-hosted.shapes.r3", cells: ["for.self-hosted.shapes.r3.a", "for.self-hosted.shapes.r3.b", "for.self-hosted.shapes.r3.c"] },
              { head: "for.self-hosted.shapes.r4", cells: ["for.self-hosted.shapes.r4.a", "for.self-hosted.shapes.r4.b", "for.self-hosted.shapes.r4.c"] },
            ],
          },
          { kind: "command", code: "install", note: "for.self-hosted.shapes.command" },
        ],
        flows: ["machines"],
        docs: [A.twoWays, A.needs, A.installer, DOCS.replica, A.policy],
      },
      {
        // machines.md "The hub on several computers" (who leads: the next replica takes the lead after the primary
        // has been away for 30 minutes; the primary; what the leader does), "What you see on the hub" (a file a task
        // makes goes to the chat and stays in the agent's library), workflows.md "Schedules and triggers that start
        // project tasks", "Shipping", tasks.md "Waiting for you".
        id: "day",
        parts: [
          {
            kind: "timeline",
            steps: [
              { time: "19:04", who: "person", text: "for.self-hosted.day.s1" },
              { time: "19:34", who: "hub", text: "for.self-hosted.day.s2", code: ["19:04 → 19:34"] },
              { time: "21:30", who: "person", text: "for.self-hosted.day.s3" },
              { time: "21:31", who: "hub", text: "for.self-hosted.day.s4", code: ["piomio/order-export", "Codex"] },
              { time: "22:12", who: "leo", text: "for.self-hosted.day.file" },
              { time: "22:14", who: "hub", text: "for.self-hosted.day.s5", code: ["npm test", "exit 0"] },
              { time: "22:20", who: "person", text: "for.self-hosted.day.s6", presses: ["flows.press.acceptAll"] },
              { time: "22:21", who: "hub", text: "for.self-hosted.day.s7", code: ["gh", "PR", "CI"] },
              { time: "02:00", who: "hub", text: "for.self-hosted.day.s8", code: ["Classic CI"] },
              { time: "09:00", who: "person", text: "for.self-hosted.day.s9" },
              { time: "09:05", who: "hub", text: "for.self-hosted.day.s10" },
            ],
          },
          {
            kind: "points",
            cards: [
              { title: "flows.stops", items: ["for.self-hosted.day.stop1", "for.self-hosted.day.stop2", "for.self-hosted.day.stop3"] },
              { title: "flows.gets", items: ["for.self-hosted.day.get1", "for.self-hosted.day.get2", "for.self-hosted.day.get3"], check: true },
            ],
          },
        ],
        flows: ["machines", "overnight", "phone"],
        docs: [DOCS.replica, A.files, DOCS.where, DOCS.triggerProject, DOCS.waiting],
      },
      {
        // server.md "What the installer does", "Ports", "Files and folders", "Sign in to a brain"; machines.md "The hub
        // on several computers" (what the leader does, what is shared).
        id: "runs",
        parts: [
          { kind: "figure", id: "ports" },
          { kind: "points", cards: [{ title: "for.self-hosted.runs.title2", items: ["for.self-hosted.runs.p1", "for.self-hosted.runs.p2", "for.self-hosted.runs.p3", "for.self-hosted.runs.p4", "for.self-hosted.runs.p5"], check: true }] },
        ],
        docs: [A.ports, A.console, A.brainServer, DOCS.replica],
      },
      {
        // anywhere.md "What goes through the link", "Wrong passwords", "The node and its keys"; machines.md "Connect a
        // computer".
        id: "access",
        parts: [
          {
            kind: "points",
            cards: [
              { title: "for.self-hosted.access.through", items: ["for.self-hosted.access.t1", "for.self-hosted.access.t2", "for.self-hosted.access.t3", "for.self-hosted.access.t4"], check: true },
              { title: "for.self-hosted.access.never", items: ["for.self-hosted.access.n1", "for.self-hosted.access.n2", "for.self-hosted.access.n3"] },
            ],
          },
          { kind: "points", cards: [{ title: "for.self-hosted.access.guards", items: ["for.self-hosted.access.g1", "for.self-hosted.access.g2", "for.self-hosted.access.g3"] }] },
        ],
        flows: ["phone"],
        docs: [A.link, A.passwords, A.proxy, A.phoneReach],
      },
      {
        // updates.md "A server installed with install.sh", "Your other computers"; machines.md "Updates"; server.md
        // "Backups".
        id: "updates",
        parts: [
          {
            kind: "points",
            cards: [
              { title: "for.self-hosted.updates.steps", items: ["for.self-hosted.updates.s1", "for.self-hosted.updates.s2", "for.self-hosted.updates.s3", "for.self-hosted.updates.s4"], check: true },
              { title: "for.self-hosted.updates.around", items: ["for.self-hosted.updates.a1", "for.self-hosted.updates.a2", "for.self-hosted.updates.a3"] },
            ],
          },
        ],
        docs: [A.serverUpdates, A.machineUpdates, A.backups],
      },
      {
        // security.md "A server install", "Sealed after a restart", "The audit log"; server.md "What you need", "Why not
        // the server's IP?"; brains.md "Each computer signs in on its own", "API keys as brains".
        id: "limits",
        parts: [
          {
            kind: "points",
            cards: [
              { title: "for.not", items: ["for.self-hosted.limits.n1", "for.self-hosted.limits.n2", "for.self-hosted.limits.n3", "for.self-hosted.limits.n4", "for.self-hosted.limits.n5"] },
              { title: "for.still", items: ["for.self-hosted.limits.y1", "for.self-hosted.limits.y2", "for.self-hosted.limits.y3", "for.self-hosted.limits.y4", "for.self-hosted.limits.y5"] },
            ],
          },
        ],
        docs: [A.sandbox, A.sealed, A.brainsOwn, A.needs],
      },
    ],
  },
];

export const audience = (id: AudienceId): Audience => AUDIENCES.find((a) => a.id === id)!;
