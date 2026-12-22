// Domain types shared by core, plugins, web and the node daemon.
// This file is the contract: change it deliberately.

import type { Locale } from "./i18n.ts";
import type { ModelProfile, ModelSkill } from "./models.ts";
import type { AgentAvatar } from "./avatar.ts";
import type { ComputerUse } from "./computer.ts";
import type { Favorite } from "./favorites.ts";

export type ISODate = string;

// ---------- Tools ----------

/** What a tool does to the world. Drives the default policy decision. */
export type ToolEffect = "read" | "local-write" | "external";

export type JsonSchema = {
  type?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  description?: string;
  additionalProperties?: boolean | JsonSchema;
  [k: string]: unknown;
};

/** Tool names use only [a-zA-Z0-9_-] (Anthropic/OpenAI tool-name rules). Plugin tools are `<pluginId>_<name>`. */
export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  effect: ToolEffect;
  /** Results come from outside (web, email, external MCP): reading them taints the session. */
  source?: boolean;
  /**
   * Template for approval cards, e.g. "Send an email to {to}: {subject}" or a "%key%" from the plugin's locales.
   * "{url|host}" shows only the host of a URL field. A "%key%" may hold "{field}" too ("%approval.access.{open}.{on}%"):
   * it is filled from the input (short words, booleans, numbers) before the catalog is asked, for a sentence per choice.
   */
  approvalSummary?: string;
  /**
   * A local-write whose change outlives the session (memory, an agent's profile): after outside content the user
   * approves each call that changes something (a call with no input only reads).
   */
  askWhenTainted?: boolean;
  /** The person may ask for this action in their own words, and then it needs no card (see AskedSpec). */
  asked?: AskedSpec;
  /** Only available to background tasks / interactive sessions. Default: both. */
  availability?: "all" | "interactive" | "background";
  /** Only these agents see and call it (a companion's hands on the person's computer); unset: every agent. */
  agents?: string[];
  /**
   * false: a trigger's script may not call it, though its effect is read: it acts or spends all the same (a tab, a
   * voice, a paid check). Unset: a trigger may call it when it reads (core ToolGateway.callRead).
   */
  forTriggers?: false;
}

/** What an action is, for matching it to the person's words: the verb on its control, or the one thing a tool does. */
/** "read_web": letting a task read any site (core read-web.ts), a grant with no site of its own. */
export type AskedKind = "delete" | "send" | "publish" | "upload" | "confirm" | "unsubscribe" | "read_web";

/**
 * How the hub tells that the person asked for a call in so many words (core policy/asked.ts). The call carries
 * `asked`, their words quoted from this conversation; the hub finds the quote in the person's own recent messages,
 * the action's kind and the control's other words in the quote, and the site's name in what the person wrote. Then
 * the action runs without a card and the chat shows a quiet line. Payments never go this way.
 */
export interface AskedSpec {
  /** The input field with the page's URL; unset only for kind "read_web", which names no site. */
  site?: string;
  /** The input field with the control's name («Remove», «Delete record»): its verb gives the kind. */
  label?: string;
  /** The kind of a tool that always does one thing (uploading files), instead of a label. */
  kind?: AskedKind;
  /** The input field with an amount of money: a call with one set always asks. */
  amount?: string;
  /** The input field with the files the action sends: each must be one the person sent in their messages. */
  files?: string;
}

export interface ToolDescriptor extends ToolSpec {
  /** "core", a plugin id, or "mcp:<server>". */
  owner: string;
}

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

/** MCP CallToolResult shape plus our metadata. */
export interface ToolResult {
  content: ContentPart[];
  isError?: boolean;
  _meta?: {
    /** Force-taint the session even if the tool is not a source. */
    taint?: boolean;
    /** Files produced, relative to the workspace. */
    artifacts?: string[];
    status?: "awaiting_approval" | "denied";
    approvalId?: string;
    /** A skill's script did run in this call (skill_run), stopped or not: the hub counts it as a use of the skill. */
    ran?: boolean;
    /**
     * A plugin tool's cards for the reply (PluginContext.widgets.show): the hub turns each into a `widget` part of the
     * agent's message and drops them from the result the model reads. Kinds must be listed in contributes.widgets.
     */
    widgets?: Array<{ kind: string; data: unknown }>;
  };
}

export interface ToolCallContext {
  sessionId: string;
  conversationId: string;
  taskId?: string;
  agentId: string;
  callId: string;
  tainted: boolean;
  /** The user approved this call: on its approval card, or ahead of time with an "always allow" rule. */
  approved?: boolean;
  /**
   * Auto mode's reviewer allowed this call instead of a card (core/src/policy/auto.ts): enough for a change after
   * outside content, never for a card that is always the person's (a tool's own).
   */
  reviewed?: boolean;
  background: boolean;
  workspace: string;
  machineId: string;
}

// ---------- Policy ----------

export type PolicyDecision = "allow" | "ask" | "deny";

export type RuleCondition =
  | { field: string; op: "eq"; value: string }
  | { field: string; op: "glob"; value: string }
  | { field: string; op: "domain"; value: string }
  /** A number (or a numeric string like "2400") no larger than `value`: a pre-approved amount's limit. */
  | { field: string; op: "max"; value: number };

export interface Rule {
  id: string;
  tool: string; // exact tool name or glob like "browser_*"
  agentId?: string;
  conditions: RuleCondition[];
  decision: "allow" | "deny";
  note?: string;
  createdAt: ISODate;
  /** "skill": a taught skill's pre-approval, noted `skill:<name>` (hub_skill_save, on the person's tap). */
  createdVia: "console" | "telegram" | "approval" | "chat" | "skill";
}

/** "blocked": auto mode stopped the action (policy/auto.ts); the person may still allow it once. */
export type ApprovalStatus = "pending" | "approved" | "denied" | "expired" | "executed" | "failed" | "blocked";

/**
 * What an approval asks, for the card to say it plainly in the viewer's language: a command, a file to read or
 * change, or another tool (then the card shows `Approval.summary`). `detail` is the command or the path as is;
 * `reason` is the agent's own words for why, when it gave some.
 */
export interface ApprovalAsk {
  kind: "command" | "read" | "write" | "tool" | "network";
  detail: string;
  reason?: string;
  /** A command that reaches the network: the host. */
  host?: string;
  port?: number;
  ipLiteral?: boolean;
  /** A host on the allowlist, asked about because the session has read outside content: no "always" to offer. */
  listed?: boolean;
  /** A host inside the person's own network (`addresses`: what it resolves to): "always" puts it on the private list. */
  private?: boolean;
  addresses?: string[];
  agent?: string;
  task?: string;
  /** Server deadline for a live network permission; does not promise that a TCP client stays connected. */
  networkExpiresAt?: string;
  networkClosedReason?: "timeout" | "connection_closed" | "session_ended";
  /** A user explicitly requested a fresh decision; this never reopens the old approval. */
  networkRetryRequestedAt?: string;
  /** A task's card that may grant the task reading any public site in one tap (core read-web.ts). */
  readWeb?: boolean;
}

/**
 * "request": the person asked for the action in their own words (ToolSpec.asked), so nobody was asked again.
 * "auto": auto mode's reviewer decided (policy/auto.ts).
 */
export type ApprovalVia = "console" | "telegram" | "device" | "web" | "rule" | "timeout" | "request" | "auto";

/** Why auto mode stopped an action: the rule it broke and one sentence in the person's language. */
export interface AutoBlock {
  rule: string;
  reason: string;
}

export interface Approval {
  id: string;
  sessionId: string;
  conversationId: string;
  taskId?: string;
  agentId: string;
  tool: string;
  input: unknown;
  summary: string;
  ask?: ApprovalAsk;
  effect: ToolEffect;
  tainted: boolean;
  status: ApprovalStatus;
  result?: ToolResult;
  createdAt: ISODate;
  resolvedAt?: ISODate;
  resolvedVia?: ApprovalVia;
  /** Auto mode stopped it (status "blocked", or "approved" once the person allowed it anyway). */
  auto?: AutoBlock;
}

// ---------- Secrets entered in the chat ----------

export type SecretRequestStatus = "pending" | "saved" | "cancelled";

/**
 * The hub asked the user for a secret in the chat. The value is typed into a card (or pasted as the next message)
 * and stored in the vault; the model only ever learns `vault://<vaultId>`.
 */
export interface SecretRequest {
  id: string;
  vaultId: string;
  /** What it is, e.g. "Telegram bot token". */
  title: string;
  /** Why it is needed / where to get it (written by the agent or the plugin manifest). */
  hint?: string;
  link?: string;
  /** Plugin that uses the secret; its `setting` receives "vault://<vaultId>". */
  pluginId?: string;
  setting?: string;
  /**
   * A login instead of one value: the card asks for a username and a password, kept for this site (`domain`) or for
   * this app of a Mac (`app`, its bundle id and name) only. Exactly one of the two.
   */
  login?: { domain?: string; app?: { id: string; name: string }; username?: string };
  conversationId?: string;
  status: SecretRequestStatus;
  /** Whether the vault already holds an item with this id (saving replaces it). */
  exists?: boolean;
  createdAt: ISODate;
  resolvedAt?: ISODate;
}

/** What a plugin needs before it works, for the setup card in the chat and the plugins page. */
export interface PluginSetupView {
  pluginId: string;
  name: string;
  enabled: boolean;
  status: string;
  lastError?: string;
  vaultState: VaultState;
  /** pattern: the declared format, for a warning before saving something that does not match. */
  secrets: Array<{ vaultId: string; title: string; hint?: string; link?: string; pattern?: string; required: boolean; present: boolean; setting?: string }>;
}

/** A new team agent the default agent puts together with the user in the chat. Nothing exists until it is created. */
export interface AgentDraft {
  id: string;
  conversationId: string;
  name: string;
  /** Shown to the user, in their language. */
  description: string;
  /** The new agent's instructions. */
  prompt: string;
  avatar: AgentAvatar;
  /** Unset until the user has said how proactive the agent should be (the agent then gets the default). */
  initiative?: 0 | 1 | 2;
  brains: string[];
  /** The new agent's starters (AgentDef.starters), in the user's language. */
  starters?: string[];
  status: "draft" | "created";
  /** The agent made from the draft. */
  agentId?: string;
  createdAt: ISODate;
  updatedAt: ISODate;
}

// ---------- Conversations, messages ----------

export type MessageRole = "user" | "assistant" | "system";

