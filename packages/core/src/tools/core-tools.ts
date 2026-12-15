// Tools implemented by the core itself (owner "core").

import { repeatedText, repeatedWork } from "../repeat-guard.ts";
import { existsSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { BehindEntry, ImageItem, InboxEntry, LibraryItem, LibraryKind, MapIcon, MapMarker, MapRoute, MessagePart, ModelSkill, RouteMode, Rule, ThinkingChoice, ToolCallContext, ToolDescriptor, ToolResult } from "@piomio/shared";
import { brainsFor, EFFORT_SCALE, isThinkingPreset, MAP_ICONS, sameBrain, truncate } from "@piomio/shared";
import type { ToolRegistry } from "./registry.ts";
import type { SkillIndex } from "../skills.ts";
import { numbered, SKILL_SCRIPT_FILE } from "../skill-scripts.ts";
import { boundSkillNote, readSkillScript } from "../taught-skills.ts";
import type { VaultService } from "../vault/service.ts";
import type { Store } from "../store.ts";
import { notifyInputError, notifyRefusal, type Notifier } from "../notifier.ts";
import type { AgentRegistry } from "../agents.ts";
import { imageTypeOf, MAX_IMAGE_BYTES, parseImageUrl } from "../media.ts";
import { copyAttachment, forSession, formatSize, mimeOf, type AttachmentPart } from "../attachments.ts";
import { LIBRARY_KINDS, type LibraryPage, type LibraryQuery } from "../library.ts";
import type { Transcriber } from "../transcribe.ts";
import type { RoadRoute } from "../routing.ts";
import type { UserLocation } from "../user-location.ts";
import { ruleLine, type WorkRules } from "../work-rules.ts";
import { THREAD_LAST, THREAD_LAST_MAX } from "../task-thread.ts";
import { RECALL_DEFAULT, RECALL_MAX } from "../own-work.ts";

export interface CoreToolDeps {
  registry: ToolRegistry;
  skills: SkillIndex;
  vault: VaultService;
  store: Store;
  notifier: Notifier;
  agents: AgentRegistry;
  /** A project's task (projects/tools.ts startProjectTask). */
  projectTask?: (i: { project: string; goal: string; title?: string; agent?: string; workflow?: string; thinking?: ThinkingChoice; attachments?: AttachmentPart[] }, ctx: ToolCallContext) => { text: string } | { error: string };
  createTask: (t: { agentId: string; goal: string; title: string; parentConversationId?: string; parentTaskId?: string; background: boolean; createdBy: "agent"; machineId?: string; tainted?: boolean; thinking?: ThinkingChoice; kind?: "errand"; attachments?: AttachmentPart[] }) => { id: string; title: string };
  /** The live line between tasks and whoever started them (SessionRunner). */
  tasks: TaskLine;
  /** The team's rules for where work goes (work-rules.ts). */
  rules: WorkRules;
  /**
   * The brain that has a model the person named ("Opus"), with the model's id there: among an agent's brains (`agentId`)
   * or all of the hub's, the named `brain` only, those on `machine` first (SessionRunner.modelBrain).
   */
  modelBrain: (model: string, o: { agentId?: string; brain?: string; machine?: string }) => Promise<{ brain: string; model: string } | { error: string }>;
  /** Add a card to the reply the agent is writing (SessionRunner.attachPart). */
  attachPart: (conversationId: string, part: MessagePart) => void;
  /** Pictures for the person: here, and from a task also in the dialog that started it (SessionRunner.showToPerson). */
  showToPerson?: (conversationId: string, part: MessagePart, taskId?: string) => void;
  /** The folders of the tasks a conversation started: a dialog shows what its tasks made (SessionRunner.startedWorkspaces). */
  startedWorkspaces?: (conversationId: string) => string[];
  /** <dataDir>/workspaces: `file:` image sources are relative to it. */
  workspacesRoot: string;
  /** <dataDir>/worktrees: where a project task works on the hub's own computer. Its files are the agent's too. */
  worktreesRoot?: string;
  /** A session's own folder: on the hub, and on its computer when that is another one (SessionRunner.sessionFolder). */
  sessionFolder?: SessionFolder;
  /** Speech to text (transcribe.ts). */
  transcriber?: Transcriber;
  /** A route along roads or paths for show_map (routing.ts). */
  route?: (mode: Exclude<RouteMode, "transit">, stops: Array<[number, number]>) => Promise<RoadRoute | { error: string }>;
  /** Where the user is, when their phone shares it (user-location.ts). */
  userLocation?: () => UserLocation | undefined;
  /** An agent's library (library.ts): what the person and the agent sent each other, and its pages. */
  library?: (q: LibraryQuery) => LibraryPage;
  /** One of the hub's computers by the id a skill keeps for it (Hub.computerOf); unset: no skill is said to be bound. */
  computer?: (id: string) => { name: string; online: boolean } | undefined;
  /** The person's rules: skill_load spells the calls a bound skill's card covers. */
  policyRules?: () => Rule[];
}

/** Who is writing to a task: the agent, its conversation and, inside a task, that task; tainted when it had read outside content. */
export type TaskSender = { agentId: string; conversationId: string; taskId?: string; tainted?: boolean };

export interface TaskLine {
  place(agentId: string, machine: string): { machineId: string; machineName: string; note?: string; offline?: boolean } | { error: string };
  /** `decision`: the asker's own pick (and options): in a project task the work goes on with it (the workflow's decide). */
  ask(taskId: string, question: string, decision?: { assume: string; options?: string[]; why?: string }): Promise<{ ok: boolean; text: string }>;
  /** goal_report: a long goal (/goal) is reached, or cannot go on without the person. */
  goal(taskId: string, status: "achieved" | "blocked", summary: string): Promise<{ ok: boolean; text: string }>;
  /** What each agent is busy with now, one line each. */
  team(): string[];
  message(taskId: string, text: string, from: TaskSender): Promise<{ ok: boolean; text: string }>;
  /** task_tell: a task's word to whoever started it, mid-work: its answer when they wrote to it, else a progress line. */
  tell(taskId: string, text: string): Promise<{ ok: boolean; text: string }>;
  /** task_status: how a task stands and, for whoever may direct it, the tail of its thread; `taint` when it read outside content. */
  look(taskId: string, from: TaskSender, o: { last?: number; skip?: number }): { ok: boolean; text: string; taint?: boolean };
  /** self_recall: the agent's own dialog with the user and its finished tasks, the latest or what mentions `query`; `taint` when that read outside content. */
  recall(agentId: string, o: { query?: string; limit?: number }): { text: string; taint?: boolean };
  cancel(taskId: string, from: TaskSender): { ok: boolean; text: string };
  computers(): Array<{ id: string; name: string; online: boolean; gpus?: string[] }>;
  /** team_message: write to a teammate (a thread on the side; the reply comes back like a task's result). */
  teammate(to: string, text: string, from: TaskSender & { background: boolean; tainted: boolean; nest: boolean }): Promise<{ ok: boolean; text: string }>;
}

/** Tasks under tasks under tasks: deeper delegation is refused. */
const MAX_TASK_DEPTH = 3;

const MAX_IMAGES = 10;
const MAX_MARKERS = 50;

/** An effort as the brains name them ("high"), or an error line for the model. */
function effortOf(v: unknown): { effort?: string; error?: string } {
  if (typeof v !== "string" || !v.trim()) return {};
  const effort = v.trim().toLowerCase();
  return EFFORT_SCALE.includes(effort) ? { effort } : { error: `No effort "${v}". Efforts: ${EFFORT_SCALE.join(", ")} (a brain takes the nearest it has).` };
}

export const clip = (v: unknown, max: number): string | undefined => {
  const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  return s ? (s.length > max ? `${s.slice(0, max - 1)}…` : s) : undefined;
};

/** A number within [min, max], or an error text for the model. */
function coord(v: unknown, name: string, min: number, max: number): number | string {
  const n = typeof v === "string" && v.trim() ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n) || n < min || n > max) return `${name} must be a number from ${min} to ${max}`;
  return n;
}

/** How long show_images waits for a picture made on another computer to reach the hub's copy of the folder. */
const REMOTE_FILE_WAIT_MS = 30_000;

/**
 * A path on another computer as one relative to the session's folder: as it is when relative, or the part after the
 * folder's own `<agent>/<task>` in an absolute one (C:\Users\me\piomio-workspace\<agent>\<task>\render.png).
 */
export function folderRelative(path: string, workspace: string): string | undefined {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  if (!/^([a-zA-Z]:)?[\\/]/.test(path)) return parts.includes("..") ? undefined : parts.join("/");
  const key = basename(workspace);
  const agent = basename(dirname(workspace));
  const at = parts.findIndex((p, n) => p === key && parts[n - 1] === agent);
  const rest = at >= 0 ? parts.slice(at + 1) : [];
  return rest.length && !rest.includes("..") ? rest.join("/") : undefined;
}

