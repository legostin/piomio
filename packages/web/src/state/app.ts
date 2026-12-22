// Global client state: auth/bootstrap, realtime connection, the team (agents and their dialogs), group chats,
// conversations, messages, tasks.

import { useEffect, useSyncExternalStore } from "react";
import type { AgentDef, Catalog, Conversation, GroupChat, Locale, MachineActivity, Message, Task, TeamMember, UiEvent, VaultState } from "@piomio/shared";
import { api, ApiError, onUnauthorized, request, setCsrf } from "../lib/api";
import { createStore, Emitter, type Store } from "../lib/store";
import { onProjectEvent } from "./projects";
import { onReviewEvent } from "./reviews";
import { HubSocket, type ConnectionState } from "../lib/socket";
import { applyDelta, askSince, joinLatest, mergeChanges, newestChange, prependOlder, removeMessage, upsertMessage } from "../lib/messages";
import { desktopReauth, desktopTicketFrom } from "../lib/desktop";
import { mobileMode } from "../lib/mobile";
import { toastWorthy } from "../lib/notifications";
import { withoutTask } from "../lib/task-list";
import { changedOlderTask } from "./older-tasks";
import { listed } from "../lib/task-path";
import { atThePage, PRESENCE_CHECK_MS, presenceDue } from "../lib/presence";
import { native } from "../lib/native";
import { cacheDelete, cacheGet, cachePut, clearCache } from "../lib/cache";
import { adoptHubLocale, t } from "../i18n";
import { toast } from "./toast";
import { forgetDrafts } from "./drafts";
import { clearFeeds, feeds, onFeedEvent, refreshFeeds } from "./feeds";
import { clearStreams } from "./streams";
import { clearPages, onPageEvent } from "./pages";
import { clearFavorites, favorites, refreshFavorites } from "./favorites";
import { touchLibrary } from "./library";
import { clearAttention, hubCount, refreshAttention, waiting } from "./attention";
import { chatsShown } from "./chat-on-screen";

export interface UiPluginEntry {
  id: string;
  /** Already in the interface language. */
  name: string;
  url: string;
  /** The plugin's own messages: English plus the interface language (for ui.i18n.t). */
  messages?: Catalog;
}

export interface ChannelEntry {
  id: string;
  label: string;
  pluginId: string;
}

export interface Bootstrap {
  csrf: string;
  version: string;
  /** The serving hub computer; absent on older hubs. */
  hubName?: string;
  publicUrl: string;
  consoleUrl: string;
  /** The default agent's dialog (what "/" opens). */
  mainConversationId: string;
  defaultAgent: string;
  timezone: string;
  /** Hub language (Settings → language). */
  language: Locale;
  locales: Locale[];
  vaultState: VaultState;
  /** Model access through API keys is on (PIOMIO_API_KEYS=1); missing on an older hub, which offered keys. */
  apiKeys?: boolean;
  /** A new hub: only the setup card until a brain works, then the assistant opens the intro (FirstRun.tsx). */
  firstRun?: boolean;
  pendingApprovals: number;
  /** Reports, digests, alerts and questions not read yet (the Inbox's badge); missing on an older hub. */
  inboxUnread?: number;
  /** How many things wait for the person (state/attention.ts has the list); missing on an older hub. */
  attention?: number;
  uiPlugins: UiPluginEntry[];
  /** Built-in plugins that ship off and wait to be offered (Pio); missing on an older hub. */
  waitingPlugins?: Array<{ id: string; name: string }>;
  channels: ChannelEntry[];
}

export interface AuthState {
  hasPassword: boolean;
  authenticated: boolean;
  passkeys: number;
  version: string;
  /** Hub language: the interface language for browsers without their own choice. */
  language?: Locale;
  locales?: Locale[];
}

/** `reauth`: the phone app's page lost its session and waits for the app to sign it in again (and reload it). */
export type Phase =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "setup" | "login"; auth: AuthState }
  | { kind: "ready" }
  | { kind: "reauth" };

export interface ConvMessages {
  messages: Message[];
  loaded: boolean;
  loading: boolean;
  loadingOlder: boolean;
  hasMore: boolean;
  error?: string;
  /** The connection dropped while it was off screen: the hub is asked again when it opens. */
  stale?: boolean;
  /**
   * The newest change the hub has sent in a fetch (Message.updatedAt): the next time only what changed after it is
   * asked for (kept on the device with the messages).
   */
  synced?: string;
}

const PAGE = 60;
/** At most this many changes since the mark; more, and the latest page comes instead. */
const CHANGES = 200;
const EMPTY_CONV: ConvMessages = { messages: [], loaded: false, loading: false, loadingOlder: false, hasMore: false };

export const phase = createStore<Phase>({ kind: "loading" });
export const session = createStore<Bootstrap | null>(null);
export const connection = createStore<ConnectionState>("connecting");
export const conversations = createStore<Conversation[]>([]);
export const tasks = createStore<Task[] | null>(null);
export const agents = createStore<AgentDef[] | null>(null);
/** Each agent's dialog and what happens there (`/api/team`, kept current by "team.updated"). */
export const team = createStore<TeamMember[] | null>(null);
/** Group chats and what happens there, the archived ones too (`/api/groups?all=1`, kept current by "group.updated"). */
export const groups = createStore<GroupChat[] | null>(null);
/** The hub's computer and the paired machines with what runs there (`/api/machines/activity`, "machines.activity"). */
export const machineActivity = createStore<MachineActivity[] | null>(null);
export const messages = createStore<Record<string, ConvMessages>>({});