export type MessagePart =
  /** Delivery of input sent while the conversation is busy. UI metadata, never model input. */
  | { type: "input_status"; state: "sending" | "steered" | "queued" | "started" | "failed" }
  | { type: "text"; text: string; /** A completed-playback prefix, sealed against late/repeated acknowledgements. */ voiceInterrupted?: boolean }
  | { type: "tool_call"; id: string; name: string; input: unknown }
  | { type: "tool_result"; id: string; output: string; isError?: boolean }
  /**
   * `asked`: the person asked for it in their own words (ToolSpec.asked): a quiet line, not a card. `auto`: auto mode
   * stopped it: a quiet line with its reason and "Allow", not a card. `once`: its yes is for this one call (a switch
   * for what is closed to agents, a line sent from a terminal, a skill's card): there is no "always" to offer.
   */
  | { type: "approval"; approvalId: string; summary: string; status: ApprovalStatus; ask?: ApprovalAsk; asked?: boolean; auto?: AutoBlock; once?: true }
  /**
   * Something an agent or the hub tells the person. `kind` says how it reads: a report or a digest is the agent
   * speaking (with `caption`, and `sources` under a digest), an alert or a question a card (`feedbackable`: a check's,
   * so the person can rate it). Parts saved before kinds have none and read by `level`.
   */
  | {
      type: "notification";
      level: NotifyLevel;
      title: string;
      body: string;
      kind?: NotificationKind;
      notificationId?: string;
      caption?: string;
      sources?: NotificationSource[];
      feedbackable?: boolean;
    }
  | { type: "error"; message: string }
  /** A line from the hub itself, for the person (a command's answer or hint): quiet, not the agent speaking. */
  | { type: "note"; text: string }
  /** A file the user sent (or a plugin attached): `path` is relative to the workspaces root, `size` in bytes. */
  | { type: "attachment"; path: string; name: string; mimeType?: string; size?: number; kind?: AttachmentKind; durationSec?: number; transcript?: string }
  /** A secret the user types into the chat card; the value goes straight to the vault and never into the conversation. */
  | { type: "secret_request"; requestId: string; vaultId: string; title: string; status: SecretRequestStatus }
  /** A plugin's setup card: its secrets and its own setup UI (e.g. Telegram pairing), live. */
  | { type: "plugin_setup"; pluginId: string }
  /** A new agent being put together in the chat: its look, description and proactivity, live, with a button that creates it. */
  | { type: "agent_draft"; draftId: string }
  /** An agent's own profile (profile_show): its look and proactivity as a live card, saved as the person picks them. */
  | { type: "agent_profile"; agentId: string }
  /** A CLI brain's sign-in card (device code or browser code), live. */
  | { type: "brain_login"; ref: string }
  /** No brain of the agent works yet: the hub's own setup card (sign in, install, API key), live. */
  | { type: "brain_setup" }
  /** Connect a phone: the card makes a one-time QR and link when the user asks for it. */
  | { type: "device_pairing" }
  /** An integration's card from the library (integration_connect), live: connect, set up, turn on. */
  | { type: "integration"; id: string }
  /** Pictures the agent shows (show_images): one item is a single image, two or more a carousel. */
  | { type: "images"; items: ImageItem[] }
  /** An OpenStreetMap map the agent shows (show_map), centred on lat/lon; without zoom it fits the markers and the route. */
  | { type: "map"; lat: number; lon: number; zoom?: number; title?: string; markers?: MapMarker[]; route?: MapRoute }
  /**
   * A task the agent started (task_delegate): one line with its live status that opens the task. A message to a
   * teammate (team_message) carries what the agent wrote (`text`) and, once it came, the teammate's answer (`reply`).
   */
  | { type: "task"; taskId: string; text?: string; reply?: string }
  /** The user's message this reply answers, when the dialog moved on since (a task's result for the request that started it). */
  | { type: "reply_to"; messageId: string; text: string; author?: string }
  /** News the agent shows (show_news): cards from a channel's posts or found by the agent; `feedId` links the channel. */
  | { type: "news"; title?: string; feedId?: string; items: NewsItem[] }
  /**
   * Quick replies under the agent's message (show_choices): a tap sends the option's text as the person's message;
   * `chosen` is the one they tapped, after which the buttons rest. While nobody tapped and the message stands last in
   * its chat, it is a question in the list of what waits for the person (AttentionItem); `dismissed`: they put it away
   * from that list with no answer ("Done"), and the buttons still work.
   */
  | { type: "choices"; options: string[]; chosen?: number; dismissed?: true }
  /**
   * Options the agent shows as cards (show_cards): places, products, apps. Two or more are a slider; a card opens its
   * position full screen (or the agent's own page, `pageId`). `pick: false`: only a show, no "Choose" button;
   * `chosen` is the position the person chose, whose title went to the agent as their message.
   */
  | { type: "cards"; title?: string; items: CardItem[]; pick?: boolean; chosen?: number }
  /** A channel's live card in the chat: its state and buttons (open, gather now, how often, pause, delete). */
  | { type: "feed"; feedId: string }
  /**
   * How an agent thinks for each kind of work (AgentDef.thinking): a live card with a preset per kind. `focus`: only
   * that part of its chats' choice, as the header picker shows it (the /brain and /effort commands).
   */
  | { type: "thinking"; agentId: string; focus?: "brain" | "effort" }
  /** The /archive command's card: archive the agent (in the default agent's chat, after picking who takes over), then Restore. */
  | { type: "agent_archive"; agentId: string }
  /** A page the agent made (page_create, page_show): its card, which opens the page full screen. */
  | { type: "page"; pageId: string }
  /** A review the person checks (projects): the card with Open the review and Accept all. */
  | { type: "review"; reviewId: string }
  /** A goal of an agent (core/src/goals/): its live card, with Start / Not now while it is proposed. */
  | { type: "goal"; goalId: string }
  /**
   * A plugin's own card (its tool called PluginContext.widgets.show): the plugin's UI module draws `data` with the
   * component it registered for `kind` (ui.widgets.add). Without that module the part shows nothing.
   */
  | { type: "widget"; plugin: string; kind: string; data: unknown };

/** A page an agent made: TSX on the pages kit plus its data, served sandboxed at `url` (core/src/pages.ts). */
export interface PageView {
  id: string;
  title: string;
  /** One or two lines for the card in the chat. */
  summary?: string;
  /** The card's picture: an http(s) URL (through the image proxy) or `file:<path>`. */
  cover?: string;
  agentId: string;
  /** The chat it was made in. */
  conversationId?: string;
  /** The page's own address with its secret token: `/p/<id>/<token>/`. */
  url: string;
  /** Goes up with every change, so open pages reload. */
  version: number;
  /** The last error the page hit in a browser, until the next change. */
  lastError?: string;
  createdAt: ISODate;
  updatedAt: ISODate;
}

/**
 * What an agent's library holds (core/src/library.ts): photos and videos, voice notes and audio, other files
 * (documents), and the pages it made.
 */
export type LibraryKind = "media" | "audio" | "file" | "page";

/**
 * One thing in an agent's library: a file the person sent it or it sent the person, a picture it showed, a page it
 * made. Gathered from the chats (its dialog, its tasks, the groups it is in) and the pages, newest first.
 */
export interface LibraryItem {
  /** Unique in the library: the file's path, the picture's address, or `page:<id>`. */
  id: string;
  kind: LibraryKind;
  /** Who sent it into the chat: the person, or an agent (a page is always the agent's). */
  from: "person" | "agent";
  name: string;
  /** A file's path relative to the workspaces root (what /api/files serves). */
  path?: string;
  /** A picture the agent showed: `file:<path>` or an http(s) address (through the image proxy). */
  src?: string;
  mimeType?: string;
  size?: number;
  durationSec?: number;
  /** A picture's caption, a page's summary. */
  caption?: string;
  /** What a voice note says. */
  transcript?: string;
  /** A voice note (not an audio file). */
  voice?: boolean;
  pageId?: string;
  /** The agent it belongs to: the one whose chat it came in, or whose page it is. */
  agentId: string;
  conversationId?: string;
  messageId?: string;
  /** When it came into the chat (a page: its last change). */
  at: ISODate;
}

/**
 * The card a chat shows over a link the pointer rests on (GET /api/link-preview). The hub fetches the page only for an
 * address it decided may go out (policy/pictures.ts); otherwise `held`, and the card names the site until the person
 * taps Show. `image` and `icon` load through the image proxy.
 */
export interface LinkPreview {
  url: string;
  host: string;
  held?: boolean;
  title?: string;
  description?: string;
  site?: string;
  image?: string;
  icon?: string;
}

/** One card of a `news` part. */
export interface NewsItem {
  title: string;
  text?: string;
  url?: string;
  source?: string;
  /** An http(s) picture, shown through the hub's image proxy. */
  image?: string;
  /** When it came out (or was posted in the channel). */
  at?: ISODate;
}

/** One position of a `cards` part: what its card shows, and its own page when opened. Only `title` is required. */
export interface CardItem {
  title: string;
  /** A line under the title: what it is, the district, the maker. */
  subtitle?: string;
  /** Its pictures; the first is the card's. */
  images?: ImageItem[];
  /** As the person reads it: "12 000 ₸", "from $9 a month", "Free". */
  price?: string;
  /** 0–5. */
  rating?: number;
  /** A short mark on the picture: "Best pick", "Cheapest". */
  badge?: string;
  tags?: string[];
  /** Why it fits this person: a line or two, shown highlighted. */
  why?: string;
  /** The description, Markdown. */
  text?: string;
  specs?: Array<{ label: string; value: string }>;
  pros?: string[];
  cons?: string[];
  address?: string;
  hours?: string;
  /** Where it is: a map and a route on its page. */
  lat?: number;
  lon?: number;
  /** Its site, where to buy or book; without a label the link reads as its host. */
  links?: Array<{ label?: string; url: string }>;
  /** A page the agent made for it (page_create): the card opens that instead of the built-in one. */
  pageId?: string;
}

/** What a sent file is: a voice note and a photo are told apart from an audio file or a document by the channel. */
export type AttachmentKind = "photo" | "voice" | "audio" | "video" | "file";

/** `src` is an http(s) URL (shown through the hub's image proxy) or `file:<path relative to the workspaces root>`. */
export interface ImageItem {
  src: string;
  alt?: string;
  caption?: string;
}

export interface MapMarker {
  lat: number;
  lon: number;
  label?: string;
  /** A line under the label: an address, opening hours, why it is there. */
  note?: string;
  /** What the place is: the marker's symbol (default "pin"; a route's stops without one are numbered). */
  icon?: MapIcon;
}

/** Marker symbols (show_map; MAP_ICONS lists them). "user" is where the user is; "start" and "finish" end a route. */
export type MapIcon =
  | "pin"
  | "food"
  | "cafe"
  | "bar"
  | "hotel"
  | "sight"
  | "museum"
  | "park"
  | "shop"
  | "transport"
  | "parking"
  | "fuel"
  | "hospital"
  | "home"
  | "work"
  | "photo"
  | "star"
  | "start"
  | "finish"
  | "user";

export type RouteMode = "walk" | "drive" | "bike" | "transit";

/** A route over a map's markers. */
export interface MapRoute {
  mode: RouteMode;
  /** The markers it goes through, in order, by index (at least two). */
  stops: number[];
  /** The line, [lat, lon] pairs: along roads and paths when the hub found it, otherwise straight between the stops. */
  path: Array<[number, number]>;
  /** Length in metres and time in seconds, for a route along roads. */
  distanceM?: number;
  durationS?: number;
}

export interface Message {
  id: string;
  conversationId: string;
  role: MessageRole;
  parts: MessagePart[];
  status: "streaming" | "complete" | "error";
  /** The agent that wrote it. On a user-role message: a teammate writing in a thread (team_message), not the user. */
  agentId?: string;
  taskId?: string;
  brainRef?: string;
  /** How the agent thought for this reply: the model that answered (as the brain named it) and the effort it was asked for. */
  model?: string;
  effort?: string;
  /** Where a user message came from / where an assistant reply should also go. */
  channel?: string;
  /**
   * A quiet turn's reply (the companion looking on its own): not shown while it streams; when it ends it is either
   * kept (the flag goes) or deleted ("message.deleted") because the agent had nothing to say.
   */
  quiet?: boolean;
  createdAt: ISODate;
  /** When it last changed (its text, status, a card's answer): a device that kept the dialog asks for what changed after it. */
  updatedAt?: ISODate;
}

