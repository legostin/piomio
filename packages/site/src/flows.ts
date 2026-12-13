// The worked examples (/<lang>/flows/ and the explorer on the landing page): eight flows, each built from what the
// product does and nothing else. The words are in the catalogs (`flows.*`); here is what does not translate: the
// clock, who acts, the commands and names shown as chips, the numbers of the ledger and the docs sections that
// describe each mechanism.
//
// The clock times are an example that shows the arithmetic (what runs at once, what waits for nobody), not a
// measurement: the page says so. When a mechanism changes, change its flow with it; flows.test.ts checks that every
// docs section named here exists in every language the docs are written in.

import type { MessageKey } from "./i18n";

export type FlowId = "repos" | "overnight" | "signal" | "review" | "machines" | "routine" | "phone" | "goal";
export const FLOW_IDS: readonly FlowId[] = ["repos", "overnight", "signal", "review", "machines", "routine", "phone", "goal"];

/** Who acts in a step: the person, the hub itself, or one of the demo's team. */
export type FlowActor = "person" | "hub" | "pio" | "leo" | "bit";

export interface FlowStep {
  /** A clock time, as the app shows it. */
  time?: string;
  /** A day or a week before the time, where a flow runs longer than a day. */
  day?: MessageKey;
  dayParams?: Record<string, number>;
  who: FlowActor;
  text: MessageKey;
  /** What the app showed for the step, as it is in every language: a command, a branch, an exit code, a header. */
  code?: string[];
  /** Buttons the person pressed, the last one the primary. */
  presses?: MessageKey[];
}

/** A number of the ledger: minutes, hours and minutes, seconds, or a count. */
export type FlowAmount = { min: number } | { h: number; min: number } | { sec: number } | { n: number };

/**
 * A section of the docs: the page, the words of the link, and the section's anchor in each language the docs are
 * written in (the heading through the docs' slugify; a language without its own docs reads the English pages).
 */
export interface DocRef {
  slug: string;
  label: MessageKey;
  anchor: { en: string; ru: string };
}

const doc = (slug: string, label: MessageKey, en: string, ru: string): DocRef => ({ slug, label, anchor: { en, ru } });