/** Every realtime event from the hub. */
export const hubEvents = new Emitter<UiEvent>();
/** Fired after the socket reconnects (pages refetch their data). */
export const reconnected = new Emitter<void>();

export function useSelector<T, S>(store: Store<T>, select: (s: T) => S): S {
  return useSyncExternalStore(
    store.subscribe,
    () => select(store.get()),
    () => select(store.get()),
  );
}

export function useConversationMessages(id: string | undefined): ConvMessages {
  return useSelector(messages, (s) => (id ? (s[id] ?? EMPTY_CONV) : EMPTY_CONV));
}

// ---------- auth & bootstrap ----------

let socket: HubSocket | undefined;

/** The desktop app's one-time sign-in ticket: read once when the page loads, then dropped from the address bar. */
let desktopTicket = (() => {
  const ticket = desktopTicketFrom(window.location.hash);
  if (ticket) history.replaceState(null, "", window.location.pathname + window.location.search);
  return ticket;
})();

export async function init(): Promise<void> {
  phase.set({ kind: "loading" });
  if (mobileMode) return initMobile();
  const ticket = desktopTicket;
  desktopTicket = undefined;
  // A used or expired ticket just leaves the usual sign-in form.
  if (ticket) await request("POST", "/api/auth/desktop", { ticket }).catch(() => undefined);
  // The device's copy shows at once, whatever the way to the hub is like (signing out leaves none behind). The hub's
  // session follows; a 401 there goes to the sign-in screen.
  if (await fromCache()) return void bootstrapInBackground();
  try {
    const auth = await request<AuthState>("GET", "/api/auth/state");
    adoptHubLocale(auth.language);
    if (!auth.hasPassword) return phase.set({ kind: "setup", auth });
    if (!auth.authenticated) {
      // The desktop app's own window whose session ran out (30 days): the app signs it in again; the form is the fallback.
      desktopReauth();
      return phase.set({ kind: "login", auth });
    }
    adoptHubLocale((await bootstrap()).language);
    phase.set({ kind: "ready" });
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return void showLogin();
    phase.set({ kind: "error", message: e instanceof Error ? e.message : String(e) });
  }
}

/**
 * The phone app's chat page (/m/*): the device port has no /api/auth/state, the page's cookie session comes from
 * the app, and /api/bootstrap there returns its CSRF token. The interface follows the phone's language
 * (navigator.language), like the app around it, rather than the hub language.
 */
async function initMobile(): Promise<void> {
  // Inside the app, the device's copy shows at once: the app signed the page in.
  if (native && (await fromCache())) return void bootstrapInBackground();
  try {
    await bootstrap();
    phase.set({ kind: "ready" });
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return signInAgain();
    phase.set({ kind: "error", message: e instanceof Error ? e.message : String(e) });
  }
}

/** The session is gone: inside the app, the app signs the page in again; elsewhere, the usual sign-in screen. */
async function signInAgain(): Promise<void> {
  if (!(mobileMode && native)) return showLogin();
  if (phase.get().kind === "reauth") return;
  stopSocket();
  session.set(null);
  phase.set({ kind: "reauth" });
  native.reauth();
}

async function showLogin(): Promise<void> {
  stopSocket();
  session.set(null);
  // The desktop app's own window never needs the password: the app signs it in again (the form shows if it cannot).
  desktopReauth();
  try {
    const auth = await request<AuthState>("GET", "/api/auth/state");
    phase.set({ kind: auth.hasPassword ? "login" : "setup", auth });
  } catch {
    phase.set({ kind: "login", auth: { hasPassword: true, authenticated: false, passkeys: 0, version: "" } });
  }
}

onUnauthorized(() => {
  if (phase.get().kind !== "ready") return;
  if (mobileMode && native) return void signInAgain();
  toast(t("app.sessionExpired"), "info");
  void showLogin();
});

export async function bootstrap(): Promise<Bootstrap> {
  const b = await request<Bootstrap>("GET", "/api/bootstrap");
  setCsrf(b.csrf);
  session.set(b);
  hubCount(b.attention);
  keepOnDevice();
  startSocket();
  void refreshAttention();
  void refreshConversations();
  void refreshTeam();
  void refreshGroups();
  // Agents shown from the device's copy: the hub's list replaces them.
  if (agents.get()) void refreshAgents().catch(() => {});
  return b;
}

// ---------- this device's copy (lib/cache.ts) ----------

/** The lists the page keeps on this device, by cache key. */
const KEPT_LISTS = { team, groups, conversations, agents } as const;
/** Dialogs whose latest messages stay on the device, the last opened first (KEPT_DIALOGS at most). */
const DIALOGS_KEY = "messages:index";
const KEPT_DIALOGS = 40;
let keeping = false;
let keptDialogs: string[] = [];
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** `value()` goes into the cache a moment from now (changes in a row are written once). */
function saveSoon(key: string, value: () => unknown, ms = 800): void {
  if (!keeping || saveTimers.has(key)) return;
  saveTimers.set(
    key,
    setTimeout(() => {
      saveTimers.delete(key);
      if (keeping) void cachePut(key, value());
    }, ms),
  );
}

