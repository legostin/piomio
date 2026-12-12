// The words of the demo: one Content per locale, the same shape in each (content.test.ts checks it). Scripts read only
// from here, so a new language is a new file, not new code. Each locale tells its own story (person, city, currency,
// letters), not a translation of the other.

import type { IntegrationView, Locale } from "@piomio/shared";
import type { AgentId } from "../world";

export interface Line {
  role: "user" | "assistant";
  text: string;
  hoursAgo: number;
}

export interface DemoSkill {
  name: string;
  description: string;
}

export interface Cast {
  person: string;
  /** `starters`: the three requests an agent's empty dialog offers (AgentDef.starters). */
  team: Record<AgentId, { name: string; description: string; starters: string[] }>;
  machines: { home: string; laptop: string };
}

export interface MailText {
  ask: string;
  query: string;
  found: string;
  reading: string[];
  summary: string;
  choices: [string, string];
}

export interface SendText {
  draftIntro: string;
  draft: string;
  subject: string;
  to: string;
  summary: string;
  /** After "Always allow": the letter went and the narrow rule exists. */
  sentAlways: string;
}

export interface MorningText {
  digestTitle: string;
  digest: string;
  nudge: string;
  choices: [string, string];
  reminderSet: string;
  dentistAsk: string;
  clinic: string;
  dentistSummary: string;
  dentistBooked: string;
}

export interface SecurityText {
  ask: string;
  letter: string;
  verdict: string;
  choices: [string, string];
  tryIntro: string;
  summary: string;
  blocked: string;
  keyAsk: string;
  keyIntro: string;
  keyTitle: string;
  keyHint: string;
  /** The vault item's id: the only thing the agent ever sees of the key. */
  keyVault: string;
  /** What the script types into the secret card (an obviously made-up key). */
  keyValue: string;
  keySaved: string;
}

export interface ServicesText {
  ask: string;
  cardIntro: string;
  account: string;
  connected: string;
  bookAsk: string;
  eventSummary: string;
  booked: string;
}

export interface TeamText {
  ask: string;
  laptopsTask: string;
  laptopsGoal: string;
  reply: string;
  reviewing: string[];
  laptopsResult: string;
  trains: string;
  trainsSites: string[];
  pick: string;
}

export interface MachinesText {
  ask: string;
  steps: Array<{ step: "command" | "reading" | "editing"; detail: string }>;
  fixed: string;
  choices: [string, string];
  pushCommand: string;
  pushReason: string;
  limit: string;
  prAsk: string;
  prSteps: Array<{ step: "command" | "reading" | "editing"; detail: string }>;
  prDone: string;
}

export interface BrowserText {
  ask: string;
  watching: string;
  goal: string;
  /** What the person says while showing: at the domain's records, at the filled form, at the saved row. */
  voice: [string, string, string];
  retell: string;
  choices: [string, string];
  skillSummary: string;
  saved: string;
  /** The other thirteen domains by the skill; one already has a record of its own, and the agent asks. */
  restAsk: string;
  restStart: string;
  restDone: string;
  oddChoices: [string, string];
  oddDone: string;
  /** The steps were the same every time: the agent writes them down as a script (a code block in the message). */
  scriptNote: string;
  scheduleAsk: string;
  scheduled: string;
  /** Monday's run: a 15th domain, the panel redesigned, the script stopped, finished by hand and fixed (a diff). */
  monday: string;
}

export interface PagesText {
  ask: string;
  searching: string[];
  title: string;
  summary: string;
  intro: string;
}

export interface ChannelsText {
  ask: string;
  question: string;
  choices: [string, string];
  feedTitle: string;
  brief: string;
  sources: string[];
  created: string;
  gathering: string;
  posts: Array<{ title: string; text: string; source: string; image: string }>;
  issueIntro: string;
}

/** Answering without leaving: Pio asks for a yes and Ada asks a question while the person talks to Leo. */
export interface WaitingText {
  /** Earlier, in Pio's dialog: the ticket was asked for. */
  ticketAsk: string;
  ticketOn: string;
  ask: string;
  searching: string[];
  answer: string;
  ticketSite: string;
  paySummary: string;
  paid: string;
  /** What Ada reads before she asks. */
  letter: string;
  /** Its first line is the item's title on the waiting list, the rest its body. */
  question: string;
  choices: [string, string];
  answered: string;
}

/** A project task through its pipeline: the person asks how it goes, then has their say on the task's page. */
export interface PipelineText {
  ask: string;
  status: string;
}

