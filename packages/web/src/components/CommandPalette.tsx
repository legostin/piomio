// Ctrl/Cmd+K search: the team and group chats first, then quick actions, the settings' sections and plugin commands.
// Empty, it lists them by kind; typing ranks everything in one list. It also writes to an agent without opening its
// chat: Tab on an agent (or its name and the words in one line) turns the field into a message for it, Enter sends.
// Two letters or more also look through the messages themselves (GET /api/search): what is found is listed under the
// rest, and opens its chat at that message.

import { WindowTitlebar } from "./WindowTitlebar";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "wouter";
import { ArrowUp, CornerDownLeft, MessageSquare, Search } from "lucide-react";
import type { AgentDef, GroupChat, SearchHit, SearchView, TeamMember } from "@piomio/shared";
import { createStore, useStore } from "../lib/store";
import { api, errorText } from "../lib/api";
import { hitHref, snippetParts } from "../lib/attention";
import { ACTIVE_STATUSES, shortTime, taskStatus } from "../lib/format";
import { useWaiting } from "../state/attention";
import { chatOnScreen, useChatsShown } from "../state/chat-on-screen";
import { agentMessage, filterItems, tasksToFind } from "../lib/palette";
import { feedPath } from "../lib/feeds";
import { taskPath } from "../lib/task-path";
import { agentPath, companionOf, groupOrder, groupPath, teamOrder } from "../lib/team";
import { sidebarPaths } from "../lib/sidebar-nav";
import { desktopApp } from "../lib/desktop";
import { agents, clearCacheNow, ensureAgents, ensureGroups, ensureTasks, ensureTeam, groups, logout, refreshTeam, sendMessage, session, tasks, team } from "../state/app";
import { askInChat } from "../state/ask";
import { favorites } from "../state/favorites";
import { ensureFeeds, feeds } from "../state/feeds";
import { ensureProjects, projects } from "../state/projects";
import { toast } from "../state/toast";
import { usePluginRegistry } from "../plugins/slots";
import { liveWindowActions } from "../plugins/liveview";
import { AgentAvatar, AvatarPair } from "./AgentAvatar";
import { Icon } from "./icon";
import { cx } from "./ui";
import { SECTIONS, takenBySection } from "./nav";
import { MOD, NEXT_WAITING_KEYS, nextWaiting } from "./shortcuts";
import { addAgent, openPanel } from "../state/panel";
import { openOwnWindow, soloWindow } from "../lib/desktop";
import { showShortcuts } from "./ShortcutsSheet";
import { besideToggle } from "../lib/beside";
import { beside, closeBeside, openBeside } from "../state/beside";
import { useWideEnough } from "./BesidePane";
import { t, type MessageKey } from "../i18n";

const open = createStore(false);
/** The chat the palette looks through ("Find in this chat"); undefined: everything. */
const scope = createStore<string | undefined>(undefined);
export const openPalette = () => {
  scope.set(undefined);
  open.set(true);
};
export const paletteOpen = () => open.get();
/** The palette as the search of the chat on screen. False when no chat is. */
export function findInChat(): boolean {
  const chat = chatOnScreen()?.conversationId;
  if (!chat) return false;
  scope.set(chat);
  open.set(true);
  return true;
}

interface Item {
  id: string;
  title: string;
  group: string;
  icon?: string;
  /** An agent's row: its face, "working", and Tab writes to it. */
  agent?: AgentDef;
  member?: TeamMember;
  chat?: GroupChat;
  /** The keys that open it from anywhere ("⌘1"). */
  keys?: string;
  /** Only found by typing, not listed in the empty palette (archived agents, tasks, channels, projects). */
  hidden?: boolean;
  /** Words it is found by besides its title (a section's fields: "time zone" finds General). Never shown. */
  words?: string;
  /** The long list it belongs to ("tasks"): only the best few of one list are shown. */
  found?: string;
  /** A quiet word after the title (a task's state). */
  note?: string;
  run: () => void | Promise<void>;
}

/** The fields of General that "Go to → General" is found by. */
const SETTINGS_WORDS: MessageKey[] = ["settings.language.title", "settings.timezone", "settings.quietHours", "settings.digestTimes", "settings.notifications", "settings.approvals", "settings.defaultAgent", "settings.voice.title", "settings.security"];