function keepDialog(id: string): void {
  const rest = keptDialogs.filter((x) => x !== id);
  keptDialogs = [id, ...rest].slice(0, KEPT_DIALOGS);
  for (const gone of rest.slice(KEPT_DIALOGS - 1)) void cacheDelete(`messages:${gone}`);
  saveSoon(DIALOGS_KEY, () => keptDialogs);
}

for (const [key, store] of Object.entries(KEPT_LISTS) as Array<[string, Store<unknown>]>)
  store.subscribe(() => {
    if (store.get()) saveSoon(key, () => store.get());
  });
// The session without its CSRF token: a page shown from the copy gets a fresh one from the hub before it writes.
session.subscribe(() => {
  if (session.get()) saveSoon("bootstrap", () => ({ ...session.get(), csrf: "" }));
});
let lastMessages = messages.get();
messages.subscribe(() => {
  const all = messages.get();
  for (const id of Object.keys(all)) {
    const c = all[id];
    if (c === lastMessages[id] || !c.loaded || c.error || !c.messages.length) continue;
    if (!saveTimers.has(`messages:${id}`)) keepDialog(id);
    saveSoon(`messages:${id}`, () => {
      const now = messages.get()[id];
      return now && ({ messages: now.messages.slice(-PAGE), synced: now.synced } satisfies KeptDialog);
    });
  }
  lastMessages = all;
});

/** From now on what the hub sends is kept on this device too (the page is signed in). */
function keepOnDevice(): void {
  if (keeping) return;
  keeping = true;
  void cacheGet<string[]>(DIALOGS_KEY).then((ids) => {
    if (Array.isArray(ids)) keptDialogs = [...keptDialogs, ...ids.filter((x) => !keptDialogs.includes(x))].slice(0, KEPT_DIALOGS);
  });
  // What came before keeping started.
  for (const [key, store] of Object.entries(KEPT_LISTS) as Array<[string, Store<unknown>]>) if (store.get()) saveSoon(key, () => store.get());
  if (session.get()) saveSoon("bootstrap", () => ({ ...session.get(), csrf: "" }));
}

/**
 * The page as the device last saw it, shown at once (the hub's answer replaces it): the session, the team, the group
 * chats and the dialogs list. False when the device has no copy.
 */
async function fromCache(): Promise<boolean> {
  const [b, ...lists] = await Promise.all([cacheGet<Bootstrap>("bootstrap"), ...Object.keys(KEPT_LISTS).map((k) => cacheGet<unknown>(k))]);
  if (!b || typeof b !== "object" || !b.mainConversationId) return false;
  Object.values(KEPT_LISTS).forEach((store, i) => {
    const v = lists[i];
    if (v && !store.get() && Array.isArray(v)) (store as Store<unknown>).set(v);
  });
  if (!mobileMode) adoptHubLocale(b.language);
  session.set(b);
  keepOnDevice();
  phase.set({ kind: "ready" });
  return true;
}

/** The hub's own session behind the copy: tried again until the hub answers (offline, the copy stays). */
async function bootstrapInBackground(): Promise<void> {
  for (let wait = 2000; ; wait = Math.min(wait * 2, 30_000)) {
    try {
      await bootstrap();
      return;
    } catch (e) {
      // A 401 went to onUnauthorized (sign-in again).
      if (e instanceof ApiError && e.status === 401) return;
    }
    if (phase.get().kind !== "ready") return;
    await new Promise((r) => setTimeout(r, wait));
  }
}

/** The person cleared the cache: the device's copy goes, the page keeps what it shows and keeps saving from now on. */
export async function clearDeviceCache(): Promise<void> {
  for (const t of saveTimers.values()) clearTimeout(t);
  saveTimers.clear();
  keptDialogs = [];
  await clearCache();
}

/** The "Clear cache" item (settings, the command palette, the desktop app's menu): cleared, and said so. */
export async function clearCacheNow(): Promise<void> {
  await clearDeviceCache();
  toast(t("app.cacheCleared"), "success");
}

// The desktop app's menu clears the cache of the page in its window (packages/desktop: app.rs).
if (typeof window !== "undefined") (window as { piomioClearCache?: () => Promise<void> }).piomioClearCache = clearCacheNow;

/** Signed out: nothing of this hub stays on the device. */
async function forgetDevice(): Promise<void> {
  keeping = false;
  await clearDeviceCache();
}

export async function refreshBootstrap(): Promise<void> {
  try {
    const b = await request<Bootstrap>("GET", "/api/bootstrap");
    setCsrf(b.csrf);
    session.set(b);
    hubCount(b.attention);
  } catch {
    /* handled by onUnauthorized */
  }
}

export async function logout(): Promise<void> {
  try {
    await request("POST", "/api/auth/logout", {});
  } catch {
    /* ignore */
  }
  stopSocket();
  await forgetDevice();
  forgetDrafts();
  session.set(null);
  messages.set({});
  tasks.set(null);
  agents.set(null);
  team.set(null);
  groups.set(null);
  clearFeeds();
  clearFavorites();
  clearPages();
  clearStreams();
  clearAttention();
  machineActivity.set(null);
  conversations.set([]);
  openedHere.clear();
  notThere.clear();
  await showLogin();
}

