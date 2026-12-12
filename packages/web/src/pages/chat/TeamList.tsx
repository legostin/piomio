// The sidebar's tabs: the team (every agent with its one long-lived dialog), the group chats and the channels. A row
// shows who said what last, whether someone is working right now, how much is unread and whether something there
// waits for the person (an ink mark); "Add agent" opens the
// new-agent form, "New group" the form for a chat with several agents, "New channel" the form for a channel.
// The default agent sits large on top, the pinned under it; every agent, group chat and channel has a menu (right click,
// a long press, "⋯"), and the archived ones wait behind "Archive · N" at the end of their tab. The always-on companion (Pio)
// flies beside the default agent. A row whose chat holds unsent text shows it ("Draft: …"); a file dropped on a row is
// attached in that chat, which opens for the words to go with it.

import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { Link, useLocation } from "wouter";
import { Archive, ArrowLeft, ChevronRight, Hourglass, ListPlus, Pin, Plus, Sparkles, Star, UsersRound } from "lucide-react";
import type { AgentDef, GroupChat, TeamMember } from "@piomio/shared";
import { useStore } from "../../lib/store";
import { errorText } from "../../lib/api";
import { toast } from "../../state/toast";
import { shortTime } from "../../lib/format";
import { agentPath, companionOf, groupOrder, groupPath, teamOrder } from "../../lib/team";
import { agents, ensureAgents, ensureGroups, ensureTeam, groups, session, team, useSelector } from "../../state/app";
import { addFiles } from "../../state/attachments";
import { draftLine, drafts } from "../../state/drafts";
import { ensureFeeds, feeds, unreadPosts } from "../../state/feeds";
import { addAgent } from "../../state/panel";
import { askInChat } from "../../state/ask";
import { desktopApp, desktopPio } from "../../lib/desktop";
import { setSidebarTab, sidebarTab, type SidebarTab } from "../../state/prefs";
import { AgentAvatar, AvatarPair } from "../../components/AgentAvatar";
import { UnreadBadge } from "../../components/UnreadBadge";
import { waitingByRow } from "../../lib/attention";
import { useAttention } from "../../state/attention";
import { menuAnchorFor, useLongPress } from "../../components/ContextMenu";
import { cx, IconButton, Segmented, Spinner } from "../../components/ui";
import { t } from "../../i18n";
import { GroupDialog } from "./GroupDialog";
import { MoreButton, useAgentMenu, type AgentMenuApi } from "./AgentMenu";
import { useGroupMenu, type GroupMenuApi } from "./GroupMenu";
import { ChannelList } from "../channels/ChannelList";

/** Right click, a long press and the menu key open the agent's (or group's) menu; iOS shows no link preview of its own. */
export function useMenuTriggers(id: string, menu: { open: AgentMenuApi["open"] }) {
  const press = useLongPress((anchor) => menu.open(id, anchor));
  return {
    ...press,
    onContextMenu: (e: React.MouseEvent<HTMLElement>) => {
      e.preventDefault();
      menu.open(id, menuAnchorFor(e));
    },
  };
}

/** The unsent text of a chat that is not the open one, as one line; "" without any. */
function useDraft(conversationId: string | undefined, active: boolean): string {
  return useSelector(drafts, (all) => (active || !conversationId ? "" : draftLine(all[conversationId])));
}

/**
 * Files dragged onto a row: the row lights up, and dropped they are attached in its chat (uploading at once), which
 * opens so the person adds what to do with them. Nothing without a chat (an archived agent's row).
 */
