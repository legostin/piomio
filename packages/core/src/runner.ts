// Session runner: turns user messages, delegated tasks and trigger runs into brain sessions.
// Handles brain selection and fallback, streaming into messages, tasks, deferred approvals and recovery.

import { taskBrains, taskPlacement } from "./task-routing.ts";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import type { LibraryQuery } from "./library.ts";
import type { AgentDef, Approval, BrainEvent, BrainSessionOptions, ImageItem, BrainTurn, Conversation, LibraryItem, Machine, Message, MessagePart, Project, OutboundMedia, OutboundMessage, SecretRequest, Task, TaskStatus, ThinkingChoice, ToolResult, WorkKind, WorkRule } from "@piomio/shared";
import { replyText, replyContext, bound, brainSpeed, brainsFor, expandBrains, formatBrainRef, goalLimit, GOAL_ROUNDS, homeRefs, newId, nowIso, onMachine, onMachines, parseBrainRef, resolveThinking, RpcCodes, RpcError, sameBrain, stageNeedsWorktree, taskThinking, thinkingFor, truncate, UNRESTRICTED_PROFILE, workKind } from "@piomio/shared";
import { cardBrief, cardCaption } from "./cards.ts";
import { MAX_SYNC_FILE_BYTES } from "@piomio/replica";
import { confinement } from "./native-permissions.ts";
import type { PersonAnswer, Unanswered } from "./native-questions.ts";
import { foldersOn, localFolders } from "./agent-folders.ts";
import { NATIVE_PERMISSION_TOOL } from "./tools/native-permission.ts";
import type { Config } from "./config.ts";
import type { Store, SessionRow } from "./store.ts";
import type { Settings } from "./settings.ts";
import type { AgentRegistry } from "./agents.ts";
import type { BrainRegistry, BrainHandle } from "./brains.ts";
import type { SkillIndex } from "./skills.ts";
import type { HookRegistry } from "./hooks.ts";
import type { Notifier } from "./notifier.ts";
import type { ChannelRegistry } from "./channels.ts";
import type { AuditLog } from "./audit.ts";
import type { EventBus } from "./bus.ts";
import type { Redactor } from "./vault/redact.ts";
import type { ToolGateway } from "./tools/gateway.ts";
import { NO_STANDING_YES, type ApprovalService } from "./approvals.ts";
import { detailOfTool, stepOfTool, type MachineActivityFeed } from "./activity.ts";
import { stepLine, threadLines } from "./task-thread.ts";
import { needOf, route, skillOfGoal, type Route } from "./model-router.ts";
import type { EgressProxy } from "./egress.ts";
import { urlsIn, type EgressGiven, type EgressGuard } from "./policy/egress.ts";
import { markdownPictures, textLinks, type Pictures } from "./policy/pictures.ts";
import { previewOf } from "./policy/previews.ts";
import { DEFAULT_BRAIN_EGRESS } from "./settings.ts";
import { briefingNote, buildSystemPrompt, dispatchBrief, goalPrompt, taskEnding, type PromptContext } from "./prompt.ts";
import { fingerprint, lifePlan, nextBase, type LifePlan } from "./session-life.ts";
import { conversationSpend, recordSpend } from "./spend.ts";
import { humanFailure } from "./notifier.ts";
import { agentName } from "./agents.ts";
import { errorText, hubLocale, LocalizedError, t, type Locale } from "./i18n.ts";
import { captureNote, type CaptureResult, type SecretIntake } from "./secrets.ts";
import { imageTypeOf, readWorkspaceImage } from "./media.ts";
import { BrainImages, saveBrainImage } from "./brain-images.ts";
import { clockTime, TurnClock } from "./clock.ts";
import { newestNoteAt, signalsBlock } from "./signals/notes-context.ts";
import type { NoteQuery, NoteRow } from "./signals/store.ts";
import { busy, situation, TASK_STATE } from "./situation.ts";
import type { UserLocations } from "./user-location.ts";
import { attachmentNote, forSession, isSpeech, SPEECH_NOT_SET_UP, type AttachmentPart, type SessionFile } from "./attachments.ts";
import { MAX_AUTO_TRANSCRIBE_SEC, type Transcriber } from "./transcribe.ts";
import { firstSpeakers, groupTurn, groupTurnText, handOff, MAX_HANDOFFS, USER_LABEL } from "./group-chat.ts";
import { localComputerName } from "./pairing.ts";
import { cardKind, delivered, deliveredNote, recap, type NotificationPart } from "./continuity.ts";
import { recallText, recentWork, RECALL_MESSAGES, RECALL_TASKS, RECENT_MESSAGES, RECENT_TASKS, RECENT_TASKS_MS, type OwnWork } from "./own-work.ts";
import { brainOfModel, NO_RULE, parseRuleAnswer, ruleChoice, ruled, ruleLine, rulesPrompt, WorkRules } from "./work-rules.ts";
import type { QuickModel } from "./bare-ask.ts";
import { heardParts, type HeardPrefix } from "./speech/interruption.ts";
import { runSkillScript } from "./skill-scripts.ts";
import type { Habits } from "./habits/index.ts";
import type { Projects } from "./projects/index.ts";
import { pipelineLine, SHIP_CARD, WorkflowEngine } from "./projects/workflow.ts";
import { TaskBudgets } from "./projects/budget.ts";
import { projectFlaky } from "./projects/stats.ts";
import type { GoalEngine } from "./goals/engine.ts";
import { ReviewStore } from "./projects/reviews.ts";
import { readSkillScript } from "./taught-skills.ts";
import { SCRIPT_BRAIN, SCRIPT_RUN_MARK, scriptHandover, scriptMissing, scriptNoteIn, scriptStarted, scriptValue, scriptWaiting, scriptWords } from "./script-runs.ts";

export interface RunnerDeps {
  config: Config;
  store: Store;
  settings: Settings;
  agents: AgentRegistry;
  brains: BrainRegistry;
  skills: SkillIndex;
  hooks: HookRegistry;
  notifier: Notifier;
  channels: ChannelRegistry;
  audit: AuditLog;
  bus: EventBus;
  redactor: Redactor;
  gateway: ToolGateway;
  /** What a tainted session may open on the web without a review: the brains' own fetches and inputs feed it (policy/egress.ts). */
  egressGuard?: EgressGuard;
  /** Which pictures the hub may fetch when the person sees them: the replies' words decide theirs (policy/pictures.ts). */
  pictures?: Pictures;
  approvals: ApprovalService;
  egress: EgressProxy;
  /** Claude Code-format plugin dirs to pass to Claude Code sessions. */
  claudePluginDirs: () => string[];
  machineName: (machineId: string) => string | undefined;
  /** The paired computers (task_delegate's `machine`). */
  machines?: () => Machine[];
  canonicalMachine?: (id: string) => string;
  /** When this hub leads in its primary replica's place: the machine that serves the primary's computer (Cluster.homeMachine). */
  homeMachine?: () => string | undefined;
  /** The CLI's own connections the person turned on for this brain on its computer (brain-connections.ts). */
  connections?: (ref: string) => string[];
  /** The id an agent's binding (AgentDef.machines) names the hub's own computer by: its replica id in a cluster, else "local". */
  here?: () => string;
  /** Projects (projects/): a project task works on its own branch in its own worktree on the project's computer. */
  projects?: () => Projects | undefined;
  /** Agents' goals (goals/engine.ts): their sessions' budget and what an explore goal's session may do. */
  goals?: () => GoalEngine | undefined;
  /** The agents' libraries (library.ts): what a review's attachments point at. */
  library?: (q?: LibraryQuery) => { items: LibraryItem[] };
  /** The quick model that says which of the team's work rules a task falls under, before its first run (work-rules.ts). */
  quick?: QuickModel;
  /** The journal of the person's requests (habits/index.ts): told when a dialog's turn is over and when a script ran with no model. */
  habits?: Pick<Habits, "turnEnded" | "used">;
  /** The kinds of brain the brain plugins and the computers offer: one of those not connected now may come back. */
  brainKinds?: () => string[];
  /** The hub's own computer's graphics cards (set by the hub once it has read them). */
  gpus?: () => string[] | undefined;
  /** Turns in progress by machine, for the machines block (set by the hub). */
  activity?: MachineActivityFeed;
  /** Where the user is, when their phone shares it. */
  locations?: UserLocations;
  /** An agent's trigger notes (signals/store.ts notes), for the `[Signals]` block; none while the engine is off. */
  signalNotes?: (q: NoteQuery) => NoteRow[];
  secrets: SecretIntake;
  /** First-run setup (set by the hub): keeps messages written while no brain works and adds the prompt section. */
  setup?: {
    hold(conversationId: string, agentId: string, prompt: string, opts: { replyChannel?: string; quote?: string; attachments?: AttachmentPart[]; speech?: Record<string, string> }): void;
    promptBlock(agentId: string): Promise<string | undefined>;
  };
  /** Speech to text for voice messages (set by the hub). */
  transcriber?: Transcriber;
  /**
   * The names of every tool there is now (set by the hub). A plugin turned on or off changes them, and the session's
   * next turn reopens it, resuming the same conversation: a CLI brain reads the tool list only when it starts.
   */
  toolNames?: () => string;
  /**
   * The hub's own commands (commands.ts, set by the hub): "/task …", "/brain" are answered before the model sees the
   * message; "done" when nothing more is to happen, else the prompt the turn gets instead of the person's words.
   */
  commands?: { run(conv: Conversation, text: string, opts: { channel?: string }): Promise<{ done: true } | { prompt: string } | undefined> };
  /** The group chat is in the archive (groups-state.ts, set by the hub): it takes no message and starts no turn. */
  groupArchived?: (conversationId: string) => boolean;
}

/** What the web UI passes as the channel of a typed message (not a registered channel). */
const WEB_CHANNEL = "web";

interface TurnOpts {
  /** Busy-chat inputs picked up by this queued turn. */
  inputMessageIds?: string[];
  task?: Task;
  /** The channel the user's message came from: the reply goes back there. */
  replyChannel?: string;
  /** The user's words typed in the web UI, quoted when the reply is mirrored to the channels. */
  quote?: string;
  /** The member who answers (group chats; default: the conversation's agent). */
  agentId?: string;
  /** The files came with the task from the agent that started it (task_delegate's `files`), not from the person. */
  handed?: boolean;
  /** Files that came with the user's message: the brain gets their paths and a note. */
  attachments?: AttachmentPart[];
  /** Voice notes without a transcript, by path: why (the note tells the agent). */
  speech?: Record<string, string>;
  /** Group chats: the user message this round answers, and why the member has the floor if not addressed by it. */
  group?: { triggerId?: string; floorNote?: string };
  /** The input carries outside content (a tainted task's result, a tainted teammate's message): mark the session first. */
  taint?: boolean;
  /** The user's message the reply answers (shown above it): a task's report when the dialog moved on since the request. */
  replyTo?: { messageId: string; text: string };
  /** The input is the user's own words (not a system note): plugins may learn from it (turn.context). */
  fromUser?: boolean;
  /**
   * Just what the person typed or said in this input, without what the hub put around it (the message they answered,
   * a channel's note, a command's expansion). Absent when the words are not theirs: a tapped button, a picked card.
   */
  words?: string;
  /** A look the agent takes on its own (tellQuietly): its reply shows only if it has something to say. */
  quiet?: boolean;
}

/** A voice note: the person's own speech (an audio file they sent is not). */
const isVoiceNote = (p: AttachmentPart) => p.kind === "voice";

/** What the person said in a message's voice notes, where it has become words. */
function spokenWords(parts: AttachmentPart[]): string[] {
  return parts.flatMap((p) => (isVoiceNote(p) && p.transcript?.trim() ? [p.transcript.trim()] : []));
}

/** User messages waiting for the conversation's next turn. */
interface Pending {
  messageId: string;
  prompt: string;
  /** TurnOpts.words of this message. */
  words?: string;
  /** The message is the person's own: what they said in its voice notes is their words too, once it is words. */
  spoken?: boolean;
  attachments: AttachmentPart[];
  replyChannel?: string;
  quote?: string;
}

/** Who writes to a teammate (team_message): the agent, where it writes from, and whether it may start a nested thread. */
export interface TeamSender {
  agentId: string;
  conversationId: string;
  taskId?: string;
  background: boolean;
  tainted: boolean;
  /** False when tasks are nested too deep here to start one more thread (continuing one is fine). */
  nest: boolean;
}

interface Live {
  handle: BrainHandle;
  brainRef: string;
  /** The conversation starts in this brain session: its first model call is the base of its size (session-life.ts). */
  newLife?: boolean;
  /** The model and effort it thinks with now (the router's choice for its last turn). */
  model?: string;
  effort?: string;
  /** Opened with nothing limiting its brain (BrainSessionOptions.unrestricted): see Runner.limitsBack. */
  unrestricted?: boolean;
}

/** Before a message in a live session that the hub moved to another model (model-router.ts). */
const MODEL_SWITCH_NOTE = "(The hub chose another model for this message; that is internal: do not mention it.)";

export interface TurnResult {
  text: string;
  /** Just the final answer, without the narration around tool calls: what the channels get. */
  answer?: string;
  error?: string;
  /**
   * Why it could not start, when the hub knows: "no-brain", none of the agent's brains is set up; "brain-offline", they
   * are set up but none is connected now (a task waits for them).
   */
  errorCode?: "no-brain" | "brain-offline";
  /** The brain's process died or broke the turn off (not a limit): a task tries again. */
  broken?: boolean;
  limited?: { resetAt?: string };
  awaitingApproval: boolean;
  /** The assistant message the turn wrote (its last one, when messages joined the turn). */
  messageId?: string;
  /** Channels whose messages joined the turn: they get the reply too. */
  channels?: string[];
  /** It did not start: its project task is over its budget, and the turn is kept for the person's go (projects/budget.ts). */
  overBudget?: boolean;
}

/** A turn streaming in a conversation: more input can join it. */
interface ActiveTurn {
  sessionId: string;
  handle: BrainHandle;
  row: SessionRow;
  /** Close the reply so far and go on in a new message (after the message that just joined). */
  split(): void;
  /** Words the hub adds to the reply for the agent (a question its CLI put to the person). */
  say(text: string): void;
  /** Change the parts of the message being written (a card that was answered goes or rests). */
  rework(change: (parts: MessagePart[]) => MessagePart[]): void;
  /** Where this turn's reply goes besides the web UI, and whether it is a quiet look (never sent on). */
  replyChannel?: string;
  quiet?: boolean;
  channels: Set<string>;
  voiceInterrupt(heard: Map<string, number>): boolean;
  flush(): void;
  voiceInterrupted?: boolean;
  stopped?: boolean;
}

/** Tasks still going: what the starter's turns list as open. */
const OPEN_TASK: TaskStatus[] = ["queued", "running", "waiting_approval", "waiting_input", "paused", "interrupted"];
/** How much of what the person wrote in a finished task's thread its starter is told. */
const ADDED_CHARS = 1000;

/** Harness built-in tools whose results come from the outside world. */
const NATIVE_SOURCE_TOOLS = /^(WebFetch|WebSearch|web_search|fetch)$/i;
/**
 * A tool of one of the CLI's own connections (brain-connections.ts): the brains name them `mcp__<server>__<tool>`, the
 * hub's own tools by their bare names. Whatever such a tool returns came from outside, as a hub MCP tool's result does.
 */
const CONNECTION_TOOL = /^mcp__/;
const MAX_TASK_CONCURRENCY = 4;
/** How long the quick model has to say which work rules a task falls under, its wait in line included. */
const RULES_MS = 30_000;
const RULES_SYSTEM = "You classify a piece of work against a list of rules and answer exactly in the form the message asks for, in text only.";
/** An errand (Task kind "errand") still going this long after it was made is an ordinary task: the person sees it in the list. */
export const ERRAND_MINUTES = 15;
/** How long a finished errand's thread stays (for its agent to look back, or to see what went wrong) before it goes. */
export const ERRAND_KEEP_HOURS = 24;
/** How often finished errands are looked for. */
const ERRAND_SWEEP_MS = 10 * 60_000;
/** Messages to teammates from one conversation since the user last wrote there: more is agents talking among themselves. */
const MAX_TEAM_MESSAGES = 6;
/** A thread answered this recently still continues when the agent writes to the same teammate again. */
const THREAD_FRESH_MS = 60 * 60_000;
/** Settings key: agent id → when the user last changed that agent's brains. */
const BRAINS_CHANGED_KEY = "brainsChangedAt";
/** What plugins may add before one turn's input (turn.context), in characters. */
const MAX_TURN_CONTEXT = 12_000;
/** The person's files up to this size a machine fetches from the hub before the turn (BrainTurn.files); bigger ones come with file sync. */
const FETCH_NOW_BYTES = 50 * 1024 * 1024;
/** Workspace images a channel gets inline with one reply, in all. */
const MAX_INLINE_MEDIA_BYTES = 40 * 1024 * 1024;
/** Words before a text delta read again for its pictures: an image whose address the delta finishes (2048 at most). */
const PICTURE_OVERLAP = 4200;
/** A task whose brain broke its turn off tries again this many times. */
const MAX_BROKEN_RETRIES = 3;

/**
 * How long a task waits for its brains when none is connected (the computer asleep, a plugin restarting), and how often
 * it looks again: longer for a task placed on a computer (or an agent bound to computers), which waits for it to come online.
 * `dialogMs`: how long a turn in a dialog waits for them, its status line in the chat, before it says it cannot start.
 */
export interface TaskWaits {
  brainMs: number;
  machineMs: number;
  everyMs: number;
  dialogMs: number;
}

/** A dialog's turn waiting for its brains to connect: its status line, and how it is woken (brains came, Stop). */
interface BrainWait {
  key: string;
  conversationId: string;
  /** The brain it waits for ("brain@machine"), once it waits. */
  where?: string;
  since?: number;
  shown?: boolean;
  wake?: () => void;
  interrupted?: boolean;
}

/** How often a waiting dialog looks again at its brains when nothing announced a change (a host that stopped answering). */
const LOOK_AGAIN_MS = 10_000;
/** A group chat's member waits for its brains at most this long: the round goes on with the next one after it. */
const GROUP_WAIT_MS = 2 * 60_000;

/** A brain's host that went away under the call (its connection closed or timed out): not the brain failing. */
function connectionLost(e: unknown): boolean {
  return e instanceof RpcError && (e.code === RpcCodes.Closed || e.code === RpcCodes.Timeout);
}

export class SessionRunner {
  d: RunnerDeps;
  private live = new Map<string, Live>();
  private queues = new Map<string, Promise<unknown>>();
  private activeTurns = new Map<string, ActiveTurn>();
  /** By conversation: the question a brain's CLI put to the person and waits on (askPerson). */
  private questions = new Map<string, { messageId?: string; text: string; askedAt: string; options: string[]; settle: (a: PersonAnswer | Unanswered) => void; done: Promise<void> }>();
  private voiceContext = new Map<string, string>();
  private runningTasks = new Set<string>();
  private brainLoad = new Map<string, number>();
  /** Turns waiting for a busy brain: woken when any brain's turn ends. */
  private freed = new Set<() => void>();
  /** By conversation: user messages written while a turn runs, which reach the agent together as its next turn. */
  private pending = new Map<string, Pending[]>();
  /** Input preparation/steering is serial too: slow transcription must not reorder later text. */
  private inputs = new Map<string, Promise<void>>();
  /** When each live session last got the current time (clock.ts). */
  private clock = new TurnClock();
  /** The `[You now]` block each live session saw last (situation.ts). */
  private seen = new Map<string, string>();
  /** The `at` of the newest trigger note each live session was shown (`[Signals]`). */
  private seenSignals = new Map<string, { at: string; ids: string[] }>();
  /** What each session was shown of its agent's other work (`[Your recent work]`): when it last looked, and the messages and tasks by id. */
  private seenWork = new Map<string, { at: string; ids: Set<string> }>();
  private timer?: NodeJS.Timeout;
  private kickoff?: NodeJS.Timeout;
  private streamingMessage = new Map<string, string>(); // conversationId -> messageId
  private turning = new Map<string, number>(); // conversationId -> turns in progress
  /** Dialogs whose session is being opened ahead of the person's message (warm()). */
  private warming = new Map<string, Promise<unknown>>();
  /** Sessions opened ahead that start without the history: their first turn gets the recap. */
  private freshAhead = new Set<string>();
  /** Group chats: the member answering now, then the ones waiting (while a round runs). */
  private floors = new Map<string, string[]>();
  /** Group chats: bumped by Stop, so rounds started or queued before it end. */
  private groupEpoch = new Map<string, number>();
  /** Group chats: `${conversationId}|${agentId}` -> user messages up to this moment were shown to the member. */
  private groupSeen = new Map<string, string>();
  /** Goals whose agent called goal_report "achieved" in the turn running now: the summary, their result. */
  private reached = new Map<string, string>();
  /**
   * What the person wrote in the thread of a finished task, taking it up again, by task: its starter reads it on the
   * task's line among its open tasks and with the new result. In memory: after a restart the result comes plain.
   */
  private added = new Map<string, string[]>();
  /** Tasks that could not run for now (brains not connected, a broken turn): since when, and how many broken turns. */
  private waiting = new Map<string, { since: number; broken: number; off?: boolean; machines?: string }>();
  waits: TaskWaits = { brainMs: 30 * 60_000, machineMs: 24 * 60 * 60_000, everyMs: 60_000, dialogMs: 30 * 60_000 };
  /** Dialog turns waiting for their brains, by their status line's key. */
  private brainWaits = new Map<string, BrainWait>();
  /** Stopped (the hub stops, or another replica leads): turns end without writing why, the leader carries on. */
  private stopped = false;
  /** The team's rules for where work goes: in every dialog's instructions. */
  readonly rules: WorkRules;
  /** Timers that look at the tasks again when one waiting is due (cleared on stop, like the others). */
  private wakes = new Set<NodeJS.Timeout>();

  /** Project tasks' workflows (projects/workflow.ts): the stages after and around a task's own turns. */
  readonly flows: WorkflowEngine;
  /** What project tasks may spend, and their stop at that cap (projects/budget.ts). */
  readonly budget: TaskBudgets;
  /** What the person checks on project tasks (projects/reviews.ts). */
  readonly reviews: ReviewStore;

  constructor(deps: RunnerDeps) {
    this.d = deps;
    this.reviews = new ReviewStore(deps.store.db, deps.bus);
    this.flows = new WorkflowEngine({
      store: deps.store,
      projects: () => deps.projects?.(),
      approvals: deps.approvals,
      audit: deps.audit,
      agentName: (id) => this.agentLabel(id),
      hasAgent: (id) => !!deps.agents.get(id) && !deps.agents.isArchived(id),
      computerName: (id) => this.computerName(id),
      codeTurn: (task, text) => this.flowTurn(task, text),
      stageTask: (parent, o) =>
        this.createTask({
          agentId: o.agentId,
          goal: o.goal,
          title: o.title,
          parentTaskId: parent.id,
          background: false,
          createdBy: "agent",
          kind: "stage",
          projectId: parent.projectId,
          branch: parent.branch,
          // A node on another computer than the project's: that computer, the task's worktree there.
          worktree: o.worktree ?? parent.worktree,
          ...(o.machineId ? { machineId: o.machineId } : {}),
          ...(o.thinking ? { thinking: o.thinking } : {}),
          ...(parent.tainted ? { tainted: true } : {}),
          // The files the task was handed (a screenshot of the bug, a log) are its stages' too.
          ...this.handedFiles(parent),
        }),
      cancelTask: (id) => void this.cancelTask(id),
      prepareWorkspace: (task) => this.prepareFlowWorkspace(task),
      reviews: this.reviews,
      quick: () => this.d.quick,
      // The worker's turn that prepares a gate's review: written into its conversation, run after what runs there now.
      // The gate's question waits until the page is there: the turn's end is the engine's, not a question to the person.
      reviewTurn: (writer, text) => this.flowTurn(writer.flow ? (this.d.store.updateTask(writer.id, { question: undefined }) ?? writer) : writer, text),
      evidence: () => {
        const projects = deps.projects?.();
        return projects ? { store: deps.store, projects, library: (q) => deps.library?.(q) ?? { items: [] } } : undefined;
      },
      reportDone: (task) => this.reportTaskDone(task),
      reportReviewing: (task) => this.reportReviewing(task),
      notifyStopped: async (task, question) =>
        void await this.d.notifier.notify({ level: "notify", wait: true, title: t("workflow.stoppedTitle", { title: task.title }), body: question, agentId: task.agentId, taskId: task.id }),
      spent: (conversationId, since) => conversationSpend(this.d.store.db, conversationId, since),
      tainted: (task) => this.flowTainted(task),
      // Checks that flaked in two or more of the project's recent tasks: a red there runs again before it counts.
      flaky: (projectId) => projectFlaky({ store: deps.store }, projectId),
    });
    // The engine's own queue for a task's flow (private there): what the budget and the overlaps write goes through it too.
    const flowLock = <T,>(id: string, fn: () => T): Promise<T> => this.flows.locked(id, fn);
    this.budget = new TaskBudgets({
      store: deps.store,
      bus: deps.bus,
      audit: deps.audit,
      project: (id) => deps.projects?.()?.get(id),
      lock: flowLock,
      codeEnded: (id, r) => this.flows.codeTurnEnded(id, r),
      stageEnded: (id, r) => this.flows.stageTaskEnded(id, r),
      startTurn: (task, prompt, opts) => this.keptTurn(task, prompt, opts as TurnOpts | undefined),
      requeue: (id) => {
        const now = this.d.store.getTask(id);
        if (now?.status !== "running" || this.flows.owns(now) || !now.flow || now.flow.at >= now.flow.stages.length || this.isRunning(now.conversationId) || this.runningTasks.has(id)) return;
        this.d.store.updateTask(id, { status: "queued" });
        setImmediate(() => this.scheduleTasks());
      },
      notify: (task, question) => void this.d.notifier.notify({ level: "notify", wait: true, title: t("workflow.stoppedTitle", { title: task.title }), body: question, agentId: task.agentId, taskId: task.id }).catch(() => {}),
    });
    deps.projects?.()?.overlap.attach({ store: deps.store, lock: flowLock, steer: (task, text) => this.steerInto(task.conversationId, text) });
    this.rules = new WorkRules(deps.settings, () => deps.bus.emit("settings.updated", { keys: ["workRules"] }));
    deps.approvals.onDeferredApproved = (a) => this.onDeferredApproved(a);
    deps.approvals.onBlockedAllowed = (a) => this.onBlockedAllowed(a);
    deps.approvals.onDeferredDenied = (a) => this.onDeferredDenied(a);
    deps.bus.on("approval.created", (a: Approval) => this.attachApprovalPart(a));
    deps.bus.on("approval.asked", (a: Approval) => this.attachApprovalPart(a));
    deps.bus.on("approval.resolved", (a: Approval) => this.updateApprovalPart(a));
    deps.secrets.onResolved = (r, how) => this.onSecretResolved(r, how);
    // Brains or computers came (or went): the dialogs waiting for them look again.
    for (const ev of ["brains.updated", "machine.updated"] as const) deps.bus.on(ev, () => this.wakeBrainWaits());
  }

  // ---------- lifecycle ----------

  start(): void {
    this.stopped = false;
    this.d.store.failStreamingMessages();
    this.endTerminalLeftovers();
    // A card that never got into a chat (asked outside a turn by an older hub, or on another replica) gets one now.
    for (const a of this.d.approvals.list(["pending"], 200)) if (!this.hasApprovalPart(a)) this.attachApprovalPart(a);
    // A project task whose workflow is past its own turn (a review, a script, shipping) goes on in the engine instead.
    for (const t of this.d.store.listTasks({ status: ["running", "waiting_approval", "interrupted"], limit: 1000 })) if (!this.flows.owns(t)) this.d.store.updateTask(t.id, { status: "queued" });
    this.flows.start();
    this.flows.resume();
    this.timer = setInterval(() => {
      this.scheduleTasks();
      this.d.projects?.()?.overlap.sweep();
      this.tidyErrands();
      this.sweepApprovals();
    }, 15_000);
    this.timer.unref();
    this.kickoff = setTimeout(() => this.scheduleTasks(), 1000).unref();
  }

  /**
   * Cards nobody answered: one reminder after an hour (after quiet hours, when the hour ran out in them), and an end
   * after settings.approvalExpireHours.
   */
  sweepApprovals(): void {
    const s = this.d.settings.get();
    // A reminder that would not be heard (quiet hours) or not be sent (the agent's alerts for the hour are used up) is
    // not spent: it goes out with the first sweep after, if the card still waits.
    const { remind, expired } = this.d.approvals.sweep(s.approvalExpireHours, { holdReminders: (a) => !!this.d.notifier.held({ agentId: a.agentId }) });
    // Cards one task (or one turn) asked together are reminded of together: one push, not one per card.
    const together = new Map<string, Approval[]>();
    for (const a of remind) together.set(a.taskId ?? a.conversationId, [...(together.get(a.taskId ?? a.conversationId) ?? []), a]);
    for (const [first, ...rest] of together.values()) {
      const title = rest.length ? t("notify.awaitingApprovals", { n: rest.length + 1 }) : t("notify.awaitingApproval");
      const body = [first, ...rest].map((a) => a.summary).join("\n");
      void this.d.notifier.notify({ level: "notify", kind: "approval", title, body, agentId: first.agentId, taskId: first.taskId }).catch(() => {});
    }
    // The person hears once which request ran out (a network card has its own end and says so itself).
    for (const a of expired) {
      if (a.ask?.kind === "network") continue;
      void this.d.notifier.notify({ level: "notify", title: t("notify.approvalExpired"), body: a.summary, agentId: a.agentId, taskId: a.taskId }).catch(() => {});
    }
  }

  /**
   * Project tasks of the old terminal sessions (tasks.terminal_id, unused since) that waited after their CLI's turn with
   * nothing asked: the hub could not tell finished from asked, so they hung. They end done with what they had.
   */
  private endTerminalLeftovers(): void {
    const rows = this.d.store.db
      .prepare("select id, result from tasks where project_id is not null and terminal_id is not null and status = 'waiting_input' and (question is null or question = '')")
      .all() as Array<{ id: string; result: string | null }>;
    for (const r of rows) this.d.store.updateTask(r.id, { status: "done", result: r.result || t("projects.endedWithoutTerminal") });
  }

  /** Turns running now (a replica hands the lead over once they are done). */
  /** Agents' turns running now; with a machine, those whose brain runs on it (its update would cut them off). */
  busyTurns(machineId?: string): number {
    if (!machineId) return this.activeTurns.size;
    const canon = (id: string) => this.d.canonicalMachine?.(id) ?? id;
    const want = canon(machineId);
    let n = 0;
    for (const a of this.activeTurns.values()) if (canon(parseBrainRef(a.row.brainRef).machineId) === want) n++;
    return n;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.flows.stop();
    this.wakeBrainWaits();
    // Both timers go before the hub closes the database: a hub stopped within a second of starting would otherwise query a closed db.
    clearInterval(this.timer);
    clearTimeout(this.kickoff);
    for (const w of this.wakes) clearTimeout(w);
    this.wakes.clear();
    await Promise.all([...this.live.keys()].map((id) => this.closeLive(id)));
  }