// ---------- realtime ----------

/** The app opened or came to the front: the hub looks for a release, so Update shows soon after one is out. */
function lookForUpdates(): void {
  if (document.visibilityState === "hidden" || mobileMode) return;
  void api.post("/api/updates/check").catch(() => {});
}

function startSocket(): void {
  if (socket) return;
  lookForUpdates();
  window.addEventListener("focus", lookForUpdates);
  document.addEventListener("visibilitychange", lookForUpdates);
  socket = new HubSocket({
    onEvent: handleEvent,
    onState: (s) => connection.set(s),
    // What the page loaded before the socket opened (the device's copy, then the hub's answer) may have missed events.
    onFirstOpen: () => refreshDialogs(),
    onReconnect: () => {
      // A new socket is a new client to the hub: it is told again what is on screen.
      sendPresence();
      void refreshBootstrap();
      void refreshAttention();
      void refreshConversations();
      void refreshTeam();
      void refreshGroups();
      if (feeds.get()) void refreshFeeds();
      if (favorites.get()) void refreshFavorites();
      if (tasks.get()) void refreshTasks();
      if (machineActivity.get()) void refreshMachineActivity();
      refreshDialogs();
      reconnected.emit();
    },
    onRepeatedFailure: async () => {
      // A failed upgrade may mean the session expired. The device port has no auth/state: a 401 from the
      // bootstrap reaches onUnauthorized.
      if (mobileMode) return refreshBootstrap();
      try {
        const auth = await request<AuthState>("GET", "/api/auth/state");
        if (!auth.authenticated && phase.get().kind === "ready") {
          toast(t("app.sessionExpired"), "info");
          void showLogin();
        }
      } catch {
        /* hub offline */
      }
    },
  });
  socket.start();
  // Queued until the socket opens.
  personIsHere();
  window.addEventListener("focus", personIsHere);
  window.addEventListener("blur", sendPresence);
  document.addEventListener("visibilitychange", sendPresence);
  for (const ev of INPUT_EVENTS) window.addEventListener(ev, onInput, { capture: true, passive: true });
  presenceTimer = setInterval(checkPresence, PRESENCE_CHECK_MS);
}

/**
 * The phone app says the hub answers again: reconnect now, and check the session (a restarted hub forgot it;
 * the 401 has the app sign the page in again).
 */
export function hubIsBack(): void {
  if (!socket) return;
  socket.retryNow();
  void refreshBootstrap();
}

function stopSocket(): void {
  window.removeEventListener("focus", lookForUpdates);
  document.removeEventListener("visibilitychange", lookForUpdates);
  window.removeEventListener("focus", personIsHere);
  window.removeEventListener("blur", sendPresence);
  document.removeEventListener("visibilitychange", sendPresence);
  for (const ev of INPUT_EVENTS) window.removeEventListener(ev, onInput, { capture: true });
  clearInterval(presenceTimer);
  presenceTimer = undefined;
  told = undefined;
  socket?.stop();
  socket = undefined;
  connection.set("connecting");
}

export function sendToHub(msg: unknown): void {
  socket?.send(msg);
}

/** What tells that somebody is at the page (lib/presence.ts): a pointer, a key, a touch, a scroll. */
const INPUT_EVENTS = ["pointerdown", "pointermove", "keydown", "touchstart", "wheel", "scroll"] as const;
let lastInput = Date.now();
/** What the hub was last told, and when (undefined: nothing yet on this socket's page). */
let told: boolean | undefined;
let toldAt = 0;
let presenceTimer: ReturnType<typeof setInterval> | undefined;

/** Somebody is at this page now: it is on screen in the window in front, and it had input in the last few minutes. */
function presenceClaim(now: number): boolean {
  const focused = typeof document.hasFocus !== "function" || document.hasFocus();
  return atThePage({ visible: document.visibilityState === "visible", focused, lastInput }, now);
}

/**
 * Presence: the chats this page shows, and whether somebody is at it. The hub sends no banner and no push for what
 * comes into a chat the person is looking at. Said again whenever either changes, to every new socket, and every
 * minute while it holds (the hub lets a page that went silent lapse); taken back after three minutes without input.
 */
function sendPresence(): void {
  const now = Date.now();
  told = presenceClaim(now);
  toldAt = now;
  sendToHub({ type: "presence", conversations: chatsShown.get(), focused: told });
}
chatsShown.subscribe(sendPresence);

/** The window came to the front: that is the person's doing, like any input. */
function personIsHere(): void {
  lastInput = Date.now();
  sendPresence();
}

/** Input on the page: the person is here. The hub hears it only when that is news (they were away) or due again. */
function onInput(): void {
  lastInput = Date.now();
  checkPresence();
}

function checkPresence(): void {
  const now = Date.now();
  if (presenceDue({ claim: presenceClaim(now), told, toldAt, now })) sendPresence();
}

// The count on the session follows the list (an answer given here takes its item away before the hub says so).
waiting.subscribe(() => session.set((s) => (s && (s.attention ?? 0) !== waiting.get() ? { ...s, attention: waiting.get() } : s)));

