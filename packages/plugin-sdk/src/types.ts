// Plugin-side API. Plugins should only `import type` from here: the runner provides
// the implementation, so plugins installed outside the monorepo need no runtime deps.

import type {
  BrainEvent,
  BrainLoginUpdate,
  BrainSessionOptions,
  BrainTurn,
  CatalogEntryState,
  CoreMethod,
  Locale,
  NotifyLevel,
  OutboundMessage,
  Params,
  ProbeResult,
  BrainConnection,
  ToolCallContext,
  ToolResult,
  ToolSpec,
} from "@piomio/shared";

export type ToolHandler = (input: any, ctx: ToolCallContext) => Promise<ToolResult | string> | ToolResult | string;

export interface ToolRegistration extends ToolSpec {
  /** Short name; the core exposes it as `<toolPrefix>_<name>`. */
  name: string;
  handler: ToolHandler;
}

export interface BrainSessionImpl {
  send(turn: BrainTurn): AsyncIterable<BrainEvent>;
  /**
   * More input for the turn in progress (the user wrote again, a task asked or answered): the brain takes it at its
   * next step and its reply goes on in the same send(). False when no turn can take it; the hub then sends it as the
   * next turn.
   */
  steer?(turn: BrainTurn): Promise<boolean> | boolean;
  /** Get ready for a turn soon (the person opened the chat or is typing): start what a turn would wait for. */
  warm?(): Promise<void> | void;
  interrupt(): Promise<void> | void;
  close(): Promise<void> | void;
}

/** A running sign-in (see BrainProviderImpl.login). */
export interface BrainLoginImpl {
  /** The code the user pasted from the sign-in page (browser flows that report needsCode). */
  submitCode?(code: string): Promise<void> | void;
  cancel(): void;
  /** Resolves with the final update (succeeded, failed, cancelled or expired). */
  done: Promise<BrainLoginUpdate>;
}

export interface BrainProviderImpl {
  id: string;
  label: string;
  /** Named variants listed as separate brains (`<id>:<variant>`), e.g. API providers. */
  variants?: string[];
  probe(variant?: string): Promise<ProbeResult>;
  createSession(opts: BrainSessionOptions): Promise<BrainSessionImpl>;
  /**
   * What the person connected in this CLI itself (shared BrainConnection), for the hub to offer with a switch. It may
   * start the CLI and its servers, so the hub asks only when someone looks; `env` carries the egress proxy. Only CLI
   * brains with connections of their own have it.
   */
  connections?(opts: { env?: Record<string, string> }): Promise<BrainConnection[]>;
  /**
   * Sign the CLI in without a terminal: start its device or browser login and report the page and code the user
   * needs through `onUpdate`. `env` carries the egress proxy the login may use. Only brains that can do it have it.
   */
  login?(opts: { env: Record<string, string>; onUpdate: (u: BrainLoginUpdate) => void }): BrainLoginImpl | Promise<BrainLoginImpl>;
}

export interface ChannelImpl {
  id: string;
  label: string;
  send(message: OutboundMessage): Promise<{ externalId?: string } | void>;
  status?(): Promise<{ connected: boolean; detail?: string }>;
}

export type HookName = "session.start" | "turn.context" | "tool.before" | "tool.after" | "message.in" | "notify.before" | "digest.compose";

export interface HookPayloads {
  /**
   * A session's system prompt is being written: `appendSystemPrompt` becomes a part of it. Not every time its brain
   * starts: a session that goes on keeps the prompt it has (the hub restarted, its brain's process was closed), and
   * the hook does not run then.
   */
  "session.start": { sessionId: string; agentId: string; conversationId: string; taskId?: string; background: boolean };
  /**
   * A turn is about to reach the brain. `text` is the turn's input (the user's words when `fromUser`, otherwise a
   * system note); the returned `context` goes before it, for this turn only (e.g. the memories that matter now).
   */
  "turn.context": { sessionId: string; agentId: string; conversationId: string; taskId?: string; background: boolean; text: string; fromUser: boolean };
  "tool.before": { tool: string; input: unknown; context: ToolCallContext };
  "tool.after": { tool: string; input: unknown; result: ToolResult; context: ToolCallContext };
  "message.in": { conversationId: string; text: string; channel?: string };
  "notify.before": { level: NotifyLevel; title: string; body: string; agentId?: string; triggerId?: string };
  /** A digest is going out: `date` (YYYY-MM-DD) and `time` (HH:MM) are local in `timezone`. */
  "digest.compose": { date: string; time: string; timezone: string };
}

