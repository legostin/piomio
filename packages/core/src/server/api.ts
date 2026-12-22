// The authenticated hub API, shared by the web UI (cookie sessions, port 8080) and the phones (device port, bearer
// tokens). The caller adds its own auth hook first; everything here assumes the request comes from the owner.

import { pluginHttp } from "./plugin-http.ts";
import { DEFAULT_BRAIN_EGRESS } from "../settings.ts";
import { TRIGGERS_ID } from "../signals/core-host.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { WebSocket } from "ws";
import type { AgentDef, JobStatus, LibraryKind, Project, ProjectSession, SpendPeriod, Task, TaskStatus } from "@piomio/shared";
import { allRemote, canSendBack, cleanCriteria, isFavoriteKind, validateWorkflow, type AvatarColor } from "@piomio/shared";
import { evidenceContent } from "../projects/evidence.ts";
import { workflowTemplates } from "@piomio/shared/workflow-templates";
import { cleanWorkflow } from "../projects/index.ts";
import { draftWorkflow } from "../projects/draft.ts";
import { projectStats, statsDays } from "../projects/stats.ts";
import { FLOW_ACTIONS, stageLabel } from "../projects/workflow.ts";
import { view as triggerView } from "../signals/http.ts";
import { exactStarters, formatBrainRef, GROUP_MAX_MEMBERS, GROUP_MIN_MEMBERS, isWorkKind, LOCALES, parseBrainRef, SPEND_PERIODS, STARTER_MAX_LENGTH, STARTERS_MAX, type Locale, type ThinkingPatch } from "@piomio/shared";
import { errorText, hubLocale, localizePluginValue, requestLocale, tFor } from "../i18n.ts";
import type { Hub } from "../app.ts";
import { toUiEvent } from "../bus.ts";
import { agentFromMarkdown, localizedAgent, patchAgent } from "../agents.ts";
import { draftPatch } from "../agent-drafts.ts";
import { applyThinking } from "../thinking.ts";
import { readSkillScript } from "../taught-skills.ts";
import { canPipeToLeader, pipeToLeader } from "./forward.ts";
import { isPing, keepAlive, PONG } from "./realtime.ts";
import { attachmentDisposition, HttpError, safeFile, sendFile } from "./http.ts";
import { folderFor } from "../agent-folders.ts";
import { StreamError } from "../streams/store.ts";
import { UpdateError } from "../self-update.ts";
import { AwakeError } from "../keep-awake.ts";
import { imageFileName, MediaError, parseImageUrl } from "../media.ts";
import { entryRef, googleScopes, listCatalog, listIntegrations, logoFile } from "../integrations.ts";
import { callbackParams } from "../connections.ts";
import { machineHubUrl, qrSvg } from "../pairing.ts";
import { attachmentFromPath, discardAttachment, formatSize, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, saveAttachment, type AttachmentPart } from "../attachments.ts";
import { MAX_TRANSCRIBE_BYTES, TranscribeError } from "../transcribe.ts";
import { heardPrefixes } from "../speech/interruption.ts";
import { setReadWeb } from "../read-web.ts";

/** An ISO timestamp as the hub writes them (nowIso). */
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;

export interface ApiOptions {
  kind: "web" | "device";
  /** Extra fields for /api/bootstrap: the web UI's CSRF token, the phone's own device. */
  bootstrap(req: FastifyRequest): Record<string, unknown>;
  /** May this request open the realtime socket (the web UI checks Origin). */
  wsAllowed(req: FastifyRequest): boolean;
  /** The web UI's realtime socket on a standby: true when it went to the leader instead (main-app.ts). */
  relaySocket?(socket: WebSocket, req: FastifyRequest): boolean;
  /** Would the web UI's socket go to the leader if it opened now (the one served here then reconnects there). */
  relays?(req: FastifyRequest): boolean;
  /** Every realtime socket as it opens (the device port closes a revoked phone's sockets). */
  onSocket?(socket: WebSocket, req: FastifyRequest): void;
  /** The caller's auth hook: a file upload runs it before its body (up to 25 MB) is read. */
  authenticate(req: FastifyRequest): Promise<void>;
}

