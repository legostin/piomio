// The sidebar's tabs: the team (every agent with its one long-lived dialog), the group chats and the channels. A row
// shows who said what last, whether someone is working right now and how much is unread; "Add agent" opens the
// new-agent form, "New group" the form for a chat with several agents, "New channel" the form for a channel.
// The default agent sits large on top, the pinned under it; every agent, group chat and channel has a menu (right click,
// a long press, "⋯"), and the archived ones wait behind "Archive · N" at the end of their tab. The always-on companion (Pio)
// flies beside the default agent.

import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { Archive, ArrowLeft, ChevronRight, Pin, Plus, Sparkles, Star, UsersRound } from "lucide-react";
import type { AgentDef, GroupChat, TeamMember } from "@piomio/shared";
import { useStore } from "../../lib/store";
import { shortTime } from "../../lib/format";
import { agentPath, companionOf, groupOrder, groupPath, teamOrder } from "../../lib/team";
import { agents, ensureAgents, ensureGroups, ensureTeam, groups, session, team } from "../../state/app";
import { ensureFeeds, feeds, unreadPosts } from "../../state/feeds";
import { addAgent } from "../../state/panel";
import { askInChat } from "../../state/ask";
import { desktopApp, desktopPio } from "../../lib/desktop";
import { setSidebarTab, sidebarTab, type SidebarTab } from "../../state/prefs";
import { AgentAvatar, AvatarPair } from "../../components/AgentAvatar";
import { UnreadBadge } from "../../components/UnreadBadge";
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

/** Keeps a row's text from being selected by a long press, and iOS from previewing its link. */
export const NO_CALLOUT = "select-none [-webkit-touch-callout:none]";

function MemberRow({
  agent,
  member,
  href,
  active,
  menu,
  onNavigate,
}: {
  agent: AgentDef;
  member?: TeamMember;
  href: string;
  active: boolean;
  menu: AgentMenuApi;
  onNavigate?: () => void;
}) {
  const unread = member?.unread ?? 0;
  const running = !!member?.running;
  const last = member?.lastMessage;
  const preview = last ? (last.role === "user" ? t("team.you", { text: last.text }) : last.text) : agent.description || t("team.noMessages");
  const triggers = useMenuTriggers(agent.id, menu);
  return (
    <div className="group/agent relative">
      <Link href={href} onClick={onNavigate} aria-current={active ? "page" : undefined} className={cx(rowClass(active), NO_CALLOUT, !active && menu.openFor === agent.id && "bg-surface/55")} {...triggers}>
        <AgentAvatar avatar={agent.avatar} id={agent.id} name={agent.name} size={38} running={running} className={agent.archived ? "opacity-75 saturate-50" : undefined} />
        <RowText
          title={agent.name}
          time={last ? shortTime(last.createdAt) : undefined}
          unread={unread}
          running={running ? t("team.working") : undefined}
          preview={preview}
          pinned={member?.pinned !== undefined && !agent.archived}
          menuOpen={menu.openFor === agent.id}
        />
      </Link>
      <MoreButton label={t("agentMenu.open", { name: agent.name })} open={menu.openFor === agent.id} onOpen={(anchor) => menu.toggle(agent.id, anchor)} className="top-0.5 right-2" />
    </div>
  );
}