export interface HookResults {
  "session.start": { appendSystemPrompt?: string } | void;
  "turn.context": { context?: string } | void;
  "tool.before": { block?: string; input?: unknown } | void;
  "tool.after": { result?: ToolResult } | void;
  "message.in": { block?: string; text?: string } | void;
  "notify.before": { block?: string; level?: NotifyLevel } | void;
  /** A section of the digest (in the hub language), or nothing. */
  "digest.compose": { title: string; body: string } | void;
}

export type EventName =
  | "message.created"
  | "message.updated"
  | "task.updated"
  | "notification.created"
  | "notification.feedback"
  | "approval.created"
  | "approval.resolved"
  | "conversation.updated"
  /** `{ agentId }`: the person deleted an agent for good; drop what the plugin keeps for it. */
  | "agent.removed"
  | "vault.state"
  /** A plugin was turned on or off, installed or removed, or its settings changed (ask core "plugins.enabled" what holds now). */
  | "plugins.updated"
  /** `{ ids }`: vault items just stored, changed or removed (chat, security console…), e.g. the token this plugin waits for. */
  | "vault.updated";

export interface PluginHttpRequest {
  method: string;
  /** Path after /api/plugins/<id>/http (or /hooks/<id> for public requests), starting with "/". */
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: unknown;
  /** Public webhooks only: the body exactly as it arrived (UTF-8 text), for checking a signature. */
  rawBody?: string;
  /** True for unauthenticated public webhooks (/hooks/<pluginId>/...). Validate secrets yourself. */
  public: boolean;
  /** Language of whoever made the request (the UI's choice); the hub language for public webhooks. */
  locale: Locale;
}

export interface PluginHttpResponse {
  status?: number;
  headers?: Record<string, string>;
  body?: unknown;
}