/** What a setup chat makes ("New channel", "Add agent"). */
export type SetupPurpose = "feed" | "agent";

export interface Conversation {
  id: string;
  /**
   * "main": an agent's long-lived dialog with the user (one per agent); "task": a task's thread; "chat": an older ad-hoc chat;
   * "group": the user with several agents (`members`); "setup": a short chat that makes something (`purpose`) and then
   * becomes it (`entity`).
   */
  kind: "main" | "task" | "chat" | "group" | "setup";
  /** A setup chat's aim: a channel or a new agent. */
  purpose?: SetupPurpose;
  /** What the setup chat became: the channel's or the agent's id. */
  entity?: string;
  title: string;
  /** The agent who answers; in a group, its lead (`members[0]`). */
  agentId: string;
  /** A group's agents in order, the lead first (2–8, see GROUP_MAX_MEMBERS). */
  members?: string[];
  taskId?: string;
  createdAt: ISODate;
  updatedAt: ISODate;
}

/** An agent of the user's team as the sidebar shows it: its long-lived dialog and what happens there. */
export interface TeamMember {
  agentId: string;
  /** The agent's dialog (kind "main"). */
  conversationId: string;
  /** The latest message worth a preview, as short plain text. */
  lastMessage?: { role: MessageRole; text: string; createdAt: ISODate };
  lastActivityAt: ISODate;
  /** A turn is in progress in the dialog. */
  running: boolean;
  /** Messages from the agent (or the system) the user has not seen yet. */
  unread: number;
  /** Pinned to the top of the list (under the default agent): its place among the pinned, 0 first. */
  pinned?: number;
  /** The always-on companion's live state, set by its plugin (core method agents.presence); unset when idle. */
  presence?: AgentPresence;
}

/** What the always-on companion is doing on the person's computer right now. */
export type AgentPresence = "watching" | "listening" | "speaking" | "driving";
export const AGENT_PRESENCES: readonly AgentPresence[] = ["watching", "listening", "speaking", "driving"];

/** A group chat as the sidebar shows it, kept current by "group.updated". */
export interface GroupChat {
  conversationId: string;
  title: string;
  /** The lead first. */
  members: string[];
  /** The latest message worth a preview, as short plain text; `agentId` says who wrote it. */
  lastMessage?: { role: MessageRole; text: string; createdAt: ISODate; agentId?: string };
  lastActivityAt: ISODate;
  /** Members are answering. */
  running: boolean;
  /** While running: the member who has the floor, then those who answer after them. */
  speaking: string[];
  unread: number;
  /** In the archive: out of the Groups list, and nobody writes there until it comes back. */
  archived?: boolean;
  /** Pinned to the top of the Groups list: its place among the pinned, 0 first (POST /api/groups/:id/pin). */
  pinned?: number;
}

// ---------- Tasks ----------

export type TaskStatus =
  | "queued"
  | "running"
  | "waiting_approval"
  | "waiting_input"
  | "interrupted"
  | "paused"
  | "done"
  | "failed"
  | "cancelled";

export interface Task {
  id: string;
  conversationId: string;
  parentConversationId?: string;
  parentTaskId?: string;
  agentId: string;
  title: string;
  goal: string;
  status: TaskStatus;
  /** Required computer. The brain is resolved when the task runs. */
  machineId?: string;
  /** Legacy placement snapshot; only its computer is a constraint. */
  brainRef?: string;
  createdBy: "user" | "agent" | "trigger";
  triggerId?: string;
  background: boolean;
  result?: string;
  error?: string;
  resumeAt?: ISODate;
  /** A question the task asked whoever started it (task_ask) or the person (core tasks.waitForPerson), until it gets an answer. */
  question?: string;
  /** What the task last told whoever started it (task_tell): the person sees it under the task's line. */
  progress?: { text: string; at: ISODate };
  /** Its starter wrote to it (task_message) and has not heard back: the next task_tell reaches them at once. */
  owesReply?: boolean;
  /** The person let this task read any public site (core read-web.ts): no network or link cards; its child tasks too. */
  readWeb?: boolean;
  /**
   * "message": a thread between two agents of the team (team_message); it reads like a conversation, not a job.
   * "goal": a long goal (the /goal command): it keeps going round after round until the agent reports it reached.
   * "errand": a short job an agent handed off from a chat (task_delegate `quick`): the chat shows the agent thinking on
   * it, not a task; it stays out of the task list, and its thread goes a day after it finished. One still going after
   * ERRAND_MINUTES or asking a question becomes an ordinary task (the kind is cleared).
   */
  kind?: "message" | "goal" | "errand" | "stage";
  /** A project's task (core/src/projects/): it works on `branch` in `worktree` on the project's computer. */
  projectId?: string;
  /**
   * A project task's way through its workflow (projects/workflow.ts). A "stage" task (a review or agent node run as
   * a child of a project task) has none: it reports to the workflow engine, not to a chat, and stays out of task lists.
   */
  flow?: import("./workflows.ts").WorkflowRun;
  branch?: string;
  /**
   * Its worktree; for a project of many repositories, its workspace: one worktree per repository at the repository's
   * path inside it, all on `branch`.
   */
  worktree?: string;
  /** A multi-repository project's task: the repository paths it has (fixed when it started). */
  repos?: string[];
  /** A goal's rounds so far (kind "goal"): it pauses every GOAL_ROUNDS of them. */
  rounds?: number;
  /** A thread's other side (kind "message"): the teammate who wrote. `agentId` is the one answering. */
  from?: string;
  /** Started or messaged from a session that had read outside content: its sessions are marked the same way. */
  tainted?: boolean;
  /** A channel's gathering run (Feed): it works in the channel's own folder, and its output is the channel's posts. */
  feedId?: string;
  /**
   * A session of an agent's own work (core/src/goals/): on the goal `goalId`, or, when it is "reflect", looking over
   * its goals for what to take up next.
   */
  goalId?: string;
  /** How the result reaches the person: "report", a schedule's report delivered as the agent's message; "digest", the digest the default agent writes. */
  deliver?: "report" | "digest";
  /** The brain and depth whoever started it chose for this job (task_delegate), over the agent's choice for tasks. */
  thinking?: ThinkingChoice;
  /**
   * The work rules the hub applied before the task's first run (WorkRule ids, comma-separated), "none" when it looked
   * and none fit; unset while it has not looked (or the team had no rules then).
   */
  rule?: string;
  /** The skill the task follows (a trigger's run of a taught skill): a taught one may click and type in the background. */
  skill?: string;
  /**
   * The task starts with its skill's script, run by the hub itself with this input and no model (a trigger's
   * `scriptRun`); the agent takes the task only when the script stops.
   */
  script?: { input: Record<string, unknown> };
  createdAt: ISODate;
  updatedAt: ISODate;
}

// ---------- Channels (feeds) ----------

/**
 * A channel: news on a topic the user described, which an agent of the team (its editor) gathers at set times from
 * whatever fits (RSS, the web, a browser, its own scripts, plugins) and posts like a channel in a messenger. The code
 * calls it a feed: "channels" there are where messages travel (Telegram).
 */
export interface Feed {
  id: string;
  title: string;
  /** What the user wants from it, in their words. */
  brief: string;
  /** The agent who edits it. */
  agentId: string;
  /** When it is gathered: local "HH:MM" times in the user's time zone. */
  times: string[];
  /** The days it is gathered, 0 = Sunday … 6 = Saturday; empty: every day. */
  weekdays: number[];
  /** What the editor reads, one line each as it noted them ("rss https://…", "search …", "script digest.py"). */
  sources: string[];
  enabled: boolean;
  /** The editor is gathering now: its run's task. */
  runningTaskId?: string;
  /** The setup chat it was made in: its settings are talked over there. */
  chatId?: string;
  /** In the archive: out of the Channels list and never gathered; its posts stay until it comes back. */
  archived?: true;
  /** Pinned to the top of the Channels list: its place among the pinned, 0 first (POST /api/feeds/:id/pin). */
  pinned?: number;
  lastRunAt?: ISODate;
  nextRunAt?: ISODate;
  /** Posts the user has not seen yet, and the newest post. */
  unread: number;
  lastPost?: { title: string; createdAt: ISODate };
  createdAt: ISODate;
  updatedAt: ISODate;
}

/** One news item in a channel. */
export interface FeedPost {
  id: string;
  feedId: string;
  title: string;
  /** A few lines on what matters (markdown). */
  text: string;
  url?: string;
  /** Where it comes from: a site's or a feed's name. */
  source?: string;
  /** A picture for it: an http(s) address, shown through the hub's image proxy. */
  image?: string;
  createdAt: ISODate;
}

// ---------- Agents ----------

export interface AgentDef {
  id: string;
  name: string;
  description: string;
  /** Ordered brain refs, e.g. ["claude-code@local", "api:anthropic"]. */
  brains: string[];
  /**
   * The computers the agent thinks on (machine ids; the hub's own by its replica id in a cluster, else "local"): only
   * their brains, and an error when none of them is online. Unset or empty: anywhere.
   */
  machines?: string[];
  /**
   * The person's project folders the agent works in ("the site is in ~/code/site"), each on one computer: its brains
   * there read and write them without asking (core/src/agent-folders.ts), and its prompt says where each project is.
   * Added in the chat with the person's yes on a card (hub_agent_folder_add).
   */
  folders?: AgentFolder[];
  /** An exact model for every brain (from before `thinking`): used when no choice names one. */
  model?: string;
  /** How the agent thinks for each kind of work: kinds without a choice of their own follow `chat`. */
  thinking?: AgentThinking;
  /** 0 = only reacts, 1 = suggests (read-only background), 2 = acts within rules. */
  initiative: 0 | 1 | 2;
  /** Tool name globs. ["*"] = all. */
  tools: string[];
  skills: string[];
  /**
   * How much the agent asks first: "default"; "strict" (every change asks); "unrestricted" (UNRESTRICTED_PROFILE: like
   * a CLI's --dangerously-skip-permissions, nothing asks and nothing is sandboxed). Another name, from the agent's file,
   * reads as "default".
   */
  policyProfile: string;
  budget: { backgroundRunsPerDay: number; tokensPerDay?: number };
  prompt: string;
  source: "builtin" | "user" | string;
  /** Colour + shape picked when the agent was created; the UI derives one from the id when absent. */
  avatar?: AgentAvatar;
  /**
   * In the archive, asleep: out of the team list, its schedules and channels do not run, teammates do not see it; its
   * dialog, memory and settings stay. Set by the hub when it lists agents (agents-state.ts), not stored in the file.
   */
  archived?: boolean;
  /**
   * Up to 3 short requests typical for this agent, in the person's own words ("Find what changed in EU AI rules this
   * month"), shown as buttons in the agent's empty dialog; written by whoever makes or edits the agent
   * (util.ts parseStarters: one line each, at most 80 characters). The agent list the UI gets carries them in its language.
   */
  starters?: string[];
  /** Translated name / description / starters shown in the UI ("i18n: { ru: { name: … } }" in the frontmatter). */
  i18n?: Partial<Record<Locale, { name?: string; description?: string; starters?: string[] }>>;
  /**
   * The always-on companion (Pio, plugins/pio): its own small dialog pinned above the team; never the default agent.
   * `companion: true` in the frontmatter.
   */
  companion?: boolean;
  /**
   * Code mode (core/src/code-mode.ts): the agent writes scripts that call its tools as functions (code_search,
   * code_execute). "beside": the two tools are added to its list; "first": the list keeps core's own tools and
   * `codeKeep`, the rest is found by search and called from code. Unset: off.
   */
  codeMode?: "beside" | "first";
  /** Tool name globs that stay on the list at codeMode "first"; unset: browser_* and memory_*. */
  codeKeep?: string[];
}