function patchConv(id: string, fn: (c: ConvMessages) => ConvMessages): void {
  messages.set((all) => {
    const cur = all[id];
    if (!cur) return all;
    return { ...all, [id]: fn(cur) };
  });
}

function upsertById<T extends { id: string }>(list: T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i < 0) return [item, ...list];
  const next = list.slice();
  next[i] = { ...list[i], ...item };
  return next;
}

function sortConversations(list: Conversation[]): Conversation[] {
  return list.slice().sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
}

function handleEvent(e: UiEvent): void {
  switch (e.type) {
    case "message.created":
      patchConv(e.data.conversationId, (c) => ({ ...c, messages: upsertMessage(c.messages, e.data) }));
      conversations.set((list) => {
        const i = list.findIndex((c) => c.id === e.data.conversationId);
        if (i < 0) return list;
        const next = list.slice();
        next[i] = { ...list[i], updatedAt: e.data.createdAt };
        return sortConversations(next);
      });
      if (e.data.parts.some((p) => p.type === "attachment" || p.type === "images")) touchLibrary();
      break;
    case "message.updated":
      patchConv(e.data.conversationId, (c) => ({ ...c, messages: upsertMessage(c.messages, e.data) }));
      if (e.data.parts.some((p) => p.type === "attachment" || p.type === "images")) touchLibrary();
      break;
    case "message.delta":
      patchConv(e.data.conversationId, (c) => ({ ...c, messages: applyDelta(c.messages, e.data) }));
      break;
    case "message.deleted":
      patchConv(e.data.conversationId, (c) => ({ ...c, messages: removeMessage(c.messages, e.data.id) }));
      break;
    case "conversation.updated":
      conversations.set((list) => sortConversations(upsertById(list, e.data)));
      break;
    case "team.updated":
      team.set((list) => (list ? upsertMember(list, e.data) : list));
      break;
    case "group.updated":
      groups.set((list) => (list ? upsertGroup(list, e.data) : list));
      break;
    case "group.deleted":
      forgetGroup(e.data.conversationId);
      break;
    case "feed.updated":
    case "feed.deleted":
    case "feed.post":
      onFeedEvent(e);
      break;
    case "favorites.updated":
      favorites.set(e.data);
      break;
    case "page.updated":
    case "page.deleted":
      onPageEvent(e);
      touchLibrary();
      break;
    case "task.updated":
      // A workflow step's own task is part of its project task: the list never has it (GET /api/tasks leaves it out
      // too). A chat line that names one reads it by itself and is kept current from here.
      if (listed(e.data)) tasks.set((list) => (list ? upsertById(list, e.data) : list));
      else changedOlderTask(e.data);
      if (e.data.projectId) onProjectEvent(e);
      break;
    case "task.deleted":
      forgetTask(e.data);
      break;
    case "project.updated":
    case "project.removed":
      onProjectEvent(e);
      break;
    case "review.updated":
      onReviewEvent(e.data);
      break;
    case "machines.activity":
      machineActivity.set(e.data);
      break;
    case "approval.pending":
      session.set((s) => (s ? { ...s, pendingApprovals: e.data.count } : s));
      break;
    case "inbox.changed":
      session.set((s) => (s ? { ...s, inboxUnread: e.data.unread } : s));
      break;
    case "attention.changed":
      hubCount(e.data.count);
      void refreshAttention();
      break;
    case "vault.state":
      session.set((s) => (s ? { ...s, vaultState: e.data.state } : s));
      break;
    case "notification.created":
      if (toastWorthy(e.data)) toast(e.data.title, "info");
      break;
    case "plugins.updated":
      void refreshBootstrap();
      break;
    case "settings.updated":
      // The assistant may change settings from chat: keep hub language, default agent etc. current.
      void refreshBootstrap();
      break;
    case "agents.updated":
      if (agents.get()) void refreshAgents().catch(() => {});
      void refreshTeam();
      break;
  }
  hubEvents.emit(e);
}

// ---------- conversations & messages ----------

/**
 * Conversations a page opened by themselves (ensureConversation): the hub's list is the latest ones only, so a later
 * list may not hold them.
 */
const openedHere = new Set<string>();
/** Asked for and not there (deleted, or never was): not asked again. */
const notThere = new Set<string>();
const askingOne = new Map<string, Promise<Conversation | undefined>>();
let listing: Promise<void> | undefined;

/** The hub's list of the latest conversations; the ones opened here that it does not hold stay, checked one by one. */
export function refreshConversations(): Promise<void> {
  listing ??= (async () => {
    try {
      const list = await api.get<Conversation[]>("/api/conversations");
      const has = new Set(list.map((c) => c.id));
      const older = conversations.get().filter((c) => openedHere.has(c.id) && !has.has(c.id));
      conversations.set(sortConversations([...list, ...older]));
      for (const c of older) void askConversation(c.id, `/api/conversations/${encodeURIComponent(c.id)}`);
    } catch {
      /* keep previous */
    } finally {
      listing = undefined;
    }
  })();
  return listing;
}