/** Resolves once `file` exists, or after `ms`. */
async function arrived(file: string, ms: number): Promise<void> {
  for (const t0 = Date.now(); !existsSync(file) && Date.now() - t0 < ms; ) await new Promise((r) => setTimeout(r, 500));
}

/** `path` (relative to the agent's workspace) as a real file inside it, or an error text. */
function workspaceFile(path: string, workspace: string, root: string): string | { error: string } {
  if (isAbsolute(path)) return { error: `${path}: give the path relative to your workspace` };
  let real: string;
  try {
    real = realpathSync(resolve(workspace, path));
    const inside = (dir: string) => real === dir || real.startsWith(dir + sep);
    if (!inside(realpathSync(workspace)) || !inside(realpathSync(root))) return { error: `${path}: outside your workspace` };
  } catch {
    return { error: `${path}: no such file in your workspace` };
  }
  return statSync(real).isFile() ? real : { error: `${path}: not a file` };
}

/** Largest file send_files puts in the chat. */
const MAX_SEND_BYTES = 200 * 1024 * 1024;
const MAX_SEND_FILES = 10;

export type SessionFolder = (s: { agentId: string; taskId?: string; conversationId: string; machineId?: string }) => { hub: string; there?: string };

type FileCtx = { workspace: string; machineId: string; conversationId?: string; agentId?: string; taskId?: string };

/**
 * Where a file an agent names is on the hub, with the folders it may come from besides the session's working one.
 * A project task works in its worktree, beside its own folder: both are its files. A session on another computer
 * names files there: the hub has a copy of its own folder and of its tasks' folders (file sync), and none of a
 * project's working copy.
 */
async function onHub(
  path: string,
  ctx: FileCtx,
  d: Pick<CoreToolDeps, "sessionFolder">,
  more: string[],
  how: string,
): Promise<{ path: string; more: string[] } | { error: string }> {
  const own = ctx.agentId && ctx.conversationId ? d.sessionFolder?.({ agentId: ctx.agentId, taskId: ctx.taskId, conversationId: ctx.conversationId, machineId: ctx.machineId }) : undefined;
  const apart = !!own && own.hub !== ctx.workspace;
  const folders = apart ? [own!.hub, ...more] : more;
  if (ctx.machineId === "local") return { path, more: folders };
  // Remote absolute paths may name this session OR a task this conversation started. Map to the matching
  // hub folder before waiting; relative paths still belong only to the current session.
  let mapped: string | undefined;
  const relativeInCopy = apart && !/^([a-zA-Z]:)?[\\/]/.test(path);
  if (!relativeInCopy) {
    for (const folder of apart ? folders : [ctx.workspace, ...folders]) {
      const rel = folderRelative(path, folder);
      if (rel) {
        mapped = resolve(folder, rel);
        break;
      }
    }
  }
  if (!mapped) {
    if (apart) return { error: `${path} is in the project's working copy on this computer, which is not copied to the hub. Copy it into your task's own folder${own!.there ? ` (${own!.there})` : ""} and name it by its full path there` };
    return { error: `${path} is not in your workspace or your tasks' folders; ${how}` };
  }
  await arrived(mapped, REMOTE_FILE_WAIT_MS);
  return { path: mapped, more: folders };
}

/** The hub's own folders an agent's files live under: the workspaces, and the worktrees of project tasks. */
const ownRoots = (d: Pick<CoreToolDeps, "workspacesRoot" | "worktreesRoot">): string[] => [d.workspacesRoot, ...(d.worktreesRoot ? [d.worktreesRoot] : [])];

/** `dirs` as real paths; one that does not exist (a task's folder never made, no project yet) is left out. */
function realDirs(dirs: string[]): string[] {
  return dirs.flatMap((dir) => {
    try {
      return [realpathSync(dir)];
    } catch {
      return [];
    }
  });
}

/**
 * A real file in the agent's working folder (its own, or a project task's worktree) or a task folder it started, or
 * an error text (send_files, task_delegate's files).
 */
function ownFile(path: string, workspace: string, roots: string[], more: string[] = []): string | { error: string } {
  let real: string;
  const folders = realDirs([workspace, ...more]);
  const realRoots = realDirs(roots);
  try {
    real = realpathSync(resolve(workspace, path));
  } catch {
    return { error: `${path}: no such file${isAbsolute(path) ? "" : ` in your workspace (${workspace})`}` };
  }
  const inside = (dir: string) => real === dir || real.startsWith(dir + sep);
  if (!folders.some(inside) || !realRoots.some(inside)) return { error: `${path}: outside your workspace and your tasks' folders` };
  const st = statSync(real);
  if (!st.isFile()) return { error: `${path}: not a file` };
  if (st.size > MAX_SEND_BYTES) return { error: `${path}: larger than ${MAX_SEND_BYTES / 1024 / 1024} MB` };
  return real;
}

/** One library item as the agent reads it (English, for the model). */
function libraryLine(it: LibraryItem, n: number): string {
  const bits = [it.mimeType, it.size !== undefined ? formatSize(it.size) : undefined, it.durationSec !== undefined ? `${it.durationSec} s` : undefined].filter(Boolean);
  const who = it.from === "person" ? "from the person" : it.kind === "page" ? "your page" : "sent by you";
  const ref = it.kind === "page" ? `page ${it.pageId}` : it.path ? `ref: ${it.path}` : `url: ${it.src}`;
  const words = it.transcript ? `, says: "${truncate(it.transcript, 160)}"` : it.caption ? `, caption: "${truncate(it.caption, 120)}"` : "";
  return `${n}. [${it.kind}] ${JSON.stringify(truncate(it.name, 120))}${bits.length ? ` (${bits.join(", ")})` : ""}, ${who}, ${it.at.slice(0, 16).replace("T", " ")} UTC${words}; ${ref}`;
}

/**
 * `path` as a `file:` source under the workspaces root, or an error text: relative to the agent's workspace, or an
 * absolute path in it or in `more` (the folders of the tasks this conversation started).
 */
function workspaceImage(path: string, workspace: string, root: string, more: string[] = [], roots: string[] = [root], copy?: (file: string) => string): string | { error: string } {
  let real: string;
  let realRoot: string;
  const folders = realDirs([workspace, ...more]);
  try {
    realRoot = realpathSync(root);
    real = realpathSync(resolve(workspace, path));
  } catch {
    return { error: `${path}: no such file${isAbsolute(path) ? "" : ` in your workspace (${workspace})`}` };
  }
  const inside = (dir: string) => real === dir || real.startsWith(dir + sep);
  if (!folders.some(inside) || !realDirs(roots).some(inside)) return { error: `${path}: outside your workspace and your tasks' folders` };
  const st = statSync(real);
  if (!st.isFile()) return { error: `${path}: not a file` };
  if (!imageTypeOf(real)) return { error: `${path}: not an image (png, jpg, gif, webp, avif, bmp or svg)` };
  if (st.size > MAX_IMAGE_BYTES) return { error: `${path}: larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB` };
  // A project task's worktree is not served to the chat: the picture is copied into the conversation's files.
  if (!inside(realRoot)) return copy ? `file:${copy(real)}` : { error: `${path}: outside your workspace and your tasks' folders` };
  return `file:${relative(realRoot, real).split(sep).join("/")}`;
}

/**
 * A picture an agent names in a tool's input as the chat shows it: `url` (a public http(s) address) as it is, `path`
 * (a file in its workspace or a task folder it started, on another computer once it reached the hub) as
 * `file:<path relative to the workspaces root>`. Or an error for the model. show_images and show_cards.
 */
export async function imageSource(
  it: Record<string, unknown>,
  ctx: FileCtx,
  d: Pick<CoreToolDeps, "workspacesRoot" | "worktreesRoot" | "sessionFolder">,
  more: string[] = [],
): Promise<string | { error: string }> {
  if (typeof it.path === "string" && it.path.trim()) {
    const at = await onHub(it.path.trim(), ctx, d, more, "save the picture there and show it by its path");
    if ("error" in at) return at;
    const owner = ctx.conversationId && ctx.agentId ? { id: ctx.conversationId, agentId: ctx.agentId, taskId: ctx.taskId } : undefined;
    return workspaceImage(at.path, ctx.workspace, d.workspacesRoot, at.more, ownRoots(d), owner && ((file) => copyAttachment(d.workspacesRoot, owner, file).path));
  }
  if (typeof it.url === "string" && it.url.trim()) {
    const u = parseImageUrl(it.url.trim());
    return u ? u.href : { error: "url must be a public http(s) address" };
  }
  return { error: "give url or path" };
}

const text = (t: string, isError = false): ToolResult => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });

/** How many Inbox entries and behind-the-scenes rows inbox_view reads to the agent: the newest. */
const INBOX_VIEW_ROWS = 20;