/**
 * The policy profile (AgentDef.policyProfile) of an agent nothing limits, the hub's --dangerously-skip-permissions: no
 * approval card, no outside-content check or auto mode review for its tools, and on the hub's own computers its brains
 * run with no sandbox, proxy or permission questions (BrainSessionOptions.unrestricted). The person's own "deny" rules,
 * the agent's initiative, the cards that only the person answers (plugins, folders, deleting agents) and a paired
 * computer's own policy still stand. Only the person turns it on: on the agent's page, or with a tap on a card.
 */
export const UNRESTRICTED_PROFILE = "unrestricted";

/** One of an agent's project folders (AgentDef.folders). */
export interface AgentFolder {
  /** What the person calls the project ("Site", "Диплом"). */
  name: string;
  /** Absolute path on `machine` (`~/…` for the person's home there). */
  path: string;
  /** The computer it is on (as AgentDef.machines keeps them); unset: the hub's own. */
  machine?: string;
  /** A line on what is there or how to work with it. */
  note?: string;
  /** "read": the agent only reads there. Unset ("write"): it reads and writes, as every folder did before there were two lists. */
  access?: "read" | "write";
}

/**
 * How deeply an agent thinks, in plain words: each brain maps it to one of its models and an effort (ProbeResult.presets).
 * "auto": the hub decides per request (core/src/model-router.ts): a dialog's front desk answers at once, a word in
 * passing or a channel run takes a light model, a task what its starter chose (Task.thinking) or everyday depth.
 */
export type ThinkingPreset = "auto" | "fast" | "balanced" | "deep";

/**
 * How an agent thinks for a kind of work: a preset, or an exact model and effort (they win over the preset's). `brain`
 * is the brain the choice was made for: it is tried first, and the exact model and effort apply only on it.
 */
export interface ThinkingChoice {
  preset?: ThinkingPreset;
  model?: string;
  effort?: string;
  brain?: string;
  /** What the work is mostly about, for choosing a model good at it (a task's, from task_delegate). */
  skill?: ModelSkill;
}

/**
 * The kinds of work an agent does: "chat" its dialogs and group chats (and messages from teammates), "task" what it
 * does on the side (delegated, background and user tasks), "feed" a channel's runs, "schedule" runs a trigger started.
 */
export type WorkKind = "chat" | "task" | "feed" | "schedule";

/** An agent's choice per kind of work; `chat` is the general one the other kinds follow when they have none. */
export type AgentThinking = Partial<Record<WorkKind, ThinkingChoice>>;

// ---------- Brains ----------

export interface BrainRef {
  brainId: string;
  variant?: string;
  machineId: string; // "local" for the hub host
}

export interface ProbeResult {
  available: boolean;
  authenticated: boolean;
  version?: string;
  models?: string[];
  /** The model the brain answers with when the agent names none, for people to see. */
  model?: string;
  /** Names people read for `models`, by id (e.g. "opus" → "Opus"). */
  modelNames?: Record<string, string>;
  /** Reasoning efforts the brain takes, least first (e.g. ["low", "medium", "high"]); absent: it takes none. */
  efforts?: string[];
  /** What each preset means on this brain: one of its models and efforts (unset: the brain's default). */
  presets?: Partial<Record<ThinkingPreset, { model?: string; effort?: string }>>;
  /**
   * What each of its models is like (models.ts): how capable, quick and costly, and what it is good at. The hub picks
   * a model per request from these (core/src/model-router.ts); a model without one gets the known family's profile.
   */
  catalog?: ModelProfile[];
  detail?: string;
  /** The brain's host did not answer (its connection closed or timed out): not connected for now, not a setup problem. */
  unreachable?: boolean;
}

// ---------- The CLIs' own connections ----------

/**
 * Something the person connected in a CLI brain itself (Claude Code, Codex), outside the hub: an MCP server from its
 * config, a server of one of its plugins, a connector of the person's account (claude.ai Gmail). Its sign-in stays
 * in the CLI; the hub only turns it on or off for agents (core/src/brain-connections.ts).
 */
export interface BrainConnection {
  /** The name the CLI knows it by ("claude.ai Gmail", "blender"): what the switch names. */
  name: string;
  /** Where the CLI has it from: the person's own config, one of the CLI's plugins, their account with the model's maker. */
  source: "config" | "plugin" | "account";
  /**
   * As the CLI last saw it: working, waiting for the person to sign in (in the CLI), failing, turned off in the CLI
   * itself, or not known (Codex does not say before a session starts).
   */
  status: "connected" | "signin" | "failed" | "off" | "unknown";
  /** Why it failed, in the CLI's words. */
  detail?: string;
  /** Its tools, with those that only read (free for agents; the rest ask). Absent: the CLI did not list them. */
  tools?: string[];
  readTools?: string[];
}

/** A connection as the hub shows it: with its switch. */
export interface BrainConnectionView extends BrainConnection {
  /** Agents thinking with this brain on this computer may use it. */
  enabled: boolean;
}

// ---------- Brain sign-in from the chat ----------

/**
 * [installing (the hub installs a missing CLI first)] → starting → waiting (the user signs in on the page) → verifying
 * (a pasted code is being checked) → succeeded, or failed / cancelled / expired (the code ran out before the user finished).
 */
export type BrainLoginStatus = "installing" | "starting" | "waiting" | "verifying" | "succeeded" | "failed" | "cancelled" | "expired";

/** What a sign-in reports while it runs (from the brain's host to the hub). */
export interface BrainLoginUpdate {
  status: BrainLoginStatus;
  /** Page the user opens to sign in. */
  url?: string;
  /** One-time code the user types on that page (device flow, e.g. Codex). */
  userCode?: string;
  /** The page shows a code the user pastes back into the card (browser flow, e.g. Claude Code). */
  needsCode?: boolean;
  expiresAt?: ISODate;
  /** Why it failed, for people. */
  error?: string;
}

/** A CLI brain signing in without a terminal, as the sign-in card shows it. */
export interface BrainLoginState extends BrainLoginUpdate {
  id: string;
  ref: string;
  startedAt: ISODate;
  finishedAt?: ISODate;
}

/** Everything the sign-in card needs for one brain. */
export interface BrainLoginView {
  ref: string;
  label: string;
  connected: boolean;
  /** The brain can sign in from the chat. */
  supported: boolean;
  probe?: ProbeResult;
  /** The latest sign-in since the hub started, running or finished. */
  login?: BrainLoginState;
}

// ---------- First-run setup ----------

/**
 * What the default agent walks the user through once a brain works. "remote" (signing the link in to Tailscale) exists
 * while access from anywhere is on and its link is not up yet, and opens a new hub's intro. "identity" (its name, look,
 * proactivity) and "team" (who else to add) come next in the intro and exist only on hubs that went through it.
 */
export type SetupStep = "remote" | "identity" | "team" | "telegram" | "backupBrain" | "machines" | "profile";

/** One of the agent's brains on this hub, as the setup card shows it. */
export interface SetupBrain {
  ref: string;
  label: string;
  /** A CLI that signs in from the chat (Claude Code, Codex), or a brain that takes a key or token. */
  kind: "cli" | "api";
  /** The CLI starts on this computer (always true for api brains). */
  installed: boolean;
  signedIn: boolean;
  /** The hub can install the missing CLI itself (desktop installs). */
  canInstall: boolean;
  detail?: string;
}

export interface SetupState {
  agentId: string;
  brains: SetupBrain[];
  /** The hub has a working brain (rate limits aside): the agent's own, or any other the agent falls back to. */
  usable: boolean;
  /** The hub has not started talking with the person yet: no brain until now, or the intro has not begun. */
  firstRun: boolean;
  /**
   * The hub is still starting (a replica waits to see whether another one leads, then starts its plugins), or another
   * replica leads: its brains are not all here, so `usable` says nothing yet and no setup card should show.
   */
  starting: boolean;
  vault: "absent" | "locked" | "open";
  /** Model access through API keys is on (PIOMIO_API_KEYS=1): the card may offer keys besides signing in. */
  apiKeys: boolean;
  telegram: boolean;
  machines: number;
  done: SetupStep[];
  skipped: SetupStep[];
  /** Steps neither done nor skipped, in the order the agent offers them. */
  remaining: SetupStep[];
}

export interface BrainSessionOptions {
  sessionId: string;
  agent: AgentDef;
  variant?: string;
  model?: string;
  /** Reasoning effort, one of the brain's ProbeResult.efforts; unset: the brain's default. */
  effort?: string;
  workspace: string;
  mcp: {
    url: string;
    token: string;
    /** Command that runs the stdio MCP bridge, e.g. ["node", "/app/packages/mcp-bridge/src/index.ts"]. */
    bridgeCommand: string[];
  };
  systemPrompt: string;
  /** Where materialized skills live for this session (already copied into the workspace). */
  skillsDir?: string;
  /** Claude Code-format plugin dirs to pass via --plugin-dir. */
  claudePluginDirs?: string[];
  resume?: string;
  env: Record<string, string>;
  background: boolean;
  /**
   * Keep the brain's own tools (shell, files) in a sandbox, when it has one (core/src/native-permissions.ts): commands
   * may write only in the workspace and temp folders and reach the network only through the hub's egress proxy; they
   * may not read `denyRead` (the person's credentials, the hub's data) except `allowRead` inside it. Anything beyond
   * that, the brain asks the hub through the MCP tool `permissionTool`, which may ask the person. Unset: no sandbox
   * (a remote machine, or a hub isolated by unix users).
   */
  confine?: {
    denyRead: string[];
    allowRead: string[];
    allowWrite?: string[];
    /**
     * Unset: nothing goes past the sandbox; what it does not let through is refused on this computer. A hub replica's
     * own daemon (core own-node.ts) asks nobody: the leader would judge such a request by its own computer's paths.
     */
    permissionTool?: string;
    /** Local sandbox routes these hosts to the authenticated hub proxy. ["*"] lets the hub ask about new hosts. */
    network?: { allowedDomains: string[] };
  };
  /**
   * Nothing limits the brain (an agent with UNRESTRICTED_PROFILE): no sandbox (`confine` is unset), its own tools run
   * without asking (Claude Code's bypassPermissions, Codex's danger-full-access with approvals never, Kimi's yolo).
   * `askTool`, when set, still gets what is for the person (Claude Code's questions and plans). A dialog's front desk
   * stays one. Only computers that trust the hub with it honor it: the hub's own and a replica's own daemon; a paired
   * computer's policy drops it (node brains.ts).
   */
  unrestricted?: boolean;
  /**
   * The hub's MCP tool a brain on a paired computer asks about what that computer's policy does not let it do by
   * itself, when the policy allows commands there (a node's Claude Code: Bash); auto mode or the person answers.
   */
  askTool?: string;
  /**
   * A dialog the person talks in: the brain keeps its process between turns (and may start it before the first one,
   * `warm`), so a reply does not wait for a CLI to start. Unset for tasks: their process ends with the turn.
   */
  keepWarm?: boolean;
  /**
   * The person's dialog is a front desk: the brain's own tools only look (read files, search the web); running
   * commands and changing files is work for a task (task_delegate), so the dialog never waits on it.
   */
  frontDesk?: boolean;
  /**
   * A session with no tools at all (no hub tools, shell, files, skills or plugins, none of the person's own settings
   * or hooks): it only answers in text, with `systemPrompt` as its whole instructions, and keeps nothing afterwards.
   * Auto mode's reviewer (core/src/policy/reviewer.ts); only Claude Code supports it.
   */
  bare?: boolean;
  /**
   * The CLI's own connections (BrainConnection.name) the person turned on for agents here. The session gets these and
   * the hub's tools, nothing else of what the CLI has; unset or empty: the hub's tools alone. Their read-only tools
   * run without asking, the rest ask the hub (`confine.permissionTool`, `askTool`) or are refused with nobody to ask.
   */
  connections?: string[];
  /**
   * The context size, in tokens, at which the brain compacts the conversation by itself, when it can be told (Claude
   * Code's auto-compact window): the hub gives a task's session one, so its history does not grow to the model's limit.
   */
  compactWindow?: number;
}