function useFileDrop(conversationId: string | undefined, href: string, onNavigate?: () => void) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const [, navigate] = useLocation();
  const carries = (e: DragEvent) => !!conversationId && [...e.dataTransfer.types].includes("Files");
  return {
    over,
    handlers: {
      onDragEnter: (e: DragEvent) => {
        if (!carries(e)) return;
        e.preventDefault();
        depth.current++;
        setOver(true);
      },
      onDragOver: (e: DragEvent) => {
        if (!carries(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      },
      onDragLeave: () => {
        depth.current = Math.max(0, depth.current - 1);
        if (!depth.current) setOver(false);
      },
      onDrop: (e: DragEvent) => {
        if (!carries(e) || !conversationId) return;
        e.preventDefault();
        depth.current = 0;
        setOver(false);
        addFiles(conversationId, [...e.dataTransfer.files]);
        navigate(href);
        onNavigate?.();
      },
    },
  };
}

/** Keeps a row's text from being selected by a long press, and iOS from previewing its link. */
export const NO_CALLOUT = "select-none [-webkit-touch-callout:none]";

function MemberRow({
  agent,
  member,
  href,
  active,
  menu,
  onNavigate,
  lead,
  waiting = 0,
  children,
}: {
  agent: AgentDef;
  member?: TeamMember;
  href: string;
  active: boolean;
  menu: AgentMenuApi;
  onNavigate?: () => void;
  /** How many things of this agent's wait for the person. */
  waiting?: number;
  /** The default agent: first in the list, with a star by its name. */
  lead?: boolean;
  /** The always-on companion beside the default agent (CompanionFace). */
  children?: React.ReactNode;
}) {
  const unread = member?.unread ?? 0;
  const running = !!member?.running;
  const last = member?.lastMessage;
  const preview = last ? (last.role === "user" ? t("team.you", { text: last.text }) : last.text) : agent.description || t("team.noMessages");
  const triggers = useMenuTriggers(agent.id, menu);
  const draft = useDraft(member?.conversationId, active);
  const drop = useFileDrop(agent.archived ? undefined : member?.conversationId, href, onNavigate);
  return (
    <div className="group/agent relative" {...drop.handlers}>
      <Link
        href={href}
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        className={cx(rowClass(active), NO_CALLOUT, !active && menu.openFor === agent.id && "bg-row-hover", drop.over && "bg-row-hover ring-1 ring-fg/25 ring-inset")}
        {...triggers}
      >
        <AgentAvatar avatar={agent.avatar} id={agent.id} name={agent.name} size={30} running={running} className={agent.archived ? "opacity-75 saturate-50" : undefined} />
        <RowText
          title={agent.name}
          mark={lead ? <Star className="size-3 shrink-0 fill-muted/60 text-transparent" role="img" aria-label={t("team.defaultAgent")} /> : undefined}
          time={last ? shortTime(last.createdAt) : undefined}
          unread={unread}
          waiting={waiting}
          running={running ? t("team.working") : undefined}
          preview={drop.over ? t("team.dropFile") : preview}
          draft={drop.over ? undefined : draft}
          pinned={member?.pinned !== undefined && !agent.archived}
          menuOpen={menu.openFor === agent.id}
        />
      </Link>
      {children}
      <MoreButton label={t("agentMenu.open", { name: agent.name })} open={menu.openFor === agent.id} onOpen={(anchor) => menu.toggle(agent.id, anchor)} className="inset-y-0 right-1.5 my-auto" />
    </div>
  );
}

/**
 * The always-on companion (Pio) beside the default agent: its small face at the corner of the agent's own,
 * a dot on it while it watches, listens, speaks or drives (its name and state on hover). A tap opens its chat and, in
 * the desktop app, brings its face back onto the screen (the face's ✕ puts it away).
 */
function CompanionFace({ agent, member, active, onSurface, menu, onNavigate }: { agent: AgentDef; member?: TeamMember; active: boolean; onSurface: boolean; menu: AgentMenuApi; onNavigate?: () => void }) {
  const unread = member?.unread ?? 0;
  const running = !!member?.running;
  const presence = member?.presence;
  const state = running && !presence ? t("team.working") : presence ? t(`team.presence.${presence}`) : t("team.companionIdle");
  const triggers = useMenuTriggers(agent.id, menu);
  const open = () => {
    const app = desktopApp();
    if (app && !app.pio) desktopPio(app, true);
    onNavigate?.();
  };
  return (
    <Link
      href={agentPath(agent.id, undefined)}
      onClick={open}
      aria-current={active ? "page" : undefined}
      aria-label={`${agent.name} · ${state}`}
      title={`${agent.name} · ${state}`}
      className={cx("press absolute top-[19px] left-[27px] z-10 rounded-full", NO_CALLOUT)}
      {...triggers}
    >
      <span className={cx("relative block rounded-full ring-2", active || menu.openFor === agent.id ? "ring-fg/40" : onSurface ? "ring-row-active" : "ring-canvas")}>
        <AgentAvatar avatar={agent.avatar} id={agent.id} name={agent.name} size={17} running={running && !presence} />
        {presence && <span className={cx("live-dot absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2", onSurface ? "ring-row-active" : "ring-canvas")} aria-hidden />}
        {unread > 0 && (
          <span className="absolute -top-2 -right-2.5">
            <UnreadBadge n={unread} />
          </span>
        )}
      </span>
    </Link>
  );
}

/**
 * A built-in plugin waiting to be turned on (Pio), under the default agent: anyone sees it, not only who opens the
 * Plugins panel. Chat first: it asks the default agent in the person's words, and the agent turns it on.
 */
function WaitingPluginRow({ name, onAsk }: { name: string; onAsk: () => void }) {
  return (
    <button type="button" onClick={onAsk} className="press group mb-0.5 flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13px] text-muted hover:bg-row-hover hover:text-fg">
      <span className="flex w-[30px] shrink-0 justify-center">
        <span className="flex size-6 items-center justify-center rounded-md bg-accent-soft text-accent-text">
          <Sparkles className="size-3.5" />
        </span>
      </span>
      <span className="min-w-0 flex-1 truncate">{t("team.turnOn", { name })}</span>
    </button>
  );
}

/** "Archive · N" at the end of the team: quiet, only when someone is there. */
export function ArchiveRow({ n, onOpen }: { n: number; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="press flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13px] text-muted hover:bg-row-hover hover:text-fg">
      <span className="flex w-[30px] shrink-0 justify-center">
        <Archive className="size-4" />
      </span>
      <span className="min-w-0 flex-1 truncate">{t("team.archiveCount", { n })}</span>
      <ChevronRight className="size-4 shrink-0 opacity-60" />
    </button>
  );
}

/** The archive's own header in the sidebar, with the way back. */
export function ArchiveHeader({ onBack }: { onBack: () => void }) {
  return (
    <div className="flex items-center gap-1 pb-1">
      <IconButton label={t("common.back")} onClick={onBack} className="size-8">
        <ArrowLeft className="size-4" />
      </IconButton>
      <span className="text-[13px] font-semibold">{t("team.archive")}</span>
    </div>
  );
}

/** A row on the canvas; the open one is filled. */
function rowClass(active: boolean): string {
  return cx("press group flex items-center gap-2.5 rounded-lg px-2 py-1.5", active ? "bg-row-active" : "hover:bg-row-hover");
}

/** Something in this row waits for the person: a small ink mark, apart from the amber of "unread" and the words of "working". */
function WaitingMark({ n }: { n: number }) {
  const label = t("attention.row", { n });
  return (
    <span className="candy animate-pop flex size-[17px] shrink-0 items-center justify-center rounded-full" role="img" title={label} aria-label={label}>
      <Hourglass className="size-2.5" strokeWidth={2.6} />
    </span>
  );
}

/**
 * Name and time, then the last line (or what is happening now), what waits for the person and what is unread. In a
 * row with a menu the time gives way to the menu's button on hover (`menuOpen`: while the menu is open too).
 */
function RowText({
  title,
  mark,
  time,
  unread,
  waiting = 0,
  running,
  preview,
  draft,
  pinned,
  menuOpen,
}: {
  title: string;
  mark?: React.ReactNode;
  time?: string;
  unread: number;
  waiting?: number;
  running?: string;
  preview: string;
  /** Unsent text waiting in the chat: shown in place of the last line. */
  draft?: string;
  pinned?: boolean;
  menuOpen?: boolean;
}) {
  return (
    <span className="min-w-0 flex-1">
      <span className="flex items-baseline gap-2">
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className={cx("min-w-0 truncate text-[13.5px]", unread ? "font-semibold" : "font-medium")}>{title}</span>
          {mark}
        </span>
        {time && (
          <span
            className={cx(
              "shrink-0 text-[11px] tabular-nums transition-opacity",
              unread ? "text-fg" : "text-muted",
              menuOpen === undefined ? undefined : menuOpen ? "opacity-0" : "group-hover/agent:opacity-0 group-has-[:focus-visible]/agent:opacity-0",
            )}
          >
            {time}
          </span>
        )}
      </span>
      <span className="flex items-center gap-2">
        {running ? (
          <span className="min-w-0 flex-1 truncate text-[12px]">
            <span className="text-working">{running}</span>
          </span>
        ) : draft ? (
          <span className="min-w-0 flex-1 truncate text-[12px] text-muted">
            <span className="font-medium text-fg">{t("team.draft")}</span> {draft}
          </span>
        ) : (
          <span className={cx("min-w-0 flex-1 truncate text-[12px]", unread ? "text-fg" : "text-muted")}>{preview}</span>
        )}
        {waiting > 0 && <WaitingMark n={waiting} />}
        {unread > 0 ? <UnreadBadge n={unread} /> : pinned && !waiting && <Pin className="size-3 shrink-0 rotate-45 text-muted/70" aria-label={t("team.pinned")} />}
      </span>
    </span>
  );
}

function GroupRow({ group, byId, active, menu, onNavigate, waiting = 0 }: { group: GroupChat; byId: Map<string, AgentDef>; active: boolean; menu: GroupMenuApi; onNavigate?: () => void; waiting?: number }) {
  const members = group.members.map((id) => byId.get(id) ?? { id, name: id, avatar: undefined });
  const name = (id: string | undefined) => (id ? (byId.get(id)?.name ?? id) : "");
  const last = group.lastMessage;
  const speaker = group.running ? group.speaking[0] : undefined;
  const preview = last
    ? last.role === "user"
      ? t("team.you", { text: last.text })
      : last.agentId
        ? t("team.said", { name: name(last.agentId), text: last.text })
        : last.text
    : members.map((m) => m.name).join(", ");
  const triggers = useMenuTriggers(group.conversationId, menu);
  const menuOpen = menu.openFor === group.conversationId;
  const draft = useDraft(group.conversationId, active);
  const drop = useFileDrop(group.archived ? undefined : group.conversationId, groupPath(group.conversationId), onNavigate);
  return (
    <div className="group/agent relative" {...drop.handlers}>
      <Link
        href={groupPath(group.conversationId)}
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        className={cx(rowClass(active), NO_CALLOUT, !active && menuOpen && "bg-row-hover", drop.over && "bg-row-hover ring-1 ring-fg/25 ring-inset")}
        {...triggers}
      >
        <AvatarPair
          agents={members}
          size={30}
          running={group.running}
          ring={active ? "bg-row-active ring-row-active" : "bg-canvas ring-canvas"}
          className={group.archived ? "opacity-75 saturate-50" : undefined}
        />
        <RowText
          title={group.title}
          time={last ? shortTime(last.createdAt) : undefined}
          unread={group.unread}
          waiting={waiting}
          running={group.running ? (speaker ? t("group.speaking", { name: name(speaker) }) : t("team.working")) : undefined}
          preview={drop.over ? t("team.dropFile") : preview}
          draft={drop.over ? undefined : draft}
          pinned={group.pinned !== undefined && !group.archived}
          menuOpen={menuOpen}
        />
      </Link>
      <MoreButton label={t("groupMenu.open", { title: group.title })} open={menuOpen} onOpen={(anchor) => menu.toggle(group.conversationId, anchor)} className="inset-y-0 right-1.5 my-auto" />
    </div>
  );
}

/** "Add agent", "New group", "New channel": quiet, at the end of the list; it opens the chat that makes the thing. */
export function AddRow({ label, icon, onClick, form }: { label: string; icon: React.ReactNode; onClick: () => void; /** The second way to the same thing: a form, behind a small button at the row's end. */ form?: () => void }) {
  const row = (
    <button type="button" onClick={onClick} className="press group flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13px] text-muted hover:bg-row-hover hover:text-fg">
      <span className="flex size-[30px] shrink-0 items-center justify-center rounded-lg border border-dashed border-muted/40 transition-colors group-hover:border-muted">
        {icon}
      </span>
      {label}
    </button>
  );
  if (!form) return row;
  return (
    <div className="flex items-center gap-0.5">
      {row}
      <button type="button" onClick={form} title={t("triggers.useForm")} aria-label={t("triggers.useForm")} className="press flex size-7 shrink-0 items-center justify-center rounded-md text-muted/70 hover:bg-row-hover hover:text-fg">
        <ListPlus className="size-3.5" />
      </button>
    </div>
  );
}

/** Agents, groups and channels as tabs; the tab follows what is open (a group's chat, a channel), then the user's pick. */
function Tabs({ value, unread }: { value: SidebarTab; unread: Record<SidebarTab, number> }) {
  const tabs: Array<{ id: SidebarTab; label: string }> = [
    { id: "agents", label: t("team.tab.agents") },
    { id: "groups", label: t("team.tab.groups") },
    { id: "channels", label: t("team.tab.channels") },
  ];
  return (
    <div className="mx-2.5 mb-2">
      <Segmented<SidebarTab>
        value={value}
        onChange={setSidebarTab}
        className="flex w-full bg-row-active"
        compact
        options={tabs.map((tab) => ({
          value: tab.id,
          label: tab.label,
          dot: value !== tab.id && unread[tab.id] > 0,
          title: value !== tab.id && unread[tab.id] > 0 ? t("team.unread", { n: unread[tab.id] }) : undefined,
        }))}
      />
    </div>
  );
}

export function TeamList({
  activeAgentId,
  activeConversationId,
  activeFeedId,
  onNavigate,
}: {
  activeAgentId?: string;
  activeConversationId?: string;
  activeFeedId?: string;
  onNavigate?: () => void;
}) {
  const agentList = useStore(agents);
  const members = useStore(team);
  const groupList = useStore(groups);
  const feedList = useStore(feeds);
  const picked = useStore(sidebarTab);
  const s = useStore(session);
  const [creating, setCreating] = useState(false);
  // The archived agents, opened from "Archive · N" in place of the team; the archived groups, the same in their tab.
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [groupArchiveOpen, setGroupArchiveOpen] = useState(false);
  const menu = useAgentMenu({ onNavigate });
  const groupMenu = useGroupMenu();
  useEffect(() => {
    ensureAgents();
    ensureTeam();
    ensureGroups();
    ensureFeeds();
  }, []);
  const byId = useMemo(() => new Map((agentList ?? []).map((a) => [a.id, a])), [agentList]);
  const waitingItems = useAttention();
  // What waits for the person, by the row it belongs to.
  const waits = useMemo(() => waitingByRow(waitingItems ?? [], new Set((groupList ?? []).map((g) => g.conversationId))), [waitingItems, groupList]);
  const groupRows = useMemo(() => groupOrder((groupList ?? []).filter((g) => !g.archived)), [groupList]);
  const archivedGroups = useMemo(() => groupOrder((groupList ?? []).filter((g) => g.archived)), [groupList]);
  const archived = useMemo(() => (agentList ?? []).filter((a) => a.archived).sort((a, b) => a.name.localeCompare(b.name)), [agentList]);
  // A group needs two agents: with one there is nobody to invite yet.
  const canGroup = (agentList ?? []).filter((a) => !a.archived).length >= 2;
  const openGroup = !!activeConversationId && groupRows.some((g) => g.conversationId === activeConversationId);
  const openArchivedGroup = !!activeConversationId && archivedGroups.some((g) => g.conversationId === activeConversationId);
  // Opening a channel or a group (a link, the address bar) shows its tab once (an archived group, in the archive); the
  // user's own pick wins after that.
  useEffect(() => {
    if (activeFeedId) setSidebarTab("channels");
    else if (openGroup || openArchivedGroup) setSidebarTab("groups");
    if (openArchivedGroup) setGroupArchiveOpen(true);
  }, [activeFeedId, openGroup, openArchivedGroup]);
  const tab = picked;

  const entries = useMemo(() => {
    const byAgent = new Map((members ?? []).map((m) => [m.agentId, m]));
    return teamOrder(
      (agentList ?? []).map((agent) => ({ agent, member: byAgent.get(agent.id) })),
      s?.defaultAgent,
    );
  }, [agentList, members, s?.defaultAgent]);
  const companion = useMemo(() => {
    const byAgent = new Map((members ?? []).map((m) => [m.agentId, m]));
    return companionOf((agentList ?? []).map((agent) => ({ agent, member: byAgent.get(agent.id) })));
  }, [agentList, members]);
  const lead = entries[0]?.agent.id === s?.defaultAgent ? entries[0] : undefined;
  const rest = lead ? entries.slice(1) : entries;
  // The last one restored: back to the team.
  useEffect(() => {
    if (archiveOpen && agentList && !archived.length) setArchiveOpen(false);
  }, [archiveOpen, agentList, archived.length]);
  useEffect(() => {
    if (groupArchiveOpen && groupList && !archivedGroups.length) setGroupArchiveOpen(false);
  }, [groupArchiveOpen, groupList, archivedGroups.length]);
  const unread: Record<SidebarTab, number> = {
    agents: (members ?? []).reduce((n, m) => n + (m.unread ?? 0), 0),
    groups: groupRows.reduce((n, g) => n + g.unread, 0),
    channels: unreadPosts(feedList),
  };

  const add = () => {
    addAgent();
    onNavigate?.();
  };

  const [, navigate] = useLocation();
  // "Turn on Pio" under the default agent: the request goes to it in the person's words, and it turns the plugin on.
  const ask = async (name: string) => {
    onNavigate?.();
    await askInChat(undefined, t("team.turnOnAsk", { name }), navigate);
  };

  const addRow = (label: string, icon: React.ReactNode, onClick: () => void, form?: () => void) => <AddRow label={label} icon={icon} onClick={onClick} form={form} />;
  // "New group" is a request to the default agent (it has the tool for it); the form stays as the second way.
  const newGroup = async () => {
    onNavigate?.();
    await askInChat(undefined, t("team.ask.newGroup"), navigate);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <Tabs value={tab} unread={unread} />
      {/* A short window cuts the list: its last rows fade out instead of ending on a sliced line. */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3 [mask-image:linear-gradient(to_bottom,#000_calc(100%_-_22px),transparent)]" role="tabpanel">
        {tab === "agents" && !archiveOpen && (
          <>
            {!agentList && (
              <div className="flex justify-center py-6">
                <Spinner />
              </div>
            )}
            {lead && (
              <MemberRow agent={lead.agent} member={lead.member} href="/" active={lead.agent.id === activeAgentId} menu={menu} onNavigate={onNavigate} waiting={waits.agents.get(lead.agent.id)} lead>
                {companion && (
                  <CompanionFace agent={companion.agent} member={companion.member} active={companion.agent.id === activeAgentId} onSurface={lead.agent.id === activeAgentId} menu={menu} onNavigate={onNavigate} />
                )}
              </MemberRow>
            )}
            {lead && !companion && (s?.waitingPlugins ?? []).map((p) => (
              <WaitingPluginRow key={p.id} name={p.name} onAsk={() => void ask(p.name)} />
            ))}
            {rest.map(({ agent, member }) => (
              <MemberRow key={agent.id} agent={agent} member={member} href={agentPath(agent.id, s?.defaultAgent)} active={agent.id === activeAgentId} menu={menu} onNavigate={onNavigate} waiting={waits.agents.get(agent.id)} />
            ))}
            {agentList && addRow(t("team.add"), <Plus className="size-4" />, add)}
            {archived.length > 0 && <ArchiveRow n={archived.length} onOpen={() => setArchiveOpen(true)} />}
          </>
        )}
        {tab === "agents" && archiveOpen && (
          <>
            <ArchiveHeader onBack={() => setArchiveOpen(false)} />
            {archived.map((agent) => (
              <MemberRow key={agent.id} agent={agent} href={agentPath(agent.id, undefined)} active={agent.id === activeAgentId} menu={menu} onNavigate={onNavigate} />
            ))}
            <p className="px-3 pt-2 text-xs leading-relaxed text-muted">{t("team.archiveHint")}</p>
          </>
        )}
        {tab === "groups" && !groupArchiveOpen && (
          <>
            {groupRows.map((g) => (
              <GroupRow key={g.conversationId} group={g} byId={byId} active={g.conversationId === activeConversationId} menu={groupMenu} onNavigate={onNavigate} waiting={waits.groups.get(g.conversationId)} />
            ))}
            {canGroup ? addRow(t("team.newGroup"), <UsersRound className="size-4" />, () => void newGroup().catch((e) => toast(errorText(e), "error")), () => setCreating(true)) : agentList && <p className="px-3 pt-2 text-xs leading-relaxed text-muted">{t("team.groupsNeedTwo")}</p>}
            {archivedGroups.length > 0 && <ArchiveRow n={archivedGroups.length} onOpen={() => setGroupArchiveOpen(true)} />}
          </>
        )}
        {tab === "groups" && groupArchiveOpen && (
          <>
            <ArchiveHeader onBack={() => setGroupArchiveOpen(false)} />
            {archivedGroups.map((g) => (
              <GroupRow key={g.conversationId} group={g} byId={byId} active={g.conversationId === activeConversationId} menu={groupMenu} onNavigate={onNavigate} waiting={waits.groups.get(g.conversationId)} />
            ))}
            <p className="px-3 pt-2 text-xs leading-relaxed text-muted">{t("team.groupsArchiveHint")}</p>
          </>
        )}
        {tab === "channels" && <ChannelList activeId={activeFeedId} onNavigate={onNavigate} />}
      </div>
      {/* Creating one opens it; the drawer on phones closes with the navigation. */}
      <GroupDialog open={creating} onClose={() => setCreating(false)} />
      {menu.element}
      {groupMenu.element}
    </div>
  );
}