/** One conversation from the hub into the store (out of it when the hub has none); one request at a time for each. */
function askConversation(key: string, path: string): Promise<Conversation | undefined> {
  let asking = askingOne.get(key);
  if (!asking) {
    asking = (async () => {
      try {
        const c = await api.get<Conversation>(path);
        openedHere.add(c.id);
        conversations.set((list) => sortConversations(upsertById(list, c)));
        return c;
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) {
          notThere.add(key);
          conversations.set((list) => (list.some((c) => c.id === key) ? list.filter((c) => c.id !== key) : list));
        }
        return undefined;
      } finally {
        askingOne.delete(key);
      }
    })();
    askingOne.set(key, asking);
  }
  return asking;
}

/**
 * The conversation a page needs: from the store, or asked from the hub by its id when the list does not hold it (a
 * group chat quiet for weeks, an old task's thread). Undefined when the hub has none or does not answer.
 */
export async function ensureConversation(id: string): Promise<Conversation | undefined> {
  openedHere.add(id);
  const kept = () => conversations.get().find((c) => c.id === id);
  if (!kept() && listing) await listing;
  return kept() ?? (notThere.has(id) ? undefined : askConversation(id, `/api/conversations/${encodeURIComponent(id)}`));
}

/** The conversation as the store has it; one the list does not hold is asked for (ensureConversation). */
export function useConversation(id: string | undefined): Conversation | undefined {
  const c = useSelector(conversations, (list) => list.find((x) => x.id === id));
  const missing = !!id && !c;
  useEffect(() => {
    if (id && missing) void ensureConversation(id);
  }, [id, missing]);
  return c;
}

/** An agent's dialog with the person, asked by the agent: an archived agent is off the team listing. */
export async function ensureAgentDialog(agentId: string): Promise<Conversation | undefined> {
  const kept = conversations.get().find((c) => c.kind === "main" && c.agentId === agentId);
  if (kept) return (openedHere.add(kept.id), kept);
  const key = `agent:${agentId}`;
  return notThere.has(key) ? undefined : askConversation(key, `/api/agents/${encodeURIComponent(agentId)}/dialog`);
}

/** New `members` of a group also make its first member the lead. */
export async function updateConversation(id: string, patch: { title?: string; agentId?: string; members?: string[] }): Promise<Conversation> {
  const c = await api.patch<Conversation>(`/api/conversations/${encodeURIComponent(id)}`, patch);
  conversations.set((list) => sortConversations(upsertById(list, c)));
  return c;
}

/** Dialogs on screen now, and in how many places. */
const onScreen = new Map<string, number>();

/** A dialog came on screen (ChatView); the returned function says it left. */
export function showingDialog(id: string): () => void {
  onScreen.set(id, (onScreen.get(id) ?? 0) + 1);
  return () => {
    const left = (onScreen.get(id) ?? 1) - 1;
    if (left > 0) onScreen.set(id, left);
    else onScreen.delete(id);
  };
}

/**
 * Back online: the dialogs on screen ask the hub what they missed, the others when they open. A shaky connection
 * reconnects often, and every dialog visited since the page loaded would otherwise fetch its messages each time. A
 * dialog still loading asks once more when its answer lands.
 */
export function refreshDialogs(): void {
  for (const [id, c] of Object.entries(messages.get())) {
    if (!c.loaded && !c.loading) continue;
    if (onScreen.has(id) && !c.loading) void loadMessages(id, true);
    else patchConv(id, (x) => ({ ...x, stale: true }));
  }
}

export async function loadMessages(id: string, refresh = false): Promise<void> {
  const cur = messages.get()[id];
  const again = refresh || !!cur?.stale;
  if (cur && (cur.loading || (cur.loaded && !again))) return;
  messages.set((all) => ({ ...all, [id]: { ...(all[id] ?? EMPTY_CONV), loading: true, stale: false, error: undefined } }));
  // The device's copy first, while the hub answers; its mark says what to ask for.
  if (!cur) await fromDevice(id);
  const path = `/api/conversations/${encodeURIComponent(id)}/messages`;
  try {
    const mark = messages.get()[id]?.synced;
    const changed = mark ? await api.get<Message[]>(`${path}?since=${encodeURIComponent(askSince(mark))}&limit=${CHANGES}`) : undefined;
    if (changed && changed.length < CHANGES) {
      settle(id, (prev) => ({ messages: mergeChanges(prev.messages, changed), synced: newestChange(changed, mark), hasMore: prev.hasMore }));
      return;
    }
    // No mark (first time here, or kept by an older page), or too much changed: the latest page.
    const list = await api.get<Message[]>(`${path}?limit=${PAGE}`);
    settle(id, (prev) => {
      const { messages: joined, gap } = joinLatest(prev.messages, list, PAGE);
      return { messages: joined, synced: newestChange(list), hasMore: gap || !(again && prev.loaded) ? list.length >= PAGE : prev.hasMore };
    });
  } catch (e) {
    messages.set((all) => ({ ...all, [id]: { ...(all[id] ?? EMPTY_CONV), loading: false, loaded: true, error: e instanceof Error ? e.message : String(e) } }));
  }
}

/** The hub's answer is in; a refresh asked for meanwhile (refreshDialogs) runs now. */
function settle(id: string, fn: (prev: ConvMessages) => Pick<ConvMessages, "messages" | "synced" | "hasMore">): void {
  let asked = false;
  messages.set((all) => {
    const prev = all[id] ?? EMPTY_CONV;
    asked = !!prev.stale;
    return { ...all, [id]: { ...prev, ...fn(prev), loaded: true, loading: false } };
  });
  if (asked && onScreen.has(id)) void loadMessages(id, true);
}

