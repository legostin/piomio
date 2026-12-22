// What the demo hub answers: the requests the web UI makes, from the world. Shapes follow packages/core/src/server/api.ts;
// anything the visitor can reach but the demo does not act out answers a gentle "not in the demo".

import type { AvatarColor, LibraryItem, Message } from "@piomio/shared";
import { isFavoriteKind } from "@piomio/shared/favorites";
import browserEn from "../../../../../plugins/browser/.piomio-plugin/locales/en.json";
import browserRu from "../../../../../plugins/browser/.piomio-plugin/locales/ru.json";
import memoryEn from "../../../../../plugins/memory/.piomio-plugin/locales/en.json";
import memoryRu from "../../../../../plugins/memory/.piomio-plugin/locales/ru.json";
import type { TriggerSettings, TriggerView } from "../../lib/triggers";
import type { CoreSettings } from "../../pages/Settings";
import { workflowTemplates } from "@piomio/shared/workflow-templates";
import type { Workflow } from "@piomio/shared/workflows";
import { sessionsOf, statsOf } from "../projects";
import { HOUR, iso } from "../world";
import type { DemoHub } from "./hub";
import { DemoError } from "./router";

const UI_PLUGINS: Array<{ id: string; messages: { en: Record<string, string>; ru: Record<string, string> } }> = [
  { id: "browser", messages: { en: browserEn, ru: browserRu } },
  { id: "memory", messages: { en: memoryEn, ru: memoryRu } },
];

/** GET /api/settings as the hub answers it: what the Settings page and the Triggers section read, and the rest of core's settings. */
type DemoSettings = CoreSettings &
  TriggerSettings & { egressPrivateAllow: string[]; channelMirror: boolean; approvalMode: "auto" | "ask"; remoteAccess: boolean };

/** The hosts brains may always reach, as the Settings page lists them (core settings.ts DEFAULT_BRAIN_EGRESS). */
const BRAIN_EGRESS_BUILT_IN = [
  "*.anthropic.com",
  "claude.ai",
  "*.claude.ai",
  "*.claude.com",
  "claude.com",
  "*.openai.com",
  "openai.com",
  "chatgpt.com",
  "*.chatgpt.com",
  "kimi.com",
  "*.kimi.com",
  "kimi.ai",
  "*.kimi.ai",
  "*.googleapis.com",
  "openrouter.ai",
  "registry.npmjs.org",
  "*.npmjs.org",
  "pypi.org",
  "files.pythonhosted.org",
  "github.com",
  "*.github.com",
  "*.githubusercontent.com",
  "*.sentry.io",
  "statsig.com",
  "*.statsig.com",
];

/** Where the demo's copies of the UI plugins are, next to demo.html. */
export function pluginUrl(id: string): string {
  return new URL(`plugins-ui/${id}/index.js`, document.baseURI).href;
}