export type BrainEvent =
  | { type: "text"; delta: string }
  /** Generated raster image bytes (base64), not a local file path. Large images use ordered chunks, starting at 0. */
  | { type: "image"; id: string; data: string; chunk?: { index: number; total: number } }
  /** A recoverable output problem: show it and log a short warning, without failing the whole turn. */
  | { type: "warning"; message: string }
  | { type: "tool_call"; id: string; name: string; input: unknown }
  | { type: "tool_result"; id: string; output: string; isError?: boolean }
  /**
   * A turn's tokens. `inputTokens` is the whole input; `cacheReadTokens` and `cacheWriteTokens` are the parts of it read
   * from and written to the provider's prompt cache, when the brain can tell them apart. `costUsd`: what the turn cost
   * at the provider's API prices as the brain itself reckons it (Claude Code), when it says; otherwise the hub prices
   * the tokens from its table (core/src/spend.ts).
   */
  | { type: "usage"; inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number; costUsd?: number }
  /** The size of one model call's prompt in the session's own conversation, in tokens: how big its context is now. */
  | { type: "context"; tokens: number }
  /** The model that answers this turn, as the brain names it (an alias it resolved, its default), when it can tell. */
  | { type: "model"; model: string }
  | { type: "limit_hit"; resetAt?: ISODate; detail: string }
  | { type: "error"; message: string; fatal?: boolean }
  | { type: "done"; resumeToken?: string };

export interface BrainTurn {
  text: string;
  /** The files that came with the turn: relative to the session's folder, or absolute when they are kept beside it. */
  attachments?: string[];
  /**
   * For a brain on another computer: where the hub keeps each attachment (`source`, under its `workspaces`) and its
   * sha256, so the machine fetches what its folder lacks before the turn instead of waiting for file sync.
   */
  files?: { path: string; source: string; sha: string }[];
  /**
   * What came before in this conversation (a summary and the recent turns), for a session that was to resume but cannot
   * (its history is gone, or too full to go on): the brain starts afresh with it before `text`. Ignored otherwise.
   */
  recap?: string;
  /**
   * How this turn thinks, when the hub chose for it (core/src/model-router.ts): one of the brain's models and efforts.
   * The session thinks this way from here on; a brain that can switches without starting over.
   */
  model?: string;
  effort?: string;
}

// ---------- Notifications ----------

export type NotifyLevel = "silent" | "digest" | "notify" | "ask";

/** What a notification is for the person (docs/superpowers/specs/2026-10-31-notifications-inbox-design.md). */
export type NotificationKind = "report" | "alert" | "question" | "digest" | "item" | "approval";

/** What a digest drew on: a schedule, an agent, a channel or a connected service; `href` is a hub path. */
export interface NotificationSource {
  label: string;
  href?: string;
  count?: number;
}

export interface Notification {
  id: string;
  level: NotifyLevel;
  kind: NotificationKind;
  title: string;
  body: string;
  agentId?: string;
  taskId?: string;
  triggerId?: string;
  conversationId?: string;
  createdAt: ISODate;
  deliveredAt?: ISODate;
  feedback?: "useful" | "less" | "off";
  /** Why it did not reach the person now (quiet hours, the rate limit, replaced by a newer one). */
  reason?: string;
  /** The chat message that carries it. */
  messageId?: string;
  /** Opened in the Inbox. */
  readAt?: ISODate;
  /** The digest an item went into. */
  digestId?: string;
  supersededBy?: string;
}

/** One Inbox row: a report, a digest, an alert or a question that reached the person. */
export interface InboxEntry {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  caption?: string;
  agentId?: string;
  taskId?: string;
  /** The conversation of its chat message (the agent's dialog). */
  conversationId?: string;
  messageId?: string;
  sources?: NotificationSource[];
  createdAt: ISODate;
  unread: boolean;
  /** From a check (a trigger): the person can rate it. */
  feedbackable: boolean;
  feedback?: Notification["feedback"];
  /**
   * News that came only here, with no banner, push, sound or chat message: a background run that failed (a trigger's
   * run, an agent's own work on a goal). It leaves by itself once that run goes through again.
   */
  quiet?: true;
  /** The trigger it is about, when it is about one: the row opens it. */
  triggerId?: string;
}

export interface InboxView {
  /** Items wait for the next digest: its local time ("19:00", none without digest times) and how many. */
  next?: { time?: string; count: number };
  /** Questions the person has neither answered nor put away ("Waiting for you"); seeing one only clears its `unread`. */
  questions: InboxEntry[];
  /** The rest, newest first; more before the last one with `?before=` its createdAt. */
  entries: InboxEntry[];
  hasMore: boolean;
  behindCount: number;
  unread: number;
}

/** A row behind the scenes: an item (silent, held for the digest) or an approval push, and why it did not reach the person. */
export interface BehindEntry {
  id: string;
  level: NotifyLevel;
  kind: NotificationKind;
  title: string;
  body: string;
  agentId?: string;
  taskId?: string;
  createdAt: ISODate;
  reason?: string;
  /** Held for the digest and not out in one yet (level digest, not replaced, and not digested or its digest still being written). */
  waiting: boolean;
  /** The digest it went into. */
  digest?: { id: string; title: string; createdAt: ISODate };
  supersededBy?: string;
}

// ---------- Attention: what waits for the person ----------

/**
 * What an item waits for: a yes or no (an approval card), an answer to a question with quick replies ("question": one
 * a turn is held on, or the buttons nobody tapped under a chat's last message), an answer a task waits for ("task": task_ask to the person, a plugin's
 * "need your hands", a workflow's gate), a secret to type into its card, a question a notification asked ("notice"),
 * or a choice a project task's coder left to the person and went on with its own pick ("decision").
 *
 * Two kinds are quiet rows (`quiet`): "stop", an action auto mode stopped after which the agent did nothing else in
 * that turn (the person may allow it once), and "stall", a turn or a task that has waited long for a brain or a
 * computer that is not connected (nothing to answer: it leaves once the brain is back).
 */
export type AttentionKind = "approval" | "question" | "task" | "secret" | "notice" | "decision" | "goal" | "stop" | "stall";

/** Whether an item is one the person answers: it counts in "N waiting" (the badges). A "stall" is only shown. */
export function attentionCounts(item: { kind: AttentionKind }): boolean {
  return item.kind !== "stall";
}

/** For how long "Later" puts an item off: an hour, or until quiet hours end the next morning. */
export type AttentionLater = "hour" | "morning";

/**
 * One thing that waits for the person, wherever it was asked: the hub lists them all (GET /api/attention), every
 * client shows the same list and answers in place with the routes that already answer each kind. Derived from what
 * is open right now (pending approvals, held questions, waiting tasks), not stored: an item is gone once answered,
 * from any device.
 */
export interface AttentionItem {
  /** "<kind>:<id of what waits>": the same for as long as it waits. */
  id: string;
  kind: AttentionKind;
  agentId: string;
  /** The chat that shows its card or question: where a typed answer goes, and what "Open" opens. */
  conversationId: string;
  taskId?: string;
  /** The message that carries it (quick replies are chosen by it: POST /api/messages/:id/choose; a "question" is put away with no answer by POST /api/messages/:id/dismiss). */
  messageId?: string;
  /** What is asked, short: the approval's summary, the question's first line, the task's title. */
  title: string;
  /** The rest of the question, as plain text. */
  body?: string;
  createdAt: ISODate;
  /** Where the hub's UI shows it: "/agent/<id>", "/chat/<id>", "/tasks/<id>" or "/projects/<id>/<taskId>". */
  path: string;
  /** An approval: answered with POST /api/approvals/:id. `once`: there is no "always" to offer. */
  approval?: { id: string; ask?: ApprovalAsk; once?: boolean; tainted?: boolean };
  /** Quick replies to tap (a "question"). */
  options?: string[];
  /** A typed answer is taken: it goes to `conversationId` as the person's message. */
  reply?: boolean;
  /** A workflow's gate (a "task"): passed with POST /api/tasks/:id/flow {action: "approve"}; words typed instead send the work back. */
  gate?: boolean;
  /**
   * A "decision": answered with POST /api/tasks/:taskId/decisions/:id {answer} (no answer: as assumed). The work goes
   * on with `assumed` meanwhile; the same answer confirms it, another one sends the work back.
   */
  decision?: { id: string; assumed: string; why?: string };
  /** The work is done up to delivery and holds for the task's open decisions (a "task"): "Confirm all" is POST /api/tasks/:taskId/decisions/all. */
  held?: boolean;
  /**
   * A "goal": `goal` is a goal its agent proposed (Start: POST /api/goals/:id/status {action: "approve"}, Not now:
   * {action: "decline"}); with `budget` instead, the agent stopped at today's budget for its own work ("+$step today":
   * POST /api/agents/:agentId/autonomy/today {usd}).
   */
  goal?: { id: string; kind: "explore" | "act" };
  /** The task stopped at its budget (a "task"): POST /api/tasks/:taskId/budget {action: "extend"} lets it go on with `step` more, {action: "stop"} keeps it stopped. */
  budget?: { spent: number; cap: number; step: number; declined?: boolean };
  /** What already ran ahead of a gate, a line each: the evidence to decide on. */
  evidence?: Array<{ label: string; status: "pending" | "running" | "passed" | "failed" | "skipped" | "waiting"; summary?: string }>;
  /**
   * A quiet row ("stop", "stall"): it came with no banner, no push and no sound, and never comes up by itself. Put
   * away with POST /api/attention/:id/done.
   */
  quiet?: true;
  /** A "stop": what auto mode stopped and why. "Allow" is POST /api/approvals/:id {decision: "approve"}: the agent may run that call once. */
  /** `readWeb`: a task's link the person may answer with "read any site in this task" (core read-web.ts). */
  stop?: { id: string; rule: string; reason: string; readWeb?: boolean };
}

export interface AttentionView {
  /** The oldest first: what has waited longest is on top. */
  items: AttentionItem[];
  /**
   * What the person put off with "Later" (POST /api/attention/:id/later {until: "hour" | "morning"}): out of `items`
   * and the counts on every device until `until`, then back by itself. DELETE /api/attention/later brings all back now.
   */
  later?: Array<{ item: AttentionItem; until: ISODate }>;
}