/** Messages are looked for once the person has stopped typing for this long, and from this many letters. */
const SEARCH_WAIT_MS = 200;
const SEARCH_MIN = 2;
const SEARCH_LIMIT = 8;
/** After "Show more", and in one chat's search from the start. */
const SEARCH_MORE = 40;

function Key({ children }: { children: React.ReactNode }) {
  return <kbd className="rounded border border-border bg-surface px-1 py-px font-mono text-[10px] leading-4 text-muted">{children}</kbd>;
}

export function CommandPalette() {
  const isOpen = useStore(open);
  const inChat = useStore(scope);
  const besidePath = useStore(beside);
  const roomy = useWideEnough();
  const chatsHere = useChatsShown();
  const [loc, navigate] = useLocation();
  const waitingCount = useWaiting();
  const { routes, commands, liveViews } = usePluginRegistry();
  const s = useStore(session);
  const agentList = useStore(agents);
  const members = useStore(team);
  const groupList = useStore(groups);
  const taskList = useStore(tasks);
  const feedList = useStore(feeds);
  const favoriteList = useStore(favorites);
  const projectList = useStore(projects);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  /** The agent the field writes to (after Tab on its row). */
  const [to, setTo] = useState<AgentDef | undefined>(undefined);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  /** The messages found, and the words they were found by. */
  const [found, setFound] = useState<{ q: string; hits: SearchHit[]; more: boolean } | null>(null);
  /** "Show more" was asked for these words. */
  const [wide, setWide] = useState("");
  const asked = useRef(0);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (open.get()) open.set(false);
        else openPalette();
      } else if (e.key.toLowerCase() === "f" && desktopApp() && !open.get() && !document.querySelector("[role=dialog][aria-modal=true]")) {
        // The app's window has no page search of its own: the key finds in the chat on screen. A browser keeps its own.
        if (findInChat()) e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (isOpen) {
      ensureAgents();
      ensureTeam();
      ensureGroups();
      ensureTasks();
      ensureFeeds();
      ensureProjects();
      setQ("");
      setSel(0);
      setTo(undefined);
      setWide("");
      setTimeout(() => input.current?.focus(), 0);
    }
  }, [isOpen]);

  // Escape closes it wherever the focus went (the field handles its own keys first).
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || e.target === input.current) return;
      e.preventDefault();
      open.set(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen]);

  const items: Item[] = useMemo(() => {
    const actions = t("palette.group.actions");
    const goTo = t("palette.group.goTo");
    const teamGroup = t("palette.group.team");
    // ⌘1–9 open the chats of the side column in its order; they work in the app's own window (a browser keeps them for its tabs).
    const keyed = !!desktopApp();
    const numbered = keyed ? sidebarPaths({ agents: agentList, members, groups: groupList, feeds: feedList, defaultAgent: s?.defaultAgent, favorites: favoriteList }).slice(0, 9) : [];
    const keys = (path: string) => (numbered.includes(path) ? `${MOD}${numbered.indexOf(path) + 1}` : undefined);
    const out: Item[] = [];
    const byAgent = new Map((members ?? []).map((m) => [m.agentId, m]));
    const entries = (agentList ?? []).map((agent) => ({ agent, member: byAgent.get(agent.id) }));
    const companion = companionOf(entries);
    const agentItem = (e: { agent: AgentDef; member?: TeamMember }, hidden = false): Item => ({
      id: `agent:${e.agent.id}`,
      title: e.agent.name,
      group: teamGroup,
      agent: e.agent,
      member: e.member,
      keys: hidden ? undefined : keys(agentPath(e.agent.id, s?.defaultAgent)),
      hidden,
      run: () => navigate(agentPath(e.agent.id, s?.defaultAgent)),
    });
    for (const e of teamOrder(entries, s?.defaultAgent)) out.push(agentItem(e));
    if (companion) out.push(agentItem(companion));
    for (const e of entries) if (e.agent.archived) out.push(agentItem(e, true));
    groupOrder((groupList ?? []).filter((g) => !g.archived)).forEach((g) =>
      out.push({ id: `group:${g.conversationId}`, title: g.title, group: t("team.groups"), chat: g, keys: keys(groupPath(g.conversationId)), run: () => navigate(groupPath(g.conversationId)) }),
    );
    // Only while something waits: the chat of what has waited longest (from there, the next one); the Inbox when it is this chat.
    if (chatsHere.length) out.push({ id: "find-in-chat", title: t("palette.findInChat"), group: actions, icon: "search", keys: keyed ? `${MOD}F` : undefined, run: () => void setTimeout(findInChat, 0) });
    if (waitingCount > 0)
      out.push({
        id: "next-waiting",
        title: t("attention.next"),
        group: actions,
        icon: "hourglass",
        keys: NEXT_WAITING_KEYS,
        run: () => {
          const to = nextWaiting(loc);
          if (to) navigate(to);
          else openPanel("notifications");
        },
      });
    // The page that is open, in a window of its own beside this one (not from such a window).
    if (!soloWindow()) out.push({ id: "own-window", title: t("shortcuts.ownWindow"), group: actions, icon: "app-window", run: () => openOwnWindow(loc) });
    // Two pages in this window: the page on screen moves beside, and the main one is free for another chat.
    const split = roomy && !soloWindow() ? besideToggle(loc, besidePath) : undefined;
    if (split) out.push({ id: "beside", title: t("close" in split ? "beside.close" : "beside.open"), group: actions, icon: "columns-2", keys: `${MOD}\\`, run: () => ("close" in split ? closeBeside() : openBeside(split.open)) });
    out.push({ id: "shortcuts", title: t("shortcuts.title"), group: actions, icon: "keyboard", keys: "?", run: showShortcuts });
    out.push({ id: "add-agent", title: t("team.add"), group: actions, icon: "plus", run: addAgent });
    // Chat first: the task is told to the default agent in the person's words (the form is on the Tasks page).
    out.push({ id: "new-task", title: t("tasks.new"), group: actions, icon: "list-todo", run: () => askInChat(undefined, t("tasks.ask.new"), navigate) });
    for (const v of liveViews) out.push({ id: `live:${v.key}`, title: t("liveView.command", { title: v.title }), group: actions, icon: v.icon, run: () => liveWindowActions.expand(v.key) });
    out.push({ id: "clear-cache", title: t("common.clearCache"), group: actions, icon: "eraser", run: () => void clearCacheNow() });
    out.push({ id: "logout", title: t("common.logout"), group: actions, icon: "power", run: () => logout() });
    out.push({ id: "settings", title: t("nav.settings"), group: goTo, icon: "settings", run: () => openPanel("home") });
    // A section is found by what it holds too: "quiet hours" and "time zone" lead to General.
    for (const n of SECTIONS) out.push({ id: `section:${n.id}`, title: t(n.label), group: goTo, words: `${t(n.hint)} ${n.id === "settings" ? SETTINGS_WORDS.map((k) => t(k)).join(" ") : ""}`, run: () => openPanel(n.id), icon: undefined });
    // Found by typing only: channels, projects, and tasks (what is going on first).
    for (const f of feedList ?? []) out.push({ id: `feed:${f.id}`, title: f.title, group: t("team.channels"), icon: "newspaper", hidden: true, found: "channels", run: () => navigate(feedPath(f.id)) });
    for (const p of projectList ?? []) out.push({ id: `project:${p.id}`, title: p.name, group: t("nav.projects"), icon: "folder", hidden: true, found: "projects", run: () => navigate(`/projects/${encodeURIComponent(p.id)}`) });
    for (const task of tasksToFind(taskList ?? [], ACTIVE_STATUSES))
      out.push({
        id: `task:${task.id}`,
        title: task.title,
        group: t("nav.tasks"),
        icon: "list-todo",
        hidden: true,
        found: "tasks",
        note: taskStatus(task.status, task.question).label,
        run: () => navigate(taskPath(task)),
      });
    if (s) {
      out.push({ id: "console", title: t("common.securityConsole"), group: goTo, icon: "shield-check", run: () => void window.open(s.consoleUrl, "_blank", "noopener") });
      out.push({ id: "approvals", title: t("palette.approvals"), group: goTo, icon: "shield", run: () => void window.open(`${s.consoleUrl}/#/approvals`, "_blank", "noopener") });
    }
    for (const r of routes)
      if (!r.path.includes(":") && !takenBySection(r.path)) out.push({ id: `route:${r.key}`, title: r.title, group: t("palette.group.plugins"), icon: r.icon, run: () => navigate(r.path.replace(/\/\*$/, "")) });
    for (const c of commands) out.push({ id: `cmd:${c.key}`, title: c.title, group: t("palette.group.command", { plugin: c.pluginId }), icon: "zap", run: c.run });
    return out;
  }, [routes, commands, liveViews, s, agentList, members, groupList, taskList, feedList, projectList, navigate, waitingCount, loc, chatsHere.length, besidePath, roomy]);

  const query = q.trim();
  // A message in the making: after Tab on an agent, or "name words" typed in one go.
  const typed = useMemo(() => (to || inChat ? undefined : agentMessage(q, (agentList ?? []).filter((a) => !a.archived))), [to, inChat, q, agentList]);
  const message = to ? (query ? { agent: to, text: query } : undefined) : typed;
  const filtered = useMemo(() => (to || inChat ? [] : query ? filterItems(items, q) : items.filter((it) => !it.hidden)), [items, q, query, to, inChat]);
  // Messages are looked for a moment after the typing stops. An answer to older words never replaces a newer one;
  // a search that failed just finds nothing.
  const searchable = isOpen && !to && query.length >= SEARCH_MIN;
  useEffect(() => {
    const mine = ++asked.current;
    if (!searchable) return setFound(null);
    const limit = inChat || wide === query ? SEARCH_MORE : SEARCH_LIMIT;
    const timer = setTimeout(() => {
      api
        .get<SearchView>(`/api/search?q=${encodeURIComponent(query)}&limit=${limit}${inChat ? `&conversation=${encodeURIComponent(inChat)}` : ""}`)
        .then((v) => ({ hits: Array.isArray(v?.hits) ? v.hits : [], more: v?.more === true }))
        .catch(() => ({ hits: [] as SearchHit[], more: false }))
        .then((r) => {
          if (mine === asked.current) setFound({ q: query, ...r });
        });
    }, SEARCH_WAIT_MS);
    return () => clearTimeout(timer);
  }, [searchable, query, inChat, wide]);
  // What was found by the words before stays until the new answer is in: the list does not blink at every letter.
  const hits = searchable ? (found?.hits ?? []) : [];
  const searching = searchable && found?.q !== query;
  // More matched than is shown: one row asks for the rest (once; then the words have to say more).
  const more = searchable && !inChat && !!found?.more && found.q === query && wide !== query;

  // The rows Enter and the arrows walk: the message first, when there is one; the found messages last.
  const offset = message ? 1 : 0;
  const count = offset + filtered.length + hits.length + (more ? 1 : 0);
  const onMore = more && sel >= count - 1;
  const active = Math.min(sel, Math.max(0, count - 1));
  const picked = active < offset ? undefined : filtered[active - offset];
  const pickedHit = active < offset + filtered.length ? undefined : hits[active - offset - filtered.length];

  useEffect(() => {
    list.current?.querySelector(`[data-idx="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  if (!isOpen) return null;

  const run = async (it: Item | undefined) => {
    if (!it) return;
    open.set(false);
    try {
      await it.run();
    } catch (e) {
      toast(errorText(e), "error");
    }
  };

  /** The message goes to the agent's dialog; the person stays where they are. */
  const write = async (m: { agent: Pick<AgentDef, "id" | "name">; text: string }) => {
    open.set(false);
    try {
      const member = (team.get() ?? (await refreshTeam()) ?? []).find((x) => x.agentId === m.agent.id);
      if (!member) throw new Error(t("palette.noDialog", { name: m.agent.name }));
      await sendMessage(member.conversationId, m.text);
      toast(t("palette.sent", { name: m.agent.name }), "success");
    } catch (e) {
      toast(errorText(e), "error");
    }
  };

  const openHit = (hit: SearchHit) => {
    open.set(false);
    navigate(hitHref(hit));
  };

  const lock = (a: AgentDef | undefined) => {
    setTo(a);
    setQ("");
    setSel(0);
    input.current?.focus();
  };

  const row = (it: Item, i: number) => {
    const on = i === active;
    const running = !!it.member?.running;
    return (
      <button
        key={it.id}
        type="button"
        data-idx={i}
        onMouseMove={() => setSel(i)}
        onClick={() => void run(it)}
        className={cx("flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13.5px]", on ? "bg-row-active" : "")}
      >
        <span className="flex w-6 shrink-0 justify-center">
          {it.agent ? (
            <AgentAvatar avatar={it.agent.avatar} id={it.agent.id} name={it.agent.name} size={22} running={running} className={it.agent.archived ? "opacity-75 saturate-50" : undefined} />
          ) : it.chat ? (
            <AvatarPair agents={it.chat.members.map((id) => agentList?.find((a) => a.id === id) ?? { id, name: id, avatar: undefined })} size={22} ring={on ? "bg-row-active ring-row-active" : "bg-surface ring-surface"} />
          ) : (
            <Icon name={it.icon ?? "compass"} className="size-4 text-muted" />
          )}
        </span>
        <span className="min-w-0 flex-1 truncate">
          {it.title}
          {running && <span className="ml-2 text-[12px] text-working">{t("team.working")}</span>}
          {it.agent?.archived && <span className="ml-2 text-[12px] text-muted">{t("team.archive")}</span>}
          {it.note && <span className="ml-2 text-[12px] text-muted">{it.note}</span>}
        </span>
        {query && <span className="shrink-0 text-[12px] text-muted">{it.group}</span>}
        {on && it.agent && !it.agent.archived ? (
          <span className="flex shrink-0 items-center gap-1 text-[11.5px] text-muted">
            <Key>Tab</Key>
            {t("palette.write")}
          </span>
        ) : (
          it.keys && <span className="shrink-0 font-mono text-[11px] text-muted/80">{it.keys}</span>
        )}
      </button>
    );
  };

  const hitRow = (hit: SearchHit, i: number) => {
    const author = hit.agentId ? agentList?.find((a) => a.id === hit.agentId) : undefined;
    return (
      <button
        key={hit.messageId}
        type="button"
        data-idx={i}
        onMouseMove={() => setSel(i)}
        onClick={() => openHit(hit)}
        className={cx("flex w-full items-start gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13.5px]", i === active ? "bg-row-active" : "")}
      >
        <span className="flex w-6 shrink-0 justify-center pt-0.5">
          {author ? <AgentAvatar avatar={author.avatar} id={author.id} name={author.name} size={22} /> : <MessageSquare className="mt-0.5 size-4 text-muted" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2 text-[12px] text-muted">
            <span className="min-w-0 flex-1 truncate">{hit.chat.title}</span>
            <span className="shrink-0 text-[11px] tabular-nums">{shortTime(hit.createdAt)}</span>
          </span>
          <span className="line-clamp-2 text-fg/70 [overflow-wrap:anywhere]">
            {snippetParts(hit.snippet, hit.marks).map((part, k) =>
              part.mark ? (
                <mark key={k} className="bg-transparent font-semibold text-fg">
                  {part.text}
                </mark>
              ) : (
                <Fragment key={k}>{part.text}</Fragment>
              ),
            )}
          </span>
        </span>
      </button>
    );
  };

  return createPortal(
    <div className="window-modal fixed inset-0 z-50 flex items-start justify-center p-3 pt-[max(14vh,var(--owl-titlebar-height))]">
      <div className="animate-fade absolute inset-0 bg-scrim" onClick={() => open.set(false)} />
      <WindowTitlebar className="is-clear absolute inset-x-0 top-0 z-10" />
      <div className="animate-zoom relative flex w-full max-w-[560px] flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-pop" role="dialog" aria-label={t("palette.title")}>
        <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-hairline px-3.5">
          {to ? (
            <span className="flex shrink-0 items-center gap-1.5 rounded-md bg-row-active py-1 pr-2 pl-1 text-[13px] font-medium">
              <AgentAvatar avatar={to.avatar} id={to.id} name={to.name} size={18} />
              {to.name}
            </span>
          ) : inChat ? (
            <span className="flex shrink-0 items-center gap-1.5 rounded-md bg-row-active px-2 py-1 text-[13px] font-medium">
              <Search className="size-3.5 text-muted" />
              {t("palette.inChat")}
            </span>
          ) : (
            <Search className="size-4 shrink-0 text-muted" />
          )}
          <input
            ref={input}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setSel(0);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape") {
                // Handled here: the panels beside the chat stay open.
                e.preventDefault();
                if (to) return lock(undefined);
                open.set(false);
              } else if (e.key === "Backspace" && inChat && !q) {
                // Out of the chat's search, into the search of everything.
                e.preventDefault();
                scope.set(undefined);
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setSel(Math.min(count - 1, active + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSel(Math.max(0, active - 1));
              } else if (e.key === "Tab" && !e.shiftKey) {
                e.preventDefault();
                if (!to && picked?.agent && !picked.agent.archived) lock(picked.agent);
              } else if (e.key === "Backspace" && to && !q) {
                e.preventDefault();
                lock(undefined);
              } else if (e.key === "Enter") {
                e.preventDefault();
                if (message && active === 0) void write(message);
                else if (onMore) setWide(query);
                else if (pickedHit) openHit(pickedHit);
                else if (!to) void run(picked);
              }
            }}
            placeholder={to ? t("palette.messageFor", { name: to.name }) : inChat ? t("palette.findInChatHint") : t("palette.placeholder")}
            aria-label={t("palette.title")}
            className="h-full min-w-0 flex-1 bg-transparent text-[14.5px] outline-none placeholder:text-muted"
          />
        </div>
        <div ref={list} onMouseDown={(e) => e.preventDefault()} className="max-h-[min(52vh,420px)] overflow-y-auto p-1.5">
          {message && (
            <button
              type="button"
              data-idx={0}
              onMouseMove={() => setSel(0)}
              onClick={() => void write(message)}
              className={cx("flex min-h-9 w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13.5px]", active === 0 ? "bg-row-active" : "")}
            >
              <span className="flex w-6 shrink-0 justify-center">
                <AgentAvatar avatar={message.agent.avatar} id={message.agent.id} name={message.agent.name} size={22} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[12px] text-muted">{t("palette.writeTo", { name: message.agent.name })}</span>
                <span className="block truncate">{message.text}</span>
              </span>
              <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-fg text-bg">
                <ArrowUp className="size-3.5" strokeWidth={2.4} />
              </span>
            </button>
          )}
          {to && !message && <div className="px-3 py-6 text-center text-[13px] text-muted">{t("palette.messageHint")}</div>}
          {inChat && !searchable && <div className="px-3 py-6 text-center text-[13px] text-muted">{t("palette.findInChatEmpty")}</div>}
          {!to && count === 0 && !searching && (!inChat || searchable) && <div className="px-3 py-6 text-center text-[13px] text-muted">{t("common.nothingFound")}</div>}
          {filtered.map((it, i) => (
            <Fragment key={it.id}>
              {/* Empty: by kind, each under its name. Typing: one ranked list, the kind at the row's end. */}
              {!query && (i === 0 || filtered[i - 1].group !== it.group) && (
                <div className={cx("px-2.5 pb-1 text-[11px] font-medium text-muted", i === 0 ? "pt-1" : "pt-3")}>{it.group}</div>
              )}
              {row(it, i + offset)}
            </Fragment>
          ))}
          {hits.length > 0 && <div className={cx("px-2.5 pb-1 text-[11px] font-medium text-muted", offset + filtered.length === 0 ? "pt-1" : "pt-3")}>{t("palette.group.messages")}</div>}
          {hits.map((hit, i) => hitRow(hit, offset + filtered.length + i))}
          {more && (
            <button
              type="button"
              data-idx={count - 1}
              onMouseMove={() => setSel(count - 1)}
              onClick={() => setWide(query)}
              className={cx("flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] text-muted", onMore ? "bg-row-active text-fg" : "")}
            >
              <span className="flex w-6 shrink-0 justify-center">
                <Search className="size-4" />
              </span>
              {t("palette.moreMessages")}
            </button>
          )}
        </div>
        <div className="flex h-9 shrink-0 items-center gap-3.5 border-t border-hairline px-3.5 text-[11.5px] text-muted max-sm:hidden">
          {!to && (
            <span className="flex items-center gap-1">
              <Key>↑</Key>
              <Key>↓</Key>
              {t("palette.hint.move")}
            </span>
          )}
          {(!to || message) && (
            <span className="flex items-center gap-1">
              <Key>
                <CornerDownLeft className="inline size-2.5" />
              </Key>
              {message && active === 0 ? t("palette.hint.send") : t("palette.hint.open")}
            </span>
          )}
          {!to && !message && !inChat && (
            <span className="flex items-center gap-1">
              <Key>Tab</Key>
              {t("palette.hint.write")}
            </span>
          )}
          <span className="ml-auto flex items-center gap-1">
            <Key>Esc</Key>
            {to ? t("palette.hint.back") : t("palette.hint.close")}
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