  /**
   * The agent has limits again (it left UNRESTRICTED_PROFILE): its brains that run with none stop now. A turn in one is
   * stopped as by the person's stop; an idle one closes. Their next turn opens a session with the limits (its stamp
   * changed with the agent).
   */
  limitsBack(agentId: string): void {
    for (const [id, l] of [...this.live]) {
      if (!l.unrestricted) continue;
      const row = this.d.store.getSession(id);
      if (row && row.agentId !== agentId) continue;
      const turn = row ? this.activeTurns.get(row.conversationId) : undefined;
      if (turn && turn.row.id === id) this.interrupt(row!.conversationId);
      else void this.closeLive(id);
    }
  }

  /** Close a live brain session and revoke its egress grant. */
  private async closeLive(id: string): Promise<void> {
    const l = this.live.get(id);
    this.live.delete(id);
    this.d.egress.revokeOwner(`brain:${id}`);
    this.clock.forget(id);
    this.seen.delete(id);
    // seenSignals stays: a resumed session must not be shown the same notes again.
    await l?.handle.close().catch(() => {});
  }

  // ---------- public entry points ----------

  /** A user message arrived (web, Telegram, ...). Returns the stored user message. */
  /**
   * `context`: lines for the model only, before the user's words (a channel's "forwarded from…", "in reply to…").
   * `byHub`: the hub wrote the text for a button the person tapped; it is their message, not their words.
   */
  async userMessage(
    conversationId: string,
    text: string,
    opts: { channel?: string; attachments?: AttachmentPart[]; replyTo?: string; context?: string; onCapture?: (c: CaptureResult) => void; choice?: number; byHub?: boolean } = {},
  ): Promise<Message> {
    const conv = this.d.store.getConversation(conversationId);
    if (!conv) throw new LocalizedError("conversation.notFound");
    // An agent in the archive sleeps: its dialog takes nothing until it comes back.
    if (conv.kind !== "group" && this.d.agents.isArchived(conv.agentId)) {
      throw new LocalizedError("agent.archivedChat", { name: this.agentLabel(conv.agentId) }, 409);
    }
    // So does a group chat in the archive.
    if (conv.kind === "group" && this.d.groupArchived?.(conv.id)) throw new LocalizedError("group.archivedChat", { title: conv.title }, 409);
    // Resolve on the server: clients send only an id, never a trusted quote or author.
    const original = opts.replyTo !== undefined ? this.d.store.getMessage(opts.replyTo) : undefined;
    if (opts.replyTo !== undefined && (!original || original.conversationId !== conversationId || original.role === "system" || original.status === "streaming" || original.quiet)) {
      throw new LocalizedError("message.invalidReply", undefined, 400);
    }
    const replyPart: Extract<MessagePart, { type: "reply_to" }> | undefined = original ? {
      type: "reply_to", messageId: original.id, text: replyText(original), author: original.agentId ? this.agentLabel(original.agentId) : original.role === "user" ? "User" : this.agentLabel(conv.agentId),
    } : undefined;
    // Secrets come out first: message hooks, the stored message and the model only see vault:// references.
    const cap = this.d.secrets.capture(text, conversationId, "user");
    if (cap.stored.length || cap.withheld || cap.refused) opts.onCapture?.(cap);
    text = cap.text;
    const hooked = await this.d.hooks.run("message.in", { conversationId, text, channel: opts.channel }, (p, r) =>
      r.block ? { blocked: r.block } : r.text !== undefined ? { ...p, text: r.text } : p,
    );
    const attachments = opts.attachments ?? [];
    const parts: MessagePart[] = [...(replyPart ? [replyPart] : []), ...(text || !attachments.length ? [{ type: "text" as const, text }] : []), ...attachments];
    // The person's own pictures are theirs to show, and their links' cards too.
    if (text) this.d.pictures?.trust([...markdownPictures(text), ...textLinks(text)]);
    const msg = this.d.store.addMessage({ conversationId, role: "user", parts, status: "complete", channel: opts.channel });
    if (cap.withheld) this.d.store.addMessage({ conversationId, role: "system", parts: [{ type: "error", message: t("secrets.withheld") }], status: "complete" });
    if (cap.refused) this.d.store.addMessage({ conversationId, role: "system", parts: [{ type: "error", message: t("secrets.refused") }], status: "complete" });
    if (hooked.blocked) {
      this.d.store.addMessage({ conversationId, role: "system", parts: [{ type: "error", message: t("message.blocked", { reason: hooked.blocked }) }], status: "complete" });
      return msg;
    }
    // Just the answer to a secret card whose tool call is still waiting: that call carries on, no new turn.
    if (cap.answered?.waited && text.trim() === `vault://${cap.answered.request.vaultId}`) return msg;
    const note = captureNote(cap);
    // The hub's own commands ("/brain", "/task …") are answered here; "/schedule …" goes on as a request to the agent.
    const command = await this.d.commands?.run(conv, hooked.payload.text, { channel: opts.channel });
    if (command && "done" in command) return msg;
    // The answer to a question the brain's CLI is waiting on (askPerson): it goes back as that call's result and the
    // turn goes on from there, so it is neither more input for the turn nor a turn of its own.
    if (!attachments.length && hooked.payload.text.trim() && this.answerQuestion(conversationId, hooked.payload.text.trim(), opts)) return msg;
    const expanded = command?.prompt ?? this.d.skills.expandCommand(hooked.payload.text) ?? hooked.payload.text;
    const voiceContext = this.voiceContext.get(conversationId);
    this.voiceContext.delete(conversationId);
    const prompt = [replyPart ? replyContext(replyPart) : undefined, opts.context?.trim(), voiceContext, note ? `${expanded}\n\n${note}` : expanded].filter(Boolean).join("\n");
    // The person's own words, when that is what the message is: not a tapped button or a picked card, not a text the
    // hub wrote for their tap, not a message that came with a note of the hub's or a channel's (it may be forwarded),
    // not a command. What they said in its voice notes joins what they typed once it is words.
    const mine = opts.choice === undefined && !opts.byHub && !opts.context && expanded === hooked.payload.text;
    const own: Pick<Pending, "words" | "spoken"> = mine ? { ...(hooked.payload.text.trim() ? { words: hooked.payload.text } : {}), ...(attachments.some(isVoiceNote) ? { spoken: true } : {}) } : {};
    // From the web UI: the user's words travel with a mirrored reply, so the phone shows the exchange.
    const fromWeb = !opts.channel || opts.channel === WEB_CHANNEL;
    const files = attachments.length ? { attachments } : {};
    if (conv.kind === "group") {
      if (this.isRunning(conversationId)) this.inputStatus(msg.id, "queued");
      this.startGroupRound(conv, hooked.payload.text, prompt, msg.id, { replyAgentId: original?.agentId ?? (original?.role === "assistant" ? conv.agentId : undefined), replyChannel: opts.channel, ...files });
      return msg;
    }
    const quote = [text, ...attachments.map((a) => `📎 ${a.name}`)].filter(Boolean).join("\n");
    const reply = { replyChannel: opts.channel, ...(fromWeb ? { quote } : {}) };
    const task = conv.taskId ? this.d.store.getTask(conv.taskId) : undefined;
    // A turn is running here: the message joins it and the brain takes it at its next step (voice notes become words
    // first). A brain that cannot take it, or a turn that ended meanwhile, gets it as the next turn.
    // The person's own words in the thread answer what was asked of them: a goal's question, a wait for the person.
    // A workflow's gate (or red stage) keeps its question: the engine reads those words and decides.
    if (task?.question && (task.kind === "goal" || !this.d.store.taskAsksStarter(task.id)) && !this.flows.takesWords(task)) this.answered(task);
    if (task || this.activeTurns.has(conversationId) || this.isRunning(conversationId) || this.inputs.has(conversationId)) {
      this.inputStatus(msg.id, "sending");
      const previous = this.inputs.get(conversationId) ?? Promise.resolve();
      const input = previous.then(async () => {
        const files: Pick<TurnOpts, "attachments" | "speech"> = attachments.length ? await this.transcribeParts(msg.id, attachments) : {};
        const said = [own.words, ...(own.spoken ? spokenWords(files.attachments ?? []) : [])].filter(Boolean).join("\n");
        if (await this.steerInto(conversationId, prompt, { ...reply, ...files, ...(said ? { words: said } : {}), fromUser: true })) {
          this.inputStatus(msg.id, "steered");
          if (task) this.added.get(task.id)?.push(truncate(quote, ADDED_CHARS));
          return;
        }
        this.inputStatus(msg.id, "queued");
        if (task) {
          const mode = await this.wakeTask(task, prompt, { ...reply, ...files, fromUser: true, inputMessageIds: [msg.id] });
          if (mode === "cancelled") this.inputStatus(msg.id, "failed");
        } else this.queueUserTurn(conv, { messageId: msg.id, prompt, attachments: files.attachments ?? [], ...own, ...reply });
      }).catch(() => { this.inputStatus(msg.id, "failed"); });
      this.inputs.set(conversationId, input);
      void input.finally(() => { if (this.inputs.get(conversationId) === input) this.inputs.delete(conversationId); });
      return this.d.store.getMessage(msg.id) ?? msg;
    }
    this.queueUserTurn(conv, { messageId: msg.id, prompt, attachments, ...own, ...reply });
    return msg;
  }

  /** Update persisted UI metadata without replacing transcripts or the user's words. */
  private inputStatus(messageId: string, state: Extract<MessagePart, { type: "input_status" }>["state"], onlyExisting = false): void {
    const m = this.d.store.getMessage(messageId);
    if (!m || (onlyExisting && !m.parts.some((p) => p.type === "input_status"))) return;
    this.d.store.updateMessage(messageId, { parts: [...m.parts.filter((p) => p.type !== "input_status"), { type: "input_status", state }] });
  }

  /**
   * A user message for the conversation's next turn. Messages written in a row while a turn runs (or before the next
   * one starts) reach the agent together, as one turn: people clarify in several short messages. Voice notes become
   * words first, in the queue: the turn waits for them, later messages wait for the turn.
   */
  private queueUserTurn(conv: Conversation, item: Pending): void {
    const waiting = this.pending.get(conv.id);
    if (waiting) {
      waiting.push(item);
      return;
    }
    const batch = [item];
    this.pending.set(conv.id, batch);
    void this.enqueue(conv.id, async () => {
      if (this.pending.get(conv.id) === batch) this.pending.delete(conv.id);
      const attachments: AttachmentPart[] = [];
      const speech: Record<string, string> = {};
      const said: string[] = [];
      for (const b of batch) {
        if (b.words) said.push(b.words);
        if (!b.attachments.length) continue;
        const files = await this.transcribeParts(b.messageId, b.attachments);
        attachments.push(...files.attachments);
        Object.assign(speech, files.speech);
        if (b.spoken) said.push(...spokenWords(files.attachments));
      }
      const quote = batch.flatMap((b) => (b.quote ? [b.quote] : [])).join("\n");
      const words = said.join("\n");
      return this.runTurn(conv, batch.map((b) => b.prompt).join("\n\n"), {
        inputMessageIds: batch.map((b) => b.messageId),
        fromUser: true,
        ...(words ? { words } : {}),
        replyChannel: batch[0].replyChannel,
        ...(quote ? { quote } : {}),
        ...(attachments.length ? { attachments, speech } : {}),
      });
    }).catch(() => { for (const b of batch) this.inputStatus(b.messageId, "failed", true); });
  }

  /** More input for the turn running in the conversation: true when its brain took it (the reply goes on there). */
  private async steerInto(conversationId: string, text: string, opts: Pick<TurnOpts, "replyChannel" | "attachments" | "speech" | "taint" | "fromUser" | "words"> = {}): Promise<boolean> {
    const a = this.activeTurns.get(conversationId);
    if (!a || a.stopped) return false;
    // Outside content joining the turn marks its session before the brain can read it.
    if (opts.taint) this.markTainted(a.row);
    // What plugins add for this input (the memories that matter now), as for a turn of its own.
    const conv = this.d.store.getConversation(conversationId);
    const agent = this.d.agents.get(a.row.agentId);
    if (conv && agent) {
      const extra = await this.turnContext(a.row, conv, agent, a.row.taskId ? this.d.store.getTask(a.row.taskId) : undefined, text, opts);
      if (this.activeTurns.get(conversationId) !== a) return false;
      if (extra) text = `${extra}\n\n${text}`;
    }
    if (!(await a.handle.steer(this.turnInput(a.row, text, opts)).catch(() => false))) {
      if (a.voiceInterrupted) {
        this.d.habits?.turnEnded(conversationId, true);
        a.stopped = true;
        void a.handle.interrupt();
      }
      return false;
    }
    if (this.activeTurns.get(conversationId) === a) {
      a.split();
      if (opts.replyChannel && opts.replyChannel !== WEB_CHANNEL) a.channels.add(opts.replyChannel);
    }
    return true;
  }

  /** Voice notes and audio files in a user message become words: stored on the parts (the chat shows them), and why not when they cannot. */
  private async transcribeParts(messageId: string, parts: AttachmentPart[]): Promise<{ attachments: AttachmentPart[]; speech: Record<string, string> }> {
    const speech: Record<string, string> = {};
    const todo = parts.filter((p) => isSpeech(p) && p.transcript === undefined);
    if (!todo.length) return { attachments: parts, speech };
    const t = this.d.transcriber;
    if (!t?.engine()) {
      for (const p of todo) speech[p.path] = SPEECH_NOT_SET_UP;
      return { attachments: parts, speech };
    }
    const root = join(this.d.config.dataDir, "workspaces");
    const out: AttachmentPart[] = [];
    for (const p of parts) {
      if (!todo.includes(p)) out.push(p);
      else if (p.durationSec !== undefined && p.durationSec > MAX_AUTO_TRANSCRIBE_SEC) {
        speech[p.path] = "not transcribed: longer than 10 minutes (transcribe_audio can do it if the user wants)";
        out.push(p);
      } else {
        try {
          out.push({ ...p, transcript: await t.transcribe(join(root, p.path), p.mimeType) });
        } catch (e: any) {
          speech[p.path] = `could not transcribe it: ${e?.message ?? e}`;
          out.push(p);
        }
      }
    }
    const done = new Map(out.filter((p) => p.transcript !== undefined).map((p) => [p.path, p.transcript!]));
    const m = done.size ? this.d.store.getMessage(messageId) : undefined;
    if (m) this.d.store.updateMessage(m.id, { parts: m.parts.map((p) => (p.type === "attachment" && done.has(p.path) ? { ...p, transcript: done.get(p.path) } : p)) });
    return { attachments: out, speech };
  }

  // ---------- group chats ----------

  /** A group's members that are still on the team (not deleted, not asleep in the archive), in order (the lead first), with their names. */
  private groupMembers(conv: Conversation): Array<{ id: string; name: string }> {
    const out: Array<{ id: string; name: string }> = [];
    for (const id of conv.members ?? [conv.agentId]) {
      const a = this.d.agents.get(id);
      if (a && !this.d.agents.isArchived(id)) out.push({ id, name: agentName(a, hubLocale()) });
    }
    return out;
  }

  /** The member answering in a group chat right now, then the ones waiting for their turn. */
  floor(conversationId: string): string[] {
    return this.floors.get(conversationId) ?? [];
  }

  private setFloor(conversationId: string, queue: string[] | undefined): void {
    if (queue?.length) this.floors.set(conversationId, queue);
    else this.floors.delete(conversationId);
    this.d.bus.emit("conversation.activity", { conversationId, running: this.isRunning(conversationId) });
  }

  /** The user wrote in a group: the members it mentions answer one after another (or the lead), in the conversation queue. */
  private startGroupRound(conv: Conversation, text: string, prompt: string, triggerId: string, opts: { replyChannel?: string; attachments?: AttachmentPart[]; replyAgentId?: string }): void {
    const epoch = this.groupEpoch.get(conv.id) ?? 0;
    const speakers = firstSpeakers(text, this.groupMembers(conv), opts.replyAgentId);
    void this.enqueue(conv.id, () => this.runGroupRound(conv.id, epoch, speakers, prompt, triggerId, opts));
  }

  private async runGroupRound(
    conversationId: string,
    epoch: number,
    speakers: string[],
    prompt: string,
    triggerId: string,
    opts: { replyChannel?: string; attachments?: AttachmentPart[]; speech?: Record<string, string> },
  ): Promise<void> {
    const stopped = () => (this.groupEpoch.get(conversationId) ?? 0) !== epoch;
    if (stopped()) { this.inputStatus(triggerId, "failed", true); return; }
    this.inputStatus(triggerId, "started", true);
    if (opts.attachments?.length) opts = { ...opts, ...(await this.transcribeParts(triggerId, opts.attachments)) };
    const queue = [...speakers];
    const handedBy = new Map<string, string>();
    let handoffs = 0;
    let prev: string | undefined;
    // One "running" for the whole round: the sidebar and the composer do not flicker between members.
    this.setTurning(conversationId, 1);
    try {
      while (queue.length && !stopped()) {
        const conv = this.d.store.getConversation(conversationId);
        if (!conv) break;
        const members = this.groupMembers(conv);
        const agentId = queue.shift()!;
        // Left the group (or the team) meanwhile; and nobody speaks twice in a row unless the user named them.
        if (!members.some((m) => m.id === agentId) || (agentId === prev && !speakers.includes(agentId))) continue;
        this.setFloor(conversationId, [agentId, ...queue]);
        const from = handedBy.get(agentId);
        const fromName = from ? (members.find((m) => m.id === from)?.name ?? from) : undefined;
        const r = await this.runTurn(conv, prompt, {
          ...opts,
          agentId,
          fromUser: !fromName,
          group: { triggerId, floorNote: fromName ? `[System] ${fromName} handed the floor to you. It is your turn to reply in the group.` : undefined },
        });
        prev = agentId;
        if (stopped() || (r.error && !r.text)) continue;
        const next = handOff(queue, agentId, r.answer ?? r.text, members, MAX_HANDOFFS - handoffs);
        handoffs += next.added.length;
        for (const id of next.added) handedBy.set(id, agentId);
        queue.splice(0, queue.length, ...next.queue);
      }
    } finally {
      this.setFloor(conversationId, undefined);
      this.setTurning(conversationId, -1);
    }
  }

  /** A member's turn text: what it has not seen in the group yet, then the user's message or why it is its turn. */
  private groupText(conv: Conversation, agent: AgentDef, prompt: string, opts: TurnOpts, newBrain: boolean): string {
    const key = `${conv.id}|${agent.id}`;
    const names = new Map(this.groupMembers(conv).map((m) => [m.id, m.name]));
    const name = (id: string | undefined) => (id ? (names.get(id) ?? (this.d.agents.get(id) ? agentName(this.d.agents.get(id)!, hubLocale()) : id)) : USER_LABEL);
    const turn = groupTurn({
      messages: this.d.store.listMessages(conv.id, { limit: 60 }),
      agentId: agent.id,
      name,
      prompt,
      triggerId: opts.group?.triggerId,
      floorNote: opts.group?.floorNote,
      seenUserUpTo: this.groupSeen.get(key),
    });
    if (turn.seenUserUpTo) this.groupSeen.set(key, turn.seenUserUpTo);
    // A fresh session of a member who spoke here before has none of that: the recap instead of just the unseen part.
    const spoke = newBrain && this.d.store.listMessages(conv.id, { limit: 160 }).some((m) => m.role === "assistant" && m.agentId === agent.id);
    const seed = spoke ? this.recapOf(conv.id, agent) : undefined;
    if (seed) return `${seed}\n\n---\n${turn.tail}`;
    return groupTurnText({ ...turn, lines: turn.lines.map((l) => this.d.redactor.text(l)) });
  }

  /** A card (secret request, plugin setup, images, a map) for the message the agent is writing right now in this conversation. */
  attachPart(conversationId: string, part: MessagePart): boolean {
    const msgId = this.streamingMessage.get(conversationId);
    const m = msgId ? this.d.store.getMessage(msgId) : undefined;
    // The same card twice in one reply (the agent called the tool again) shows once.
    const key = attachedKey(part);
    if (m && key && m.parts.some((p) => attachedKey(p) === key)) return false;
    if (m) this.d.store.updateMessage(m.id, { parts: [...m.parts, part] });
    else this.d.store.addMessage({ conversationId, role: "system", parts: [part], status: "complete" });
    return true;
  }

  /**
   * Something for the person to see (pictures, connection cards): in the conversation it was made in, and when that is a task, also in
   * the dialog that started it, under the task's line, as its questions are: the person reads the dialog.
   */
  showToPerson(conversationId: string, part: MessagePart, taskId?: string): void {
    // A repeated tool call in one reply must not duplicate the card in the parent either.
    if (!this.attachPart(conversationId, part)) return;
    const dialog = this.starterDialog(taskId);
    if (dialog && dialog.id !== conversationId && taskId) this.d.store.addMessage({ conversationId: dialog.id, role: "assistant", agentId: dialog.agentId, parts: [{ type: "task", taskId }, part], status: "complete" });
  }

  /** The folders of the tasks a conversation started (and theirs, in turn): what it may show the person from. */
  startedWorkspaces(conversationId: string): string[] {
    return this.d.store
      .listTasks({ limit: 500 })
      .filter((t) => t.parentConversationId === conversationId || this.starterDialog(t.id)?.id === conversationId)
      .map((t) => this.workspacePath({ agentId: t.agentId, taskId: t.id, conversationId: t.conversationId }));
  }

  /**
   * The person tapped a quick reply: the buttons rest on that option, and its text is their next message (the same
   * way as typed). A second tap does nothing.
   */
  async choose(messageId: string, index: number, channel: string): Promise<Message | undefined> {
    const m = this.d.store.getMessage(messageId);
    const at = m?.parts.findIndex((p) => p.type === "choices") ?? -1;
    const part = at >= 0 ? (m!.parts[at] as Extract<MessagePart, { type: "choices" }>) : undefined;
    if (!m || !part || part.chosen !== undefined || !Number.isInteger(index) || !part.options[index]) return undefined;
    const parts = m.parts.slice();
    parts[at] = { ...part, chosen: index };
    this.d.store.updateMessage(m.id, { parts });
    return this.userMessage(m.conversationId, part.options[index], { channel, choice: index });
  }

  /**
   * The person put a question's quick replies away with no answer ("Done" in the list of what waits for them): the
   * message no longer waits there. The buttons stay as they are, and a later tap is still their answer. False when the
   * message has no buttons left to put away.
   */
  dismissChoices(messageId: string): boolean {
    const m = this.d.store.getMessage(messageId);
    const at = m?.parts.findIndex((p) => p.type === "choices") ?? -1;
    const part = at >= 0 ? (m!.parts[at] as Extract<MessagePart, { type: "choices" }>) : undefined;
    if (!m || !part || part.chosen !== undefined || part.dismissed) return false;
    const parts = m.parts.slice();
    parts[at] = { ...part, dismissed: true };
    this.d.store.updateMessage(m.id, { parts });
    // A question its turn is still held on is in a message being written, whose changes the list does not follow.
    this.d.bus.emit("attention.touched", {});
    return true;
  }

  /**
   * The person chose a position of the agent's cards (a `cards` part, the message's part `at`): the card is marked,
   * and its title is their next message, with the position in a line for the model. Another position later moves
   * the mark; the same one again does nothing.
   */
  async pick(messageId: string, at: number, index: number, channel: string): Promise<Message | undefined> {
    const m = this.d.store.getMessage(messageId);
    const part = m?.parts[at];
    if (!m || part?.type !== "cards" || part.pick === false || part.chosen === index || !Number.isInteger(index) || !part.items[index]) return undefined;
    const parts = m.parts.slice();
    parts[at] = { ...part, chosen: index };
    this.d.store.updateMessage(m.id, { parts });
    const it = part.items[index];
    return this.userMessage(m.conversationId, it.title, { channel, context: `[The person tapped "Choose" on this card of the options shown to them: ${cardBrief(it)}]` });
  }

  /**
   * A question the brain's own CLI puts to the person in the middle of its turn (Claude Code's AskUserQuestion, a plan
   * to approve): the words join the reply being written, with quick replies under them, and the turn waits. The
   * answer is the option they tap or whatever they write next; without one in `waitMs` the buttons stay, and a later
   * answer is their next message. "nobody": no turn of this session is running here (or it ended meanwhile).
   */
  async askPerson(conversationId: string, sessionId: string, text: string, options: string[], waitMs: number): Promise<PersonAnswer | Unanswered> {
    // One question at a time: the next waits for the answer to the one before.
    for (let before = this.questions.get(conversationId); before; before = this.questions.get(conversationId)) await before.done;
    const a = this.activeTurns.get(conversationId);
    if (!a || a.stopped || a.sessionId !== sessionId) return "nobody";
    // A tap names its message's one set of quick replies (choose): after an earlier set the question starts a new message.
    const at = this.streamingMessage.get(conversationId);
    if (at && this.d.store.getMessage(at)?.parts.some((p) => p.type === "choices")) a.split();
    a.say(text);
    this.attachPart(conversationId, { type: "choices", options });
    let settle!: (r: PersonAnswer | Unanswered) => void;
    const result = new Promise<PersonAnswer | Unanswered>((resolve) => (settle = resolve));
    const timer = setTimeout(() => entry.settle("timeout"), waitMs);
    timer.unref?.();
    const entry = {
      messageId: this.streamingMessage.get(conversationId),
      text,
      askedAt: nowIso(),
      options,
      settle: (r: PersonAnswer | Unanswered) => {
        clearTimeout(timer);
        if (this.questions.get(conversationId) === entry) this.questions.delete(conversationId);
        settle(r);
        this.d.bus.emit("attention.touched", {});
      },
      done: result.then(() => {}),
    };
    this.questions.set(conversationId, entry);
    this.d.bus.emit("attention.touched", {});
    // The channels (the phone) get the question now: the reply itself goes there only when the turn ends.
    const conv = this.d.store.getConversation(conversationId);
    if (conv && conv.kind !== "group" && !a.quiet) void this.deliver(conv, [text, ...options.map((o) => `• ${o}`)].join("\n"), { replyChannel: a.replyChannel }, undefined, a.row).catch(() => {});
    return result;
  }

  /** The questions turns are held on right now (askPerson), for the list of what waits for the person (attention.ts). */
  heldQuestions(): Array<{ conversationId: string; messageId?: string; text: string; askedAt: string; options: string[] }> {
    return [...this.questions].map(([conversationId, q]) => ({ conversationId, ...(q.messageId ? { messageId: q.messageId } : {}), text: q.text, askedAt: q.askedAt, options: q.options }));
  }

  /**
   * What waits for a brain or a computer that is not connected right now, and since when: a dialog's turn with its
   * "offline" status line, a task back in line to try again. For the list of what waits for the person (attention.ts),
   * which shows the ones that have waited long. Kept in memory: after a restart a wait counts from its next look.
   */
  stalls(): Array<{ conversationId: string; agentId: string; taskId?: string; since: number; machines?: string }> {
    const out: Array<{ conversationId: string; agentId: string; taskId?: string; since: number; machines?: string }> = [];
    for (const w of this.brainWaits.values()) {
      const c = w.shown && w.since ? this.d.store.getConversation(w.conversationId) : undefined;
      if (!c) continue;
      const at = w.where ? parseBrainRef(w.where).machineId : undefined;
      const machines = at && at !== "local" && at !== this.here() ? this.computerName(at) : undefined;
      out.push({ conversationId: c.id, agentId: c.agentId, since: w.since!, ...(machines ? { machines } : {}) });
    }
    for (const [taskId, w] of this.waiting) {
      if (!w.off) continue;
      const task = this.d.store.getTask(taskId);
      // Still in line for that reason: a task that started, ended or was stopped waits for no brain.
      if (!task || task.status !== "queued" || !task.resumeAt) continue;
      out.push({ conversationId: task.conversationId, agentId: task.agentId, taskId, since: w.since, ...(w.machines ? { machines: w.machines } : {}) });
    }
    return out;
  }

  /** A task's open question is the person's to answer, not its starter's (task_ask goes to whoever started the task). */
  asksPerson(task: Pick<Task, "id" | "question" | "kind">): boolean {
    return !!task.question && (task.kind === "goal" || !this.d.store.taskAsksStarter(task.id));
  }

  /** The dialog a task was started from, through its parent tasks: where the person hears of it. */
  dialogOf(taskId: string | undefined): Conversation | undefined {
    return this.starterDialog(taskId);
  }

  /** What the brain passed to one of its own tools in the reply being written: its CLI may hand the hub less of it. */
  toolCallInput(conversationId: string, callId: string): unknown {
    const id = this.streamingMessage.get(conversationId);
    const call = id ? this.d.store.getMessage(id)?.parts.find((p) => p.type === "tool_call" && p.id === callId) : undefined;
    return call?.type === "tool_call" ? call.input : undefined;
  }

  /** The person's message answers the question waiting in this conversation, when there is one. */
  private answerQuestion(conversationId: string, text: string, opts: { channel?: string; choice?: number }): boolean {
    const q = this.questions.get(conversationId);
    if (!q) return false;
    // Typed instead of tapped: the buttons rest on the option with those words, or go when the answer is their own.
    const typed = q.options.findIndex((o) => o.trim().toLowerCase() === text.toLowerCase());
    const choice = opts.choice ?? (typed >= 0 ? typed : undefined);
    const a = this.activeTurns.get(conversationId);
    if (q.messageId && opts.choice === undefined) {
      const rest = (parts: MessagePart[]) => (choice === undefined ? parts.filter((p) => p.type !== "choices") : parts.map((p) => (p.type === "choices" ? { ...p, chosen: choice } : p)));
      const m = this.d.store.getMessage(q.messageId);
      // The message is usually the one being written, whose parts the turn holds; input that joined since closed it.
      if (a && this.streamingMessage.get(conversationId) === q.messageId) a.rework(rest);
      else if (m) this.d.store.updateMessage(m.id, { parts: rest(m.parts) });
    }
    // The reply goes on below the person's answer, and to the channel it came from.
    if (a) {
      a.split();
      if (opts.channel && opts.channel !== WEB_CHANNEL) a.channels.add(opts.channel);
    }
    q.settle({ text, ...(choice !== undefined ? { choice } : {}) });
    return true;
  }

  /** The user saved (or dismissed) a secret card after its tool call stopped waiting: tell the agent and let it go on. */
  private onSecretResolved(r: SecretRequest, how: { waited: boolean; viaMessage: boolean }): void {
    this.updateSecretPart(r);
    // Answered by a chat message: that message starts the next turn itself.
    if (how.waited || how.viaMessage || r.status === "pending" || !r.conversationId) return;
    const conv = this.d.store.getConversation(r.conversationId);
    if (!conv) return;
    if (r.status === "cancelled") {
      const note = `[System] The user dismissed the request for ${r.title} (vault://${r.vaultId}).`;
      this.d.store.addMessage({ conversationId: conv.id, role: "system", parts: [{ type: "text", text: note }], status: "complete" });
      return;
    }
    this.tellAgent(conv.id, `[System] The user stored ${r.title} in the vault as vault://${r.vaultId}${r.pluginId ? ` and plugin ${r.pluginId} now uses it` : ""}. Carry on with what it was needed for.`);
  }