/**
 * How something that waited for the person ended: they allowed or denied it, answered it, put it away with no answer
 * ("done"); nobody answered in the time it had ("expired": an approval's hours, a question's or a secret's days); the
 * turn that asked stopped waiting and went on ("timed_out"); or it is no longer asked ("withdrawn": the agent wrote
 * again, the task was cancelled).
 */
export type AttentionOutcome = "allowed" | "denied" | "answered" | "done" | "expired" | "timed_out" | "withdrawn";

/** Something that waited for the person and no longer does (GET /api/attention/earlier): kept about a month, read-only. */
export interface AttentionPast {
  id: string;
  /** The AttentionItem's id while it waited. */
  item: string;
  kind: AttentionKind;
  agentId: string;
  title: string;
  /** Where the hub's UI shows it, as the item had it. */
  path: string;
  outcome: AttentionOutcome;
  /** Where the answer came from, when known: "web" (a browser or the desktop app), "phone", "console", or a channel's id ("telegram"). */
  via?: string;
  /** Since when it waited. */
  since: ISODate;
  endedAt: ISODate;
}

export interface AttentionPastView {
  /** The most recent first. */
  entries: AttentionPast[];
}

// ---------- Search ----------

/** A message found by its words (GET /api/search?q=). */
export interface SearchHit {
  messageId: string;
  conversationId: string;
  role: MessageRole;
  /** Who wrote it (an agent's message), or whose chat it is. */
  agentId?: string;
  taskId?: string;
  /** The words around the match, as plain text; `marks` are the matched ranges in it ([start, end) pairs). */
  snippet: string;
  marks: Array<[number, number]>;
  createdAt: ISODate;
  /** The chat it is in: its kind and title (a task's title, a group's name; an agent's dialog has the agent's name). */
  chat: { kind: Conversation["kind"]; title: string };
  /** Where the hub's UI shows the chat: "/agent/<id>", "/chat/<id>", "/tasks/<id>" or "/projects/<id>/<taskId>". */
  path: string;
}

export interface SearchView {
  hits: SearchHit[];
  /** More than `hits` matched. */
  more: boolean;
}

// ---------- Channels ----------

export interface OutboundMessage {
  kind: "reply" | "notification" | "approval" | "digest";
  text: string;
  /** A reply to a message the user wrote elsewhere (the web UI): their words, so the channel shows the exchange. */
  quote?: string;
  /** Deep link into the web UI or console. */
  link?: string;
  conversationId?: string;
  notificationId?: string;
  approval?: {
    id: string;
    summary: string;
    approveToken: string;
    denyToken: string;
  };
  feedback?: { notificationId: string; tokens: { useful: string; less: string; off: string } };
  /** Deliver without sound (quiet hours). */
  silent?: boolean;
  /** Images and maps of the reply, sent after its text. */
  media?: OutboundMedia[];
  /**
   * The one address in `text` the channel may draw a link preview of (its servers fetch it without a click), as written
   * there. The hub names it only when it carries nothing out (core policy/previews.ts); without it, no preview.
   */
  preview?: string;
}

/**
 * Media for a channel. An image comes as a public URL (the channel may let its service fetch it) or inline as base64
 * `data` (a file from the agent's workspace, at most 10 MB).
 */
export type OutboundMedia =
  | { kind: "image"; url?: string; data?: string; mimeType?: string; name?: string; caption?: string }
  | { kind: "map"; lat: number; lon: number; title?: string }
  /** A file the agent sent (send_files), inline: the channel delivers it as a document. */
  | { kind: "file"; data: string; name: string; mimeType?: string; caption?: string };

// ---------- Machines ----------

export interface MachineInfo {
  /** Node workspace root, independent of its allowed project folders. */
  workspacesRoot?: string;
  os: string;
  hostname: string;
  arch: string;
  clis: Array<{ brainId: string } & ProbeResult>;
  allowedDirs: string[];
  /** Repositories outside allowedDirs the person allowed for the hub's projects (git only); older daemons don't say. */
  projectRepos?: string[];
  nodeVersion: string;
  /** Piomio's version of the machine's daemon (piomio-node.mjs); older daemons don't say. */
  version?: string;
  /** It runs from the single-file download, not inside the desktop app, and can replace itself (`node.update`). */
  selfUpdate?: boolean;
  /** Its graphics cards, by name (older daemons don't say). */
  gpus?: string[];
  /** Commands may run there (its policy's exec.enabled); the person turns them on from the chat (node.policy). */
  commands?: boolean;
  /** Its exec.run gives a command variables of the hub's (vault_exec: secrets from the vault); older daemons drop them. */
  secretEnv?: boolean;
  /** It runs inside the Piomio desktop app, which installs its update when the hub asks (node.appUpdate). */
  desktopApp?: boolean;
  /** Its desktop app lets agents work in its apps (computer use; a Mac). */
  computerUse?: ComputerUse;
}

/**
 * What adding a folder as a project would do (Projects.check), shown before anything changes: a repository as it is,
 * a plain folder made one (`git init` and a first commit of `preview`), or why not. `needsAllow`: the folder is outside
 * what that paired computer lets Piomio use, and only the person's yes adds it there. `project`: it is (inside) one
 * already.
 */
export type FolderCheck = {
  machine: string;
  path: string;
  name: string;
  project?: { id: string; name: string };
  needsAllow?: { computer: string; allowed: string[] };
} & (
  | { kind: "repo"; root: string; baseBranch: string }
  | { kind: "init"; preview: { files: number; bytes: number; capped: boolean } }
  /** A folder holding several repositories (the folder itself may be one of them, as "."): one project of all. */
  | { kind: "repos"; repos: Array<{ path: string; baseBranch: string; remote: boolean }>; loose: string[] }
  | { kind: "refused"; reason: string }
);

/**
 * A project (core/src/projects/): a git repository on one computer that agents work on in parallel, each task on its
 * own branch in its own worktree.
 */
export interface Project {
  id: string;
  name: string;
  /** The computer the repository is on: a concrete id (the hub's own as `here`, or a machine id). */
  machine: string;
  /** The repository's root on that computer. */
  path: string;
  /** What tasks branch from (and merge into): the remote's default branch, else the branch checked out. */
  baseBranch: string;
  remote: boolean;
  /** Commands run once in a new worktree (`npm ci`), sandboxed, only after the person approved this exact list. */
  setup: string[];
  /** sha256 of the setup list the person approved. */
  setupApproved?: string;
  /** Named commands (`dev`, `test`) the person can run in a task's worktree. */
  run: Record<string, string>;
  /** What every task of the project is told (conventions, how to check work). */
  instructions?: string;
  /** What the project is, in a few lines (the Info panel, and every task's prompt). */
  description?: string;
  /** Version, repository, stack, links and notes: detected from the repository, or set by the person. */
  meta?: import("./workflows.ts").ProjectMeta;
  /**
   * The repositories in the project's folder, in merge order (one is merged before those after it). Absent: the folder
   * is one repository (path, baseBranch, remote above), as before. Read them through `reposOf`.
   */
  repos?: import("./workflows.ts").ProjectRepo[];
  /** Its workflows (pipelines its tasks go through); none: the built-in Quick. */
  workflows?: import("./workflows.ts").Workflow[];
  /** The agent that splits the project's goals into tasks. */
  lead?: string;
  /**
   * The agents with access: they see the project, its tasks and their stages, start tasks and change its workflows
   * (a new project: the default agent and the one that created it). Left out (older projects): anyone on the team.
   */
  agents?: string[];
  /** How many of its tasks run at once. */
  maxParallel: number;
  createdAt: ISODate;
  updatedAt: ISODate;
  /** In the archive since then: out of the list, no new tasks; Restore brings it back. */
  archivedAt?: ISODate;
}

/** A project's open task as the side column lists it, with the brain it thinks with ("claude-code", "codex", "kimi"…). */
export interface ProjectSession {
  id: string;
  projectId: string;
  title: string;
  status: TaskStatus;
  brain?: string;
  /** Its current workflow stage and how that stage stands (red: a node failed and it waits for the person). */
  stage?: { title: string; status: import("./workflows.ts").JobStatus };
}

export interface Machine {
  id: string;
  name: string;
  publicKey: string;
  /** Authenticated as another executor on the hub computer; never supplied by node.hello. */
  sameHost?: boolean;
  status: "online" | "offline";
  info?: MachineInfo;
  lastSeenAt?: ISODate;
  createdAt: ISODate;
}

/**
 * One of the team's standing rules for where work goes and how it thinks, said once to any agent ("renders go to
 * LEGOSTIN-PC", "the Piomio project: on the MacBook, Opus, high effort"). `when` is the person's words for the kind of
 * work. Every dialog follows it when it starts tasks, and the hub applies it to every task before it starts: a quick
 * model reads the rules and the task and says which fit (core/src/work-rules.ts).
 */
export interface WorkRule {
  id: string;
  when: string;
  /** The computer such work runs on (machine id, or "local"). */
  machine?: string;
  /** The agent who does it. */
  agent?: string;
  /** The brain it thinks with ("codex", "claude-code", or an exact ref). */
  brain?: string;
  /** The exact model of that brain ("opus"); a rule with a model names its brain. */
  model?: string;
  /** How long it thinks (an effort of EFFORT_SCALE; the brain takes the nearest it has). */
  effort?: string;
  createdAt: ISODate;
}

/** A work rule as the settings show it: with the names, for people, of what it names. */
export interface WorkRuleView extends WorkRule {
  machineName?: string;
  agentName?: string;
  brainLabel?: string;
  modelName?: string;
}

/**
 * A computer an agent may be bound to (AgentDef.machines): the hub's own (`id` its replica id in a cluster, else
 * "local"), a paired machine, or another replica of the hub, by its replica id whoever leads. Such a replica's
 * computer thinks through the machine that serves it while another one leads (its alias); with none it is `standby`:
 * nothing runs there now.
 */
export interface Computer {
  /** Existing executor ids on this computer (machines that serve it); refs keep using them. */
  aliases?: string[];
  id: string;
  name: string;
  online: boolean;
  standby?: boolean;
}

/**
 * What a brain is doing in a turn right now: thinking (nothing streamed yet, or between tool calls), writing the
 * answer, running a command, reading or editing files, on the web, calling another tool, or waiting for the user to
 * approve a call.
 */
/**
 * What a turn does now. "approval": it waits for the person's permission; "offline": its brains (or its computers) are
 * not connected for now (the hub switching machines, a computer asleep, a plugin restarting), and it goes on once they are.
 */
export type WorkStep = "thinking" | "writing" | "command" | "reading" | "editing" | "web" | "tool" | "approval" | "offline";

/** One turn in progress on a machine. */
export interface MachineWork {
  agentId: string;
  conversationId: string;
  /** The task the turn works on. */
  taskId?: string;
  /** What the turn is about when the agent's name does not say it: the task's goal or the group chat's title. */
  title?: string;
  brainId: string;
  step: WorkStep;
  /** What the step is about: a file's name, a search or a site, a command's first words, or the tool's name. */
  detail?: string;
  startedAt: ISODate;
}

/**
 * An update that waits for the agents' running turns before it restarts Piomio (a restart would cut them off): how
 * many run now, and when (ms since the epoch) it goes on anyway.
 */
export interface UpdateWait {
  turns: number;
  until: number;
}