/** The default agent, large on top like a profile: its face with a star, its name, whether it works, what is unread. */
function DefaultAgentCard({
  agent,
  member,
  active,
  menu,
  onNavigate,
  children,
}: {
  agent: AgentDef;
  member?: TeamMember;
  active: boolean;
  menu: AgentMenuApi;
  onNavigate?: () => void;
  /** The always-on companion flying beside it (CompanionFace). */
  children?: React.ReactNode;
}) {
  const unread = member?.unread ?? 0;
  const running = !!member?.running;
  const triggers = useMenuTriggers(agent.id, menu);
  return (
    <div className="group/agent relative mb-1.5">
      <Link
        href="/"
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        title={agent.description || undefined}
        className={cx(
          "press flex flex-col items-center gap-1 rounded-3xl px-3 pt-4 pb-3 text-center",
          active ? "bg-surface shadow-card" : menu.openFor === agent.id ? "bg-surface/55" : "hover:bg-surface/55",
          NO_CALLOUT,
        )}
        {...triggers}
      >
        <span className="relative mb-1">
          <AgentAvatar avatar={agent.avatar} id={agent.id} name={agent.name} size={68} running={running} />
          <span className="absolute -right-1 -bottom-0.5 flex size-[22px] items-center justify-center rounded-full bg-surface shadow-card" role="img" title={t("team.defaultAgent")} aria-label={t("team.defaultAgent")}>
            <Star className="size-3 fill-accent text-accent" />
          </span>
          {unread > 0 && (
            <span className="absolute -top-1 -right-2">
              <UnreadBadge n={unread} />
            </span>
          )}
        </span>
        <span className={cx("max-w-full truncate text-[15px]", unread ? "font-bold" : "font-semibold")}>{agent.name}</span>
        <span className={cx("overflow-hidden text-[12px] leading-tight font-medium text-accent-text transition-all duration-300", running ? "max-h-4 opacity-100" : "max-h-0 opacity-0")}>
          {t("team.working")}
        </span>
      </Link>
      {children}
      <MoreButton label={t("agentMenu.open", { name: agent.name })} open={menu.openFor === agent.id} onOpen={(anchor) => menu.toggle(agent.id, anchor)} className="top-2 right-2" />
    </div>
  );
}

/**
 * The always-on companion (Pio) flying beside the default agent: its small face bobbing at the big one's upper left,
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
      className={cx("press absolute top-[7px] z-10 rounded-full", NO_CALLOUT)}
      style={{ left: "calc(50% - 64px)" }}
      {...triggers}
    >
      <span className={cx("owl-fly relative block rounded-full", (active || menu.openFor === agent.id) && "ring-2 ring-accent/40 ring-offset-2", onSurface ? "ring-offset-surface" : "ring-offset-canvas")}>
        <AgentAvatar avatar={agent.avatar} id={agent.id} name={agent.name} size={30} running={running && !presence} />
        {presence && <span className={cx("live-dot absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2", onSurface ? "ring-surface" : "ring-canvas")} aria-hidden />}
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
    <button type="button" onClick={onAsk} className="press group mb-1.5 flex w-full items-center gap-3 rounded-2xl px-2.5 py-1.5 text-left text-[13px] text-muted hover:bg-surface/55 hover:text-fg">
      <span className="flex w-[38px] shrink-0 justify-center">
        <span className="flex size-7 items-center justify-center rounded-full bg-accent-soft text-accent-text transition-transform group-hover:scale-105">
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
    <button type="button" onClick={onOpen} className="press flex w-full items-center gap-3 rounded-2xl px-2.5 py-1.5 text-left text-[13px] text-muted hover:bg-surface/55 hover:text-fg">
      <span className="flex w-[38px] shrink-0 justify-center">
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
      <span className="text-[13.5px] font-semibold">{t("team.archive")}</span>
    </div>
  );
}

/** A row on the canvas; the open one is a sheet of paper lifted off it. */
function rowClass(active: boolean): string {
  return cx(
    "press group flex items-center gap-3 rounded-2xl px-2.5 py-2",
    active ? "bg-surface shadow-card" : "hover:bg-surface/55",
  );
}

/**
 * Name and time, then the last line (or what is happening now) and what is unread. In a row with a menu the time gives
 * way to the menu's button on hover (`menuOpen`: while the menu is open too).
 */
function RowText({ title, time, unread, running, preview, pinned, menuOpen }: { title: string; time?: string; unread: number; running?: string; preview: string; pinned?: boolean; menuOpen?: boolean }) {
  return (
    <span className="min-w-0 flex-1">
      <span className="flex items-baseline gap-2">
        <span className={cx("min-w-0 flex-1 truncate text-[14px]", unread ? "font-semibold" : "font-medium")}>{title}</span>
        {time && (
          <span
            className={cx(
              "shrink-0 text-[11px] tabular-nums transition-opacity",
              unread ? "font-medium text-accent-text" : "text-muted",
              menuOpen === undefined ? undefined : menuOpen ? "opacity-0" : "group-hover/agent:opacity-0 group-has-[:focus-visible]/agent:opacity-0",
            )}
          >
            {time}
          </span>
        )}
      </span>
      <span className="mt-0.5 flex items-center gap-2">
        {running ? (
          <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-accent-text">{running}</span>
        ) : (
          <span className={cx("min-w-0 flex-1 truncate text-[12.5px]", unread ? "text-fg" : "text-muted")}>{preview}</span>
        )}
        {unread > 0 ? <UnreadBadge n={unread} /> : pinned && <Pin className="size-3.5 shrink-0 rotate-45 text-muted/70" aria-label={t("team.pinned")} />}
      </span>
    </span>
  );
}