/** A dialog as this device kept it: its latest messages and the mark of the hub's last answer. */
interface KeptDialog {
  messages: Message[];
  synced?: string;
}

/** A dialog's latest messages as this device kept them, shown until the hub's arrive (they merge with those). */
async function fromDevice(id: string): Promise<void> {
  const kept = await cacheGet<KeptDialog | Message[]>(`messages:${id}`);
  // An older page kept the messages alone, without a mark.
  const copy: KeptDialog | undefined = Array.isArray(kept) ? { messages: kept } : kept && Array.isArray(kept.messages) ? kept : undefined;
  if (!copy?.messages.length) return;
  patchConv(id, (c) =>
    c.loaded ? c : { ...c, messages: prependOlder(copy.messages, c.messages), loaded: true, hasMore: copy.messages.length >= PAGE, synced: typeof copy.synced === "string" ? copy.synced : undefined },
  );
}

export async function loadOlder(id: string): Promise<void> {
  const cur = messages.get()[id];
  if (!cur || cur.loadingOlder || !cur.hasMore || !cur.messages.length) return;
  patchConv(id, (c) => ({ ...c, loadingOlder: true }));
  try {
    const before = cur.messages[0].createdAt;
    const list = await api.get<Message[]>(`/api/conversations/${encodeURIComponent(id)}/messages?limit=${PAGE}&before=${encodeURIComponent(before)}`);
    patchConv(id, (c) => ({ ...c, messages: prependOlder(c.messages, list), loadingOlder: false, hasMore: list.length >= PAGE }));
  } catch (e) {
    patchConv(id, (c) => ({ ...c, loadingOlder: false }));
    toast(e instanceof Error ? e.message : String(e), "error");
  }
}

/** A message with the paths of files uploaded for it (state/attachments.ts). */
export async function sendMessage(id: string, text: string, attachments: string[] = [], replyTo?: string): Promise<void> {
  const m = await api.post<Message>(`/api/conversations/${encodeURIComponent(id)}/messages`, { text, ...(attachments.length ? { attachments } : {}), ...(replyTo ? { replyTo } : {}) });
  // The live events may already have a newer copy (a voice note's transcript): the reply only fills a gap.
  if (m && m.id) patchConv(id, (c) => (c.messages.some((x) => x.id === m.id) ? c : { ...c, messages: upsertMessage(c.messages, m) }));
}

/** When each dialog last asked the hub to get its brain ready. */
const warmedAt = new Map<string, number>();

/** The person opened the dialog or is typing: the hub gets its brain ready for the message (at most once a minute). */
export function warmConversation(id: string): void {
  const now = Date.now();
  if (now - (warmedAt.get(id) ?? 0) < 60_000) return;
  warmedAt.set(id, now);
  api.post(`/api/conversations/${encodeURIComponent(id)}/warm`, {}).catch(() => {});
}

export async function interrupt(id: string): Promise<boolean> {
  const r = await api.post<{ interrupted: boolean }>(`/api/conversations/${encodeURIComponent(id)}/interrupt`, {});
  return !!r?.interrupted;
}

// ---------- team ----------

function upsertMember(list: TeamMember[], m: TeamMember): TeamMember[] {
  const i = list.findIndex((x) => x.agentId === m.agentId);
  if (i < 0) return [...list, m];
  const next = list.slice();
  next[i] = m;
  return next;
}

/**
 * When the user last marked each conversation read here (ms), and how many messages that left unread (read down to
 * a message above the end): a listing asked for before that is stale on unread.
 */
const readHere = new Map<string, { at: number; left: number }>();

/**
 * Dialogs the user marked unread here, with the newest message they had then: an open dialog does not read them again
 * by itself until something newer comes (useReadMarker).
 */
const unreadHere = new Map<string, string>();

/** A fetched list without unread counts the user cleared after the request went out. */
function withoutStaleUnread<T extends { conversationId: string; unread: number }>(list: T[], askedAt: number): T[] {
  return list.map((x) => {
    const read = readHere.get(x.conversationId);
    return x.unread && read && read.at >= askedAt ? { ...x, unread: Math.min(x.unread, read.left) } : x;
  });
}

export async function refreshTeam(): Promise<TeamMember[] | null> {
  try {
    const askedAt = Date.now();
    const list = withoutStaleUnread(await api.get<TeamMember[]>("/api/team"), askedAt);
    team.set(list);
    return list;
  } catch {
    return team.get();
  }
}

export function ensureTeam(): void {
  if (!team.get()) void refreshTeam();
}

// ---------- group chats ----------

function upsertGroup(list: GroupChat[], g: GroupChat): GroupChat[] {
  const i = list.findIndex((x) => x.conversationId === g.conversationId);
  if (i < 0) return [g, ...list];
  const next = list.slice();
  next[i] = g;
  return next;
}

let groupsLoading: Promise<GroupChat[] | null> | undefined;