export const DOCS = {
  repos: doc("projects", "flows.doc.repos", "a-folder-of-repositories", "папка-с-репозиториями"),
  stage: doc("workflows", "flows.doc.stage", "what-a-stage-can-do", "что-может-этап"),
  making: doc("workflows", "flows.doc.making", "making-a-workflow", "как-сделать-воркфлоу"),
  fails: doc("workflows", "flows.doc.fails", "when-a-stage-fails", "когда-этап-падает"),
  review: doc("workflows", "flows.doc.review", "checking-the-work", "проверка-работы"),
  proof: doc("workflows", "flows.doc.proof", "done-with-proof", "готово-с-доказательствами"),
  decisions: doc("workflows", "flows.doc.decisions", "questions-that-do-not-stop-the-work", "вопросы-которые-не-останавливают-работу"),
  ahead: doc("workflows", "flows.doc.ahead", "ahead-of-your-decision", "не-дожидаясь-твоего-решения"),
  budget: doc("workflows", "flows.doc.budget", "a-budget-for-a-task", "бюджет-задачи"),
  overlap: doc("workflows", "flows.doc.overlap", "tasks-that-change-the-same-files", "задачи-которые-меняют-одни-и-те-же-файлы"),
  ship: doc("workflows", "flows.doc.ship", "shipping", "доставка"),
  where: doc("workflows", "flows.doc.where", "where-a-node-runs", "где-работает-узел"),
  nodeSpend: doc("workflows", "flows.doc.nodeSpend", "what-each-node-spent", "сколько-потратил-каждый-узел"),
  triggerProject: doc("workflows", "flows.doc.triggerProject", "schedules-and-triggers-that-start-project-tasks", "расписания-и-триггеры-которые-ставят-задачи-проекту"),
  limits: doc("tasks", "flows.doc.limits", "limits", "ограничения"),
  routing: doc("tasks", "flows.doc.routing", "rules-for-where-work-goes", "правила-куда-идёт-работа"),
  triggerCheck: doc("tasks", "flows.doc.triggerCheck", "what-a-trigger-does-before-it-wakes-an-agent", "что-триггер-делает-прежде-чем-разбудить-агента"),
  signed: doc("tasks", "flows.doc.signed", "webhooks-signed-by-the-sender", "вебхуки-с-подписью-отправителя"),
  waiting: doc("tasks", "flows.doc.waiting", "waiting-for-you", "ждут-вас"),
  replica: doc("machines", "flows.doc.replica", "the-hub-on-several-computers", "хаб-на-нескольких-компьютерах"),
  awake: doc("machines", "flows.doc.awake", "keep-a-computer-awake", "не-давать-компьютеру-уснуть"),
  teach: doc("browser", "flows.doc.teach", "teach-mode-show-a-task-once", "режим-обучения-покажи-один-раз"),
  scripts: doc("browser", "flows.doc.scripts", "scripts-the-same-steps-without-the-clicking", "скрипты-те-же-шаги-без-кликанья"),
  noModel: doc("agents", "flows.doc.noModel", "runs-with-no-model", "запуски-без-модели"),
  showMac: doc("computer", "flows.doc.showMac", "show-a-task-once", "покажи-один-раз"),
  phoneNotes: doc("phone", "flows.doc.phoneNotes", "notifications", "уведомления"),
  faceId: doc("phone", "flows.doc.faceId", "approvals-on-the-phone", "подтверждения-на-телефоне"),
  outside: doc("approvals", "flows.doc.outside", "after-outside-content", "после-внешнего-контента"),
  phoneInbox: doc("phone", "flows.doc.phoneInbox", "waiting-for-you-on-the-phone", "ждут-вас-на-телефоне"),
  goalGive: doc("goals", "flows.doc.goalGive", "give-a-goal-or-let-it-propose", "дать-цель-или-позволить-предложить"),
  goalFreely: doc("goals", "flows.doc.goalFreely", "how-freely-it-works", "насколько-свободно-он-работает"),
  goalBudget: doc("goals", "flows.doc.goalBudget", "the-daily-budget", "дневной-бюджет"),
  goalNow: doc("goals", "flows.doc.goalNow", "the-now-pane", "панель-сейчас"),
} as const satisfies Record<string, DocRef>;

export type DocKey = keyof typeof DOCS;

export interface Flow {
  id: FlowId;
  /** Two or three marks for the flow on the landing page: names that read the same in every language. */
  marks: string[];
  steps: FlowStep[];
  /** Three numbers. The landing page's line for the flow (`flows.<id>.gain`) is made of them, as {a}, {b}, {c}. */
  ledger: Array<[FlowAmount, MessageKey]>;
  stops: MessageKey[];
  gets: MessageKey[];
  /** By hand against with the hub: the row's question, then the two answers. */
  rows: Array<[MessageKey, MessageKey, MessageKey]>;
  docs: DocKey[];
}