export function registerRoutes(hub: DemoHub, notInDemo: string): void {
  const r = hub.router;
  const w = () => hub.world;
  const refuse = () => {
    throw new DemoError(409, notInDemo);
  };

  // ----- start-up -----
  r.route("GET", "/api/auth/state", () => ({ hasPassword: true, authenticated: true, passkeys: 1, version: "demo", language: w().locale, locales: ["en", "ru"] }));
  r.route("GET", "/api/bootstrap", () => ({
    csrf: "demo",
    version: "demo",
    publicUrl: location.origin,
    consoleUrl: location.origin,
    mainConversationId: `dlg_${w().defaultAgent}`,
    defaultAgent: w().defaultAgent,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    language: w().locale,
    locales: ["en", "ru"],
    vaultState: "unlocked",
    apiKeys: false,
    firstRun: false,
    pendingApprovals: w().approvals.filter((a) => a.status === "pending").length,
    inboxUnread: 0,
    attention: hub.attention().length,
    uiPlugins: UI_PLUGINS.map((p) => ({
      id: p.id,
      name: p.messages[w().locale].name ?? p.id,
      url: pluginUrl(p.id),
      messages: { en: p.messages.en, [w().locale]: p.messages[w().locale] },
    })),
    channels: [],
  }));

  r.route("GET", "/api/brains", () => w().brains);
  r.route("GET", "/api/setup", () => ({
    agentId: w().defaultAgent,
    brains: w().brains.map((b) => ({ ref: b.ref, label: b.label, kind: b.ref.startsWith("api:") ? "api" : "cli", installed: true, signedIn: true, canInstall: false })),
    usable: true,
    firstRun: false,
    starting: false,
    vault: "open",
    apiKeys: false,
    telegram: true,
    machines: 2,
    done: ["identity", "team", "telegram", "backupBrain", "machines", "profile"],
    skipped: [],
    remaining: [],
  }));

  // ----- the team and its dialogs -----
  r.route("GET", "/api/team", () => hub.team());
  r.route("GET", "/api/groups", () => hub.groups());
  r.route("POST", "/api/groups/:id/archive", refuse);
  r.route("DELETE", "/api/groups/:id", refuse);
  r.route("GET", "/api/agents", () => w().agents);
  r.route("GET", "/api/agents/:id", ({ params }) => w().agents.find((a) => a.id === params.id) ?? refuse());
  r.route("GET", "/api/agents/:id/dialog", ({ params }) => w().conversations.find((c) => c.kind === "main" && c.agentId === params.id) ?? refuse());
  // How an agent thinks (the header's picker): its brains first, every kind of work on "auto".
  r.route("GET", "/api/agents/:id/thinking", ({ params }) => {
    const a = w().agents.find((x) => x.id === params.id) ?? refuse();
    const order = [...a.brains, ...w().brains.map((b) => b.ref).filter((ref) => !a.brains.includes(ref))];
    const brains = order
      .map((ref) => w().brains.find((b) => b.ref === ref))
      .filter((b) => !!b)
      .map((b) => ({
        ref: b.ref,
        label: b.label,
        ready: !b.limitedUntil,
        models: (b.probe?.models ?? []).map((id) => ({ id, name: b.probe?.modelNames?.[id] ?? id })),
        model: b.probe?.model,
        efforts: b.probe?.efforts ?? [],
        presets: {},
      }));
    const first = brains.find((b) => b.ready);
    return {
      agentId: a.id,
      brains,
      kinds: (["chat", "task", "feed", "schedule"] as const).map((kind) => ({ kind, choice: { preset: "auto" }, brain: first?.ref, model: first?.model, effort: "medium", preset: "auto" })),
    };
  });
  r.route("PUT", "/api/agents/:id/thinking/:kind", refuse);
  // The agent's page saves at once: the demo's agents stay as they are, and the page says so.
  r.route("PUT", "/api/agents/:id", refuse);
  // "Pin" / "Unpin" in an agent's menu works in the demo: its tile joins the ones on top of the side column.
  r.route("POST", "/api/agents/:id/pin", ({ params, body }) => (hub.pinAgent(params.id, (body as { pinned?: unknown } | undefined)?.pinned !== false) ? { ok: true } : refuse()));
  // The favorites work in the demo: tiles are added, removed, moved and given icons, until the page is reloaded.
  r.route("GET", "/api/favorites", () => hub.favorites());
  r.route("POST", "/api/favorites", ({ body }) => {
    const b = (body ?? {}) as { kind?: unknown; ref?: unknown; icon?: string | null; color?: AvatarColor | null; at?: number };
    return isFavoriteKind(b.kind) && typeof b.ref === "string" ? hub.setFavorite({ kind: b.kind, ref: b.ref, icon: b.icon, color: b.color, at: b.at }) : refuse();
  });
  r.route("POST", "/api/favorites/remove", ({ body }) => {
    const b = (body ?? {}) as { kind?: unknown; ref?: unknown };
    return typeof b.kind === "string" && typeof b.ref === "string" ? hub.removeFavorite({ kind: b.kind, ref: b.ref }) : refuse();
  });
  // Goals: the demo's agents work only when asked (an empty "Now" pane); changing that is for a real hub.
  r.route("GET", "/api/agents/:id/goals", ({ params }) => {
    if (!w().agents.some((a) => a.id === params.id)) refuse();
    const end = new Date();
    end.setHours(24, 0, 0, 0);
    return { agentId: params.id, autonomy: { mode: "off", dailyUsd: 10, parallel: 2 }, today: { usd: 0, cap: 10, resetsAt: end.toISOString() }, goals: [], now: [] };
  });
  r.route("PUT", "/api/agents/:id/autonomy", refuse);
  r.route("POST", "/api/agents/:id/autonomy/today", refuse);
  r.route("POST", "/api/agents/:id/goals/reflect", refuse);
  r.route("GET", "/api/goals/:id", refuse);
  r.route("PATCH", "/api/goals/:id", refuse);
  r.route("POST", "/api/goals/:id/status", refuse);
  r.route("POST", "/api/goals/:id/run", refuse);
  r.route("GET", "/api/conversations", () => w().conversations.slice().sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)));
  r.route("GET", "/api/conversations/:id", ({ params }) => hub.conversation(params.id) ?? w().projects.conversations.find((c) => c.id === params.id) ?? refuse());
  r.route("PATCH", "/api/conversations/:id", refuse);
  r.route("GET", "/api/conversations/:id/messages", ({ params, query }) => {
    const limit = Math.min(Number(query.get("limit") ?? 100), 500);
    const before = query.get("before");
    const list = hub.messagesOf(params.id).filter((m) => !before || m.createdAt < before);
    return list.slice(-limit);
  });
  r.route("POST", "/api/conversations/:id/messages", ({ params, body }) => {
    const text = String(body?.text ?? "").trim();
    if (!text) throw new DemoError(400, "empty");
    return hub.userMessage(params.id, text);
  });
  r.route("POST", "/api/conversations/:id/read", ({ params, body }) => {
    hub.markRead(params.id, String(body?.at ?? iso()));
    return { ok: true };
  });
  r.route("POST", "/api/conversations/:id/warm", () => ({ ok: true }));
  r.route("POST", "/api/updates/check", () => ({ ok: true }));
  r.route("POST", "/api/conversations/:id/interrupt", () => ({ interrupted: false }));
  r.route("POST", "/api/messages/:id/choose", ({ params, body }) => {
    const m = hub.findMessage(params.id);
    const i = Number(body?.index);
    const part = m?.parts.find((p) => p.type === "choices");
    if (!m || !part || part.type !== "choices" || part.chosen !== undefined || !part.options[i]) throw new DemoError(409, notInDemo);
    hub.updateMessage(m.id, (x) => ({ ...x, parts: x.parts.map((p) => (p.type === "choices" ? { ...p, chosen: i } : p)) }));
    return hub.userMessage(m.conversationId, part.options[i]) satisfies Message;
  });

  // ----- tasks, machines, notifications -----
  r.route("GET", "/api/tasks", () => w().tasks.slice().sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)));
  r.route("GET", "/api/tasks/:id", ({ params }) => w().tasks.find((t) => t.id === params.id) ?? w().projects.tasks.find((t) => t.id === params.id) ?? refuse());
  // A project task's review pages: only a task a chapter plays to its gate has one (flows.openReview); the others'
  // pages show the work alone. Send back is not in the demo: nobody would take the work back.
  r.route("GET", "/api/tasks/:id/reviews", ({ params }) => w().projects.reviews.filter((x) => x.taskId === params.id));
  r.route("GET", "/api/reviews/:id", ({ params }) => hub.flows.review(params.id) ?? refuse());
  r.route("PATCH", "/api/reviews/:id/items/:item", ({ params, body }) => hub.flows.mark(params.id, params.item, body ?? {}) ?? refuse());
  r.route("POST", "/api/reviews/:id/accept", ({ params, body }) => hub.flows.accept(params.id, typeof body?.note === "string" ? body.note : undefined) ?? refuse());
  r.route("POST", "/api/reviews/:id/send-back", refuse);
  r.route("GET", "/api/reviews/:id/evidence/:item/:n", ({ params }) => w().projects.evidence[`${params.id}:${params.item}:${params.n}`] ?? { kind: "gone", why: notInDemo });
  r.route("GET", "/api/machines/activity", () => w().machines);
  r.route("GET", "/api/notifications", () => []);
  // What waits for the person (the Inbox's cards, the floating card, the counts), and the Inbox itself: nothing has
  // come in there, and nothing is behind the scenes.
  r.route("GET", "/api/attention", () => ({ items: hub.attention(), later: hub.later() }));
  // "Later" on a card: put off until "Bring back" (the demo has no quiet rows, so nothing takes "Done" here).
  r.route("POST", "/api/attention/:id/later", ({ params }) => {
    const until = hub.putOff(params.id);
    return until ? { ok: true, until } : refuse();
  });
  r.route("DELETE", "/api/attention/later", () => ({ ok: true, back: hub.bringBack() }));
  r.route("POST", "/api/attention/:id/done", refuse);
  r.route("GET", "/api/attention/earlier", () => ({ entries: [] }));
  r.route("GET", "/api/inbox", () => ({ questions: [], entries: [], hasMore: false, behindCount: 0, unread: 0 }));
  r.route("POST", "/api/inbox/read", () => ({ ok: true }));
  r.route("POST", "/api/inbox/done", () => ({ ok: true }));
  r.route("POST", "/api/messages/:id/dismiss", ({ params }) => {
    hub.putAway(params.id);
    return { ok: true };
  });
  r.route("GET", "/api/inbox/behind", () => []);
  r.route("GET", "/api/search", ({ query }) => {
    const limit = Number(query.get("limit") ?? 30);
    return hub.search(query.get("q") ?? "", Number.isFinite(limit) && limit > 0 ? Math.min(limit, 100) : 30, query.get("conversation") || undefined);
  });
  r.route("GET", "/api/commands", () => []);
  r.route("GET", "/api/tools", () => []);
  // The Skills page: one skill made from the person's requests, one whose last run stopped, one gone unused.
  r.route("GET", "/api/skills", () => {
    const [habit, report, visit] = w().content.skills;
    const DAY = 24 * HOUR;
    return [
      { ...habit, source: "user", agents: ["pio"], uses: 9, lastUsedAt: iso(20 * HOUR), lastRunFailed: false, unused: false, fromRequests: iso(12 * DAY) },
      { ...report, source: "user", agents: ["ada"], uses: 3, lastUsedAt: iso(2 * DAY), lastRunFailed: true, unused: false },
      { ...visit, source: "user", agents: [], uses: 1, lastUsedAt: iso(45 * DAY), lastRunFailed: false, unused: true },
    ];
  });
  r.route("PUT", "/api/skills/:name/agents", refuse);

  // ----- projects: one project to look around in; what would change it is not in the demo -----
  const project = (id: string) => (w().projects.project.id === id ? w().projects.project : refuse());
  r.route("GET", "/api/projects", () => [w().projects.project]);
  r.route("GET", "/api/projects/sessions", () => sessionsOf(w().projects));
  // A workflow's own step tasks (kind "stage") are reached through their job's taskId, not listed.
  r.route("GET", "/api/projects/:id", ({ params }) => ({ project: project(params.id), tasks: w().projects.tasks.filter((t) => t.kind !== "stage") }));
  r.route("GET", "/api/projects/:id/info", ({ params }) => {
    const p = project(params.id);
    const tasks = w().projects.tasks.filter((t) => t.kind !== "stage");
    const count = (...st: string[]) => tasks.filter((t) => st.includes(t.status)).length;
    return {
      project: p,
      detected: {
        forge: "github",
        version: p.meta?.version,
        repoUrl: p.meta?.repoUrl,
        stack: p.meta?.stack?.slice(0, 3),
        lastCommit: { sha: "4f2a9c1e7b0d3a5c8e6f1b2d4a7c9e0f3b5d8a1c", subject: w().content.project.tasks.footer.title, at: iso(25 * 3_600_000) },
      },
      stats: { working: count("running", "queued"), needsYou: count("waiting_input", "waiting_approval", "paused", "interrupted"), done: count("done"), failed: count("failed") },
    };
  });
  r.route("GET", "/api/projects/:id/triggers", ({ params }) => (project(params.id), w().projects.triggers));
  r.route("GET", "/api/projects/:id/stats", ({ params }) => (project(params.id), statsOf(w().projects, (id) => w().agents.find((a) => a.id === id)?.name ?? id)));
  r.route("GET", "/api/workflow-templates", () => {
    // ?project=<id>: made for that project (the demo has one).
    const p = w().projects.project;
    return workflowTemplates({ brains: ["claude-code", "codex", "kimi"], remote: p.remote, run: p.run }).map((x) => ({ id: x.id, name: x.name, description: "", workflow: x }));
  });
  // "Describe a change" in the builder: the demo's quick model always adds a second reviewer and the build.
  r.route("POST", "/api/projects/:id/workflows/draft", ({ body }) => {
    const base = body?.workflow as Workflow | undefined;
    if (!base) refuse();
    const stages = base!.stages.map((st) => {
      if (st.nodes.some((n) => n.kind === "review") && st.nodes.length < 4)
        return { ...st, nodes: [...st.nodes, { id: "review-kimi", kind: "review" as const, title: "Kimi", thinking: { brain: "kimi", effort: "high" } }] };
      return { ...st, nodes: st.nodes.map((n) => (n.kind === "run" && !n.commands?.includes("build") ? { ...n, commands: [...(n.commands ?? []), "build"] } : n)) };
    });
    return { workflow: { ...base!, stages }, said: w().content.project.draftSaid };
  });
  for (const [method, path] of [
    ["POST", "/api/projects"],
    ["PATCH", "/api/projects/:id"],
    ["DELETE", "/api/projects/:id"],
    ["GET", "/api/projects/folders"],
    ["GET", "/api/projects/check"],
    ["GET", "/api/projects/:id/archive-summary"],
    ["POST", "/api/projects/:id/archive"],
    ["POST", "/api/projects/:id/restore"],
    ["POST", "/api/projects/:id/rescan"],
    ["POST", "/api/projects/:id/repos"],
    ["POST", "/api/projects/:id/tasks"],
    ["POST", "/api/projects/:id/workflows"],
    ["PUT", "/api/projects/:id/workflows/:wf"],
    ["DELETE", "/api/projects/:id/workflows/:wf"],
    ["POST", "/api/tasks/:id/cancel"],
  ] as const)
    r.route(method, path, refuse);
  // A task stopped at its budget goes on for its step more; "Stop here" is not in the demo.
  r.route("POST", "/api/tasks/:id/budget", ({ params, body }) => (body?.action === "extend" ? hub.flows.extend(params.id) : undefined) ?? refuse());
  // The person's say on a task's run. The demo acts out the road of the task at its gate: its coder's choice kept as
  // assumed, the gate approved, then the hub's own steps up to the merge (flows.ts); and a stopped task a chapter
  // plays goes back to its coder with the person's note. Another answer, retry and skip are not in the demo.
  r.route("POST", "/api/tasks/:id/decisions/:decision", ({ params, body }) => hub.flows.answer(params.id, params.decision, typeof body?.answer === "string" ? body.answer : undefined) ?? refuse());
  r.route(
    "POST",
    "/api/tasks/:id/flow",
    ({ params, body }) => (body?.action === "approve" ? hub.flows.approve(params.id) : body?.action === "rework" ? hub.flows.rework(params.id, typeof body?.note === "string" ? body.note : undefined) : undefined) ?? refuse(),
  );

  // ----- hub settings: the Settings page and the Triggers section's Settings part (changes kept for the visit only) -----
  /** A change saved during the visit. */
  const changed: Record<string, unknown> = {};
  /**
   * The whole settings, as a new hub has them (core settings.ts defaultSettings, which is server code the demo cannot
   * import), in the demo world's language, time zone and default agent; typed by what the pages read, so a field one
   * of them starts to need is missed here at typecheck.
   */
  const settings = (): DemoSettings => ({
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    defaultAgent: w().defaultAgent,
    quietHours: { enabled: true, start: "23:00", end: "08:00" },
    digestTimes: ["09:00", "19:00"],
    notifyRatePerHour: 4,
    brainEgressAllow: [],
    brainEgressBuiltIn: BRAIN_EGRESS_BUILT_IN,
    egressPrivateAllow: [],
    channelApprovalDetails: false,
    channelMirror: true,
    brainConcurrency: 2,
    approvalInlineWaitSec: 45,
    approvalExpireHours: 24,
    approvalMode: "auto",
    language: w().locale,
    remoteAccess: false,
    transcription: { provider: "auto" },
    voice: {},
    triggersAllowPrivateUrls: false,
    triggersWatchTimeoutSec: 30,
    dialogContextCap: 120_000,
    taskContextCap: 200_000,
    recapMaxChars: 16_000,
    ...changed,
  });
  r.route("GET", "/api/settings", settings);
  // What the General page asks besides: no speech-to-text service is set up, the local speech engine is not in the demo.
  r.route("GET", "/api/transcription", () => ({ engine: null }));
  r.route("GET", "/api/speech", refuse);
  // "Rules for work" in the settings: a new hub has none.
  r.route("GET", "/api/work-rules", () => []);
  // Settings → Spend: the demo's agents think in the browser and spend nothing.
  r.route("GET", "/api/spend", () => {
    const zero = { usd: 0, estimatedUsd: 0, turns: 0, unpriced: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
    return { period: "today", since: new Date().toISOString(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, total: zero, threads: [], moreThreads: 0, agents: [], models: [] };
  });
  // Settings → Data streams: nothing writes one in the demo yet (the demo's dashboard brings its streams).
  r.route("GET", "/api/streams", () => []);
  r.route("PATCH", "/api/settings", ({ body }) => {
    Object.assign(changed, body ?? {});
    return settings();
  });

  // ----- triggers: the Triggers section and the Tasks page ask /api/triggers; the old plugin address answers the same -----
  // The project's triggers: each run starts a task there through a workflow.
  const triggerViews = (): TriggerView[] => [
    // The ones a chapter's agent made, the newest first, then the project's own.
    ...w().projects.made.slice().reverse(),
    ...projectTriggers(),
  ];
  const projectTriggers = (): TriggerView[] =>
    w().projects.triggers.map((x, i) => ({
      id: x.id,
      kind: x.kind as TriggerView["kind"],
      name: x.name,
      prompt: x.name,
      agentId: "leo",
      enabled: x.enabled,
      maxRunsPerDay: 10,
      project: { id: w().projects.project.id, ...(i === 1 ? { workflow: "i-decide" } : {}) },
      ...(x.kind === "schedule" ? { cron: "0 9 * * 1" } : {}),
      on: x.kind === "signal" ? [{ type: "mail.received" }] : [],
      batch: null,
      script: null,
      triage: null,
      triagePerDay: null,
      nextRunAt: x.kind === "schedule" ? iso(-3 * 24 * 3_600_000) : null,
      webhookUrl: null,
      whenText: x.when,
      lastErrorText: null,
      state: {},
    }));
  const triggerList = () => ({
    triggers: triggerViews(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    publicUrl: location.origin,
    agents: w().agents.map((a) => ({ id: a.id, name: a.name })),
    computers: w().machines.map((m) => ({ id: m.id, name: m.name, status: m.online ? "online" : "offline" })),
  });
  for (const base of ["/api/triggers", "/api/plugins/triggers/http/triggers"]) {
    r.route("GET", base, triggerList);
    r.route("POST", base, refuse);
    r.route("GET", `${base}/:id`, ({ params }) => triggerViews().find((x) => x.id === params.id) ?? refuse());
    r.route("PATCH", `${base}/:id`, refuse);
    r.route("DELETE", `${base}/:id`, refuse);
    r.route("GET", `${base}/:id/runs`, ({ params, query }) => {
      const limit = Number(query.get("limit") ?? 20);
      return { runs: (w().projects.runs[params.id] ?? []).slice(0, Number.isFinite(limit) && limit > 0 ? limit : 20) };
    });
    r.route("POST", `${base}/:id/run`, refuse);
    r.route("POST", `${base}/:id/check`, refuse);
  }

  // ----- channels and pages -----
  r.route("GET", "/api/feeds", () => w().feeds);
  r.route("GET", "/api/feeds/:id", ({ params }) => w().feeds.find((f) => f.id === params.id) ?? refuse());
  r.route("GET", "/api/feeds/:id/posts", ({ params, query }) => {
    const before = query.get("before");
    const limit = Number(query.get("limit") ?? 30);
    return w()
      .posts.filter((p) => p.feedId === params.id && (!before || p.createdAt < before))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .slice(0, limit);
  });
  r.route("POST", "/api/feeds/:id/run", refuse);
  r.route("PATCH", "/api/feeds/:id", refuse);
  r.route("POST", "/api/feeds/:id/archive", refuse);
  // "Pin" / "Unpin" in a channel's menu works in the demo: the pinned stand first, in the order pinned.
  r.route("POST", "/api/feeds/:id/pin", ({ params, body }) => hub.pinFeed(params.id, (body as { pinned?: unknown } | undefined)?.pinned !== false) ?? refuse());
  r.route("DELETE", "/api/feeds/:id", refuse);
  r.route("POST", "/api/feeds/:id/read", ({ params }) => {
    const f = w().feeds.find((x) => x.id === params.id);
    if (f && f.unread) {
      f.unread = 0;
      hub.emit({ type: "feed.updated", data: f });
    }
    return { ok: true };
  });
  r.route("GET", "/api/pages", () => w().pages);
  r.route("GET", "/api/pages/:id", ({ params }) => w().pages.find((p) => p.id === params.id) ?? refuse());
  // An agent's library (core/src/library.ts), read from the demo's chats and pages the same way.
  r.route("GET", "/api/library", ({ query }) => {
    const agent = query.get("agent") ?? undefined;
    const kind = query.get("kind") ?? undefined;
    const words = (query.get("q") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const hit = (...t: Array<string | undefined>) => words.every((x) => t.filter(Boolean).join(" ").toLowerCase().includes(x));
    const items: LibraryItem[] = [];
    for (const c of w().conversations) {
      if (agent && c.agentId !== agent && !c.members?.includes(agent)) continue;
      for (const m of w().messages[c.id] ?? []) {
        const from = m.role === "user" && !m.agentId ? "person" : "agent";
        const at = { agentId: m.agentId ?? c.agentId, conversationId: c.id, messageId: m.id, at: m.createdAt };
        for (const p of m.parts) {
          if (p.type === "attachment" && hit(p.name, p.transcript)) {
            const k = p.kind === "voice" || p.mimeType?.startsWith("audio/") ? "audio" : /^(image|video)\//.test(p.mimeType ?? "") ? "media" : "file";
            items.push({ ...at, id: p.path, kind: k, from, name: p.name, path: p.path, mimeType: p.mimeType, size: p.size, durationSec: p.durationSec, transcript: p.transcript, voice: p.kind === "voice" || undefined });
          } else if (p.type === "images") {
            for (const it of p.items) if (hit(it.caption, it.alt)) items.push({ ...at, id: it.src, kind: "media", from: "agent", name: it.caption ?? it.alt ?? "image", src: it.src, caption: it.caption });
          }
        }
      }
    }
    for (const p of w().pages) if ((!agent || p.agentId === agent) && hit(p.title, p.summary)) items.push({ id: `page:${p.id}`, kind: "page", from: "agent", name: p.title, pageId: p.id, agentId: p.agentId, caption: p.summary, src: p.cover, conversationId: p.conversationId, at: p.updatedAt });
    const seen = new Set<string>();
    const out = items
      .sort((a, b) => (a.at < b.at ? 1 : -1))
      .filter((it) => !seen.has(it.id) && seen.add(it.id) && (!kind || it.kind === kind));
    return { items: out, more: false };
  });

  // ----- integrations and secrets -----
  r.route("GET", "/api/integrations", () => w().integrations);
  r.route("GET", "/api/catalog", () => ({ popular: w().integrations.map((x) => x.id), sections: [{ id: "everyday", title: w().content.ui.catalogTitle, items: w().integrations }] }));
  r.route("POST", "/api/integrations/:id/signin", ({ params }) => {
    hub.signal(`signin:${params.id}`);
    // The real hub answers the service's sign-in page; the demo's opens nowhere (shims.ts keeps window.open quiet).
    return { url: `https://signin.demo.invalid/${params.id}` };
  });
  r.route("POST", "/api/integrations/:id/enabled", ({ params, body }) => {
    hub.setIntegration(params.id, { status: body?.enabled ? "connected" : "off" });
    return { ok: true };
  });
  r.route("GET", "/api/secret-requests/:id", ({ params }) => w().secretRequests.find((x) => x.id === params.id) ?? refuse());
  r.route("POST", "/api/secret-requests/:id", ({ params }) => hub.saveSecret(params.id) ?? refuse());
  r.route("POST", "/api/secret-requests/:id/cancel", ({ params }) => {
    const x = w().secretRequests.find((s) => s.id === params.id);
    if (x && x.status === "pending") {
      x.status = "cancelled";
      hub.attentionChanged();
    }
    return x ?? refuse();
  });

  // ----- plugins' own HTTP (the browser's teach voice, history) -----
  r.route("POST", "/api/plugins/:id/http/teach/speech", () => ({ text: "" }));
  r.route("GET", "/api/plugins/:id/http/history", () => []);
  r.route("GET", "/api/plugins/:id/http/sites", () => []);

  // ----- approvals -----
  r.route("POST", "/api/approvals/:id", ({ params, body }) => {
    const a = w().approvals.find((x) => x.id === params.id);
    if (!a || a.status !== "pending") throw new DemoError(409, notInDemo);
    hub.resolveApproval(a.id, body?.decision === "approve" ? "approved" : "denied", body?.remember === true);
    return { id: a.id, status: a.status };
  });
}