function GroupRow({ group, byId, active, menu, onNavigate }: { group: GroupChat; byId: Map<string, AgentDef>; active: boolean; menu: GroupMenuApi; onNavigate?: () => void }) {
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
  return (
    <div className="group/agent relative">
      <Link
        href={groupPath(group.conversationId)}
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        className={cx(rowClass(active), NO_CALLOUT, !active && menuOpen && "bg-surface/55")}
        {...triggers}
      >
        <AvatarPair
          agents={members}
          size={38}
          running={group.running}
          ring={active ? "bg-surface ring-surface" : "bg-canvas ring-canvas"}
          className={group.archived ? "opacity-75 saturate-50" : undefined}
        />
        <RowText
          title={group.title}
          time={last ? shortTime(last.createdAt) : undefined}
          unread={group.unread}
          running={group.running ? (speaker ? t("group.speaking", { name: name(speaker) }) : t("team.working")) : undefined}
          preview={preview}
          menuOpen={menuOpen}
        />
      </Link>
      <MoreButton label={t("groupMenu.open", { title: group.title })} open={menuOpen} onOpen={(anchor) => menu.toggle(group.conversationId, anchor)} className="top-0.5 right-2" />
    </div>
  );
}

/** "Add agent", "New group", "New channel": quiet, at the end of the list; it opens the chat that makes the thing. */
export function AddRow({ label, icon, onClick }: { label: string; icon: React.ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="press group flex w-full items-center gap-3 rounded-2xl px-2.5 py-2 text-left text-[13.5px] font-medium text-muted hover:bg-surface/55 hover:text-fg">
      <span className="flex size-[38px] shrink-0 items-center justify-center rounded-full border border-dashed border-muted/40 transition-colors group-hover:border-accent group-hover:bg-accent-soft group-hover:text-accent-text">
        {icon}
      </span>
      {label}
    </button>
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
    <div className="mx-3 mb-2">
      <Segmented<SidebarTab>
        value={value}
        onChange={setSidebarTab}
        className="flex w-full bg-surface-3/60 dark:bg-surface"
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

  const addRow = (label: string, icon: React.ReactNode, onClick: () => void) => <AddRow label={label} icon={icon} onClick={onClick} />;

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
              <DefaultAgentCard agent={lead.agent} member={lead.member} active={lead.agent.id === activeAgentId} menu={menu} onNavigate={onNavigate}>
                {companion && (
                  <CompanionFace agent={companion.agent} member={companion.member} active={companion.agent.id === activeAgentId} onSurface={lead.agent.id === activeAgentId} menu={menu} onNavigate={onNavigate} />
                )}
              </DefaultAgentCard>
            )}
            {lead && !companion && (s?.waitingPlugins ?? []).map((p) => (
              <WaitingPluginRow key={p.id} name={p.name} onAsk={() => void ask(p.name)} />
            ))}
            {rest.map(({ agent, member }) => (
              <MemberRow key={agent.id} agent={agent} member={member} href={agentPath(agent.id, s?.defaultAgent)} active={agent.id === activeAgentId} menu={menu} onNavigate={onNavigate} />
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
              <GroupRow key={g.conversationId} group={g} byId={byId} active={g.conversationId === activeConversationId} menu={groupMenu} onNavigate={onNavigate} />
            ))}
            {canGroup ? addRow(t("team.newGroup"), <UsersRound className="size-4" />, () => setCreating(true)) : agentList && <p className="px-3 pt-2 text-xs leading-relaxed text-muted">{t("team.groupsNeedTwo")}</p>}
            {archivedGroups.length > 0 && <ArchiveRow n={archivedGroups.length} onOpen={() => setGroupArchiveOpen(true)} />}
          </>
        )}
        {tab === "groups" && groupArchiveOpen && (
          <>
            <ArchiveHeader onBack={() => setGroupArchiveOpen(false)} />
            {archivedGroups.map((g) => (
              <GroupRow key={g.conversationId} group={g} byId={byId} active={g.conversationId === activeConversationId} menu={groupMenu} onNavigate={onNavigate} />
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