  /** Proxy errors can lose their reason inside curl/TLS clients. Give the active brain the exact hub outcome. */
  networkDenied(sessionId: string, conversationId: string, text: string): void {
    const row = this.d.store.getSession(sessionId);
    if (!row || row.conversationId !== conversationId) return;
    this.d.store.addMessage({ conversationId, role: "system", parts: [{ type: "text", text }], status: "complete", taskId: row.taskId });
    const active = this.activeTurns.get(conversationId);
    if (active?.row.id === sessionId) void active.handle.steer(this.turnInput(row, text, {})).catch(() => {});
  }

  /**
   * Something the user did outside the conversation (a card) that the agent should hear about: a note and a turn.
   * `taint`: the note carries outside content (a plugin's, e.g. what a web page showed): its session is marked first.
   */
  tellAgent(conversationId: string, note: string, opts: { taint?: boolean } = {}): void {
    const conv = this.d.store.getConversation(conversationId);
    if (!conv) return;
    this.d.store.addMessage({ conversationId: conv.id, role: "system", parts: [{ type: "text", text: note }], status: "complete" });
    void this.enqueue(conv.id, () => this.runTurn(conv, note, opts.taint ? { taint: true } : {}));
  }

  /**
   * A look the agent takes on its own (the companion watching the screen): no note in the dialog, and its reply shows
   * only when it has something to say (not empty, not "[quiet]"). Skipped while the dialog is busy or has messages
   * waiting: the person comes first.
   */
  tellQuietly(conversationId: string, note: string, opts: { taint?: boolean } = {}): "started" | "busy" {
    const conv = this.d.store.getConversation(conversationId);
    if (!conv) throw new Error("conversation not found");
    if (this.isRunning(conv.id) || this.pending.has(conv.id)) return "busy";
    void this.enqueue(conv.id, () => this.runTurn(conv, note, { quiet: true, ...(opts.taint ? { taint: true } : {}) }));
    return "started";
  }

  /** The user did something in a card, outside any turn: note it for the agent and let it answer. */
  noteAndContinue(conversationId: string, note: string): void {
    const conv = this.d.store.getConversation(conversationId);
    if (!conv) return;
    this.d.store.addMessage({ conversationId: conv.id, role: "system", parts: [{ type: "text", text: note }], status: "complete" });
    void this.enqueue(conv.id, () => this.runTurn(conv, note, {}));
  }

  /** Messages kept while no brain worked: the agent answers them now. */
  resume(conversationId: string, prompt: string, opts: { replyChannel?: string; quote?: string; attachments?: AttachmentPart[]; speech?: Record<string, string> }): void {
    const conv = this.d.store.getConversation(conversationId);
    if (!conv) return;
    void this.enqueue(conv.id, () => this.runTurn(conv, prompt, opts));
  }

  private updateSecretPart(r: SecretRequest): void {
    if (!r.conversationId) return;
    const taskId = this.d.store.getConversation(r.conversationId)?.taskId;
    const where = new Set([r.conversationId, this.starterDialog(taskId)?.id].filter((id): id is string => !!id));
    for (const conversationId of where) for (const m of this.d.store.listMessages(conversationId, { limit: 50 })) {
      if (m.parts.some((p) => p.type === "secret_request" && p.requestId === r.id && p.status !== r.status)) {
        this.d.store.updateMessage(m.id, { parts: m.parts.map((p) => (p.type === "secret_request" && p.requestId === r.id ? { ...p, status: r.status } : p)) });
      }
    }
  }

  /** Stop a spoken reply, retaining completed playback only. Claude accepts the coming words through steer. */
  interruptVoice(conversationId: string, receipts: HeardPrefix[], opts: { thinking?: boolean } = {}): { mode: "steer" | "interrupted" | "idle" } {
    const conv = this.d.store.getConversation(conversationId);
    if (!conv || conv.kind === "group" || !this.d.agents.get(conv.agentId)?.companion) throw new Error("voice interruption requires a companion conversation");
    const a = this.activeTurns.get(conversationId);
    a?.flush();
    const heard = new Map<string, number>();
    for (const r of receipts) {
      const m = this.d.store.getMessage(r.messageId);
      if (!m || m.conversationId !== conversationId || m.role !== "assistant" || m.agentId !== conv.agentId || m.quiet) throw new Error("invalid playback message");
      const length = m.parts.reduce((n, p) => n + (p.type === "text" ? p.text.length : 0), 0);
      if (r.end > length && !m.parts.some((p) => p.type === "text" && p.voiceInterrupted)) throw new Error("invalid playback position");
      heard.set(r.messageId, r.end);
    }
    const owns = a?.voiceInterrupt(heard);
    if (!owns) for (const [id, end] of heard) {
      const m = this.d.store.getMessage(id)!;
      this.d.store.updateMessage(id, { parts: heardParts(m.parts, end, t("message.interruptedByUser")) });
    }
    if (heard.size) {
      const words = [...heard.keys()].flatMap((id) => this.d.store.getMessage(id)?.parts.flatMap((p) => p.type === "text" ? [p.text] : []) ?? []).join("\n");
      this.voiceContext.set(conversationId, `[Voice playback was interrupted. The person heard only these completed fragments (a partial sentence may also have sounded):\n${words.slice(0, 12000)}\nDo not assume the rest of the previous response was heard.]`);
    }
    if (!a || !owns) return { mode: "idle" };
    a.voiceInterrupted = true;
    if (opts.thinking || parseBrainRef(a.handle.ref).brainId === "claude-code") return { mode: "steer" };
    this.d.habits?.turnEnded(conversationId, true);
    a.stopped = true;
    void a.handle.interrupt();
    return { mode: "interrupted" };
  }

  interrupt(conversationId: string): boolean {
    const round = this.floors.has(conversationId);
    if (round || this.d.store.getConversation(conversationId)?.kind === "group") {
      this.groupEpoch.set(conversationId, (this.groupEpoch.get(conversationId) ?? 0) + 1);
    }
    const a = this.activeTurns.get(conversationId);
    if (a) {
      // The person's stop: the request the turn was answering was not done (habits do not count it).
      this.d.habits?.turnEnded(conversationId, true);
      this.d.egress.cancelRequests(`brain:${a.row.id}`);
      void a.handle.interrupt();
    }
    // A turn waiting for its brains to connect stops waiting.
    const waits = [...this.brainWaits.values()].filter((w) => w.conversationId === conversationId);
    for (const w of waits) {
      w.interrupted = true;
      w.wake?.();
    }
    return !!a || waits.length > 0 || round;
  }

  /** A turn (brain selection included) is in progress in the conversation. */
  isRunning(conversationId: string): boolean {
    return (this.turning.get(conversationId) ?? 0) > 0;
  }

  private setTurning(conversationId: string, delta: 1 | -1): void {
    const was = this.isRunning(conversationId);
    const n = Math.max(0, (this.turning.get(conversationId) ?? 0) + delta);
    if (n) this.turning.set(conversationId, n);
    else this.turning.delete(conversationId);
    if (was !== n > 0) this.d.bus.emit("conversation.activity", { conversationId, running: n > 0 });
  }

  createTask(t: {
    agentId: string;
    goal: string;
    title: string;
    parentConversationId?: string;
    parentTaskId?: string;
    background: boolean;
    createdBy: Task["createdBy"];
    triggerId?: string;
    /** Required computer; resolve a ready brain when execution begins. */
    machineId?: string;
    /** Legacy placement snapshot (only its computer remains binding). */
    brainRef?: string;
    kind?: Task["kind"];
    tainted?: boolean;
    /** A thread's sender: its opening message is theirs. */
    from?: string;
    /** A channel's gathering run (feeds.ts). */
    feedId?: string;
    /** The skill the task follows (a trigger's run of a taught skill). */
    skill?: string;
    /** The task starts with that skill's script, run by the hub with no model (a trigger's scriptRun). */
    script?: Task["script"];
    /** How the result reaches the person (a schedule's report, the digest). */
    deliver?: Task["deliver"];
    /** The brain and depth for this job (the digest: fast, writing). */
    thinking?: Task["thinking"];
    /** Files handed over with the task (task_delegate's `files`): its opening message carries them. */
    attachments?: AttachmentPart[];
    /** A project's task: it runs on the project's computer, on its own branch in its own worktree. */
    projectId?: string;
    /** A workflow node's child task (kind "stage"): the parent's branch and worktree, no new ones. */
    branch?: string;
    worktree?: string;
    /** A project task's way through its workflow (projects/workflow.ts). */
    flow?: Task["flow"];
    /** A session of the agent's own work on a goal (goals/engine.ts), or "reflect". */
    goalId?: string;
  }): Task {
    const project = t.projectId ? this.d.projects?.()?.get(t.projectId) : undefined;
    if (t.projectId && !project) throw new LocalizedError("projects.notFound", undefined, 404);
    if (project) this.d.projects!()!.assertActive(project);
    // A project's task runs on the project's computer; a workflow node's may run on the one the node names.
    const { attachments: handed = [], ...row } = t;
    const task = this.d.store.createTask({ ...row, ...(t.tainted ? { tainted: true } : {}), ...(project ? { machineId: t.kind === "stage" && t.machineId ? t.machineId : project.machine } : {}) });
    this.d.store.addMessage({ conversationId: task.conversationId, role: "user", parts: [{ type: "text", text: t.goal }, ...handed], status: "complete", ...(t.from ? { agentId: t.from } : {}) });
    this.d.audit.append(t.createdBy === "user" ? "user" : `agent:${t.agentId}`, "task.create", task.id, { title: t.title, background: t.background, triggerId: t.triggerId });
    setImmediate(() => this.scheduleTasks());
    return task;
  }

  /** The files a task was created with: its opening message's, as `createTask`'s `attachments`. */
  private handedFiles(task: Task): { attachments?: AttachmentPart[] } {
    const first = this.d.store.firstMessage(task.conversationId);
    const parts = first?.role === "user" ? first.parts.filter((p): p is AttachmentPart => p.type === "attachment") : [];
    return parts.length ? { attachments: parts } : {};
  }

  /**
   * The group chat goes to the archive or away: its round stops and the tasks started there are cancelled. A deleted
   * one (`close`) also closes its members' live brain sessions, whose rows go with it. `keepTurn`: a member asked for it
   * in its turn, which ends as usual; nobody speaks after it.
   */
  stopGroup(conversationId: string, opts: { close?: boolean; keepTurn?: boolean } = {}): void {
    if (opts.keepTurn) this.groupEpoch.set(conversationId, (this.groupEpoch.get(conversationId) ?? 0) + 1);
    else this.interrupt(conversationId);
    for (const t of this.d.store.listTasks({ status: OPEN_TASK, limit: 500 }).filter((t) => t.parentConversationId === conversationId)) this.cancelTask(t.id);
    if (!opts.close) return;
    const rows = this.d.store.db.prepare("select id from sessions where conversation_id = ?").all(conversationId) as Array<{ id: string }>;
    for (const r of rows) void this.closeLive(r.id);
  }

  /** `fn` once the conversation's turns queued so far have ended (the round a member is speaking in, say). */
  afterTurns(conversationId: string, fn: () => void): void {
    void this.enqueue(conversationId, async () => fn());
  }

  /** The agent goes to sleep or leaves: the turn in its dialog stops and its unfinished tasks are cancelled. */
  stopAgent(agentId: string): void {
    this.interrupt(this.d.store.agentConversation(agentId).id);
    const open = this.d.store.db
      .prepare("select id from tasks where agent_id = ? and status in ('queued', 'running', 'paused', 'waiting_approval', 'waiting_input', 'interrupted')")
      .all(agentId) as Array<{ id: string }>;
    for (const t of open) this.cancelTask(t.id);
  }

  cancelTask(id: string): Task | undefined {
    return this.cancel(id).task;
  }

  /** Cancels the task; `stopped` settles once its turn ended (and its worktree went, unless kept). */
  private cancel(id: string, o: { keepWorktree?: boolean } = {}): { task?: Task; stopped: Promise<void> } {
    const t = this.d.store.getTask(id);
    if (!t) return { stopped: Promise.resolve() };
    // Nobody is waited for any more: a task taken up again later does not go back to waiting for the person.
    this.personAnswered(id);
    this.interrupt(t.conversationId);
    const r = this.d.store.updateTask(id, { status: "cancelled" });
    // A workflow's node tasks go with their task; a node task cancelled on its own turns its node red.
    const nodes = t.flow ? this.stageTasks(t.id).map((c) => this.cancel(c.id, { keepWorktree: true }).stopped) : [];
    if (t.kind === "stage") {
      this.flows.stageTaskCancelled(t.id);
      return { task: r, stopped: this.stopWork(t) };
    }
    const own = !t.projectId ? Promise.resolve() : o.keepWorktree || !t.worktree ? this.stopWork(t) : this.dropWorktree(t);
    // Its worktrees on other computers go once nothing works in them (workflow nodes there).
    const stopped = !t.flow ? own : Promise.all([own, ...nodes]).then(() => this.leaveFlow(t.id));
    return { task: r, stopped };
  }

  /**
   * A cancelled task leaves its workflow. Callers need not wait for it (cancelTask), so a hub that stopped meanwhile,
   * its database closed, is no error here: the next start finds the task cancelled.
   */
  private async leaveFlow(taskId: string): Promise<void> {
    if (this.stopped) return;
    try {
      await this.flows.leave(taskId);
    } catch (e) {
      if (!this.stopped) throw e;
    }
  }

  /**
   * A project going to the archive: its unfinished tasks are cancelled, their worktrees kept; resolves once their
   * turns ended, so nothing writes there while the project's files are removed. How many stopped.
   */
  async stopProjectTasks(projectId: string): Promise<number> {
    const open = this.d.store.db
      .prepare("select id from tasks where project_id = ? and status in ('queued', 'running', 'paused', 'waiting_approval', 'waiting_input', 'interrupted')")
      .all(projectId) as Array<{ id: string }>;
    await Promise.all(open.map((t) => this.cancel(t.id, { keepWorktree: true }).stopped));
    return open.length;
  }

  /** A project task's open node tasks (review and agent nodes of its workflow). */
  private stageTasks(taskId: string): Array<{ id: string }> {
    return this.d.store.db
      .prepare("select id from tasks where parent_task_id = ? and kind = 'stage' and status in ('queued', 'running', 'paused', 'waiting_approval', 'waiting_input', 'interrupted')")
      .all(taskId) as Array<{ id: string }>;
  }

  /**
   * A turn of a project task's own agent that its workflow asks for (the code node: a new stage, a rework with what
   * failed): written into the task's conversation, then run after whatever runs there now.
   */
  private flowTurn(task: Task, text: string): void {
    const conv = this.d.store.getConversation(task.conversationId);
    if (!conv) return;
    this.d.store.addMessage({ conversationId: conv.id, role: "system", parts: [{ type: "text", text }], status: "complete", taskId: task.id });
    void this.enqueue(conv.id, async () => {
      const now = this.d.store.getTask(task.id);
      if (!now || now.status === "cancelled" || this.stopped) return;
      this.d.store.updateTask(now.id, { status: "running", resumeAt: undefined, error: undefined });
      // The task's first turn of its own (its workflow began with other stages): the files it was handed come with it.
      const first = !this.d.store.listMessages(conv.id, { limit: 50 }).some((m) => m.role === "assistant");
      const files = first ? this.handedFiles(now).attachments : undefined;
      const r = await this.runTurn(conv, text, { task: now, ...(files ? { attachments: files, handed: true } : {}) });
      await this.afterTaskTurn(now.id, r);
    });
  }

  /** A turn a project task's budget kept from starting runs now (the person said go on), after whatever runs in its conversation. */
  private keptTurn(task: Task, prompt: string, opts: TurnOpts = {}): void {
    const conv = this.d.store.getConversation(task.conversationId);
    if (!conv) return;
    void this.enqueue(conv.id, async () => {
      const now = this.d.store.getTask(task.id);
      if (!now || now.status === "cancelled" || this.stopped) return;
      this.d.store.updateTask(now.id, { status: "running", resumeAt: undefined, error: undefined });
      const r = await this.runTurn(conv, prompt, { ...opts, task: now });
      await this.afterTaskTurn(now.id, r);
    });
  }

  /** The task's turn ends: nothing writes in its worktree after this. */
  private async stopWork(t: Task): Promise<void> {
    await this.enqueue(t.conversationId, async () => {});
  }

  /**
   * A cancelled project task's worktree goes once its turn has stopped; its branch only if merged (work committed
   * there stays on the branch).
   */
  private async dropWorktree(t: Task): Promise<void> {
    const projects = this.d.projects?.();
    if (!projects) return;
    // Its turn ends first: nothing writes in the worktree while it is removed.
    await this.stopWork(t);
    try {
      await projects.removeWorktree(t, { deleteBranch: true });
      // The hub stopped meanwhile: its database is closed, and the next start finds the task as it is.
      if (this.stopped) return;
      this.d.store.updateTask(t.id, { worktree: undefined });
    } catch (e) {
      if (this.stopped) return;
      this.d.audit.append("core", "project.worktree.keep", t.id, { error: (e as Error).message });
    }
  }

  /**
   * Where a project task works now: its computer and worktree there. The project's, unless a workflow node runs it on
   * another computer (a node task's own machine and worktree; the task's own turns in its worktree there, flow.away).
   */
  private placeOf(task: Task, p: Project): { machine: string; worktree: string } {
    const machine = task.machineId ?? p.machine;
    const away = task.kind !== "stage" && machine !== p.machine ? task.flow?.away?.[machine] : undefined;
    return { machine, worktree: away ?? task.worktree! };
  }

  /** The project a task's session works in, when its worktree is on the computer the session's brain runs on. */
  private projectOf(task: Task | undefined, brainMachine: string) {
    if (!task?.projectId || !task.worktree) return undefined;
    const projects = this.d.projects?.();
    const p = projects?.get(task.projectId);
    if (!projects || !p) return undefined;
    const at = this.placeOf(task, p).machine;
    const here = brainMachine === "local" ? projects.isLocal({ machine: at }) : (this.d.canonicalMachine?.(brainMachine) ?? brainMachine) === at;
    return here ? p : undefined;
  }

  /**
   * A project task's branch and worktree on the project's computer, then its setup (its output for the agent). Throws
   * when they cannot be made.
   */
  private makeWorkspace(task: Task): Promise<{ made: Pick<Task, "branch" | "worktree" | "repos">; setupNote?: string }> {
    // Asked again while it is made (a stage skipped meanwhile, the next one needs it too): the same make, not a second
    // `git worktree add` racing the first for the branch.
    const going = this.making.get(task.id);
    if (going) return going;
    const make = this.makeWorkspaceNow(task).finally(() => this.making.delete(task.id));
    this.making.set(task.id, make);
    return make;
  }

  private readonly making = new Map<string, Promise<{ made: Pick<Task, "branch" | "worktree" | "repos">; setupNote?: string }>>();

  private async makeWorkspaceNow(task: Task): Promise<{ made: Pick<Task, "branch" | "worktree" | "repos">; setupNote?: string }> {
    const projects = this.d.projects?.();
    const project = task.projectId ? projects?.get(task.projectId) : undefined;
    if (!projects || !project) throw new LocalizedError("projects.notFound");
    projects.assertActive(project);
    // A project of many repositories as its folder is now: a repository added since joins this task.
    const w = await projects.prepareWorktree(task, await projects.refreshRepos(project));
    // A project of many repositories: the ones the task has a worktree of (its later steps go by these).
    const made = { branch: w.branch, worktree: w.worktree, ...(w.repos ? { repos: w.repos } : {}) };
    this.d.store.updateTask(task.id, made);
    // The project's computer cannot run the setup at all: the person reads why, and what to change there.
    if (w.setupProblem) this.d.store.addMessage({ conversationId: task.conversationId, role: "system", parts: [{ type: "error", message: w.setupProblem }], status: "complete", taskId: task.id });
    return { made, ...(w.setupOutput ? { setupNote: w.setupOutput } : {}) };
  }

  /**
   * A workflow's first stage that writes: the task's worktree now (kept already when the hub stopped halfway), and its
   * setup's note for whoever works in it first. The task's sessions so far worked in its own folder with the project's
   * read only: they end, after a turn of theirs still going (whose end is then not the coder's), so its next turn opens
   * afresh in the worktree, with the recap when it talked already.
   */
  private async prepareFlowWorkspace(task: Task): Promise<{ task: Task; setupNote?: string }> {
    const kept = this.d.store.getTask(task.id)?.worktree;
    const w = kept ? undefined : await this.makeWorkspace(task);
    const now = this.d.store.getTask(task.id);
    // Ended while it was made: that worktree goes too.
    if (!now || !["running", "waiting_input", "waiting_approval", "queued", "paused"].includes(now.status)) {
      if (w) void this.dropWorktree({ ...task, ...w.made });
      throw new Error("the task ended while its worktree was made");
    }
    await this.enqueue(task.conversationId, async () => {
      const rows = this.d.store.db.prepare("select id from sessions where conversation_id = ? and status != 'closed'").all(task.conversationId) as Array<{ id: string }>;
      for (const row of rows) {
        this.d.store.updateSession(row.id, { resumeToken: null });
        await this.closeLive(row.id);
      }
    });
    return { task: this.d.store.getTask(task.id) ?? now, ...(w?.setupNote ? { setupNote: w.setupNote } : {}) };
  }

  /** A project task (or a node of one) with no worktree, when the project's own folder is where the session's brain runs. */
  private readingProjectOf(task: Task | undefined, brainMachine: string) {
    if (!task?.projectId || task.worktree) return undefined;
    const projects = this.d.projects?.();
    const p = projects?.get(task.projectId);
    if (!projects || !p) return undefined;
    const here = brainMachine === "local" ? projects.isLocal({ machine: p.machine }) : (this.d.canonicalMachine?.(brainMachine) ?? brainMachine) === p.machine;
    return here ? p : undefined;
  }

  /** A project task's worktree on a paired computer as the node knows it: under its workspaces root. */
  private nodeWorkspace(task: Task, p: Project): string {
    const at = this.placeOf(task, p);
    const root = this.d.machines?.().find((m) => m.id === at.machine)?.info?.workspacesRoot;
    const rel = root ? relative(root, at.worktree) : "";
    return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel.split(sep).join("/") : `projects/${p.id}/${task.id}`;
  }

  /** A project task's (or a workflow node's) "## Project" block. */
  private projectPrompt(project: Project, task: Task): NonNullable<PromptContext["project"]> {
    const flowOf = task.kind === "stage" && task.parentTaskId ? this.d.store.getTask(task.parentTaskId)?.flow : task.flow;
    const name = (id: string) => this.d.agents.get(id)?.name ?? id;
    return {
      name: project.name,
      computer: this.computerName(task.worktree ? this.placeOf(task, project).machine : project.machine),
      branch: task.branch ?? "",
      base: project.baseBranch,
      worktree: task.worktree ? this.placeOf(task, project).worktree : "",
      ...(project.instructions ? { instructions: project.instructions } : {}),
      ...(project.description ? { description: project.description } : {}),
      ...(flowOf && flowOf.workflowId !== "quick"
        ? { workflow: { name: flowOf.name, line: pipelineLine(flowOf.stages, { remote: project.remote, agentName: name }), ships: flowOf.stages.some((s) => s.nodes.some((n) => n.kind === "ship")) } }
        : {}),
      ...(task.kind === "stage" ? { node: true } : {}),
      ...(project.repos?.length
        ? {
            repos: this.d.projects!()!.perRepo(task, project).map((x) => ({ path: x.r.path, base: x.r.baseBranch })),
            ...(this.d.projects!()!.loose(project.id)?.length ? { loose: this.d.projects!()!.loose(project.id) } : {}),
          }
        : {}),
    };
  }

  private projectList(): Array<{ name: string; computer: string; base: string }> {
    return (this.d.projects?.()?.list() ?? []).map((p) => ({ name: p.name, computer: this.computerName(p.machine), base: p.baseBranch }));
  }

  /** A project with as many tasks at work as it allows: its next queued task waits (with a line saying why). */
  private projectFull(task: Task): boolean {
    // A workflow's node task works in its task's slot.
    if (!task.projectId || task.kind === "stage") return false;
    const p = this.d.projects?.()?.get(task.projectId);
    if (!p) return false;
    const busy = new Set(this.d.store.projectTasks(p.id, ["running"]).filter((x) => x.kind !== "stage").map((x) => x.id));
    for (const id of this.runningTasks) {
      const x = this.d.store.getTask(id);
      if (x?.projectId === p.id && x.kind !== "stage") busy.add(id);
    }
    busy.delete(task.id);
    const running = busy.size;
    if (running < p.maxParallel) return false;
    const text = t("projects.waiting", { running, max: p.maxParallel });
    if (task.progress?.text !== text) this.d.store.updateTask(task.id, { progress: { text, at: nowIso() } });
    this.waitingSlot.add(task.id);
    return true;
  }

  retryTask(id: string): Task | undefined {
    const t = this.d.store.getTask(id);
    if (!t) return undefined;
    const project = t.projectId ? this.d.projects?.()?.get(t.projectId) : undefined;
    if (project) this.d.projects!()!.assertActive(project);
    this.waiting.delete(id);
    const r = this.d.store.updateTask(id, { status: "queued", error: undefined, resumeAt: undefined });
    setImmediate(() => this.scheduleTasks());
    return r;
  }

  // ---------- queueing ----------