export function refreshGroups(): Promise<GroupChat[] | null> {
  groupsLoading ??= (async () => {
    try {
      const askedAt = Date.now();
      const list = withoutStaleUnread(await api.get<GroupChat[]>("/api/groups?all=1"), askedAt);
      groups.set(list);
      return list;
    } catch {
      return groups.get();
    } finally {
      groupsLoading = undefined;
    }
  })();
  return groupsLoading;
}

/** Load the group chats once (several views ask at start-up; one request answers them all). */
export function ensureGroups(): void {
  if (!groups.get() && !groupsLoading) void refreshGroups();
}

/** A group chat deleted for good: out of the lists, its messages with it. */
export function forgetGroup(conversationId: string): void {
  groups.set((list) => (list ? list.filter((g) => g.conversationId !== conversationId) : list));
  conversations.set((list) => list.filter((c) => c.id !== conversationId));
  messages.set((all) => {
    if (!all[conversationId]) return all;
    const { [conversationId]: _, ...rest } = all;
    return rest;
  });
}

/** A task was deleted for good: the lists forget it with its conversation; the tasks it started no longer point at it. */
export function forgetTask(gone: { id: string; conversationId: string; projectId?: string }): void {
  tasks.set((list) => (list ? withoutTask(list, gone) : list));
  conversations.set((list) => (list.some((c) => c.id === gone.conversationId) ? list.filter((c) => c.id !== gone.conversationId) : list));
  messages.set((all) => {
    if (!all[gone.conversationId]) return all;
    const { [gone.conversationId]: _, ...rest } = all;
    return rest;
  });
  onProjectEvent({ type: "task.deleted", data: gone });
}

/** A new group chat with these agents (the first one leads). */
export async function createGroup(title: string, members: string[]): Promise<Conversation> {
  const c = await api.post<Conversation>("/api/conversations", { kind: "group", title, members });
  conversations.set((list) => sortConversations(upsertById(list, c)));
  groups.set((list) =>
    upsertGroup(list ?? [], { conversationId: c.id, title: c.title, members: c.members ?? members, lastActivityAt: c.updatedAt, running: false, speaking: [], unread: 0 }),
  );
  return c;
}

/**
 * The user has seen the dialog up to the message created at `at` (default: all of it); `left` is how many newer
 * messages stay unread then.
 */
export async function markRead(conversationId: string, at?: string, left = 0): Promise<void> {
  readHere.set(conversationId, { at: Date.now(), left });
  unreadHere.delete(conversationId);
  // The count only goes down here: what came meanwhile is the hub's to add.
  const read = <T extends { conversationId: string; unread: number }>(x: T): T => (x.conversationId === conversationId && x.unread > left ? { ...x, unread: left } : x);
  team.set((list) => (list ? list.map(read) : list));
  groups.set((list) => (list ? list.map(read) : list));
  try {
    await api.post(`/api/conversations/${encodeURIComponent(conversationId)}/read`, at ? { at } : {});
  } catch {
    /* the next team update corrects the count */
  }
}

/** The dialog was marked unread here and nothing newer than `newest` has come since. */
export function keptUnread(conversationId: string, newest: string): boolean {
  const mark = unreadHere.get(conversationId);
  return mark !== undefined && newest <= mark;
}

/** "Mark unread": the dialog's last message counts as unread again (the badge shows 1) until the dialog is read. */
export async function markUnread(conversationId: string): Promise<void> {
  const member = team.get()?.find((m) => m.conversationId === conversationId) ?? groups.get()?.find((g) => g.conversationId === conversationId);
  const loaded = messages.get()[conversationId]?.messages ?? [];
  const newest = [member?.lastMessage?.createdAt ?? "", loaded[loaded.length - 1]?.createdAt ?? ""].sort().pop() ?? "";
  readHere.delete(conversationId);
  unreadHere.set(conversationId, newest);
  team.set((list) => (list ? list.map((m) => (m.conversationId === conversationId && !m.unread ? { ...m, unread: 1 } : m)) : list));
  groups.set((list) => (list ? list.map((g) => (g.conversationId === conversationId && !g.unread ? { ...g, unread: 1 } : g)) : list));
  try {
    await api.post(`/api/conversations/${encodeURIComponent(conversationId)}/unread`, {});
  } catch (e) {
    unreadHere.delete(conversationId);
    void refreshTeam();
    void refreshGroups();
    throw e;
  }
}

// ---------- tasks & agents ----------

export async function refreshTasks(): Promise<Task[]> {
  const list = await api.get<Task[]>("/api/tasks?limit=300");
  tasks.set(list);
  return list;
}

export function ensureTasks(): void {
  if (!tasks.get()) void refreshTasks().catch(() => {});
}

export async function refreshAgents(): Promise<AgentDef[]> {
  const list = await api.get<AgentDef[]>("/api/agents");
  agents.set(list);
  return list;
}

export function ensureAgents(): void {
  if (!agents.get()) void refreshAgents().catch(() => {});
}

// ---------- machines ----------

export async function refreshMachineActivity(): Promise<void> {
  try {
    machineActivity.set(await api.get<MachineActivity[]>("/api/machines/activity"));
  } catch {
    /* the next "machines.activity" brings it */
  }
}

export function ensureMachineActivity(): void {
  if (!machineActivity.get()) void refreshMachineActivity();
}
