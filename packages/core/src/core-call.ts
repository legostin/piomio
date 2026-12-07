// Core API exposed to plugins (each method must be granted in the plugin's permissions.core).

import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import type { AttachmentKind, CoreMethod } from "@piomio/shared";
import { AGENT_PRESENCES, parseBrainRef } from "@piomio/shared";
import { agentName } from "./agents.ts";
import type { Hub } from "./app.ts";
import { hubLocale } from "./i18n.ts";
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, safeFileName, saveAttachment, type IncomingFile } from "./attachments.ts";
import { MAX_TRANSCRIBE_BYTES, uploadName } from "./transcribe.ts";
import { notifyInputError } from "./notifier.ts";

/** Largest file a plugin may hand to a workspace. */
const MAX_DELIVER_BYTES = 1024 * 1024 * 1024;
/** Largest file a plugin may read from a workspace (it travels as base64). */
const MAX_FETCH_BYTES = 25 * 1024 * 1024;
/** The longest question a plugin may put to the quick model (a page to read and what to find in it). */
const MAX_QUICK_PROMPT = 400_000;
/** How long the quick model has for a plugin's question, its wait for a free slot included. */
const QUICK_ASK_MS = 90_000;

const KINDS = new Set<AttachmentKind>(["photo", "voice", "audio", "video", "file"]);

/** Files a channel passes with a message (base64), checked against the same limits as the web's uploads. */
function incomingFiles(raw: unknown): IncomingFile[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error("files must be an array");
  if (raw.length > MAX_ATTACHMENTS) throw new Error(`at most ${MAX_ATTACHMENTS} files per message`);
  return raw.map((f: any) => {
    const data = Buffer.from(String(f?.data ?? ""), "base64");
    if (data.length > MAX_ATTACHMENT_BYTES) throw new Error(`file too large (over ${MAX_ATTACHMENT_BYTES} bytes)`);
    const out: IncomingFile = { data };
    if (typeof f?.name === "string") out.name = f.name;
    if (typeof f?.mimeType === "string") out.mimeType = f.mimeType;
    if (KINDS.has(f?.kind)) out.kind = f.kind;
    if (typeof f?.durationSec === "number" && Number.isFinite(f.durationSec)) out.durationSec = f.durationSec;
    return out;
  });
}