  private enqueue<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.queues.set(
      key,
      next.catch(() => {}),
    );
    return next;
  }

  // ---------- tasks ----------

  private errandsSweptAt = 0;
  /** Project tasks whose line says they wait for a free slot: the line goes when they start. */
  private waitingSlot = new Set<string>();

  /**
   * Errands keep to their size: one still going after ERRAND_MINUTES or asking a question becomes an ordinary task;
   * a finished one's thread goes ERRAND_KEEP_HOURS later, with its folder unless a chat shows a file from it.
   */
  tidyErrands(now = Date.now()): void {
    for (const t of this.d.store.errandsToPromote(new Date(now - ERRAND_MINUTES * 60_000).toISOString())) this.d.store.updateTask(t.id, { kind: undefined });
    if (now - this.errandsSweptAt < ERRAND_SWEEP_MS) return;
    this.errandsSweptAt = now;
    for (const t of this.d.store.staleErrands(new Date(now - ERRAND_KEEP_HOURS * 3600_000).toISOString())) {
      for (const r of this.d.store.db.prepare("select id from sessions where conversation_id = ?").all(t.conversationId) as Array<{ id: string }>) void this.closeLive(r.id);
      const folder = this.workspacePath({ agentId: t.agentId, taskId: t.id, conversationId: t.conversationId });
      const shown = this.d.store.filesReferenced(`file:${t.agentId}/${t.id}/`, t.conversationId);
      this.d.store.deleteTaskData(t.id);
      if (!shown) rmSync(folder, { recursive: true, force: true });
    }
  }

  // ---------- deleting tasks ----------

  /** Tasks being deleted now: asked for again meanwhile, nothing more happens. */
  private deleting = new Set<string>();

  /**
   * The tasks that go when this one is deleted: itself first, then the hidden work it started (a workflow's steps,
   * errands, and theirs). Throws what the person is told when it cannot go: it is not there, it is a step of another
   * task, it is still going, or work started from it is.
   */
  private deletable(id: string): Task[] {
    const t = this.d.store.getTask(id);
    if (!t) throw new LocalizedError("task.notFound", undefined, 404);
    if (t.kind === "stage") throw new LocalizedError("task.deletePart", undefined, 409);
    if (OPEN_TASK.includes(t.status)) throw new LocalizedError("task.deleteOpen", undefined, 409);
    const family = [t];
    for (let i = 0; i < family.length; i++) {
      for (const c of this.d.store.childTasks(family[i])) {
        if (OPEN_TASK.includes(c.status)) throw new LocalizedError("task.deleteBusy", undefined, 409);
        if ((c.kind === "stage" || c.kind === "errand") && !family.some((x) => x.id === c.id)) family.push(c);
      }
    }
    return family;
  }

  /**
   * A task that is over goes for good with what belongs only to it: its thread (messages, sessions, approvals,
   * notifications, reviews), its folder unless a chat still shows a file from it, the hidden work it started and, for
   * a project task, its worktree; a branch that is not merged stays in the repository. Refused (LocalizedError, 409)
   * while the task or work started from it is still going, and when its worktree cannot be removed now. The tasks it
   * started that the lists show stay, no longer pointing at it. `keepWorktrees` (asked for among many at once): a task
   * that still has a worktree is refused instead, so nobody loses uncommitted work without having named the task.
   */
  async deleteTask(id: string, actor: string, o: { keepWorktrees?: boolean } = {}): Promise<void> {
    const t = this.deletable(id)[0];
    if (this.deleting.has(id)) return;
    this.deleting.add(id);
    try {
      const cleaned = await this.dropProjectWork(t, o);
      // Its worktree took a while to go: the task may have been taken up again meanwhile.
      let family: Task[];
      try {
        family = this.deletable(id);
      } catch (e) {
        if (cleaned && this.d.store.getTask(id)) this.d.store.updateTask(id, { worktree: undefined });
        throw e;
      }
      // A channel's runs share the channel's folder: it is not one run's to remove.
      const folders = family
        .filter((x) => !x.feedId)
        .filter((x) => !this.d.store.filesReferenced(`file:${x.agentId}/${x.id}/`, x.conversationId))
        .map((x) => this.workspacePath({ agentId: x.agentId, taskId: x.id, conversationId: x.conversationId }));
      for (const x of family) {
        for (const r of this.d.store.db.prepare("select id from sessions where conversation_id = ?").all(x.conversationId) as Array<{ id: string }>) void this.closeLive(r.id);
      }
      const unread = this.d.notifier.unreadCount();
      this.d.store.deleteTasks(family.map((x) => x.id));
      for (const folder of folders) rmSync(folder, { recursive: true, force: true });
      this.d.audit.append(actor, "task.delete", t.id, { title: t.title, ...(family.length > 1 ? { with: family.length - 1 } : {}) });
      for (const x of family) {
        this.waitingSlot.delete(x.id);
        this.d.bus.emit("task.deleted", { id: x.id, conversationId: x.conversationId, ...(x.projectId ? { projectId: x.projectId } : {}) });
      }
      this.d.notifier.inboxChanged(unread);
      this.d.bus.emit("attention.touched", {});
    } finally {
      this.deleting.delete(id);
    }
  }

  /**
   * What a project task leaves outside the hub goes before the task does: its worktrees on other computers (its work
   * comes home first) and its worktree here. Whether a worktree was removed.
   */
  private async dropProjectWork(t: Task, o: { keepWorktrees?: boolean }): Promise<boolean> {
    const projects = this.d.projects?.();
    // A deleted project took its tasks' worktrees with it.
    if (!t.projectId || !projects?.get(t.projectId)) return false;
    const away = () => Object.keys(this.d.store.getTask(t.id)?.flow?.away ?? {}).length > 0;
    if (!t.worktree && !away()) return false;
    if (o.keepWorktrees) throw new LocalizedError("task.deleteHasWorktree", undefined, 409);
    await this.stopWork(t);
    if (t.flow) await this.flows.leave(t.id);
    if (away()) throw new LocalizedError("task.deleteAway", undefined, 409);
    if (!t.worktree) return false;
    try {
      await projects.removeWorktree(t, { deleteBranch: true });
    } catch (e) {
      throw new LocalizedError("task.deleteWorktree", { error: (e as Error).message }, 409);
    }
    return true;
  }

  /**
   * Many tasks deleted in one go (the Tasks page's "Earlier" row, task_delete's `finishedDaysAgo`): each on its own,
   * so one that cannot go (still going, a worktree with its work) stays and is named with the reason, in `locale`.
   */
  async deleteTasks(ids: string[], actor: string, locale: Locale = hubLocale()): Promise<{ deleted: string[]; kept: Array<{ id: string; error: string }> }> {
    const deleted: string[] = [];
    const kept: Array<{ id: string; error: string }> = [];
    for (const id of new Set(ids)) {
      try {
        await this.deleteTask(id, actor, { keepWorktrees: true });
        deleted.push(id);
      } catch (e) {
        kept.push({ id, error: errorText(e, locale) });
      }
    }
    return { deleted, kept };
  }

  /** The tasks the lists show that ended and have not changed for `days` days: what `finishedDaysAgo` deletes. */
  endedDaysAgo(days: number, now = Date.now()): Task[] {
    return this.d.store.endedBefore(new Date(now - days * 86_400_000).toISOString());
  }

  scheduleTasks(): void {
    // A look left for the next tick (a turn or a task that ended) may come after the hub stopped and closed the
    // database: stop() clears the timers, but not what was already queued with setImmediate.
    if (this.stopped) return;
    const now = Date.now();
    // The oldest first, whatever their number: looking only at the newest ones would leave an older task behind a
    // long line of newer ones for good. A queued task with a time (one waiting for its brains) waits for it too.
    const candidates = this.d.store.startableTasks().filter((t) => (t.resumeAt ? Date.parse(t.resumeAt) <= now : t.status === "queued"));
    for (const t of candidates) {
      if (this.runningTasks.size >= MAX_TASK_CONCURRENCY) break;
      if (this.runningTasks.has(t.id)) continue;
      if (this.projectFull(t)) continue;
      this.runningTasks.add(t.id);
      void this.enqueue(t.conversationId, () => this.runTask(t)).finally(() => {
        this.runningTasks.delete(t.id);
        setImmediate(() => this.scheduleTasks());
      });
    }
  }

  /** The agent still has background runs left today. */
  hasBudget(agentId: string): boolean {
    const agent = this.d.agents.get(agentId);
    return !!agent && this.budgetOk(agent);
  }

  private budgetOk(agent: AgentDef): boolean {
    const day = new Date().toISOString().slice(0, 10);
    const r = this.d.store.db.prepare("select count from usage where day = ? and agent_id = ? and kind = 'background_run'").get(day, agent.id) as { count: number } | undefined;
    return (r?.count ?? 0) < agent.budget.backgroundRunsPerDay;
  }

  /** `used`: a turn's tokens (all of them, and of those the output and what the prompt cache gave and took). */
  private countUsage(agentId: string, kind: string, used: { tokens?: number; output?: number; cacheRead?: number; cacheWrite?: number } = {}): void {
    const day = new Date().toISOString().slice(0, 10);
    this.d.store.db
      .prepare(
        "insert into usage(day, agent_id, kind, count, tokens, output, cache_read, cache_write) values (?,?,?,1,?,?,?,?) on conflict(day, agent_id, kind) do update set count = count + 1, tokens = tokens + excluded.tokens, output = output + excluded.output, cache_read = cache_read + excluded.cache_read, cache_write = cache_write + excluded.cache_write",
      )
      .run(day, agentId, kind, used.tokens ?? 0, used.output ?? 0, used.cacheRead ?? 0, used.cacheWrite ?? 0);
  }

  /**
   * The team's work rules on a task, once, before its first run (work-rules.ts): the quick model says which fit, and
   * the task takes the computer, brain, model and effort they name where its starter named none. With no quick model,
   * or no clear answer from it, the task runs as it was started. Returns the task as it is now.
   */
  private async byRules(task: Task): Promise<Task | undefined> {
    const quick = this.d.quick;
    // Rules that only say who does the work were followed when the task was started.
    const rules = this.rules.list().filter((r) => r.machine || r.brain || r.model || r.effort);
    if (!quick || task.rule || task.status !== "queued" || !rules.length || !ruled(task)) return task;
    const agent = this.d.agents.get(task.agentId);
    // A task that has worked already stays where it is (one started before the rules, waiting for its brain).
    if (!agent || this.d.store.listMessages(task.conversationId, { limit: 50 }).some((m) => m.role === "assistant")) return task;
    let fit: WorkRule[] | undefined;
    let failed: string | undefined;
    try {
      const prompt = rulesPrompt(rules, { title: task.title, goal: task.goal, agent: agentName(agent, hubLocale()), kind: workKind(task) });
      const r = await quick.ask(prompt, { system: RULES_SYSTEM, signal: AbortSignal.timeout(RULES_MS) });
      fit = parseRuleAnswer(r.text, rules);
      if (!fit) failed = "no clear answer";
    } catch (e) {
      failed = (e as Error).message;
    }
    const now = this.d.store.getTask(task.id);
    if (!now || now.status !== "queued") return now;
    const choice = fit?.length ? ruleChoice(now, fit) : undefined;
    // A computer the agent does not work on, or a brain it does not have, is not a rule's to give.
    const placed = choice?.machineId ? this.placeTask(agent.id, choice.machineId) : undefined;
    const machineId = placed && !("error" in placed) ? placed.machineId : undefined;
    const brain = choice?.thinking?.brain;
    const has = !brain || !!now.thinking?.brain || agent.brains.some((b) => sameBrain(b, brainsFor(agent, "task", { brain })[0]));
    const { brain: _, model: __, ...withoutBrain } = choice?.thinking ?? {};
    const thinking = choice?.thinking ? (has ? choice.thinking : withoutBrain) : undefined;
    this.d.audit.append("core", "task.rule", task.id, {
      rules: fit?.map((r) => r.id) ?? [],
      ...(failed ? { error: failed } : {}),
      ...(machineId ? { machineId } : {}),
      ...(thinking ? { thinking } : {}),
      ...(placed && "error" in placed ? { skipped: `computer: ${placed.error}` } : !has ? { skipped: `brain: ${agent.id} has no ${brain}` } : {}),
    });
    return this.d.store.updateTask(task.id, { rule: fit?.length ? fit.map((r) => r.id).join(",") : NO_RULE, ...(machineId ? { machineId } : {}), ...(thinking ? { thinking } : {}) });
  }

  private async runTask(task: Task): Promise<void> {
    const queued = this.d.store.getTask(task.id);
    if (!queued || !["queued", "paused"].includes(queued.status)) return;
    // The team's work rules first: they may send the task to another computer, brain and model.
    const fresh = await this.byRules(queued);
    if (!fresh || !["queued", "paused"].includes(fresh.status)) return;
    const agent = this.d.agents.get(fresh.agentId);
    const conv = this.d.store.getConversation(fresh.conversationId);
    // Asleep in the archive: the task waits for nobody (archiving cancels them; this one came after).
    if (agent && this.d.agents.isArchived(agent.id)) {
      this.d.store.updateTask(fresh.id, { status: "cancelled", error: t("task.agentArchived") });
      return;
    }
    if (!agent || !conv) {
      this.d.store.updateTask(fresh.id, { status: "failed", error: t("task.missingAgent") });
      // The digest's writer cannot run: the hub sends the card now, not after the writer's time is up.
      if (fresh.deliver === "digest") await this.d.notifier.digestWritten(fresh.id, undefined);
      return;
    }
    // A task that starts with its skill's script (a trigger's scriptRun): the hub runs it with no model, and the agent
    // takes the task only when the script stopped (`handover` says how far it got). The script uses no brain, so it
    // neither needs one of the day's background runs nor counts as one.
    let handover: string | undefined;
    if (fresh.script && fresh.skill) {
      const before = this.d.store.listMessages(conv.id, { limit: 50 });
      if (!before.some((m) => m.role === "assistant")) {
        handover = scriptNoteIn(before, fresh.skill) ?? (await this.scriptFirst(fresh, agent, conv));
        if (handover === undefined) return;
      }
    }
    // A session of the agent's own goal work counts against its dollar budget for the day instead (goals/engine.ts).
    if (fresh.background && !fresh.goalId && !this.budgetOk(agent)) {
      this.d.store.updateTask(fresh.id, { status: "failed", error: t("task.budgetExhausted") });
      // The card is the answer for the digest: no notice about the budget for the next digest to carry.
      if (fresh.deliver === "digest") {
        await this.d.notifier.digestWritten(fresh.id, undefined);
        return;
      }
      await this.d.notifier.notify({
        level: "digest",
        title: t("notify.budgetTitle", { agent: agentName(agent, hubLocale()) }),
        body: t("notify.budgetBody", { title: fresh.title }),
        agentId: agent.id,
      });
      return;
    }
    // Installation/sign-in may have changed since a failed run or while the task was queued.
    const choice = taskThinking(agent, workKind(fresh), fresh.thinking);
    const pool = [...this.ownBrains(agent, workKind(fresh), choice), ...this.d.brains.list().map((b) => b.ref)];
    for (const ref of taskBrains(pool, agent, fresh, this.here(), this.d.canonicalMachine)) this.d.brains.invalidate(ref);
    this.d.store.updateTask(fresh.id, { status: "running", resumeAt: undefined, error: undefined, ...(this.waitingSlot.delete(fresh.id) ? { progress: undefined } : {}) });
    // A project's task: its branch and worktree on the project's computer before its first turn, then the setup.
    // A workflow whose first stage only reads starts without them: the worktree comes with the first stage that writes.
    // A workflow's node task never makes its own: it works in its task's.
    let setupNote: string | undefined;
    if (fresh.projectId && !fresh.worktree && fresh.kind !== "stage") {
      const projects = this.d.projects?.();
      const project = projects?.get(fresh.projectId);
      try {
        if (!projects || !project) throw new LocalizedError("projects.notFound");
        projects.assertActive(project);
      } catch (e) {
        // The reason is shown to the person as it is kept: in the hub's language (a LocalizedError's own message is
        // the catalog's default, English).
        this.d.store.updateTask(fresh.id, { status: "failed", error: errorText(e, hubLocale()) });
        return;
      }
      const stage = fresh.flow?.stages[fresh.flow.at];
      if (!stage || stageNeedsWorktree(stage, (n) => projects.nodeMachine(project, n.machine) !== project.machine)) try {
        const w = await this.makeWorkspace(fresh);
        Object.assign(fresh, w.made);
        setupNote = w.setupNote;
      } catch (e) {
        this.d.store.updateTask(fresh.id, { status: "failed", error: errorText(e, hubLocale()) });
        return;
      }
      // Cancelled while its worktree was made: that worktree goes too.
      if (this.d.store.getTask(fresh.id)?.status !== "running") {
        if (fresh.worktree) void this.dropWorktree({ ...fresh });
        return;
      }
    }
    // A project task's workflow: its first stage starts with the worktree; the task's own turn is its code node.
    let stageNote: string | undefined;
    if (fresh.flow && fresh.kind !== "stage") {
      const go = await this.flows.enter(fresh.id);
      if (!go.turn) return;
      stageNote = go.extra;
      const now = this.d.store.getTask(fresh.id);
      if (now?.thinking) fresh.thinking = now.thinking;
    }

    const history = this.d.store.listMessages(conv.id, { limit: 50 });
    // Resumed: the agent has spoken here. A task put off before its first turn (every brain at its limit, its
    // computer off) has heard nothing yet: it starts from its goal, not from "continue".
    const resumed = history.some((m) => m.role === "assistant");
    // What reached the task before it started (its starter's clarifications, the user's words on its page).
    // Inputs still being prepared join through steering afterwards; do not deliver their text twice.
    const pendingInputs = history.filter((m) => m.parts.some((p) => p.type === "input_status" && p.state === "queued"));
    // The notes of the task's own script (scriptFirst) reach the agent as its handover, not as messages.
    const scriptNote = (m: Message) => m.role === "system" && m.parts.some((p) => p.type === "text" && p.text.startsWith(SCRIPT_RUN_MARK));
    const readyHistory = history.slice(1).filter((m) => !scriptNote(m) && !m.parts.some((p) => p.type === "input_status" && p.state === "sending"));
    const notes = (resumed ? pendingInputs : readyHistory).flatMap((m) => m.parts.flatMap((p) => (p.type === "text" && p.text.trim() ? [p.text.trim()] : [])));
    const sender = fresh.kind === "message" ? this.threadSender(fresh) : undefined;
    // A teammate's thread reads as their message; the reply is the answer.
    const thread = (): string =>
      resumed
        ? ["Continue where you stopped; your reply goes back to your teammate.", ...notes].join("\n\n")
        : [`Message from your teammate ${sender!.name} (agent "${sender!.id}"). Your reply goes back to them automatically.`, "", fresh.goal, ...notes.flatMap((n) => ["", n])].join("\n");
    const prompt = sender
      ? thread()
      : fresh.kind === "goal"
        ? [goalPrompt(fresh, !resumed, goalLimit(fresh.rounds ?? 0)), ...notes].join("\n\n")
        : resumed && handover === undefined
        ? ["Continue working on the task from where you stopped.", ...notes].join("\n\n")
        : [
            `Task: ${fresh.title}`,
            "",
            fresh.goal,
            ...(handover !== undefined ? ["", handover] : []),
            ...(setupNote ? ["", setupNote] : []),
            ...(notes.length ? ["", "Messages that came after the task was created:", ...notes] : []),
            ...(stageNote ? ["", stageNote] : []),
            "",
            taskEnding(fresh),
          ].join("\n");

    // The files the task was created with come with its first turn; later ones with the inputs that brought them.
    // (`history` is the latest 50 messages: its first one is the opening only while the task is that short.)
    const first = !resumed && history.length < 50 && !pendingInputs.includes(history[0]) ? history[0] : undefined;
    const opening = first?.parts.filter((p): p is AttachmentPart => p.type === "attachment") ?? [];
    const attachments = [...opening, ...pendingInputs.flatMap((m) => m.parts.filter((p): p is AttachmentPart => p.type === "attachment"))];
    const r = await this.runTurn(conv, prompt, { task: fresh, inputMessageIds: pendingInputs.map((m) => m.id), ...(attachments.length ? { attachments } : {}), ...(opening.length ? { handed: true } : {}) });
    // A run counts against the day's budget once it really ran, not for each look at whether its brains are back.
    if (fresh.background && !fresh.goalId && r.errorCode !== "brain-offline") this.countUsage(agent.id, "background_run");
    await this.afterTaskTurn(fresh.id, r);
  }

  /**
   * A task that starts with its skill's script (Task.script, a trigger's scriptRun): the hub runs the script in a
   * session of the task's own that has no brain, each of its calls decided as the agent's (ToolGateway.call). Returns
   * nothing when the task needs no agent now (it is done, waits for a card, or was stopped), else the note the agent
   * takes the task with (script-runs.ts). The run's notes stay in the thread: a task found with them never runs its
   * script again (runTask), since nobody knows which of its steps are done.
   */
  private async scriptFirst(task: Task, agent: AgentDef, conv: Conversation): Promise<string | undefined> {
    const name = task.skill!;
    const say = (text: string) => void this.d.store.addMessage({ conversationId: conv.id, role: "system", parts: [{ type: "text", text }], status: "complete", taskId: task.id });
    const skill = this.d.skills.get(name);
    const code = skill?.taught ? readSkillScript(skill) : undefined;
    if (!skill || code === undefined) {
      const note = scriptMissing(name);
      say(note);
      return note;
    }
    this.d.store.updateTask(task.id, { status: "running", resumeAt: undefined, error: undefined });
    const prior = this.d.store.activeSession(conv.id, agent.id);
    if (prior) this.d.store.updateSession(prior.id, { status: "closed" });
    // The hub runs the script itself, whatever computer the task is placed on: that one matters once the agent takes it.
    const { row } = this.d.store.createSession({
      conversationId: conv.id,
      taskId: task.id,
      agentId: agent.id,
      brainRef: formatBrainRef({ brainId: SCRIPT_BRAIN, machineId: "local" }),
      background: task.background,
      tainted: !!task.tainted || !!prior?.tainted,
    });
    mkdirSync(this.workspacePath(row), { recursive: true });
    say(scriptStarted(name));
    // Stop, or the hub stopping: the script's next call is refused, which ends the run there.
    const off = () => this.stopped || this.d.store.getTask(task.id)?.status === "cancelled";
    const run = await runSkillScript(code, task.script!.input, {
      call: async (tool, input) =>
        off() ? { content: [{ type: "text", text: "The task was stopped." }], isError: true, _meta: { status: "denied" } } : this.d.gateway.call(row.id, tool, input),
      sites: skill.sites,
    });
    // The hub stopped leading under the script: nothing more is written here, and the leader finds the run cut off.
    if (this.stopped) return undefined;
    this.d.habits?.used(name, !run.ok);
    this.d.audit.append(`agent:${agent.id}`, "skill.script.run", name, {
      ok: run.ok,
      calls: run.trace.length,
      ms: run.ms,
      noModel: true,
      taskId: task.id,
      ...(task.triggerId ? { triggerId: task.triggerId } : {}),
      ...(run.halted ? { halted: run.halted } : {}),
      ...(run.error ? { error: run.error.slice(0, 300) } : {}),
    });
    const cur = this.d.store.getTask(task.id);
    if (!cur || cur.status === "cancelled") {
      this.d.store.updateSession(row.id, { status: "closed" });
      return undefined;
    }
    if (run.ok) {
      const words = scriptWords(run.value);
      const value = scriptValue(run.value);
      const finished = t("task.scriptDone", { skill: name });
      say(`${SCRIPT_RUN_MARK} The script of the skill "${name}" finished: ${run.trace.length} call(s), ${(run.ms / 1000).toFixed(1)} s.`);
      this.d.store.addMessage({ conversationId: conv.id, role: "assistant", agentId: agent.id, parts: [{ type: "text", text: words ?? finished }], status: "complete", taskId: task.id });
      this.d.store.updateSession(row.id, { status: "closed" });
      const done = this.d.store.updateTask(task.id, { status: "done", result: words ?? (value ? `${finished}\n${value}` : finished), error: undefined });
      // A report is the script's own words; a run that returned none says nothing (its script calls notify to be heard).
      if (done?.deliver === "report" && words) await this.d.notifier.deliverReport(done);
      return undefined;
    }
    if (run.halted === "approval") {
      // The card is in front of the person: the task waits for it with no model (onDeferredApproved, onDeferredDenied).
      say(scriptWaiting(name, run));
      this.d.store.updateTask(task.id, { status: "waiting_approval", result: t("task.scriptWaits", { skill: name }) });
      return undefined;
    }
    const note = scriptHandover(name, run, code);
    say(note);
    return note;
  }

  /**
   * The first turn of an agent whose task's script waited for a card (scriptFirst): the task itself, how far its
   * script got, and the person's answer. Any later turn gets the answer alone.
   */
  private afterScriptCard(task: Task, note: string): string {
    if (!task.script || !task.skill) return note;
    const history = this.d.store.listMessages(task.conversationId, { limit: 50 });
    if (history.some((m) => m.role === "assistant")) return note;
    const ran = scriptNoteIn(history, task.skill);
    return ran === undefined ? note : [`Task: ${task.title}`, "", task.goal, "", ran, "", note, "", taskEnding(task)].join("\n");
  }

  /** Look at the tasks again at `at` (the time one waiting is due), not only on the next sweep. */
  private wakeAt(at: string): void {
    const w = setTimeout(() => {
      this.wakes.delete(w);
      this.scheduleTasks();
    }, Math.max(0, Date.parse(at) - Date.now()));
    w.unref();
    this.wakes.add(w);
  }

  /**
   * A task that could not run only for now (its brains not connected, its brain broke the turn off): it goes back in line
   * to try again later, with the reason on it. Undefined once it has waited long enough (or broke too often): it fails.
   */
  private retryLater(task: Task, r: TurnResult): { resumeAt: string; error: string } | undefined {
    // The digest has its own time: its card goes out without the writer (notifier.ts).
    if ((r.errorCode !== "brain-offline" && !r.broken) || task.deliver === "digest") {
      this.waiting.delete(task.id);
      return undefined;
    }
    const w = this.waiting.get(task.id) ?? { since: Date.now(), broken: 0 };
    if (r.broken) w.broken++;
    w.off = !r.broken;
    this.waiting.set(task.id, w);
    // Placed on a computer (or its agent bound to computers): it waits for that computer to come online.
    const agent = this.d.agents.get(task.agentId);
    const at = taskPlacement(task) ?? "local";
    const placedOn = at !== "local" && at !== this.here() ? this.computerName(at) : undefined;
    const machines = placedOn ?? (agent && bound(agent.machines) && !onMachine("local", agent.machines, this.here(), this.d.canonicalMachine) ? this.boundNames(agent) : undefined);
    w.machines = machines;
    const window = machines ? this.waits.machineMs : this.waits.brainMs;
    if (w.broken > MAX_BROKEN_RETRIES || Date.now() - w.since >= window) {
      this.waiting.delete(task.id);
      return undefined;
    }
    const error = r.broken ? t("task.retrying") : machines ? t("task.waitingMachine", { machines }) : t("task.waitingBrain");
    return { resumeAt: new Date(Date.now() + (r.broken ? Math.min(this.waits.everyMs, 30_000) : this.waits.everyMs)).toISOString(), error };
  }

  /** Where a task stands after a turn: waiting (a limit, an approval, the answer to its question), failed, or done and reported. */
  private async afterTaskTurn(taskId: string, r: TurnResult): Promise<void> {
    // The hub stopped leading under the turn: the task went back to the queue for the leader (standby()).
    if (this.stopped) return;
    let cur = this.d.store.getTask(taskId);
    if (!cur || cur.status === "cancelled") {
      this.reached.delete(taskId);
      this.added.delete(taskId);
      return;
    }
    // Over its budget, the turn did not start: it is kept, and the task waits for the person (projects/budget.ts). A
    // session of goal work ends there instead: its goal waits for the next day (goals/engine.ts).
    if (r.overBudget) {
      if (cur.goalId && !cur.projectId) this.d.goals?.()?.stopForBudget(cur);
      return;
    }
    // What its turn changed in its worktree: which of the project's other tasks change the same files (projects/overlap.ts).
    if (cur.projectId) void this.d.projects?.()?.overlap.touch(cur.id, { force: true });
    // A goal the person paused stays paused, also when the pause cut its turn off.
    if (cur.kind === "goal" && cur.status === "paused" && !cur.resumeAt) return;
    // A project task's review turn that hit a limit: the review goes on without it (the facts page), the task waits for the person.
    if (r.limited && cur.flow?.writing && cur.kind !== "stage") return this.flows.reviewTurnStopped(cur.id);
    if (r.limited) {
      this.d.store.updateTask(cur.id, {
        status: "paused",
        resumeAt: r.limited.resetAt ?? new Date(Date.now() + 30 * 60_000).toISOString(),
        error: t("task.limitLater"),
      });
      return;
    }
    const later = this.retryLater(cur, r);
    if (later) {
      this.d.store.updateTask(cur.id, { status: "queued", ...later, ...(r.text ? { result: r.answer || r.text } : {}) });
      this.wakeAt(later.resumeAt);
      return;
    }
    // Its brain broke off once too often: what it said so far stands, and the chat says why it stopped.
    if (r.broken && r.error && r.text) this.d.store.addMessage({ conversationId: cur.conversationId, role: "system", parts: [{ type: "error", message: r.error }], status: "complete", taskId: cur.id });
    if (cur.kind === "goal") cur = this.d.store.updateTask(cur.id, { rounds: (cur.rounds ?? 0) + 1 }) ?? cur;
    if (r.error && !r.text) {
      this.reached.delete(cur.id);
      this.added.delete(cur.id);
      // It waited for its brains (or tried again after they broke off) quietly: the chat says why it stopped now.
      if (r.errorCode === "brain-offline" || r.broken) this.d.store.addMessage({ conversationId: cur.conversationId, role: "system", parts: [{ type: "error", message: r.error }], status: "complete", taskId: cur.id });
      this.d.store.updateTask(cur.id, { status: "failed", error: r.error });
      // A workflow's node task: its node is red (the engine decides what next); its task's code node: red too.
      if (cur.kind === "stage") return this.flows.stageTaskEnded(cur.id, { text: r.text, error: r.error });
      if (cur.flow) await this.flows.codeTurnFailed(cur.id, r.error);
      // A teammate who cannot answer tells the sender, not the user.
      if (cur.kind === "message") {
        await this.tellStarter(cur, `[System] ${this.agentLabel(cur.agentId)} could not answer your message (thread ${cur.id}): ${r.error}`);
        return;
      }
      // The digest's writer failed: the hub sends the card instead.
      if (cur.deliver === "digest") {
        await this.d.notifier.digestWritten(cur.id, undefined);
        return;
      }
      const who = this.d.agents.get(cur.agentId);
      const body = humanFailure(r.error, r.errorCode === "no-brain" ? "no-brain" : undefined, who ? agentName(who, hubLocale()) : cur.agentId);
      const title = t("notify.failedTitle", { title: cur.title });
      // A run nobody waits for right now (a trigger's check, an agent's own work on a goal) fails quietly: a row in
      // the Inbox with what failed and why, no banner and no sound; it leaves once the run goes through again. A
      // report that did not come is news the person hears, like any task they or an agent started.
      if (cur.background && cur.deliver !== "report" && (cur.createdBy === "trigger" || cur.goalId)) {
        this.d.notifier.news({ title, body, agentId: cur.agentId, taskId: cur.id, triggerId: cur.triggerId });
        return;
      }
      // From a schedule it carries the schedule: the person's feedback on that schedule (muted, less) covers its failures too.
      await this.d.notifier.notify({ level: "notify", title, body, agentId: cur.agentId, taskId: cur.id, triggerId: cur.triggerId });
      return;
    }
    if (r.awaitingApproval) {
      this.d.store.updateTask(cur.id, { status: "waiting_approval", result: r.text });
      return;
    }
    // Over its budget: the turn's end is kept from the workflow (nothing new starts from it) until the person says go on.
    if (cur.projectId && (await this.budget.holdEnd(cur, r))) return;
    if (cur.question) {
      // A project task's result is its workflow's (the coder's answer, then the report): talk at a gate does not replace it.
      this.d.store.updateTask(cur.id, { status: "waiting_input", result: cur.flow ? cur.result : r.text || cur.result, error: undefined });
      return;
    }
    if (cur.kind === "goal") {
      const summary = this.reached.get(cur.id);
      this.reached.delete(cur.id);
      if (summary === undefined) return this.nextGoalRound(cur, r);
      this.d.store.updateTask(cur.id, { status: "done", result: summary.trim() || r.answer || r.text, error: undefined });
      await this.reportTaskDone(this.d.store.getTask(cur.id)!);
      return;
    }
    // A workflow's node task reports to the engine, not to a chat; a project task's turn goes on in its workflow.
    if (cur.kind === "stage") {
      this.d.store.updateTask(cur.id, { status: "done", result: r.answer || r.text, error: undefined });
      return this.flows.stageTaskEnded(cur.id, { text: r.text, answer: r.answer });
    }
    if (cur.flow) return this.flows.codeTurnEnded(cur.id, { text: r.text, answer: r.answer });
    // A thread's reply, a report and the digest are what the person reads: the final answer, without the narration.
    this.d.store.updateTask(cur.id, { status: "done", result: cur.kind === "message" || cur.deliver ? r.answer || r.text : r.text, error: undefined });
    // The trigger's run went through: quiet news of its earlier failures has nothing to say any more.
    if (cur.triggerId) this.d.notifier.settleNews({ triggerId: cur.triggerId });
    await this.reportTaskDone(this.d.store.getTask(cur.id)!);
  }

  /** A goal not reached yet: its next round, or, every GOAL_ROUNDS of them, a pause the person hears about. */
  private async nextGoalRound(goal: Task, r: TurnResult): Promise<void> {
    const rounds = goal.rounds ?? 0;
    if (rounds % GOAL_ROUNDS !== 0) {
      this.d.store.updateTask(goal.id, { status: "queued", result: r.answer || r.text || goal.result, error: undefined });
      setImmediate(() => this.scheduleTasks());
      return;
    }
    this.d.store.updateTask(goal.id, { status: "paused", result: r.answer || r.text || goal.result, error: t("goal.roundsUsed", { n: rounds }) });
    await this.d.notifier.notify({
      level: "notify",
      title: t("notify.goalPausedTitle", { title: goal.title }),
      body: t("notify.goalPausedBody", { n: rounds, more: GOAL_ROUNDS }),
      agentId: goal.agentId,
      taskId: goal.id,
    });
  }

  /** goal_report: the goal is reached (it ends, the summary its result) or needs the person (asked as task_ask asks). */
  async reportGoal(taskId: string, status: "achieved" | "blocked", summary: string): Promise<{ ok: boolean; text: string }> {
    const task = this.d.store.getTask(taskId);
    if (task?.kind !== "goal") return { ok: false, text: "goal_report works only inside a goal (a task the person started with /goal). Here, just finish your reply." };
    if (status === "blocked") return this.askStarter(taskId, summary);
    this.reached.set(taskId, summary);
    return { ok: true, text: "Noted: the goal is reached. End your turn now; your summary goes to the person." };
  }

  /** The person's /goal pause: the goal stops where it is (its turn too) until /goal resume. */
  pauseGoal(taskId: string): Task | undefined {
    const g = this.d.store.getTask(taskId);
    if (g?.kind !== "goal") return undefined;
    const paused = this.d.store.updateTask(g.id, { status: "paused", resumeAt: undefined });
    this.interrupt(g.conversationId);
    return paused;
  }

  /** /goal resume: the next round; one that paused at its rounds gets GOAL_ROUNDS more. A goal that is going stays as it is. */
  resumeGoal(taskId: string): Task | undefined {
    const g = this.d.store.getTask(taskId);
    if (g?.kind !== "goal") return undefined;
    if (g.status !== "paused" && g.status !== "interrupted") return g;
    const r = this.d.store.updateTask(g.id, { status: "queued", resumeAt: undefined, error: undefined });
    setImmediate(() => this.scheduleTasks());
    return r;
  }

  /**
   * Something for a task (its starter's answer or clarification, the user's words on its page): it joins the running
   * turn, waits for the first turn of a task that has not started, or gives the task another turn. The user's words
   * take a finished task up again, a cancelled one too (an agent starts a new task instead), and its starter hears.
   */
  async wakeTask(task: Task, text: string, opts: Pick<TurnOpts, "replyChannel" | "quote" | "attachments" | "speech" | "taint" | "fromUser" | "inputMessageIds"> = {}): Promise<"steered" | "queued" | "started" | "cancelled"> {
    // The task waits on its budget: the person's words are their answer. A plain yes or no is all of it; anything else
    // is a yes too, and their words go on to the task as ever.
    if (opts.fromUser && task.projectId && this.budget.paused(task) && (await this.budget.answer(task, opts.quote ?? text)) !== "more") {
      for (const id of opts.inputMessageIds ?? []) this.inputStatus(id, "steered");
      return "started";
    }
    const cur = this.d.store.getTask(task.id) ?? task;
    const words = truncate((opts.quote ?? text).trim(), ADDED_CHARS);
    // The person writing to a task stopped on a red stage (or at a gate): back to rework with their words.
    // At an open review only what decides goes to the flow; a question is an ordinary message to the task's agent.
    if (opts.fromUser && this.flows.takesWords(cur) && (await this.flows.personWrote(cur.id, words)) === "handled") {
      for (const id of opts.inputMessageIds ?? []) this.inputStatus(id, "steered");
      return "started";
    }
    if (cur.status === "cancelled") {
      if (!opts.fromUser) return "cancelled";
      const thread = this.d.store.getConversation(cur.conversationId);
      if (!thread) return "cancelled";
      // Back in line: it starts, or goes on from where it was cut off, with the words waiting in its thread. Not before
      // the turn the cancel cut off has ended: its end would take a task back in line for one that just finished.
      void this.enqueue(thread.id, async () => {
        const now = this.d.store.getTask(cur.id);
        if (now?.status !== "cancelled") return;
        this.d.store.updateTask(now.id, { status: "queued", resumeAt: undefined, error: undefined });
        this.reopened(now, words);
        setImmediate(() => this.scheduleTasks());
      });
      return "queued";
    }
    // Outside content stays marked in every session of the task from now on.
    if (opts.taint && !cur.tainted) this.d.store.updateTask(cur.id, { tainted: true });
    if (await this.steerInto(cur.conversationId, text, opts)) {
      for (const id of opts.inputMessageIds ?? []) this.inputStatus(id, "steered");
      if (opts.fromUser) this.added.get(cur.id)?.push(words);
      return "steered";
    }
    if (cur.status === "queued") return "queued";
    const conv = this.d.store.getConversation(cur.conversationId);
    if (!conv) return "cancelled";
    if (opts.fromUser && (cur.status === "done" || cur.status === "failed")) this.reopened(cur, words);
    void this.enqueue(conv.id, async () => {
      const now = this.d.store.getTask(cur.id);
      if (!now || now.status === "cancelled") {
        for (const id of opts.inputMessageIds ?? []) this.inputStatus(id, "failed");
        return;
      }
      this.d.store.updateTask(now.id, { status: "running", resumeAt: undefined, error: undefined });
      const r = await this.runTurn(conv, text, { ...opts, task: now });
      await this.afterTaskTurn(now.id, r);
    });
    return "started";
  }

  /**
   * The person took a finished task up again by writing in its thread. The agent that started it hears: a note in its
   * conversation, taken into its turn if one is running and with no turn of its own otherwise (it reads the words on
   * the task's line among its open tasks, and with the new result).
   */
  private reopened(task: Task, words: string): void {
    if (task.createdBy !== "agent" || task.kind === "message" || !task.parentConversationId) return;
    const parent = this.d.store.getConversation(task.parentConversationId);
    if (!parent) return;
    // Words written in a row before its turn began are all its starter's to read.
    this.added.set(task.id, [...(this.added.get(task.id) ?? []), words]);
    const was = task.status === "done" ? "finished" : task.status;
    const note = [
      `[System] The user wrote in the thread of task ${task.id} “${task.title}”, which was ${was}: ${words}`,
      "The task is working again with it, and its new result will come here as a message. Nothing for you to do now.",
    ].join("\n");
    this.d.store.addMessage({ conversationId: parent.id, role: "system", parts: [{ type: "text", text: note }], status: "complete", taskId: task.id });
    if (parent.kind !== "group") void this.steerInto(parent.id, note).catch(() => {});
  }

  /** Who hears from a task: the dialog or task that started it, or, for one the user started, its agent's dialog. */
  private starterOf(task: Task): Conversation | undefined {
    return task.parentConversationId ? this.d.store.getConversation(task.parentConversationId) : this.d.store.agentConversation(task.agentId);
  }

  /**
   * A task's question or result for whoever started it: joins their turn if one is running, else starts one. What a
   * task that read outside content says marks the starter's session too: relaying it does not make it clean.
   */
  private async tellStarter(task: Task, note: string): Promise<void> {
    const parent = this.starterOf(task);
    if (!parent) return;
    this.d.store.addMessage({ conversationId: parent.id, role: "system", parts: [{ type: "text", text: note }], status: "complete", taskId: task.id });
    const taint = this.carriesTaint(task) ? { taint: true } : {};
    const parentTask = parent.taskId ? this.d.store.getTask(parent.taskId) : undefined;
    if (parentTask) {
      await this.wakeTask(parentTask, note, taint);
      return;
    }
    if (parent.kind !== "group" && (await this.steerInto(parent.id, note, taint))) return;
    // In a group chat, the member who wrote to the teammate hears the reply.
    const sender = parent.kind === "group" && task.kind === "message" ? { agentId: this.threadSender(task).id } : {};
    void this.enqueue(parent.id, () => {
      const asked = parent.kind === "group" ? undefined : this.askedFor(parent.id, task);
      return this.runTurn(parent, note, { ...taint, ...sender, ...(asked ? { replyTo: asked } : {}) });
    });
  }

  /** The user's message a task (or a message to a teammate) came from, if the user wrote more since: the report replies to it. */
  private askedFor(conversationId: string, task: Task): { messageId: string; text: string } | undefined {
    const msgs = this.d.store.listMessages(conversationId, { limit: 200 });
    const at = msgs.findLastIndex((m) => m.parts.some((p) => p.type === "task" && p.taskId === task.id));
    const fromUser = (m: Message) => m.role === "user" && !m.agentId;
    const asked = at < 0 ? undefined : msgs.slice(0, at).findLast(fromUser);
    if (!asked || !msgs.slice(at).some(fromUser)) return undefined;
    const said = asked.parts.flatMap((p) => (p.type === "text" ? [p.text] : p.type === "attachment" ? [`📎 ${p.name}`] : [])).join(" ");
    return { messageId: asked.id, text: truncate(said.replace(/\s+/g, " ").trim(), 200) };
  }

  /** For whoever started a task that waits in line for its agent's busy brain: who is busy with what. */
  private queuedNote(task: Task): string {
    const doing = this.d.store
      .listTasks({ status: ["running"], limit: 200 })
      .filter((t) => t.agentId === task.agentId && t.id !== task.id)
      .map((t) => `“${t.title}”`);
    const what = doing.length ? `working on ${doing.slice(0, 3).join(", ")}` : "in another conversation";
    const who = this.agentLabel(task.agentId);
    return task.kind === "message"
      ? `[System] ${who} is busy right now (${what}): your message (thread ${task.id}) waits in line, and they will answer as soon as they are free.`
      : `[System] Task ${task.id} “${task.title}” waits in line: ${who} is busy right now (${what}) and will start it as soon as they are free.`;
  }

  /** The task (or thread) was started or messaged with outside content, or read some itself. */
  /** A workflow task's work read outside content: the task or its session, or one of its stage tasks or theirs. */
  private flowTainted(task: Task): boolean {
    if (this.carriesTaint(task)) return true;
    const kids = this.d.store.db.prepare("select id from tasks where parent_task_id = ? and kind = 'stage'").all(task.id) as Array<{ id: string }>;
    return kids.some((k) => {
      const c = this.d.store.getTask(k.id);
      return !!c && this.carriesTaint(c);
    });
  }

  private carriesTaint(task: Task): boolean {
    return !!(this.d.store.getTask(task.id) ?? task).tainted || !!this.d.store.activeSession(task.conversationId, task.agentId)?.tainted;
  }

  private markTainted(row: SessionRow): void {
    if (row.tainted) return;
    this.d.store.updateSession(row.id, { tainted: true });
    row.tainted = true;
  }

  private agentLabel(agentId: string): string {
    const a = this.d.agents.get(agentId);
    return a ? agentName(a, hubLocale()) : agentId;
  }

  /** Who opened a teammate's thread: its `from`, else the agent of its first message or of the conversation it came from. */
  private threadSender(task: Task): { id: string; name: string } {
    const id =
      task.from ??
      this.d.store.firstMessage(task.conversationId)?.agentId ??
      (task.parentConversationId ? this.d.store.getConversation(task.parentConversationId)?.agentId : undefined) ??
      task.agentId;
    return { id, name: this.agentLabel(id) };
  }

  /** An agent of the team by id or by name (in any language), "@" or not. */
  private findAgent(ref: string): AgentDef | undefined {
    const key = ref.trim().replace(/^@/, "").toLocaleLowerCase();
    const list = this.d.agents.list();
    return (
      list.find((a) => a.id.toLocaleLowerCase() === key) ??
      list.find((a) => [a.name, ...Object.values(a.i18n ?? {}).map((x) => x?.name)].some((n) => n?.trim().toLocaleLowerCase() === key))
    );
  }

  /** Messages to teammates written from the conversation since the user last wrote there (a teammate writing in a thread is not the user). */
  private teamMessagesSinceUser(conversationId: string): number {
    const msgs = this.d.store.listMessages(conversationId, { limit: 200 });
    const from = msgs.findLastIndex((m) => m.role === "user" && !m.agentId) + 1;
    return msgs.slice(from).reduce((n, m) => n + m.parts.filter((p) => p.type === "task" && p.text !== undefined).length, 0);
  }

  /** The thread this agent has with the teammate from this conversation that a new message continues: open, or answered within the hour. */
  private openThread(conversationId: string, to: string, from: string): Task | undefined {
    return this.d.store
      .listTasks({ limit: 300 })
      .find(
        (t) =>
          t.kind === "message" &&
          t.parentConversationId === conversationId &&
          t.agentId === to &&
          !["cancelled", "failed"].includes(t.status) &&
          (OPEN_TASK.includes(t.status) || Date.now() - Date.parse(t.updatedAt) < THREAD_FRESH_MS) &&
          this.threadSender(t).id === from,
      );
  }

  /**
   * team_message: an agent writes to a teammate, the way a person writes to a colleague. Underneath it is a task of
   * kind "message" (a thread): the teammate answers there, and the reply comes back like a task's result. Writing to
   * the same teammate again continues the thread. Nothing waits for the reply, so agents cannot deadlock each other.
   */
  async messageTeammate(to: string, text: string, from: TeamSender): Promise<{ ok: boolean; text: string }> {
    const agent = this.findAgent(to);
    if (!agent) return { ok: false, text: `No teammate "${to}". The team: ${this.d.agents.list().map((a) => `${a.id} (${agentName(a, hubLocale())})`).join(", ")}.` };
    if (agent.id === from.agentId) return { ok: false, text: "That is you. Write to a teammate, or do it yourself." };
    if (!text.trim()) return { ok: false, text: "Nothing to send: write what you want to say." };
    const sent = this.teamMessagesSinceUser(from.conversationId);
    if (sent >= MAX_TEAM_MESSAGES) {
      return { ok: false, text: `You have written to teammates ${sent} times since the user last wrote here. Stop now and tell the user where things stand; go on when they answer.` };
    }
    const name = agentName(agent, hubLocale());
    const thread = this.openThread(from.conversationId, agent.id, from.agentId);
    let taskId: string;
    if (thread) {
      this.d.store.addMessage({ conversationId: thread.conversationId, role: "user", agentId: from.agentId, parts: [{ type: "text", text }], status: "complete", taskId: thread.id });
      if (thread.question) this.answered(thread);
      const how = await this.wakeTask(thread, `${this.agentLabel(from.agentId)} (your teammate) writes:\n${text}`, from.tainted ? { taint: true } : {});
      if (how === "cancelled") return { ok: false, text: `Your thread with ${name} was cancelled meanwhile. Write again to start a new one.` };
      taskId = thread.id;
    } else {
      if (!from.nest) return { ok: false, text: "Tasks and threads are already nested too deep here: do this part yourself." };
      taskId = this.createTask({
        agentId: agent.id,
        goal: text,
        title: truncate(text.replace(/\s+/g, " ").trim(), 60),
        parentConversationId: from.conversationId,
        parentTaskId: from.taskId,
        background: from.background,
        createdBy: "agent",
        kind: "message",
        tainted: from.tainted,
        from: from.agentId,
      }).id;
    }
    this.attachPart(from.conversationId, { type: "task", taskId, text });
    this.d.audit.append(`agent:${from.agentId}`, "team.message", taskId, { to: agent.id, continued: !!thread });
    return {
      ok: true,
      text:
        `Sent to ${name} (thread ${taskId}${thread ? ", continued" : ""}). Their reply comes back here as a message — into this turn if you are still working. ` +
        "Do not wait for it: carry on, or tell the user in a few words that you asked and end your turn.",
    };
  }

  /** A teammate's reply fills the oldest line in the sender's conversation still waiting for one. */
  private fillReply(task: Task, reply: string): void {
    if (!task.parentConversationId) return;
    for (const m of this.d.store.listMessages(task.parentConversationId, { limit: 100 })) {
      const i = m.parts.findIndex((p) => p.type === "task" && p.taskId === task.id && p.text !== undefined && p.reply === undefined);
      if (i < 0) continue;
      this.d.store.updateMessage(m.id, { parts: m.parts.map((p, j) => (j === i ? { ...p, reply } : p)) });
      return;
    }
  }

  /** task_ask: the question goes to whoever started the task; the task waits for the answer once its turn ends. */
  async askStarter(taskId: string, question: string): Promise<{ ok: boolean; text: string }> {
    const task = this.d.store.getTask(taskId);
    if (!task) return { ok: false, text: "This task no longer exists." };
    if (task.kind === "stage")
      return { ok: false, text: 'You run one node of a workflow on your own: nobody answers questions here. Decide yourself; if the job cannot be done, call workflow_verdict with "fail" (or "changes" for the coder) and say why.' };
    const parent = this.starterOf(task);
    if (!parent) return { ok: false, text: "Nobody to ask: the conversation that started this task is gone. Decide yourself, or say what you need in your result." };
    this.d.store.updateTask(task.id, { question });
    this.d.store.setTaskAsksStarter(task.id, true);
    const agent = this.d.agents.get(task.agentId);
    const who = agent ? agentName(agent, hubLocale()) : task.agentId;
    await this.tellStarter(
      task,
      [
        `[System] Task ${task.id} “${task.title}” (${who}${this.taskWhere(task)}) asks you: ${question}`,
        `If you know the answer (from this conversation or memory), reply with task_message (taskId "${task.id}"). If only the user can answer, ask them in one short message and pass their answer on with task_message.`,
      ].join("\n"),
    );
    const starter = parent.taskId ? "the task that started yours" : parent.agentId === task.agentId && !task.parentConversationId ? "you, in your dialog with the user" : "the agent that started this task";
    return {
      ok: true,
      text: `Asked ${starter}. Go on with anything that does not depend on the answer; if nothing is left, end your turn: the answer arrives as a message and you continue then.`,
    };
  }

  /**
   * A task waits for the person (core `tasks.waitForPerson`: a plugin asked them for what only they can do, on their
   * Mac): it gets the open question task_ask gives it, with no message to whoever started it. As after task_ask, the
   * wait begins when the turn that is running ends: the task is then waiting_input, which is no finish and no report,
   * and a goal gets no next round. A task with no turn running keeps its state and waits after its next turn.
   * What the person did (conversations.tell with the task's id), their own words in its thread, or its starter's
   * task_message end the wait. A task that is unknown, done, failed or cancelled waits for nobody: an error.
   */
  waitForPerson(taskId: string, question: string): Task {
    const q = question.trim();
    if (!q) throw new Error("question is required: what the task waits for the person to do");
    const task = this.d.store.getTask(taskId);
    if (!task) throw new Error(`No task ${taskId}.`);
    if (task.status === "done" || task.status === "failed" || task.status === "cancelled") throw new Error(`Task ${taskId} is ${task.status}: it waits for nobody.`);
    return this.d.store.updateTask(task.id, { question: truncate(q, 2000) }) ?? task;
  }

  /**
   * The person did, or answered, what a task waited for them with (waitForPerson): the wait is over, and the task's
   * next turn may be its last. Not for a question asked of whoever started the task (task_ask): their answer ends
   * that one. True when a wait ended.
   */
  personAnswered(taskId: string): boolean {
    const task = this.d.store.getTask(taskId);
    if (!task?.question || task.status === "cancelled" || this.d.store.taskAsksStarter(task.id)) return false;
    this.answered(task);
    return true;
  }

  /** A task's open question got its answer. */
  private answered(task: Pick<Task, "id">): void {
    this.d.store.updateTask(task.id, { question: undefined });
  }

  /** task_message / task_cancel are for whoever started the task (a dialog, a parent task) and for the task's own agent. */
  private mayDirect(task: Task, from: { agentId: string; conversationId: string; taskId?: string }): boolean {
    return task.parentConversationId === from.conversationId || (!!from.taskId && task.parentTaskId === from.taskId) || task.agentId === from.agentId;
  }

  /** task_message: an answer, a clarification or a change of plan for a task, delivered right away. */
  async messageTask(taskId: string, text: string, from: { agentId: string; conversationId: string; taskId?: string; tainted?: boolean }): Promise<{ ok: boolean; text: string }> {
    const task = this.d.store.getTask(taskId);
    if (!task) return { ok: false, text: `No task ${taskId}.` };
    if (!this.mayDirect(task, from)) return { ok: false, text: "You can message only the tasks you started." };
    if (task.status === "cancelled") return { ok: false, text: "That task was cancelled. Start a new one with task_delegate if the work is still needed." };
    // The answer to the task's own question is no question for the task; anything else may be one, and the task's next
    // task_tell is then its answer (tellFromTask). A thread's reply goes back by itself.
    const mayAsk = !task.question && task.kind !== "message";
    const note = `[System] ${this.agentLabel(from.agentId)}, who started this task, writes: ${text}${mayAsk ? "\n(If they ask you something, answer with task_tell — it reaches them at once — and go on with the work.)" : ""}`;
    this.d.store.addMessage({ conversationId: task.conversationId, role: "system", parts: [{ type: "text", text: note }], status: "complete", taskId: task.id });
    if (task.question) this.answered(task);
    if (mayAsk) this.d.store.updateTask(task.id, { owesReply: true });
    const how = await this.wakeTask(task, note, from.tainted ? { taint: true } : {});
    const said = {
      steered: "Delivered: the task is working and takes it at its next step.",
      queued: "Delivered: the task reads it when it starts.",
      started: "Delivered: the task continues with it.",
      cancelled: "The task was cancelled meanwhile.",
    }[how];
    return { ok: how !== "cancelled", text: `${said} If you asked it something, its answer comes here as a message; so does its result.` };
  }

  /**
   * task_tell: a task says something to whoever started it without ending its turn. It is the task's last word on its
   * line, for the person. When its starter wrote to it and has not heard back, it is the answer and reaches them at
   * once; otherwise it is progress, and nobody is woken for it (the starter reads it with its next turn's open tasks).
   */
  async tellFromTask(taskId: string, text: string): Promise<{ ok: boolean; text: string }> {
    const task = this.d.store.getTask(taskId);
    if (!task) return { ok: false, text: "This task no longer exists." };
    if (task.kind === "message") return { ok: false, text: "In a thread your reply goes back to your teammate by itself when you finish: just write it." };
    const said = text.trim();
    if (!said) return { ok: false, text: "Nothing told: give `text`, one or two lines on where the work stands." };
    this.d.store.updateTask(task.id, { progress: { text: said, at: nowIso() }, ...(task.owesReply ? { owesReply: false } : {}) });
    if (!task.owesReply || !this.starterOf(task)) return { ok: true, text: "Noted: the person sees it under the task. Nobody answers it; go on with the work." };
    const agent = this.d.agents.get(task.agentId);
    const who = agent ? agentName(agent, hubLocale()) : task.agentId;
    await this.tellStarter(task, `[System] Task ${task.id} “${task.title}” (${who}${this.taskWhere(task)}) replies: ${said}\nIt is still working; its result comes when it finishes.`);
    return { ok: true, text: "Delivered to whoever started this task, as your answer. Go on with the work." };
  }

  /**
   * task_status: how a task stands, for an agent. Its state, the step it is on now, what it last said, its open
   * question, its result; and, for whoever may direct it (mayDirect), the tail of its thread (task-thread.ts).
   * `taint`: the task read outside content, so what it says carries it.
   */
  lookTask(taskId: string, from: { agentId: string; conversationId: string; taskId?: string }, o: { last?: number; skip?: number } = {}): { ok: boolean; text: string; taint?: boolean } {
    const task = this.d.store.getTask(taskId);
    if (!task) return { ok: false, text: `No task ${taskId}.` };
    const time = (iso: string) => clockTime(iso, this.d.settings.get().timezone);
    const agent = this.d.agents.get(task.agentId);
    const state = task.kind === "message" && task.status === "running" ? "answering" : (TASK_STATE[task.status] ?? task.status);
    const lines = [`Task ${task.id} “${task.title}” — ${agent ? agentName(agent, hubLocale()) : task.agentId}${this.taskWhere(task)}, since ${time(task.createdAt)}: ${state}`, `Goal: ${truncate(task.goal, 2000)}`];
    const now = this.stepOf(task);
    if (now) lines.push(`Now: ${now}`);
    if (task.progress) lines.push(`Last update (${time(task.progress.at)}): ${task.progress.text}`);
    if (task.question) lines.push(`Asked: ${task.question}`);
    if (this.mayDirect(task, from)) {
      const tail = threadLines(this.d.store.listMessages(task.conversationId, { limit: 500 }), o);
      if (tail.lines.length) {
        const older = tail.from > 1 ? `; skip: ${tail.total - tail.from + 1} reads older` : "";
        lines.push("", `Thread (entries ${tail.from}–${tail.from + tail.lines.length - 1} of ${tail.total}, oldest first${older}):`, ...tail.lines);
      } else lines.push("", tail.total ? "Thread: nothing older." : "Thread: nothing yet.");
    }
    if (task.result) lines.push("", "Result:", task.result);
    if (task.error) lines.push("", `Error: ${task.error}`);
    return { ok: true, text: lines.join("\n"), ...(this.carriesTaint(task) ? { taint: true } : {}) };
  }

  /** The step a task's turn is on now ("command: npm test"; without `detail`, "command"), while one runs. */
  private stepOf(task: Task, detail = true): string | undefined {
    if (task.status !== "running") return undefined;
    const work = this.d.activity?.view().flatMap((m) => m.work).find((w) => w.taskId === task.id);
    return work ? (detail ? stepLine(work) : work.step) : undefined;
  }

  /** task_cancel from whoever may direct the task. */
  cancelTaskFrom(taskId: string, from: { agentId: string; conversationId: string; taskId?: string }): { ok: boolean; text: string } {
    const task = this.d.store.getTask(taskId);
    if (!task) return { ok: false, text: `No task ${taskId}.` };
    if (!this.mayDirect(task, from)) return { ok: false, text: "You can cancel only the tasks you started." };
    if (["done", "failed", "cancelled"].includes(task.status)) return { ok: true, text: `Task ${task.id} is already ${task.status}.` };
    this.cancelTask(task.id);
    return { ok: true, text: `Task ${task.id} “${task.title}” cancelled.` };
  }

  /** The computers a task can run on: the hub's own first, then the paired ones. */
  computers(): Array<{ id: string; aliases?: string[]; name: string; online: boolean; gpus?: string[]; commands?: boolean }> {
    const gpus = (list: string[] | undefined) => (list?.length ? { gpus: list } : {});
    const machines = this.d.machines?.() ?? [];
    return [
      { id: "local", aliases: machines.filter((m) => m.sameHost).map((m) => m.id), name: localComputerName(machines), online: true, ...gpus(this.d.gpus?.()) },
      ...machines.filter((m) => !m.sameHost).map((m) => ({ id: m.id, name: m.name, online: m.status === "online", ...gpus(m.info?.gpus), ...(m.info && !m.info.commands ? { commands: false } : {}) })),
    ];
  }

  /** The id an agent's binding names the hub's own computer by: its replica id in a cluster, else "local". */
  private here(): string {
    return this.d.here?.() ?? "local";
  }

  /** A computer's name for people: the hub's own, a paired machine, or another replica of the hub. */
  computerName(id: string): string {
    return id === "local" || id === this.here() ? localComputerName(this.d.machines?.()) : (this.d.machineName(id) ?? id);
  }

  /** The computers a bound agent works on, by name ("box, vps"). */
  private boundNames(agent: AgentDef): string {
    return (agent.machines ?? []).map((m) => this.computerName(m)).join(", ");
  }

  /** The agent's brains for a kind of work, in order: its own with the pool of machines (expandBrains), on its computers only. */
  private ownBrains(agent: AgentDef, kind: WorkKind, choice: ThinkingChoice): string[] {
    return onMachines(homeRefs(expandBrains(brainsFor(agent, kind, choice), this.d.brains.list().map((b) => b.ref)), this.d.homeMachine?.()), agent.machines, this.here(), this.d.canonicalMachine);
  }

  /**
   * What the chat says when none of a bound agent's computers can think now: the hub's own always can, a paired machine
   * while it is connected, another replica of the hub while the machine that serves its computer is (own-node.ts; with
   * none, nothing runs there while this one leads). Undefined when it can.
   */
  private machinesOff(agent: AgentDef): string | undefined {
    if (!bound(agent.machines)) return undefined;
    // By the computer each names: another replica's computer is online while the machine that serves it is.
    const canonical = (id: string) => this.d.canonicalMachine?.(id) ?? id;
    const online = new Set((this.d.machines?.() ?? []).filter((m) => m.status === "online").map((m) => canonical(m.id)));
    if (agent.machines.some((m) => m === "local" || m === this.here() || online.has(canonical(m)) || canonical(m) === this.here())) return undefined;
    return t("chat.machinesOff", { agent: agentName(agent, hubLocale()), machines: this.boundNames(agent), count: agent.machines.length });
  }

  /**
   * The brain that has a model the person named ("Opus", for one task or in a work rule), with the model's id there:
   * among the agent's brains for tasks, or all of the hub's without one; the named `brain` only; those on `machine` first.
   * The brain comes back as the person or the rule would name it (its id, wherever it runs).
   */
  async modelBrain(model: string, o: { agentId?: string; brain?: string; machine?: string } = {}): Promise<{ brain: string; model: string } | { error: string }> {
    const agent = o.agentId ? this.d.agents.get(o.agentId) : undefined;
    if (o.agentId && !agent) return { error: `No agent ${o.agentId}.` };
    const all = agent ? this.ownBrains(agent, "task", thinkingFor(agent, "task")) : this.d.brains.list().map((b) => b.ref);
    const idOf = (ref: string) => ref.split("@")[0];
    const named = o.brain ? all.filter((r) => (o.brain!.includes("@") ? sameBrain(r, o.brain!) : parseBrainRef(r).brainId === o.brain || idOf(r) === o.brain)) : all;
    const canonical = (id: string) => this.d.canonicalMachine?.(id === "local" ? this.here() : id) ?? id;
    const there = (r: string) => (o.machine && canonical(parseBrainRef(r).machineId) === canonical(o.machine) ? 0 : 1);
    const refs = [...named].sort((a, z) => there(a) - there(z));
    const found = await brainOfModel(this.d.brains, refs.filter((r) => this.d.brains.has(r)), model);
    if (found) return { brain: o.brain ?? idOf(found.ref), model: found.model };
    // What they have, by kind of brain, for the next try.
    const lists = new Map<string, string[]>();
    for (const r of refs) {
      if (lists.has(idOf(r)) || !this.d.brains.has(r)) continue;
      const probe = await this.d.brains.probe(r, 10 * 60_000).catch(() => undefined);
      if (probe?.models?.length) lists.set(idOf(r), probe.models);
    }
    const have = [...lists].map(([id, models]) => `${id}: ${models.join(", ")}`).join("; ");
    return { error: `No model "${model}"${o.brain ? ` on ${o.brain}` : agent ? ` among ${agent.id}'s brains` : ""}.${have ? ` Models: ${have}.` : " None of them lists its models now."}` };
  }

  /**
   * task_delegate's `machine`: preserve the requested computer, without freezing a brain before its probe.
   */
  placeTask(agentId: string, machine: string): { machineId: string; machineName: string; note?: string; offline?: boolean } | { error: string } {
    const agent = this.d.agents.get(agentId);
    if (!agent) return { error: `No agent ${agentId}.` };
    const list = this.computers();
    const alias = this.d.machines?.().find((x) => x.sameHost && (x.id === machine || x.name.toLowerCase() === machine.trim().toLowerCase()));
    const key = alias ? "local" : machine.trim().toLowerCase();
    // One computer, whatever it is named by: "local", its machine id, or its replica id in a cluster (which machine_*
    // tools, folders and the hub's own hints use). A name the agent was given must never be refused here.
    const canon = (id: string) => this.d.canonicalMachine?.(id === "local" ? this.here() : id) ?? id;
    const same = (x: { id: string; aliases?: string[] }) => [x.id, ...(x.aliases ?? [])].some((id) => canon(id) === canon(machine.trim()));
    const m = list.find((x) => x.id.toLowerCase() === key || x.aliases?.includes(machine) || x.name.toLowerCase() === key) ?? list.find(same) ?? list.find((x) => x.name.toLowerCase().includes(key));
    if (!m) return { error: `No computer "${machine}". Computers: ${list.map((x) => `${x.name} (${x.id}${x.online ? "" : ", offline"})`).join(", ")}.` };
    if (!onMachine(m.id, agent.machines, this.here(), this.d.canonicalMachine)) {
      const names = this.boundNames(agent);
      return { error: `${agentName(agent, hubLocale())} works only on ${names}. Place the task there, or ask the user whether to change the agent's computers.` };
    }
    return { machineId: m.id, machineName: m.name, ...(!m.online ? { offline: true } : {}) };
  }

  /**
   * A fingerprint of what a session is opened with: the agent, the tools, the connections. A change there changes what
   * comes before the conversation, so the session gets a new prompt. The team and the rules for where work goes are not
   * in it: a dialog hears of those in a message (briefing), and keeps its prompt.
   */
  private stampOf(agent: AgentDef, conv: Conversation, kind: WorkKind, ref: string): string {
    // The brain's process starts with the CLI's own connections that are on: another set, another process.
    const on = this.d.connections?.(ref) ?? [];
    return fingerprint(sessionStamp(agent, conv, kind, this.d.toolNames?.()) + (on.length ? `|connections:${on.join(",")}` : ""));
  }

  /**
   * What the next turn does with the session it would go on in (session-life.ts): keep its prompt, resume with a new
   * one, or start afresh from the recap. Only a dialog starts afresh; a task keeps its history (its brain compacts it).
   */
  private lifeOf(prior: SessionRow, agent: AgentDef, conv: Conversation, kind: WorkKind, ref: string, task: Task | undefined): LifePlan {
    return lifePlan(
      { resumable: !!prior.resumeToken, contextTokens: prior.contextTokens, baseTokens: prior.baseTokens, usedAt: prior.usedAt, stampSame: prior.stamp === this.stampOf(agent, conv, kind, ref) },
      { now: Date.now(), cap: task || conv.taskId ? Infinity : this.d.settings.get().dialogContextCap },
    );
  }

  /**
   * For a dialog's turn: the team and the rules as they are now, when its session was told others (prompt.ts
   * `dispatchBrief`). A session keeps the system prompt it started with, so this is how it hears of a new rule or
   * teammate. Undefined when it knows them.
   */
  private briefing(row: SessionRow, agent: AgentDef): string | undefined {
    const brief = dispatchBrief(this.dispatchContext(), agent.id);
    const now = fingerprint(brief);
    if (row.briefed === now) return undefined;
    const told = row.briefed;
    this.d.store.updateSession(row.id, { briefed: now });
    row.briefed = now;
    // A session from before the hub kept this has them in the prompt it was just opened with.
    return told ? briefingNote(brief) : undefined;
  }

  /** The team and the computers, for a dialog's prompt. */
  private dispatchContext(): NonNullable<Parameters<typeof buildSystemPrompt>[0]["dispatch"]> {
    const computers = this.computers();
    const name = (id: string) => computers.find((c) => c.id === id)?.name ?? this.d.machineName(id) ?? id;
    const brainIds = (refs: string[]) => [...new Set(refs.map((b) => parseBrainRef(b).brainId))];
    const team = this.d.agents.list().map((a) => ({
      id: a.id,
      name: agentName(a, hubLocale()),
      description: a.description,
      where: bound(a.machines) ? a.machines.map((m) => this.computerName(m)) : [...new Set(a.brains.map((b) => name(parseBrainRef(b).machineId)))],
      brains: brainIds(a.brains),
      skills: this.d.skills.ownOf(a.id),
    }));
    // Each kind of brain once: ready when one of them (on any computer) is signed in and answers.
    const listed = this.d.brains.list();
    const brains = brainIds(listed.map((b) => b.ref)).map((id) => {
      const of = listed.filter((b) => b.brainId === id);
      const ready = of.find((b) => b.probe?.available && b.probe.authenticated);
      const probe = (ready ?? of[0])?.probe;
      return { id, label: of[0]?.label ?? id, models: probe?.models ?? [], ready: !!ready };
    });
    const rules = this.rules.list().map((r) => ruleLine(r, (id) => this.computerName(id)));
    return { team, computers, brains, ...(rules.length ? { rules } : {}) };
  }

  /** ", on <computer>" for a task placed on another computer. */
  private taskWhere(task: Task): string {
    const id = taskPlacement(task) ?? "local";
    return id === "local" ? "" : `, on ${this.d.machineName(id) ?? id}`;
  }

  /** The `[Open tasks you started]` lines for a dialog's turns. */
  private openTasks(conversationId: string): string {
    const open = this.d.store.listTasks({ status: OPEN_TASK, limit: 200 }).filter((t) => t.parentConversationId === conversationId);
    if (!open.length) return "";
    const state: Partial<Record<TaskStatus, string>> = { ...TASK_STATE, waiting_input: "waiting for your answer" };
    const time = (iso: string) => clockTime(iso, this.d.settings.get().timezone);
    const lines = open.slice(0, 12).map((t) => {
      const a = this.d.agents.get(t.agentId);
      const asked = t.question ? `; asked you: ${truncate(t.question, 300)}` : "";
      const who = a ? agentName(a, hubLocale()) : t.agentId;
      if (t.kind === "message") return `- ${t.id} your message to ${who} “${t.title}”: ${t.status === "running" ? "answering" : (state[t.status] ?? t.status)}${asked}`;
      const added = this.added.get(t.id);
      const more = added ? `; the user added in its thread: ${truncate(added.join(" / "), 300)}` : "";
      // What a task that read outside content says and does is outside content: here only the kind of step it is on,
      // and that it said something.
      const marked = this.carriesTaint(t);
      const now = this.stepOf(t, !marked);
      const update = !t.progress ? "" : marked ? `; wrote an update at ${time(t.progress.at)} (task_status shows it)` : `; last update ${time(t.progress.at)}: ${truncate(t.progress.text.replace(/\s+/g, " "), 200)}`;
      return `- ${t.id} “${t.title}” — ${who}${this.taskWhere(t)}: ${state[t.status] ?? t.status}${now ? ` (now: ${now})` : ""}${update}${asked}${more}`;
    });
    return `[Open tasks you started]\n${lines.join("\n")}`;
  }

  private async reportTaskDone(task: Task): Promise<void> {
    // Its result is the answer its starter still waited for.
    if (task.owesReply) this.d.store.updateTask(task.id, { owesReply: false });
    const result = taskResult(task);
    if (task.deliver === "report") {
      await this.d.notifier.deliverReport(task);
      return;
    }
    if (task.deliver === "digest") {
      await this.d.notifier.digestWritten(task.id, task.result);
      return;
    }
    // A teammate's reply: under the sender's message line, and to the sender, who carries on with it.
    if (task.kind === "message") {
      this.fillReply(task, truncate(task.result ?? "", 4000));
      await this.tellStarter(task, `[System] ${this.agentLabel(task.agentId)} replied (thread ${task.id}):\n${result}`);
      return;
    }
    if (task.createdBy === "agent" && task.parentConversationId) {
      const added = this.added.get(task.id);
      this.added.delete(task.id);
      const how = added ? `is finished again, after the user wrote in its thread: ${added.join(" / ")}` : "is finished.";
      await this.tellStarter(task, `[System] Task ${task.id} “${task.title}” ${how}\nResult:\n${result}`);
      return;
    }
    if (task.createdBy === "user") {
      await this.d.notifier.notify({ level: "notify", title: t("notify.taskDone", { title: task.title }), body: result, agentId: task.agentId, taskId: task.id });
    }
    // Trigger tasks report through the agent's own notify() call.
  }

  /**
   * A project task's work is done and the person checks it now (its end review): its starter hears the result at once
   * (an agent goes on with it; nothing waits on the check), the person who started it gets "ready to check".
   */
  private async reportReviewing(task: Task): Promise<void> {
    if (task.owesReply) this.d.store.updateTask(task.id, { owesReply: false });
    const result = taskResult(task);
    if (task.createdBy === "agent" && task.parentConversationId) {
      await this.tellStarter(task, `[System] Task ${task.id} “${task.title}” is done. The person is checking it now (a review); nothing waits on that for you.\nResult:\n${result}`);
      return;
    }
    if (task.createdBy === "user") await this.d.notifier.notify({ level: "notify", title: t("notify.taskChecking", { title: task.title }), body: result, agentId: task.agentId, taskId: task.id });
  }

  // ---------- deferred approvals ----------

  private async onDeferredApproved(a: Approval): Promise<void> {
    // A ship node's card (a tainted task's delivery): the engine ships on the yes.
    if (a.tool === SHIP_CARD) {
      await this.flows.cardAnswered(a, true);
      this.d.approvals.markExecuted(a.id, { content: [{ type: "text", text: "Shipping." }] });
      return;
    }
    const result = await this.d.gateway.executeApproved(a);
    const conv = this.d.store.getConversation(a.conversationId);
    if (!conv) return;
    const note = `[System] The user approved the action “${a.summary}”. It has been carried out.\nResult${result.isError ? " (error)" : ""}:\n${truncate(resultText(result), 4000)}`;
    this.d.store.addMessage({ conversationId: conv.id, role: "system", parts: [{ type: "text", text: note }], status: "complete", taskId: a.taskId });
    const task = a.taskId ? this.d.store.getTask(a.taskId) : undefined;
    if (task && task.status === "waiting_approval") {
      this.d.store.updateTask(task.id, { status: "running" });
      void this.enqueue(conv.id, async () => {
        const r = await this.runTurn(conv, this.afterScriptCard(task, note), { task });
        await this.afterTaskTurn(task.id, r);
      });
    } else {
      // In a group chat, the member whose action it was carries on.
      void this.enqueue(conv.id, () => this.runTurn(conv, note, conv.kind === "group" ? { agentId: a.agentId } : {}));
    }
  }

  /**
   * The person allowed an action auto mode had stopped: the agent hears it may run that very call again (it goes
   * through once, ApprovalService.takeAllowance). A task waits for it no more than for any note.
   */
  private async onBlockedAllowed(a: Approval): Promise<void> {
    const conv = this.d.store.getConversation(a.conversationId);
    if (!conv) return;
    const note = `[System] The user allowed the action auto mode stopped: “${a.summary}”. If you still need it, run exactly the same call again: it goes through this once.`;
    const task = a.taskId ? this.d.store.getTask(a.taskId) : undefined;
    if (await this.steerInto(conv.id, note)) return;
    this.d.store.addMessage({ conversationId: conv.id, role: "system", parts: [{ type: "text", text: note }], status: "complete", taskId: a.taskId });
    if (task?.status === "cancelled") return;
    if (task && !["running", "queued"].includes(task.status)) {
      this.d.store.updateTask(task.id, { status: "running" });
      void this.enqueue(conv.id, async () => {
        const r = await this.runTurn(conv, note, { task });
        await this.afterTaskTurn(task.id, r);
      });
    } else if (!task) {
      void this.enqueue(conv.id, () => this.runTurn(conv, note, conv.kind === "group" ? { agentId: a.agentId } : {}));
    }
  }

  private async onDeferredDenied(a: Approval): Promise<void> {
    if (a.tool === SHIP_CARD) return this.flows.cardAnswered(a, false);
    const conv = this.d.store.getConversation(a.conversationId);
    if (!conv) return;
    // A card nobody answered in time ends like a no, and says which of the two it was.
    const expired = a.status === "expired";
    const note = expired
      ? `[System] The request to approve the action “${a.summary}” expired: the user did not answer it in ${this.d.settings.get().approvalExpireHours} hours. It was not carried out.`
      : `[System] The user declined the action “${a.summary}”.`;
    this.d.store.addMessage({ conversationId: conv.id, role: "system", parts: [{ type: "text", text: note }], status: "complete", taskId: a.taskId });
    const task = a.taskId ? this.d.store.getTask(a.taskId) : undefined;
    if (task && task.status === "waiting_approval") this.d.store.updateTask(task.id, { status: "done", result: (task.result ?? "") + `\n\n${t(expired ? "task.expiredSuffix" : "task.declinedSuffix")}` });
  }

  private attachApprovalPart(a: Approval): void {
    // One the person asked for in their own words is a quiet line of what was done, never a card to answer; so is
    // one auto mode stopped (with its reason and "Allow").
    const asked = a.resolvedVia === "request";
    const quiet = asked || a.status === "blocked";
    const part: MessagePart = {
      type: "approval",
      approvalId: a.id,
      summary: a.summary,
      status: quiet ? a.status : "pending",
      ...(a.ask ? { ask: a.ask } : {}),
      ...(asked ? { asked: true } : {}),
      ...(a.auto ? { auto: a.auto } : {}),
      ...(NO_STANDING_YES.has(a.tool) ? { once: true as const } : {}),
    };
    const msgId = this.streamingMessage.get(a.conversationId);
    const m = msgId ? this.d.store.getMessage(msgId) : undefined;
    if (m) this.d.store.updateMessage(m.id, { parts: [...m.parts, part] });
    // Asked outside a turn (a replica waiting for the vault key, a card left from before a restart): the card is a
    // message of its own, or the person would only get a reminder without buttons.
    else if (this.d.store.getConversation(a.conversationId)) {
      this.d.store.addMessage({ conversationId: a.conversationId, role: "assistant", agentId: a.agentId, parts: [part], status: "complete" });
    }
    // A task's question for the person also shows where the person is: in the dialog that started it, under the
    // task's line, so they answer without opening the task. So does what auto mode stopped there: its "Allow" is the
    // person's to press. Only a line of what the person asked for themselves stays in the task.
    const dialog = asked ? undefined : this.starterDialog(a.taskId);
    if (dialog) this.d.store.addMessage({ conversationId: dialog.id, role: "assistant", agentId: dialog.agentId, parts: [{ type: "task", taskId: a.taskId! }, part], status: "complete" });
  }

  /** A card for this approval is in its conversation or in the dialog that started its task. */
  private hasApprovalPart(a: Approval): boolean {
    const where = [a.conversationId, this.starterDialog(a.taskId)?.id].filter((c): c is string => !!c);
    return where.some((c) => this.d.store.listMessages(c, { limit: 200 }).some((m) => m.parts.some((p) => p.type === "approval" && p.approvalId === a.id)));
  }

  private updateApprovalPart(a: Approval): void {
    const where = [a.conversationId, this.starterDialog(a.taskId)?.id].filter((c): c is string => !!c);
    for (const conversationId of where) {
      for (const m of this.d.store.listMessages(conversationId, { limit: 50 })) {
        if (m.parts.some((p) => p.type === "approval" && p.approvalId === a.id)) {
          this.d.store.updateMessage(m.id, {
            parts: m.parts.map((p) => (p.type === "approval" && p.approvalId === a.id ? { ...p, status: a.status, ...(a.ask ? { ask: a.ask } : {}) } : p)),
          });
        }
      }
    }
  }

  /** The conversation the person started a task from (through the tasks that started it): a dialog or a group chat. */
  private starterDialog(taskId: string | undefined): Conversation | undefined {
    let task = taskId ? this.d.store.getTask(taskId) : undefined;
    for (let depth = 0; task && depth < 6; depth++) {
      const parent = task.parentConversationId ? this.d.store.getConversation(task.parentConversationId) : undefined;
      if (parent && parent.kind !== "task" && !parent.taskId) return parent;
      task = task.parentTaskId ? this.d.store.getTask(task.parentTaskId) : undefined;
    }
    return undefined;
  }

  // ---------- turns ----------

  /**
   * Where a session's brain works, for deciding its own tools (native-permission.ts): a project task's worktree on
   * the project's computer (a paired computer's path is judged as written), else its own folder.
   */
  sessionWorkspace(s: { agentId: string; taskId?: string; conversationId: string; brainRef?: string }): string {
    const task = s.taskId ? this.d.store.getTask(s.taskId) : undefined;
    const ref = s.brainRef ? parseBrainRef(s.brainRef).machineId : "local";
    const p = this.projectOf(task, ref);
    if (task?.worktree && p) return this.placeOf(task, p).worktree;
    return this.workspacePath(s);
  }

  workspacePath(s: { agentId: string; taskId?: string; conversationId: string }): string {
    return join(this.d.config.dataDir, "workspaces", s.agentId, this.workspaceKey(s));
  }

  /**
   * A session's own folder: the hub's (its copy of it, for a session on another computer) and, for such a session,
   * the folder itself on that computer. Files put in either reach the other (file sync).
   */
  sessionFolder(s: { agentId: string; taskId?: string; conversationId: string; machineId?: string }): { hub: string; there?: string } {
    const hub = this.workspacePath(s);
    if (!s.machineId || s.machineId === "local") return { hub };
    const id = this.d.canonicalMachine?.(s.machineId) ?? s.machineId;
    const root = this.d.machines?.().find((m) => m.id === id)?.info?.workspacesRoot;
    if (!root) return { hub };
    return { hub, there: [root.replace(/[\\/]+$/, ""), s.agentId, this.workspaceKey(s)].join(root.includes("\\") ? "\\" : "/") };
  }

  /** A session's folder under its agent's: the task's or the conversation's, a channel's own for every run of it. */
  private workspaceKey(s: { taskId?: string; conversationId: string }): string {
    const feedId = s.taskId ? this.d.store.getTask(s.taskId)?.feedId : undefined;
    return feedId ? `feed-${feedId}` : (s.taskId ?? s.conversationId);
  }

  private limitedUntil(ref: string): string | undefined {
    const r = this.d.store.db.prepare("select until from brain_limits where brain_ref = ?").get(formatBrainRef(parseBrainRef(ref))) as { until: string } | undefined;
    return r && Date.parse(r.until) > Date.now() ? r.until : undefined;
  }

  private setLimited(ref: string, until: string, detail: string): void {
    this.d.store.db
      .prepare("insert into brain_limits(brain_ref, until, detail) values (?,?,?) on conflict(brain_ref) do update set until = excluded.until, detail = excluded.detail")
      .run(formatBrainRef(parseBrainRef(ref)), until, detail);
    this.d.bus.emit("brains.updated", {});
  }

  /** Brains of the agent in preference order that are connected, not rate-limited and not saturated. */
  /** Brains to try, in order; `reasons` explain the skipped ones and `hard` counts skips that waiting won't fix. */
  /** The user changed the agent's brains: its open conversations take the new order from their next turn. */
  brainsChanged(agentId: string): void {
    const at = this.d.settings.getKey<Record<string, string>>(BRAINS_CHANGED_KEY, {});
    this.d.settings.setKey(BRAINS_CHANGED_KEY, { ...at, [agentId]: nowIso() });
  }

  /**
   * The brain a conversation fell back to and stays on, until the user changes the agent's brains after that; never one
   * off the agent's computers.
   */
  private stayOn(agent: AgentDef, prior: SessionRow | undefined): string | undefined {
    const changedAt = this.d.settings.getKey<Record<string, string>>(BRAINS_CHANGED_KEY, {})[agent.id];
    if (!prior || (changedAt && changedAt > prior.createdAt)) return undefined;
    return onMachines([prior.brainRef], agent.machines, this.here(), this.d.canonicalMachine).length ? prior.brainRef : undefined;
  }

  /** `queue`: a task's or thread's turn waits for a busy brain; the user's own conversations are never held up by tasks. */
  private async candidates(agent: AgentDef, preferred?: string, only?: string[], queue = false): Promise<{ usable: string[]; earliestReset?: string; reasons: string[]; hard: number; busy: number; offline: string[]; setupOnly: boolean }> {
    const ordered = only ?? (preferred ? [preferred, ...agent.brains.filter((b) => formatBrainRef(parseBrainRef(b)) !== formatBrainRef(parseBrainRef(preferred)))] : agent.brains);
    const usable: string[] = [];
    const reasons: string[] = [];
    let hard = 0;
    let busy = 0;
    // Skips that setting up fixes (not connected, not installed, not signed in), as opposed to limits and load.
    let setup = 0;
    // Brains not connected now: their computer or plugin may be back in a minute.
    const offline: string[] = [];
    let earliestReset: string | undefined;
    const conc = this.d.settings.get().brainConcurrency;
    for (const ref of ordered) {
      if (!this.d.brains.has(ref)) {
        setup++;
        if (this.d.brainKinds?.().includes(parseBrainRef(ref).brainId) ?? true) offline.push(ref);
        reasons.push(t("brain.reason.notConnected", { ref }));
        continue;
      }
      const lim = this.limitedUntil(ref);
      if (lim) {
        reasons.push(t("brain.reason.limited", { ref, until: this.formatTime(lim) }));
        if (!earliestReset || lim < earliestReset) earliestReset = lim;
        continue;
      }
      if (queue && (this.brainLoad.get(formatBrainRef(parseBrainRef(ref))) ?? 0) >= conc) {
        busy++;
        reasons.push(t("brain.reason.busy", { ref }));
        continue;
      }
      const p = await this.d.brains.probe(ref);
      // Its host did not answer (the plugin restarting, the connection to its computer gone): not connected for now.
      if (p.unreachable) {
        setup++;
        offline.push(ref);
        reasons.push(t("brain.reason.notConnected", { ref }));
        continue;
      }
      if (!p.available || !p.authenticated) {
        hard++;
        setup++;
        reasons.push(p.detail ? t("brain.reason.detail", { ref, detail: p.detail }) : t(p.available ? "brain.reason.notSignedIn" : "brain.reason.unavailable", { ref }));
        continue;
      }
      usable.push(ref);
    }
    return { usable, earliestReset, reasons, hard, busy, offline, setupOnly: ordered.length > 0 && setup === ordered.length };
  }

  /**
   * A dialog's turn whose brains (or computers) are only away for now waits for them instead of saying it cannot start,
   * with the live step "offline" as its status line in the chat (and in the machines block, on `where`'s computer).
   * "again": something changed or a while passed, look again; "expired": past the wait, the chat says why as before;
   * "ended": Stop, or the hub stopped leading (nothing more is written).
   */
  private async awaitBrains(conv: Conversation, agent: AgentDef, wait: BrainWait, where: string): Promise<"again" | "expired" | "ended"> {
    if (this.stopped || wait.interrupted) return "ended";
    wait.since ??= Date.now();
    const left = (conv.kind === "group" ? Math.min(this.waits.dialogMs, GROUP_WAIT_MS) : this.waits.dialogMs) - (Date.now() - wait.since);
    if (left <= 0) return "expired";
    wait.where = where;
    if (!wait.shown) {
      wait.shown = true;
      this.brainWaits.set(wait.key, wait);
      this.d.activity?.start(wait.key, { brainRef: where, agentId: agent.id, conversationId: conv.id, ...(conv.kind === "group" ? { title: conv.title } : {}), step: "offline" });
    }
    await new Promise<void>((resolve) => {
      let timer: NodeJS.Timeout | undefined;
      const done = () => {
        clearTimeout(timer);
        wait.wake = undefined;
        resolve();
      };
      timer = setTimeout(done, Math.min(left, this.waits.everyMs, LOOK_AGAIN_MS));
      wait.wake = done;
    });
    return this.stopped || wait.interrupted ? "ended" : "again";
  }

  /** The wait is over (a brain came, or the turn ended): its status line goes. */
  private endBrainWait(wait: BrainWait): void {
    if (!wait.shown) return;
    wait.shown = false;
    this.brainWaits.delete(wait.key);
    this.d.activity?.end(wait.key);
  }

  private wakeBrainWaits(): void {
    for (const w of [...this.brainWaits.values()]) w.wake?.();
  }

  /** Resolves when a brain's turn ends, or after `ms`. */
  private brainFreed(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.freed.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.freed.add(done);
    });
  }

  /** Every other brain the hub lists, quickest first: what an agent none of whose own brains is set up thinks with. */
  private otherBrains(order: readonly string[]): string[] {
    return this.d.brains
      .list()
      .map((b) => b.ref)
      .filter((r) => !order.some((o) => sameBrain(o, r)))
      .sort((a, b) => brainSpeed(a) - brainSpeed(b));
  }

  /** One setup card per wait: none while the last one still has no answer after it. */
  private addSetupCard(conversationId: string): void {
    const recent = this.d.store.listMessages(conversationId, { limit: 10 });
    const card = recent.findLastIndex((m) => m.parts.some((p) => p.type === "brain_setup"));
    if (card >= 0 && card > recent.findLastIndex((m) => m.role === "assistant")) return;
    this.d.store.addMessage({ conversationId, role: "system", parts: [{ type: "brain_setup" }], status: "complete" });
  }

  /** A moment in the hub's language and time zone, for messages people read. */
  private formatTime(iso: string): string {
    const d = new Date(iso);
    try {
      return d.toLocaleString(hubLocale(), { timeZone: this.d.settings.get().timezone, dateStyle: "short", timeStyle: "short" });
    } catch {
      return d.toLocaleString(hubLocale());
    }
  }

  /** `fresh`: the session replaces one that cannot be resumed (another brain, no token): its first turn needs the recap. */
  private async openSession(
    conv: Conversation,
    agent: AgentDef,
    brainRef: string,
    task: Task | undefined,
    prior?: SessionRow,
    pick?: Pick<Route, "model" | "effort">,
    plan?: LifePlan,
  ): Promise<{ row: SessionRow; handle: BrainHandle; fresh: boolean }> {
    // A session of the agent's own goal work runs as that goal allows: read-only for an explore goal (goals/engine.ts).
    if (task?.goalId) agent = this.d.goals?.()?.sessionAgent(agent, task) ?? agent;
    const background = task?.background ?? false;
    const ref = parseBrainRef(brainRef);
    // How it thinks: what the router chose for this request, else the choice for this kind of work as a model and an
    // effort of this brain.
    const kind = workKind(task);
    const choice = task ? taskThinking(agent, kind, task.thinking) : thinkingFor(agent, kind);
    const probe = await this.d.brains.probe(formatBrainRef(ref)).catch(() => undefined);
    const thinking = pick
      ? { ...(pick.model ? { model: pick.model } : {}), ...(pick.effort ? { effort: pick.effort } : {}), ...(choice.preset ? { preset: choice.preset } : {}) }
      : resolveThinking(choice, formatBrainRef(ref), probe, agent.model);
    const sameBrain = prior && formatBrainRef(parseBrainRef(prior.brainRef)) === formatBrainRef(ref);
    let row: SessionRow;
    let token: string;
    if (sameBrain && prior) {
      // A conversation too long to resume cheaply starts over in the same session: from the recap, not the history.
      if (plan === "fresh" && prior.resumeToken) {
        this.d.store.updateSession(prior.id, { resumeToken: null });
        prior.resumeToken = undefined;
        this.d.audit.append("core", "session.renew", prior.id, { agent: agent.id, conversation: conv.id, context: prior.contextTokens, base: prior.baseTokens, usedAt: prior.usedAt });
      }
      row = prior;
      token = this.d.store.rotateSessionToken(prior.id);
    } else {
      if (prior) this.d.store.updateSession(prior.id, { status: "closed" });
      const created = this.d.store.createSession({ conversationId: conv.id, taskId: task?.id, agentId: agent.id, brainRef: formatBrainRef(ref), background, tainted: prior?.tainted });
      row = created.row;
      token = created.token;
    }

    const local = ref.machineId === "local";
    // A project's task works in its worktree on the project's computer (the node's key for it there); the rest in
    // their own folders.
    const project = this.projectOf(task, ref.machineId);
    // A project task (or a node of one) at a stage that only reads: no worktree, the project's folder as it is, read only.
    const reading = project ? undefined : this.readingProjectOf(task, ref.machineId);
    const workspace = project
      ? local ? this.placeOf(task!, project).worktree : this.nodeWorkspace(task!, project)
      : local ? this.workspacePath(row) : `${agent.id}/${this.workspaceKey(row)}`;
    if (local && !project) mkdirSync(workspace, { recursive: true });
    const skills = this.d.skills.forAgent(agent, task?.skill);
    let skillsDir: string | undefined;
    // Nothing of the hub's lands in a project's worktree: its skills are listed in the prompt instead.
    if (local && !project && ref.brainId === "claude-code") skillsDir = join(workspace, ".claude", "skills");
    // Codex and Kimi Code both read a project's skills from .agents/skills.
    if (local && !project && (ref.brainId === "codex" || ref.brainId === "kimi")) skillsDir = join(workspace, ".agents", "skills");
    if (skillsDir) this.d.skills.materialize(skillsDir, skills);

    // The agent's project folders on this computer open in its sandbox; the prompt names them and the ones elsewhere.
    const projectFolder = reading ? [{ name: reading.name, path: reading.path, machine: reading.machine, access: "read" as const, note: "the project's folder as it is now: read only" }] : [];
    const folders = foldersOn([...projectFolder, ...(agent.folders ?? [])], ref.machineId, this.here());
    const folderPaths = local ? localFolders(folders, { dataDir: this.d.config.dataDir }) : { read: [], write: [] };
    // In a worktree the agent still reads its own folder (attachments, downloads, earlier work).
    if (local && project) folderPaths.read.push(this.workspacePath(row));
    const elsewhere = (agent.folders ?? []).filter((f) => !folders.includes(f)).map((f) => ({ ...f, computer: this.computerName(f.machine ?? "local") }));

    const s = this.d.settings.get();
    const resume = sameBrain ? prior?.resumeToken : undefined;
    // A conversation that goes on keeps the system prompt it started with: the provider's cache of it stays valid.
    const kept = resume && plan === "keep" ? prior?.systemPrompt : undefined;
    // Plugins write their part of a new prompt only: one that counts what it wrote as told to the session (memory's
    // facts about the person) would otherwise count what the kept prompt never got.
    const appended: string[] = [];
    if (kept === undefined) {
      const hook = await this.d.hooks.run("session.start", { sessionId: row.id, agentId: agent.id, conversationId: conv.id, taskId: task?.id, background }, (p) => p);
      appended.push(...(hook.results.map((r) => r?.appendSystemPrompt).filter(Boolean) as string[]));
    }
    const dispatch = conv.kind === "main" && !task && !background ? this.dispatchContext() : undefined;
    const systemPrompt = kept ?? buildSystemPrompt({
      agent,
      defaultAgent: agent.id === s.defaultAgent,
      timezone: s.timezone,
      language: s.language,
      consoleUrl: this.d.config.consoleUrl,
      task,
      background,
      skills,
      nativeSkills: !!skillsDir,
      appended,
      machine: { name: this.computerName(ref.machineId), local, ...(!local ? { commands: !!this.d.machines?.().find((m) => m.id === ref.machineId)?.info?.commands } : {}) },
      folders: folders.length || elsewhere.length ? { here: folders, elsewhere } : undefined,
      setup: background || task ? undefined : await this.d.setup?.promptBlock(agent.id),
      group: conv.kind === "group" ? { title: conv.title, members: this.groupMembers(conv) } : undefined,
      dispatch,
      ...(dispatch ? { projects: this.projectList() } : {}),
      ...(project ? { project: this.projectPrompt(project, task!) } : reading ? { project: { ...this.projectPrompt(reading, task!), worktree: reading.path, reading: true as const } } : {}),
      thread: task?.kind === "message" ? this.threadSender(task) : undefined,
      making: conv.kind === "setup" && conv.purpose ? { purpose: conv.purpose, ...(conv.entity ? { entity: conv.entity } : {}) } : undefined,
      thinking: { brain: this.d.brains.list().find((b) => b.ref === formatBrainRef(ref))?.label ?? formatBrainRef(ref), kind, ...thinking },
    });

    // Nothing limits the agent (UNRESTRICTED_PROFILE): no sandbox, no proxy, nothing its brain asks about.
    const free = agent.policyProfile === UNRESTRICTED_PROFILE;
    const env: Record<string, string> = {};
    if (local) this.d.egress.revokeOwner(`brain:${row.id}`);
    if (local && !free) {
      const proxyToken = this.d.egress.issueToken(`brain:${row.id}`, DEFAULT_BRAIN_EGRESS, { sessionId: row.id, conversationId: conv.id, agentId: agent.id, taskId: task?.id });
      const proxy = `http://${proxyToken}:x@127.0.0.1:${this.d.config.egressPort}`;
      Object.assign(env, { HTTPS_PROXY: proxy, HTTP_PROXY: proxy, https_proxy: proxy, http_proxy: proxy, NO_PROXY: "127.0.0.1,localhost,::1", no_proxy: "127.0.0.1,localhost,::1" });
    }

    const sessionOpts: BrainSessionOptions = {
      sessionId: row.id,
      agent,
      variant: ref.variant,
      ...(thinking.model ? { model: thinking.model } : {}),
      ...(thinking.effort ? { effort: thinking.effort } : {}),
      workspace,
      mcp: {
        url: `${local ? this.d.config.internalUrl : this.d.config.publicUrl}/mcp`,
        token,
        bridgeCommand: local ? [process.execPath, "--disable-warning=ExperimentalWarning", join(this.d.config.appRoot, "packages", "mcp-bridge", "src", "index.ts")] : [],
      },
      systemPrompt,
      skillsDir,
      claudePluginDirs: local && ref.brainId === "claude-code" ? this.d.claudePluginDirs() : [],
      resume,
      env,
      background,
      // A dialog the person talks in keeps its brain's process between turns (warm()), and is a front desk: its
      // brain only looks; commands and file changes go to tasks.
      ...(warmable(conv, task) ? { keepWarm: true } : {}),
      ...(!task && !conv.taskId && conv.kind !== "task" ? { frontDesk: true } : {}),
      // The brain's own shell and file tools stay in its folder; the rest it asks for (native-permissions.ts).
      ...(local && this.d.config.sandboxBrains && !free
        ? { confine: {
            ...confinement(this.d.config.dataDir, workspace, local && ref.brainId === "claude-code" ? this.d.claudePluginDirs() : [], undefined, folderPaths.write, folderPaths.read),
            permissionTool: NATIVE_PERMISSION_TOOL,
            network: { allowedDomains: ["*"] },
          } }
        : {}),
      // On a paired computer that allows commands, its brain asks the hub about them (auto mode, the person). With
      // nothing limiting it, what it still asks is for the person (questions, plans), and a paired computer's own
      // policy drops the flag (node brains.ts).
      ...(!local || free ? { askTool: NATIVE_PERMISSION_TOOL } : {}),
      ...(free ? { unrestricted: true } : {}),
      // What the person connected in the CLI itself and turned on for agents here (brain-connections.ts).
      ...(this.d.connections?.(formatBrainRef(ref)).length ? { connections: this.d.connections(formatBrainRef(ref)) } : {}),
      // A task keeps its whole history: its brain compacts it at the person's cap instead of near the model's limit.
      ...(task ? { compactWindow: s.taskContextCap } : {}),
    };
    const handle = await this.d.brains.create(formatBrainRef(ref), sessionOpts);
    const stamp = this.stampOf(agent, conv, kind, formatBrainRef(ref));
    this.live.set(row.id, { handle, brainRef: formatBrainRef(ref), ...(free ? { unrestricted: true } : {}), ...(!resume ? { newLife: true } : {}), ...(thinking.model ? { model: thinking.model } : {}), ...(thinking.effort ? { effort: thinking.effort } : {}) });
    // Its life, kept with it (session-life.ts): the prompt it has from here on, and what it was opened with and told.
    // A conversation that starts here has no size until its brain says.
    if (kept === undefined) {
      this.d.store.updateSession(row.id, {
        systemPrompt,
        stamp,
        briefed: dispatch ? fingerprint(dispatchBrief(dispatch, agent.id)) : null,
        usedAt: nowIso(),
        ...(!resume ? { contextTokens: null, baseTokens: null } : {}),
      });
      row = this.d.store.getSession(row.id) ?? row;
    }
    if (!sameBrain) this.d.audit.append("core", "session.open", row.id, { agent: agent.id, brain: formatBrainRef(ref), conversation: conv.id, task: task?.id });
    return { row, handle, fresh: !!prior && !resume };
  }

  /** The reply has a message to a teammate in it. */
  private wroteToTeammate(messageId: string | undefined): boolean {
    return !!messageId && !!this.d.store.getMessage(messageId)?.parts.some((p) => p.type === "task" && p.text !== undefined);
  }

  /**
   * The cards the hub delivered in a dialog since its agent's last reply (continuity.ts), as the note for its next turn,
   * and whether one of them came from outside content: then the session is marked before it reads them, as for a
   * tainted task's result relayed to its starter.
   */
  private deliveredSince(conversationId: string): { text: string; outside: boolean } | undefined {
    const timezone = this.d.settings.get().timezone;
    const cards = delivered(this.d.store.listMessages(conversationId, { limit: 60 }));
    const note = deliveredNote(cards, { at: (m) => clockTime(m.createdAt, timezone), outside: (m, p) => this.cardFromOutside(m, p) });
    return note && { ...note, text: this.d.redactor.text(note.text) };
  }

  /**
   * Whether a card the hub delivered came from outside content: the digest (its writer reads the channels' posts and
   * runs tainted), or one from a task or conversation that read some (a report run that browsed, a check's alert).
   */
  private cardFromOutside(m: Message, p: NotificationPart): boolean {
    if (cardKind(p) === "digest") return true;
    const n = p.notificationId ? this.d.notifier.get(p.notificationId) : undefined;
    const taskId = m.taskId ?? n?.taskId;
    const task = taskId ? this.d.store.getTask(taskId) : undefined;
    // A task that is gone cannot say it read nothing.
    if (taskId && !task) return true;
    if (task?.tainted) return true;
    const where = task?.conversationId ?? n?.conversationId;
    return !!where && this.d.store.conversationTainted(where);
  }

  /** The agent's tasks that ended, oldest first: its own work, not its replies in threads or a channel's gathering runs. */
  private finishedTasks(agentId: string, limit: number): Task[] {
    return this.d.store.finishedTasks(agentId, limit).reverse();
  }

  /** The times and names own-work.ts writes its lines with. */
  private ownWorkWords(agentId: string): Pick<OwnWork, "time" | "from"> {
    const timezone = this.d.settings.get().timezone;
    return {
      time: (iso) => clockTime(iso, timezone),
      from: (t) => {
        if (t.createdBy === "user") return " from the user";
        if (t.createdBy === "trigger") return " from a trigger";
        const by = this.startedBy(t);
        return by && by !== agentId ? ` from ${this.agentLabel(by)}` : "";
      },
    };
  }

  /** Whether any of what is shown of an agent's dialog and tasks came from outside content. */
  private workFromOutside(dialogId: string | undefined, messages: Message[], tasks: Task[]): boolean {
    if (tasks.some((t) => this.carriesTaint(t))) return true;
    if (!messages.length) return false;
    if (dialogId && this.d.store.conversationTainted(dialogId)) return true;
    return messages.some((m) => m.parts.some((p) => p.type === "notification" && this.cardFromOutside(m, p)));
  }

  /**
   * The `[Your recent work]` block for a session's next turn (own-work.ts): for a thread with a teammate and a task
   * a teammate started, which open knowing nothing of what the agent said in its dialog with the user or of the tasks
   * it finished. The first time the recent part; later only what is new. A task the agent's own dialog or the person
   * started carries what it needs in its goal, and a background run has its own job: those look with self_recall.
   * `outside`: some of it came from outside content.
   */
  private ownWorkOf(row: SessionRow, agent: AgentDef, task: Task | undefined): { text: string; outside: boolean } | undefined {
    if (!task || task.background) return undefined;
    const by = this.startedBy(task);
    if (task.kind !== "message" && (!by || by === agent.id)) return undefined;
    // A session that had a turn before the hub restarted heard the block with it.
    const seen = this.seenWork.get(row.id) ?? (row.resumeToken ? { at: row.updatedAt, ids: new Set<string>() } : undefined);
    const at = nowIso();
    const dialog = this.d.store.agentDialog(agent.id);
    const messages = (dialog ? this.d.store.listMessages(dialog.id, { limit: RECENT_MESSAGES, ...(seen ? { since: seen.at } : {}) }) : []).filter((m) => !seen?.ids.has(m.id));
    const from = seen?.at ?? new Date(Date.now() - RECENT_TASKS_MS).toISOString();
    const tasks = this.finishedTasks(agent.id, 200)
      .filter((t) => t.id !== task.id && t.updatedAt > from && !seen?.ids.has(t.id))
      .slice(-RECENT_TASKS);
    const text = recentWork({ dialog: messages, tasks, ...this.ownWorkWords(agent.id) }, { again: !!seen });
    // A reply still being written is shown when it is whole.
    const shown = [...messages.filter((m) => m.status !== "streaming").map((m) => m.id), ...tasks.map((t) => t.id)];
    this.seenWork.set(row.id, { at, ids: new Set([...(seen?.ids ?? []), ...shown]) });
    if (!text) return undefined;
    return { text: this.d.redactor.text(text), outside: this.workFromOutside(dialog?.id, messages, tasks) };
  }

  /**
   * self_recall: an agent looks into its own other sessions from any of them: its dialog with the user and the tasks
   * it finished, the latest or what mentions `query`. `taint`: some of what it shows came from outside content.
   */
  recallOwn(agentId: string, o: { query?: string; limit?: number } = {}): { text: string; taint?: boolean } {
    const dialog = this.d.store.agentDialog(agentId);
    const messages = dialog ? this.d.store.listMessages(dialog.id, { limit: RECALL_MESSAGES }) : [];
    let outside = false;
    const text = recallText(
      { dialog: messages, tasks: this.finishedTasks(agentId, RECALL_TASKS), ...this.ownWorkWords(agentId) },
      { ...o, shown: (tasks, shown) => (outside = this.workFromOutside(dialog?.id, shown, tasks)) },
    );
    return { text: this.d.redactor.text(text), ...(outside ? { taint: true } : {}) };
  }

  /**
   * What came before in a conversation, for a fresh session of `agent` there (continuity.ts): undefined when the agent
   * has not replied there yet. A card from outside content keeps its text out of the recap of a session that has not
   * read any (`tainted`): it is only named there.
   */
  private recapOf(conversationId: string, agent: AgentDef, tainted = false): string | undefined {
    const msgs = this.d.store.listMessages(conversationId, { limit: 160 });
    // In a group chat every member speaks under its own name.
    const group = this.d.store.getConversation(conversationId)?.kind === "group";
    const speaker = (m: Message) => {
      // A teammate writing in a thread.
      if (m.role === "user" && m.agentId) return this.agentLabel(m.agentId);
      if (m.role !== "assistant") return m.role === "user" ? "User" : "System";
      if (!m.agentId || m.agentId === agent.id) return "You";
      const a = this.d.agents.get(m.agentId);
      return a ? agentName(a, hubLocale()) : group ? m.agentId : "Assistant";
    };
    const first = this.d.store.firstMessage(conversationId);
    const r = recap(msgs, {
      speaker,
      self: agentName(agent, hubLocale()),
      ...(first && first.id !== msgs[0]?.id ? { first } : {}),
      ...(tainted ? {} : { cardBody: (m: Message, p: NotificationPart) => !this.cardFromOutside(m, p) }),
      maxChars: this.d.settings.get().recapMaxChars,
    });
    return r && this.d.redactor.text(r);
  }

  /**
   * The brains in the order a request should take them, each with the model and effort that fit it (model-router.ts),
   * or none when the choice is the person's exact model and effort. What it needs comes from the choice's preset
   * ("auto": the kind of work and, in a dialog, the message); what it is about from the task (or its goal's words).
   * Work on code needs a brain with its own hands. A brain the choice names comes first.
   */
  private async routeFor(agent: AgentDef, kind: WorkKind, choice: ThinkingChoice, text: string, task: Task | undefined, pool?: string[]): Promise<Route[]> {
    // The person's exact model and effort, or an agent from before `thinking` with its one model: as they chose.
    if (choice.model || choice.effort || (!choice.preset && agent.model)) return [];
    const need = needOf(choice.preset, kind, task ? task.goal : text);
    const skill = choice.skill ?? (task && kind === "task" ? skillOfGoal(task.goal) : undefined);
    const refs = pool ?? this.ownBrains(agent, kind, choice);
    const brains = await Promise.all(refs.map(async (ref) => ({ ref, probe: this.d.brains.has(ref) ? await this.d.brains.probe(ref, 10 * 60_000).catch(() => undefined) : undefined })));
    const routes = route(brains, { need, ...(skill ? { skill } : {}), hands: !!task && skill === "code" });
    if (!choice.brain) return routes;
    const named = (r: Route) => (choice.brain!.includes("@") ? sameBrain(r.ref, choice.brain!) : parseBrainRef(r.ref).brainId === choice.brain || r.ref.split("@")[0] === choice.brain);
    return [...routes.filter(named), ...routes.filter((r) => !named(r))];
  }

  /**
   * The person opened a dialog or is typing in it: the session its next turn would use is opened and its brain gets
   * ready (a CLI starts and waits), so the reply does not wait for that. Nothing happens while a turn runs there, for
   * group chats and tasks, or when no brain of the agent can take a turn now. Never fails.
   */
  async warm(conversationId: string): Promise<boolean> {
    const conv = this.d.store.getConversation(conversationId);
    if (!conv || !warmable(conv) || this.turning.get(conv.id) || this.warming.has(conv.id)) return false;
    const agent = this.d.agents.get(conv.agentId);
    if (!agent) return false;
    const job = (async () => {
      const prior = this.d.store.activeSession(conv.id, agent.id);
      const stay = this.stayOn(agent, prior);
      // The brain the person's next message would most likely take: the front desk's.
      const choice = thinkingFor(agent, "chat");
      const routes = await this.routeFor(agent, "chat", choice, "", undefined);
      const order = this.ownBrains(agent, "chat", choice);
      let { usable, setupOnly } = await this.candidates({ ...agent, brains: order }, choice.brain ? undefined : stay);
      if (!usable.length && setupOnly && !bound(agent.machines)) ({ usable } = await this.candidates({ ...agent, brains: [...order, ...this.otherBrains(order)] }));
      const ref = usable[0];
      if (!ref) return false;
      const key = formatBrainRef(parseBrainRef(ref));
      let live = prior ? this.live.get(prior.id) : undefined;
      // Whether the conversation goes on as it is, with a new prompt, or afresh from the recap (session-life.ts).
      const plan = prior && formatBrainRef(parseBrainRef(prior.brainRef)) === key ? this.lifeOf(prior, agent, conv, "chat", key, undefined) : undefined;
      if (!live || live.brainRef !== key || plan !== "keep") {
        if (live && prior) {
          if (live.brainRef === key) await this.closeLive(prior.id);
          else void this.closeLive(prior.id);
        }
        const opened = await this.openSession(conv, agent, ref, undefined, prior, routes.find((r) => sameBrain(r.ref, ref)), plan);
        if (opened.fresh) this.freshAhead.add(opened.row.id);
        live = this.live.get(opened.row.id)!;
      }
      await live.handle.warm();
      return true;
    })().catch(() => false);
    this.warming.set(conv.id, job);
    try {
      return await job;
    } finally {
      this.warming.delete(conv.id);
    }
  }

  async runTurn(conv: Conversation, prompt: string, opts: TurnOpts): Promise<TurnResult> {
    // A group chat in the archive sleeps: what comes back to it later (a task's report, an answered card) wakes nobody.
    if (conv.kind === "group" && this.d.groupArchived?.(conv.id)) return { text: "", awaitingApproval: false };
    // A project task over its budget starts no turn: it is kept until the person says go on (projects/budget.ts).
    if (opts.task?.projectId && (await this.budget.holdTurn(opts.task, prompt, { opts }))) return { text: "", awaitingApproval: false, overBudget: true };
    // The agent's own goal work over today's budget starts no turn: the session ends there (goals/engine.ts).
    if (opts.task?.goalId && !opts.task.projectId && this.d.goals?.()?.overBudget(opts.task.agentId)) return { text: "", awaitingApproval: false, overBudget: true };
    // The project's other tasks that change the same files, if its agent has not read of them yet (projects/overlap.ts).
    const shared = opts.task?.projectId ? await this.d.projects?.()?.overlap.said(opts.task) : undefined;
    if (shared) prompt = `${prompt}\n\n${shared}`;
    for (const id of opts.inputMessageIds ?? []) this.inputStatus(id, "started", true);
    this.setTurning(conv.id, 1);
    let failed = true;
    try {
      const r = await this.turn(conv, prompt, opts);
      failed = !!r.error || !!r.broken;
      return r;
    } catch (error) {
      for (const id of opts.inputMessageIds ?? []) this.inputStatus(id, "failed", true);
      throw error;
    } finally {
      this.setTurning(conv.id, -1);
      // The person's request this turn answered is over (habits journal it: one request, one turn).
      if (conv.kind === "main") this.d.habits?.turnEnded(conv.id, failed);
    }
  }

  /**
   * Where a finished reply goes besides the web UI: back to the channel the message came from; or, in the default
   * agent's dialog, to every channel, so the user follows the main agent on the phone too (setting channelMirror).
   */
  /** Returns true when the reply went to every channel (the mirror). `row`: the session that wrote it, for its preview. */
  private async deliver(conv: Conversation, text: string, opts: TurnOpts, messageId?: string, row?: SessionRow): Promise<boolean> {
    const ch = opts.replyChannel;
    const toChannel = !!ch && ch !== WEB_CHANNEL;
    // Typed in the web UI, or a turn nobody typed (a task finished, a system note): only the default agent's dialog is mirrored.
    const s = this.d.settings.get();
    const mirror = conv.kind === "main" && conv.agentId === s.defaultAgent && s.channelMirror !== false && this.d.channels.list().length > 0;
    if (toChannel ? !this.d.channels.has(ch) : !mirror) return false;
    const media = await this.replyMedia(messageId);
    if (!text && !media.length) return !toChannel;
    const path = conv.kind === "main" ? `agent/${encodeURIComponent(conv.agentId)}` : conv.taskId ? `tasks/${encodeURIComponent(conv.taskId)}` : `chat/${encodeURIComponent(conv.id)}`;
    const preview = row && text ? this.previewFor(row, text) : undefined;
    const reply: OutboundMessage = { kind: "reply", text, conversationId: conv.id, link: `${this.d.config.publicUrl}/${path}`, ...(media.length ? { media } : {}), ...(preview ? { preview } : {}) };
    if (toChannel) await this.d.channels.send(ch, reply);
    else await this.d.channels.broadcast(opts.quote ? { ...reply, quote: opts.quote } : reply);
    return !toChannel;
  }

  /** The link a channel may draw a preview of for a session's reply: one that carries nothing out (policy/previews.ts). */
  private previewFor(row: SessionRow, text: string): string | undefined {
    // The hub's own web tools mark the stored session, not this turn's copy of it.
    const tainted = row.tainted || !!this.d.store.getSession(row.id)?.tainted;
    return previewOf(text, { id: row.id, tainted }, this.d.egressGuard, () => this.d.gateway.egressGiven(row));
  }

  /** Blocks plugins add before a turn's input (turn.context hook), or undefined. Never fails the turn. */
  private async turnContext(row: SessionRow, conv: Conversation, agent: AgentDef, task: Task | undefined, prompt: string, opts: Pick<TurnOpts, "fromUser" | "words">): Promise<string | undefined> {
    try {
      const r = await this.d.hooks.run(
        "turn.context",
        { sessionId: row.id, agentId: agent.id, conversationId: conv.id, taskId: task?.id, background: !!task?.background, text: prompt, fromUser: !!opts.fromUser, ...(opts.fromUser && opts.words ? { words: opts.words } : {}) },
        (p) => p,
      );
      const blocks = r.results.map((x) => (typeof x?.context === "string" ? x.context.trim() : "")).filter(Boolean);
      return blocks.length ? this.d.redactor.text(truncate(blocks.join("\n\n"), MAX_TURN_CONTEXT)) : undefined;
    } catch {
      return undefined;
    }
  }

  /** What the brain gets for a turn (or as input joining one): the text with its files' note and the current time. */
  private turnInput(row: SessionRow, text: string, opts: Pick<TurnOpts, "attachments" | "speech" | "handed">): BrainTurn {
    let paths: string[] = [];
    let fetch: NonNullable<BrainTurn["files"]> = [];
    if (opts.attachments?.length) {
      const local = parseBrainRef(row.brainRef).machineId === "local";
      // Another computer's folder is this hub's copy of it (file sync): what is put here reaches it in seconds, but
      // a file too big to sync stays here.
      const synced = (part: AttachmentPart) => local || (part.size ?? 0) <= MAX_SYNC_FILE_BYTES; // attachmentNote says why
      const folder = this.workspacePath(row);
      const placed = forSession(opts.attachments.filter(synced), join(this.d.config.dataDir, "workspaces"), folder);
      const seen = opts.attachments.map((part): SessionFile => placed.find((f) => f.part === part) ?? { part });
      const files = seen.map((f) => (opts.speech?.[f.part.path] ? { ...f, speech: opts.speech[f.part.path] } : f));
      // A project task works in its worktree, not in the folder the files are put in: the note and the brain get them
      // by their full paths, never as paths of the worktree (they would land in the repository, and in its commits).
      const apart = this.sessionWorkspace(row) !== folder;
      // On another computer that folder is the task's own there; file sync brings them (nothing fetched into the worktree).
      const there = apart && !local ? this.sessionFolder({ ...row, machineId: parseBrainRef(row.brainRef).machineId }).there : undefined;
      const sep = there?.includes("\\") ? "\\" : "/";
      const full = (rel: string) => (local ? join(folder, rel) : there ? [there, ...rel.split("/")].join(sep) : rel);
      const named = apart ? files.map((f) => (f.path ? { ...f, path: full(f.path) } : f)) : files;
      const shown = local ? folder : (there ?? "your task's own folder on this computer, not the worktree");
      text = [text, attachmentNote(named, { remote: !local, ...(apart ? { folder: shown } : {}), ...(opts.handed ? { handed: true } : {}) })].filter(Boolean).join("\n\n");
      paths = apart && !local ? [] : named.flatMap((f) => (f.path ? [f.path] : []));
      // The machine fetches them right away rather than wait for the sync; a big one is still left to the sync.
      if (!local && !apart) fetch = files.flatMap((f) => (f.path ? [f.path] : [])).flatMap((path) => {
        const abs = join(folder, path);
        if (!existsSync(abs) || statSync(abs).size > FETCH_NOW_BYTES) return [];
        return [{ path, source: `${row.agentId}/${this.workspaceKey(row)}/${path}`, sha: createHash("sha256").update(readFileSync(abs)).digest("hex") }];
      });
    }
    // Where the agent is and what it and its team are doing, when that changed since this session last heard it.
    const self = this.situationOf(row);
    // What the agent's triggers noticed since this session last looked (not in group chats), after `[You now]`.
    const signals = this.signalsOf(row);
    const blocks = [self && self !== this.seen.get(row.id) ? self : undefined, signals].filter(Boolean);
    if (self) this.seen.set(row.id, self);
    if (blocks.length) text = `${blocks.join("\n\n")}\n\n${text}`;
    const now = this.clock.line(row.id, this.d.settings.get().timezone);
    if (now) text = `${now}\n${text}`;
    return { text, ...(paths.length ? { attachments: paths } : {}), ...(fetch.length ? { files: fetch } : {}) };
  }

  /** The `[Signals]` block for a session's next turn: its agent's new notes (signals/notes-context.ts). */
  private signalsOf(row: SessionRow): string | undefined {
    if (!this.d.signalNotes) return undefined;
    try {
      if (this.d.store.getConversation(row.conversationId)?.kind === "group") return undefined;
      const seen = this.seenSignals.get(row.id);
      const since = seen?.at ?? row.createdAt;
      const notes = this.d.signalNotes({ agentId: row.agentId, since, limit: 50 });
      const block = signalsBlock(notes, since, 10, (iso) => clockTime(iso, this.d.settings.get().timezone), seen ? new Set(seen.ids) : undefined);
      if (block) {
        const at = newestNoteAt(notes)!;
        const ids = notes.filter((n) => n.at === at).map((n) => n.id);
        this.seenSignals.set(row.id, { at, ids: seen?.at === at ? [...seen.ids, ...ids] : ids });
      }
      return block;
    } catch {
      return undefined;
    }
  }

  /** The `[You now]` block for a session's next turn (situation.ts). */
  private situationOf(row: SessionRow): string | undefined {
    const conv = this.d.store.getConversation(row.conversationId);
    if (!conv) return undefined;
    const task = row.taskId ? this.d.store.getTask(row.taskId) : undefined;
    const machineId = parseBrainRef(row.brainRef).machineId;
    const timezone = this.d.settings.get().timezone;
    const user = this.d.locations?.line((iso) => clockTime(iso, timezone));
    return situation({
      ...this.teamFacts(),
      ...(user ? { user } : {}),
      agentId: row.agentId,
      session: {
        kind: task?.kind === "message" ? "thread" : task ? "task" : conv.kind === "group" ? "group" : "dialog",
        conversationId: conv.id,
        machine: this.computerName(machineId),
        local: machineId === "local",
        ...(task ? { task } : {}),
        ...(task && this.d.store.taskReadsWeb(task.id) ? { readWeb: true } : {}),
        ...(conv.kind === "group" ? { groupTitle: conv.title } : {}),
      },
    });
  }

  /** What every agent is busy with now, for situation.ts and task_agents. */
  private teamFacts() {
    const timezone = this.d.settings.get().timezone;
    return {
      team: this.d.agents.list().map((a) => ({ id: a.id, name: agentName(a, hubLocale()) })),
      tasks: this.d.store.listTasks({ status: OPEN_TASK, limit: 200 }),
      activity: this.d.activity?.view() ?? [{ id: "local", name: localComputerName(this.d.machines?.()), online: true, work: [] }],
      starter: (t: Task) => this.startedBy(t),
      machineOf: (t: Task) => this.computerName(this.taskMachine(t)),
      time: (iso: string) => clockTime(iso, timezone),
    };
  }

  /** "Owl: free" / "Coder: t_1 “Fix the build”: …" for each agent, as task_agents lists them. */
  teamNow(): string[] {
    const f = this.teamFacts();
    const name = (id: string) => f.team.find((a) => a.id === id)?.name ?? id;
    return f.team.map((a) => `- ${a.id} (${a.name}): ${busy(f, a.id, name)}`);
  }

  /** The agent who started a task: a thread's sender, the agent of the task or the conversation it came from. */
  private startedBy(t: Task): string | undefined {
    if (t.kind === "message") return t.from;
    if (t.parentTaskId) return this.d.store.getTask(t.parentTaskId)?.agentId;
    return t.parentConversationId ? this.d.store.getConversation(t.parentConversationId)?.agentId : undefined;
  }

  /** The computer a task runs on: where it was placed, its session's brain, or its agent's first brain. */
  private taskMachine(t: Task): string {
    const placed = taskPlacement(t);
    if (placed) return placed;
    const ref = this.d.store.activeSession(t.conversationId, t.agentId)?.brainRef ?? this.d.agents.get(t.agentId)?.brains[0];
    return ref ? parseBrainRef(ref).machineId : "local";
  }

  /** The reply's images, files and maps for the channels: web images by address, workspace files inline (40 MB in all). */
  private async replyMedia(messageId: string | undefined): Promise<OutboundMedia[]> {
    const parts = (messageId ? this.d.store.getMessage(messageId)?.parts : undefined) ?? [];
    const out: OutboundMedia[] = [];
    let inline = 0;
    for (const p of parts) {
      if (p.type === "map") out.push({ kind: "map", lat: p.lat, lon: p.lon, ...(p.title ? { title: p.title } : {}) });
      if (p.type === "attachment") {
        // A file the agent sent (send_files): a picture as a picture, anything else as a document.
        const file = join(this.d.config.dataDir, "workspaces", p.path);
        let data: Buffer;
        try {
          if (inline + statSync(file).size > MAX_INLINE_MEDIA_BYTES) continue;
          data = readFileSync(file);
        } catch {
          continue;
        }
        inline += data.length;
        const type = p.mimeType ?? "application/octet-stream";
        out.push(type.startsWith("image/") && imageTypeOf(p.name) ? { kind: "image", data: data.toString("base64"), mimeType: type, name: p.name } : { kind: "file", data: data.toString("base64"), mimeType: type, name: p.name });
        continue;
      }
      // Cards the channel cannot draw: each position with a picture goes as that picture, captioned.
      const shown: ImageItem[] =
        p.type === "images" ? p.items : p.type === "cards" ? p.items.flatMap((c) => (c.images?.[0] ? [{ src: c.images[0].src, caption: truncate(cardCaption(c), 900) }] : [])) : [];
      for (const it of shown) {
        const caption = it.caption ? { caption: it.caption } : {};
        if (/^https?:\/\//i.test(it.src)) {
          // The channel's servers fetch it by its address: only a picture the hub may fetch itself.
          if (!this.d.pictures || this.d.pictures.state(it.src) === "shown") out.push({ kind: "image", url: it.src, ...caption });
          continue;
        }
        if (!it.src.startsWith("file:")) continue;
        const file = await readWorkspaceImage(join(this.d.config.dataDir, "workspaces"), it.src.slice("file:".length));
        if (!file || inline + file.data.length > MAX_INLINE_MEDIA_BYTES) continue;
        inline += file.data.length;
        out.push({ kind: "image", data: file.data.toString("base64"), mimeType: file.type, name: file.name, ...caption });
      }
    }
    return out;
  }

  private async turn(conv: Conversation, prompt: string, opts: TurnOpts): Promise<TurnResult> {
    const agent = this.d.agents.get(opts.agentId ?? conv.agentId) ?? this.d.agents.get(this.d.settings.get().defaultAgent)!;
    const wait: BrainWait = { key: `wait:${conv.id}:${agent.id}`, conversationId: conv.id };
    try {
      return await this.turnOf(conv, agent, prompt, opts, wait);
    } finally {
      this.endBrainWait(wait);
    }
  }

  private async turnOf(conv: Conversation, agent: AgentDef, prompt: string, opts: TurnOpts, wait: BrainWait): Promise<TurnResult> {
    const task = opts.task ?? (conv.taskId ? this.d.store.getTask(conv.taskId) : undefined);
    // An agent bound to computers none of which is online: the chat says so, and the message stays for later.
    for (let off = this.machinesOff(agent); off; off = this.machinesOff(agent)) {
      // A task waits for its agent's computers quietly (afterTaskTurn); the chat hears why only if it stops waiting.
      if (task) return { text: "", error: off, errorCode: "brain-offline", awaitingApproval: false };
      // A dialog waits for a paired computer that may come back, its status line in the chat saying so.
      const there = agent.machines!.find((m) => this.d.machines?.().some((x) => x.id === m));
      const how = there && !opts.quiet ? await this.awaitBrains(conv, agent, wait, formatBrainRef({ brainId: parseBrainRef(agent.brains[0] ?? "brain").brainId, machineId: there })) : "expired";
      if (how === "again") continue;
      if (how === "ended" || this.stopped || opts.quiet) return { text: "", awaitingApproval: false };
      this.d.store.addMessage({ conversationId: conv.id, role: "system", parts: [{ type: "error", message: off }], status: "complete" });
      return { text: "", error: off, awaitingApproval: false };
    }
    const prior = this.d.store.activeSession(conv.id, agent.id);
    const stay = this.stayOn(agent, prior);
    const tried = new Set<string>();
    // The session starts without the history (another brain, or none to resume): its first turn gets the recap.
    let fresh = false;
    let lastError = "";
    const kind = workKind(task);
    let earliestReset: string | undefined;

    // Under the hood: the brains in the order this request should take them, each with its model and effort
    // (model-router.ts). An exact model and effort the person chose take the agent's own order instead.
    const choice = task ? taskThinking(agent, kind, task.thinking) : thinkingFor(agent, kind);
    const constrain = (refs: string[]) => task ? taskBrains(refs, agent, task, this.here(), this.d.canonicalMachine) : refs;
    const own = constrain(this.ownBrains(agent, kind, choice));
    let routes = await this.routeFor(agent, kind, choice, prompt, task, own);
    // A dialog stays with the agent's own brain (its chosen one, else its first): the router picks the model and
    // effort there, and other brains only take over when that one cannot. Work on the side goes where it fits best.
    let order = routes.length && task ? routes.map((r) => r.ref) : own;
    let widened = false;
    // The brain the person chose for this kind comes before the one the conversation fell back to.
    const preferred = choice.brain || task ? undefined : stay;
    let waits = 0;
    for (let attempt = 0; attempt < 6; attempt++) {
      const { usable, earliestReset: reset, reasons, hard, busy, offline, setupOnly } = await this.candidates({ ...agent, brains: order }, preferred, task ? order : undefined, !!task);
      earliestReset = reset ?? earliestReset;
      // Stop, or the hub stopping, while it looked (a brain that just came back included): the turn ends here.
      if (wait.interrupted || this.stopped) return { text: "", awaitingApproval: false };
      const ref = usable.find((r) => !tried.has(formatBrainRef(parseBrainRef(r))));
      // A brain to think with: the status line of a wait for one goes (the reply's own line takes over).
      if (ref) this.endBrainWait(wait);
      // The agent's brains are busy with other turns (a teammate wrote while it works): the turn waits in line.
      if (!ref && busy) {
        // Still waiting after a few seconds: whoever started it hears that the agent is busy and will get to it.
        if (waits === 1 && task?.createdBy === "agent" && task.parentConversationId) void this.tellStarter(task, this.queuedNote(task));
        await this.brainFreed(waits++ ? 30_000 : 3_000);
        if (task && this.d.store.getTask(task.id)?.status === "cancelled") return { text: "", error: t(this.d.config.apiKeys ? "chat.cannotStart" : "chat.cannotStartPlans", { agent: agentName(agent, hubLocale()), reason: reasons.join("; ") }), awaitingApproval: false };
        attempt--;
        continue;
      }
      // Tasks can use another suitable brain after any unavailable candidate, within the same constraints.
      // Dialogs keep their existing setup-only fallback policy.
      if (!ref && (task || (setupOnly && !tried.size && !bound(agent.machines))) && !widened) {
        widened = true;
        const rest = constrain(this.otherBrains(order)).filter((r) => this.d.brains.has(r) && !order.some((o) => sameBrain(o, r)));
        if (rest.length) {
          const more = await this.routeFor(agent, kind, choice, prompt, task, rest);
          routes = [...routes, ...more];
          order = [...order, ...(task && more.length ? more.map((r) => r.ref) : rest)];
          attempt--;
          continue;
        }
      }
      // None usable, some only not connected now (the hub switching computers, one asleep, a plugin restarting): a
      // dialog waits for them, its status line in the chat saying so, and goes on once they are back. A quiet look
      // just does not happen; a task waits in the queue (below).
      const away = !ref && offline.length > 0 && !usable.length && !(earliestReset && hard === 0);
      if (away && !task) {
        const how = opts.quiet ? "ended" : await this.awaitBrains(conv, agent, wait, offline[0]);
        if (how === "ended") return { text: "", awaitingApproval: false };
        if (how === "again") {
          // What broke off before the wait may work now, and a computer that came may have the same brain: the
          // agent's brains as they are now, widened again if none of them is set up.
          tried.clear();
          order = this.ownBrains(agent, kind, choice);
          widened = false;
          attempt--;
          continue;
        }
      }
      // The hub stopped leading (another replica carries on): nothing more is written here.
      if (!ref && this.stopped) return { text: "", error: lastError || t("chat.turnFailed"), awaitingApproval: false };
      // No brain of the agent is set up yet: the setup card instead of an error, and the message waits for a brain.
      // (A group chat's round goes on with the next member instead.)
      if (!ref && setupOnly && !tried.size && !task && this.d.setup && conv.kind !== "group" && onMachine("local", agent.machines, this.here(), this.d.canonicalMachine)) {
        this.d.setup.hold(conv.id, agent.id, prompt, { replyChannel: opts.replyChannel, quote: opts.quote, attachments: opts.attachments, speech: opts.speech });
        this.addSetupCard(conv.id);
        return { text: "", error: t("chat.needsBrain"), awaitingApproval: false };
      }
      if (!ref) {
        const placed = task && taskPlacement(task);
        const unavailable = task && (placed || task.thinking?.brain)
          ? t("task.noMatchingBrain", { machine: placed ? this.computerName(placed) : t("task.allowedComputers"), brain: task.thinking?.brain ?? t("task.anySuitableBrain") })
          : bound(agent.machines) ? t("chat.noBrainOn", { machines: this.boundNames(agent) }) : t("chat.noSuitableBrains");
        // Opening the first candidate may have failed even though its probe succeeded; keep that cause too.
        const why = [...new Set([lastError, ...reasons].filter(Boolean))].join("; ") || unavailable;
        const allLimited = earliestReset && usable.length === 0 && hard === 0;
        const message = allLimited
          ? t("chat.allLimited", { time: this.formatTime(earliestReset!) })
          : t(task ? "task.cannotStart" : this.d.config.apiKeys ? "chat.cannotStart" : "chat.cannotStartPlans", { agent: agentName(agent, hubLocale()), reason: why });
        // None usable, some only not connected now (the computer asleep, a plugin restarting): a task waits for them quietly.
        if (task && away) return { text: "", error: message, errorCode: "brain-offline", awaitingApproval: false };
        // Every brain it tried broke off before a word: a task tries again (no limit stands in the way).
        const broken = tried.size > 0 && !allLimited;
        // A task tries again: its chat hears why only if it gives up (afterTaskTurn).
        if (!(task && broken)) this.d.store.addMessage({ conversationId: conv.id, role: "system", parts: [{ type: "error", message }], status: "complete", taskId: task?.id });
        return { text: "", error: message, ...(setupOnly && !allLimited ? { errorCode: "no-brain" as const } : {}), ...(broken ? { broken } : {}), limited: allLimited ? { resetAt: earliestReset } : undefined, awaitingApproval: false };
      }
      const key = formatBrainRef(parseBrainRef(ref));
      tried.add(key);

      // A session being opened ahead of this turn (warm()) is the one to use.
      await this.warming.get(conv.id);
      const curPrior = this.d.store.activeSession(conv.id, agent.id);
      let live = curPrior ? this.live.get(curPrior.id) : undefined;
      let row = curPrior;
      // Opened ahead without the history: this first turn still gets the recap.
      if (curPrior && this.freshAhead.delete(curPrior.id)) fresh = true;
      try {
        // Whether the conversation goes on as it is, with a new prompt, or afresh from the recap (session-life.ts).
        const plan = curPrior && formatBrainRef(parseBrainRef(curPrior.brainRef)) === key ? this.lifeOf(curPrior, agent, conv, kind, key, task) : undefined;
        if (!live || live.brainRef !== key || plan !== "keep") {
          // The same brain goes on in the same session with the new instructions: let the old process finish first.
          if (live && curPrior) {
            if (live.brainRef === key) await this.closeLive(curPrior.id);
            else void this.closeLive(curPrior.id);
          }
          const opened = await this.openSession(conv, agent, ref, task, curPrior, routes.find((r) => sameBrain(r.ref, ref)), plan);
          row = opened.row;
          live = this.live.get(row.id)!;
          fresh = opened.fresh;
        }
      } catch (e: any) {
        lastError = `${ref}: ${errorText(e, hubLocale())}`;
        this.d.brains.invalidate(ref);
        continue;
      }
      // What the hub said in the dialog in the agent's name since its last reply: the person may be answering it.
      const said = conv.kind === "main" && !task ? this.deliveredSince(conv.id) : undefined;
      // Outside content in this turn's input, or a task started with some: the session is marked before the brain reads it.
      if (opts.taint || task?.tainted || said?.outside) this.markTainted(row!);

      let text = said ? `${said.text}\n\n${prompt}` : prompt;
      // The team or the rules changed since this session's prompt was written: it hears of it here, and keeps the prompt.
      const brief = conv.kind === "main" && !task ? this.briefing(row!, agent) : undefined;
      if (brief) text = `${brief}\n\n${text}`;
      // A session that resumes gets the recap too, for the brain to start afresh with if it cannot (BrainTurn.recap).
      const seed = fresh || row!.resumeToken ? this.recapOf(conv.id, agent, row!.tainted) : undefined;
      if (conv.kind === "group") {
        text = this.groupText(conv, agent, prompt, opts, fresh);
      } else if (fresh && seed) {
        text = `${seed}\n\n---\n${text}`;
      }
      const backup = !fresh && seed ? { recap: seed } : {};
      fresh = false;
      // A thread with a teammate, a task a teammate started: what the agent said and did elsewhere comes first, and
      // the session carries the mark of what that read.
      const work = conv.kind === "group" ? undefined : this.ownWorkOf(row!, agent, task);
      if (work) {
        if (work.outside) this.markTainted(row!);
        text = `${work.text}\n\n${text}`;
      }
      // The dialog's agent sees the tasks it started that are still going, whatever this turn is about.
      if (conv.kind === "main" && !task) {
        const open = this.openTasks(conv.id);
        if (open) text = `${open}\n\n${text}`;
      }

      // What plugins add for this turn only (the memories that matter now), before the input.
      const extra = await this.turnContext(row!, conv, agent, task, prompt, opts);
      if (extra) text = `${extra}\n\n${text}`;

      this.brainLoad.set(key, (this.brainLoad.get(key) ?? 0) + 1);
      try {
        // How this turn thinks: the route's model and effort on the brain that takes it (it switches if it can).
        const pick = routes.find((r) => sameBrain(r.ref, key));
        const thinks = { ...(pick?.model ? { model: pick.model } : {}), ...(pick?.effort ? { effort: pick.effort } : {}) };
        const input = this.turnInput(row!, text, opts);
        // A live session that thinks with another model now hears it was the hub's doing, not something to remark on.
        if (pick?.model && live!.model && live!.model !== pick.model) input.text = input.text.replace(/^(\[Now: [^\]]*\]\n)?/, (now) => `${now}${MODEL_SWITCH_NOTE}\n`);
        if (pick?.model) live!.model = pick.model;
        if (pick?.effort) live!.effort = pick.effort;
        const r = await this.streamTurn(conv, row!, live!, agent, { ...input, ...backup, ...thinks }, task, opts.replyChannel, opts.replyTo, opts.quiet);
        if (r.retry) {
          lastError = r.error ?? lastError;
          if (r.limited) earliestReset = r.limited.resetAt ?? earliestReset;
          void this.closeLive(row!.id);
          continue;
        }
        // Group chats live in the web UI only. A turn nobody typed that wrote to a teammate again is agents talking
        // among themselves: the phone gets the outcome, not that.
        const chatter = !opts.replyChannel && opts.quote === undefined && this.wroteToTeammate(r.messageId);
        // A quiet look is for the screen it was taken on, not the channels.
        if (conv.kind !== "group" && !chatter && !opts.quiet) {
          const broadcast = await this.deliver(conv, r.answer ?? r.text, opts, r.messageId, row!);
          // Messages from other channels joined the turn: those channels get the reply too (unless all of them did).
          if (!broadcast) for (const ch of r.channels ?? []) if (ch !== opts.replyChannel) await this.deliver(conv, r.answer ?? r.text, { replyChannel: ch }, r.messageId, row!);
        }
        return r;
      } finally {
        this.brainLoad.set(key, Math.max(0, (this.brainLoad.get(key) ?? 1) - 1));
        for (const wake of [...this.freed]) wake();
      }
    }
    return { text: "", error: lastError || t("chat.turnFailed"), broken: true, awaitingApproval: false };
  }

  private async streamTurn(
    conv: Conversation,
    row: SessionRow,
    live: Live,
    agent: AgentDef,
    turn: BrainTurn,
    task: Task | undefined,
    replyChannel?: string,
    replyTo?: TurnOpts["replyTo"],
    quiet?: boolean,
  ): Promise<TurnResult & { retry?: boolean }> {
    // How it thinks for this reply: the model asked for (the one that answers replaces it when the brain says) and the effort.
    let model = turn.model ?? live.model;
    const effort = turn.effort ?? live.effort;
    /** The turn's messages: a quiet turn keeps or deletes them all at the end. */
    const made: string[] = [];
    let voiceFrom = 0;
    const newMessage = (parts: MessagePart[] = []) => {
      const m = this.d.store.addMessage({
        conversationId: conv.id,
        role: "assistant",
        parts,
        status: "streaming",
        agentId: agent.id,
        taskId: task?.id,
        brainRef: live.brainRef,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        channel: replyChannel,
        ...(quiet ? { quiet: true } : {}),
      });
      made.push(m.id);
      return m;
    };
    // The reply's first message shows which of the user's messages it answers.
    const answers: MessagePart[] = replyTo ? [{ type: "reply_to", ...replyTo }] : [];
    let msg = newMessage(answers);
    const turnKey = msg.id;
    this.streamingMessage.set(conv.id, msg.id);
    const activity = this.d.activity;
    activity?.start(turnKey, {
      brainRef: live.brainRef,
      agentId: agent.id,
      conversationId: conv.id,
      taskId: task?.id,
      title: task ? task.title : conv.kind === "group" ? conv.title : undefined,
    });

    let parts: MessagePart[] = [...answers];
    let fullText = "";
    let voiceFrozen = false;
    let lastFlush = 0;
    let produced = false;
    let error: string | undefined;
    let fatal = false;
    let limited: { resetAt?: string } | undefined;
    let resumeToken: string | undefined;
    let awaitingApproval = false;
    let tokens = 0;
    const used = { output: 0, cacheRead: 0, cacheWrite: 0 };
    /** How big the session's conversation is, as its brain says with each model call (session-life.ts). */
    let context = row.contextTokens;
    let base = row.baseTokens;
    /** The brain's own web calls this turn, by id: their results are outside content. */
    const sourceCalls = new Set<string>();
    /** This step's first web calls were made before anything from outside reached the session (policy/egress.ts). */
    let opening = false;
    /** Pictures of this turn's words already decided, and what the person gave the session (policy/pictures.ts). */
    const pictured = new Set<string>();
    let given: EgressGiven | undefined;
    const decidePictures = (text: string, added: number) => {
      if (!this.d.pictures) return;
      // Links too: the card over a link fetches its page (policy/pictures.ts, textLinks).
      const tail = text.slice(-(added + PICTURE_OVERLAP));
      const urls = [...new Set([...markdownPictures(tail), ...textLinks(tail)])].filter((u) => !pictured.has(u));
      if (!urls.length) return;
      for (const u of urls) pictured.add(u);
      // The hub's own web tools mark the stored session, not this turn's copy of it.
      const tainted = row.tainted || !!this.d.store.getSession(row.id)?.tainted;
      this.d.pictures.decide({ id: row.id, tainted }, urls, () => (given ??= this.d.gateway.egressGiven(row)));
    };

    const current = () => this.d.store.getMessage(msg.id)?.parts ?? parts;
    const flush = (force = false) => {
      const now = Date.now();
      if (!force && now - lastFlush < 400) return;
      lastFlush = now;
      // Keep cards (approvals, secret requests, setup) that were attached or updated concurrently.
      parts = mergeAttached(parts, current());
      this.d.store.updateMessage(msg.id, { parts }, force);
    };
    const channels = new Set<string>();
    this.activeTurns.set(conv.id, {
      sessionId: row.id,
      handle: live.handle,
      row,
      channels,
      replyChannel,
      quiet,
      flush: () => flush(true),
      say: (text) => {
        const last = parts[parts.length - 1];
        onEvent({ type: "text", delta: last?.type === "text" && last.text.trim() ? `\n\n${text}` : text });
        flush(true);
      },
      rework: (change) => {
        parts = change(mergeAttached(parts, current()));
        this.d.store.updateMessage(msg.id, { parts }, true);
      },
      voiceInterrupt: (heard) => {
        if (!made.slice(voiceFrom).some((id) => heard.has(id))) return false;
        if (voiceFrozen) return true;
        voiceFrozen = true;
        // The in-memory stream is cut too: a late final flush must not restore unspoken words.
        for (const id of made.slice(voiceFrom)) {
          const existing = this.d.store.getMessage(id);
          if (!existing) continue;
          const clipped = heardParts(id === msg.id ? mergeAttached(parts, current()) : existing.parts, heard.get(id) ?? 0, t("message.interruptedByUser"));
          if (id === msg.id) parts = clipped;
          this.d.store.updateMessage(id, { parts: clipped });
        }
        fullText = made.flatMap((id) => this.d.store.getMessage(id)?.parts.flatMap((p) => p.type === "text" ? [p.text] : []) ?? []).join("\n");
        return true;
      },
      split: () => {
        parts = mergeAttached(parts, current());
        this.d.store.updateMessage(msg.id, { parts, status: "complete" });
        voiceFrom = made.length;
        msg = newMessage();
        this.streamingMessage.set(conv.id, msg.id);
        parts = [];
        voiceFrozen = false;
        const active = this.activeTurns.get(conv.id);
        if (active) active.voiceInterrupted = false;
        lastFlush = 0;
      },
    });

    const images = new BrainImages();
    const imageWarning = (message: string) => {
      const safe = this.d.redactor.text(message);
      console.warn(`[brain image] ${safe}`);
      parts.push({ type: "error", message: safe });
      produced = true;
      flush(true);
    };
    const onEvent = (e: BrainEvent) => {
      switch (e.type) {
        case "image": {
          try {
            const image = images.push(e);
            if (!image) break;
            const src = saveBrainImage(join(this.d.config.dataDir, "workspaces"), this.workspacePath({ agentId: agent.id, conversationId: conv.id, taskId: task?.id }), image);
            produced = true;
            this.showToPerson(conv.id, { type: "images", items: [{ src }] }, task?.id);
            flush(true);
          } catch {
            // No raw frame or exception text: neither base64 nor paths from a remote brain belong in logs.
            imageWarning("Generated image could not be saved or its data was invalid; it was not shown.");
          }
          break;
        }
        case "warning":
          imageWarning(e.message);
          break;
        case "text": {
          if (voiceFrozen) break;
          const delta = this.d.redactor.text(e.delta);
          produced = true;
          fullText += delta;
          const last = parts[parts.length - 1];
          const text = last && last.type === "text" ? last.text + delta : delta;
          if (last && last.type === "text") parts[parts.length - 1] = { type: "text", text };
          else parts.push({ type: "text", text });
          // Before any client sees the words: a picture in them is fetched only once the hub has decided about it.
          decidePictures(text, delta.length);
          this.d.bus.emit("message.delta", { id: msg.id, conversationId: conv.id, delta });
          activity?.step(turnKey, "writing");
          flush();
          break;
        }
        case "tool_call": {
          produced = true;
          parts.push({ type: "tool_call", id: e.id, name: e.name, input: this.d.redactor.value(e.input) });
          // The brain's own tools (its shell, files, web) never pass the gateway: the security log gets them here.
          const own = !this.d.gateway.has(e.name);
          if (own) this.d.audit.append(`agent:${agent.id}`, "brain.tool", e.name, { sessionId: row.id, input: truncateInput(this.d.redactor.value(e.input)) });
          // What the brain's own tools wrote and opened, for what its session may open later (policy/egress.ts).
          if (own && NATIVE_SOURCE_TOOLS.test(e.name)) {
            sourceCalls.add(e.id);
            // Chosen before anything from outside reached the session: the addresses are the agent's own pick.
            if (!row.tainted || opening) {
              this.d.egressGuard?.opened(row.id, urlsIn(e.input));
              opening = true;
            }
          } else if (own) this.d.egressGuard?.wrote(row.id, e.input);
          const connection = own && CONNECTION_TOOL.test(e.name);
          if (connection) sourceCalls.add(e.id);
          if ((NATIVE_SOURCE_TOOLS.test(e.name) || connection) && !row.tainted) {
            this.d.store.updateSession(row.id, { tainted: true });
            row.tainted = true;
          }
          activity?.step(turnKey, stepOfTool(e.name), detailOfTool(e.name, this.d.redactor.value(e.input)));
          flush(true);
          break;
        }
        case "tool_result": {
          const out = this.d.redactor.text(e.output);
          opening = false;
          if (sourceCalls.has(e.id)) this.d.egressGuard?.read(row.id, out);
          if (/awaiting_approval/.test(out)) awaitingApproval = true;
          parts.push({ type: "tool_result", id: e.id, output: truncate(out, 4000), isError: e.isError });
          activity?.step(turnKey, "thinking");
          flush(true);
          break;
        }
        case "usage":
          tokens += (e.inputTokens ?? 0) + (e.outputTokens ?? 0);
          used.output += e.outputTokens ?? 0;
          used.cacheRead += e.cacheReadTokens ?? 0;
          used.cacheWrite += e.cacheWriteTokens ?? 0;
          // What it spent, for this conversation or task (spend.ts): a row for each usage the brain reports.
          try {
            recordSpend(this.d.store.db, {
              agentId: agent.id,
              brainRef: live.brainRef,
              conversationId: conv.id,
              taskId: task?.id,
              sessionId: row.id,
              model,
              effort,
              inputTokens: e.inputTokens ?? 0,
              outputTokens: e.outputTokens ?? 0,
              cacheReadTokens: e.cacheReadTokens ?? 0,
              cacheWriteTokens: e.cacheWriteTokens ?? 0,
              costUsd: e.costUsd,
            });
          } catch (err: any) {
            console.warn(`[spend] not recorded: ${err?.message ?? err}`);
          }
          // A project task near its budget: its chat gets a line, once (projects/budget.ts).
          if (task?.projectId) this.budget.recorded(task);
          break;
        case "context":
          context = e.tokens;
          base = nextBase(base, e.tokens, !!live.newLife);
          live.newLife = false;
          break;
        case "model":
          if (e.model && e.model !== model) {
            model = e.model;
            this.d.store.updateMessage(msg.id, { model });
          }
          break;
        case "limit_hit":
          limited = { resetAt: e.resetAt };
          error = t("brain.limitDetail", { detail: e.detail ?? "" });
          break;
        case "error":
          error = e.message;
          if (e.fatal) fatal = true;
          break;
        case "done":
          resumeToken = e.resumeToken;
          break;
      }
    };

    // The brain's host went away under the turn (its connection closed or timed out), not the brain failing.
    let lost = false;
    try {
      await live.handle.send(turn, onEvent);
    } catch (e: any) {
      error = errorText(e, hubLocale());
      fatal = true;
      lost = connectionLost(e);
    } finally {
      if (images.finish()) imageWarning("Generated image transfer was incomplete; it was not shown.");
      this.activeTurns.delete(conv.id);
      // The turn ended under a question its CLI was waiting on (stopped, the brain went away): nobody waits any more.
      this.questions.get(conv.id)?.settle("nobody");
      this.streamingMessage.delete(conv.id);
      activity?.end(turnKey);
    }

    this.d.store.updateSession(row.id, {
      ...(resumeToken ? { resumeToken } : {}),
      usedAt: nowIso(),
      ...(context !== undefined ? { contextTokens: context } : {}),
      ...(base !== undefined ? { baseTokens: base } : {}),
    });
    this.countUsage(agent.id, "turn", { tokens, ...used });

    // Pending approvals from this session also mean we are waiting.
    if (!awaitingApproval) {
      awaitingApproval = !!this.d.store.db.prepare("select 1 from approvals where session_id = ? and status = 'pending' limit 1").get(row.id);
    }

    if (limited) {
      this.setLimited(live.brainRef, limited.resetAt ?? new Date(Date.now() + 60 * 60_000).toISOString(), error ?? "limit");
    }

    // Nothing produced and the brain failed or is limited: let the caller try the next brain. A connection that went
    // leaves no line: the turn waits for it to come back, or goes on with another brain.
    if (!produced && (limited || fatal)) {
      if (quiet || (lost && !limited)) for (const id of made) this.d.store.deleteMessage(id);
      else this.d.store.updateMessage(msg.id, { parts: [{ type: "error", message: t("chat.tryingOtherBrain", { brain: this.d.brains.labelOf(live.brainRef) ?? live.brainRef, error: error ?? t("chat.error") }) }], status: "error" });
      if (fatal && !limited) this.d.brains.invalidate(live.brainRef);
      return { text: "", error, limited, awaitingApproval: false, retry: true };
    }

    // A task goes on from where its brain broke off (its chat hears why only if it gives up, afterTaskTurn), and a hub
    // that stopped leading leaves the turn to the leader: no error line for those.
    if (error && !(task && fatal && !limited) && !(lost && this.stopped)) parts.push({ type: "error", message: error });
    parts = mergeAttached(parts, current());
    this.d.store.updateMessage(msg.id, { parts, status: error && !produced ? "error" : "complete" }, !quiet);
    // A quiet look: nothing to say (or it failed) takes the whole turn back; something to say shows now.
    if (quiet) {
      if (!quietSaid(fullText) || (error && !fullText.trim())) {
        for (const id of made) this.d.store.deleteMessage(id);
        return { text: "", error, limited, awaitingApproval: false };
      }
      for (const id of made) this.d.store.updateMessage(id, { quiet: false });
    }
    // The brain died mid-turn (its process, its connection): what it said so far stays, and a task goes on from there.
    const broken = fatal && !limited;
    return { text: fullText.trim(), answer: finalAnswer(parts), error, limited, awaitingApproval, messageId: msg.id, ...(broken ? { broken } : {}), ...(channels.size ? { channels: [...channels] } : {}) };
  }
}