export async function registerApi(api: FastifyInstance, hub: Hub, opts: ApiOptions): Promise<void> {
  const cfg = hub.config;

  api.get("/api/bootstrap", async (req) => {
    const s = hub.settings.get();
    return {
      ...opts.bootstrap(req),
      version: cfg.version,
      hubName: hub.machines.localName(),
      publicUrl: cfg.publicUrl,
      consoleUrl: cfg.consoleUrl,
      // The default agent's dialog: what "/" opens.
      mainConversationId: hub.store.agentConversation(s.defaultAgent).id,
      defaultAgent: s.defaultAgent,
      timezone: s.timezone,
      language: s.language,
      locales: LOCALES,
      vaultState: hub.vault.state(),
      // Model access through API keys (PIOMIO_API_KEYS=1): the brain pages may offer keys.
      apiKeys: cfg.apiKeys,
      // A new hub: the app shows only the setup card until a brain works, then the assistant opens the intro.
      firstRun: hub.setup.firstRun(),
      pendingApprovals: hub.approvals.pendingCount(),
      // What waits for the person (approvals among them): the "Waiting for you" count.
      attention: hub.attention.count(),
      inboxUnread: hub.notifier.unreadCount(),
      uiPlugins: hub.plugins.uiPlugins(requestLocale(req)),
      // Built-in plugins waiting to be turned on (Pio): a line under the default agent invites the person.
      waitingPlugins: hub.plugins.waiting(requestLocale(req)),
      channels: hub.channels.list(),
    };
  });

  // ----- search (search.ts): messages by their words, across every chat or in one -----
  // What is not a query (no words, a letter) finds nothing: the palette asks as the person types.
  api.get("/api/search", async (req) => {
    const q = req.query as { q?: unknown; limit?: unknown; conversation?: unknown };
    return hub.search.search(typeof q.q === "string" ? q.q : "", {
      limit: typeof q.limit === "string" ? Number(q.limit) : undefined,
      conversationId: typeof q.conversation === "string" && q.conversation ? q.conversation : undefined,
      locale: requestLocale(req),
    });
  });

  // ----- conversations -----
  /** A group's members as given: agents on the team, 2–8 of them, each once; the lead first. */
  const groupMembers = (raw: unknown): string[] => {
    if (!Array.isArray(raw) || raw.some((x) => typeof x !== "string")) throw new HttpError(400, "group.memberCount", { min: GROUP_MIN_MEMBERS, max: GROUP_MAX_MEMBERS });
    const ids = raw as string[];
    if (new Set(ids).size !== ids.length) throw new HttpError(400, "group.duplicateMember");
    if (ids.length < GROUP_MIN_MEMBERS || ids.length > GROUP_MAX_MEMBERS) throw new HttpError(400, "group.memberCount", { min: GROUP_MIN_MEMBERS, max: GROUP_MAX_MEMBERS });
    const missing = ids.find((id) => !hub.agents.get(id));
    if (missing) throw new HttpError(400, "group.unknownMember", { id: missing });
    return ids;
  };
  const title = (v: unknown) => String(v ?? "").trim().slice(0, 120);
  api.get("/api/conversations", async () => hub.store.listConversations(200));
  // One conversation, as the list gives it: the list is the latest ones only, and a chat quiet for long (an old
  // group, a task's thread) is asked for by itself when a page opens it.
  api.get("/api/conversations/:id", async (req) => {
    const c = hub.store.getConversation((req.params as { id: string }).id);
    if (!c) throw new HttpError(404, "conversation.notFound");
    return c;
  });
  api.post("/api/conversations", async (req) => {
    const b = (req.body ?? {}) as { kind?: string; title?: string; agentId?: string; members?: unknown };
    if (b.kind === "group") {
      const members = groupMembers(b.members);
      return hub.store.createConversation({ kind: "group", title: title(b.title) || tFor(requestLocale(req))("group.newTitle"), agentId: members[0], members });
    }
    const agentId = b.agentId && hub.agents.get(b.agentId) ? b.agentId : hub.settings.get().defaultAgent;
    return hub.store.createConversation({ kind: "chat", title: String(b.title || tFor(requestLocale(req))("conversation.newTitle")), agentId });
  });
  api.patch("/api/conversations/:id", async (req) => {
    const b = (req.body ?? {}) as { title?: string; agentId?: string; members?: unknown };
    if (b.agentId && !hub.agents.get(b.agentId)) throw new HttpError(400, "agent.notFound");
    const prev = hub.store.getConversation((req.params as any).id);
    if (!prev) throw new HttpError(404, "conversation.notFound");
    if (b.members !== undefined && prev.kind !== "group") throw new HttpError(400, "group.notGroup");
    if (prev.kind === "group") {
      // A group's lead is its first member: a new lead (agentId) moves to the front.
      const members =
        b.members !== undefined
          ? groupMembers(b.members)
          : b.agentId !== undefined
            ? groupMembers([b.agentId, ...(prev.members ?? []).filter((id) => id !== b.agentId)])
            : undefined;
      const name = b.title !== undefined ? title(b.title) : undefined;
      return hub.store.updateConversation(prev.id, { ...(name ? { title: name } : {}), ...(members ? { members } : {}) });
    }
    // An agent's dialog belongs to that agent.
    if (prev.kind === "main" && b.agentId !== undefined && b.agentId !== prev.agentId) throw new HttpError(400, "conversation.agentFixed");
    return hub.store.updateConversation(prev.id, { title: b.title, agentId: b.agentId });
  });
  api.post("/api/conversations/:id/read", async (req) => {
    const id = (req.params as any).id as string;
    if (!hub.store.getConversation(id)) throw new HttpError(404, "conversation.notFound");
    const at = (req.body as { at?: unknown } | undefined)?.at;
    const unread = hub.notifier.unreadCount();
    hub.team.markRead(id, typeof at === "string" ? at : undefined);
    // The banners that were up for it on the person's desktops go.
    hub.chatRead(id);
    // Reading the chat reads what the Inbox holds from it: the badges follow when the count moved.
    hub.notifier.inboxChanged(unread);
    return { ok: true };
  });
  // "Mark unread" in the agent's menu: its last message counts as unread again until the dialog is read.
  api.post("/api/conversations/:id/unread", async (req) => {
    const id = (req.params as any).id as string;
    if (!hub.store.getConversation(id)) throw new HttpError(404, "conversation.notFound");
    const unread = hub.notifier.unreadCount();
    hub.team.markUnread(id);
    hub.notifier.inboxChanged(unread);
    return { ok: true };
  });
  api.get("/api/conversations/:id/messages", async (req) => {
    const q = req.query as { before?: string; since?: string; limit?: string };
    // `since`: a device that kept the dialog (web lib/cache.ts) asks only for what changed after its mark.
    const since = typeof q.since === "string" && ISO.test(q.since) ? q.since : undefined;
    return hub.store.listMessages((req.params as any).id, { before: q.before, since, limit: Math.min(Number(q.limit ?? 100), 500) });
  });
  api.post("/api/conversations/:id/messages", async (req) => {
    const id = (req.params as any).id;
    const b = (req.body ?? {}) as { text?: string; attachments?: unknown; replyTo?: unknown };
    if (b.replyTo !== undefined && (typeof b.replyTo !== "string" || !b.replyTo)) throw new HttpError(400, "message.invalidReply");
    const text = String(b.text ?? "").trim();
    // Paths from POST .../attachments: only this conversation's own files.
    const paths = Array.isArray(b.attachments) ? [...new Set(b.attachments)] : [];
    if (paths.length > MAX_ATTACHMENTS) throw new HttpError(400, "attachment.tooMany", { max: MAX_ATTACHMENTS });
    const attachments: AttachmentPart[] = [];
    if (paths.length) {
      const conv = hub.store.getConversation(id);
      if (!conv) throw new HttpError(404, "conversation.notFound");
      for (const p of paths) {
        const part = attachmentFromPath(join(cfg.dataDir, "workspaces"), conv, p);
        if (!part) throw new HttpError(400, "attachment.invalid");
        attachments.push(part);
      }
    }
    if (!text && !attachments.length) throw new HttpError(400, "message.empty");
    return hub.runner.userMessage(id, text, { ...(typeof b.replyTo === "string" ? { replyTo: b.replyTo } : {}), channel: opts.kind === "device" ? "app" : "web", ...(attachments.length ? { attachments } : {}) });
  });
  // A quick reply tapped (a `choices` part): it becomes the person's message.
  api.post("/api/messages/:id/choose", async (req) => {
    const b = (req.body ?? {}) as { index?: unknown };
    const sent = await hub.runner.choose((req.params as { id: string }).id, Number(b.index), opts.kind === "device" ? "app" : "web");
    if (!sent) throw new HttpError(409, "choice.unavailable");
    return sent;
  });
  // Quick replies put away with no answer ("Done" under "Waiting for you"): the message's question leaves the list of what waits.
  api.post("/api/messages/:id/dismiss", async (req) => {
    if (!hub.runner.dismissChoices((req.params as { id: string }).id)) throw new HttpError(409, "choice.unavailable");
    return { ok: true };
  });
  // A position of the agent's cards chosen (a `cards` part, the message's part `part`): its title becomes the person's message.
  api.post("/api/messages/:id/pick", async (req) => {
    const b = (req.body ?? {}) as { part?: unknown; index?: unknown };
    const sent = await hub.runner.pick((req.params as { id: string }).id, Number(b.part), Number(b.index), opts.kind === "device" ? "app" : "web");
    if (!sent) throw new HttpError(409, "choice.unavailable");
    return sent;
  });
  // A file for the next message: raw bytes, saved in the conversation's workspace (attachments/).
  await api.register(async (up) => {
    // Signed in before a 25 MB body is read, not after.
    up.addHook("onRequest", opts.authenticate);
    up.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: MAX_ATTACHMENT_BYTES }, (_req, body, done) => done(null, body));
    up.setErrorHandler((err: any) => {
      throw err?.code === "FST_ERR_CTP_BODY_TOO_LARGE" ? new HttpError(413, "attachment.tooLarge", { max: formatSize(MAX_ATTACHMENT_BYTES) }) : err;
    });
    up.post("/api/conversations/:id/attachments", { bodyLimit: MAX_ATTACHMENT_BYTES }, async (req) => {
      const conv = hub.store.getConversation((req.params as any).id);
      if (!conv) throw new HttpError(404, "conversation.notFound");
      if (!Buffer.isBuffer(req.body)) throw new HttpError(415, "attachment.notBytes");
      if (!req.body.length) throw new HttpError(400, "attachment.empty");
      const q = req.query as { name?: string; type?: string };
      return saveAttachment(join(cfg.dataDir, "workspaces"), conv, { name: q.name, mimeType: q.type, data: req.body });
    });
  });
  // A file uploaded for the next message and taken back before it was sent.
  api.delete("/api/conversations/:id/attachments", async (req) => {
    const conv = hub.store.getConversation((req.params as any).id);
    if (!conv) throw new HttpError(404, "conversation.notFound");
    const path = (req.query as { path?: unknown }).path;
    return { removed: discardAttachment(join(cfg.dataDir, "workspaces"), conv, path, (p) => hub.store.messagesMention(conv.id, JSON.stringify(p))) };
  });
  api.post("/api/conversations/:id/interrupt", async (req) => ({ interrupted: hub.runner.interrupt((req.params as any).id) }));
  api.post("/api/conversations/:id/voice/interrupt", async (req, reply) => {
    try {
      return hub.runner.interruptVoice((req.params as { id: string }).id, heardPrefixes((req.body as { heard?: unknown })?.heard), { thinking: (req.body as { thinking?: unknown })?.thinking === true });
    } catch {
      return reply.code(400).send({ error: "invalid voice interruption" });
    }
  });
  // The person opened the dialog or is typing: its brain gets ready ahead of the message (runner.warm), in the background.
  api.post("/api/conversations/:id/warm", async (req) => {
    void hub.runner.warm((req.params as any).id);
    return { ok: true };
  });
  // The buttons on an approval card in the chat: allow (once, or always: a rule from the card), or deny.
  api.post("/api/approvals/:id", async (req) => {
    const b = (req.body ?? {}) as { decision?: unknown; remember?: unknown; readWeb?: unknown };
    if (b.decision !== "approve" && b.decision !== "deny") throw new HttpError(400, "decision: approve | deny");
    const a = hub.approvals.resolve((req.params as { id: string }).id, b.decision, {
      via: opts.kind === "device" ? "device" : "web",
      remember: b.decision === "approve" && b.remember === true,
      readWeb: b.decision === "approve" && b.readWeb === true,
    });
    return { id: a.id, status: a.status };
  });

  // "Read any site in this task" after the iPhone app's own signed yes (Face ID), which carries only the decision.
  api.post("/api/approvals/:id/read-web", async (req) => {
    const a = hub.approvals.get((req.params as { id: string }).id);
    if (!a) throw new HttpError(404, "approval.notFound");
    if (!a.taskId || !a.ask?.readWeb) throw new HttpError(400, "approval.readWebNoTask");
    if (a.status !== "approved" && a.status !== "executed") throw new HttpError(409, "approval.readWebNotApproved");
    const task = setReadWeb({ store: hub.store, audit: hub.audit, bus: hub.bus }, a.taskId, true, opts.kind === "device" ? "device" : "web");
    if (!task) throw new HttpError(404, "task.notFound");
    return { id: task.id, readWeb: true };
  });

  // A separate user action requests a fresh decision in the agent's current context; it grants no access itself.
  api.post("/api/approvals/:id/network-retry", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const original = hub.approvals.get(id);
    if (!original) throw new HttpError(404, "approval.notFound");
    if (!hub.store.getConversation(original.conversationId) || (original.taskId && hub.store.getTask(original.taskId)?.status === "cancelled")) throw new HttpError(409, "network.retryUnavailable");
    const { approval, fresh } = hub.approvals.requestNetworkRetry(id);
    if (fresh) {
      try {
        await hub.runner.userMessage(approval.conversationId, tFor(requestLocale(req))("network.retryMessage", { host: approval.ask!.host!, port: approval.ask!.port ?? 443 }), { channel: opts.kind === "device" ? "app" : "web", byHub: true });
      } catch (e) { hub.approvals.networkRetryFailed(id); throw e; }
    }
    return reply.code(202).send({ requested: true });
  });

  // ----- team: every agent with its long-lived dialog (created on first listing), and the group chats -----
  api.get("/api/team", async () => hub.team.list());
  // The group chats; with ?all=1 the archived ones too (`archived: true`): the web's archive opens from there.
  api.get("/api/groups", async (req) => hub.team.listGroups({ all: (req.query as { all?: string }).all === "1" }));
  // The group's menu in the list (web, desktop): into the archive and back, or gone for good with its conversation.
  api.post("/api/groups/:id/archive", async (req) => {
    const archived = (req.body as { archived?: unknown } | undefined)?.archived !== false;
    return hub.archiveGroup((req.params as { id: string }).id, archived, "user");
  });
  // "Pin" / "Unpin" in the same menu: to the top of the Groups list, after the ones pinned before it.
  api.post("/api/groups/:id/pin", async (req) => {
    const pinned = (req.body as { pinned?: unknown } | undefined)?.pinned !== false;
    return hub.pinGroup((req.params as { id: string }).id, pinned, "user");
  });
  api.delete("/api/groups/:id", async (req) => {
    hub.deleteGroup((req.params as { id: string }).id, "user");
    return { ok: true };
  });

  // ----- setup chats: "New channel", "Add agent" (setup-chats.ts) -----
  api.post("/api/setup-chats", async (req) => {
    const purpose = (req.body as { purpose?: unknown } | undefined)?.purpose;
    if (purpose !== "feed" && purpose !== "agent") throw new HttpError(400, "setup.badPurpose");
    return hub.setupChats.start(purpose, requestLocale(req));
  });

  // ----- pages agents make (pages.ts): their cards in the chat; the pages themselves are at their links -----
  api.get("/api/pages", async () => hub.pages.list());
  api.get("/api/pages/:id", async (req) => {
    const p = hub.pages.get((req.params as { id: string }).id);
    if (!p) throw new HttpError(404, "pages.notFound");
    return p;
  });

  // ----- an agent's library (library.ts): every file, picture and page of its chats, for every device -----
  api.get("/api/library", async (req) => {
    const q = req.query as { agent?: unknown; kind?: unknown; q?: unknown; before?: unknown; limit?: unknown };
    const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
    return hub.library({
      agentId: str(q.agent),
      kind: str(q.kind) as LibraryKind | undefined,
      q: str(q.q)?.slice(0, 200),
      before: str(q.before),
      limit: str(q.limit) ? Number(q.limit) || undefined : undefined,
    });
  });

  // ----- channels (feeds.ts): news an agent of the team gathers on a schedule -----
  // The archived ones only with ?all=1 (clients from before the archive show every channel they get).
  api.get("/api/feeds", async (req) => {
    const all = hub.feeds.list();
    return (req.query as { all?: string }).all === "1" ? all : all.filter((f) => !f.archived);
  });
  api.post("/api/feeds", async (req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    return hub.feeds.create({ title: b.title, brief: b.brief, agentId: b.agentId, times: b.times, weekdays: b.weekdays, enabled: b.enabled });
  });
  const feed = (req: FastifyRequest) => {
    const f = hub.feeds.get((req.params as { id: string }).id);
    if (!f) throw new HttpError(404, "feed.notFound");
    return f;
  };
  api.get("/api/feeds/:id", async (req) => feed(req));
  api.patch("/api/feeds/:id", async (req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    return hub.feeds.update(feed(req).id, { title: b.title, brief: b.brief, agentId: b.agentId, times: b.times, weekdays: b.weekdays, enabled: b.enabled });
  });
  // The channel's menu in the list: into the archive and back, or gone for good with its posts, runs and settings chat.
  api.post("/api/feeds/:id/archive", async (req) => {
    const archived = (req.body as { archived?: unknown } | undefined)?.archived !== false;
    return hub.archiveFeed(feed(req).id, archived, "user");
  });
  // "Pin" / "Unpin" in the same menu: to the top of the Channels list, after the ones pinned before it.
  api.post("/api/feeds/:id/pin", async (req) => {
    const pinned = (req.body as { pinned?: unknown } | undefined)?.pinned !== false;
    return hub.pinFeed(feed(req).id, pinned, "user");
  });
  api.delete("/api/feeds/:id", async (req) => {
    hub.deleteFeed(feed(req).id, "user");
    return { ok: true };
  });
  api.get("/api/feeds/:id/posts", async (req) => {
    const q = req.query as { before?: string; limit?: string };
    return hub.feeds.posts(feed(req).id, { before: q.before, limit: q.limit ? Number(q.limit) : undefined });
  });
  api.post("/api/feeds/:id/read", async (req) => {
    hub.feeds.markRead(feed(req).id);
    return { ok: true };
  });
  api.post("/api/feeds/:id/run", async (req) => {
    const task = hub.feeds.run(feed(req).id);
    return { taskId: task.id };
  });

  // ----- goals (goals/): what agents work towards on their own, and how freely -----
  const goalAgent = (req: FastifyRequest) => {
    const a = hub.agents.get((req.params as { id: string }).id);
    if (!a) throw new HttpError(404, "agent.notFound");
    return a;
  };
  const goalOf = (req: FastifyRequest) => {
    const g = hub.goalStore.get((req.params as { id: string }).id);
    if (!g) throw new HttpError(404, "goals.notFound");
    return g;
  };
  // Each agent's own work in a line: the phone's team list and chat headers.
  api.get("/api/goals/brief", async () => hub.goals.brief());
  // The "Now" pane: autonomy, today's spend, what runs, the goals.
  api.get("/api/agents/:id/goals", async (req) => hub.goals.view(goalAgent(req).id));
  // The person's own switch in the pane: the person is the one who says yes here.
  api.put("/api/agents/:id/autonomy", async (req) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const a = goalAgent(req);
    hub.goals.setAutonomy(
      a.id,
      {
        ...(typeof b.mode === "string" ? { mode: b.mode as "off" | "goals" | "full" } : {}),
        ...(b.dailyUsd !== undefined ? { dailyUsd: Number(b.dailyUsd) } : {}),
        ...(b.parallel !== undefined ? { parallel: Number(b.parallel) } : {}),
      },
      "user",
    );
    return hub.goals.view(a.id);
  });
  // "+$N today" from the budget item or the pane.
  api.post("/api/agents/:id/autonomy/today", async (req) => {
    const a = goalAgent(req);
    hub.goals.addToday(a.id, Number((req.body as { usd?: unknown } | undefined)?.usd));
    return hub.goals.view(a.id);
  });
  // "Suggest goals": a look over its goals now.
  api.post("/api/agents/:id/goals/reflect", async (req) => ({ taskId: hub.goals.reflectNow(goalAgent(req).id).id }));
  api.get("/api/goals/:id", async (req) => {
    const g = goalOf(req);
    return { goal: g, events: hub.goalStore.events(g.id, 100) };
  });
  api.patch("/api/goals/:id", async (req) => hub.goals.personEdit(goalOf(req).id, (req.body ?? {}) as Record<string, unknown>));
  // Start / Not now / pause / resume / done / drop.
  api.post("/api/goals/:id/status", async (req) => {
    const b = (req.body ?? {}) as { action?: unknown; reason?: unknown };
    const r = hub.goals.setStatus(goalOf(req).id, String(b.action ?? ""), "person", typeof b.reason === "string" && b.reason.trim() ? b.reason.trim().slice(0, 600) : undefined);
    if (!r.ok) throw new HttpError(409, "goals.statusRefused", { reason: r.text });
    return hub.goalStore.get(goalOf(req).id);
  });
  // "Work on it now".
  api.post("/api/goals/:id/run", async (req) => ({ taskId: hub.goals.runNow(goalOf(req).id).id }));

  // ----- data streams (streams/store.ts): what agents, scripts, triggers and plugins write over time -----
  api.get("/api/streams", async () => hub.streams.list());
  const stream = (req: FastifyRequest) => {
    const s = hub.streams.get((req.params as { id: string }).id);
    if (!s) throw new HttpError(404, "stream.notFound");
    return s;
  };
  /** A refusal of the store is the caller's mistake (a set asked for points, a title too long), not the hub's. */
  const streamCall = <T>(fn: () => T): T => {
    try {
      return fn();
    } catch (e) {
      if (e instanceof StreamError) throw new HttpError(400, "stream.invalid");
      throw e;
    }
  };
  const num = (v: unknown): number | undefined => (typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : undefined);
  api.get("/api/streams/:id", async (req) => stream(req));
  api.get("/api/streams/:id/points", async (req) => {
    const q = req.query as { from?: string; to?: string; buckets?: string };
    const id = stream(req).id;
    return streamCall(() => hub.streams.points(id, { from: num(q.from), to: num(q.to), buckets: num(q.buckets) }));
  });
  api.get("/api/streams/:id/items", async (req) => {
    const id = stream(req).id;
    return streamCall(() => hub.streams.items(id, { limit: num((req.query as { limit?: string }).limit) }));
  });
  // The person's own title, unit and keeping: text they typed, so an outside mark on the stream goes.
  api.patch("/api/streams/:id", async (req) => {
    const b = (req.body ?? {}) as { title?: string; unit?: string; retentionDays?: number };
    const id = stream(req).id;
    return streamCall(() => hub.streams.save(id, { title: b.title, unit: b.unit, retentionDays: b.retentionDays }, { owner: "user", external: false }));
  });
  api.delete("/api/streams/:id", async (req) => {
    hub.streams.delete(stream(req).id);
    return { ok: true };
  });

  // ----- projects (the Projects tab; made and set up in the chat, project_* tools) -----
  /** Brain ids the hub has, for templates and drafts (claude-code, codex, …). */
  const hubBrainIds = () => [...new Set(hub.brains.list().map((b) => b.brainId))];
  /** Where a project task stands in its workflow, for the side column's dot (failed: it waits for the person). */
  const sessionStage = (t: Task): ProjectSession["stage"] => {
    const f = t.flow;
    if (!f || f.at >= f.stages.length) return undefined;
    const stage = f.stages[f.at];
    const jobs = stage.nodes.map((n) => f.jobs[n.id]?.status ?? "pending");
    const status: JobStatus = f.stopped || jobs.includes("failed") ? "failed" : jobs.includes("waiting") ? "waiting" : jobs.includes("running") ? "running" : "pending";
    return { title: stageLabel(stage), status };
  };
  // The gallery: the popular ways to run agent work, in the reader's language, with the hub's brains (and the
  // project's remote and run commands, given ?project=).
  api.get("/api/workflow-templates", async (req) => {
    const tr = tFor(requestLocale(req));
    const p = hub.projects.get(String((req.query as { project?: string }).project ?? ""));
    return workflowTemplates({ brains: hubBrainIds(), remote: p ? p.remote : true, run: p?.run ?? {} }).map((w) => {
      const name = tr(`workflow.template.${w.id}.name`);
      const description = tr(`workflow.template.${w.id}.description`);
      return { id: w.id, name, description, workflow: { ...w, name, description } };
    });
  });
  api.get("/api/projects", async () => hub.projects.list());
  // The side column: each active project's open tasks, latest first, with the brain each thinks with (its session's,
  // else its agent's first).
  api.get("/api/projects/sessions", async () => {
    const out: ProjectSession[] = [];
    for (const p of hub.projects.list()) {
      if (p.archivedAt) continue;
      for (const t of hub.store.projectTasks(p.id, ["queued", "running", "waiting_approval", "waiting_input", "paused", "interrupted", "failed"])) {
        const ref = hub.store.activeSession(t.conversationId, t.agentId)?.brainRef ?? hub.agents.get(t.agentId)?.brains?.[0];
        if (t.kind === "stage") continue;
        const stage = sessionStage(t);
        out.push({ id: t.id, projectId: p.id, title: t.title, status: t.status, ...(ref ? { brain: parseBrainRef(ref).brainId } : {}), ...(stage ? { stage } : {}) });
      }
    }
    return out.sort((a, b) => (hub.store.getTask(b.id)?.updatedAt ?? "").localeCompare(hub.store.getTask(a.id)?.updatedAt ?? ""));
  });
  api.get("/api/projects/:id", async (req) => {
    const p = hub.projects.get((req.params as any).id);
    if (!p) throw new HttpError(404, "projects.notFound");
    // A workflow's nodes that run as tasks of their own (kind "stage") live inside their task's flow, not in the list.
    return { project: p, tasks: hub.store.projectTasks(p.id).filter((t) => t.kind !== "stage") };
  });
  const mustProject = (req: FastifyRequest) => {
    const p = hub.projects.get((req.params as { id: string }).id);
    if (!p) throw new HttpError(404, "projects.notFound");
    return p;
  };
  // The Info panel: what the person set, what the repository says of itself, and the tasks in four numbers.
  api.get("/api/projects/:id/info", async (req) => {
    const p = mustProject(req);
    const detectedOf = async (v: Project) => {
      const info = await hub.projects.detect(v).catch(() => undefined);
      return info ? { ...(info.version ? { version: info.version } : {}), ...(info.repoUrl ? { repoUrl: info.repoUrl } : {}), ...(info.forge ? { forge: info.forge } : {}), ...(info.stack.length ? { stack: info.stack } : {}), ...(info.lastCommit ? { lastCommit: info.lastCommit } : {}) } : {};
    };
    const detected = await detectedOf(p);
    // A project of many repositories: each one as its repository says, and the loose files at its folder.
    const many = p.repos?.length
      ? {
          repos: await Promise.all(p.repos.map(async (r) => ({ path: r.path, detected: await detectedOf(hub.projects.repoView(p, r)) }))),
          loose: (await hub.projects.scan(p).catch(() => undefined))?.loose ?? [],
        }
      : {};
    const tasks = hub.store.projectTasks(p.id).filter((t) => t.kind !== "stage");
    const n = (want: TaskStatus[]) => tasks.filter((t) => want.includes(t.status)).length;
    return { project: p, detected, ...many, stats: { working: n(["queued", "running"]), needsYou: n(["waiting_input", "waiting_approval", "paused", "interrupted"]), done: n(["done"]), failed: n(["failed"]) } };
  });
  // How its work went over the last ?days= (default 30): its finished tasks in numbers and by who ran what (projects/stats.ts).
  api.get("/api/projects/:id/stats", async (req) => projectStats(hub, mustProject(req).id, { days: statsDays((req.query as { days?: string }).days) }));
  // Which of the project's open tasks change the same files (projects/overlap.ts): by file, by task, and who ships first.
  api.get("/api/projects/:id/overlap", async (req) => {
    const p = mustProject(req);
    const o = hub.projects.overlap;
    await o.refresh(p.id);
    const files = o.overlaps(p.id);
    const ids = [...new Set(files.flatMap((f) => f.tasks))];
    return { files, tasks: Object.fromEntries(ids.map((id) => [id, o.overlapFor(id)])), shipOrder: o.shipOrder(p.id) };
  });
  // What the project's folder holds now (repositories, loose files): nothing changes until the person says so.
  api.post("/api/projects/:id/rescan", async (req) => hub.projects.scan(mustProject(req)));
  // The person's own order of the repositories; `switch`: a project of one repository becomes one of all its folder holds.
  api.post("/api/projects/:id/repos", async (req) => {
    const b = (req.body ?? {}) as { order?: unknown; switch?: unknown };
    if (!Array.isArray(b.order)) throw new HttpError(400, "projects.reposOrder");
    return hub.projects.setRepos(mustProject(req).id, b.order.map(String), { switch: b.switch === true });
  });
  // The person's own changes to a project (the Info panel, the sheet): a setup list they set themselves runs without a card.
  api.patch("/api/projects/:id", async (req) => {
    const p = mustProject(req);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const fields = ["name", "setup", "run", "instructions", "lead", "agents", "maxParallel", "description", "meta"] as const;
    const patch = Object.fromEntries(fields.filter((k) => k in b).map((k) => [k, b[k]]));
    if (Array.isArray(b.repos)) await hub.projects.setRepos(p.id, b.repos.map(String));
    let now = Object.keys(patch).length ? hub.projects.update(p.id, patch) : hub.projects.get(p.id)!;
    if ("setup" in patch && now.setup.length) now = hub.projects.approveSetup(now.id);
    return now;
  });
  // Workflows: the builder saves them whole; the same is done in the chat with project_workflow_save.
  api.post("/api/projects/:id/workflows/validate", async (req) => {
    const p = mustProject(req);
    return { problems: validateWorkflow(cleanWorkflow(req.body), { remote: p.remote, allRemote: allRemote(p), machine: p.machine }) };
  });
  api.post("/api/projects/:id/workflows/draft", async (req) => {
    const p = mustProject(req);
    const b = (req.body ?? {}) as { text?: unknown; workflow?: unknown };
    const text = typeof b.text === "string" ? b.text.trim() : "";
    if (!text) throw new HttpError(400, "projects.bad", { field: "text" });
    return draftWorkflow(hub.workflowModel, p, text, { brains: hubBrainIds(), agents: hub.agents.list().map((a) => ({ id: a.id, name: a.name })) }, b.workflow);
  });
  api.post("/api/projects/:id/workflows", async (req) => {
    const p = mustProject(req);
    const body = { ...((req.body ?? {}) as Record<string, unknown>) };
    delete body.id;
    return hub.projects.saveWorkflow(p.id, body);
  });
  api.put("/api/projects/:id/workflows/:wid", async (req) => hub.projects.saveWorkflow(mustProject(req).id, req.body, { id: (req.params as { wid: string }).wid }));
  api.delete("/api/projects/:id/workflows/:wid", async (req) => hub.projects.deleteWorkflow(mustProject(req).id, (req.params as { wid: string }).wid));
  // The triggers that start this project's tasks, for its page: when each runs, in the reader's language.
  api.get("/api/projects/:id/triggers", async (req) => {
    const p = mustProject(req);
    const e = hub.triggers.engine;
    if (!e) return [];
    const locale = requestLocale(req);
    return e
      .list()
      .filter((t) => t.project?.id === p.id)
      .map((t) => ({ id: t.id, name: t.name, kind: t.kind, when: triggerView(e, t, locale).whenText, enabled: t.enabled, ...(t.project?.workflow ? { workflow: t.project.workflow } : {}) }));
  });
  // A task from the project's page: the person's goal, through the workflow they picked (else the default).
  api.post("/api/projects/:id/tasks", async (req) => {
    const p = mustProject(req);
    if (p.archivedAt) throw new HttpError(409, "projects.archived", { name: p.name });
    const b = (req.body ?? {}) as { goal?: unknown; title?: unknown; workflow?: unknown; agent?: unknown; criteria?: unknown; budgetUsd?: unknown };
    const goal = typeof b.goal === "string" ? b.goal.trim() : "";
    if (!goal) throw new HttpError(400, "task.goalRequired");
    const flow = hub.runner.flows.runFor(p, typeof b.workflow === "string" ? b.workflow : undefined);
    if ("error" in flow) throw new HttpError(404, "workflow.notFound");
    const code = flow.stages.flatMap((s) => s.nodes).find((n) => n.kind === "code");
    // What done means (lines of text): the coder shows each, the hub checks before delivery.
    const criteria = code ? cleanCriteria(b.criteria) : [];
    if (criteria.length) flow.criteria = criteria;
    // A cap of its own, in dollars (else the project's budget).
    if (typeof b.budgetUsd === "number" && Number.isFinite(b.budgetUsd) && b.budgetUsd > 0) flow.budget = { usd: b.budgetUsd };
    const named = typeof b.agent === "string" && hub.agents.get(b.agent) ? b.agent : undefined;
    const agentId = named ?? (code?.agent && hub.agents.get(code.agent) ? code.agent : hub.settings.get().defaultAgent);
    const title = typeof b.title === "string" && b.title.trim() ? b.title.trim() : goal;
    return hub.runner.createTask({ agentId, goal, title: title.slice(0, 60), background: false, createdBy: "user", projectId: p.id, flow, ...(code?.thinking ? { thinking: code.thinking } : {}) });
  });
  // The person's own sheet: a folder picker on a computer, what adding a folder would do, then adding it. The same is
  // done in the chat with project_create (a card); a folder outside a paired computer's allowed ones goes in only
  // with `allow`, which only this sheet's button sends.
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  api.get("/api/projects/folders", async (req) => {
    const q = req.query as { machine?: string; path?: string };
    return hub.projects.folders({ machine: str(q.machine), path: str(q.path) });
  });
  api.get("/api/projects/check", async (req) => {
    const q = req.query as { machine?: string; path?: string };
    return hub.projects.check({ machine: str(q.machine), path: str(q.path) ?? "" }, requestLocale(req));
  });
  api.post("/api/projects", async (req) => {
    const b = (req.body ?? {}) as { machine?: unknown; path?: unknown; name?: unknown; init?: unknown; allow?: unknown; repos?: unknown };
    const name = str(b.name)?.trim();
    return hub.projects.create({ machine: str(b.machine), path: str(b.path) ?? "", ...(name ? { name } : {}), init: b.init === true, allow: b.allow === true, ...(Array.isArray(b.repos) ? { repos: b.repos.map(String) } : {}) });
  });
  const projectId = (req: FastifyRequest) => (req.params as { id: string }).id;
  api.get("/api/projects/:id/archive-summary", async (req) => hub.projects.archiveSummary(projectId(req)));
  api.post("/api/projects/:id/archive", async (req) => hub.projects.archive(projectId(req), { removeFiles: (req.body as { removeFiles?: unknown } | undefined)?.removeFiles === true }));
  api.post("/api/projects/:id/restore", async (req) => hub.projects.restore(projectId(req)));
  api.delete("/api/projects/:id", async (req) => {
    await hub.projects.delete(projectId(req), { forgetFolder: (req.query as { forgetFolder?: string }).forgetFolder === "1" });
    return { ok: true };
  });
  // The person takes back a repository a paired computer let projects use.
  api.delete("/api/machines/:id/project-repos", async (req) => {
    const path = str((req.query as { path?: string }).path);
    if (!path) throw new HttpError(400, "projects.bad", { field: "path" });
    await hub.machines.setProjectRepo((req.params as { id: string }).id, path, false);
    return { ok: true };
  });
  // ----- tasks -----
  api.get("/api/tasks", async (req) => {
    const q = req.query as { status?: string; limit?: string };
    const limit = Math.min(Number(q.limit ?? 200), 1000);
    // The list the Tasks page and the side column are made of: every open task, then the latest ended ones (store.taskList).
    if (!q.status) return hub.store.taskList(limit);
    return hub.store.listTasks({ status: q.status.split(",") as TaskStatus[], limit }).filter((t) => t.kind !== "stage");
  });
  api.post("/api/tasks", async (req) => {
    const b = (req.body ?? {}) as { goal?: string; title?: string; agentId?: string; background?: boolean };
    const goal = String(b.goal ?? "").trim();
    if (!goal) throw new HttpError(400, "task.goalRequired");
    const agentId = b.agentId && hub.agents.get(b.agentId) ? b.agentId : hub.settings.get().defaultAgent;
    return hub.runner.createTask({ agentId, goal, title: String(b.title || goal.slice(0, 60)), background: b.background ?? false, createdBy: "user" });
  });
  api.get("/api/tasks/:id", async (req) => {
    const t = hub.store.getTask((req.params as any).id);
    if (!t) throw new HttpError(404, "task.notFound");
    return t;
  });
  // The person moves a project task along its workflow: rework, retry, skip, approve, finish.
  api.post("/api/tasks/:id/flow", async (req) => {
    const b = (req.body ?? {}) as { action?: unknown; node?: unknown; note?: unknown; scratch?: unknown };
    const action = FLOW_ACTIONS.find((a) => a === b.action);
    if (!action) throw new HttpError(400, "projects.bad", { field: "action" });
    return hub.runner.flows.act((req.params as { id: string }).id, action, { ...(typeof b.node === "string" ? { node: b.node } : {}), ...(typeof b.note === "string" ? { note: b.note } : {}), ...(b.scratch === true ? { scratch: true } : {}) });
  });
  // A project task's budget (projects/budget.ts): what it spent of it; and the person's word when it stopped there:
  // "extend" (it goes on with `usd` more, default the budget's own size) or "stop" (it stays stopped).
  api.get("/api/tasks/:id/budget", async (req) => {
    const task = hub.store.getTask((req.params as { id: string }).id);
    if (!task) throw new HttpError(404, "task.notFound");
    return hub.runner.budget.state(task) ?? {};
  });
  api.post("/api/tasks/:id/budget", async (req) => {
    const b = (req.body ?? {}) as { action?: unknown; usd?: unknown };
    const id = (req.params as { id: string }).id;
    if (b.action === "stop") return hub.runner.budget.stop(id);
    if (b.action !== "extend") throw new HttpError(400, "projects.bad", { field: "action" });
    if (b.usd !== undefined && !(typeof b.usd === "number" && Number.isFinite(b.usd) && b.usd > 0)) throw new HttpError(400, "projects.bad", { field: "usd" });
    return hub.runner.budget.extend(id, typeof b.usd === "number" ? b.usd : undefined);
  });
  // The person's word on a choice a task's coder left to them and went on (workflow decisions): `answer` (their own
  // words or an option), or none for "as assumed"; `:decision` "all" confirms every open one.
  api.post("/api/tasks/:id/decisions/:decision", async (req) => {
    const { id, decision } = req.params as { id: string; decision: string };
    const b = (req.body ?? {}) as { answer?: unknown };
    return hub.runner.flows.answer(id, decision, typeof b.answer === "string" ? b.answer : undefined);
  });
  // ----- reviews: the page the person checks at a gate or at a task's end -----
  api.get("/api/tasks/:id/reviews", async (req) => {
    const id = (req.params as { id: string }).id;
    if (!hub.store.getTask(id)) throw new HttpError(404, "task.notFound");
    // A page left open that its gate no longer waits on is put right before it is shown (workflow.ts tidyReviews).
    hub.runner.flows.healReviews(id);
    return hub.reviews.forTask(id);
  });
  const reviewOf = (id: string) => {
    const r = hub.reviews.get(id);
    if (!r) throw new HttpError(404, "review.notFound");
    if (r.status !== "open") return r;
    hub.runner.flows.healReviews(r.taskId);
    return hub.reviews.get(id) ?? r;
  };
  api.get("/api/reviews/:id", async (req) => reviewOf((req.params as { id: string }).id));
  // A tick or a comment on one item (null clears it): every device sees it (review.updated).
  api.patch("/api/reviews/:id/items/:itemId", async (req) => {
    const { id, itemId } = req.params as { id: string; itemId: string };
    const b = (req.body ?? {}) as { ok?: unknown; comment?: unknown };
    const m: { ok?: boolean | null; comment?: string | null } = {};
    if (b.ok === null || typeof b.ok === "boolean") m.ok = b.ok;
    if (b.comment === null || typeof b.comment === "string") m.comment = b.comment;
    reviewOf(id);
    return hub.reviews.mark(id, itemId, m);
  });
  const noteOf = (body: unknown) => {
    const n = (body as { note?: unknown } | undefined)?.note;
    return typeof n === "string" && n.trim() ? { note: n } : {};
  };
  api.post("/api/reviews/:id/accept", async (req) => {
    const id = (req.params as { id: string }).id;
    reviewOf(id);
    return hub.runner.flows.answerReview(id, "accept", { by: "user", ...noteOf(req.body) });
  });
  api.post("/api/reviews/:id/send-back", async (req) => {
    const id = (req.params as { id: string }).id;
    const r = reviewOf(id);
    const note = noteOf(req.body);
    // What goes back is read from the stored marks, not from what the page sent.
    if (r.status === "open" && !canSendBack(r, note.note)) throw new HttpError(409, "review.nothingToSendBack");
    return hub.runner.flows.answerReview(id, "send_back", { by: "user", ...note });
  });
  api.get("/api/reviews/:id/evidence/:itemId/:n", async (req) => {
    const { id, itemId, n } = req.params as { id: string; itemId: string; n: string };
    return evidenceContent(hub, reviewOf(id), itemId, Number(n));
  });
  // "Delete" in a task's menu: a task that is over goes for good with its thread (Runner.deleteTask says what else).
  api.delete("/api/tasks/:id", async (req) => {
    await hub.runner.deleteTask((req.params as { id: string }).id, "user");
    return { ok: true };
  });
  // The same for many at once (the "Earlier" row): each on its own; the ones that stay come back with the reason.
  api.post("/api/tasks/delete", async (req) => {
    const ids = (req.body as { ids?: unknown } | undefined)?.ids;
    if (!Array.isArray(ids) || ids.length > 500 || ids.some((x) => typeof x !== "string")) throw new HttpError(400, "task.deleteList");
    return hub.runner.deleteTasks(ids as string[], "user", requestLocale(req));
  });
  // "Read any site" on the task's line: the person turns it on or off (read-web.ts).
  api.post("/api/tasks/:id/read-web", async (req) => {
    const b = (req.body ?? {}) as { on?: unknown };
    if (typeof b.on !== "boolean") throw new HttpError(400, "on: boolean");
    const task = setReadWeb({ store: hub.store, audit: hub.audit, bus: hub.bus }, (req.params as { id: string }).id, b.on, "api");
    if (!task) throw new HttpError(404, "task.notFound");
    return { id: task.id, readWeb: !!task.readWeb };
  });
  api.post("/api/tasks/:id/cancel", async (req) => hub.runner.cancelTask((req.params as any).id) ?? { error: "not found" });
  api.post("/api/tasks/:id/retry", async (req) => hub.runner.retryTask((req.params as any).id) ?? { error: "not found" });

  // ----- agents -----
  // The team and the archive: archived agents carry `archived` (their dialog still opens, to bring them back).
  api.get("/api/agents", async (req) => {
    const locale = requestLocale(req);
    return hub.agents.all().map((a) => ({ ...localizedAgent(a, locale), ...(hub.agents.isArchived(a.id) ? { archived: true } : {}) }));
  });
  // An agent's dialog with the person, by the agent: an archived agent is off the team listing, and its dialog may be
  // older than what the conversations list holds. Looking makes no dialog.
  api.get("/api/agents/:id/dialog", async (req) => {
    const id = (req.params as { id: string }).id;
    if (!hub.agents.get(id)) throw new HttpError(404, "agent.notFound");
    const c = hub.store.agentDialog(id);
    if (!c) throw new HttpError(404, "conversation.notFound");
    return c;
  });
  api.put("/api/agents/:id", async (req) => {
    const id = (req.params as any).id as string;
    const b = (req.body ?? {}) as Partial<AgentDef> & { markdown?: string };
    // The editor showed the name and description in the reader's language: edits to a translated
    // agent go into that translation, so the other languages keep theirs.
    const base = hub.agents.get(id) ?? agentFromMarkdown(id, "", "user");
    // Code mode as the form sends it: "off" (or anything else) clears it; the kept tools are name globs.
    if ("codeMode" in b) b.codeMode = b.codeMode === "beside" || b.codeMode === "first" ? b.codeMode : undefined;
    if ("codeKeep" in b) b.codeKeep = Array.isArray(b.codeKeep) ? [...new Set(b.codeKeep.map(String).filter((g) => /^[a-zA-Z0-9_*-]{1,64}$/.test(g)))] : undefined;
    // The model from before thinking presets: null or a blank one takes it away.
    if ("model" in b) b.model = typeof b.model === "string" && b.model.trim() ? b.model.trim() : undefined;
    // Starters as the form sends them, in the reader's language like the name: all of them fit, or nothing is saved ([] or null: none).
    if ("starters" in b) {
      const starters = exactStarters(b.starters);
      if (!starters) throw new HttpError(400, "agent.badStarters", { max: STARTERS_MAX, length: STARTER_MAX_LENGTH });
      b.starters = starters;
    }
    const agent: AgentDef = b.markdown ? agentFromMarkdown(id, b.markdown, "user") : { ...patchAgent(base, b, requestLocale(req)), id, source: "user" };
    return hub.saveAgent(agent, "user");
  });
  // The agent's two lists of folders (agent-folders.ts: read, or read and write), kept by the person in the agent's
  // own card or form. Their own act, so no approval card; what no agent opens stays closed here too.
  api.post("/api/agents/:id/folders", async (req) => {
    const id = (req.params as { id: string }).id;
    if (!hub.agents.get(id)) throw new HttpError(404, "agent.notFound");
    const b = (req.body ?? {}) as Record<string, unknown>;
    // Named after the folder itself unless the person named it.
    const name = typeof b.name === "string" && b.name.trim() ? b.name : String(b.path ?? "").trim().replace(/[\\/]+$/, "").split(/[\\/]/).pop();
    const folder = folderFor({ ...b, name }, { dataDir: hub.config.dataDir, here: () => hub.here(), resolveComputer: (c) => hub.resolveComputer(c), computers: () => hub.computers() });
    if ("error" in folder) throw new HttpError(400, `agents.folder.${folder.code}`, folder.params);
    return { folders: hub.addAgentFolder(id, folder, "user", "the agent's own lists").folders ?? [] };
  });
  api.post("/api/agents/:id/folders/remove", async (req) => {
    const id = (req.params as { id: string }).id;
    if (!hub.agents.get(id)) throw new HttpError(404, "agent.notFound");
    const name = String((req.body as { name?: unknown } | undefined)?.name ?? "");
    if (!hub.removeAgentFolder(id, name, "user").length) throw new HttpError(404, "agents.folder.none", { name });
    return { folders: hub.agents.get(id)?.folders ?? [] };
  });
  // The agent's menu in the list (web, desktop, phone). The default agent leaves only with a successor in its place.
  api.delete("/api/agents/:id", async (req) => {
    const successor = (req.query as { successor?: string }).successor;
    return { ok: true, ...hub.deleteAgent((req.params as any).id as string, { successor: successor || undefined }, "user") };
  });
  api.post("/api/agents/:id/archive", async (req) => {
    const b = (req.body ?? {}) as { archived?: unknown; successor?: unknown };
    const successor = typeof b.successor === "string" && b.successor ? b.successor : undefined;
    return { ok: true, ...hub.archiveAgent((req.params as any).id as string, b.archived !== false, { successor }, "user") };
  });
  api.post("/api/agents/:id/pin", async (req) => {
    hub.pinAgent((req.params as any).id as string, (req.body as { pinned?: unknown } | undefined)?.pinned !== false, "user");
    return { ok: true };
  });
  // The favorites: what the person keeps at the top of the side column, chats and everything else they open often.
  api.get("/api/favorites", async () => hub.listFavorites());
  // Adds one, or changes its picture ({ icon, color }; icon null: its own again) or its place ({ at }, 0 first).
  api.post("/api/favorites", async (req) => {
    const b = (req.body ?? {}) as { kind?: unknown; ref?: unknown; icon?: unknown; color?: unknown; at?: unknown };
    if (!isFavoriteKind(b.kind) || typeof b.ref !== "string") throw new HttpError(400, "favorite.notFound");
    return hub.setFavorite(
      {
        kind: b.kind,
        ref: b.ref,
        ...(b.icon === null ? { icon: null } : typeof b.icon === "string" ? { icon: b.icon } : {}),
        ...(b.color === null ? { color: null } : typeof b.color === "string" ? { color: b.color as AvatarColor } : {}),
        ...(typeof b.at === "number" ? { at: b.at } : {}),
      },
      "user",
    );
  });
  api.post("/api/favorites/remove", async (req) => {
    const b = (req.body ?? {}) as { kind?: unknown; ref?: unknown };
    return hub.removeFavorite({ kind: String(b.kind ?? ""), ref: String(b.ref ?? "") }, "user");
  });
  // How the agent thinks for each kind of work: the header picker, the chat card and the phone.
  api.get("/api/agents/:id/thinking", async (req) => {
    const a = hub.agents.get((req.params as any).id);
    if (!a) throw new HttpError(404, "agent.notFound");
    return hub.thinkingView(a);
  });
  api.put("/api/agents/:id/thinking/:kind", async (req) => {
    const { id, kind } = req.params as { id: string; kind: string };
    const a = hub.agents.get(id);
    if (!a) throw new HttpError(404, "agent.notFound");
    if (!isWorkKind(kind)) throw new HttpError(400, "thinking.badKind");
    const b = (req.body ?? {}) as ThinkingPatch;
    const now = (await hub.thinkingView(a)).kinds.find((k) => k.kind === kind)?.brain;
    const saved = hub.saveAgent({ ...applyThinking(a, kind, b, now), source: "user" }, "user");
    return hub.thinkingView(saved);
  });

  // ----- new agents put together in the chat (the card) -----
  api.get("/api/agent-drafts/:id", async (req) => {
    const d = hub.agentDrafts.get((req.params as any).id);
    if (!d) throw new HttpError(404, "agentDraft.notFound");
    return d;
  });
  // In the card the user picks the look and the proactivity; everything else they say in words.
  api.patch("/api/agent-drafts/:id", async (req) => {
    const patch = draftPatch((req.body ?? {}) as Record<string, unknown>, ["avatar", "initiative"]);
    return hub.agentDrafts.update((req.params as any).id, patch);
  });
  api.post("/api/agent-drafts/:id/create", async (req) => {
    const agent = hub.createAgentFromDraft((req.params as any).id, "user");
    const draft = hub.agentDrafts.get((req.params as any).id)!;
    hub.runner.noteAndContinue(
      draft.conversationId,
      `[System] The user pressed Create in the card: agent “${agent.name}” (id ${agent.id}) is on the team now, with its own dialog in the sidebar. ` +
        "Say so in one short sentence; do not call hub_agent_draft for it again.",
    );
    return { draft, agent: localizedAgent(agent, requestLocale(req)) };
  });

  // ----- brains -----
  api.get("/api/brains", async (req) => {
    const fresh = (req.query as any).probe === "1";
    const listed = hub.brains.list();
    const refs = new Map<string, { ref: string; label: string; host?: string; login?: boolean }>();
    for (const b of listed) refs.set(b.ref, { ref: b.ref, label: b.label, host: b.host, login: b.login });
    for (const a of hub.agents.list()) for (const r of a.brains) {
      // "api:*" stands for the providers listed above, not for a brain of its own.
      if (r.includes(":*")) continue;
      const key = formatBrainRef(parseBrainRef(r));
      if (!refs.has(key)) refs.set(key, { ref: key, label: key });
    }
    const limits = new Map((hub.db.prepare("select brain_ref, until, detail from brain_limits").all() as any[]).map((r) => [r.brain_ref, r]));
    // Where a brain runs, by name: the plugin's title in the reader's language, the computer's name.
    const locale = requestLocale(req);
    const hostName = (host?: string): string | undefined => {
      if (host?.startsWith("machine:")) return hub.machines.name(host.slice(8));
      const plugin = host?.startsWith("plugin:") ? hub.plugins.get(host.slice(7)) : undefined;
      return plugin?.layout ? localizePluginValue(plugin.layout, plugin.layout.manifest.name, locale) : undefined;
    };
    return Promise.all(
      [...refs.values()].map(async (b) => {
        const connected = hub.brains.has(b.ref);
        const probe = connected ? await hub.brains.probe(b.ref, fresh ? 0 : 5 * 60_000) : undefined;
        const lim = limits.get(b.ref);
        return { ...b, hostName: hostName(b.host), connected, probe, limitedUntil: lim && Date.parse(lim.until) > Date.now() ? lim.until : undefined, limitDetail: lim?.detail };
      }),
    );
  });
  api.post("/api/brains/probe", async (req) => {
    const ref = String((req.body as any)?.ref ?? "");
    hub.brains.invalidate(ref);
    return hub.brains.probe(ref, 0);
  });
  // The CLIs' own connections (brain-connections.ts): what the person connected in Claude Code or Codex itself.
  api.get("/api/brains/connections", async (req) => {
    const q = req.query as { ref?: string; refresh?: string };
    return hub.brainConnections.list(String(q.ref ?? ""), { refresh: q.refresh === "1" });
  });
  api.put("/api/brains/connections", async (req) => {
    const b = (req.body ?? {}) as { ref?: unknown; name?: unknown; enabled?: unknown };
    if (typeof b.ref !== "string" || typeof b.name !== "string" || typeof b.enabled !== "boolean") throw new HttpError(400, "brainConnections.badInput");
    return hub.brainConnections.set(b.ref, b.name, b.enabled, "user");
  });
  api.delete("/api/brains/limits/:ref", async (req) => {
    hub.db.prepare("delete from brain_limits where brain_ref = ?").run(decodeURIComponent((req.params as any).ref));
    hub.bus.emit("brains.updated", {});
    return { ok: true };
  });

  // ----- signing CLI brains in from the chat: the sign-in card -----
  const loginRef = (req: FastifyRequest) => {
    const ref = String((req.query as any)?.ref ?? (req.body as any)?.ref ?? "");
    if (!/^[\w.:@-]{1,200}$/.test(ref)) throw new HttpError(400, "brain.refNotConnected", { ref: ref.slice(0, 80) });
    return ref;
  };
  api.get("/api/brains/login", async (req) => hub.brainLogins.view(loginRef(req)));
  api.post("/api/brains/login", async (req) => {
    const ref = loginRef(req);
    await hub.brainLogins.start(ref, { actor: "user" });
    return hub.brainLogins.view(ref);
  });
  api.post("/api/brains/login/code", async (req) => {
    const ref = loginRef(req);
    await hub.brainLogins.submitCode(ref, String((req.body as any)?.code ?? ""));
    return hub.brainLogins.view(ref);
  });
  api.post("/api/brains/login/cancel", async (req) => {
    const ref = loginRef(req);
    await hub.brainLogins.cancel(ref, "user");
    return hub.brainLogins.view(ref);
  });

  // ----- first-run setup: the setup card in the chat -----
  const setupAgent = (req: FastifyRequest) => {
    const id = String((req.query as any)?.agent ?? (req.body as any)?.agent ?? "");
    return hub.agents.get(id) ? id : undefined;
  };
  api.get("/api/setup", async (req) => hub.setup.state(setupAgent(req)));
  api.post("/api/setup/refresh", async (req) => {
    await hub.refreshBrains();
    return hub.setup.state(setupAgent(req));
  });
  // The person opened the assistant's empty dialog on a new hub: it speaks first (once per hub).
  api.post("/api/setup/intro", async () => {
    await hub.setup.startIntro();
    return hub.setup.state();
  });

  // ----- plugins -----
  const pluginView = (r: ReturnType<typeof hub.plugins.list>[number], locale: Locale) => ({
    id: r.id,
    name: localizePluginValue(r.layout, r.layout?.manifest.name ?? r.id, locale),
    version: r.layout?.manifest.version,
    description: localizePluginValue(r.layout, r.layout?.manifest.description, locale),
    source: r.source,
    enabled: r.enabled,
    status: r.status,
    lastError: r.lastError,
    formats: r.layout?.formats ?? [],
    permissions: r.granted,
    contributes: localizePluginValue(r.layout, r.layout?.manifest.contributes, locale),
    settings: r.settings,
    hasUi: !!r.layout?.uiEntry,
    hasServer: !!r.layout?.serverEntry,
    commitHash: r.commitHash,
  });
  api.get("/api/plugins", async (req) => hub.plugins.list().map((r) => pluginView(r, requestLocale(req))));
  api.get("/api/plugins/:id/logs", async (req) => hub.plugins.get((req.params as any).id)?.logs ?? []);
  api.post("/api/plugins/install", async (req) => hub.plugins.prepareInstall(String((req.body as any)?.source ?? ""), requestLocale(req)));
  api.post("/api/plugins/install/confirm", async (req) => pluginView(await hub.plugins.confirmInstall(String((req.body as any)?.stagingId ?? "")), requestLocale(req)));
  api.post("/api/plugins/:id/enabled", async (req) => {
    await hub.plugins.setEnabled((req.params as any).id, !!(req.body as any)?.enabled);
    return pluginView(hub.plugins.get((req.params as any).id)!, requestLocale(req));
  });
  api.put("/api/plugins/:id/settings", async (req) => {
    hub.plugins.setSettings((req.params as any).id, (req.body ?? {}) as Record<string, unknown>);
    return { ok: true };
  });
  api.post("/api/plugins/:id/restart", async (req) => {
    await hub.plugins.restart((req.params as any).id);
    return pluginView(hub.plugins.get((req.params as any).id)!, requestLocale(req));
  });
  api.delete("/api/plugins/:id", async (req) => {
    await hub.plugins.uninstall((req.params as any).id);
    return { ok: true };
  });
  /** A plugin's (or the trigger engine's) answer to the UI's call at `path`, with only the headers a page may get. */
  const pluginCall = async (req: FastifyRequest, reply: FastifyReply, id: string, path: string) => {
    const r = await pluginHttp(hub, id, {
      method: req.method,
      path,
      query: req.query as Record<string, string>,
      headers: { "content-type": String(req.headers["content-type"] ?? "") },
      body: req.body ?? null,
      public: false,
      locale: requestLocale(req),
    });
    reply.code(r.status ?? 200);
    for (const [k, v] of Object.entries(r.headers ?? {})) if (/^(content-type|cache-control|content-disposition)$/i.test(k)) reply.header(k, v);
    return reply.send(r.body ?? "");
  };
  // The Triggers card's old address keeps answering (the iOS app, the plugin's page): plugin-http.ts sends it to core.
  api.all("/api/plugins/:id/http/*", async (req, reply) => pluginCall(req, reply, (req.params as any).id as string, "/" + ((req.params as any)["*"] as string)));
  // Triggers are part of the hub: their API (signals/http.ts) at /api/triggers, which is the engine's /triggers.
  api.all("/api/triggers", async (req, reply) => pluginCall(req, reply, TRIGGERS_ID, "/triggers"));
  api.all("/api/triggers/*", async (req, reply) => pluginCall(req, reply, TRIGGERS_ID, "/triggers/" + ((req.params as any)["*"] as string)));
  api.post("/api/plugins/:id/message", async (req) => {
    hub.plugins.uiMessage((req.params as any).id, req.body);
    return { ok: true };
  });

  // ----- tools, skills, commands, channels -----
  api.get("/api/tools", async () => hub.tools.list().map((t) => ({ name: t.name, description: t.description, effect: t.effect, owner: t.owner, source: !!t.source })));
  // `agents`: who has it; empty: the whole team. `script`: a taught skill has a script, so a trigger can run it with
  // no model (the trigger form's switch asks).
  api.get("/api/skills", async () => {
    const held = hub.skills.holders?.all() ?? new Map<string, string[]>();
    return hub.skills.list().map((s) => ({ ...s, agents: held.get(s.name) ?? [], script: s.taught && readSkillScript(s) !== undefined, ...hub.habits.facts(s) }));
  });
  // Who has a skill, set by the person on an agent's page (the chat has hub_skill_assign): the whole new list, [] = the whole team.
  api.put("/api/skills/:name/agents", async (req) => {
    const name = (req.params as { name: string }).name;
    if (!hub.skills.get(name)) throw new HttpError(404, "skills.notFound");
    const asked = (req.body as { agents?: unknown } | undefined)?.agents;
    if (!Array.isArray(asked) || asked.some((a) => typeof a !== "string")) throw new HttpError(400, "skills.badAgents");
    const agents = [...new Set((asked as string[]).map((a) => a.trim().toLowerCase()).filter(Boolean))];
    if (agents.some((id) => !hub.agents.get(id))) throw new HttpError(400, "agent.notFound");
    hub.assignSkill(name, agents, "user");
    return { name, agents };
  });
  // The hub's own commands first, then the skills' (one named like a hub command is the hub's).
  api.get("/api/commands", async (req) => {
    const own = hub.commands.list(requestLocale(req));
    const names = new Set(own.map((c) => c.name));
    return [...own, ...hub.skills.listCommands().filter((c) => !names.has(c.name)).map((c) => ({ name: c.name, description: c.description, source: c.source }))];
  });
  api.get("/api/channels", async () => Promise.all(hub.channels.list().map(async (c) => ({ ...c, ...(await hub.channels.status(c.id)) }))));

  // ----- what each conversation and task spent (spend.ts): Settings → Spend; the chat has hub_usage_report -----
  api.get("/api/spend", async (req) => {
    const q = req.query as { period?: unknown; agent?: unknown; limit?: unknown };
    const period = SPEND_PERIODS.includes(q.period as SpendPeriod) ? (q.period as SpendPeriod) : "today";
    const limit = Number(q.limit);
    return hub.spend(period, { ...(typeof q.agent === "string" && q.agent ? { agentId: q.agent } : {}), ...(Number.isInteger(limit) && limit > 0 ? { limit: Math.min(limit, 200) } : {}) });
  });

  // ----- the team's work rules (work-rules.ts): made and changed in a chat (work_rule_set); here they are seen and dropped -----
  api.get("/api/work-rules", async () => hub.workRules());
  api.delete("/api/work-rules/:id", async (req) => {
    if (!hub.runner.rules.remove((req.params as { id: string }).id)) throw new HttpError(404, "workRule.notFound");
    return { ok: true };
  });

  // ----- machines -----
  api.get("/api/machines", async () => hub.machines.list());
  // What an agent may be bound to (AgentDef.machines): this hub's computer, the machines, the other replicas.
  api.get("/api/computers", async () => hub.computers());
  // The hub's computer and the paired machines with the turns running there now; "machines.activity" keeps it current.
  api.get("/api/machines/activity", async () => hub.activity.view());
  api.get("/api/machines/setups", async () => hub.machines.list().map((m) => hub.setups.view(m.id)));
  api.get("/api/cluster", async () => hub.cluster.states());
  // The star on a replica in Machines: the same as replica_primary in the chat.
  api.post("/api/cluster/primary", async (req) => {
    hub.cluster.setPrimary(String((req.body as any)?.replica ?? ""));
    return hub.cluster.states();
  });
  api.get("/api/machines/:id/setup", async (req) => {
    const m = hub.machines.find((req.params as any).id);
    if (!m) throw new HttpError(404, "machine.notFound");
    return hub.setups.view(m.id);
  });
  // A hub only this computer can reach gives other machines its link, when it has one.
  api.post("/api/machines/pairing-code", async () => ({ ...hub.machines.createPairingCode(), hubUrl: machineHubUrl(cfg.publicUrl, hub.remote.link()) }));
  // One link connects a computer or a phone (invites.ts); a phone's chat may invite a computer too.
  api.post("/api/invites", async () => hub.createInvite());
  api.delete("/api/invites/:code", async (req) => ({ ok: hub.invites.revoke((req.params as { code: string }).code) }));
  // The person opened the app or came back to it: the hub looks for a release (at most every ten minutes).
  api.post("/api/updates/check", async () => {
    hub.updates.checkSoon();
    return { ok: true };
  });
  // "Update" on a machine's row: this hub's own update on a server install ("local"), or a machine's daemon.
  // { now: true } ("Update now" while it waits for the agents' running turns): no wait, the turns are cut off.
  api.post("/api/machines/:id/update", async (req) => {
    const id = (req.params as { id: string }).id;
    try {
      const started = await hub.updates.update(id);
      if ((req.body as { now?: unknown } | undefined)?.now === true) hub.updates.updateNow(id);
      return started;
    } catch (e) {
      if (e instanceof UpdateError) throw new HttpError(409, `update.${e.reason}`, { version: e.version ?? "" });
      throw e;
    }
  });
  // The cup on a machine's row: keep it from sleeping for some minutes ({ minutes }), until turned off ({}), or not ({ off: true }).
  api.post("/api/machines/:id/awake", async (req) => {
    const b = (req.body ?? {}) as { minutes?: unknown; off?: unknown };
    const minutes = b.off === true ? false : b.minutes === undefined || b.minutes === null ? undefined : Number(b.minutes);
    if (typeof minutes === "number" && !(minutes > 0 && minutes <= 7 * 24 * 60)) throw new HttpError(400, "awake.badMinutes");
    try {
      return { awake: (await hub.keepAwake.set((req.params as { id: string }).id, minutes)) ?? null };
    } catch (e) {
      if (e instanceof AwakeError) throw e.reason === "notFound" ? new HttpError(404, "machine.notFound") : new HttpError(409, `awake.${e.reason}`, { detail: e.message });
      throw e;
    }
  });
  api.patch("/api/machines/:id", async (req) => hub.machines.rename((req.params as any).id, String((req.body as any)?.name ?? "")));
  api.delete("/api/machines/:id", async (req) => {
    hub.machines.revoke((req.params as any).id);
    return { ok: true };
  });

  // ----- the vault from the chat: create or unlock only (reading items, sealing, scopes stay in the security console) -----
  const unlockTries = { count: 0, since: Date.now() };
  const passphraseIn = (req: FastifyRequest) => {
    const b = (req.body ?? {}) as { passphrase?: unknown; remember?: unknown };
    return { passphrase: String(b.passphrase ?? ""), remember: b.remember === true };
  };
  api.post("/api/vault/init", async (req) => {
    const { passphrase, remember } = passphraseIn(req);
    hub.vault.init(passphrase);
    hub.rememberVaultPassphrase(remember ? passphrase : undefined);
    hub.audit.append("user", "vault.init", undefined, { via: "chat", remember });
    return { state: hub.vault.state() };
  });
  api.post("/api/vault/unlock", async (req) => {
    if (Date.now() - unlockTries.since > 10 * 60_000) Object.assign(unlockTries, { count: 0, since: Date.now() });
    if (unlockTries.count >= 10) throw new HttpError(429, "auth.tooManyAttempts");
    const { passphrase, remember } = passphraseIn(req);
    try {
      hub.vault.unlock(passphrase);
    } catch (e) {
      unlockTries.count++;
      throw e;
    }
    unlockTries.count = 0;
    hub.rememberVaultPassphrase(remember ? passphrase : undefined);
    hub.audit.append("user", "vault.unlock", undefined, { via: "chat", remember });
    return { state: hub.vault.state() };
  });

  // ----- secrets typed into the chat: write-only, nothing here ever returns a value -----
  api.get("/api/secret-requests/:id", async (req) => {
    const r = hub.secrets.get((req.params as any).id);
    if (!r) throw new HttpError(404, "secrets.requestNotFound");
    return { ...r, vaultState: hub.vault.state() };
  });
  api.post("/api/secret-requests/:id", async (req) => {
    const b = (req.body ?? {}) as { value?: unknown; username?: unknown; password?: unknown };
    const value = b.password !== undefined ? { username: b.username === undefined ? undefined : String(b.username), password: String(b.password) } : String(b.value ?? "");
    const { request } = hub.secrets.fulfil((req.params as any).id, value, "user");
    return { ...request, vaultState: hub.vault.state() };
  });
  api.post("/api/secret-requests/:id/cancel", async (req) => ({ ...hub.secrets.cancel((req.params as any).id, "user"), vaultState: hub.vault.state() }));
  api.get("/api/plugins/:id/setup", async (req) => hub.secrets.setupView((req.params as any).id, requestLocale(req)));
  api.post("/api/plugins/:id/secrets/:vault", async (req) => {
    const { id, vault } = req.params as { id: string; vault: string };
    const s = hub.secrets.setupSecret(id, vault);
    hub.secrets.store({ vaultId: s.vault, title: hub.secrets.secretTitle(id, s, hubLocale()), value: String((req.body as any)?.value ?? ""), pluginId: id, setting: s.setting, actor: "user" });
    return hub.secrets.setupView(id, requestLocale(req));
  });

  // ----- MCP servers -----
  api.get("/api/mcp-servers", async () => ({ servers: hub.mcpClients.list(), config: hub.mcpClients.readUserServers() }));
  api.put("/api/mcp-servers", async (req) => {
    const servers = ((req.body as any)?.servers ?? {}) as Record<string, any>;
    for (const [name, s] of Object.entries(servers)) {
      for (const [k, v] of Object.entries({ ...(s.env ?? {}), ...(s.headers ?? {}) })) {
        if (/key|token|secret|password/i.test(k) && typeof v === "string" && !v.startsWith("vault://") && v !== "•••") {
          throw new HttpError(400, "settings.secretInPlainText", { field: `${name}.${k}` });
        }
      }
    }
    // Keep masked values from the previous config.
    const prev = hub.mcpClients.readUserServers();
    for (const [name, s] of Object.entries(servers)) {
      for (const key of ["env", "headers"] as const) {
        if (!s[key]) continue;
        for (const [k, v] of Object.entries(s[key] as Record<string, string>)) if (v === "•••") s[key][k] = (prev[name] as any)?.[key]?.[k] ?? "";
      }
    }
    hub.mcpClients.writeUserServers(servers);
    hub.audit.append("user", "mcp.config", undefined, { servers: Object.keys(servers) });
    hub.reindex();
    return { ok: true };
  });
  api.post("/api/mcp-servers/:name/reconnect", async (req) => {
    await hub.mcpClients.reconnect((req.params as any).name);
    return hub.mcpClients.list();
  });

  // ----- integrations: the library's cards, the catalog (the same cards by situation), and the hub's Google sign-in -----
  api.get("/api/integrations", async (req) => listIntegrations(hub, requestLocale(req)));
  api.get("/api/catalog", async (req) => listCatalog(hub, requestLocale(req), { all: ["1", "true"].includes(String((req.query as any)?.all)) }));
  // A card's logo: the PNG its plugin ships (the catalog draws it instead of the icon).
  api.get("/api/integrations/:id/logo", async (req, reply) => {
    const id = (req.params as any).id as string;
    const file = logoFile(hub, id);
    if (!file) throw new HttpError(404, "connections.notFound", { id });
    reply.header("content-type", "image/png").header("cache-control", "private, max-age=86400").header("x-content-type-options", "nosniff").header("content-security-policy", "default-src 'none'");
    return reply.send(readFileSync(file));
  });
  api.post("/api/integrations/:id/enabled", async (req) => {
    const id = (req.params as any).id as string;
    // One of a plugin's entries (composio:slack) turns its plugin on or off.
    const pluginId = entryRef(id)?.pluginId ?? id;
    if (!hub.plugins.get(pluginId)?.layout?.manifest.integration) throw new HttpError(404, "connections.notFound", { id });
    const b = (req.body ?? {}) as { enabled?: unknown; conversationId?: unknown };
    await hub.plugins.setEnabled(pluginId, !!b.enabled);
    hub.bus.emit("connections.updated", { provider: pluginId });
    const view = (await listIntegrations(hub, requestLocale(req))).find((i) => i.id === id);
    // Turned on from its card in a chat (the agent offered it): the agent hears and carries on with what was asked.
    if (b.enabled && view?.status === "connected" && typeof b.conversationId === "string" && hub.store.getConversation(b.conversationId)) {
      const tools = hub.tools.list().filter((d) => d.owner === pluginId).map((d) => d.name);
      hub.runner.tellAgent(
        b.conversationId,
        `[System] The user turned on ${view.name} (${id}) from its card${tools.length ? `; its tools are available now: ${tools.join(", ")}` : ""}. Carry on with what the user asked.`,
      );
    }
    return view;
  });
  // An integration whose MCP server has its own sign-in (Granola): the address to open, the pasted way back, signing out.
  const signinServer = (id: string): string => {
    if (hub.plugins.get(id)?.layout?.manifest.integration?.connect !== "signin") throw new HttpError(404, "connections.notFound", { id });
    const s = hub.mcpClients.list().find((x) => x.source === id);
    if (!s) throw new HttpError(409, "mcp.noSignin", { name: id });
    return s.name;
  };
  // One of a plugin's entries (composio:slack) signs in and out through its plugin.
  api.post("/api/integrations/:id/signin", async (req) => {
    const id = (req.params as any).id as string;
    const b = (req.body ?? {}) as { conversationId?: unknown };
    const conversationId = typeof b.conversationId === "string" ? b.conversationId : undefined;
    if (entryRef(id)) return { url: await hub.entrySignIn(id, conversationId) };
    return { url: await hub.mcpClients.signIn(signinServer(id), conversationId) };
  });
  api.delete("/api/integrations/:id/signin", async (req) => {
    const id = (req.params as any).id as string;
    if (entryRef(id)) await hub.entrySignOut(id);
    else await hub.mcpClients.signOut(signinServer(id));
    hub.bus.emit("connections.updated", { provider: entryRef(id)?.pluginId ?? id });
    return { ok: true };
  });
  api.post("/api/mcp/signin/complete", async (req) => {
    const r = await hub.mcpClients.completeSignIn(callbackParams(String((req.body as any)?.url ?? "")));
    hub.mcpSignedIn(r.source, r.conversationId);
    return { ok: true };
  });
  api.get("/api/connections", async () => ({ google: { available: hub.connections.available("google"), account: hub.connections.get("google") ?? null } }));
  api.post("/api/connections/google/start", async (req) => {
    const b = (req.body ?? {}) as { integration?: string; conversationId?: string };
    return hub.connections.start("google", googleScopes(hub), { integration: b.integration, conversationId: b.conversationId });
  });
  // The return address pasted by hand: a hub the browser cannot reach on 127.0.0.1 (a VPS, a phone).
  api.post("/api/connections/google/complete", async (req) => {
    const r = await hub.connections.complete(String((req.body as any)?.url ?? ""));
    hub.connectionDone(r.account, r.origin);
    return r.account;
  });
  api.delete("/api/connections/google", async () => {
    await hub.connections.disconnect("google");
    return { ok: true };
  });

  // ----- settings -----
  api.get("/api/settings", async () => ({ ...hub.settings.get(), brainEgressBuiltIn: DEFAULT_BRAIN_EGRESS }));
  api.patch("/api/settings", async (req) => hub.updateSettings((req.body ?? {}) as Record<string, unknown>, "user"));
  // Which speech-to-text service voice messages go to now (none: not set up).
  api.get("/api/transcription", async () => {
    const e = hub.transcriber.engine();
    return { engine: e ? { label: e.label, model: e.model } : null };
  });

  // ----- the local speech engine (speech/engine.ts): voices and speech to text, downloaded on demand -----
  api.get("/api/speech", async (req) => hub.voiceProviders.status(hub.speech.status(requestLocale(req))));
  // Downloads go on in the background: progress comes as the realtime event speech.status.
  api.post("/api/speech/install", async (req) => {
    const b = (req.body ?? {}) as { voice?: unknown; stt?: unknown };
    // stt: true (the model in use), a model id or a language code (Pio asks for the person's language's model).
    const stt = b.stt === true || (typeof b.stt === "string" && /^[a-z0-9.-]{2,40}$/i.test(b.stt)) ? b.stt : undefined;
    const s = hub.speech.install({ voice: b.voice, stt }, requestLocale(req));
    hub.audit.append("user", "speech.install", undefined, { voice: b.voice ?? null, stt: stt ?? null });
    return hub.voiceProviders.status(s);
  });
  // The words of the text (Markdown dropped, at most 1000 characters) as one WAV; 409 until the voice is installed.
  api.post("/api/speech/say", async (req, reply) => {
    const b = (req.body ?? {}) as { text?: unknown; voice?: unknown; speed?: unknown; language?: unknown };
    const ctl = new AbortController();
    const close = () => { if (!reply.raw.writableEnded) ctl.abort(); };
    reply.raw.on("close", close);
    try {
      const audio = await hub.voiceProviders.say(String(b.text ?? ""), { voice: b.voice, speed: b.speed, language: b.language, signal: ctl.signal, locale: requestLocale(req) });
      if (audio.warning) reply.header("x-piomio-voice-warning", encodeURIComponent(audio.warning));
      return reply.header("content-type", audio.mimeType).header("cache-control", "no-store").send(audio.data);
    } finally { reply.raw.off("close", close); }
  });
  // A phrase the overlay heard (a 16 kHz mono WAV): its words, with whatever speech-to-text is set up.
  await api.register(async (up) => {
    // Signed in before a 25 MB body is read, not after.
    up.addHook("onRequest", opts.authenticate);
    up.addContentTypeParser(["audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave", "application/octet-stream"], { parseAs: "buffer", bodyLimit: MAX_TRANSCRIBE_BYTES }, (_req, body, done) =>
      done(null, body),
    );
    up.setErrorHandler((err: any) => {
      throw err?.code === "FST_ERR_CTP_BODY_TOO_LARGE" ? new HttpError(413, "speech.tooLarge") : err;
    });
    up.post("/api/speech/transcribe", { bodyLimit: MAX_TRANSCRIBE_BYTES }, async (req) => {
      if (!hub.transcriber.engine()) throw new HttpError(503, "speech.noEngine");
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(415, "speech.notWav");
      try {
        // ?lang=ru: the speaker's language (Pio's window knows it), heard with that language's local model.
        const lang = (req.query as { lang?: unknown }).lang;
        let warning: string | undefined;
        const text = await hub.transcriber.transcribeBuffer(req.body, "audio/wav", "phrase.wav", typeof lang === "string" && /^[a-z]{2,3}$/.test(lang) ? lang : undefined, (w) => { warning = w; });
        return { text, ...(warning ? { warning } : {}) };
      } catch (e) {
        throw e instanceof TranscribeError ? new HttpError(502, "speech.transcribeFailed", { reason: e.message }) : e;
      }
    });
  });

  // ----- notifications, approvals (count only; resolving happens in the console) -----
  api.get("/api/notifications", async (req) => hub.notifier.list(Math.min(Number((req.query as any).limit ?? 100), 500)));
  api.post("/api/notifications/:id/feedback", async (req) => hub.notifier.feedback((req.params as any).id, (req.body as any)?.value));
  api.post("/api/digest/flush", async () => ({ sent: await hub.notifier.flushDigest() }));
  /** `?before=` (an entry's createdAt) and `?limit=` of an Inbox page; what is not a single value counts as not given. */
  const inboxPage = (req: { query: unknown }) => {
    const q = req.query as { before?: unknown; limit?: unknown };
    return { before: typeof q.before === "string" && q.before ? q.before : undefined, limit: typeof q.limit === "string" && q.limit ? Number(q.limit) : undefined };
  };
  api.get("/api/inbox", async (req) => hub.notifier.inbox(inboxPage(req)));
  api.get("/api/inbox/behind", async (req) => hub.notifier.behind(inboxPage(req)));
  api.post("/api/inbox/read", async (req) => {
    const ids = (req.body as { ids?: unknown } | undefined)?.ids;
    if (!Array.isArray(ids)) throw new HttpError(400, "inbox.badIds");
    hub.notifier.markInboxRead(ids.filter((x): x is string => typeof x === "string"));
    return { ok: true, unread: hub.notifier.unreadCount() };
  });
  // A notification's question is dealt with (answered in place, or put away): it leaves "Waiting for you" everywhere.
  api.post("/api/inbox/done", async (req) => {
    const ids = (req.body as { ids?: unknown } | undefined)?.ids;
    if (!Array.isArray(ids)) throw new HttpError(400, "inbox.badIds");
    hub.notifier.markDone(ids.filter((x): x is string => typeof x === "string"));
    return { ok: true, unread: hub.notifier.unreadCount() };
  });
  api.get("/api/approvals/pending-count", async () => ({ count: hub.approvals.pendingCount() }));
  // Everything that waits for the person, the oldest first: every client shows it and answers in place.
  api.get("/api/attention", async () => ({ items: hub.attention.list(), later: hub.attention.later() }));
  // The plain banners of the last minutes that are still news (desk-banners.ts): a desktop app's page asks when its
  // connection is back, since the "banner.show" events it missed are not said again.
  api.get("/api/banners/recent", async () => ({ banners: hub.bannersMissed() }));
  // "Later": the item is out of the list and its counts on every device for an hour ("morning": until quiet hours
  // end), then back by itself. What it waits for goes on: a card that runs out meanwhile still runs out.
  api.post("/api/attention/:id/later", async (req) => {
    const until = (req.body as { until?: unknown } | undefined)?.until;
    if (until !== undefined && until !== "hour" && until !== "morning") throw new HttpError(400, "attention.badUntil");
    return { ok: true, until: hub.attention.putOff((req.params as { id: string }).id, until) };
  });
  // What was put off comes back now: one item, or everything.
  api.delete("/api/attention/:id/later", async (req) => ({ ok: true, back: hub.attention.bringBack((req.params as { id: string }).id) }));
  api.delete("/api/attention/later", async () => ({ ok: true, back: hub.attention.bringBack() }));
  // "Done" on a quiet row (an action auto mode stopped, a long wait for a brain): put away with no answer.
  api.post("/api/attention/:id/done", async (req) => {
    hub.attention.putAway((req.params as { id: string }).id);
    return { ok: true };
  });
  // "Earlier" under "Waiting for you": what waited and how it ended, the most recent first. Read-only.
  api.get("/api/attention/earlier", async () => ({ entries: hub.earlier.list() }));

  // ----- workspace files (artifacts) -----
  api.get("/api/files", async (req, reply) => {
    const p = String((req.query as any).path ?? "");
    const file = safeFile(join(cfg.dataDir, "workspaces"), p);
    if (!file) throw new HttpError(404, "file.notFound");
    // Files come from agents, web pages and whoever writes to the user: one opened in a tab (a page, an SVG)
    // gets an opaque origin without script. A PDF keeps the browser's own viewer, which never runs as the hub.
    reply.header("x-content-type-options", "nosniff");
    if (!/\.pdf$/i.test(file)) reply.header("content-security-policy", "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'");
    // ?preview=1: a picture's small copy for the chat (picture-previews.ts), the file itself when it has none.
    if ((req.query as any).preview === "1") return sendFile(reply, (await hub.media.previews.preview(file)) ?? file);
    return sendFile(reply, file, { download: (req.query as any).download === "1" });
  });

  // ----- images and maps the agents show (media.ts): the page CSP only loads pictures from here -----
  const sendImage = (reply: FastifyReply, data: Buffer, type: string, maxAge: number) =>
    reply
      .header("content-type", type)
      .header("cache-control", `private, max-age=${maxAge}`)
      // Opened on its own (an SVG in a new tab), the picture still cannot run script on the hub's origin.
      .header("content-security-policy", "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox")
      .header("x-content-type-options", "nosniff")
      .send(data);
  const mediaFailure = (e: unknown) => (e instanceof MediaError ? new HttpError(e.status, e.key) : e);
  /**
   * What the proxy may fetch (policy/pictures.ts): a picture the hub decided to show; for a plugin's own UI (a site's
   * icon in the browser) also one it never decided. Otherwise only a copy fetched before, which sends nothing out.
   */
  const picture = async (url: unknown, plugin: boolean) => {
    if (!parseImageUrl(url)) throw new MediaError(400, "media.badUrl");
    const state = hub.pictures.state(url);
    if (state === "shown" || (plugin && state === undefined)) return hub.media.image(url);
    const copy = hub.media.cachedImage(url);
    if (copy) return copy;
    throw new MediaError(403, "media.held");
  };
  api.get("/api/media", async (req, reply) => {
    const q = req.query as { url?: unknown; download?: unknown; from?: unknown };
    try {
      const r = await picture(q.url, q.from === "plugin");
      // The viewer's download button: the picture saved under its own name.
      if (q.download === "1") reply.header("content-disposition", attachmentDisposition(imageFileName(String(q.url), r.type)));
      return sendImage(reply, r.data, r.type, 24 * 3600);
    } catch (e) {
      throw mediaFailure(e);
    }
  });
  /**
   * The card over a link the pointer rests on. The page is fetched only for an address the hub decided may go out
   * (policy/pictures.ts: links are decided like pictures); otherwise `held`, unless a card was read before (that sends
   * nothing out). Show (/api/media/show) lets it out. Its picture and icon come from the page, not the chat: shown.
   */
  api.get("/api/link-preview", async (req) => {
    const url = parseImageUrl((req.query as { url?: unknown }).url);
    if (!url) throw new HttpError(400, "media.badUrl");
    const host = url.hostname.replace(/^www\./, "");
    if (hub.pictures.state(url.href) !== "shown") return hub.media.cachedLink(url.href) ?? { url: url.href, host, held: true };
    try {
      const card = await hub.media.link(url.href);
      hub.pictures.trust([card.image, card.icon].filter((v): v is string => !!v));
      return card;
    } catch {
      // No page to read (down, not HTML, refused): the card names the site.
      return { url: url.href, host };
    }
  });
  // A picture that did not load: held (the chat offers Show) or just unavailable.
  api.get("/api/media/state", async (req) => {
    const url = (req.query as { url?: unknown }).url;
    if (!parseImageUrl(url)) throw new HttpError(400, "media.badUrl");
    return { held: hub.pictures.state(url) !== "shown" };
  });
  // The person asked to see a held picture: from now on the proxy fetches it.
  api.post("/api/media/show", async (req) => {
    const url = (req.body as { url?: unknown } | undefined)?.url;
    if (!hub.pictures.show(url)) throw new HttpError(400, "media.badUrl");
    hub.audit.append("user", "media.show", parseImageUrl(url)!.hostname, { url });
    return { ok: true };
  });
  api.get("/api/map/tiles/:z/:x/:y", async (req, reply) => {
    const { z, x, y } = req.params as { z: string; x: string; y: string };
    if (!y.endsWith(".png")) throw new HttpError(400, "media.badTile");
    try {
      return sendImage(reply, await hub.media.tile(z, x, y), "image/png", 7 * 24 * 3600);
    } catch (e) {
      throw mediaFailure(e);
    }
  });

  // ----- phones: the web UI pairs, renames and revokes them; a phone manages only itself -----
  if (opts.kind === "web") {
    api.get("/api/devices", async () => ({ devices: hub.devices.list(), network: hub.deviceNetwork() }));
    api.post("/api/devices/pairing", async () => hub.devicePairing());
    // Access from anywhere (remote.ts): the switch, and forgetting the node.
    const remoteView = (req: FastifyRequest) => {
      const v = hub.remote.view(requestLocale(req));
      return v.state === "running" && v.url ? { ...v, qrSvg: qrSvg(v.url) } : v;
    };
    api.get("/api/remote", async (req) => remoteView(req));
    api.post("/api/remote/enable", async (req) => {
      await hub.remote.enable();
      hub.audit.append("user", "remote.enable");
      return remoteView(req);
    });
    api.post("/api/remote/disable", async (req) => {
      await hub.remote.disable();
      hub.audit.append("user", "remote.disable");
      return remoteView(req);
    });
    api.post("/api/remote/forget", async (req) => {
      await hub.remote.forget();
      hub.audit.append("user", "remote.forget");
      return remoteView(req);
    });
    api.patch("/api/devices/:id", async (req) => hub.devices.rename((req.params as any).id, String((req.body as any)?.name ?? "")));
    api.delete("/api/devices/:id", async (req) => {
      hub.devices.revoke((req.params as any).id, "user");
      return { ok: true };
    });
  }

  // ----- UI plugin assets: plugin UI modules run in the web UI's page and in the phone's chat page -----
  api.get("/plugins-ui/:id/*", async (req, reply) => {
    const dir = hub.plugins.uiDir((req.params as any).id);
    const file = dir ? safeFile(dir, (req.params as any)["*"]) : undefined;
    if (!file) throw new HttpError(404, "not found");
    return sendFile(reply, file, { compress: true });
  });

  // ----- realtime -----
  api.get("/api/ws", { websocket: true }, (socket, req) => {
    if (!opts.wsAllowed(req)) {
      socket.close(4403, "origin");
      return;
    }
    const ws = socket as unknown as WebSocket;
    // A phone, or the web UI, on a standby replica: its events come from the leader. The client's leg here is still
    // watched: a phone that went away is dropped, and its socket on the leader with it.
    const page = (req as any).pageAtLeader === true;
    if ((((req as any).device || page) && pipeToLeader(hub, ws, req, "device", undefined, page)) || opts.relaySocket?.(ws, req)) return keepAlive(ws);
    // The page's socket was let in for the leader to check, and the leader is out of reach now: the page asks again.
    if (page) {
      socket.close(1012, "hub moved");
      return;
    }
    const send = (ev: unknown) => {
      if (socket.readyState === 1) socket.send(JSON.stringify(ev));
    };
    opts.onSocket?.(ws, req);
    // Served from this replica's bus: when the lead moves, it reconnects to the leader (server/realtime.ts).
    hub.realtime.add(ws, () => ((req as any).device ? canPipeToLeader(hub) : !!opts.relays?.(req)));
    keepAlive(ws);
    // The phone app's own socket asks without streamed text (only its chat page shows it, over its own socket).
    const deltas = (req.query as { deltas?: string } | undefined)?.deltas !== "0";
    const unsub = hub.bus.onAny((name, payload) => {
      if (!deltas && name === "message.delta") return;
      if (name === "approval.created" || name === "approval.resolved") {
        send({ type: "approval.pending", data: { count: hub.approvals.pendingCount() } });
        return;
      }
      const ev = toUiEvent(name, payload);
      if (ev) send(ev);
    });
    socket.on("close", () => {
      unsub();
      hub.presence.drop(socket);
    });
    socket.on("message", (raw) => {
      // The page's heartbeat (lib/socket.ts): it cannot see pings.
      if (isPing(raw)) {
        if (socket.readyState === 1) socket.send(PONG);
        return;
      }
      // Client → plugin backend messages: {pluginId, payload}
      try {
        const m = JSON.parse(String(raw));
        if (m?.type === "plugin.message" && typeof m.pluginId === "string") hub.plugins.uiMessage(m.pluginId, m.payload);
        // The chats the client shows in a focused window: what comes there needs no banner and no push.
        else if (m?.type === "presence") hub.presence.set(socket, m.conversations, m.focused);
      } catch {
        /* ignore */
      }
    });
  });
}