/** The demo's project (Projects mode): a shop's website with its workflows, tasks in every state and the triggers that start them. */
export interface ProjectText {
  name: string;
  description: string;
  instructions: string;
  notes: Record<string, string>;
  workflows: { main: string; mainDescription: string; decide: string; decideDescription: string };
  /** Agent steps' jobs (the person's words in the builder). */
  prompts: { docs: string; screens: string };
  /** The docs step's short name, the screens step's, and the checks' behind the gate. */
  docsName: string;
  screensName: string;
  checksName: string;
  tasks: {
    signin: { title: string; goal: string };
    darkMode: { title: string; goal: string };
    pricing: { title: string; goal: string };
    rounding: { title: string; goal: string };
    footer: { title: string; goal: string };
    search: { title: string; goal: string };
  };
  /** The one-line results steps leave on their cards. */
  summaries: {
    code: string;
    /** The other tasks' code steps. */
    codeOther: string;
    checks: string;
    checksFailed: string;
    review: string;
    reviewRunning: string;
    docs: string;
    screens: string;
    shipped: string;
  };
  /** The coding agent's chat on the running task and the reviewer's notes. */
  chat: Line[];
  reviewChat: Line[];
  /** The docs step's report. */
  docsDone: string;
  /** What the gate is waiting for. */
  question: string;
  /**
   * The task at the gate (tasks.pricing): its coder's chat (the request, the start, the report), the choice the coder
   * left to the person, what done means, and what the hub says of its run.
   */
  catering: {
    chat: [Line, Line, Line];
    decision: {
      question: string;
      /** The coder's own pick first. */
      options: [string, string];
      why: string;
      /** The hub's notes in the task's chat: when the choice was left, and when the person kept the pick. */
      asked: string;
      confirmed: string;
    };
    /** The first is shown by a command the hub runs itself, the second is the coder's word. */
    criteria: [{ text: string; how: string }, { text: string; how: string }];
    /** The checks behind the gate, run while it waited. */
    ahead: string;
    approved: string;
    shipped: string;
  };
  stopped: string;
  triggers: Array<{ name: string; when: string }>;
  /** What the demo's quick model says about a described change in the builder. */
  draftSaid: string;
}

/** One item of a review page: what was done, and a line under it. */
export interface PageItem {
  title: string;
  detail: string;
}

/**
 * The flows the site tells (piomio.io/<lang>/flows), played. Each `ask` is the request as that page prints it
 * (packages/site checks they are the same words), so what plays is what the page says.
 */

/** One change in two repositories: one task, a worktree of each, a review, the person's look, a pull request each. */
export interface ReposText {
  ask: string;
  workflow: string;
  /** The two script steps of the checks stage, a repository each. */
  checks: [string, string];
  title: string;
  started: string;
  criteria: [string, string];
  how: string;
  coding: [string, string];
  report: string;
  summaries: { code: string; tests: string; review: string };
  reviewing: [string, string];
  verdict: string;
  page: { summary: string; items: [PageItem, PageItem, PageItem] };
  shipped: string;
}

/** One brain writes, another reviews: the review sends the work back once, then the person looks and it ships. */
export interface ReviewText {
  /** The workflow in the person's words, then the task. */
  asks: [string, string];
  workflow: string;
  saved: string;
  title: string;
  started: string;
  criteria: [string, string];
  how: string;
  coding: [string, string];
  report: string;
  reviewing: string;
  /** The reviewer's note in a line (the hub's note in the task's chat carries it), and its words in its own chat. */
  changes: string;
  changesSaid: string;
  fixing: string;
  fixed: string;
  approvedSaid: string;
  summaries: { code: string; review: string; test: string };
  page: { summary: string; items: [PageItem, PageItem, PageItem] };
  shipped: string;
}

/** Six tasks handed off in the evening: caps, a choice left to the person, the same file in two tasks, a task sent back three times. */
export interface OvernightText {
  ask: string;
  workflow: string;
  tasks: [string, string, string, string, string, string];
  started: string;
  decision: { question: string; options: [string, string]; why: string };
  /** The review's last notes on the task it sent back three times. */
  notes: string;
  summaries: { code: string; checks: string; review: string };
  /** The person's two lines to the task that stopped, and the coder's answer. */
  rework: string;
  taken: string;
  shipped: string;
}

/** A webhook whose script decides: drop, a note, or wake a fix in the project. */
export interface SignalText {
  ask: string;
  workflow: string;
  name: string;
  when: string;
  secretIntro: string;
  secretTitle: string;
  secretHint: string;
  secretVault: string;
  secretValue: string;
  tested: string;
  /** A delivery of each kind: what came, and why the script decided so. */
  runs: { green: { subject: string; why: string }; branch: { subject: string; why: string }; main: { subject: string; why: string } };
  title: string;
  goal: string;
  coding: string;
  report: string;
  summaries: { code: string; checks: string; review: string };
  verdict: string;
  shipped: string;
}

export interface Content {
  locale: Locale;
  cast: Cast;
  /** Yesterday in each dialog. */
  history: Record<AgentId, Line[]>;
  ui: {
    /** Over the composer: the visitor cannot type. */
    demoNote: string;
    /** What the hub answers when the visitor reaches something the demo does not act out. */
    notInDemo: string;
    catalogTitle: string;
  };
  /** The catalog as the demo hub lists it (logos are added by the world). */
  integrations: IntegrationView[];
  /** The Skills page: the first was made from the person's requests, the last has gone unused (routes.ts gives them their facts). */
  skills: [DemoSkill, DemoSkill, DemoSkill];
  project: ProjectText;
  chapters: {
    morning: MorningText;
    mail: MailText;
    send: SendText;
    security: SecurityText;
    services: ServicesText;
    team: TeamText;
    machines: MachinesText;
    waiting: WaitingText;
    project: PipelineText;
    browser: BrowserText;
    pages: PagesText;
    channels: ChannelsText;
    repos: ReposText;
    overnight: OvernightText;
    review: ReviewText;
    signal: SignalText;
  };
}