/** A computer agents run on and what they do there now (GET /api/machines/activity, "machines.activity"). */
export interface MachineActivity {
  /** "local" for the hub's own computer. */
  id: string;
  name: string;
  online: boolean;
  work: MachineWork[];
  /**
   * The version an "Update" on this machine would bring: a newer release for a server's hub, the hub's for a node or a
   * hub replica behind it (a row of its own, or the row of the machine of its name).
   */
  update?: string;
  /** That update is under way. */
  updating?: boolean;
  /** It waits for the agents' running turns there first (POST /api/machines/<id>/update { now: true } stops the wait). */
  waiting?: UpdateWait;
  /** Kept from sleeping (the cup): until `until` (ms since the epoch), or until turned off when it has none. */
  awake?: { until?: number };
  /** The cup can be offered: the hub's computer on a known system, or a machine online. */
  canAwake?: boolean;
}

// ---------- Machines: brain setup, keys and spend (docs/superpowers/specs/2026-10-30-cluster-design.md) ----------

/** The CLI brains a machine (piomio-node) runs. */
export type MachineBrainId = "claude-code" | "codex";

/** A model a machine's brain may use; price in dollars per million tokens. */
export interface MachineModel {
  id: string;
  /** KEY_PROVIDERS id the model is served by (key mode); unset: the brain's own (subscription). */
  provider?: string;
  price?: { input: number; output: number };
}

/** How one CLI brain on a machine signs in and what it may use. */
export interface MachineBrainSetup {
  /** subscription: the CLI's own sign-in on that machine; key: provider keys from the hub's vault, through the machine's gateway. */
  auth: "subscription" | "key";
  /** Key mode: KEY_PROVIDERS ids whose keys the machine may use. */
  providers?: string[];
  /** The models it may use; none listed: any (subscription), none (key). */
  models?: MachineModel[];
}

/** What the person set for a machine in the hub (machine_settings). */
export interface MachineSettings {
  brains: Partial<Record<MachineBrainId, MachineBrainSetup>>;
  /** How much the machine's key-mode brains may spend per period, in dollars. */
  limit?: { usd: number; period: "day" | "month" };
}

/** What the hub sends a node (node.setup): its settings with the keys resolved, and the spend so far. */
export interface NodeSetup {
  brains: Partial<Record<MachineBrainId, { auth: "subscription" | "key"; models: MachineModel[]; providers?: Array<{ id: string; key: string }> }>>;
  limit?: { usd: number; period: "day" | "month"; spent: number; resetsAt: ISODate };
  /** The hub's vault is locked: key-mode brains wait for it. */
  sealed?: boolean;
  /** Every replica of the hub, for /node/ws and /mcp (the daemon keeps a connection to each). */
  hubs?: string[];
  /** Which replica each of `hubs` reaches (its id, as the hub's challenge names it): the daemon skips its own hub's. */
  hubIds?: Record<string, string>;
  /** The daemon shares its workspaces folder with this hub (files.* both ways). */
  files?: boolean;
  /** What the hub calls itself in file conflicts. */
  filesName?: string;
}

/** One model call a machine's gateway made (node.usage). */
export interface MachineUsage {
  brainId: MachineBrainId;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  usd: number;
  at: ISODate;
}

/** A machine's setup and what it spent this period (GET /api/machines/:id/setup, machine_setup_get). */
export interface MachineSetupView {
  machineId: string;
  settings: MachineSettings;
  spent: { usd: number; period: "day" | "month"; since: ISODate };
  /** Providers with a key in the vault. */
  keys: string[];
}

// ---------- Spend per conversation and task (docs/superpowers/specs/2026-11-23-thread-spend-design.md) ----------

/** The span a spend report covers: since midnight in the hub's time zone, or the last 7 or 30 days. */
export type SpendPeriod = "today" | "7d" | "30d";
export const SPEND_PERIODS: readonly SpendPeriod[] = ["today", "7d", "30d"];

/**
 * Turns and what they spent. Dollars are an API-price equivalent: what the same tokens would cost on the provider's
 * API (a subscription bills differently). `estimatedUsd` is the part of `usd` the hub priced from its list prices,
 * not the brain; `unpriced` counts turns with no known price (their tokens count, their dollars do not).
 */
export interface SpendTotals {
  usd: number;
  estimatedUsd: number;
  turns: number;
  unpriced: number;
  /** Input read fresh, read from the prompt cache, written to it, and output, in tokens. */
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
}

/** A model and effort a thread thought with, and what that spent. */
export interface SpendModel extends SpendTotals {
  model: string;
  effort?: string;
}

/** One thread: a dialog, a group chat, a task, or the hub's own quick model (auto mode's reviewer, triage). */
export interface SpendThread extends SpendTotals {
  /** The task's id, the conversation's, or "hub:<purpose>". */
  id: string;
  kind: "dialog" | "group" | "task" | "hub";
  title: string;
  agentId: string;
  conversationId?: string;
  taskId?: string;
  /** For "hub": what the quick model was asked for ("quick", "review"). */
  purpose?: string;
  /** Most spent first. */
  models: SpendModel[];
  /** The prompt of its newest session's last model call, in tokens, when its brain says. */
  contextTokens?: number;
  lastAt: ISODate;
}

/** What was spent in a period (GET /api/spend, hub_usage_report). */
export interface SpendReport {
  period: SpendPeriod;
  since: ISODate;
  timezone: string;
  total: SpendTotals;
  /** Most spent first. */
  threads: SpendThread[];
  /** Threads beyond the ones listed. */
  moreThreads: number;
  agents: Array<SpendTotals & { agentId: string }>;
  models: Array<SpendTotals & { model: string }>;
}

// ---------- Cluster: hub replicas ----------

/** A hub replica: a machine that holds the whole hub and may lead (replicas). */
export interface Replica {
  id: string;
  name: string;
  /** Device-app addresses (https, the hub's shared certificate). */
  urls: string[];
  /** Who leads first: the lowest number (the primary), then the next… */
  priority: number;
  createdAt: ISODate;
}

/** A replica as the cluster sees it now (GET /api/cluster). */
export interface ReplicaState extends Replica {
  self: boolean;
  online: boolean;
  role: "leader" | "standby" | "unknown";
  sealed: boolean;
  lastSeenAt?: ISODate;
  /** First in the order: it leads whenever it is up, and phones try it right after the leader (replica_primary). */
  primary?: boolean;
  /** The Piomio it runs (its last hello; unset while it has not answered). */
  version?: string;
  /** From the leader, for a replica behind it: the version its Update brings (POST /api/machines/<its id>/update). */
  update?: string;
  /** That update is under way. */
  updating?: boolean;
}

// ---------- Devices (phones running the Piomio app) ----------

export interface Device {
  id: string;
  name: string;
  /** "ios" for now. */
  platform: string;
  /** Hardware model identifier, e.g. "iPhone18,1". */
  model?: string;
  createdAt: ISODate;
  lastSeenAt?: ISODate;
  /** The phone takes pushes (through the push relay). */
  push?: boolean;
}

/** What the web UI shows to pair a phone: the QR carries the link. */
export interface DevicePairing {
  code: string;
  expiresAt: ISODate;
  /** piomio://pair?v=1&c=…&n=…&fp=…&u=…&u=… */
  link: string;
  qrSvg: string;
  /** The device port's addresses, as the phone tries them. */
  urls: string[];
  /** base64url SHA-256 of the device port's certificate (DER). */
  fingerprint: string;
}

/** An invite for any device (a computer or a phone): POST /api/invites. */
export interface Invite {
  code: string;
  expiresAt: ISODate;
  /** https://<hub>/join/<code>: forwarded to the device or opened there. Absent when only this computer reaches the hub. */
  url?: string;
  /** With `url`: the line that makes a Linux server a computer of the hub (install.sh with the link). */
  serverCommand?: string;
  /** piomio://pair?hub=…&code=…: opens the desktop app on the computer the web UI is open on. */
  appLink?: string;
  /** piomio://pair?v=1&c=…: the phone's link, while phones can reach the hub; `qrSvg` draws it. */
  phoneLink?: string;
  qrSvg?: string;
}

/** A device joined with an invite. */
export interface InviteUsed {
  code: string;
  kind: "machine" | "device";
  name: string;
}

/** The device port: whether phones can reach the hub, and where. */
export interface DeviceNetwork {
  /** False only when PIOMIO_DEVICES=0 closed the port: phones then use the link alone. */
  enabled: boolean;
  listening: boolean;
  port: number;
  urls: string[];
  error?: string;
}

/** Access from anywhere: the hub's own Tailscale node and its Funnel link (remote.ts). */
export type RemoteState = "off" | "starting" | "needs-login" | "needs-funnel" | "running" | "error";

export interface RemoteView {
  /** The node program is in this build. */
  available: boolean;
  enabled: boolean;
  state: RemoteState;
  /** The permanent link: https://piomio.<tailnet>.ts.net */
  url?: string;
  /** The phones' address behind the link (port 8443). */
  deviceUrl?: string;
  /** Tailscale's sign-in page (needs-login). */
  authUrl?: string;
  /** Tailscale's page that allows Funnel in the tailnet (needs-funnel). */
  enableUrl?: string;
  /** The tailnet account the node belongs to. */
  account?: string;
  /** When the node's key expires (ISO); absent when expiry is off. */
  keyExpiry?: string;
  /** "starting": the node is up and the link is being checked until it answers (Tailscale issues its certificate). */
  preparing?: boolean;
  /** Why it is unavailable or failing (in the reader's language). */
  error?: string;
  /** The link as a QR code (SVG), from GET /api/remote while it is up. */
  qrSvg?: string;
}

// ---------- Vault ----------

export type VaultState = "uninitialized" | "sealed" | "unlocked";
export type VaultItemType = "login" | "secret" | "identity" | "note";

export interface VaultScope {
  domains: string[];
  /** Bundle ids of the Mac apps a login may be typed into (computer_fill_secret). Empty: none. */
  apps: string[];
  plugins: string[];
  agents: string[];
  tools: string[];
  mode: "auto" | "ask";
  revealToModel: boolean;
}

export interface VaultItemMeta {
  id: string;
  type: VaultItemType;
  name: string;
  scope: VaultScope;
  /** Non-secret hints shown to the model, e.g. username or url. */
  hints: Record<string, string>;
  createdAt: ISODate;
  updatedAt: ISODate;
}

export interface VaultItem extends VaultItemMeta {
  /** Secret fields: login → {url, username, password, totp?}; secret → {value}; identity → any; note → {text}. */
  fields: Record<string, string>;
}

// ---------- Audit ----------

export interface AuditEntry {
  seq: number;
  ts: ISODate;
  actor: string; // "user", "agent:<id>", "plugin:<id>", "core", "machine:<id>"
  action: string; // "tool.call", "policy.decision", "approval.resolve", "vault.access", ...
  target?: string;
  data?: unknown;
  prevHash: string;
  hash: string;
}

// ---------- Voice: speech to text and the hub's local speech engine (core speech/) ----------

/** Where voice messages are turned into text: a hosted service, the person's own server, or the hub's local engine. */
export type TranscriptionProvider = "auto" | "openai" | "groq" | "custom" | "local" | "off";