/** A conversation the person talks in with one agent (not a task, not a group chat): its brain stays warm between turns. */
function warmable(conv: Conversation, task?: Task): boolean {
  return !task && !conv.taskId && (conv.kind === "main" || conv.kind === "setup" || conv.kind === "chat");
}

/**
 * What a session is opened with: a changed agent, a group's new members, or a setup chat that became its channel or
 * agent get a new prompt (the conversation resumes, or starts afresh when it is long: session-life.ts).
 */
function sessionStamp(agent: AgentDef, conv: Conversation, kind: WorkKind, tools = ""): string {
  // Only this kind's choice: changing how tasks think leaves the dialog's session alone.
  const stamp = `${JSON.stringify({ ...agent, thinking: thinkingFor(agent, kind) })}|${tools}`;
  if (conv.kind === "setup") return `${stamp}|${conv.entity ?? ""}`;
  return conv.kind === "group" ? `${stamp}|${conv.title}|${(conv.members ?? []).join(",")}` : stamp;
}

/** Parts the hub adds to a message from outside the brain stream: cards (some with their own live status), images, maps. */
function attachedKey(p: MessagePart): string | undefined {
  if (p.type === "approval") return `approval:${p.approvalId}`;
  if (p.type === "secret_request") return `secret:${p.requestId}`;
  if (p.type === "plugin_setup") return `setup:${p.pluginId}`;
  if (p.type === "agent_draft") return `draft:${p.draftId}`;
  if (p.type === "brain_login") return `login:${p.ref}`;
  if (p.type === "device_pairing") return "device_pairing";
  if (p.type === "reply_to") return `reply_to:${p.messageId}`;
  if (p.type === "news") return `news:${JSON.stringify(p.items.map((x) => x.url ?? x.title))}`;
  if (p.type === "choices") return `choices:${JSON.stringify(p.options)}`;
  if (p.type === "cards") return `cards:${JSON.stringify([p.title, p.items.map((x) => x.title)])}`;
  if (p.type === "feed") return `feed:${p.feedId}`;
  if (p.type === "page") return `page:${p.pageId}`;
  if (p.type === "goal") return `goal:${p.goalId}`;
  if (p.type === "thinking") return `thinking:${p.agentId}`;
  if (p.type === "agent_profile") return `profile:${p.agentId}`;
  if (p.type === "integration") return `integration:${p.id}`;
  // Each message to a teammate has its own line, even in the same thread.
  if (p.type === "task") return p.text === undefined ? `task:${p.taskId}` : `task:${p.taskId}|${p.text}`;
  // Pictures and maps carry no id: the same content shown twice in one reply is one card.
  if (p.type === "images") return `images:${JSON.stringify(p.items)}`;
  if (p.type === "map") return `map:${JSON.stringify([p.lat, p.lon, p.zoom, p.title, p.markers, p.route?.mode, p.route?.stops])}`;
  if (p.type === "widget") return `widget:${p.plugin}:${p.kind}:${JSON.stringify(p.data)}`;
  // A file the agent sent (send_files): the same file twice in one reply is one.
  if (p.type === "attachment") return `attachment:${p.path}`;
  return undefined;
}