/** The Inbox as the agent reads it (English, for the model): questions not answered yet, the next digest, what came in, what stayed behind the scenes and why. */
function inboxViewText(n: Notifier): string {
  const tz = n.settings.get().timezone;
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const when = (iso: string) => {
    const p = Object.fromEntries(fmt.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
  };
  // Titles are other runs' words: one quoted line each.
  const quoted = (s: string) => JSON.stringify(truncate(s.replace(/\s+/g, " ").trim(), 120));
  const head = (e: Pick<InboxEntry, "title" | "agentId" | "createdAt">) => `${quoted(e.title)}${e.agentId ? ` from ${n.agentName(e.agentId)}` : ""}, ${when(e.createdAt)}`;
  const why = (b: BehindEntry): string => {
    const reason = b.reason ? ` (${b.reason})` : "";
    if (b.supersededBy) return "replaced by a newer one";
    if (b.kind === "approval") return `an approval push; the approval itself is in the chat${reason}`;
    if (b.digest) return `went into the digest ${quoted(b.digest.title)} (${when(b.digest.createdAt)})${reason}`;
    if (b.waiting) return `waits for the next digest${reason}`;
    if (b.level === "digest") return `went into an earlier digest${reason}`;
    return b.reason ? `silent (${b.reason})` : "silent, just for the record";
  };

  const view = n.inbox({ limit: INBOX_VIEW_ROWS });
  const behind = n.behind({ limit: INBOX_VIEW_ROWS }).slice(0, INBOX_VIEW_ROWS);
  const entries = view.entries.slice(0, INBOX_VIEW_ROWS);
  const lines = [`The user's Inbox (times are ${tz}).`];
  const questions = view.questions.slice(0, INBOX_VIEW_ROWS);
  if (questions.length) lines.push(`Questions waiting for the user's answer (${view.questions.length}):`, ...questions.map((q) => `- ${head(q)}`));
  else lines.push("Questions waiting for the user's answer: none.");
  const next = view.next;
  lines.push(
    !next
      ? "Next digest: nothing waits for it."
      : next.time
        ? `Next digest: at ${next.time}, ${next.count} item(s) waiting.`
        : `Next digest: ${next.count} item(s) waiting; no digest times are set, so it goes out only when asked (digest_now).`,
  );
  if (entries.length) {
    lines.push("Recent entries (newest first):", ...entries.map((e) => `- ${e.kind} ${head(e)}, ${e.unread ? "unread" : "read"}`));
    if (view.hasMore || view.entries.length > entries.length) lines.push("Older entries are not shown.");
  } else lines.push("Recent entries: none.");
  if (behind.length) {
    const more = view.behindCount > behind.length ? `; ${view.behindCount} in all, older ones not shown` : "";
    lines.push(`Behind the scenes (newest first; these did not reach the user${more}):`, ...behind.map((b) => `- ${b.kind} ${head(b)}: ${why(b)}`));
  } else lines.push("Behind the scenes: nothing.");
  return lines.join("\n");
}

/** What a task is about (task_delegate `about`) as the model skill the hub looks for. */
const ABOUT: Record<string, ModelSkill | undefined> = { code: "code", analysis: "reasoning", research: "reasoning", writing: "writing" };

export function registerCoreTools(d: CoreToolDeps): void {
  const reg = (spec: Omit<ToolDescriptor, "owner">, fn: (input: any, ctx: any) => Promise<ToolResult> | ToolResult) =>
    d.registry.register({ ...spec, owner: "core" }, async (input, ctx) => fn(input ?? {}, ctx));

  /**
   * The files an agent names (send_files, task_delegate's `files`) as parts of this conversation's files: a library
   * ref as it is, a file of its working folder copied in. On another computer the file first comes over to the hub.
   */
  async function ownFileParts(list: unknown[], ctx: ToolCallContext): Promise<{ parts: AttachmentPart[]; problems: string[] }> {
    const more = d.startedWorkspaces?.(ctx.conversationId) ?? [];
    const owner = { id: ctx.conversationId, agentId: ctx.agentId, taskId: ctx.taskId };
    const parts: AttachmentPart[] = [];
    const problems: string[] = [];
    for (const [n, raw] of list.entries()) {
      const it = (typeof raw === "string" ? { path: raw } : raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      const label = `file ${n + 1}`;
      const path = typeof it.path === "string" ? it.path.trim() : "";
      if (!path) {
        problems.push(`${label}: give path`);
        continue;
      }
      const name = clip(it.name, 150);
      // Something from the library (the person's file, one sent before): it is in the chat's files already.
      const known = d.library?.({ agentId: ctx.agentId, q: path.split("/").pop(), limit: 500 }).items.find((x) => x.path === path && x.kind !== "page");
      if (known?.path) {
        parts.push({ type: "attachment", path: known.path, name: name ?? known.name, mimeType: known.mimeType ?? mimeOf(known.name), ...(known.size !== undefined ? { size: known.size } : {}) });
        continue;
      }
      const at = await onHub(path, ctx, d, more, "save the file there and send it by its path");
      if ("error" in at) {
        problems.push(`${label}: ${at.error}`);
        continue;
      }
      const r = ownFile(at.path, ctx.workspace, ownRoots(d), at.more);
      if (typeof r !== "string") {
        problems.push(`${label}: ${r.error}`);
        continue;
      }
      try {
        parts.push(copyAttachment(d.workspacesRoot, owner, r, name ?? basename(r)));
      } catch (e: any) {
        problems.push(`${label}: could not copy it (${e?.message ?? e})`);
      }
    }
    return { parts, problems };
  }
  /** How many tasks (and threads) deep the caller already is. */
  const depthOf = (taskId: string | undefined): number => {
    let depth = 0;
    for (let id = taskId; id && depth <= MAX_TASK_DEPTH; id = d.store.getTask(id)?.parentTaskId) depth++;
    return depth;
  };

  reg(
    {
      name: "notify",
      description:
        "Tell the user something proactively. level: silent (log only), digest (goes into the next digest the assistant writes), notify (deliver now: interrupts the user), ask (needs the user's decision). Use sparingly. Write for the person, in their language: the title is the news itself (\"The botanical garden is closed on 2 November\"), not your process (\"Check finished\"); the body says what happened, why it matters and what you suggest. Leave out how you worked (failed sources, HTTP errors, feeds, tool names) unless it changes what they should do.",
      effect: "local-write",
      inputSchema: {
        type: "object",
        properties: {
          level: { type: "string", enum: ["silent", "digest", "notify", "ask"] },
          title: { type: "string", description: "Short headline (≤ 80 chars)" },
          body: { type: "string", description: "Concise details" },
        },
        required: ["level", "title"],
      },
    },
    async (i, ctx) => {
      const task = ctx.taskId ? d.store.getTask(ctx.taskId) : undefined;
      const refused = notifyRefusal(task);
      if (refused) return text(refused);
      const invalid = notifyInputError(i.level, i.title);
      if (invalid) return text(`Nothing was sent: ${invalid}`, true);
      const n = await d.notifier.notify({
        level: i.level,
        title: String(i.title).trim().slice(0, 200),
        body: String(i.body ?? ""),
        agentId: ctx.agentId,
        taskId: ctx.taskId,
        triggerId: task?.triggerId,
        conversationId: ctx.conversationId,
      });
      return text(`Notification recorded (level: ${n.effectiveLevel}${n.reason ? `, ${n.reason}` : ""}).`);
    },
  );

  reg(
    {
      name: "digest_now",
      description:
        "Send the user's digest now instead of waiting for the next digest time: the hub gathers what waits and the default agent writes it. Says how many items went in, or that there was nothing.",
      effect: "local-write",
      inputSchema: { type: "object", properties: {} },
    },
    async () => {
      const n = await d.notifier.flushDigest();
      return text(n ? `The digest is being written from ${n} item(s); it lands in the user's chat in a minute.` : "Nothing waits for a digest: nothing was sent.");
    },
  );

  reg(
    {
      name: "inbox_view",
      description:
        "Read the user's Inbox: questions still waiting for their answer (seen or not), when the next digest goes out and how many items wait for it, the newest entries (reports, digests, alerts, questions) with read state, and what stayed behind the scenes and why (waits for the digest, went into which digest, silent and why, replaced). Read-only.",
      effect: "read",
      inputSchema: { type: "object", properties: {} },
    },
    () => text(inboxViewText(d.notifier)),
  );

  reg(
    {
      name: "task_delegate",
      description:
        "Start a task for an agent (yourself or a teammate): it works on the side, in parallel, while you stay with the user, and its result comes back here as a message. One task per independent piece of work. Returns the task id. For a question or a small request to a teammate, write to them with team_message instead.",
      effect: "local-write",
      inputSchema: {
        type: "object",
        properties: {
          goal: {
            type: "string",
            description:
              "Complete, self-contained instructions: what to do, what done looks like, what to report. Name no folder for the results unless the user did: the task works in its own folder, and the pictures it shows reach this dialog.",
          },
          title: { type: "string", description: "Short title the user sees (≤ 60 chars), in the user's language" },
          files: {
            type: "array",
            maxItems: MAX_SEND_FILES,
            items: { type: "string" },
            description:
              "Files the task needs, handed over with it: paths in your working folder, or refs from library_find. They are put in the task's own folder " +
              "(on another computer too: they come over from the hub), and the task is told where. This is how a file gets to a task on another computer. " +
              "With project: files that are not the project's (a screenshot, a log, a mockup) go with the task beside its worktree, and with its workflow's stages; the project's own files come from its repository.",
          },
          agent: { type: "string", description: "Agent id (default: you). See task_agents." },
          machine: { type: "string", description: "Computer id or name to run on, when the work needs that computer's files, apps or hardware (default: the agent's usual brain). See task_agents." },
          depth: { type: "string", enum: ["fast", "balanced", "deep"], description: "How hard to think: fast for simple errands (a cheap quick model), balanced for everyday work, deep for hard problems (the most capable model, thinking long). The hub picks the brain and model for it." },
          about: { type: "string", enum: ["code", "analysis", "writing", "research", "errand"], description: "What the work is mostly about, so the hub picks a model good at it (code goes to a coding model)." },
          brain: { type: "string", description: "Only to insist on one brain (\"Brains here\" in your instructions); normally leave it to the hub." },
          model: { type: "string", description: "Only when the user named an exact model for this task (\"do it on Opus\"): its id or name. The hub finds the brain that has it; it wins over depth." },
          effort: { type: "string", enum: EFFORT_SCALE, description: "Only when the user said how long to think on this task (\"high effort\"); it wins over depth's effort." },
          project: { type: "string", description: "A project's name or id (see project_list): the task works on its own branch in its own git worktree of that repository, in parallel with the project's other tasks, and goes through the project's workflow." },
          workflow: { type: "string", description: "With project: the workflow's name or id (see project_list); default: the project's default. Stages of the task's own (when no saved workflow fits): project_task_create's `stages`." },
          quick: {
            type: "boolean",
            description:
              "A short errand (a lookup, a quick check, a figure, a short answer: minutes, nothing to keep): the user sees you thinking on it in the chat instead of a task, it stays out of their task list, and its working thread is removed a day after it finished. Leave it off for work with steps, files to keep, or anything long. One that runs past 15 minutes or asks a question becomes an ordinary task by itself.",
          },
        },
        required: ["goal"],
      },
    },
    async (i, ctx) => {
      const agentId = i.agent ? String(i.agent) : ctx.agentId;
      const target = d.agents.get(agentId);
      if (!target) return text(`No agent ${agentId}. See task_agents.`, true);
      // A brain that calls the tool before loading its schema guesses the names: "task" or "instructions" is the goal.
      // A call with none of them starts nothing.
      const given = [i.goal, i.task, i.instructions, i.prompt].find((v) => typeof v === "string" && v.trim());
      if (!given) return text("No task started: give it `goal` (complete, self-contained instructions) and a short `title`.", true);
      i = { ...i, goal: given };
      const brain = typeof i.brain === "string" && i.brain.trim() ? i.brain.trim() : undefined;
      // "codex" stands for the agent's Codex wherever it runs; a brain it does not have is refused with the ones it has.
      const lead = brain ? brainsFor(target, "task", { brain })[0] : undefined;
      if (brain && !target.brains.some((b) => sameBrain(b, lead!))) return text(`${agentId} has no brain ${brain}. Its brains: ${target.brains.join(", ")}.`, true);
      const depth = isThinkingPreset(i.depth) && i.depth !== "auto" ? i.depth : undefined;
      const skill = ABOUT[String(i.about ?? "")];
      const { effort, error: noEffort } = effortOf(i.effort);
      if (noEffort) return text(noEffort, true);
      if (depthOf(ctx.taskId) >= MAX_TASK_DEPTH) return text("Tasks are already nested too deep here: do this part yourself.", true);
      // The same work started again and again on its own waits for the person (repeat-guard.ts).
      if (i.quick !== true) {
        const again = repeatedWork(d.store.db, { conversationId: ctx.conversationId, agentId, title: String(i.title ?? i.goal).slice(0, 200) });
        if (again) return text(repeatedText(again), true);
      }
      let goal = String(i.goal);
      let place: { machineId: string; machineName: string; note?: string; offline?: boolean } | undefined;
      if (i.machine) {
        const p = d.tasks.place(agentId, String(i.machine));
        if ("error" in p) return text(p.error, true);
        place = p;
        if (p.note) goal = `${goal}\n\n${p.note}`;
      }
      // An exact model is its brain's: the one named, else the agent's brain that has it (on the task's computer first).
      let exact: { brain: string; model: string } | undefined;
      if (typeof i.model === "string" && i.model.trim()) {
        const found = await d.modelBrain(i.model.trim(), { agentId, ...(brain ? { brain } : {}), ...(place ? { machine: place.machineId } : {}) });
        if ("error" in found) return text(found.error, true);
        exact = found;
      }
      const thinking: ThinkingChoice = {
        ...(depth ? { preset: depth } : {}),
        ...(brain || exact ? { brain: brain ?? exact!.brain } : {}),
        ...(exact ? { model: exact.model } : {}),
        ...(effort ? { effort } : {}),
        ...(skill ? { skill } : {}),
      };
      // One file given as a plain string is a list of one.
      const files: unknown[] = Array.isArray(i.files) ? i.files : typeof i.files === "string" && i.files.trim() ? [i.files] : [];
      if (files.length > MAX_SEND_FILES) return text(`At most ${MAX_SEND_FILES} files with a task; put the rest in an archive.`, true);
      const handed = files.length ? await ownFileParts(files, ctx) : undefined;
      if (handed?.problems.length) return text(`No task created: its files could not be handed over. ${handed.problems.join("; ")}.`, true);
      if (typeof i.project === "string" && i.project.trim()) {
        if (!d.projectTask) return text("Projects are not available here.", true);
        // Files that are not the project's (a screenshot, a log, a mockup) go with the task, beside its worktree.
        const r = d.projectTask(
          {
            project: i.project,
            goal,
            title: typeof i.title === "string" ? i.title : undefined,
            // No agent named: the workflow's code node's agent, else the caller.
            ...(i.agent ? { agent: agentId } : {}),
            ...(typeof i.workflow === "string" && i.workflow.trim() ? { workflow: i.workflow } : {}),
            ...(Object.keys(thinking).length ? { thinking } : {}),
            ...(handed?.parts.length ? { attachments: handed.parts } : {}),
          },
          ctx,
        );
        return "error" in r ? text(r.error, true) : text(r.text);
      }
      const t = d.createTask({
        agentId,
        goal,
        ...(handed?.parts.length ? { attachments: handed.parts } : {}),
        title: String(i.title ?? String(i.goal).slice(0, 60)),
        parentConversationId: ctx.conversationId,
        parentTaskId: ctx.taskId,
        background: ctx.background,
        createdBy: "agent",
        ...(place ? { machineId: place.machineId } : {}),
        ...(Object.keys(thinking).length ? { thinking } : {}),
        ...(i.quick === true ? { kind: "errand" as const } : {}),
        // Instructions from a session that read outside content may carry it: the task starts marked too.
        ...(ctx.tainted ? { tainted: true } : {}),
      });
      d.attachPart(ctx.conversationId, { type: "task", taskId: t.id });
      const where = place ? ` on ${place.machineName}` : "";
      const how = [thinking.brain, exact?.model, effort ? `${effort} effort` : "", exact ? "" : depth, i.about].filter(Boolean).join(", ");
      // Placed on a computer that is off: it waits for it (tell the user so).
      const wait = place?.offline ? ` ${place.machineName} is offline now: the task starts when it comes online.` : "";
      const errand = i.quick === true ? " A quick errand: the user sees you thinking on it, not a task." : "";
      return text(`Task created: ${t.id} “${t.title}”${where}${how ? ` (${how})` : ""}.${errand}${wait} It is queued; creation does not mean its brain has started. Its questions and result will arrive here as messages.`);
    },
  );

  reg(
    {
      name: "team_message",
      description:
        "Write to a teammate (another agent on the user's team) the way you would write to a colleague: a question, a quick check, a small request. " +
        "They answer in a thread on the side that the user can follow, and their reply comes back here as a message — into your current turn if you are still working — so do not wait for it. " +
        "Writing to the same teammate again continues that thread. For work with steps, use task_delegate.",
      effect: "local-write",
      inputSchema: {
        type: "object",
        properties: {
          to: { type: "string", description: "The teammate's agent id (or name). See task_agents." },
          text: { type: "string", description: "Your message, self-contained: they do not see this conversation" },
        },
        required: ["to", "text"],
      },
    },
    async (i, ctx) => {
      const r = await d.tasks.teammate(String(i.to ?? ""), String(i.text ?? "").slice(0, 8000), {
        agentId: ctx.agentId,
        conversationId: ctx.conversationId,
        taskId: ctx.taskId,
        background: ctx.background,
        tainted: ctx.tainted,
        nest: depthOf(ctx.taskId) < MAX_TASK_DEPTH,
      });
      return text(r.text, !r.ok);
    },
  );

  reg(
    {
      name: "task_agents",
      description: "List your teammates (role, where their brains run, what each is busy with now) for team_message and task_delegate, and the computers tasks can run on.",
      effect: "read",
      inputSchema: { type: "object", properties: {} },
    },
    () => {
      const computers = d.tasks.computers();
      const name = (id: string) => computers.find((c) => c.id === id)?.name ?? id;
      const agents = d.agents.list().map((a) => {
        const where = [...new Set(a.brains.map((b) => name(b.split("@")[1] ?? "local")))].join(", ");
        return `- ${a.id}: ${a.name} — ${a.description}${where ? ` (brains on: ${where})` : ""}`;
      });
      const pcs = computers.map((c) => `- ${c.id}: ${c.name}${c.id === "local" ? " (the hub's own computer)" : ""}, ${c.online ? "online" : "offline"}${c.gpus?.length ? `, GPU: ${c.gpus.join(", ")}` : ""}`);
      const rules = d.rules.list().map((r) => ruleLine(r, name));
      return text(["Agents:", ...agents, "", "Busy now:", ...d.tasks.team(), "", "Computers:", ...pcs, ...(rules.length ? ["", "The user's rules for where work goes:", ...rules] : [])].join("\n"));
    },
  );

  reg(
    {
      name: "work_rule_set",
      description:
        "Save one of the user's standing rules for where work of some kind goes and how it thinks (\"run renders on LEGOSTIN-PC\", \"code goes to Codex\", \"research is for the researcher\", \"the Piomio project: on the MacBook, Opus, high effort\"): every dialog of the team follows it from then on when it starts tasks, " +
        "and the hub applies it to every task before it starts, scheduled runs and channels included (a quick model tells which rules a task falls under). With `id`, changes that rule: give all of its fields again, the ones left out are dropped.",
      effect: "local-write",
      inputSchema: {
        type: "object",
        properties: {
          when: { type: "string", description: "The kind of work, in the user's words (\"rendering, 3D, anything for the GPU\")" },
          machine: { type: "string", description: "Computer id or name such work runs on (its brain there does it)" },
          agent: { type: "string", description: "Agent id or name who does it" },
          brain: { type: "string", description: "Brain it thinks with (\"codex\", \"claude-code\"), only when the user named one" },
          model: { type: "string", description: "Exact model such work thinks with (\"Opus\"), only when the user named one: its id or name. The hub finds the brain that has it." },
          effort: { type: "string", enum: EFFORT_SCALE, description: "How long such work thinks (\"high\"), only when the user said so" },
          id: { type: "string", description: "A rule's id, to change it" },
        },
        required: ["when"],
      },
    },
    async (i) => {
      const when = clip(i.when ?? i.rule, 300);
      if (!when) return text("No rule saved: give `when`, the kind of work in the user's words.", true);
      const computers = d.tasks.computers();
      let machine: string | undefined;
      if (typeof i.machine === "string" && i.machine.trim()) {
        const key = i.machine.trim().toLowerCase();
        const m = computers.find((c) => c.id.toLowerCase() === key || c.name.toLowerCase() === key) ?? computers.find((c) => c.name.toLowerCase().includes(key));
        if (!m) return text(`No computer "${i.machine}". Computers: ${computers.map((c) => `${c.name} (${c.id})`).join(", ")}.`, true);
        machine = m.id;
      }
      let agent: string | undefined;
      if (typeof i.agent === "string" && i.agent.trim()) {
        const key = i.agent.trim().toLowerCase();
        const a = d.agents.get(key) ?? d.agents.list().find((x) => x.name.toLowerCase() === key);
        if (!a) return text(`No agent "${i.agent}". Agents: ${d.agents.list().map((x) => `${x.name} (${x.id})`).join(", ")}.`, true);
        agent = a.id;
      }
      let brain = clip(i.brain, 80);
      const { effort, error: noEffort } = effortOf(i.effort);
      if (noEffort) return text(noEffort, true);
      // A model is its brain's: the rule names both, so the model never lands on a brain that does not have it.
      let model: string | undefined;
      if (typeof i.model === "string" && i.model.trim()) {
        const found = await d.modelBrain(i.model.trim(), { ...(agent ? { agentId: agent } : {}), ...(brain ? { brain } : {}), ...(machine ? { machine } : {}) });
        if ("error" in found) return text(found.error, true);
        ({ brain, model } = found);
      }
      if (!machine && !agent && !brain && !effort) return text("No rule saved: say where such work goes (`machine`, `agent` or `brain`) or how it thinks (`model`, `effort`).", true);
      const id = typeof i.id === "string" && i.id.trim() ? i.id.trim() : undefined;
      const rule = d.rules.set({ id, when, machine, agent, brain, model, effort });
      if (!rule) return text(id ? `No rule ${id}. Rules: ${d.rules.list().map((r) => r.id).join(", ") || "none"}.` : "No rule saved: there are too many already; remove one first.", true);
      const name = (cid: string) => computers.find((c) => c.id === cid)?.name ?? cid;
      return text(`${id ? "Changed" : "Saved"} the rule ${ruleLine(rule, name).slice(2)}. Every dialog of the team follows it from now on, and the hub applies it to each task before it starts.`);
    },
  );

  reg(
    {
      name: "work_rule_remove",
      description: "Drop one of the user's rules for where work goes (task_agents lists them with their ids).",
      effect: "local-write",
      inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    },
    (i) => {
      const gone = d.rules.remove(String(i.id ?? ""));
      if (!gone) return text(`No rule ${String(i.id ?? "")}. Rules: ${d.rules.list().map((r) => `${r.id} (${r.when})`).join(", ") || "none"}.`, true);
      return text(`Removed the rule ${gone.id} (${gone.when}).`);
    },
  );

  reg(
    {
      name: "task_message",
      description:
        "Send a task you started a message right away, even mid-work: the answer to its question, a clarification, a change of plan. A finished task continues with it.",
      effect: "local-write",
      inputSchema: {
        type: "object",
        properties: { taskId: { type: "string" }, text: { type: "string", description: "What the task should know or do" } },
        required: ["taskId", "text"],
      },
    },
    async (i, ctx) => {
      // A brain that calls it before loading its schema guesses the name: "message" or "note" is the text.
      const body = [i.text, i.message, i.note].find((v) => typeof v === "string" && v.trim());
      if (!body) return text("Nothing sent: give `text`, what the task should know or do.", true);
      const r = await d.tasks.message(String(i.taskId), String(body), { agentId: ctx.agentId, conversationId: ctx.conversationId, taskId: ctx.taskId, tainted: ctx.tainted });
      return text(r.text, !r.ok);
    },
  );

  reg(
    {
      name: "task_cancel",
      description: "Stop a task you started (the user changed their mind, or it is no longer needed).",
      effect: "local-write",
      inputSchema: { type: "object", properties: { taskId: { type: "string" } }, required: ["taskId"] },
    },
    (i, ctx) => {
      const r = d.tasks.cancel(String(i.taskId), { agentId: ctx.agentId, conversationId: ctx.conversationId, taskId: ctx.taskId });
      return text(r.text, !r.ok);
    },
  );

  reg(
    {
      name: "task_ask",
      description:
        "Inside a task: ask whoever started it something only they (or the user) can answer. Keep working on what does not depend on it; the answer arrives as a message. " +
        "In a project task, when the choice is the person's to make (behaviour they would notice, something costly to undo, taste) and you can name your own pick, pass `assume` (and `options`): the question goes to the person as a decision, and you go on with your pick at once instead of waiting; if they choose otherwise you are told what to rework.",
      effect: "local-write",
      inputSchema: {
        type: "object",
        properties: {
          question: { type: "string", description: "One clear question, with the options if there are any" },
          options: { type: "array", items: { type: "string" }, description: "2–4 short answers to pick from (a project task's decision)" },
          assume: { type: "string", description: "Your own pick: what you go on with while the person decides (a project task's decision)" },
          why: { type: "string", description: "Why this pick, in one line" },
        },
        required: ["question"],
      },
    },
    async (i, ctx) => {
      if (!ctx.taskId) return text("task_ask works inside a task. In your dialog, ask the user directly.", true);
      const assume = typeof i.assume === "string" ? i.assume.trim() : "";
      const r = await d.tasks.ask(ctx.taskId, String(i.question).slice(0, 2000), assume ? { assume, ...(Array.isArray(i.options) ? { options: i.options.map(String) } : {}), ...(typeof i.why === "string" ? { why: i.why } : {}) } : undefined);
      return text(r.text, !r.ok);
    },
  );

  reg(
    {
      name: "goal_report",
      description:
        "Inside a long goal the person set (/goal): say it is reached (status achieved: it ends, the summary goes to the person) or that you cannot go on without the person (status blocked: they are asked, and the goal goes on with their answer). Without it the goal gets another round after your reply.",
      effect: "local-write",
      inputSchema: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["achieved", "blocked"] },
          summary: { type: "string", description: "achieved: what was done, for the person; blocked: what you need from them, as one clear question" },
        },
        required: ["status", "summary"],
      },
    },
    async (i, ctx) => {
      if (!ctx.taskId) return text("goal_report works only inside a goal (a task the person started with /goal).", true);
      const status = i.status === "blocked" ? "blocked" : "achieved";
      const r = await d.tasks.goal(ctx.taskId, status, String(i.summary ?? "").slice(0, 4000));
      return text(r.text, !r.ok);
    },
  );

  reg(
    {
      name: "task_tell",
      description:
        "Inside a task: tell whoever started it something now, without ending your turn: where the work stands at a real milestone (the person reads it under the task), or your answer when they wrote to you and asked something (it reaches them at once). One or two lines; nobody answers it, so go on with the work. To ask them something, use task_ask.",
      effect: "local-write",
      inputSchema: { type: "object", properties: { text: { type: "string", description: "One or two lines, in the user's language" } }, required: ["text"] },
    },
    async (i, ctx) => {
      if (!ctx.taskId) return text("task_tell works inside a task. In your dialog, just write to the user.", true);
      // A brain that calls it before loading its schema guesses the name: "message" or "note" is the text.
      const body = [i.text, i.message, i.note].find((v) => typeof v === "string" && v.trim());
      const r = await d.tasks.tell(ctx.taskId, String(body ?? "").slice(0, 2000));
      return text(r.text, !r.ok);
    },
  );

  reg(
    {
      name: "task_status",
      description:
        "Look at a task by id: how it stands, the step it is on now, what it last said, its open question and its whole result. For a task you started (or your own) also the tail of its thread: what it wrote, each tool call in a few words, what was written to it. Use it when the user asks how a task is going.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string" },
          last: { type: "number", description: `How many of the thread's newest entries to show (default ${THREAD_LAST}, at most ${THREAD_LAST_MAX})` },
          skip: { type: "number", description: "Leave out this many of the newest entries, to read further back" },
        },
        required: ["taskId"],
      },
    },
    (i, ctx) => {
      const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() && Number.isFinite(Number(v)) ? Number(v) : undefined);
      const r = d.tasks.look(String(i.taskId), { agentId: ctx.agentId, conversationId: ctx.conversationId, taskId: ctx.taskId }, { last: num(i.last), skip: num(i.skip) });
      const out = text(r.text, !r.ok);
      return r.taint ? { ...out, _meta: { taint: true } } : out;
    },
  );

  reg(
    {
      name: "self_recall",
      description:
        "Look into your own other sessions, which are all you: your dialog with the user and the tasks you finished. Without `query`, the latest of both; " +
        "with it, the messages and tasks that mention those words, newest first. Use it whenever somebody (a teammate, the user, a task's starter) asks about " +
        "something you may have said, heard or done elsewhere and this session does not show it: look before you say you do not know. " +
        "task_status then shows a task whole; memory_search and library_find look through what you saved and the files you exchanged.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "One to three words to look for, in the language they were written in (empty: the latest)" },
          limit: { type: "integer", minimum: 1, maximum: RECALL_MAX, description: `How many messages and tasks at most (default ${RECALL_DEFAULT})` },
        },
      },
    },
    (i, ctx) => {
      const limit = typeof i.limit === "number" && Number.isFinite(i.limit) ? i.limit : undefined;
      const r = d.tasks.recall(ctx.agentId, { ...(typeof i.query === "string" && i.query.trim() ? { query: i.query } : {}), ...(limit ? { limit } : {}) });
      const out = text(r.text);
      return r.taint ? { ...out, _meta: { taint: true } } : out;
    },
  );

  reg(
    {
      name: "skill_load",
      description: "Load the full instructions (SKILL.md) of a skill by name. A taught skill may have a script (the answer says so): `script: true` returns its text instead.",
      effect: "read",
      inputSchema: { type: "object", properties: { name: { type: "string" }, script: { type: "boolean", description: "The skill's script instead of its instructions" } }, required: ["name"] },
    },
    (i, ctx) => {
      const name = String(i.name);
      // A skill given to teammates is theirs: the work goes to them. A task following a skill (a trigger's run) has it.
      const agent = d.agents.get(ctx.agentId);
      const follows = ctx.taskId ? d.store.getTask(ctx.taskId)?.skill : undefined;
      if (agent && d.skills.get(name) && !d.skills.has(agent, name, follows)) {
        const who = (d.skills.holders?.get(name) ?? []).map((id) => `${id} (${d.agents.get(id)?.name ?? id})`);
        return text(
          `${name} is not one of your skills${who.length ? `: ${who.join(", ")} ${who.length === 1 ? "has" : "have"} it` : ""}. ` +
            "Ask them with team_message or hand them the work with task_delegate.",
          true,
        );
      }
      const skill = d.skills.get(name);
      const script = skill?.taught ? readSkillScript(skill) : undefined;
      if (i.script === true) {
        return script === undefined ? text(`${name} has no script.`, true) : text(`The script of "${name}" (${SKILL_SCRIPT_FILE}; skill_script_save replaces it):\n${numbered(script)}`);
      }
      const s = d.skills.load(name);
      if (!s) return text(`Skill ${name} not found`, true);
      // The script is the fast way through the skill's steps: said first, so it is tried before a run by hand.
      const has =
        script === undefined
          ? ""
          : `\n\n---\nThis skill has a script (${script.split("\n").length} lines). Run it first: skill_run {name: "${name}", input: {…}} with the Inputs above. ` +
            "It does the steps in one call; where it stops, go on by hand as the instructions say, then fix it with skill_script_save " +
            "(skill_load with script: true shows its text).";
      // A skill taught in an app on a Mac: where it works, and the calls that need no card there.
      const where = d.computer ? boundSkillNote(name, d.skills.machines?.get(name) ?? [], d.computer, d.policyRules?.() ?? []) : "";
      return text(s + has + where);
    },
  );

  reg(
    {
      name: "transcribe_audio",
      description:
        "Turn speech in an audio file from your workspace into text: a voice message the user sent (attachments/…), a recording you downloaded. " +
        "Voice messages usually arrive already transcribed; use this when a note says it could not be done, after speech-to-text was set up, or for other audio. " +
        "Formats: ogg/opus, mp3, m4a, wav, webm, flac, mp4; up to 25 MB.",
      effect: "read",
      inputSchema: { type: "object", properties: { path: { type: "string", description: "Audio file in your workspace, relative to it" } }, required: ["path"] },
    },
    async (i, ctx) => {
      if (ctx.machineId !== "local") return text(`Files on ${ctx.machineId} cannot be transcribed by the hub.`, true);
      if (typeof i.path !== "string" || !i.path.trim()) return text("Give path: the audio file, relative to your workspace.", true);
      const file = workspaceFile(i.path.trim(), ctx.workspace, d.workspacesRoot);
      if (typeof file !== "string") return text(file.error, true);
      if (!d.transcriber?.engine())
        return text(
          "No speech-to-text is set up. Offer the user a Groq API key (free tier, https://console.groq.com/keys) or an OpenAI API key, asked for with secret_request as groq_api_key or openai_api_key, then try again.",
          true,
        );
      try {
        let warning: string | undefined;
        const words = await d.transcriber.transcribe(file, mimeOf(file), (w) => { warning = w; });
        return text([warning, words ? `Transcript: ${words}` : "No speech in the recording."].filter(Boolean).join("\n"));
      } catch (e: any) {
        return text(`Could not transcribe it: ${e?.message ?? e}`, true);
      }
    },
  );

  reg(
    {
      name: "show_choices",
      description:
        "Put quick-reply buttons under your reply when the person picks among a few clear options (how often, which one, yes or no): a tap sends the option's text as their message. " +
        "Ask the question in your reply; keep options short (1–4 words), 2–6 of them, in their language. They can still type anything else.",
      effect: "read",
      availability: "interactive",
      inputSchema: {
        type: "object",
        properties: { options: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 6 } },
        required: ["options"],
      },
    },
    (i, ctx) => {
      const options = (Array.isArray(i.options) ? i.options : []).map((o: unknown) => clip(o, 60)).filter((o: string | undefined): o is string => !!o);
      if (options.length < 2 || options.length > 6) return text("Give 2 to 6 short options.", true);
      d.attachPart(ctx.conversationId, { type: "choices", options });
      return text(`The person sees ${options.length} buttons under your reply; their tap comes back as their message. Do not list the options again as text.`);
    },
  );

  reg(
    {
      name: "show_images",
      description:
        "Show the user pictures right in the chat: one image appears as a card, 2–10 as a swipeable carousel, and they open full screen on click. " +
        "When your reply also goes to the user's phone (Telegram), the images go with it. Use it whenever a picture says more than words: photos of a place or product, " +
        "charts and screenshots you made, search results with images. Each image is either `url` (a public http(s) image address) or `path` " +
        "(an image file: relative to your workspace, or an absolute path in it or in the folder of a task you started; png, jpg, gif, webp, avif, bmp or svg, " +
        "up to 30 MB, a PNG render as it is). On another computer, a file in your task's folder there works too: it reaches the hub in a few seconds. " +
        "Shown inside a task, the images also reach the dialog that started it. Add a short `caption` in the user's language. " +
        "Do not repeat the images as markdown in your text; refer to them in words.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {
          images: {
            type: "array",
            minItems: 1,
            maxItems: MAX_IMAGES,
            items: {
              type: "object",
              properties: {
                url: { type: "string", description: "Public http(s) address of the image" },
                path: { type: "string", description: "Image file: relative to your workspace, or absolute in it or in a task's folder you started" },
                caption: { type: "string", description: "Shown under the image (≤ 200 chars)" },
                alt: { type: "string", description: "What the image shows, for screen readers" },
              },
            },
          },
        },
        required: ["images"],
      },
    },
    async (i, ctx) => {
      const list: unknown[] = Array.isArray(i.images) ? i.images : i.url || i.path ? [i] : [];
      if (!list.length) return text("Give images: [{url} or {path}, …].", true);
      if (list.length > MAX_IMAGES) return text(`At most ${MAX_IMAGES} images at once; split them into several calls.`, true);
      const more = d.startedWorkspaces?.(ctx.conversationId) ?? [];
      const items: ImageItem[] = [];
      const problems: string[] = [];
      for (const [n, raw] of list.entries()) {
        const it = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
        const label = `image ${n + 1}`;
        const src = await imageSource(it, ctx, d, more);
        if (typeof src !== "string") {
          problems.push(`${label}: ${src.error}`);
          continue;
        }
        items.push({ src, ...(clip(it.alt, 300) ? { alt: clip(it.alt, 300) } : {}), ...(clip(it.caption, 200) ? { caption: clip(it.caption, 200) } : {}) });
      }
      if (problems.length) return text(`Nothing shown. ${problems.join("; ")}.`, true);
      const part: MessagePart = { type: "images", items };
      if (d.showToPerson) d.showToPerson(ctx.conversationId, part, ctx.taskId);
      else d.attachPart(ctx.conversationId, part);
      return text(
        `The user now sees ${items.length === 1 ? "the image" : `a carousel of ${items.length} images`} in the chat (and in Telegram, if your reply goes there). ` +
          "Do not paste it again as markdown.",
      );
    },
  );

  reg(
    {
      name: "send_files",
      description:
        "Send the person files right in the chat: a document, a spreadsheet, a PDF, an archive, audio or video you made or found, as a file they can open " +
        "and save on any of their devices (and in Telegram, if your reply goes there). For pictures to look at, show_images is better. " +
        "Each `path` is a file in your workspace (relative, or absolute in it or in the folder of a task you started; on another computer a file there " +
        "reaches the hub in a few seconds), or a `ref` from library_find to send something from before again. Up to 10 files, 200 MB each. " +
        "In a project task its working copy counts as your workspace. To give a file to a task (on this or another computer), name it in task_delegate's `files` instead. " +
        "Everything sent this way stays in your library. Say in your reply what you sent; do not paste the file's contents unless asked.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {
          files: {
            type: "array",
            minItems: 1,
            maxItems: MAX_SEND_FILES,
            items: {
              type: "object",
              properties: {
                path: { type: "string", description: "A file in your workspace, or a library ref" },
                name: { type: "string", description: "The name the person sees (default: the file's own)" },
              },
              required: ["path"],
            },
          },
        },
        required: ["files"],
      },
    },
    async (i, ctx) => {
      const list: unknown[] = Array.isArray(i.files) ? i.files : typeof i.path === "string" ? [i] : [];
      if (!list.length) return text("Give files: [{path}, …].", true);
      if (list.length > MAX_SEND_FILES) return text(`At most ${MAX_SEND_FILES} files at once; split them into several calls.`, true);
      const { parts, problems } = await ownFileParts(list, ctx);
      if (problems.length) return text(`Nothing sent. ${problems.join("; ")}.`, true);
      for (const part of parts) {
        if (d.showToPerson) d.showToPerson(ctx.conversationId, part, ctx.taskId);
        else d.attachPart(ctx.conversationId, part);
      }
      const names = parts.map((p) => (p.type === "attachment" ? p.name : "")).join(", ");
      return text(`The person now has ${parts.length === 1 ? "the file" : `${parts.length} files`} in the chat (${names}), and in Telegram if your reply goes there. They stay in your library.`);
    },
  );

  reg(
    {
      name: "library_find",
      description:
        "Look through your library: every file the person sent you or you sent them (photos, videos, voice notes, documents), the pictures you showed " +
        "and the pages you made, from your dialog, your tasks and your group chats, newest first. Use it when the person means something from before " +
        "(\"the contract I sent last week\", \"that photo of the receipt\", \"the page with the plan\") or asks what they have sent you. " +
        "`query`: words from the name, caption or what a voice note says (any language, as written); `kind`: media (photos and videos), audio " +
        "(voice notes and audio), file (documents and other files) or page. Then open a file in your workspace with library_open, send it again with " +
        "send_files {path: ref}, or show a page with page_show. The person sees the same library in the app (the Library button in your chat).",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Words to look for (empty: everything, newest first)" },
          kind: { type: "string", enum: LIBRARY_KINDS },
          limit: { type: "integer", minimum: 1, maximum: 50, description: "How many items (default 20)" },
        },
      },
    },
    (i, ctx) => {
      if (!d.library) return text("The library is not available on this hub.", true);
      const kind = LIBRARY_KINDS.includes(i.kind) ? (i.kind as LibraryKind) : undefined;
      const limit = Number.isInteger(i.limit) ? Math.max(1, Math.min(50, i.limit)) : 20;
      const query = typeof i.query === "string" ? i.query.trim().slice(0, 200) : "";
      const page = d.library({ agentId: ctx.agentId, kind, q: query || undefined, limit });
      if (!page.items.length) return text(query ? `Nothing in your library matches "${query}"${kind ? ` among ${kind}` : ""}. Try other words or no query.` : "Your library is empty: nothing was sent in your chats yet.");
      const lines = page.items.map((it, n) => libraryLine(it, n + 1));
      if (page.more) lines.push(`(more, older items: ask with a narrower query or kind)`);
      return text(lines.join("\n"));
    },
  );

  reg(
    {
      name: "library_open",
      description:
        "Put files from your library (refs from library_find) into your working folder, to read or work on them with your file tools: a document the " +
        "person sent in another chat or a task, a photo from last week. Returns each file's path in your workspace. Up to 10 at once.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: { refs: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 10 } },
        required: ["refs"],
      },
    },
    (i, ctx) => {
      if (!d.library) return text("The library is not available on this hub.", true);
      const refs: string[] = (Array.isArray(i.refs) ? i.refs : typeof i.ref === "string" ? [i.ref] : []).filter((r: unknown): r is string => typeof r === "string" && !!r.trim()).map((r: string) => r.trim());
      if (!refs.length) return text("Give refs from library_find.", true);
      if (refs.length > 10) return text("At most 10 files at once.", true);
      const lines: string[] = [];
      for (const ref of refs) {
        if (ref.startsWith("page ") || ref.startsWith("page:")) {
          lines.push(`- ${ref}: a page; read it with page_read and show it with page_show`);
          continue;
        }
        const it = d.library({ agentId: ctx.agentId, q: ref.split("/").pop(), limit: 500 }).items.find((x) => x.path === ref);
        if (!it?.path) {
          lines.push(`- ${ref}: not in your library (use a ref exactly as library_find gives it)`);
          continue;
        }
        const [f] = forSession([{ type: "attachment", path: it.path, name: it.name, ...(it.mimeType ? { mimeType: it.mimeType } : {}), ...(it.size !== undefined ? { size: it.size } : {}) }], d.workspacesRoot, ctx.workspace);
        lines.push(f.path ? `- ${ref}: ${f.path}` : `- ${ref}: the file is no longer there`);
      }
      const remote = ctx.machineId !== "local" ? "\nThey come over to this computer from the hub: if one is not there yet, wait a few seconds and look again." : "";
      return text(`In your working folder:\n${lines.join("\n")}${remote}`);
    },
  );

  reg(
    {
      name: "user_location",
      description:
        "Where the user is now, as their phone reports it (when they share their location in the Piomio app): the point, how exact it is, " +
        "the place's name and when it was reported. Use it for \"near me\", directions from where they are (show_map with an icon \"user\" marker as " +
        "the first stop), local time and weather questions. Your [You now] block already names the place when it is known.",
      effect: "read",
      inputSchema: { type: "object", properties: {} },
    },
    () => {
      const l = d.userLocation?.();
      if (!l) return text("Unknown: the user's phone does not share their location. They can turn it on in the Piomio app, on the Hub tab.");
      const ago = Math.max(0, Math.round((Date.now() - Date.parse(l.at)) / 60_000));
      return text(
        [
          `lat ${l.lat}, lon ${l.lon}${l.accuracyM !== undefined ? ` (within ${l.accuracyM} m)` : ""}`,
          l.place ? `Place: ${l.place}` : "",
          `Reported ${ago < 1 ? "just now" : ago < 120 ? `${ago} min ago` : `${Math.round(ago / 60)} h ago`} (${l.at}) by the phone “${l.deviceName}”.`,
        ]
          .filter(Boolean)
          .join("\n"),
      );
    },
  );

  reg(
    {
      name: "show_map",
      description:
        "Show the user an interactive OpenStreetMap map right in the chat: places with symbols and short notes, and a route through them " +
        "(walking, driving and cycling routes follow real roads and paths, with length and time). The user can zoom, open it full screen, " +
        "tap a place in the list under the map, and open the place or the route in Apple Maps, Google Maps, Yandex Maps or 2GIS. When your reply " +
        "also goes to Telegram, the map goes with it as a location pin. Use it for places, addresses, \"where is…\" questions, things to see or eat " +
        "nearby, meeting points, directions and plans for a day. Coordinates are WGS84 decimal degrees. Without zoom the map fits everything; zoom 3 is " +
        "a continent, 10 a city, 15 streets, 18 buildings.",
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {
          lat: { type: "number", minimum: -90, maximum: 90, description: "Latitude of the centre (default: the middle of the markers)" },
          lon: { type: "number", minimum: -180, maximum: 180, description: "Longitude of the centre" },
          zoom: { type: "integer", minimum: 1, maximum: 19 },
          title: { type: "string", description: "Shown under the map, e.g. the place name or what the route is (≤ 120 chars)" },
          markers: {
            type: "array",
            maxItems: MAX_MARKERS,
            description: "Places to show; without markers the centre gets one",
            items: {
              type: "object",
              properties: {
                lat: { type: "number" },
                lon: { type: "number" },
                label: { type: "string", description: "The place's name (≤ 120 chars)" },
                note: { type: "string", description: "One line under the name: address, hours, why it is worth it (≤ 200 chars)" },
                icon: { type: "string", enum: [...MAP_ICONS], description: "What the place is; \"user\" marks where the user is" },
              },
              required: ["lat", "lon"],
            },
          },
          route: {
            type: "object",
            description: "A route through the markers",
            properties: {
              mode: { type: "string", enum: ["walk", "drive", "bike", "transit"], description: "transit draws straight lines; the user opens it in a maps app for times" },
              stops: { type: "array", items: { type: "integer", minimum: 0 }, description: "Marker indexes in route order (default: all markers in order)" },
            },
            required: ["mode"],
          },
        },
      },
    },
    async (i, ctx) => {
      const rawMarkers: unknown[] = Array.isArray(i.markers) ? i.markers : [];
      if (rawMarkers.length > MAX_MARKERS) return text(`At most ${MAX_MARKERS} markers.`, true);
      const markers: MapMarker[] = [];
      for (const [n, raw] of rawMarkers.entries()) {
        const m = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
        const mlat = coord(m.lat, `markers[${n}].lat`, -90, 90);
        const mlon = coord(m.lon, `markers[${n}].lon`, -180, 180);
        if (typeof mlat === "string" || typeof mlon === "string") return text([mlat, mlon].filter((x) => typeof x === "string").join("; "), true);
        if (m.icon !== undefined && !MAP_ICONS.includes(m.icon as MapIcon)) return text(`markers[${n}].icon must be one of: ${MAP_ICONS.join(", ")}`, true);
        const label = clip(m.label, 120);
        const note = clip(m.note, 200);
        markers.push({ lat: mlat, lon: mlon, ...(label ? { label } : {}), ...(note ? { note } : {}), ...(m.icon ? { icon: m.icon as MapIcon } : {}) });
      }
      // The centre: given, or the middle of the markers.
      const given = i.lat !== undefined && i.lat !== null;
      if (!given && !markers.length) return text("Give lat and lon, or markers.", true);
      const middle = (vs: number[]) => Math.round(((Math.min(...vs) + Math.max(...vs)) / 2) * 1e6) / 1e6;
      const lat = given ? coord(i.lat, "lat", -90, 90) : middle(markers.map((m) => m.lat));
      const lon = given ? coord(i.lon, "lon", -180, 180) : middle(markers.map((m) => m.lon));
      if (typeof lat === "string" || typeof lon === "string") return text([lat, lon].filter((x) => typeof x === "string").join("; "), true);
      let zoom: number | undefined;
      if (i.zoom !== undefined && i.zoom !== null) {
        const z = coord(i.zoom, "zoom", 1, 19);
        if (typeof z === "string") return text(z, true);
        zoom = Math.round(z);
      }

      let route: MapRoute | undefined;
      let routeNote = "";
      if (i.route && typeof i.route === "object") {
        const r = i.route as Record<string, unknown>;
        const mode = r.mode as RouteMode;
        if (!["walk", "drive", "bike", "transit"].includes(mode)) return text("route.mode must be walk, drive, bike or transit.", true);
        const stops = Array.isArray(r.stops) ? r.stops.map(Number) : markers.map((_, n) => n);
        if (stops.some((n) => !Number.isInteger(n) || n < 0 || n >= markers.length)) return text(`route.stops are marker indexes from 0 to ${markers.length - 1}.`, true);
        if (stops.length < 2) return text("A route needs at least two markers to go through.", true);
        const points = stops.map((n) => [markers[n].lat, markers[n].lon] as [number, number]);
        route = { mode, stops, path: points };
        if (mode === "transit") routeNote = " The transit route is drawn straight between the stops; the user can open it in a maps app for times.";
        else {
          const found = d.route ? await d.route(mode, points) : { error: "routing is off" };
          if ("error" in found) routeNote = ` No road route (${found.error}): the line is straight between the stops.`;
          else {
            route = { ...route, path: found.path, distanceM: found.distanceM, durationS: found.durationS };
            routeNote = ` Route: ${(found.distanceM / 1000).toFixed(1)} km, about ${Math.max(1, Math.round(found.durationS / 60))} min.`;
          }
        }
      }

      const title = clip(i.title, 120);
      d.attachPart(ctx.conversationId, {
        type: "map",
        lat,
        lon,
        ...(zoom !== undefined ? { zoom } : {}),
        ...(title ? { title } : {}),
        ...(markers.length ? { markers } : {}),
        ...(route ? { route } : {}),
      });
      return text(`The user now sees the map${title ? ` “${title}”` : ""} in the chat (and a location pin in Telegram, if your reply goes there).${routeNote}`);
    },
  );

  reg(
    {
      name: "vault_list",
      description: "List vault items (ids, names, types, non-secret hints). Never returns secret values. Pass `vault://<id>` to tools that accept secrets.",
      effect: "read",
      inputSchema: { type: "object", properties: {} },
    },
    () => {
      const items = d.vault.list();
      if (!items.length) return text("The vault is empty.");
      return text(
        `Vault: ${d.vault.state()}\n` +
          items.map((m) => `- vault://${m.id} (${m.type}) “${m.name}”${Object.keys(m.hints).length ? ` ${JSON.stringify(m.hints)}` : ""}${m.scope.revealToModel ? " [readable: vault_reveal]" : ""}`).join("\n"),
      );
    },
  );

  reg(
    {
      name: "vault_reveal",
      description: "Read the fields of a vault item that the user explicitly allowed to show to the model (revealToModel). Other items are refused.",
      effect: "read",
      inputSchema: { type: "object", properties: { ref: { type: "string" } }, required: ["ref"] },
    },
    (i, ctx) => {
      const id = String(i.ref).replace(/^vault:\/\//, "");
      const meta = d.vault.getMeta(id);
      if (!meta) return text(`No vault item vault://${id}`, true);
      if (!meta.scope.revealToModel) return text("This item may not be shown to the model. Pass the vault:// reference to tools instead.", true);
      const fields = d.vault.access(id, { actor: `agent:${ctx.agentId}`, agentId: ctx.agentId, tool: "vault_reveal" });
      return text(JSON.stringify(fields, null, 2));
    },
  );
}