/** A voice the local engine can speak with (GET /api/speech). */
export interface VoiceInfo {
  id: string;
  /** The language it speaks: "ru", "en". */
  lang: string;
  gender: "male" | "female";
  /** In the reader's language. */
  name: string;
  /** Download size in bytes. */
  size: number;
  /** The voice data's license, as its model card gives it ("CC0", "CC BY-NC-SA 4.0", "unknown"). */
  license: string;
  installed: boolean;
}

/** What the local speech engine has and does (GET /api/speech, POST /api/speech/install, UiEvent speech.status). */
export interface SpeechStatus {
  /** Explicit cloud selections from the optional Voice providers integration. */
  transcriptionManaged?: boolean;
  cloud?: { tts?: string; stt?: string; fallback: "local" };
  /** The engine itself (sherpa-onnx and the phonemizer, downloaded on first use). */
  runtime: "missing" | "downloading" | "ready" | "failed";
  /** Why the last install failed, in the reader's language. */
  error?: string;
  /** The voice speech is spoken with (settings.voice.voice, else the hub language's default). */
  voice: string;
  /** The speed it speaks at (settings.voice.speed, else 1). */
  speed: number;
  voices: VoiceInfo[];
  stt: {
    provider: TranscriptionProvider;
    /** The local speech-to-text model it hears with (the hub language's, else an installed one); size in bytes. */
    local: { model: string; installed: boolean; size: number };
    /** Every local speech-to-text model, the languages it hears and whether it is installed (install `stt` takes an id). */
    models: Array<{ id: string; langs: string[]; size: number; installed: boolean }>;
  };
  /** The download in progress (item: "runtime", a voice id or a speech-to-text model id). */
  downloading?: { item: string; received: number; total: number };
}

// ---------- Data streams (core streams/) ----------

/** A series is one number over time; items are a set of JSON records by key. */
export type StreamKind = "series" | "items";

/** How far back a chart looks. */
export type StreamPeriod = "1h" | "6h" | "24h" | "7d" | "30d";

/**
 * A data stream: where agents, scripts, triggers and plugins put what changes over time, for dashboards and for
 * triggers on a condition (docs/superpowers/specs/2026-11-29-dashboards-streams-design.md).
 */
export interface Stream {
  /** str_… */
  id: string;
  /** Unique path: "site/api/ms". A first segment equal to a plugin's id is that plugin's. */
  name: string;
  kind: StreamKind;
  /** For the person; the name when nobody set one. */
  title: string;
  /** "ms", "%": shown beside values. */
  unit?: string;
  /** "agent:<id>" | "trigger:<id>" | "plugin:<id>" | "user": who made it. */
  owner: string;
  /** Its title or unit came from outside content: agents get its name and numbers only. */
  external: boolean;
  /** Days a series' points are kept. */
  retentionDays: number;
  createdAt: string;
  updatedAt: string;
  /** A series' newest point. */
  last?: { at: string; value: number };
  /** How many items a set holds. */
  count?: number;
}

/** A point to write: `at` (ISO) is now when left out. */
export interface StreamPoint {
  at?: string;
  value: number;
}

/** A record of a set. Lists read `title` and, when present, `text`, `url`, `at`, `state` ("open" | "done") and `tag` of `data`. */
export interface StreamItem {
  key: string;
  at: string;
  data: Record<string, unknown>;
  /** It was written from outside content. */
  external?: boolean;
}

/** A range of a series: its points when few, else buckets. Times are epoch milliseconds. */
export type StreamRange =
  | { kind: "points"; points: Array<[at: number, value: number]> }
  | { kind: "buckets"; stepMs: number; buckets: Array<[at: number, min: number, avg: number, max: number, n: number]> };

// ---------- Realtime events (hub → web) ----------

export type UiEvent =
  | { type: "message.created"; data: Message }
  | { type: "message.delta"; data: { id: string; conversationId: string; delta: string } }
  | { type: "message.updated"; data: Message }
  | { type: "message.deleted"; data: { id: string; conversationId: string } }
  | { type: "conversation.updated"; data: Conversation }
  | { type: "team.updated"; data: TeamMember }
  | { type: "group.updated"; data: GroupChat }
  /** A group chat was deleted for good, with its conversation. */
  | { type: "group.deleted"; data: { conversationId: string } }
  | { type: "feed.updated"; data: Feed }
  | { type: "feed.deleted"; data: { id: string } }
  | { type: "feed.post"; data: FeedPost }
  | { type: "page.updated"; data: PageView }
  | { type: "review.updated"; data: import("./reviews.ts").Review }
  | { type: "page.deleted"; data: { id: string } }
  | { type: "stream.updated"; data: Stream }
  | { type: "stream.deleted"; data: { id: string } }
  /** New points of a series, gathered (at most one event a second per stream): [at ms, value]. */
  | { type: "stream.points"; data: { id: string; points: Array<[number, number]> } }
  /** A set's items changed: re-read them. */
  | { type: "stream.items"; data: { id: string } }
  | { type: "task.updated"; data: Task }
  /** A task was deleted for good, with its thread (DELETE /api/tasks/:id): lists forget it and its conversation. */
  | { type: "task.deleted"; data: { id: string; conversationId: string; projectId?: string } }
  /** An agent's goals, autonomy or today's goal spend changed: re-read GET /api/agents/:id/goals. `goalId`: the goal that changed. */
  | { type: "goals.updated"; data: { agentId: string; goalId?: string } }
  | { type: "project.updated"; data: Project }
  | { type: "project.removed"; data: { id: string } }
  | { type: "notification.created"; data: Notification }
  | { type: "inbox.changed"; data: { unread: number } }
  | { type: "approval.pending"; data: { count: number } }
  /** What waits for the person changed (an item came, was answered, or went): `count` of them now; the list is GET /api/attention. */
  | { type: "attention.changed"; data: { count: number } }
  /** The hub tells the person's desktops to show a plain banner (an agent's message, a notification), or to take banners down. */
  | { type: "banner.show"; data: DeskBanner }
  | { type: "banner.clear"; data: { ids: string[] } }
  | { type: "brains.updated"; data: Record<string, never> }
  | { type: "plugins.updated"; data: Record<string, never> }
  | { type: "agents.updated"; data: Record<string, never> }
  /** The favorites changed (shared/src/favorites.ts): the whole list, in its order. */
  | { type: "favorites.updated"; data: Favorite[] }
  | { type: "skills.updated"; data: Record<string, never> }
  | { type: "settings.updated"; data: Record<string, unknown> }
  | { type: "connections.updated"; data: { provider: string } }
  | { type: "machine.updated"; data: Machine }
  | { type: "machine.setup"; data: { machineId: string } }
  | { type: "machine.spend"; data: { machineId: string } }
  | { type: "cluster.updated"; data: ReplicaState[] }
  | { type: "replica.synced"; data: { tables: string[] } }
  | { type: "machines.activity"; data: MachineActivity[] }
  | { type: "device.updated"; data: { id: string } }
  | { type: "devices.network"; data: DeviceNetwork }
  | { type: "invite.used"; data: InviteUsed }
  | { type: "remote.updated"; data: RemoteView }
  | { type: "vault.state"; data: { state: VaultState } }
  | { type: "secret.request"; data: SecretRequest }
  | { type: "agent_draft.updated"; data: AgentDraft }
  | { type: "brain.login"; data: BrainLoginState }
  /** The local speech engine changed (installed, a download's progress, settings): `status` and `data` are the same. */
  | { type: "speech.status"; status: SpeechStatus; data: SpeechStatus }
  | { type: "plugin.event"; data: { pluginId: string; channel: string; payload: unknown } };

/**
 * A plain banner on the person's desktop: an agent's message in one of their chats, or a notification the hub decided
 * to deliver now. The hub has already left out what need not show (the chat is being read somewhere, the agent is kept
 * quiet, the news waits for the digest); what waits for an answer is not here: its banner comes from the list of what
 * waits (GET /api/attention). The desktop app that runs the hub reads the same from the hub's own line; an app whose
 * window looks at the hub from another computer takes it from this event.
 */
export interface DeskBanner {
  /** The message's or the notification's id: the banner is taken down by it ("banner.clear"). */
  id: string;
  title: string;
  body: string;
  /** Who wrote it, when the title does not say (a group chat's message, a notification). */
  agent?: string;
  /** Where the hub's UI shows it: "/agent/<id>", "/chat/<id>" or "/tasks/<id>". */
  path: string;
  /** Quiet hours hold: it shows without a sound. */
  silent: boolean;
}

// ---------- Integrations ----------

export type IntegrationStatus = "connected" | "needs-setup" | "off" | "unavailable" | "broken";

/** The outside service an integration goes through (Composio): its badge, and the note about it in the reader's language. */
export interface IntegrationVia {
  name: string;
  about: string;
  link?: string;
}

/** A card of the integrations library (GET /api/integrations) and an entry of the catalog (GET /api/catalog). */
export interface IntegrationView {
  /** The plugin's id, or a core entry's ("remote-access"). */
  id: string;
  name: string;
  summary: string;
  category: string;
  icon: string;
  /** "remote": the core's access from anywhere (RemoteView); "signin": its MCP server's own sign-in (Granola). */
  connect: "google" | "setup" | "signin" | "none" | "remote";
  status: IntegrationStatus;
  /** The connected account (e.g. an email), when there is one. */
  account?: string;
  /** Why it is broken or unavailable (in the reader's language). */
  detail?: string;
  /** Something to ask once it is on, in the person's words (the catalog's "Try"). */
  example?: string;
  /** The service's logo, on the hub (GET /api/integrations/:id/logo, a PNG): drawn instead of the icon. */
  logo?: string;
  /** One of a plugin's entries ("composio:slack"): the plugin it belongs to, which holds its setup and its switch. */
  plugin?: string;
  /** The outside service it goes through (Composio), with the badge's note in the reader's language. */
  via?: IntegrationVia;
  /** False: its sign-in finishes by itself, nothing is pasted back (an entry whose plugin watches for it). */
  signinReturn?: false;
}

/**
 * What a plugin reports about one of its catalog entries (ctx.catalog.update): the entries of its manifest and those
 * it added (which also carry their name and look). Each report replaces the last.
 */
export interface CatalogEntryState {
  /** The entry's own id ("slack"), as in the manifest. */
  id: string;
  name?: string;
  summary?: string;
  category?: string;
  icon?: string;
  example?: string;
  status: "connected" | "needs-setup" | "broken";
  /** "setup": the plugin's own secrets are missing (its setup card); "signin": the entry's Sign in button. */
  connect: "setup" | "signin";
  /** The connected account, when the service says. */
  account?: string;
  /** Why it is broken or what it waits for: plain text or a "%key%" of the plugin's locales. */
  detail?: string;
}

/** A group of the catalog: a situation in life (everyday, travel, money…) and what helps in it. */
export interface CatalogSection {
  id: string;
  /** In the reader's language. */
  title: string;
  items: IntegrationView[];
}

/**
 * Everything the person can turn on (GET /api/catalog): integrations, widgets and abilities, by situation.
 * With `?all=1` (the Plugins panel) every plugin is in it, those without a catalog card too.
 */
export interface CatalogView {
  /** Ids of the popular entries, most popular first: the ones the person uses most, then the hub's own picks. */
  popular: string[];
  sections: CatalogSection[];
}

/** A connected account of a provider (Google), as the hub keeps it. */
export interface ConnectionAccount {
  provider: "google";
  account: string;
  scopes: string[];
  connectedAt: ISODate;
  /** The provider refused the refresh token: the user must connect again. */
  broken?: boolean;
}