export interface PluginLogger {
  debug(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

export interface SignalSubscription {
  id: string;
  config: Record<string, unknown>;
}
export interface SignalEmitOptions {
  key?: string;
  subject?: string;
}
export interface SignalProvider {
  /**
   * `fail(error)`: the subscription stopped working after it was taken (the account it read was signed out). Its
   * handle is stopped, nothing more is sent by it, and the hub tries it again later, as when `subscribe` throws.
   */
  subscribe(
    sub: SignalSubscription,
    emit: (data: unknown, o?: SignalEmitOptions) => void,
    fail: (error: string) => void,
  ): { stop(): void } | Promise<{ stop(): void }>;
}

export interface PluginContext {
  pluginId: string;
  pluginDir: string;
  /** Private writable directory for this plugin. */
  dataDir: string;
  /** Base URL of the hub, reachable from this process (e.g. http://127.0.0.1:8080). */
  hubUrl: string;
  /** Absolute path of the hub's repository root (for locating shared binaries like the MCP bridge). */
  appRoot: string;
  settings: Record<string, any>;
  onSettingsChange(cb: (settings: Record<string, any>) => void): void;
  /**
   * Translations from the plugin's .piomio-plugin/locales/<locale>.json. Use them for text people read
   * (channel messages, notifications, approval summaries); text for the model stays in English.
   */
  i18n: {
    /** The hub language (Settings → language). */
    locale(): Locale;
    /** Translate a key into `locale` (default: the hub language); falls back to English, then to the key. */
    t(key: string, params?: Params, locale?: Locale): string;
    onChange(cb: (locale: Locale) => void): void;
  };
  log: PluginLogger;
  tools: {
    register(tool: ToolRegistration): void;
    /** Take back one of this plugin's tools (an app signed out); registering it again brings it back. */
    unregister(name: string): void;
  };
  /**
   * The plugin's catalog entries (manifest `integration.entries`, plus any it adds): their state, and their sign-in.
   * Report every entry each time something changes; added entries carry their name and look, and the plugin keeps
   * them itself (storage) to report again when it starts.
   */
  catalog: {
    update(entries: CatalogEntryState[]): void;
    /** The person pressed an entry's Sign in: the address to open in their browser. Report the entry once it works. */
    onSignIn(handler: (entryId: string) => Promise<{ url: string }> | { url: string }): void;
    /** The person signed an entry out. */
    onSignOut(handler: (entryId: string) => Promise<void> | void): void;
  };
  brains: { register(provider: BrainProviderImpl): void };
  channels: { register(channel: ChannelImpl): void };
  events: { on(name: EventName, cb: (payload: any) => void): void };
  hooks: { on<H extends HookName>(hook: H, handler: (payload: HookPayloads[H]) => Promise<HookResults[H]> | HookResults[H]): void };
  http: { handle(handler: (req: PluginHttpRequest) => Promise<PluginHttpResponse> | PluginHttpResponse): void };
  widgets: {
    /**
     * Show a card in the reply the agent is writing, from inside a tool handler (`call` is the handler's context).
     * The plugin's UI module draws it: ui.widgets.add(kind, Component) gets `data`. The kind must be listed in
     * contributes.widgets; `data` is plain JSON (at most 64 KB) and stays in the conversation as it was shown.
     * The model only reads the tool's text, so say there that a card is shown.
     */
    show(call: ToolCallContext, kind: string, data: unknown): void;
  };
  /** The signals declared in the manifest (contributes.signals); hub triggers can start on them. */
  signals: {
    /** A broadcast signal of a declared type. */
    emit(type: string, data: unknown, o?: SignalEmitOptions): void;
    /** The provider of a declared subscribe-mode type. */
    provide(type: string, p: SignalProvider): void;
  };
  ui: {
    /** Push an event to all web clients: they receive {type:"plugin.event", data:{pluginId, channel, payload}}. */
    emit(channel: string, payload: unknown): void;
    /** Messages sent by this plugin's UI over the hub websocket. */
    onMessage(cb: (payload: any) => void): void;
  };
  vault: {
    /**
     * Fields of a vault item. Only items allowed by permissions.vault and the item's scope.
     * `domain`: the site a login is typed into; `app`: the bundle id of the Mac app it is typed into. The vault checks
     * either against the item (an item that names no app is typed into none).
     * Hub errors (here and in core calls) are English in `message`; `data.text` has the same error in the
     * hub language for showing to people, and `data.key` / `data.params` identify it.
     * An item that does not exist ("vault.notFound") is remembered: asking again gives the same error without a trip to
     * the hub until the vault changes ("vault.updated", "vault.state"), so a plugin may simply ask when it needs the item.
     */
    get(ref: string, opts?: { domain?: string; app?: string; reason?: string }): Promise<Record<string, string>>;
    /**
     * Store a secret the plugin made itself (the session key of an account it signed in to): it never goes into
     * storage or settings. Only an item listed in permissions.vault by its exact id, and only the plugin's own: a new
     * item can be read by this plugin alone, and an item anything else may read is refused. `fields` are a few named
     * strings (64 KB in all); `name` is what the person sees in the vault's list. Fails while the vault is locked.
     */
    put(ref: string, fields: Record<string, string>, opts?: { name?: string }): Promise<void>;
    /** Remove a secret the plugin stored with `put` (the account was signed out); nothing happens when it is not there. */
    remove(ref: string): Promise<void>;
  };
  storage: {
    get<T = unknown>(key: string): Promise<T | undefined>;
    set(key: string, value: unknown): Promise<void>;
    delete(key: string): Promise<void>;
    list(prefix?: string): Promise<Array<{ key: string; value: unknown }>>;
  };
  core: { call<T = any>(method: CoreMethod, params?: unknown): Promise<T> };
}

export interface PluginModule {
  activate(ctx: PluginContext): Promise<void> | void;
  deactivate?(): Promise<void> | void;
}

/** Identity helper for type inference. Optional: plugins may export a plain object. */
export function definePlugin(mod: PluginModule): PluginModule {
  return mod;
}