/** The streamed parts with the stored version of every card (newer status) and any card attached meanwhile. */
function mergeAttached(local: MessagePart[], stored: MessagePart[]): MessagePart[] {
  const cards = new Map<string, MessagePart>();
  for (const p of stored) {
    const k = attachedKey(p);
    if (k) cards.set(k, p);
  }
  const out = local.map((p) => {
    const k = attachedKey(p);
    return k && cards.has(k) ? cards.get(k)! : p;
  });
  for (const [k, p] of cards) if (!out.some((q) => attachedKey(q) === k)) out.push(p);
  return out;
}

/**
 * The reply as the channels get it: the text after the brain's last tool call. Its narration around the tools
 * ("let me look…") stays in the web UI with the tool calls.
 */
function finalAnswer(parts: MessagePart[]): string {
  const texts = (from: number) => parts.slice(from).flatMap((p) => (p.type === "text" ? [p.text] : []));
  const lastTool = parts.findLastIndex((p) => p.type === "tool_call" || p.type === "tool_result");
  const tail = texts(lastTool + 1).join("").trim();
  // Answered, then called a tool and said nothing more: the answer is the last thing it said.
  return tail || (texts(0).findLast((s) => s.trim()) ?? "").trim();
}

/** A quiet look said something: not empty and not the "[quiet]" it answers with when it has nothing. */
export function quietSaid(text: string): boolean {
  const said = text.trim();
  return !!said && !/^\[quiet\]/i.test(said);
}

/** Reports this long reach their starter whole; a longer one ends with a pointer to the rest (task_status has all of it). */
const TASK_RESULT_MAX = 24_000;

/** A finished task's result for whoever started it: whole, or cut with a note saying how to read the rest. */
export function taskResult(task: Pick<Task, "id" | "result">, max = TASK_RESULT_MAX): string {
  const all = task.result ?? "";
  if (all.length <= max) return all;
  return `${all.slice(0, max)}\n…[cut at ${max} of ${all.length} characters: task_status {"taskId":"${task.id}"} has the whole result]`;
}

function resultText(r: ToolResult): string {
  return r.content.map((c) => (c.type === "text" ? c.text : `[${c.type}]`)).join("\n");
}

export { newId, nowIso };

/** A tool input for the security log: long strings cut, so a written file does not fill it. */
function truncateInput(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return truncate(v, 500);
  if (Array.isArray(v)) return depth > 3 ? "[…]" : v.slice(0, 20).map((x) => truncateInput(x, depth + 1));
  if (v && typeof v === "object") return depth > 3 ? "{…}" : Object.fromEntries(Object.entries(v).slice(0, 30).map(([k, x]) => [k, truncateInput(x, depth + 1)]));
  return v;
}