export function createCoreCall(hub: Hub) {
  return async (pluginId: string, method: CoreMethod, p: any): Promise<unknown> => {
    p = p ?? {};
    switch (method) {
      case "conversations.post": {
        const conv = p.conversationId ? hub.store.getConversation(p.conversationId) : hub.store.agentConversation(hub.settings.get().defaultAgent);
        if (!conv) throw new Error("conversation not found");
        const role = p.role === "assistant" ? "assistant" : "system";
        const m = hub.store.addMessage({ conversationId: conv.id, role, parts: [{ type: "text", text: String(p.text ?? "") }], status: "complete", channel: `plugin:${pluginId}` });
        return { messageId: m.id, conversationId: conv.id };
      }
      case "channels.inbound": {
        // Channels (Telegram) talk to the default agent, in its dialog.
        const conv = p.conversationId ? hub.store.getConversation(p.conversationId) : hub.store.agentConversation(hub.settings.get().defaultAgent);
        if (!conv) throw new Error("conversation not found");
        const text = String(p.text ?? "").trim();
        const files = incomingFiles(p.files);
        if (!text && !files.length) return { ignored: true };
        if (text === "/stop" && !files.length) return { interrupted: hub.runner.interrupt(conv.id) };
        const attachments = files.map((f) => saveAttachment(join(hub.config.dataDir, "workspaces"), conv, f));
        let secrets = 0;
        const m = await hub.runner.userMessage(conv.id, text, {
          channel: String(p.channel ?? pluginId),
          ...(attachments.length ? { attachments } : {}),
          ...(typeof p.context === "string" && p.context.trim() ? { context: p.context.slice(0, 2000) } : {}),
          onCapture: (c) => (secrets = c.stored.length + c.withheld + c.refused),
        });
        // secrets > 0: the channel should delete the user's original message, it still holds the value.
        return { messageId: m.id, conversationId: conv.id, ...(secrets ? { secrets } : {}) };
      }
      case "conversations.tell": {
        // A note an agent answers (a teach recording, the person's hint, a noticed routine): the task it is for, else
        // the dialog named, else the agent's dialog (agentId), else the default agent's. Plugins pass what they saw
        // outside: the session counts it so. quiet: a look the agent takes on its own (runner.tellQuietly).
        const text = String(p.text ?? "").trim();
        if (!text) throw new Error("text is required");
        if (p.quiet === true) {
          const agent = typeof p.agentId === "string" ? hub.agents.get(p.agentId) : undefined;
          const conv = p.conversationId ? hub.store.getConversation(String(p.conversationId)) : agent ? hub.store.agentConversation(agent.id) : undefined;
          if (!conv) throw new Error("a quiet note needs the agentId or conversationId of a dialog");
          const r = hub.runner.tellQuietly(conv.id, text, { taint: true });
          return r === "busy" ? { conversationId: conv.id, skipped: "busy" } : { conversationId: conv.id, delivered: "dialog" };
        }
        const task = typeof p.taskId === "string" && p.taskId ? hub.store.getTask(p.taskId) : undefined;
        if (task) {
          hub.store.addMessage({ conversationId: task.conversationId, role: "system", parts: [{ type: "text", text }], status: "complete", taskId: task.id });
          // A task that waited for the person (tasks.waitForPerson) waits no more: this is what they did.
          hub.runner.personAnswered(task.id);
          if ((await hub.runner.wakeTask(task, text, { taint: true })) !== "cancelled") return { conversationId: task.conversationId, delivered: "task" };
        }
        // A cancelled task's note goes to whoever started it.
        const named = typeof p.agentId === "string" && hub.agents.get(p.agentId) ? p.agentId : undefined;
        const conv = task
          ? (task.parentConversationId ? hub.store.getConversation(task.parentConversationId) : undefined) ?? hub.store.agentConversation(task.agentId)
          : p.conversationId
            ? hub.store.getConversation(String(p.conversationId))
            : hub.store.agentConversation(named ?? hub.settings.get().defaultAgent);
        if (!conv) throw new Error("conversation not found");
        hub.runner.tellAgent(conv.id, text, { taint: true });
        return { conversationId: conv.id, delivered: "dialog" };
      }
      case "agents.presence": {
        // A companion's live state on the team list: only an agent this plugin ships (its agents dir).
        const id = String(p.agentId ?? "");
        const dir = hub.plugins.get(pluginId)?.layout?.agentsDir;
        if (!/^[a-z0-9_-]{1,64}$/i.test(id) || !dir || !existsSync(join(dir, `${id}.md`)) || !hub.agents.get(id)) throw new Error(`${id || "agentId"} is not an agent of this plugin`);
        const presence = p.presence ?? undefined;
        if (presence !== undefined && !AGENT_PRESENCES.includes(presence)) throw new Error(`presence must be one of ${AGENT_PRESENCES.join(", ")} or null`);
        hub.team.setPresence(id, presence);
        return { ok: true };
      }
      case "speech.say": {
        const a = await hub.voiceProviders.say(String(p.text ?? ""), { language: p.language });
        return { data: a.data.toString("base64"), mimeType: a.mimeType, ...(a.warning ? { warning: a.warning } : {}) };
      }
      case "speech.transcribe": {
        if (p.check === true) return { available: !!hub.transcriber.engine() };
        const b64 = String(p.data ?? "");
        // base64 is 4/3 of the bytes: refuse a clip over the limit before decoding it.
        if (b64.length * 0.75 > MAX_TRANSCRIBE_BYTES + 3) throw new Error("the audio is larger than 25 MB");
        const data = Buffer.from(b64, "base64");
        if (!data.length) throw new Error("no audio");
        if (data.length > MAX_TRANSCRIBE_BYTES) throw new Error("the audio is larger than 25 MB");
        const mimeType = typeof p.mimeType === "string" && p.mimeType ? p.mimeType.slice(0, 100) : undefined;
        // The services go by the extension: "audio.webm" for audio/webm;codecs=opus.
        return { text: await hub.transcriber.transcribeBuffer(data, mimeType, uploadName("clip", mimeType?.split(";")[0].trim())) };
      }
      // One bare question to the quick model (bare-ask.ts): a plugin's tool reads something long with a cheap model
      // and hands the agent only the answer, so the agent's own (costly) context stays small.
      case "quick.ask": {
        const prompt = String(p.prompt ?? "");
        if (!prompt.trim()) throw new Error("prompt is required");
        if (prompt.length > MAX_QUICK_PROMPT) throw new Error(`the prompt is too long (over ${MAX_QUICK_PROMPT} characters)`);
        const system = typeof p.system === "string" && p.system.trim() ? p.system.slice(0, 4000) : undefined;
        const r = await hub.readers.ask(prompt, { ...(system ? { system } : {}), signal: AbortSignal.timeout(QUICK_ASK_MS) });
        return { text: r.text.trim() };
      }
      // The hub's local speech engine (speech/engine.ts): what is installed and downloading; downloads in the background.
      case "speech.status":
        return hub.voiceProviders.status(hub.speech.status());
      case "speech.install": {
        const r = hub.speech.install({ voice: p.voice, stt: p.stt });
        hub.audit.append(`plugin:${pluginId}`, "speech.install", undefined, { voice: p.voice ?? null, stt: p.stt ?? null });
        return hub.voiceProviders.status(r);
      }
      case "tasks.create": {
        const agentId = p.agentId ?? hub.settings.get().defaultAgent;
        if (!hub.agents.get(agentId)) throw new Error(`unknown agent ${agentId}`);
        // An agent in the archive sleeps: a schedule's run is skipped, not failed.
        if (hub.agents.isArchived(agentId)) return { skipped: "agentArchived" };
        // skipIfNoBudget: work that can wait for tomorrow (a card an agent takes by itself), instead of a failed task now.
        if (p.skipIfNoBudget === true && !hub.runner.hasBudget(agentId)) return { skipped: "budgetExhausted" };
        let goal = String(p.goal ?? "");
        // skill: the run follows one of the hub's skills (a trigger's run of a skill the person taught).
        const skill = typeof p.skill === "string" && p.skill.trim() ? p.skill.trim() : undefined;
        if (skill) {
          if (!hub.skills.get(skill)) throw new Error(`No skill "${skill}" on the hub (it may have been deleted)`);
          goal = `${goal}\n\n[System] This task follows the skill "${skill}": read its instructions (skill_load) first and do the task as they say.`;
        }
        // script: the hub runs the skill's script itself first, with no model (a trigger's scriptRun; runner.ts). The
        // trigger engine's alone: a plugin's task is its agent's to do.
        const given = pluginId === "triggers" && skill && p.script && typeof p.script === "object" ? p.script.input : undefined;
        const script = given && typeof given === "object" && !Array.isArray(given) ? { input: given as Record<string, unknown> } : undefined;
        // project: a trigger's run starts a task of a project (its branch, worktree and workflow) on the project's computer.
        if (pluginId === "triggers" && p.project && typeof p.project === "object" && typeof p.project.id === "string") {
          const proj = hub.projects.get(p.project.id);
          if (!proj || proj.archivedAt) throw new Error(`The project of this trigger is gone or in the archive`);
          if (!hub.projects.canUse(proj, agentId)) throw new Error(`The agent ${agentId} has no access to the project "${proj.name}"`);
          const flow = hub.runner.flows.runFor(proj, typeof p.project.workflow === "string" ? p.project.workflow : undefined);
          if ("error" in flow) throw new Error(flow.error);
          const code = flow.stages.flatMap((s) => s.nodes).find((n) => n.kind === "code");
          return hub.runner.createTask({
            agentId,
            goal,
            title: String(p.title ?? goal.slice(0, 60)),
            background: p.background !== false,
            createdBy: "trigger",
            triggerId: p.triggerId,
            projectId: proj.id,
            flow,
            ...(code?.thinking ? { thinking: code.thinking } : {}),
            ...(p.tainted === true ? { tainted: true } : {}),
            ...(p.report === true ? { deliver: "report" as const } : {}),
            ...(skill ? { skill } : {}),
          });
        }
        // machine: the computer the task runs on (id or name, see machines.list), like task_delegate's.
        let machineId: string | undefined;
        if (typeof p.machine === "string" && p.machine.trim()) {
          const place = hub.runner.placeTask(agentId, p.machine);
          if ("error" in place) throw new Error(place.error);
          machineId = place.machineId;
          if (place.note) goal = `${goal}\n\n${place.note}`;
        }
        const t = hub.runner.createTask({
          agentId,
          goal,
          title: String(p.title ?? String(p.goal ?? "").slice(0, 60)),
          background: p.background !== false,
          // quiet: a plugin's own background work (memory's nightly reflection) reports like a trigger's run, only
          // through the agent's notify(), not with a "Task done" notification.
          // byAgent: an agent started it, not the person: its result goes to parentConversationId if there is one, and
          // otherwise the plugin says how it went (a failure still reaches the person).
          createdBy: p.triggerId || p.quiet === true ? "trigger" : p.byAgent === true ? "agent" : "user",
          triggerId: p.triggerId,
          // tainted: the goal holds outside content the plugin knows of. A plugin can only raise this.
          ...(p.tainted === true ? { tainted: true } : {}),
          // report: the run's final reply is delivered to the person as a report (a trigger set to report).
          ...(p.report === true ? { deliver: "report" as const } : {}),
          parentConversationId: p.parentConversationId,
          ...(machineId ? { machineId } : {}),
          ...(skill ? { skill } : {}),
          ...(script ? { script } : {}),
        });
        return t;
      }
      case "tasks.get":
        return hub.store.getTask(String(p.id)) ?? null;
      case "tasks.waitForPerson": {
        // The task waits for the person from the end of its turn on (as after task_ask, with no message to whoever
        // started it); conversations.tell with its taskId wakes it.
        if (typeof p.taskId !== "string" || !p.taskId) throw new Error("taskId is required");
        // over: the plugin took its request back with no note to the task (the agent said the person answered in the
        // chat): the wait it began is over, so the turn that is running may be the task's last.
        if (p.over === true) {
          hub.runner.personAnswered(p.taskId);
          return {};
        }
        hub.runner.waitForPerson(p.taskId, typeof p.question === "string" ? p.question : "");
        return {};
      }
      case "tasks.list":
        return hub.store.listTasks({ status: p.status, limit: p.limit ?? 50 });
      case "notify": {
        const level = p.level ?? "notify";
        const invalid = notifyInputError(level, p.title);
        if (invalid) throw new Error(invalid);
        const n = await hub.notifier.notify({ level, title: String(p.title), body: String(p.body ?? ""), triggerId: p.triggerId, agentId: p.agentId, taskId: p.taskId });
        return { id: n.id, level: n.effectiveLevel };
      }
      case "approvals.resolve": {
        if (!p.token) throw new Error("token is required");
        const a = hub.approvals.resolveByToken(String(p.id), p.decision === "approve" ? "approve" : "deny", String(p.token), "telegram");
        return { id: a.id, status: a.status, summary: a.summary };
      }
      case "settings.get": {
        const s = hub.settings.get();
        return {
          timezone: s.timezone,
          language: s.language,
          quietHours: s.quietHours,
          digestTimes: s.digestTimes,
          defaultAgent: s.defaultAgent,
          publicUrl: hub.config.publicUrl,
          consoleUrl: hub.config.consoleUrl,
        };
      }
      case "plugins.enabled":
        return { enabled: hub.plugins.get(String(p.id ?? ""))?.enabled === true };
      case "agents.list":
        // tools (name globs): a plugin tells from them who can work with its own tools.
        return hub.agents.list().map((a) => ({ id: a.id, name: agentName(a, hubLocale()), description: a.description, initiative: a.initiative, tools: a.tools }));
      case "ui.emit":
        hub.bus.emit("plugin.event", { pluginId, channel: String(p.channel ?? "default"), payload: hub.vault.redactor.value(p.payload) });
        return {};
      case "vault.check": {
        const id = String(p.ref ?? "").replace(/^vault:\/\//, "");
        const m = hub.vault.getMeta(id);
        return { exists: !!m, state: hub.vault.state(), type: m?.type, hints: m?.hints };
      }
      case "computer.list":
        return hub.computerUse.list();
      case "computer.call":
        // sessionId: the session the plugin acts for; the task of a skill that belongs to computers stays on them.
        return hub.computerUse.call({
          machine: String(p.machine ?? ""),
          method: String(p.method ?? ""),
          params: p.params,
          agentId: typeof p.agentId === "string" ? p.agentId : undefined,
          sessionId: typeof p.sessionId === "string" ? p.sessionId : undefined,
          timeoutMs: p.timeoutMs,
          own: pluginId === "computer" && hub.plugins.get(pluginId)?.source === "builtin",
        });
      case "machines.list":
        // The computers tasks run on: the hub's own first (id "local"), then the paired ones.
        return hub.runner.computers().map((c) => ({ id: c.id, name: c.name, status: c.online ? "online" : "offline" }));
      case "notifications.feedback": {
        const n = hub.notifier.feedback(String(p.id), p.value, String(p.token ?? ""));
        return { id: n.id, feedback: n.feedback };
      }
      case "files.deliver": {
        // Plugins run as another unix user: files they fetch for an agent are copied into its workspace by the hub.
        const s = hub.store.getSession(String(p.sessionId ?? ""));
        if (!s) throw new Error("session not found");
        if (parseBrainRef(s.brainRef).machineId !== "local") throw new Error("files can only be delivered to a workspace on the hub");
        const data = Buffer.from(String(p.data ?? ""), "base64");
        const dir = join(hub.runner.workspacePath(s), "downloads");
        mkdirSync(dir, { recursive: true });
        let rel: string;
        if (p.path) {
          rel = String(p.path);
          const name = rel.startsWith("downloads/") ? rel.slice("downloads/".length) : "";
          if (!name || safeFileName(name) !== name || !existsSync(join(dir, name))) throw new Error("invalid path");
          if (statSync(join(dir, name)).size + data.length > MAX_DELIVER_BYTES) throw new Error("file too large");
          appendFileSync(join(dir, name), data);
        } else {
          const name = safeFileName(String(p.name ?? ""));
          const dot = name.lastIndexOf(".");
          const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
          let candidate = name;
          for (let i = 1; existsSync(join(dir, candidate)); i++) candidate = `${stem} (${i})${ext}`;
          writeFileSync(join(dir, candidate), data, { mode: 0o640 });
          rel = `downloads/${candidate}`;
        }
        return { path: rel, absolutePath: join(hub.runner.workspacePath(s), rel) };
      }
      case "files.fetch": {
        // A file an agent hands a plugin (one to upload to a site): from that session's workspace on the hub, nowhere else.
        const s = hub.store.getSession(String(p.sessionId ?? ""));
        if (!s) throw new Error("session not found");
        if (parseBrainRef(s.brainRef).machineId !== "local") throw new Error("files can only be read from a workspace on the hub");
        const root = realpathSync(hub.runner.workspacePath(s));
        const asked = String(p.path ?? "");
        let file: string;
        try {
          file = realpathSync(resolve(root, asked));
        } catch {
          throw new Error(`there is no ${asked} in the workspace`);
        }
        if (!file.startsWith(root + sep)) throw new Error(`${asked} is outside the workspace`);
        const st = statSync(file);
        if (!st.isFile()) throw new Error(`${asked} is not a file`);
        if (st.size > MAX_FETCH_BYTES) throw new Error(`${asked} is larger than 25 MB`);
        return { name: basename(file), size: st.size, data: readFileSync(file).toString("base64") };
      }
      case "connections.token": {
        // Only for the account its own integration connects with: a Google integration gets Google's token.
        const integ = hub.plugins.get(pluginId)?.layout?.manifest.integration;
        if (integ?.connect !== "google" || (p.provider ?? "google") !== "google") throw new Error("this plugin's integration does not use a Google connection");
        return hub.connections.token("google");
      }
      default:
        throw new Error(`unknown core method ${method}`);
    }
  };
}