export const FLOWS: readonly Flow[] = [
  {
    // One task in a project of several repositories: projects.md "A folder of repositories", workflows.md "Shipping".
    id: "repos",
    marks: ["api/", "web/", "PR × 2"],
    steps: [
      { time: "10:02", who: "person", text: "flows.repos.s1" },
      { time: "10:02", who: "hub", text: "flows.repos.s2", code: ["api/ · piomio/pickup-time", "web/ · piomio/pickup-time"] },
      { time: "10:34", who: "leo", text: "flows.repos.s3", code: ["project_commit"] },
      { time: "10:35", who: "hub", text: "flows.repos.s4", code: ["cd api && npm test", "cd web && npm test", "exit 0"] },
      { time: "10:39", who: "bit", text: "flows.repos.s5" },
      { time: "10:47", who: "hub", text: "flows.repos.s6" },
      { time: "11:20", who: "person", text: "flows.repos.s7", presses: ["flows.press.acceptAll"] },
      { time: "11:24", who: "hub", text: "flows.repos.s8", code: ["api · PR #88", "web · PR #131"] },
    ],
    ledger: [
      [{ min: 5 }, "flows.repos.l1"],
      [{ min: 45 }, "flows.repos.l2"],
      [{ n: 2 }, "flows.repos.l3"],
    ],
    stops: ["flows.repos.stop1", "flows.repos.stop2"],
    gets: ["flows.repos.get1", "flows.repos.get2", "flows.repos.get3"],
    rows: [
      ["flows.repos.r1", "flows.repos.r1.hand", "flows.repos.r1.hub"],
      ["flows.repos.r2", "flows.repos.r2.hand", "flows.repos.r2.hub"],
      ["flows.repos.r3", "flows.repos.r3.hand", "flows.repos.r3.hub"],
    ],
    docs: ["repos", "stage", "proof", "review", "ship"],
  },
  {
    // Six project tasks left for the night: workflows.md "A budget for a task", "Questions that do not stop the work",
    // "Tasks that change the same files"; tasks.md "Waiting for you", "Limits".
    id: "overnight",
    marks: ["19:10 → 08:30", "$4"],
    steps: [
      { time: "19:10", who: "person", text: "flows.overnight.s1" },
      { time: "19:11", who: "hub", text: "flows.overnight.s2", code: ["6 × piomio/…", "$4"] },
      { time: "19:50", who: "hub", text: "flows.overnight.s3", code: ["lint", "test", "build", "PR", "CI"] },
      { time: "20:05", who: "leo", text: "flows.overnight.s4" },
      { time: "21:40", who: "hub", text: "flows.overnight.s5", code: ["src/cart.ts"] },
      { time: "22:30", who: "hub", text: "flows.overnight.s6", code: ["$4.02 / $4.00"] },
      { time: "23:15", who: "hub", text: "flows.overnight.s7" },
      { time: "08:30", who: "person", text: "flows.overnight.s8", presses: ["task.keep", "flows.overnight.extend"] },
      { time: "08:36", who: "hub", text: "flows.overnight.s9" },
    ],
    ledger: [
      [{ min: 8 }, "flows.overnight.l1"],
      [{ n: 6 }, "flows.overnight.l2"],
      [{ n: 3 }, "flows.overnight.l3"],
    ],
    stops: ["flows.overnight.stop1", "flows.overnight.stop2", "flows.overnight.stop3", "flows.overnight.stop4"],
    gets: ["flows.overnight.get1", "flows.overnight.get2", "flows.overnight.get3"],
    rows: [
      ["flows.overnight.r1", "flows.overnight.r1.hand", "flows.overnight.r1.hub"],
      ["flows.overnight.r2", "flows.overnight.r2.hand", "flows.overnight.r2.hub"],
      ["flows.overnight.r3", "flows.overnight.r3.hand", "flows.overnight.r3.hub"],
    ],
    docs: ["budget", "decisions", "overlap", "waiting", "limits"],
  },
  {
    // A webhook whose script decides before any model runs, and whose wake starts a project task: tasks.md "What a
    // trigger does before it wakes an agent", workflows.md "Schedules and triggers that start project tasks".
    id: "signal",
    marks: ["webhook", "60 → 2"],
    steps: [
      { day: "flows.day.mon", time: "09:00", who: "person", text: "flows.signal.s1" },
      { day: "flows.day.mon", time: "09:04", who: "pio", text: "flows.signal.s2", code: ["X-Hub-Signature-256"] },
      { day: "flows.day.allWeek", who: "hub", text: "flows.signal.s3", code: ["conclusion: success", "× 52"] },
      { day: "flows.day.allWeek", who: "hub", text: "flows.signal.s4", code: ["conclusion: failure", "branch ≠ main", "× 6"] },
      { day: "flows.day.thu", time: "16:42", who: "hub", text: "flows.signal.s5", code: ["conclusion: failure", "branch: main"] },
      { day: "flows.day.thu", time: "17:10", who: "leo", text: "flows.signal.s6" },
      { day: "flows.day.thu", time: "17:12", who: "person", text: "flows.signal.s7", presses: ["diagram.waiting.allow"] },
      { day: "flows.day.thu", time: "17:13", who: "hub", text: "flows.signal.s8" },
    ],
    ledger: [
      [{ n: 60 }, "flows.signal.l1"],
      [{ n: 2 }, "flows.signal.l2"],
      [{ n: 1 }, "flows.signal.l3"],
    ],
    stops: ["flows.signal.stop1", "flows.signal.stop2", "flows.signal.stop3"],
    gets: ["flows.signal.get1", "flows.signal.get2", "flows.signal.get3"],
    rows: [
      ["flows.signal.r1", "flows.signal.r1.hand", "flows.signal.r1.hub"],
      ["flows.signal.r2", "flows.signal.r2.hand", "flows.signal.r2.hub"],
      ["flows.signal.r3", "flows.signal.r3.hand", "flows.signal.r3.hub"],
    ],
    docs: ["triggerCheck", "signed", "triggerProject", "outside"],
  },
  {
    // A coder on one brain, a reviewer on another, the notes going back by themselves: workflows.md "Making a
    // workflow", "What a stage can do", "When a stage fails", "Checking the work".
    id: "review",
    marks: ["Claude Code", "Codex"],
    steps: [
      { time: "11:00", who: "person", text: "flows.review.s1" },
      { time: "11:00", who: "hub", text: "flows.review.s2", code: ["code → review → npm test → you → ship"] },
      { time: "11:38", who: "leo", text: "flows.review.s3", code: ["Claude Code · Opus · high", "exit 0"] },
      { time: "11:39", who: "bit", text: "flows.review.s4", code: ["Codex", "git diff"] },
      { time: "11:47", who: "hub", text: "flows.review.s5" },
      { time: "11:58", who: "bit", text: "flows.review.s6" },
      { time: "12:04", who: "hub", text: "flows.review.s7", code: ["npm test", "exit 0"] },
      { time: "12:30", who: "person", text: "flows.review.s8", presses: ["flows.press.acceptAll"] },
      { time: "12:33", who: "hub", text: "flows.review.s9" },
    ],
    ledger: [
      [{ min: 4 }, "flows.review.l1"],
      [{ h: 1, min: 4 }, "flows.review.l2"],
      [{ n: 2 }, "flows.review.l3"],
    ],
    stops: ["flows.review.stop1", "flows.review.stop2", "flows.review.stop3"],
    gets: ["flows.review.get1", "flows.review.get2", "flows.review.get3"],
    rows: [
      ["flows.review.r1", "flows.review.r1.hand", "flows.review.r1.hub"],
      ["flows.review.r2", "flows.review.r2.hand", "flows.review.r2.hub"],
      ["flows.review.r3", "flows.review.r3.hand", "flows.review.r3.hub"],
    ],
    docs: ["making", "stage", "fails", "proof", "review", "nodeSpend"],
  },
  {
    // A stage on another computer and a task that outlives a restart of the computer that leads the hub: workflows.md
    // "Where a node runs", machines.md "The hub on several computers" (a standby waits for the leader and takes the
    // lead only after 30 minutes without it: cluster.ts TAKEOVER_AFTER_MS), tasks.md "Rules for where work goes".
    id: "machines",
    marks: ["MacBook", "Linux", "e2e"],
    steps: [
      { time: "15:00", who: "person", text: "flows.machines.s1" },
      { time: "15:00", who: "hub", text: "flows.machines.s2", code: ["e2e → server"] },
      { time: "15:32", who: "leo", text: "flows.machines.s3", code: ["MacBook"] },
      { time: "15:33", who: "hub", text: "flows.machines.s4", code: ["git push", "git fetch", "git worktree add"] },
      { time: "15:34", who: "hub", text: "flows.machines.s5", code: ["npm run test:e2e"] },
      { time: "15:41", who: "hub", text: "flows.machines.s6" },
      { time: "16:06", who: "hub", text: "flows.machines.s7", code: ["exit 0"] },
      { time: "16:20", who: "person", text: "flows.machines.s8", presses: ["task.approve"] },
    ],
    ledger: [
      [{ min: 25 }, "flows.machines.l1"],
      [{ min: 30 }, "flows.machines.l2"],
      [{ min: 3 }, "flows.machines.l3"],
    ],
    stops: ["flows.machines.stop1", "flows.machines.stop2"],
    gets: ["flows.machines.get1", "flows.machines.get2", "flows.machines.get3"],
    rows: [
      ["flows.machines.r1", "flows.machines.r1.hand", "flows.machines.r1.hub"],
      ["flows.machines.r2", "flows.machines.r2.hand", "flows.machines.r2.hub"],
      ["flows.machines.r3", "flows.machines.r3.hand", "flows.machines.r3.hub"],
    ],
    docs: ["where", "replica", "routing", "awake"],
  },
  {
    // A browser chore shown once, saved as a skill with a limit, then run by its script with no model: browser.md
    // "Teach mode", "Scripts", agents.md "Runs with no model", computer.md "Show a task once".
    id: "routine",
    marks: ["/learn", "script.js"],
    steps: [
      { day: "flows.day.once", who: "person", text: "flows.routine.s1", code: ["/learn"] },
      { day: "flows.day.once", who: "pio", text: "flows.routine.s2" },
      { day: "flows.day.once", who: "person", text: "flows.routine.s3", presses: ["diagram.waiting.allow"] },
      { day: "flows.day.once", who: "person", text: "flows.routine.s4" },
      { day: "flows.day.fri", time: "10:00", who: "hub", text: "flows.routine.s5", code: ["skills/order-water/script.js", "€12.40 ≤ €15"] },
      { day: "flows.day.week", dayParams: { n: 4 }, time: "10:00", who: "hub", text: "flows.routine.s6", code: ["€16.90 > €15"], presses: ["diagram.waiting.allow"] },
      { day: "flows.day.week", dayParams: { n: 9 }, time: "10:00", who: "pio", text: "flows.routine.s7" },
    ],
    ledger: [
      [{ min: 4 }, "flows.routine.l1"],
      [{ n: 0 }, "flows.routine.l2"],
      [{ n: 1 }, "flows.routine.l3"],
    ],
    stops: ["flows.routine.stop1", "flows.routine.stop2", "flows.routine.stop3"],
    gets: ["flows.routine.get1", "flows.routine.get2", "flows.routine.get3"],
    rows: [
      ["flows.routine.r1", "flows.routine.r1.hand", "flows.routine.r1.hub"],
      ["flows.routine.r2", "flows.routine.r2.hand", "flows.routine.r2.hub"],
      ["flows.routine.r3", "flows.routine.r3.hand", "flows.routine.r3.hub"],
    ],
    docs: ["teach", "scripts", "noModel", "showMac"],
  },
  {
    // What waits for the person reaches the phone: tasks.md "Waiting for you", phone.md "Notifications" (an approval's
    // notification has Allow and Deny), "Waiting for you on the phone" (the Inbox tab: Done, Later, Earlier) and
    // "Approvals on the phone" (one tap by default; Face ID is a switch in the app, off by default), workflows.md "Ahead
    // of your decision".
    id: "phone",
    marks: ["iPhone", "13:21 → 13:29"],
    steps: [
      { time: "12:40", who: "person", text: "flows.phone.s1" },
      { time: "12:40", who: "hub", text: "flows.phone.s2", code: ["piomio/order-history", "$5"] },
      { time: "13:02", who: "leo", text: "flows.phone.s3" },
      { time: "13:21", who: "hub", text: "flows.phone.s4", code: ["lint", "test", "build"] },
      { time: "13:26", who: "person", text: "flows.phone.s5", presses: ["task.keep", "task.approve"] },
      { time: "13:27", who: "hub", text: "flows.phone.s6" },
      { time: "13:28", who: "person", text: "flows.phone.s7", presses: ["diagram.waiting.allow"] },
      { time: "13:29", who: "hub", text: "flows.phone.s8", code: ["PR #57"] },
      { time: "13:30", who: "person", text: "flows.phone.s9" },
    ],
    ledger: [
      [{ min: 2 }, "flows.phone.l1"],
      [{ min: 31 }, "flows.phone.l2"],
      [{ n: 3 }, "flows.phone.l3"],
    ],
    stops: ["flows.phone.stop1", "flows.phone.stop2", "flows.phone.stop3"],
    gets: ["flows.phone.get1", "flows.phone.get2", "flows.phone.get3"],
    rows: [
      ["flows.phone.r1", "flows.phone.r1.hand", "flows.phone.r1.hub"],
      ["flows.phone.r2", "flows.phone.r2.hand", "flows.phone.r2.hub"],
      ["flows.phone.r3", "flows.phone.r3.hand", "flows.phone.r3.hub"],
    ],
    docs: ["waiting", "phoneNotes", "phoneInbox", "faceId", "ahead", "decisions"],
  },
  {
    // A goal an agent works towards by itself: goals.md "Give a goal or let it propose" (a goal asked for in the
    // person's own words starts at once), "How freely it works" (more room waits for a tap on a card; a research
    // goal's sessions only read; in Goals mode a goal that changes things waits for Start), "The daily budget" (the
    // extra for today is half the day's budget, rounded: goals/engine.ts), "The Now pane", "Where the work runs". The
    // demo has no chapter for it: the flow is only read.
    id: "goal",
    marks: ["$5", "package-lock.json"],
    steps: [
      { day: "flows.day.mon", time: "09:10", who: "person", text: "flows.goal.s1" },
      { day: "flows.day.mon", time: "09:10", who: "leo", text: "flows.goal.s2" },
      { day: "flows.day.mon", time: "09:11", who: "person", text: "flows.goal.s3", presses: ["diagram.waiting.allow"] },
      { day: "flows.day.mon", time: "09:12", who: "hub", text: "flows.goal.s4" },
      { day: "flows.day.mon", time: "09:40", who: "leo", text: "flows.goal.s5", code: ["package-lock.json"] },
      { day: "flows.day.tue", time: "09:40", who: "hub", text: "flows.goal.s6" },
      { day: "flows.day.thu", time: "11:05", who: "hub", text: "flows.goal.s7", code: ["$5.04 / $5.00"] },
      { day: "flows.day.fri", time: "00:05", who: "leo", text: "flows.goal.s8" },
      { day: "flows.day.fri", time: "09:15", who: "person", text: "flows.goal.s9", presses: ["flows.goal.notNow", "flows.goal.start"] },
      { day: "flows.day.fri", time: "09:16", who: "hub", text: "flows.goal.s10" },
    ],
    ledger: [
      [{ n: 4 }, "flows.goal.l1"],
      [{ n: 2 }, "flows.goal.l2"],
      [{ n: 2 }, "flows.goal.l3"],
    ],
    stops: ["flows.goal.stop1", "flows.goal.stop2", "flows.goal.stop3", "flows.goal.stop4"],
    gets: ["flows.goal.get1", "flows.goal.get2", "flows.goal.get3"],
    rows: [
      ["flows.goal.r1", "flows.goal.r1.hand", "flows.goal.r1.hub"],
      ["flows.goal.r2", "flows.goal.r2.hand", "flows.goal.r2.hub"],
      ["flows.goal.r3", "flows.goal.r3.hand", "flows.goal.r3.hub"],
    ],
    docs: ["goalGive", "goalFreely", "goalBudget", "goalNow", "waiting"],
  },
];
